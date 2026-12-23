import asyncio
import base64
import hashlib
import re
import time
from pathlib import Path
import httpx
from pydantic import BaseModel
from fastapi import FastAPI, File, UploadFile, HTTPException
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
from app.ocr.preprocess import preprocess_image
from app.ocr.extractor import (
    extract_text_with_boxes,
    get_cached_ocr,
    prepare_contrast_image,
    prepare_gallery_image,
    set_cached_ocr,
)
from app.compliance.rules_engine import analyze_declarations, extract_fssai_number
from app.compliance.rag_engine import (
    RULE_REFERENCE_FALLBACKS,
    _canonical_field_key,
    _normalize_severity,
    evaluate_compliance,
    supabase,
)
from app.scraper.url_scraper import scrape_product_page, DEFAULT_HEADERS

app = FastAPI(title="DecypherAPI - Legal Metrology Compliance Checker")

STATIC_DIR = Path(__file__).resolve().parent / "static"
app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")


class UrlScanRequest(BaseModel):
    url: str


class ReEvaluateRequest(BaseModel):
    extracted_text: str
    source_type: str = "url"
    product_category: str
    product_name: str | None = None
    source_url: str | None = None
    filename: str | None = None


@app.post("/api/re-evaluate")
def re_evaluate(payload: ReEvaluateRequest):
    """Lightweight deterministic re-scoring for manual category overrides and preset samples."""
    try:
        analysis = analyze_declarations(
            payload.extracted_text,
            source_type=payload.source_type,
            category_override=payload.product_category,
        )
        rule_checks = analysis["rule_checks"]
        product_category = analysis["product_category"]
        extracted_values = analysis["extracted_values"]
        rule_warnings = analysis["rule_warnings"]
        prohibited_terms = analysis["prohibited_terms"]
        exemptions = analysis["exemptions"]

        verify_on_box = [
            k for k, v in rule_checks.items() if str(v).upper() == "VERIFY_ON_BOX"
        ]
        applicable = {
            k: v
            for k, v in rule_checks.items()
            if str(v).upper() not in ("NOT_APPLICABLE", "N/A", "VERIFY_ON_BOX")
        }
        missing_fields = [k for k, v in applicable.items() if str(v).startswith("MISSING")]
        total_count = len(applicable)
        found_count = total_count - len(missing_fields)
        score = round((found_count / total_count) * 100) if total_count else 0
        is_compliant = len(missing_fields) == 0

        violations = []
        covered_keys = set()
        for key in missing_fields:
            covered_keys.add(key)
            label = key.replace("_", " ").title()
            violations.append(
                {
                    "field": key,
                    "rule_reference": RULE_REFERENCE_FALLBACKS.get(
                        key, "Legal Metrology (Packaged Commodities) Rules"
                    ),
                    "severity": _normalize_severity(key),
                    "explanation": f"Mandatory declaration ({label}) was not detected in the listing/label text.",
                }
            )

        existing_exp = {v["explanation"].strip().lower() for v in violations}
        for flag in [*rule_warnings, *prohibited_terms]:
            exp = str(flag.get("explanation", "")).strip()
            if not exp or exp.lower() in existing_exp:
                continue
            existing_exp.add(exp.lower())
            sev = str(flag.get("severity", "MEDIUM")).upper()
            if sev not in ("HIGH", "MEDIUM", "LOW"):
                sev = "MEDIUM"
            violations.append(
                {
                    "field": str(flag.get("field", "compliance_warning")),
                    "rule_reference": str(
                        flag.get("rule_reference", "Legal Metrology (Packaged Commodities) Rules, 2011")
                    ),
                    "severity": sev,
                    "explanation": exp,
                }
            )

        if len(missing_fields) == 0 and verify_on_box:
            readable = ", ".join(f.replace("_", " ") for f in verify_on_box)
            summary = (
                f"All mandatory listing declarations were detected. Verify {readable} "
                "on the physical package under Rule 6(2)."
            )
        elif len(missing_fields) == 0 and len(violations) == 0:
            summary = (
                "All mandatory declarations under the Legal Metrology (Packaged Commodities) "
                "Rules, 2011 were detected with no violations."
            )
        elif len(missing_fields) == 0 and len(violations) > 0:
            summary = (
                f"All mandatory declarations were detected, with {len(violations)} "
                "advisory warning(s) noted below."
            )
        else:
            summary = (
                f"Non-compliant under Legal Metrology (Packaged Commodities) Rules, 2011: "
                f"{len(missing_fields)} declaration(s) missing ({', '.join(missing_fields)})."
            )

        product_name = (payload.product_name or "").strip()
        if not product_name:
            for segment in (payload.extracted_text or "").split("|"):
                stripped = segment.strip()
                if stripped.startswith("PRODUCT_TITLE:"):
                    product_name = stripped.split("PRODUCT_TITLE:", 1)[1].strip()[:160]
                    break
        if not product_name:
            product_name = "Unnamed Commodity"

        return {
            "source_url": payload.source_url,
            "filename": payload.filename,
            "source_type": payload.source_type,
            "product_category": product_category,
            "extracted_text": payload.extracted_text,
            "rule_checks": rule_checks,
            "extracted_values": extracted_values,
            "rule_warnings": rule_warnings,
            "prohibited_terms": prohibited_terms,
            "exemptions": exemptions,
            "penalty_info": analysis.get("penalty_info"),
            "verdict": {
                "product_name": product_name,
                "is_compliant": is_compliant,
                "compliance_score": score,
                "missing_declarations": missing_fields,
                "violations": violations,
                "summary": summary,
            },
        }
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.get("/", include_in_schema=False)
def serve_dashboard():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/archive", include_in_schema=False)
def serve_archive():
    return FileResponse(STATIC_DIR / "archive.html")


@app.get("/analytics", include_in_schema=False)
def serve_analytics():
    return FileResponse(STATIC_DIR / "analytics.html")


@app.get("/health")
def health():
    return {"status": "ok", "service": "DecypherAPI"}


@app.get("/scans")
def list_scans():
    try:
        res = (
            supabase.table("compliance_scans")
            .select(
                "id, product_name, extracted_text, is_compliant, compliance_score, verdict_json, created_at"
            )
            .order("created_at", desc=True)
            .limit(20)
            .execute()
        )
        return res.data or []
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


_BOX_FIELD_PATTERNS: list[tuple[str, re.Pattern]] = [
    ("fssai_license", re.compile(r"\b(?:fssai|fssal|fssa1|fssat)\b|\blic\.?\s*no\.?\b|\blicense\s*no\.?\b|\b[12](?:[\s\-]*\d){13}\b", re.IGNORECASE)),
    ("mrp", re.compile(r"\b(?:mrp|m\.r\.p|max\.?\s+retail\s+price|rs\.?|inr|inclusive|incl\.?|all\s+taxes)\b|₹|अधिकतम\s+खुदरा\s+मूल्य|सभी\s+करों|करों\s+सहित", re.IGNORECASE)),
    ("mfg_date", re.compile(r"\bmfg(?!\.?\s*lic)\.?\b|\bmfd(?!\.?\s*lic)\.?\b|\bpkd(?!\.?\s*lic)\.?\b|\bdate\s+of\s+(?:manufacture|packing)\b|उत्पाद\s*तिथि|निर्माण\s*तिथि|पैकिंग\s*तिथि", re.IGNORECASE)),
    ("expiry_best_before", re.compile(r"\b(?:exp(?:iry|\.)?|best\s+before|use\s+by|sell\s+by|use\s+within)\b|अवसान\s*तिथि|वैधता", re.IGNORECASE)),
    ("net_quantity", re.compile(r"\bnet\s*(?:wt|weight|qty|quantity)\b|\b\d+(?:\.\d+)?\s*(?:g|gm|kg|ml|l|ltr|pcs|units|pack|tablets?|caps?|capsules?)\b", re.IGNORECASE)),
    ("manufacturer", re.compile(r"\b(?:mfg\.?\s*by|mfd\.?\s*by|manufactured\s+by|packed\s+by|marketed\s+by|brand)\b|\b[1-9]\d{5}\b", re.IGNORECASE)),
    ("customer_care", re.compile(r"\b(?:customer\s+care|consumer\s+care|toll[\s-]?free|helpline|1800[\s\-]?\d{3}[\s\-]?\d{3,4})\b|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}", re.IGNORECASE)),
    ("generic_name", re.compile(r"\b(?:biscuits?|cookies?|chocolate|snacks?|chips|namkeen|bakarwadi|noodles|tea|coffee|juice|milk|ghee|butter|cheese|oil|masala|flour|atta|rice|dal|sugar|salt|cereal|oats|honey|jam|sauce|tablets?|capsules?|syrup|ointment|cream|lotion|soap|shampoo|toothpaste|detergent|powder)\b", re.IGNORECASE)),
]


def _tag_ocr_box_field(text: str, product_category: str = "general") -> str | None:
    if product_category == "food" and extract_fssai_number(text):
        return "fssai_license"
    for field_name, pattern in _BOX_FIELD_PATTERNS:
        if field_name == "fssai_license" and product_category != "food":
            continue
        if pattern.search(text):
            return field_name
    return None


@app.post("/scan-url")
async def scan_url(payload: UrlScanRequest):
    try:
        t0 = time.perf_counter()
        scraped = scrape_product_page(payload.url)
        t1 = time.perf_counter()
        print(f"[1] HTML scrape: {t1 - t0:.2f}s")

        extracted_text = scraped["text"]
        image_urls = scraped.get("image_urls") or ([] if not scraped.get("image_url") else [scraped["image_url"]])
        analysis = analyze_declarations(extracted_text, source_type="url")
        rule_checks = analysis["rule_checks"]
        product_category = analysis["product_category"]
        extracted_values = analysis["extracted_values"]
        rule_warnings = analysis["rule_warnings"]
        prohibited_terms = analysis["prohibited_terms"]
        exemptions = analysis["exemptions"]

        # Best-effort concurrent gallery image download + fast resized OCR (never fails the URL audit)
        product_images = []
        raw_gallery_bytes: list[bytes] = []
        t_ocr_start = t1
        t_ocr_end = t1
        if image_urls:
            async def _fetch_image(client: httpx.AsyncClient, idx: int, img_url: str):
                try:
                    resp = await client.get(img_url)
                    if resp.status_code != 200 or not resp.content or len(resp.content) < 2048:
                        return None
                    raw_ct = resp.headers.get("content-type", "image/jpeg").split(";")[0].strip().lower()
                    if not raw_ct.startswith("image/"):
                        return None
                    return (idx, img_url, raw_ct, resp.content)
                except Exception:
                    return None

            t_dl_start = time.perf_counter()
            async with httpx.AsyncClient(
                follow_redirects=True,
                timeout=8.0,
                headers=DEFAULT_HEADERS,
            ) as client:
                fetched = await asyncio.gather(
                    *(_fetch_image(client, idx, img_url) for idx, img_url in enumerate(image_urls))
                )
            t_dl_end = time.perf_counter()
            print(f"[2] Image download ({len(image_urls)} URLs): {t_dl_end - t_dl_start:.2f}s")

            t_ocr_start = time.perf_counter()
            seen_hashes = set()
            cache_hits = 0
            for item in fetched:
                if item is None:
                    continue
                idx, img_url, raw_ct, img_bytes = item
                digest = hashlib.sha256(img_bytes).hexdigest()
                if digest in seen_hashes:
                    continue
                seen_hashes.add(digest)
                try:
                    ocr_result = get_cached_ocr(img_url) or get_cached_ocr(digest)
                    if ocr_result is not None:
                        cache_hits += 1
                    else:
                        # Keep up to 1200px so tiny 14-digit FSSAI numbers remain sharp
                        resized_img = prepare_gallery_image(img_bytes, max_dim=1200)
                        ocr_result = extract_text_with_boxes(resized_img, fast=True)
                        set_cached_ocr(img_url, ocr_result)
                        set_cached_ocr(digest, ocr_result)
                    b64 = base64.b64encode(img_bytes).decode("ascii")
                    data_url = f"data:{raw_ct};base64,{b64}"
                    tagged_boxes = [
                        {
                            **box,
                            "field": _tag_ocr_box_field(box["text"], product_category),
                        }
                        for box in ocr_result["boxes"]
                    ]
                    label = f"Image {idx + 1} (Front)" if idx == 0 else f"Image {idx + 1}"
                    raw_gallery_bytes.append(img_bytes)
                    product_images.append(
                        {
                            "label": label,
                            "image_url": img_url,
                            "data_url": data_url,
                            "ocr_boxes": tagged_boxes,
                            "image_size": {
                                "width": ocr_result["image_width"],
                                "height": ocr_result["image_height"],
                            },
                        }
                    )
                except Exception:
                    continue
            t_ocr_end = time.perf_counter()
            cache_note = f", {cache_hits} cached" if cache_hits else ""
            print(f"[3] Gallery OCR ({len(product_images)} images{cache_note}): {t_ocr_end - t_ocr_start:.2f}s")
        else:
            print("[2] Image download: 0.00s (no image URLs)")
            print("[3] Gallery OCR: 0.00s (skipped)")

        # Include ALL extracted OCR box text (ignoring confidence) in GALLERY LABEL OCR
        gallery_ocr_lines = []
        seen_ocr_lines = set()
        for img_idx, img_item in enumerate(product_images):
            for box in img_item["ocr_boxes"]:
                conf = float(box.get("confidence", 0.0))
                line = str(box.get("text", "")).strip()
                if not line:
                    continue
                norm_line = line.lower()
                if any(tok in norm_line for tok in ("fss", "lic", "100", "115")):
                    print(f"[OCR DEBUG] img={img_idx + 1} conf={conf:.2f} text={line!r}")
                if norm_line not in seen_ocr_lines:
                    seen_ocr_lines.add(norm_line)
                    gallery_ocr_lines.append(line)

        if gallery_ocr_lines:
            extracted_text = (
                f"{extracted_text} | --- GALLERY LABEL OCR --- | {' | '.join(gallery_ocr_lines)}"
            )
            analysis = analyze_declarations(extracted_text, source_type="url")
            rule_checks = analysis["rule_checks"]
            product_category = analysis["product_category"]
            extracted_values = analysis["extracted_values"]
            rule_warnings = analysis["rule_warnings"]
            prohibited_terms = analysis["prohibited_terms"]
            exemptions = analysis["exemptions"]

        # Targeted contrast fallback ONLY when a food URL audit still misses fssai_license
        if (
            product_category == "food"
            and rule_checks.get("fssai_license") == "MISSING"
            and product_images
            and raw_gallery_bytes
        ):
            best_idx = max(range(len(product_images)), key=lambda i: len(product_images[i]["ocr_boxes"]))
            try:
                t_fb_start = time.perf_counter()
                contrast_img = prepare_contrast_image(raw_gallery_bytes[best_idx], max_dim=1600)
                fb_result = extract_text_with_boxes(contrast_img, fast=True)
                fb_lines = []
                fb_tagged = []
                found_fssai_box = False
                for box in fb_result["boxes"]:
                    line = str(box.get("text", "")).strip()
                    if not line:
                        continue
                    norm_line = line.lower()
                    if any(tok in norm_line for tok in ("fss", "lic", "100", "115")):
                        print(f"[OCR FALLBACK] img={best_idx + 1} conf={box.get('confidence', 0.0):.2f} text={line!r}")
                    tag = _tag_ocr_box_field(line, product_category)
                    if tag == "fssai_license":
                        found_fssai_box = True
                    fb_tagged.append({**box, "field": tag})
                    if norm_line not in seen_ocr_lines:
                        seen_ocr_lines.add(norm_line)
                        fb_lines.append(line)

                if found_fssai_box:
                    product_images[best_idx]["ocr_boxes"] = fb_tagged
                    product_images[best_idx]["image_size"] = {
                        "width": fb_result["image_width"],
                        "height": fb_result["image_height"],
                    }

                if fb_lines:
                    extracted_text = (
                        f"{extracted_text} | --- FSSAI CONTRAST FALLBACK --- | {' | '.join(fb_lines)}"
                    )
                    analysis = analyze_declarations(extracted_text, source_type="url")
                    rule_checks = analysis["rule_checks"]
                    product_category = analysis["product_category"]
                    extracted_values = analysis["extracted_values"]
                    rule_warnings = analysis["rule_warnings"]
                    prohibited_terms = analysis["prohibited_terms"]
                    exemptions = analysis["exemptions"]
                print(f"[3b] FSSAI contrast fallback (img={best_idx + 1}): {time.perf_counter() - t_fb_start:.2f}s")
            except Exception as fb_err:
                print(f"[3b] FSSAI contrast fallback skipped: {fb_err}")

        first_image = product_images[0] if product_images else None
        t_rag_start = time.perf_counter()
        verdict = evaluate_compliance(
            extracted_text,
            rule_checks,
            product_category=product_category,
            rule_warnings=rule_warnings,
            prohibited_terms=prohibited_terms,
            exemptions=exemptions,
            source_type="url",
        )
        t_rag_end = time.perf_counter()
        print(f"[4] RAG/Ollama evaluation: {t_rag_end - t_rag_start:.2f}s")
        return {
            "source_url": payload.url,
            "source_type": "url",
            "product_category": product_category,
            "extracted_text": extracted_text,
            "rule_checks": rule_checks,
            "extracted_values": extracted_values,
            "rule_warnings": rule_warnings,
            "prohibited_terms": prohibited_terms,
            "exemptions": exemptions,
            "image_url": first_image["image_url"] if first_image else (image_urls[0] if image_urls else None),
            "image_urls": image_urls,
            "product_images": product_images,
            "product_image_data_url": first_image["data_url"] if first_image else None,
            "ocr_boxes": first_image["ocr_boxes"] if first_image else [],
            "image_size": first_image["image_size"] if first_image else None,
            "verdict": verdict.model_dump(),
        }
    except ValueError as e:
        raise HTTPException(status_code=400, detail=str(e))
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))


@app.post("/analyze-image")
async def analyze_image(
    files: list[UploadFile] | None = File(default=None),
    file: UploadFile | None = File(default=None),
):
    try:
        uploads: list[UploadFile] = []
        if files:
            uploads.extend(files)
        if file is not None:
            uploads.append(file)

        if not uploads:
            raise HTTPException(status_code=400, detail="Please upload at least one image file.")

        if len(uploads) > 4:
            raise HTTPException(status_code=400, detail="Please upload at most 4 label images per audit.")

        raw_items = []
        text_sections = []
        use_fast = len(uploads) > 1

        for idx, upload in enumerate(uploads):
            ct = (upload.content_type or "").split(";")[0].strip().lower()
            if not ct.startswith("image/"):
                raise HTTPException(
                    status_code=400,
                    detail=f"File '{upload.filename or f'image_{idx + 1}'}' is not a valid image.",
                )
            image_bytes = await upload.read()
            if not image_bytes:
                raise HTTPException(
                    status_code=400,
                    detail=f"File '{upload.filename or f'image_{idx + 1}'}' is empty.",
                )
            digest = hashlib.sha256(image_bytes).hexdigest()
            ocr_result = get_cached_ocr(digest)
            if ocr_result is None:
                processed = preprocess_image(image_bytes)
                ocr_result = extract_text_with_boxes(processed, fast=use_fast)
                set_cached_ocr(digest, ocr_result)
            b64 = base64.b64encode(image_bytes).decode("ascii")
            data_url = f"data:{ct};base64,{b64}"
            label = f"Image {idx + 1} (Front)" if idx == 0 else f"Image {idx + 1}"
            raw_items.append(
                {
                    "label": label,
                    "filename": upload.filename,
                    "data_url": data_url,
                    "ocr_result": ocr_result,
                }
            )
            if ocr_result["text"]:
                text_sections.append(f"--- LABEL IMAGE {idx + 1} --- | {ocr_result['text']}")

        extracted_text = " | ".join(text_sections)
        analysis = analyze_declarations(extracted_text, source_type="image")
        rule_checks = analysis["rule_checks"]
        product_category = analysis["product_category"]
        extracted_values = analysis["extracted_values"]
        rule_warnings = analysis["rule_warnings"]
        prohibited_terms = analysis["prohibited_terms"]
        exemptions = analysis["exemptions"]

        product_images = []
        for item in raw_items:
            ocr_result = item["ocr_result"]
            tagged_boxes = [
                {
                    **box,
                    "field": _tag_ocr_box_field(box["text"], product_category),
                }
                for box in ocr_result["boxes"]
            ]
            product_images.append(
                {
                    "label": item["label"],
                    "image_url": None,
                    "data_url": item["data_url"],
                    "ocr_boxes": tagged_boxes,
                    "image_size": {
                        "width": ocr_result["image_width"],
                        "height": ocr_result["image_height"],
                    },
                }
            )

        first_image = product_images[0] if product_images else None
        verdict = evaluate_compliance(
            extracted_text,
            rule_checks,
            product_category=product_category,
            rule_warnings=rule_warnings,
            prohibited_terms=prohibited_terms,
            exemptions=exemptions,
            source_type="image",
        )
        filename_label = (
            uploads[0].filename
            if len(uploads) == 1
            else f"{len(uploads)} label images"
        )
        return {
            "filename": filename_label,
            "source_type": "image",
            "product_category": product_category,
            "extracted_text": extracted_text,
            "rule_checks": rule_checks,
            "extracted_values": extracted_values,
            "rule_warnings": rule_warnings,
            "prohibited_terms": prohibited_terms,
            "exemptions": exemptions,
            "product_images": product_images,
            "product_image_data_url": first_image["data_url"] if first_image else None,
            "ocr_boxes": first_image["ocr_boxes"] if first_image else [],
            "image_size": first_image["image_size"] if first_image else None,
            "verdict": verdict.model_dump(),
        }
    except HTTPException:
        raise
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e))