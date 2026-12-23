import re

# Month names (full & abbreviated) for OCR-tolerant date matching
_MONTH_PATTERN = (
    r"(?:jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|"
    r"jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)"
)

# Month-year and day-month-year formats tolerant of spaces, dots, slashes, dashes
_DATE_VALUE_PATTERN = (
    rf"(?:"
    rf"\d{{1,2}}\s*[./-]\s*\d{{1,2}}\s*[./-]\s*(?:20)?\d{{2}}"
    rf"|\d{{1,2}}\s*[./-]\s*(?:20)?\d{{2}}"
    rf"|{_MONTH_PATTERN}\.?\s*[,./-]?\s*(?:20)?\d{{2}}"
    rf"|\d{{1,2}}\s*[-./ ]\s*{_MONTH_PATTERN}\.?\s*[,./ -]?\s*(?:20)?\d{{2}}"
    rf")"
)

_MFG_LABEL_RE = re.compile(
    r"(?:"
    r"\bmfg(?!\.?\s*lic)\.?\s*(?:date|dt\.?|on)?\b"
    r"|\bmfd(?!\.?\s*lic)\.?\s*(?:date|dt\.?|on)?\b"
    r"|\bdate\s+of\s+(?:manufacture|mfg\.?|mfd\.?|packing|pkd\.?)\b"
    r"|\bmanufactured\s+(?:date|on)\b"
    r"|\bpkd(?!\.?\s*lic)\.?\s*(?:date|dt\.?|on)?\b"
    r"|\bpacked\s+(?:date|on)\b"
    r"|उत्पाद\s*तिथि"
    r"|निर्माण\s*तिथि"
    r"|पैकिंग\s*तिथि"
    r")",
    re.IGNORECASE,
)

_EXP_LABEL_RE = re.compile(
    r"(?:"
    r"\bexp(?:iry|\.)?\s*(?:date|dt\.?|on)?\b"
    r"|\bdate\s+of\s+expiry\b"
    r"|\bbest\s+before\b"
    r"|\buse\s+by\b"
    r"|\bsell\s+by\b"
    r"|\buse\s+within\b"
    r"|अवसान\s*तिथि"
    r"|वैधता"
    r")",
    re.IGNORECASE,
)

_DURATION_RE = re.compile(
    r"(?:best\s+before|use\s+within|shelf\s+life(?:\s*[:\-])?)\s+"
    r"(?:(\d{1,3})\s*(?:months?|mos?|years?|yrs?|days?)"
    r"|(?:three|six|nine|twelve|eighteen|twenty[\s-]?four)\s+(?:months?|years?|days?))",
    re.IGNORECASE,
)

_DATE_NEAR_RE = re.compile(rf"[:\-]?\s*({_DATE_VALUE_PATTERN})", re.IGNORECASE)

_INGREDIENTS_KEYWORD_RE = re.compile(
    r"(?:"
    r"each\s+(?:film\s+coated\s+|uncoated\s+|hard\s+gelatin\s+)?(?:tablet|capsule)\s+contains?"
    r"|active\s+ingredients?"
    r"|ingredient\s+list"
    r"|ingredients?\s*[:|\-]"
    r"|composition\s*[:|\-]"
    r"|excipients\b"
    r"|सामग्री"
    r")\s*[:\-|]?\s*",
    re.IGNORECASE,
)

_METADATA_ONLY_RE = re.compile(
    r"^(?:vegetarian|non[\s-]?vegetarian|non[\s-]?veg|veg|vegan|eggless|"
    r"gluten[\s-]?free|dairy[\s-]?free|sugar[\s-]?free|features?|none|n/?a)$",
    re.IGNORECASE,
)

_SECTION_STOP_RE = re.compile(
    r"(?:\||\n|\b(?:nutritional?\s+(?:info(?:rmation)?|facts)|allergen\s+info|storage\s*[:\-]|"
    r"directions?\s+(?:for|of)\s+use|dosage\s*[:\-]|warning|caution|keep\s+out\s+of\s+reach|"
    r"manufactured\s+by|packed\s+by|marketed\s+by|mfd\.?\s*by|fssai|customer\s+care|"
    r"consumer\s+care|net\s+(?:wt|weight|qty|quantity)|mrp\b|m\.r\.p\b|batch\s+no|"
    r"mfg\.?\s*date|exp(?:iry|\.)?\s*date|best\s+before|country\s+of\s+origin)\b)",
    re.IGNORECASE,
)

_MEDICINE_CUES_RE = re.compile(
    r"(?:"
    r"\btablets?\b|\bcapsules?\b|\bsyrup\b|\bdosage\b|\bprescription\b|"
    r"registered\s+medical\s+practitioner|\bschedule\s+h1?\b|"
    r"\bexcipients?\b|each\s+film\s+coated\s+tablet|\bbatch\s*no\b"
    r")",
    re.IGNORECASE,
)

_FOOD_CUES_RE = re.compile(
    r"(?:"
    r"\bfssai\b|\bnutrition(?:al)?\b|\bkcal\b|\benergy\b|\bprotein\b|"
    r"\bcarbohydrates?\b|\bsodium\b|\bcholesterol\b|\bsugar\b|\btotal\s+fat\b|"
    r"\bsaturated\s+fat\b|\btrans\s+fat\b|\ballergen\b|\bedible\b|"
    r"\bsoya\b|\bsticks?\b|\bnamkeen\b|\bbhujia\b|\bbakarwadi\b|\bchips\b|\bcrisps\b|"
    r"\bbiscuits?\b|\bcookies?\b|\bcrackers?\b|\bwafers?\b|\bchocolate\b|\bcandy\b|"
    r"\bsnacks?\b|\bmixture\b|\bsev\b|\bmurukku\b|\bkhakhra\b|\bsweets?\b|"
    r"\bpeanuts?\b|\bgroundnuts?\b|\balmonds?\b|\bcashews?\b|\bnuts\b|\bseeds\b|"
    r"\batta\b|\bflour\b|\brice\b|\bdal\b|\bmasala\b|\bspices?\b|"
    r"\bsauce\b|\bketchup\b|\bjam\b|\bhoney\b|\btea\b|\bcoffee\b|"
    r"\bjuice\b|\bdrink\b|\bbeverage\b|\bnoodles?\b|\bpasta\b|\bcereal\b|\boats\b|"
    r"\bbar\b|\bfood\b|\bcooking\s+oil\b|\bmilk\b|"
    r"\bnon[\s-]?veg\b|\bvegetarian\b|\bveg\b"
    r")",
    re.IGNORECASE,
)

_FOOD_SIGNAL_FALLBACK_RE = re.compile(
    r"(?:"
    r"\bfssai\b"
    r"|\bfssai\s+lic(?:ense|ence|\.)?"
    r"|\bnutrition\s+facts\b"
    r"|\bnutritional\s+information\b"
    r"|\benergy\s*\(?\s*kcal\s*\)?"
    r"|\btrans\s+fat\b"
    r"|grocery\s*(?:&|and)\s*gourmet\s+foods?"
    r")",
    re.IGNORECASE,
)

_FSSAI_EXPLICIT_RE = re.compile(
    r"\b(?:fssai|lic\.?\s*no\.?)[:\s#.\-]*(\d{14})\b",
    re.IGNORECASE,
)

_FSSAI_NEAR_RE = re.compile(r"\b([12]\d{13})\b")

# Rule 2(m) & 6(1)(e): MRP & tax-inclusive clause (with OCR-tolerant English & Hindi cues)
_MRP_PRICE_RE = re.compile(
    r"\b(?:mrp|m\.r\.p|max\.?\s+retail\s+price|rs\.?|inr)\b|₹|अधिकतम\s+खुदरा\s+मूल्य",
    re.IGNORECASE,
)
_TAX_INCLUSIVE_RE = re.compile(
    r"\b(?:inclusive|incl\.?|all\s+taxes)\b|सभी\s+करों|करों\s+सहित",
    re.IGNORECASE,
)

# Rule 6(1)(a) & Rule 10(1): Manufacturer / Packer & 6-digit Indian PIN code
_MANUFACTURER_RE = re.compile(
    r"\b(?:mfg\.?\s*by|mfd\.?\s*by|manufactured\s+by|packed\s+by|marketed\s+by|brand)\b",
    re.IGNORECASE,
)
_INDIAN_PIN_RE = re.compile(r"\b[1-9]\d{5}\b")

# Rule 6(2): Customer care phone & email
_CUSTOMER_CARE_LABEL_RE = re.compile(
    r"\b(?:customer\s+care|consumer\s+care|toll[\s-]?free|helpline)\b",
    re.IGNORECASE,
)
_PHONE_RE = re.compile(
    r"\b(?:1800[\s\-]?\d{3}[\s\-]?\d{3,4}|(?:\+91[\s\-]?)?[6-9]\d{9})\b"
)
_EMAIL_RE = re.compile(r"[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}")

# Rule 6(1)(b): Common / generic commodity name
_GENERIC_TITLE_RE = re.compile(
    r"(?:product_title|title|product\s+name|common\s+name|generic\s+name)\s*[:\-]\s*([^|\n]{3,90})",
    re.IGNORECASE,
)
_GENERIC_NOUNS_RE = re.compile(
    r"\b(?:biscuits?|cookies?|chocolate|snacks?|chips|namkeen|noodles|pasta|tea|coffee|"
    r"juice|beverage|drink|milk|ghee|butter|cheese|cooking\s+oil|oil|masala|spices?|"
    r"flour|atta|rice|dal|sugar|salt|cereal|oats|honey|jam|sauce|ketchup|soup|"
    r"tablets?|capsules?|syrup|ointment|cream|lotion|soap|shampoo|conditioner|"
    r"toothpaste|detergent|powder|spray|gel|serum|bottle|mug|kettle|charger|bulb)\b",
    re.IGNORECASE,
)

# Rule 6(1)(a) & 10(1): Imported package cues
_INVISIBLE_UNICODE_RE = re.compile(r"[\u200b-\u200f\u202a-\u202e\ufeff]")
_IMPORTED_TRIGGER_RE = re.compile(r"\bimported\s+(?:product|by|from)\b", re.IGNORECASE)
_IMPORTER_RE = re.compile(r"\b(?:imported\s+by|importer)\b", re.IGNORECASE)
_DOMESTIC_ORIGIN_RE = re.compile(r"\bcountry\s+of\s+origin[\s:|,-]*india\b", re.IGNORECASE)
_FOREIGN_ORIGIN_RE = re.compile(
    r"\bcountry\s+of\s+origin[\s:|,-]+(?:"
    r"china|usa|u\.s\.a\.?|united\s+states|america|uk|u\.k\.?|united\s+kingdom|england|"
    r"germany|japan|belgium|switzerland|france|italy|spain|netherlands|holland|"
    r"thailand|vietnam|indonesia|malaysia|singapore|sri\s+lanka|nepal|bangladesh|"
    r"south\s+korea|korea|taiwan|australia|new\s+zealand|canada|turkey|uae|dubai|"
    r"brazil|poland|denmark|sweden|austria|mexico|egypt|philippines|hong\s+kong|"
    r"russia|greece|portugal|ireland|norway|finland|czech|hungary|romania|"
    r"south\s+africa|argentina|chile|colombia|peru|saudi\s+arabia|israel|jordan"
    r")\b",
    re.IGNORECASE,
)

# Prohibited / misleading terms (Rule 12(6), 13(4), 11(4) & Third Schedule)
_MISLEADING_QTY_RE = re.compile(
    r"\b(?:about|approximately|approx\.?|minimum|not\s+less\s+than|average)\s+"
    r"\d+(?:\.\d+)?\s*(?:g|gm|gms|grams?|kg|kgs|ml|l|ltr|litres?|liters?|pcs|units?|pack)\b",
    re.IGNORECASE,
)
_NON_SI_COUNT_RE = re.compile(
    r"\b(?:great\s+gross|dozen|score|gross)\b",
    re.IGNORECASE,
)
_WHEN_PACKED_RE = re.compile(r"\bwhen\s+packed\b", re.IGNORECASE)
_WHEN_PACKED_EXEMPT_COMMODITY_RE = re.compile(
    r"\b(?:soap|soaps|lotion|lotions|cream|creams)\b",
    re.IGNORECASE,
)

# Exemption detection helpers (Rule 26(a), 3(a), 3(b), 26(c))
_NET_QTY_VALUE_RE = re.compile(
    r"\b(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|kg|kgs|ml|l|ltr|litre|litres|liter|liters)\b",
    re.IGNORECASE,
)
_CEMENT_FERTILIZER_RE = re.compile(r"\b(?:cement|fertilizer|fertiliser|urea)\b", re.IGNORECASE)
_INDUSTRIAL_INSTITUTIONAL_RE = re.compile(
    r"\b(?:industrial\s+consumer|institutional\s+consumer|not\s+for\s+retail\s+sale|"
    r"for\s+institutional\s+use|for\s+hotels?|for\s+hospitals?|railways|airways)\b",
    re.IGNORECASE,
)
_DPCO_RE = re.compile(r"\b(?:dpco|scheduled\s+formulation|non[\s-]?scheduled\s+formulation)\b", re.IGNORECASE)


_CONSUMABLE_CATEGORIES = {"food", "beverage", "cosmetic", "medicine", "pharma"}

_COSMETIC_CUES_RE = re.compile(
    r"(?:"
    r"\bshampoo\b|\bconditioner\b|\bsoap\b|\blotion\b|\bcream\b|\bserum\b|"
    r"\bface\s*wash\b|\bmoisturizer\b|\bmoisturiser\b|\bperfume\b|\bdeodorant\b|"
    r"\bcosmetics?\b|\btoothpaste\b|\bskincare\b|\bhair\s*oil\b|\bsunscreen\b|"
    r"\bbody\s*wash\b|\bcleanser\b|\blipc?are\b|\bmakeup\b"
    r")",
    re.IGNORECASE,
)


_ELECTRONICS_GENERAL_RE = re.compile(
    r"(?:"
    r"\busb[\s\-]?[ac]?\b|\btype[\s\-]?c\b|\bhdmi\b|\badapter\b|\bhub\b|"
    r"\bcharger\b|\bcable\b|\bbluetooth\b|\bwireless\b|\blaptop\b|\bmacbook\b|"
    r"\bkeyboard\b|\bmouse\b|\bssd\b|\bearbuds?\b|\bheadphones?\b|\bspeaker\b|"
    r"\bpower\s+bank\b|\bphone\s+case\b|\bmonitor\b|\brouter\b|\btripod\b|"
    r"\bethernet\b|\bsd\s+card\b|\bhardware\b|\bmousepad\b|\bbracket\b|"
    r"\bbackpack\b|\bbag\b|\bshoes?\b|\bsneakers?\b|\bshirt\b|\bt[\s\-]?shirt\b|"
    r"\bjeans\b|\bjacket\b|\bsports?\b|\bracket\b|\bbat\b|\bdumbbell\b"
    r")",
    re.IGNORECASE,
)


def _extract_classification_text(text: str) -> str:
    """Use PRODUCT_TITLE / Title first so Amazon sidebars, footers, and related items never poison category."""
    if not text:
        return ""
    body = text.split("--- GALLERY LABEL OCR ---", 1)[0]
    titles = [m.group(1).strip() for m in _TITLE_SEGMENT_RE.finditer(body) if m.group(1).strip()]
    if titles:
        return " | ".join(titles)
    # Fallback for non-URL / OCR label uploads: still ignore appended gallery separator
    return body[:500]


def detect_product_category(text: str) -> str:
    """Classify product text as 'food', 'medicine', 'cosmetic', or 'general' using title/primary text first."""
    if not text:
        return "general"

    primary = _extract_classification_text(text)

    # Electronics, hardware, apparel, and sports cues in the title always classify as 'general'
    # (prevents phrases like 'compatible with tablets' from misclassifying hubs/cables as medicine).
    if _ELECTRONICS_GENERAL_RE.search(primary):
        return "general"

    food_hits = len(_FOOD_CUES_RE.findall(primary))
    medicine_hits = len(_MEDICINE_CUES_RE.findall(primary))
    cosmetic_hits = len(_COSMETIC_CUES_RE.findall(primary))

    # Check COSMETIC / PERSONAL CARE BEFORE FOOD so words like 'protein' or 'oil'
    # in shampoo/conditioner/lotion titles never misclassify them as food.
    if cosmetic_hits >= 1:
        return "cosmetic"

    # Check food cues next so nutrition-table units (e.g. sodium mg) never classify a snack as medicine.
    if food_hits >= 1:
        if (
            medicine_hits >= 2
            and not re.search(r"\bfssai\b", primary, re.IGNORECASE)
            and re.search(
                r"\b(?:prescription|registered\s+medical\s+practitioner|schedule\s+h1?|each\s+film\s+coated\s+tablet)\b",
                primary,
                re.IGNORECASE,
            )
        ):
            return "medicine"
        return "food"

    if medicine_hits >= 1:
        return "medicine"

    # Signal-based fallback on full extracted body (excluding gallery OCR noise? no, FSSAI/nutrition in body counts too)
    if _FOOD_SIGNAL_FALLBACK_RE.search(text):
        return "food"

    return "general"


_OCR_DIGIT_TRANSLATION = str.maketrans({"O": "0", "o": "0", "I": "1", "l": "1", "|": "1"})


def _normalize_ocr_digits(snippet: str) -> str:
    return re.sub(r"[\s\-]+", "", snippet.translate(_OCR_DIGIT_TRANSLATION))


def extract_fssai_number(text: str) -> str | None:
    """Extract an OCR-tolerant 12-14 digit FSSAI license number (handles spaces/hyphens and O->0, I/l->1)."""
    if not text:
        return None

    m = _FSSAI_EXPLICIT_RE.search(text)
    if m:
        return m.group(1)

    # Search near explicit 'fssai' or 'lic. no.' keywords (within 45 chars) with OCR digit normalization
    for ctx_match in re.finditer(r"\b(?:fssai|lic\.?\s*no\.?|lic\.?|license|licence)\b", text, re.IGNORECASE):
        window = text[ctx_match.end() : ctx_match.end() + 45]
        # Grab digit-like runs (allowing spaces/hyphens and common OCR slips O, I, l)
        for token in re.finditer(r"[0-9OIl|\s\-]{10,24}", window):
            compact = _normalize_ocr_digits(token.group(0))
            m14 = re.search(r"[12]\d{13}", compact)
            if m14:
                return m14.group(0)
            m10_14 = re.search(r"\d{10,14}", compact)
            if m10_14:
                return m10_14.group(0)

    # Require explicit 'fssai' or 'lic. no.' context — never accept bare unrelated 14-digit numbers
    for ctx_match in re.finditer(r"\b(?:fssai|lic\.?|license|licence)\b", text, re.IGNORECASE):
        start = max(0, ctx_match.start() - 20)
        end = min(len(text), ctx_match.end() + 80)
        num_match = _FSSAI_NEAR_RE.search(text[start:end])
        if num_match:
            return num_match.group(1)

    return None


def extract_date_snippet(text: str, kind: str) -> str | None:
    """Extract a matched mfg or expiry date/duration snippet for UI verification."""
    if not text:
        return None

    if kind == "expiry_best_before":
        dur = _DURATION_RE.search(text)
        if dur:
            return re.sub(r"\s+", " ", dur.group(0)).strip(" .,:|-")

    label_re = _MFG_LABEL_RE if kind == "mfg_date" else _EXP_LABEL_RE

    for m in label_re.finditer(text):
        window = text[m.end() : m.end() + 45]
        dm = _DATE_NEAR_RE.search(window)
        if dm:
            label = re.sub(r"\s+", " ", m.group(0)).strip(" .,:|-")
            val = re.sub(r"\s+", " ", dm.group(1)).strip(" .,:|-")
            return f"{label}: {val}"

    first = label_re.search(text)
    if first:
        return re.sub(r"\s+", " ", text[first.start() : first.end() + 28]).strip(" .,:|-")

    return None


def extract_ingredients_snippet(text: str) -> str | None:
    """Capture text immediately following an explicit ingredients/composition keyword."""
    if not text:
        return None

    for match in _INGREDIENTS_KEYWORD_RE.finditer(text):
        tail = text[match.end() : match.end() + 300]
        stop = _SECTION_STOP_RE.search(tail)
        snippet = tail[: stop.start()] if stop else tail
        snippet = re.sub(r"\s+", " ", snippet).strip()
        snippet = snippet.strip(" .,:;|_-")

        if len(snippet) < 8:
            continue
        if _METADATA_ONLY_RE.fullmatch(snippet):
            continue

        if len(snippet) > 250:
            snippet = snippet[:247].rstrip() + "..."
        return snippet

    return None


def extract_generic_name(text: str) -> str | None:
    """Verify and extract a common/generic product name per Rule 6(1)(b)."""
    if not text:
        return None

    title_match = _GENERIC_TITLE_RE.search(text)
    if title_match:
        val = re.sub(r"\s+", " ", title_match.group(1)).strip(" .,:;|_-")
        if len(val) >= 3:
            return val[:120]

    noun_match = _GENERIC_NOUNS_RE.search(text)
    if noun_match:
        return noun_match.group(0).strip()

    return None


def check_prohibited_terms(text: str) -> list[dict]:
    """Flag misleading quantity qualifiers, non-SI counts, and restricted 'when packed' use."""
    if not text:
        return []

    findings: list[dict] = []

    qual_match = _MISLEADING_QTY_RE.search(text)
    if qual_match:
        findings.append(
            {
                "field": "prohibited_term",
                "term": qual_match.group(0),
                "rule_reference": "Rule 12(6)",
                "severity": "HIGH",
                "explanation": (
                    f"Misleading quantity qualifier '{qual_match.group(0)}' detected; "
                    "net quantity must be exact without qualifying words (Rule 12(6))."
                ),
            }
        )

    non_si_match = _NON_SI_COUNT_RE.search(text)
    if non_si_match:
        findings.append(
            {
                "field": "prohibited_term",
                "term": non_si_match.group(0),
                "rule_reference": "Rule 13(4)",
                "severity": "HIGH",
                "explanation": (
                    f"Banned non-SI count term '{non_si_match.group(0)}' detected; "
                    "use standard number/metric units instead (Rule 13(4))."
                ),
            }
        )

    if _WHEN_PACKED_RE.search(text) and not _WHEN_PACKED_EXEMPT_COMMODITY_RE.search(text):
        findings.append(
            {
                "field": "prohibited_term",
                "term": "when packed",
                "rule_reference": "Rule 11(4) & Third Schedule",
                "severity": "MEDIUM",
                "explanation": (
                    "'When packed' qualifier detected on a commodity not listed as soap, "
                    "lotion, or cream (Rule 11(4) & Third Schedule)."
                ),
            }
        )

    return findings


_PRIMARY_NET_QTY_RE = re.compile(
    r"(?:net\s*(?:wt|weight|qty|quantity)|item\s+weight)\s*[:|\-]?\s*"
    r"(\d+(?:\.\d+)?)\s*(g|gm|gms|gram|grams|kg|kgs|ml|l|ltr|litre|litres|liter|liters)\b",
    re.IGNORECASE,
)

_TITLE_SEGMENT_RE = re.compile(
    r"(?:product_title|title)\s*[:\-]\s*([^|\n]+)",
    re.IGNORECASE,
)


def _qty_to_base_units(val: float, unit: str) -> float:
    """Convert weight/volume units to grams or millilitres."""
    u = unit.lower()
    if u in ("kg", "kgs", "l", "ltr", "litre", "litres", "liter", "liters"):
        return val * 1000.0
    return val


def detect_exemptions(text: str, category: str) -> list[dict]:
    """Detect likely exemptions under the Legal Metrology (Packaged Commodities) Rules, 2011."""
    exemptions: list[dict] = []
    if not text:
        return exemptions

    # Exclude appended gallery OCR block so stray nutrition/serving numbers never trigger exemptions
    primary_text = text.split("--- GALLERY LABEL OCR ---", 1)[0]

    # Rule 26(a): Evaluate strictly against primary net quantity (title / explicit Net Quantity label)
    primary_qty_candidates: list[tuple[float, str]] = []
    for tm in _TITLE_SEGMENT_RE.finditer(primary_text):
        for qm in _NET_QTY_VALUE_RE.finditer(tm.group(1)):
            base = _qty_to_base_units(float(qm.group(1)), qm.group(2))
            if base > 0:
                primary_qty_candidates.append((base, qm.group(0)))

    for pm in _PRIMARY_NET_QTY_RE.finditer(primary_text):
        base = _qty_to_base_units(float(pm.group(1)), pm.group(2))
        if base > 0:
            primary_qty_candidates.append((base, f"{pm.group(1)} {pm.group(2)}"))

    has_large_primary_qty = any(base > 10.0 for base, _ in primary_qty_candidates)
    small_primary = next(((base, raw) for base, raw in primary_qty_candidates if 0 < base <= 10.0), None)

    if small_primary and not has_large_primary_qty:
        exemptions.append(
            {
                "rule": "Rule 26(a)",
                "reason": (
                    f"Net quantity {small_primary[1]} is ≤ 10 g/ml; exempt from full mandatory "
                    "declaration requirements under Rule 26(a)."
                ),
            }
        )

    # Rule 3(a): Evaluate bulk pack exemption (> 25 kg/litre) strictly against explicit net-quantity context
    bulk_pack_found = False
    for base, raw_qty in primary_qty_candidates:
        if not bulk_pack_found and base > 25000.0:
            is_cement_fert = bool(_CEMENT_FERTILIZER_RE.search(primary_text))
            is_mass_kg = bool(re.search(r"\bkg", raw_qty, re.IGNORECASE))
            if not (is_cement_fert and is_mass_kg and base <= 50000.0):
                bulk_pack_found = True
                exemptions.append(
                    {
                        "rule": "Rule 3(a)",
                        "reason": (
                            f"Net quantity {raw_qty} exceeds 25 kg/litre "
                            "(outside cement/fertilizer ≤ 50 kg exception); chapter may not apply (Rule 3(a))."
                        ),
                    }
                )

    inst_match = _INDUSTRIAL_INSTITUTIONAL_RE.search(primary_text)
    if inst_match:
        exemptions.append(
            {
                "rule": "Rule 3(b)",
                "reason": (
                    f"Package indicates industrial/institutional use ('{inst_match.group(0)}'); "
                    "exempt from retail declaration rules under Rule 3(b)."
                ),
            }
        )

    if category == "medicine" or _DPCO_RE.search(primary_text):
        exemptions.append(
            {
                "rule": "Rule 26(c)",
                "reason": (
                    "Medicine / DPCO formulation detected; governed alongside Drugs & Cosmetics "
                    "Rules and DPCO pricing norms (Rule 26(c))."
                ),
            }
        )

    return exemptions


def analyze_declarations(
    text: str,
    source_type: str = "image",
    category_override: str | None = None,
) -> dict:
    """Run category- and source-aware 2011 Rules checks, warnings, prohibited terms, and exemptions."""
    raw = _INVISIBLE_UNICODE_RE.sub("", text or "")
    lower = raw.lower()
    is_url = (source_type or "image").lower() == "url"
    if category_override and category_override.strip().lower() in (
        "general",
        "food",
        "cosmetic",
        "electronics",
        "medicine",
        "beverage",
        "pharma",
    ):
        category = category_override.strip().lower()
    else:
        category = detect_product_category(raw)
    extracted_values: dict[str, str] = {}
    rule_warnings: list[dict] = []
    exemptions: list[dict] = detect_exemptions(raw, category)

    # MRP & Tax-inclusive clause (Rule 2(m) & Rule 6(1)(e))
    mrp_has_price = bool(_MRP_PRICE_RE.search(raw))
    mrp_has_tax = bool(_TAX_INCLUSIVE_RE.search(raw))
    mrp_found = mrp_has_price
    if mrp_found and not mrp_has_tax:
        rule_warnings.append(
            {
                "field": "mrp",
                "rule_reference": "Rule 2(m) / 6(1)(e)",
                "severity": "MEDIUM",
                "explanation": (
                    "MRP detected, but 'inclusive of all taxes' wording could not be "
                    "verified clearly (Rule 2(m) / 6(1)(e))."
                ),
            }
        )
    elif mrp_found:
        extracted_values["mrp"] = "Price + tax-inclusive clause"

    # Generic / Common Name (Rule 6(1)(b))
    generic_name = extract_generic_name(raw)
    generic_found = bool(generic_name)
    if generic_name:
        extracted_values["generic_name"] = generic_name

    # Manufacturer / Packer & 6-digit Indian PIN code (Rule 6(1)(a) & Rule 10(1))
    manufacturer_found = bool(_MANUFACTURER_RE.search(raw))
    has_pin = bool(_INDIAN_PIN_RE.search(raw))
    if manufacturer_found and not has_pin:
        rule_warnings.append(
            {
                "field": "manufacturer",
                "rule_reference": "Rule 10(1)",
                "severity": "MEDIUM",
                "explanation": (
                    "Complete postal address with a 6-digit Indian PIN code was not detected "
                    "alongside manufacturer/packer details (Rule 10(1))."
                ),
            }
        )
    elif manufacturer_found and has_pin:
        pin_match = _INDIAN_PIN_RE.search(raw)
        if pin_match:
            extracted_values["manufacturer"] = f"PIN {pin_match.group(0)}"

    # Customer Care: Phone & Email (Rule 6(2))
    phone_match = _PHONE_RE.search(raw)
    email_match = _EMAIL_RE.search(raw)
    has_phone = bool(phone_match)
    has_email = bool(email_match)
    customer_care_found = has_phone or has_email or bool(_CUSTOMER_CARE_LABEL_RE.search(raw))
    if has_phone and not has_email:
        extracted_values["customer_care"] = phone_match.group(0)
        rule_warnings.append(
            {
                "field": "customer_care",
                "rule_reference": "Rule 6(2)",
                "severity": "MEDIUM",
                "explanation": (
                    "Customer care phone/toll-free number found, but email address is missing (Rule 6(2))."
                ),
            }
        )
    elif has_email and not has_phone:
        extracted_values["customer_care"] = email_match.group(0)
        rule_warnings.append(
            {
                "field": "customer_care",
                "rule_reference": "Rule 6(2)",
                "severity": "MEDIUM",
                "explanation": (
                    "Customer care email address found, but phone/toll-free number is missing (Rule 6(2))."
                ),
            }
        )
    elif has_phone and has_email:
        extracted_values["customer_care"] = f"{phone_match.group(0)} · {email_match.group(0)}"

    # Imported package check (Rule 6(1)(a), Rule 10(1) & Rule 6(10A))
    has_domestic_origin = bool(_DOMESTIC_ORIGIN_RE.search(raw))
    has_foreign_origin = bool(_FOREIGN_ORIGIN_RE.search(raw))
    has_made_in_foreign = bool(
        re.search(r"\bmade\s+in\s+(?!india\b)[a-z]", raw, re.IGNORECASE)
    )
    has_imported_phrase = bool(_IMPORTED_TRIGGER_RE.search(raw))
    is_imported = (
        False
        if has_domestic_origin
        else (has_foreign_origin or has_made_in_foreign or has_imported_phrase)
    )

    if is_imported and not _IMPORTER_RE.search(raw):
        rule_warnings.append(
            {
                "field": "imported_package",
                "rule_reference": "Rule 6(1)(a) & Rule 10(1)",
                "severity": "HIGH",
                "explanation": (
                    "Text references an imported product or non-India country of origin, "
                    "but an importer name and address ('imported by') was not detected."
                ),
            }
        )

    if is_url and is_imported:
        exemptions.append(
            {
                "rule": "RULE 6(10A) · UPCOMING REQUIREMENT",
                "reason": (
                    "Under the Legal Metrology (Packaged Commodities) Second Amendment Rules, 2026 "
                    "(G.S.R. 312(E), dated 27 Apr 2026), e-commerce entities offering imported products "
                    "must ensure the listing includes a searchable and sortable Country of Origin filter "
                    "starting 1 July 2027."
                ),
            }
        )

    # Rule 6(4A)(d): 2026 Fourth Amendment advisory for cosmetics/toiletries (non-penalizing)
    if category == "cosmetic":
        exemptions.append(
            {
                "rule": "RULE 6(4A)(d) · 2026 UPDATE",
                "reason": (
                    "Under the Fourth Amendment Rules, 2026 (G.S.R. 826(E), effective 21 Sep 2026), "
                    "mandatory Rule 6(8) was omitted and the green/red/brown veg/non-veg dot for soaps, "
                    "shampoos, toothpastes, cosmetics, and toiletries moved to additional (optional) "
                    "declarations under Rule 6(4A)(d). If displayed, it must remain accurate at the top "
                    "of the principal display panel."
                ),
            }
        )

    # Dates & Ingredients
    mfg_snippet = extract_date_snippet(raw, "mfg_date")
    exp_snippet = extract_date_snippet(raw, "expiry_best_before")
    ingredients_snippet = extract_ingredients_snippet(raw)

    mfg_found = bool(mfg_snippet or _MFG_LABEL_RE.search(raw))
    exp_found = bool(exp_snippet or _EXP_LABEL_RE.search(raw) or _DURATION_RE.search(raw))
    ingredients_found = bool(ingredients_snippet)

    is_consumable = category in _CONSUMABLE_CATEGORIES

    customer_care_status = (
        "FOUND" if customer_care_found else ("VERIFY_ON_BOX" if is_url else "MISSING")
    )
    if not customer_care_found and is_url:
        extracted_values["customer_care"] = (
            "Not shown in listing text; verify on physical package under Rule 6(2)."
        )

    checks: dict[str, str] = {
        "generic_name": "FOUND" if generic_found else "MISSING",
        "mrp": "FOUND" if mrp_found else "MISSING",
        "net_quantity": (
            "FOUND"
            if re.search(
                r"\b\d+(\.\d+)?\s*(g|gm|kg|ml|l|ltr|pcs|units?|pack|tablets?|caps?|capsules?)\b",
                lower,
            )
            else "MISSING"
        ),
        "manufacturer": "FOUND" if manufacturer_found else "MISSING",
        "expiry_best_before": (
            ("FOUND" if exp_found else "MISSING") if is_consumable else "NOT_APPLICABLE"
        ),
        "ingredients_list": (
            ("FOUND" if ingredients_found else "MISSING") if is_consumable else "NOT_APPLICABLE"
        ),
        "customer_care": customer_care_status,
    }

    if is_url:
        # Rule 6(10): Month & year of manufacture/packing exempt on e-commerce listings
        exemptions.append(
            {
                "rule": "Rule 6(10)",
                "reason": (
                    "Rule 6(10): Month & year of manufacture/packing is not required on "
                    "e-commerce listings (still mandatory on the physical package)."
                ),
            }
        )
    else:
        checks["mfg_date"] = "FOUND" if mfg_found else "MISSING"
        if mfg_found and mfg_snippet:
            extracted_values["mfg_date"] = mfg_snippet

    if is_consumable and exp_found and exp_snippet:
        extracted_values["expiry_best_before"] = exp_snippet
    if is_consumable and ingredients_found and ingredients_snippet:
        extracted_values["ingredients_list"] = ingredients_snippet

    if category == "food":
        fssai_number = extract_fssai_number(raw)
        fssai_presence = bool(
            re.search(
                r"\b(?:fssai|fssal|fssa1|fssat)\b|\blic\.?\s*no\.?\b|\blicense\s*no\.?\b",
                raw,
                re.IGNORECASE,
            )
        )
        fssai_found = bool(fssai_number or fssai_presence)
        checks["fssai_license"] = "FOUND" if fssai_found else "MISSING"
        if fssai_number:
            extracted_values["fssai_license"] = fssai_number
        elif fssai_found:
            extracted_values["fssai_license"] = "FSSAI marker detected"
    elif category == "cosmetic":
        checks["fssai_license"] = "NOT_APPLICABLE"

    prohibited_terms = check_prohibited_terms(raw)
    missing_exists = any(v == "MISSING" for v in checks.values())
    penalty_info = {
        "act": "Jan Vishwas (Amendment of Provisions) Act, 2026 (Act No. 8 of 2026, eff. May 1, 2026)",
        "section": "Section 36(1)",
        "applicable": missing_exists,
        "first_offence": "Improvement notice / warning",
        "second_offence": "Penalty up to ₹5 lakh",
        "subsequent_offence": "Fine of ₹25 lakh to ₹50 lakh",
        "summary": (
            "No violation penalty"
            if not missing_exists
            else "1st: Warning · 2nd: up to ₹5 lakh · Subsequent: ₹25L–₹50L (Sec. 36(1), Jan Vishwas Act, 2026)"
        ),
    }

    return {
        "product_category": category,
        "source_type": "url" if is_url else "image",
        "rule_checks": checks,
        "extracted_values": extracted_values,
        "rule_warnings": rule_warnings,
        "prohibited_terms": prohibited_terms,
        "exemptions": exemptions,
        "penalty_info": penalty_info,
    }


def run_rule_checks(text: str, source_type: str = "image") -> dict[str, str]:
    text = re.sub(r"[\u200b-\u200f\u202a-\u202e\ufeff]", "", text or "")
    return analyze_declarations(text, source_type=source_type)["rule_checks"]
