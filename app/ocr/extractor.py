import base64
import os
import warnings
import cv2
import httpx
import numpy as np

# Silence harmless Apple Silicon MPS pin_memory warning from PyTorch DataLoader
warnings.filterwarnings("ignore", message=".*pin_memory.*")

OCR_PROVIDER = os.getenv("OCR_PROVIDER", "easyocr").strip().lower()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()

# Lazily initialized singleton EasyOCR readers (never imported/loaded when OCR_PROVIDER=gemini)
_USE_GPU: bool | None = None
_reader_multi = None
_reader_en = None

# Simple in-memory OCR cache keyed by image URL or SHA-256 hash of image bytes
_OCR_CACHE: dict[str, dict] = {}


def _detect_gpu_support() -> bool:
    try:
        import torch

        if torch.cuda.is_available():
            return True
        mps_backend = getattr(torch.backends, "mps", None)
        if mps_backend is not None and mps_backend.is_available():
            return True
    except Exception:
        pass
    return False


def _get_reader(fast: bool = False):
    global _USE_GPU, _reader_multi, _reader_en
    import easyocr

    if _USE_GPU is None:
        _USE_GPU = _detect_gpu_support()

    def _init(langs: list[str]):
        try:
            return easyocr.Reader(langs, gpu=_USE_GPU)
        except Exception:
            return easyocr.Reader(langs, gpu=False)

    if fast:
        if _reader_en is None:
            _reader_en = _init(["en"])
        return _reader_en

    if _reader_multi is None:
        _reader_multi = _init(["en", "hi"])
    return _reader_multi


def _extract_text_gemini(image_array: np.ndarray) -> str:
    api_key = os.getenv("GEMINI_API_KEY", GEMINI_API_KEY).strip()
    model = os.getenv("GEMINI_MODEL", GEMINI_MODEL).strip() or "gemini-3.5-flash-lite"
    if not api_key:
        raise ValueError("GEMINI_API_KEY is required when OCR_PROVIDER=gemini.")

    ok, buf = cv2.imencode(".jpg", image_array, [int(cv2.IMWRITE_JPEG_QUALITY), 88])
    if not ok:
        raise ValueError("Failed to encode image for Gemini OCR.")

    b64_image = base64.b64encode(buf.tobytes()).decode("ascii")
    endpoint = f"https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"
    payload = {
        "contents": [
            {
                "parts": [
                    {
                        "text": (
                            "Extract ALL visible text from this product packaging image verbatim, "
                            "including English and Hindi text, MRP, net quantity, dates, batch numbers, "
                            "ingredients, FSSAI license numbers, manufacturer address, and consumer care details. "
                            "Separate distinct lines with ' | '. Return only the extracted text with no commentary."
                        )
                    },
                    {
                        "inlineData": {
                            "mimeType": "image/jpeg",
                            "data": b64_image,
                        }
                    },
                ]
            }
        ],
        "generationConfig": {"temperature": 0},
    }

    with httpx.Client(timeout=20.0) as client:
        resp = client.post(endpoint, params={"key": api_key}, json=payload)
        resp.raise_for_status()
        data = resp.json()

    text = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
    )
    return " ".join(text.split())


def get_cached_ocr(key: str) -> dict | None:
    if not key:
        return None
    cached = _OCR_CACHE.get(key)
    if cached is None:
        return None
    # Return shallow copy of boxes so downstream field tagging doesn't mutate cache unexpectedly
    return {
        "text": cached["text"],
        "boxes": [dict(b) for b in cached["boxes"]],
        "image_width": cached["image_width"],
        "image_height": cached["image_height"],
    }


def set_cached_ocr(key: str, result: dict) -> None:
    if not key or not result:
        return
    _OCR_CACHE[key] = {
        "text": result["text"],
        "boxes": [dict(b) for b in result["boxes"]],
        "image_width": result["image_width"],
        "image_height": result["image_height"],
    }


def prepare_gallery_image(image_bytes: bytes, max_dim: int = 1200) -> np.ndarray:
    """Decode and downscale gallery images above max_dim with INTER_AREA (no heavy CLAHE)."""
    arr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Could not decode gallery image bytes.")

    h, w = img.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / max(h, w)
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)

    return cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)


def prepare_contrast_image(image_bytes: bytes, max_dim: int = 1600) -> np.ndarray:
    """Decode, cap at max_dim (1600px), grayscale + mild CLAHE boost for low-contrast back panels."""
    arr = np.frombuffer(image_bytes, np.uint8)
    img = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("Could not decode gallery image bytes.")

    h, w = img.shape[:2]
    if max(h, w) > max_dim:
        scale = max_dim / max(h, w)
        new_w = max(1, int(round(w * scale)))
        new_h = max(1, int(round(h * scale)))
        img = cv2.resize(img, (new_w, new_h), interpolation=cv2.INTER_AREA)

    gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
    clahe = cv2.createCLAHE(clipLimit=2.0, tileGridSize=(8, 8))
    return clahe.apply(gray)


def extract_text(image_array: np.ndarray) -> str:
    provider = os.getenv("OCR_PROVIDER", OCR_PROVIDER).strip().lower()
    if provider == "gemini":
        return _extract_text_gemini(image_array)

    reader = _get_reader(fast=False)
    results = reader.readtext(image_array, detail=0, paragraph=False)
    return " | ".join(line.strip() for line in results if line.strip())


def extract_text_with_boxes(image_array: np.ndarray, fast: bool = False) -> dict:
    h, w = image_array.shape[:2]
    provider = os.getenv("OCR_PROVIDER", OCR_PROVIDER).strip().lower()
    if provider == "gemini":
        return {
            "text": _extract_text_gemini(image_array),
            "boxes": [],
            "image_width": int(w),
            "image_height": int(h),
        }

    reader = _get_reader(fast=fast)
    if fast:
        kwargs = {
            "detail": 1,
            "paragraph": False,
            "batch_size": 16,
            "canvas_size": 1200,
            "mag_ratio": 1.0,
        }
    else:
        kwargs = {"detail": 1, "paragraph": False}

    results = reader.readtext(image_array, **kwargs)

    boxes = []
    texts = []
    for bbox, text, confidence in results:
        cleaned = (text or "").strip()
        if not cleaned:
            continue
        texts.append(cleaned)
        polygon = [[float(pt[0]), float(pt[1])] for pt in bbox]
        boxes.append(
            {
                "text": cleaned,
                "confidence": round(float(confidence), 4),
                "bbox": polygon,
                "field": None,
            }
        )

    return {
        "text": " | ".join(texts),
        "boxes": boxes,
        "image_width": int(w),
        "image_height": int(h),
    }
