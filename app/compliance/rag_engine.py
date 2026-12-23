from __future__ import annotations

import os
import httpx
from dotenv import load_dotenv
from pydantic import BaseModel, Field
from ollama import Client
from supabase import create_client

load_dotenv()

LLM_PROVIDER = os.getenv("LLM_PROVIDER", "ollama").strip().lower()
GEMINI_API_KEY = os.getenv("GEMINI_API_KEY", "").strip()
GEMINI_MODEL = os.getenv("GEMINI_MODEL", "gemini-3.5-flash-lite").strip()

ollama_client = Client(host=os.getenv("OLLAMA_HOST", "http://localhost:11434"))
CHAT_MODEL = os.getenv("OLLAMA_CHAT_MODEL", "llama3.2:3b")
EMBED_MODEL = os.getenv("OLLAMA_EMBED_MODEL", "nomic-embed-text")
USE_LLM_SUMMARY = os.getenv("USE_LLM_SUMMARY", "0").strip() == "1"
supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])


class Violation(BaseModel):
    field: str = Field(description="Declaration name, e.g., MRP, Net Quantity, Expiry Date")
    rule_reference: str = Field(description="Cited rule/section from the provided legal context")
    severity: str = Field(description="HIGH, MEDIUM, or LOW")
    explanation: str = Field(description="Why the product violates this rule")


class ComplianceVerdict(BaseModel):
    product_name: str
    is_compliant: bool
    compliance_score: int = Field(ge=0, le=100)
    missing_declarations: list[str]
    violations: list[Violation]
    summary: str


def _call_gemini_verdict(prompt: str) -> ComplianceVerdict:
    if not GEMINI_API_KEY:
        raise ValueError("GEMINI_API_KEY is not set.")
    endpoint = (
        f"https://generativelanguage.googleapis.com/v1beta/models/"
        f"{GEMINI_MODEL}:generateContent"
    )
    payload = {
        "contents": [{"parts": [{"text": prompt}]}],
        "generationConfig": {
            "temperature": 0,
            "responseMimeType": "application/json",
            "responseSchema": ComplianceVerdict.model_json_schema(),
        },
    }
    with httpx.Client(timeout=15.0) as client:
        resp = client.post(
            endpoint,
            params={"key": GEMINI_API_KEY},
            json=payload,
        )
        resp.raise_for_status()
        data = resp.json()

    text = (
        data.get("candidates", [{}])[0]
        .get("content", {})
        .get("parts", [{}])[0]
        .get("text", "")
    )
    if not text:
        raise ValueError("Empty response returned from Gemini API.")
    return ComplianceVerdict.model_validate_json(text)


def retrieve_relevant_rules(query_text: str, match_count: int = 5) -> list[dict]:
    embed_resp = ollama_client.embed(model=EMBED_MODEL, input=query_text)
    query_vec = embed_resp["embeddings"][0]

    res = supabase.rpc(
        "match_legal_rules",
        {
            "query_embedding": query_vec,
            "match_threshold": 0.35,
            "match_count": match_count,
        },
    ).execute()
    return res.data or []


HIGH_SEVERITY_FIELDS = {
    "mrp",
    "net_quantity",
    "manufacturer",
    "expiry_best_before",
    "mfg_date",
    "imported_package",
}

MEDIUM_SEVERITY_FIELDS = {
    "generic_name",
    "ingredients_list",
    "fssai_license",
    "customer_care",
}

RULE_REFERENCE_FALLBACKS = {
    "mrp": "Rule 6(1)(e)",
    "net_quantity": "Rule 6(1)(c)",
    "manufacturer": "Rule 6(1)(a) & 10(1)",
    "mfg_date": "Rule 6(1)(d)",
    "expiry_best_before": "Rule 6(1)(d)",
    "customer_care": "Rule 6(2)",
    "generic_name": "Rule 6(1)(b)",
    "fssai_license": "FSSAI Labeling Regs",
    "ingredients_list": "FSSAI / D&C Rules",
}


def _canonical_field_key(field_name: str) -> str | None:
    lower = (field_name or "").lower()
    if any(k in lower for k in ("mrp", "price", "retail")):
        return "mrp"
    if any(k in lower for k in ("net_quantity", "net quantity", "net weight", "weight", "volume", "qty")):
        return "net_quantity"
    if any(k in lower for k in ("manufacturer", "packer", "importer", "marketed")):
        return "manufacturer"
    if any(k in lower for k in ("mfg_date", "mfg date", "manufacture date", "mfd", "pkd", "packed on", "manufacturing")):
        return "mfg_date"
    if any(k in lower for k in ("expiry", "best before", "use by", "exp")):
        return "expiry_best_before"
    if any(k in lower for k in ("ingredient", "composition", "excipient")):
        return "ingredients_list"
    if "fssai" in lower:
        return "fssai_license"
    if any(k in lower for k in ("customer", "consumer", "care", "helpline")):
        return "customer_care"
    normalized = lower.replace(" ", "_")
    if normalized in RULE_REFERENCE_FALLBACKS:
        return normalized
    return None


def _normalize_severity(field_name: str) -> str:
    canonical = _canonical_field_key(field_name)
    if canonical in HIGH_SEVERITY_FIELDS:
        return "HIGH"
    if canonical in MEDIUM_SEVERITY_FIELDS:
        return "MEDIUM"
    return "MEDIUM"


def _is_fssai_term(text: str) -> bool:
    return "fssai" in (text or "").lower()


def evaluate_compliance(
    product_text: str,
    rule_checks: dict[str, str],
    product_category: str = "general",
    rule_warnings: list[dict] | None = None,
    prohibited_terms: list[dict] | None = None,
    exemptions: list[dict] | None = None,
    source_type: str = "image",
) -> ComplianceVerdict:
    is_url = (source_type or "image").lower() == "url"
    cat = (product_category or "general").lower()

    # Keep only strictly applicable checks (exclude NOT_APPLICABLE, VERIFY_ON_BOX, non-food fssai_license, and URL mfg_date)
    verify_on_box_fields = [
        k for k, v in rule_checks.items() if str(v).upper() == "VERIFY_ON_BOX"
    ]
    applicable_checks = {
        k: v
        for k, v in rule_checks.items()
        if str(v).upper() not in ("NOT_APPLICABLE", "N/A", "VERIFY_ON_BOX")
    }
    if cat not in ("food", "beverage"):
        applicable_checks.pop("fssai_license", None)
    if is_url:
        applicable_checks.pop("mfg_date", None)
    is_non_consumable = cat == "general"
    if is_non_consumable:
        applicable_checks.pop("expiry_best_before", None)
        applicable_checks.pop("ingredients_list", None)

    missing_fields = [k for k, v in applicable_checks.items() if v.startswith("MISSING")]
    total_count = len(applicable_checks)
    found_count = total_count - len(missing_fields)
    deterministic_score = round((found_count / total_count) * 100) if total_count else 0
    is_compliant = len(missing_fields) == 0

    search_query = f"Mandatory packaged commodity declarations ({product_category}): {', '.join(missing_fields) or 'MRP net quantity manufacturer expiry'}"
    if product_text:
        search_query += f". Product text: {product_text[:400]}"

    def _extract_title_from_text(text: str) -> str:
        if text:
            for segment in text.split("|"):
                stripped = segment.strip()
                if stripped.startswith("PRODUCT_TITLE:"):
                    clean = stripped.split("PRODUCT_TITLE:", 1)[1].strip()
                    if clean:
                        return clean[:160]
        if text:
            first = text.split("|", 1)[0].strip()
            if first:
                return first[:120]
        return "Unnamed Commodity"

    if USE_LLM_SUMMARY:
        try:
            retrieved = retrieve_relevant_rules(search_query, match_count=5)
        except Exception:
            # Skip RAG context gracefully if local Ollama embeddings are unavailable in cloud
            retrieved = []

        context_block = "\n\n".join(
            f"[{r['source_file']} p.{r['page_number']}] {r['content']}"
            for r in retrieved
        ) or "No matching rule excerpts retrieved."

        non_food_note = (
            "\n- This is a non-food product. Do NOT flag FSSAI license as missing or as a violation."
            if cat not in ("food", "beverage")
            else ""
        )
        non_consumable_note = (
            "\n- This is a GENERAL / non-consumable product. Do NOT penalize or mention ingredients_list or expiry_best_before as missing or as violations."
            if is_non_consumable
            else ""
        )
        url_note = (
            "\n- This is an e-commerce URL listing (Rule 6(10)). Do NOT flag mfg_date / month and year of manufacture or packing as missing or as a violation."
            if is_url
            else ""
        )
        verify_note = (
            f"\n- The following fields are marked verify_on_box on this URL scan: {verify_on_box_fields}. Mention verifying them on the physical package under Rule 6(2) rather than claiming a definitive violation."
            if verify_on_box_fields
            else ""
        )
        advisory_note = (
            "\n- Any Rule 6(10A) (G.S.R. 312(E)) or Rule 6(4A)(d) (G.S.R. 826(E)) advisory notes are strictly informational/non-penalizing. Do NOT deduct points or report them as violations."
        )

        prompt = f"""You are a Legal Metrology (Packaged Commodities) compliance auditor in India.
Evaluate the product listing strictly using the retrieved legal excerpts and rule checks below.
Return valid JSON matching the schema.

Important rules:
- Product category: {cat}.
- Applicable missing fields: {missing_fields}.
- For every item in `violations`, `severity` MUST be strictly one of: "HIGH", "MEDIUM", or "LOW" (never "MISSING" or any other value).
- `is_compliant` is true only when zero declarations are missing.{non_food_note}{non_consumable_note}{url_note}{verify_note}{advisory_note}

### Product Text (from OCR / Listing)
{product_text}

### Deterministic Rule Checks
{applicable_checks}

### Retrieved Legal Metrology Rules
{context_block}
"""

        try:
            if LLM_PROVIDER == "gemini":
                verdict = _call_gemini_verdict(prompt)
            else:
                response = ollama_client.chat(
                    model=CHAT_MODEL,
                    messages=[{"role": "user", "content": prompt}],
                    format=ComplianceVerdict.model_json_schema(),
                    options={"temperature": 0},
                )
                verdict = ComplianceVerdict.model_validate_json(response.message.content)
        except Exception as llm_err:
            # Graceful fallback to deterministic rules output if the LLM fails or times out
            print(f"[LLM fallback ({LLM_PROVIDER})] {llm_err}")
            verdict = ComplianceVerdict(
                product_name=_extract_title_from_text(product_text),
                is_compliant=is_compliant,
                compliance_score=deterministic_score,
                missing_declarations=list(missing_fields),
                violations=[],
                summary="",
            )
    else:
        # Fast deterministic path: skip redundant llama3.2:3b generation
        verdict = ComplianceVerdict(
            product_name=_extract_title_from_text(product_text),
            is_compliant=is_compliant,
            compliance_score=deterministic_score,
            missing_declarations=list(missing_fields),
            violations=[],
            summary="",
        )

    # Filter out any FSSAI references for non-food items
    if product_category != "food":
        verdict.missing_declarations = [
            m for m in verdict.missing_declarations if not _is_fssai_term(m)
        ]
        verdict.violations = [
            v
            for v in verdict.violations
            if not _is_fssai_term(v.field) and not _is_fssai_term(v.rule_reference)
        ]

    # Filter out any mfg_date violations on e-commerce URL scans (Rule 6(10))
    if is_url:
        verdict.violations = [
            v
            for v in verdict.violations
            if _canonical_field_key(v.field) != "mfg_date"
        ]

    # Filter out food/consumable-only violations on GENERAL / non-consumable items
    if is_non_consumable:
        verdict.violations = [
            v
            for v in verdict.violations
            if _canonical_field_key(v.field) not in ("expiry_best_before", "ingredients_list")
        ]

    # Filter out verify_on_box fields so URL listings aren't penalized for off-page consumer care
    if verify_on_box_fields:
        verify_set = set(verify_on_box_fields)
        verdict.violations = [
            v
            for v in verdict.violations
            if _canonical_field_key(v.field) not in verify_set
        ]

    # Map violation severity and rule_reference deterministically in Python
    covered_keys: set[str] = set()
    for v in verdict.violations:
        v.severity = _normalize_severity(v.field)
        canonical = _canonical_field_key(v.field)
        if canonical:
            covered_keys.add(canonical)
            if canonical in RULE_REFERENCE_FALLBACKS:
                v.rule_reference = RULE_REFERENCE_FALLBACKS[canonical]

    # Ensure every MISSING declaration in rule_checks has a matching violation object
    for key in missing_fields:
        if key not in covered_keys:
            label = key.replace("_", " ").title()
            verdict.violations.append(
                Violation(
                    field=key,
                    rule_reference=RULE_REFERENCE_FALLBACKS.get(
                        key, "Legal Metrology (Packaged Commodities) Rules"
                    ),
                    severity=_normalize_severity(key),
                    explanation=f"Mandatory declaration ({label}) was not detected in the listing/label text.",
                )
            )

    # Append deterministic rule warnings and prohibited-term flags without duplicates
    existing_explanations = {v.explanation.strip().lower() for v in verdict.violations}
    for flag in [*(rule_warnings or []), *(prohibited_terms or [])]:
        exp = str(flag.get("explanation", "")).strip()
        if not exp or exp.lower() in existing_explanations:
            continue
        existing_explanations.add(exp.lower())
        sev = str(flag.get("severity", "MEDIUM")).upper()
        if sev not in ("HIGH", "MEDIUM", "LOW"):
            sev = "MEDIUM"
        verdict.violations.append(
            Violation(
                field=str(flag.get("field", "compliance_warning")),
                rule_reference=str(
                    flag.get("rule_reference", "Legal Metrology (Packaged Commodities) Rules, 2011")
                ),
                severity=sev,
                explanation=exp,
            )
        )

    verdict.missing_declarations = list(missing_fields)
    verdict.compliance_score = deterministic_score
    verdict.is_compliant = is_compliant

    # Prefer explicit scraped PRODUCT_TITLE over LLM-guessed product name
    if product_text:
        for segment in product_text.split("|"):
            stripped = segment.strip()
            if stripped.startswith("PRODUCT_TITLE:"):
                clean_title = stripped.split("PRODUCT_TITLE:", 1)[1].strip()
                if clean_title:
                    verdict.product_name = clean_title[:160]
                break

    # Deterministic summary strictly derived from computed missing_declarations, verify_on_box, & violations
    if len(verdict.missing_declarations) == 0 and verify_on_box_fields:
        readable_verify = ", ".join(f.replace("_", " ") for f in verify_on_box_fields)
        verdict.summary = (
            f"All mandatory listing declarations were detected. Verify {readable_verify} "
            "on the physical package under Rule 6(2)."
        )
    elif len(verdict.missing_declarations) == 0 and len(verdict.violations) == 0:
        verdict.summary = (
            "All mandatory declarations under the Legal Metrology (Packaged Commodities) "
            "Rules, 2011 were detected with no violations."
        )
    elif len(verdict.missing_declarations) == 0 and len(verdict.violations) > 0:
        verdict.summary = (
            f"All mandatory declarations were detected, with {len(verdict.violations)} "
            "advisory warning(s) noted below."
        )
    else:
        verdict.summary = (
            f"Non-compliant under Legal Metrology (Packaged Commodities) Rules, 2011: "
            f"{len(verdict.missing_declarations)} declaration(s) missing "
            f"({', '.join(verdict.missing_declarations)})."
        )

    # Save scan record in Supabase
    supabase.table("compliance_scans").insert({
        "product_name": verdict.product_name,
        "extracted_text": product_text,
        "is_compliant": verdict.is_compliant,
        "compliance_score": verdict.compliance_score,
        "verdict_json": verdict.model_dump(),
    }).execute()

    return verdict


if __name__ == "__main__":
    sample_text = "Product Name: Cooking Oil | Net Quantity: 500ml | Brand: ABC Foods | MRP: Rs. 95"
    sample_checks = {
        "product_name": "FOUND",
        "net_quantity": "FOUND (500ml)",
        "manufacturer": "FOUND",
        "mrp": "FOUND (Rs. 95)",
        "expiry_best_before": "MISSING",
        "ingredients_list": "MISSING",
        "fssai_license": "MISSING",
    }
    print(evaluate_compliance(sample_text, sample_checks).model_dump_json(indent=2))