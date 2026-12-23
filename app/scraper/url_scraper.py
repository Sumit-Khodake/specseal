import re
import httpx
from bs4 import BeautifulSoup

DEFAULT_HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) "
        "AppleWebKit/537.36 (KHTML, like Gecko) "
        "Chrome/131.0.0.0 Safari/537.36"
    ),
    "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8",
    "Accept-Language": "en-IN,en;q=0.9",
}

CAPTCHA_PATTERNS = re.compile(
    r"(captcha|verify you are human|are you a robot|robot check|cf-challenge|attention required)",
    re.IGNORECASE,
)

PRIORITY_SELECTORS = [
    "#feature-bullets",
    "#productDetails_feature_div",
    "#detailBullets_feature_div",
    "#important-information",
    "#aplus",
    '[data-feature-name="ingredients"]',
]

MAX_TEXT_LENGTH = 20000
MIN_TEXT_LENGTH = 40


def _collapse_ws(value: str) -> str:
    cleaned = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", value)
    return re.sub(r"\s+", " ", cleaned).strip()


def _collect_segments(node, seen: set[str]) -> list[str]:
    segments: list[str] = []
    for segment in node.stripped_strings:
        collapsed = _collapse_ws(segment)
        if not collapsed or collapsed in seen:
            continue
        seen.add(collapsed)
        segments.append(collapsed)
    return segments


_SKIP_IMG_SUBSTRINGS = (
    "grey-pixel",
    "transparent-pixel",
    "sprite",
    "1x1",
    "play-icon",
    "play_icon",
    "video",
    "360",
    "spin",
    "pk-play",
    "icon",
)

_AMAZON_HIRES_RE = re.compile(
    r'"hiRes"\s*:\s*"(https://m\.media-amazon\.com/images/I/[^"]+)"'
)
_AMAZON_LARGE_RE = re.compile(
    r'"large"\s*:\s*"(https://m\.media-amazon\.com/images/I/[^"]+)"'
)
_AMAZON_SIZE_TOKEN_RE = re.compile(r"\._[A-Z0-9,_]+_\.")
_AMAZON_ID_RE = re.compile(r"/images/I/([^./?]+)")


def _normalize_image_url(raw_url: str | None) -> str | None:
    if not raw_url:
        return None
    u = raw_url.replace("\\/", "/").strip()
    if u.startswith("//"):
        u = "https:" + u
    if not u.startswith(("http://", "https://")):
        return None
    lower = u.lower()
    if any(skip in lower for skip in _SKIP_IMG_SUBSTRINGS):
        return None
    return u


def _image_dedup_key(url: str) -> str:
    m = _AMAZON_ID_RE.search(url)
    if m:
        return f"amz:{m.group(1)}"
    return url.split("?")[0]


def _upgrade_amazon_thumb(url: str) -> str:
    if "media-amazon.com/images/I/" in url:
        return _AMAZON_SIZE_TOKEN_RE.sub("._SL1000_.", url)
    return url


def extract_product_images(html: str, soup: BeautifulSoup, max_images: int = 3) -> list[str]:
    """Extract up to max_images deduplicated high-resolution product gallery URLs."""
    results: list[str] = []
    seen: set[str] = set()

    def _add(raw: str | None, upgrade: bool = False) -> bool:
        if len(results) >= max_images:
            return False
        candidate = _normalize_image_url(raw)
        if not candidate:
            return False
        if upgrade:
            candidate = _upgrade_amazon_thumb(candidate)
        key = _image_dedup_key(candidate)
        if key in seen:
            return False
        seen.add(key)
        results.append(candidate)
        return True

    # 1. Amazon gallery JSON (hiRes first, then large) preserving gallery order
    for pattern in (_AMAZON_HIRES_RE, _AMAZON_LARGE_RE):
        for match in pattern.finditer(html or ""):
            _add(match.group(1))
            if len(results) >= max_images:
                return results

    # 2. Thumbnail strip fallback (#altImages img / .imageThumbnail img)
    if not results:
        for img in soup.select("#altImages img, .imageThumbnail img"):
            classes = " ".join(img.get("class") or []).lower()
            alt = (img.get("alt") or "").lower()
            if any(k in classes or k in alt for k in ("video", "play", "360", "spin")):
                continue
            _add(img.get("src"), upgrade=True)
            if len(results) >= max_images:
                return results

    # 3. Generic fallback: landingImage -> og:image -> imgBlkFront / large main img
    landing = soup.find("img", id="landingImage")
    if landing:
        _add(landing.get("data-old-hires") or landing.get("src"))

    og_img = soup.find("meta", attrs={"property": "og:image"})
    if og_img and og_img.get("content"):
        _add(og_img.get("content"))

    if not results:
        blk_front = soup.find("img", id="imgBlkFront")
        if blk_front:
            _add(blk_front.get("src"))

    if not results:
        for selector in ("#imgTagWrapperId img", "#imageBlock img", "#main-image-container img", "main img", "body img"):
            for img in soup.select(selector):
                width_attr = str(img.get("width", "")).strip()
                height_attr = str(img.get("height", "")).strip()
                try:
                    if width_attr and int(re.sub(r"\D", "", width_attr) or 0) < 120:
                        continue
                    if height_attr and int(re.sub(r"\D", "", height_attr) or 0) < 120:
                        continue
                except ValueError:
                    pass
                if _add(img.get("data-old-hires") or img.get("src")) and len(results) >= max_images:
                    return results

    return results


def scrape_product_page(url: str) -> dict:
    cleaned_url = (url or "").strip()
    if not cleaned_url.startswith(("http://", "https://")):
        raise ValueError("Invalid URL. Please enter a full URL starting with http:// or https://.")

    try:
        with httpx.Client(follow_redirects=True, timeout=15.0, headers=DEFAULT_HEADERS) as client:
            resp = client.get(cleaned_url)
    except httpx.TimeoutException as exc:
        raise ValueError("Request timed out while fetching the listing page.") from exc
    except httpx.RequestError as exc:
        raise ValueError(f"Could not fetch the URL: {exc}") from exc

    if resp.status_code in (403, 503):
        raise ValueError(
            f"The site blocked automated access (HTTP {resp.status_code}). "
            "Try uploading a screenshot of the product label instead."
        )
    if resp.status_code >= 400:
        raise ValueError(f"Failed to fetch listing page (HTTP {resp.status_code}).")

    soup = BeautifulSoup(resp.text, "html.parser")
    image_urls = extract_product_images(resp.text, soup, max_images=3)

    for tag in soup.find_all(["script", "style", "noscript", "svg", "nav", "footer"]):
        tag.decompose()

    product_title_el = soup.find("span", id="productTitle")
    product_title_dom = _collapse_ws(product_title_el.get_text(" ", strip=True)) if product_title_el else ""

    title_text = _collapse_ws(soup.title.get_text(" ", strip=True)) if soup.title else ""

    og_title_tag = soup.find("meta", attrs={"property": "og:title"})
    og_title = _collapse_ws(og_title_tag.get("content", "")) if og_title_tag and og_title_tag.get("content") else ""

    desc_tag = soup.find("meta", attrs={"name": "description"})
    description = _collapse_ws(desc_tag.get("content", "")) if desc_tag and desc_tag.get("content") else ""

    primary_product_title = product_title_dom or og_title or title_text

    seen: set[str] = set()
    parts: list[str] = []

    if primary_product_title:
        seen.add(primary_product_title)
        parts.append(f"PRODUCT_TITLE: {primary_product_title}")

    for label, value in (
        ("Title", title_text if title_text != primary_product_title else ""),
        ("OG Title", og_title if og_title not in (primary_product_title, title_text) else ""),
        ("Description", description),
    ):
        if value:
            seen.add(value)
            parts.append(f"{label}: {value}")

    # Prioritize Amazon / e-commerce product detail containers first
    priority_segments: list[str] = []
    for selector in PRIORITY_SELECTORS:
        for container in soup.select(selector):
            priority_segments.extend(_collect_segments(container, seen))

    if priority_segments:
        parts.append(" | ".join(priority_segments))

    body_source = soup.body if soup.body else soup
    body_segments = _collect_segments(body_source, seen)
    if body_segments:
        parts.append(" | ".join(body_segments))

    combined = _collapse_ws(" | ".join(parts))

    if len(combined) < 400 and CAPTCHA_PATTERNS.search(combined):
        raise ValueError(
            "The site returned a CAPTCHA or bot-verification page instead of the product listing. "
            "Try uploading a screenshot of the product label instead."
        )

    if title_text and CAPTCHA_PATTERNS.search(title_text):
        raise ValueError(
            "The site returned a CAPTCHA or robot-check page. "
            "Try uploading a screenshot of the product label instead."
        )

    if len(combined) < MIN_TEXT_LENGTH:
        raise ValueError(
            "The page returned less than 40 characters of readable product text. "
            "It may require JavaScript rendering or block automated fetches."
        )

    return {
        "text": combined[:MAX_TEXT_LENGTH],
        "image_urls": image_urls,
        "image_url": image_urls[0] if image_urls else None,
    }


def scrape_product_url(url: str) -> str:
    return scrape_product_page(url)["text"]
