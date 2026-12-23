(function () {
  const RULE_LABELS = {
    generic_name: "Generic / Common Name",
    mrp: "MRP / Retail Price",
    net_quantity: "Net Quantity",
    manufacturer: "Manufacturer / Packer",
    mfg_date: "Mfg / Packed Date",
    expiry_best_before: "Expiry / Best Before",
    ingredients_list: "Ingredients List",
    fssai_license: "FSSAI License",
    customer_care: "Consumer Care",
    product_name: "Product Name",
    imported_package: "Importer Details",
    prohibited_term: "Prohibited Term",
  };

  function escapeHtml(value) {
    return String(value == null ? "" : value)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function scoreTone(score) {
    const n = Number(score);
    if (Number.isNaN(n)) return "warn";
    if (n >= 80) return "pass";
    if (n >= 50) return "warn";
    return "fail";
  }

  function formatRuleLabel(key) {
    if (RULE_LABELS[key]) return RULE_LABELS[key];
    return String(key || "")
      .replace(/_/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
  }

  function formatDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    });
  }

  function formatShortDate(iso) {
    if (!iso) return "—";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return String(iso);
    return d.toLocaleDateString(undefined, {
      month: "short",
      day: "2-digit",
    });
  }

  function showError(banner, msgEl, message) {
    if (!banner || !msgEl) return;
    msgEl.textContent = message;
    banner.classList.add("visible");
  }

  function clearError(banner) {
    if (!banner) return;
    banner.classList.remove("visible");
  }

  function inferCategory(scan, verdict, text) {
    const direct = scan.product_category || verdict.product_category;
    if (direct && ["food", "medicine", "general"].includes(String(direct).toLowerCase())) {
      return String(direct).toLowerCase();
    }
    const lower = String(text || "").toLowerCase();
    if (/\b(fssai|nutrition|kcal|biscuit|namkeen|bakarwadi|snack|chocolate|food|vegetarian|masala|edible)\b/.test(lower)) {
      return "food";
    }
    if (/\b(tablet|capsule|syrup|dosage|prescription|schedule h|excipients|batch no)\b/.test(lower)) {
      return "medicine";
    }
    return "general";
  }

  function inferSourceType(scan, verdict, text) {
    const direct = scan.source_type || verdict.source_type;
    if (direct && ["image", "url"].includes(String(direct).toLowerCase())) {
      return String(direct).toLowerCase();
    }
    if (scan.source_url) return "url";
    const raw = String(text || "");
    if (raw.includes("PRODUCT_TITLE:") || raw.includes("http://") || raw.includes("https://") || (raw.match(/\|/g) || []).length >= 6) {
      return "url";
    }
    return "image";
  }

  function normalizeScanRecord(scan) {
    const verdict = scan && typeof scan.verdict_json === "object" && scan.verdict_json ? scan.verdict_json : {};
    const text = String(scan && scan.extracted_text ? scan.extracted_text : "");
    const score = Number(scan && scan.compliance_score != null ? scan.compliance_score : verdict.compliance_score ?? 0);
    const isCompliant = Boolean(scan && scan.is_compliant != null ? scan.is_compliant : verdict.is_compliant);
    const category = inferCategory(scan || {}, verdict, text);
    const sourceType = inferSourceType(scan || {}, verdict, text);
    const missing = Array.isArray(verdict.missing_declarations) ? verdict.missing_declarations : [];
    const violations = Array.isArray(verdict.violations) ? verdict.violations : [];
    const exemptions = Array.isArray(scan && scan.exemptions)
      ? scan.exemptions
      : Array.isArray(verdict.exemptions)
        ? verdict.exemptions
        : [];
    const extractedValues =
      scan && scan.extracted_values && typeof scan.extracted_values === "object"
        ? scan.extracted_values
        : verdict.extracted_values && typeof verdict.extracted_values === "object"
          ? verdict.extracted_values
          : {};
    const ruleWarnings = Array.isArray(scan && scan.rule_warnings)
      ? scan.rule_warnings
      : Array.isArray(verdict.rule_warnings)
        ? verdict.rule_warnings
        : [];
    const rawPenalty =
      (scan && scan.penalty_info && typeof scan.penalty_info === "object" && scan.penalty_info) ||
      (verdict.penalty_info && typeof verdict.penalty_info === "object" && verdict.penalty_info) ||
      null;
    const penaltyInfo = {
      act: (rawPenalty && rawPenalty.act) || "Jan Vishwas (Amendment of Provisions) Act, 2026 (Act No. 8 of 2026, eff. May 1, 2026)",
      section: (rawPenalty && rawPenalty.section) || "Section 36(1)",
      applicable: rawPenalty && typeof rawPenalty.applicable === "boolean" ? rawPenalty.applicable : !isCompliant,
      first_offence: (rawPenalty && rawPenalty.first_offence) || "Improvement notice / warning",
      second_offence: (rawPenalty && rawPenalty.second_offence) || "Penalty up to ₹5 lakh",
      subsequent_offence: (rawPenalty && rawPenalty.subsequent_offence) || "Fine of ₹25 lakh to ₹50 lakh",
    };
    const penaltyEstimate = isCompliant ? 0 : 500000;

    return {
      id: scan ? scan.id : null,
      product_name: String((scan && scan.product_name) || verdict.product_name || "Unnamed Commodity"),
      extracted_text: text,
      is_compliant: isCompliant,
      compliance_score: Number.isNaN(score) ? 0 : Math.max(0, Math.min(100, score)),
      created_at: scan ? scan.created_at : null,
      product_category: category,
      source_type: sourceType,
      missing_declarations: missing,
      violations: violations,
      exemptions: exemptions,
      extracted_values: extractedValues,
      rule_warnings: ruleWarnings,
      summary: String(verdict.summary || "No summary recorded."),
      penalty_info: penaltyInfo,
      penalty_estimate: penaltyEstimate,
      verdict_json: verdict,
    };
  }

  function buildViolationsHtml(violations, animate) {
    if (!Array.isArray(violations) || violations.length === 0) {
      return `<div class="no-violations">No statutory violations identified against the retrieved Legal Metrology excerpts.</div>`;
    }
    return `<div class="violations-list">${violations
      .map((v) => {
        const sev = String(v.severity || "MEDIUM").toUpperCase();
        const sevClass = sev === "MEDIUM" ? "severity-medium" : sev === "LOW" ? "severity-low" : "severity-high";
        const badgeClass = sev === "MEDIUM" ? "badge-warn" : sev === "LOW" ? "badge-neutral" : "badge-fail";
        const sevGlyph = sev === "LOW" ? "·" : "!";
        const animClass = animate ? " animate-in" : "";
        return `
          <article class="violation-card ${sevClass}${animClass}">
            <div class="violation-top">
              <h4 class="violation-field">${escapeHtml(formatRuleLabel(v.field || "Declaration"))}</h4>
              <span class="badge ${badgeClass}">${sevGlyph} ${escapeHtml(sev)}</span>
            </div>
            ${
              v.rule_reference
                ? `<button type="button" class="violation-ref citation-link" data-rulebook-ref="${escapeHtml(v.rule_reference)}" title="View in Rulebook PDF">${escapeHtml(v.rule_reference)}</button>`
                : ""
            }
            <p class="violation-desc">${escapeHtml(v.explanation || "")}</p>
          </article>
        `;
      })
      .join("")}</div>`;
  }

  function buildExemptionsHtml(exemptions) {
    if (!Array.isArray(exemptions) || exemptions.length === 0) return "";
    return `
      <div class="verdict-section verdict-section-parchment">
        <div class="section-header">
          <h4 class="section-title">Applicable Exemptions</h4>
          <span class="section-count">${exemptions.length} noted</span>
        </div>
        <div class="exemptions-box">
          ${exemptions
            .map(
              (ex) => `
            <div class="exemption-item">
              <button type="button" class="exemption-rule citation-link" style="background:none;padding:0;" data-rulebook-ref="${escapeHtml(ex.rule || "Exemption")}" title="View in Rulebook PDF">${escapeHtml(ex.rule || "Exemption")}</button>
              ${escapeHtml(ex.reason || "")}
            </div>`
            )
            .join("")}
        </div>
      </div>
    `;
  }

  function buildChecklistHtml(ruleChecks, extractedValues, productCategory, isUrlSource, animate) {
    const entries = Object.entries(ruleChecks || {}).filter(([key, val]) => {
      const upper = String(val || "").toUpperCase();
      if (upper === "NOT_APPLICABLE" || upper === "N/A") return true;
      if (!["food", "beverage"].includes(productCategory) && key === "fssai_license") return false;
      if (isUrlSource && key === "mfg_date") return false;
      return true;
    });

    const isNA = (v) => {
      const u = String(v || "").toUpperCase();
      return u === "NOT_APPLICABLE" || u === "N/A";
    };
    const isVerify = (v) => String(v || "").toUpperCase() === "VERIFY_ON_BOX";

    const applicableEntries = entries.filter(([, v]) => !isNA(v) && !isVerify(v));
    const verifyCount = entries.filter(([, v]) => isVerify(v)).length;
    const foundCount = applicableEntries.filter(([, v]) => String(v).toUpperCase().startsWith("FOUND")).length;
    const html = entries
      .map(([key, val]) => {
        const na = isNA(val);
        const verify = !na && isVerify(val);
        const isFound = !na && !verify && String(val).toUpperCase().startsWith("FOUND");
        const glyph = na ? "—" : verify ? "◷" : isFound ? "✓" : "×";
        const stateCls = na ? " is-na" : verify ? " is-verify" : isFound ? "" : " is-missing";
        const valCls = na ? "na" : verify ? "verify" : isFound ? "pass" : "fail";
        const labelText = na ? "N/A" : verify ? "Verify on box" : isFound ? "Found" : "Missing";
        const extracted = !na && extractedValues && extractedValues[key];
        const animClass = animate ? " animate-in" : "";
        return `
          <li class="check-item${stateCls}${animClass}" data-field="${escapeHtml(key)}">
            <div class="check-item-top">
              <span class="check-label">${escapeHtml(formatRuleLabel(key))}</span>
              <span class="check-value ${valCls}">${glyph} ${escapeHtml(labelText)}</span>
            </div>
            ${extracted ? `<div class="check-extract">${escapeHtml(extracted)}</div>` : ""}
          </li>
        `;
      })
      .join("");

    return { html, foundCount, totalCount: applicableEntries.length, verifyCount };
  }

  function csvCell(val) {
    const s = String(val == null ? "" : val).replace(/"/g, '""');
    return `"${s}"`;
  }

  function exportScansCsv(rows, filename) {
    const headers = [
      "ID",
      "Product Name",
      "Category",
      "Source",
      "Status",
      "Score",
      "Missing Declarations",
      "Violations Count",
      "Penalty Estimate (INR)",
      "Recorded At",
    ];
    const lines = [headers.map(csvCell).join(",")];
    (rows || []).forEach((r) => {
      lines.push(
        [
          r.id ?? "",
          r.product_name,
          r.product_category.toUpperCase(),
          r.source_type.toUpperCase(),
          r.is_compliant ? "COMPLIANT" : "NON-COMPLIANT",
          r.compliance_score,
          r.missing_declarations.join("; "),
          r.violations.length,
          r.penalty_estimate,
          r.created_at || "",
        ]
          .map(csvCell)
          .join(",")
      );
    });
    const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename || "specseal-compliance-archive.csv";
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
  }

  function printReport(target) {
    if (target) {
      document.body.dataset.printTarget = target;
    } else {
      delete document.body.dataset.printTarget;
    }
    window.print();
    setTimeout(() => {
      delete document.body.dataset.printTarget;
    }, 300);
  }

  async function checkHealth() {
    const dot = document.getElementById("serviceDot");
    const label = document.getElementById("serviceLabel");
    if (!dot || !label) return;
    try {
      const res = await fetch("/health");
      if (res.ok) {
        dot.classList.add("online");
        label.textContent = "Online";
      } else {
        label.textContent = "Unavailable";
      }
    } catch {
      label.textContent = "Offline";
    }
  }

  function markActiveNav() {
    const path = window.location.pathname.replace(/\/+$/, "") || "/";
    document.querySelectorAll(".site-nav .nav-link").forEach((link) => {
      const href = (link.getAttribute("href") || "/").replace(/\/+$/, "") || "/";
      link.classList.toggle("active", href === path);
    });
  }

  async function fetchScans() {
    const res = await fetch("/scans");
    if (!res.ok) {
      let detail = `Server responded with status ${res.status}.`;
      try {
        const errJson = await res.json();
        if (errJson && errJson.detail) detail = String(errJson.detail);
      } catch {
        // ignore parse failure
      }
      throw new Error(detail);
    }
    const rows = await res.json();
    return (Array.isArray(rows) ? rows : []).map(normalizeScanRecord);
  }

  function animateCounter(el, target, options = {}) {
    if (!el) return;
    const end = Number(target) || 0;
    const duration = options.duration || 650;
    const prefix = options.prefix || "";
    const suffix = options.suffix || "";
    const formatter = options.format || ((n) => String(Math.round(n)));

    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      el.textContent = `${prefix}${formatter(end)}${suffix}`;
      return;
    }

    const start = performance.now();
    function tick(now) {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      el.textContent = `${prefix}${formatter(end * eased)}${suffix}`;
      if (progress < 1) {
        requestAnimationFrame(tick);
      } else {
        el.textContent = `${prefix}${formatter(end)}${suffix}`;
      }
    }
    requestAnimationFrame(tick);
  }

  function initSlidingNavIndicator() {
    const nav = document.querySelector(".site-nav");
    if (!nav) return;
    const links = Array.from(nav.querySelectorAll(".nav-link"));
    if (!links.length) return;

    let indicator = nav.querySelector(".nav-indicator");
    if (!indicator) {
      indicator = document.createElement("span");
      indicator.className = "nav-indicator";
      indicator.setAttribute("aria-hidden", "true");
      nav.appendChild(indicator);
    }

    function moveTo(link) {
      if (!link) return;
      const navRect = nav.getBoundingClientRect();
      const rect = link.getBoundingClientRect();
      indicator.style.width = `${rect.width}px`;
      indicator.style.transform = `translateX(${rect.left - navRect.left}px)`;
    }

    const activeLink = nav.querySelector(".nav-link.active") || links[0];
    requestAnimationFrame(() => moveTo(activeLink));
    window.addEventListener("resize", () => moveTo(nav.querySelector(".nav-link.active") || links[0]));

    links.forEach((link) => {
      link.addEventListener("mouseenter", () => moveTo(link));
      link.addEventListener("focus", () => moveTo(link));
    });
    nav.addEventListener("mouseleave", () => moveTo(nav.querySelector(".nav-link.active") || links[0]));
  }

  function initPageTransitionFallback() {
    // Only intercept when browser lacks native cross-document View Transitions
    const supportsCrossDocVT = "onpagereveal" in window;
    const prefersReduced =
      window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (supportsCrossDocVT || prefersReduced) return;

    document.querySelectorAll(".site-nav .nav-link, .brand-link").forEach((link) => {
      link.addEventListener("click", (e) => {
        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
        const href = link.getAttribute("href");
        if (!href || href.startsWith("http")) return;
        const current = window.location.pathname.replace(/\/+$/, "") || "/";
        const next = href.replace(/\/+$/, "") || "/";
        if (current === next) return;
        const main = document.querySelector("main.container");
        if (!main) return;
        e.preventDefault();
        main.classList.add("page-exiting");
        setTimeout(() => {
          window.location.href = href;
        }, 180);
      });
    });
  }

  const RULEBOOK_PDF_URL = "/static/docs/legal_metrology_rules_2011.pdf";

  function initRulebookDrawer() {
    if (document.getElementById("rulebookDrawer")) return;

    const backdrop = document.createElement("div");
    backdrop.id = "rulebookBackdrop";
    backdrop.className = "rulebook-backdrop";
    backdrop.setAttribute("aria-hidden", "true");

    const drawer = document.createElement("aside");
    drawer.id = "rulebookDrawer";
    drawer.className = "rulebook-drawer";
    drawer.setAttribute("role", "dialog");
    drawer.setAttribute("aria-modal", "true");
    drawer.setAttribute("aria-label", "Legal Metrology Rules 2011 PDF Reference");
    drawer.setAttribute("aria-hidden", "true");
    drawer.innerHTML = `
      <div class="rulebook-header">
        <div class="rulebook-title-wrap">
          <h2 class="rulebook-title">Legal Metrology (Packaged Commodities) Rules, 2011</h2>
          <span class="rulebook-ref-badge" id="rulebookRefBadge" hidden></span>
        </div>
        <div class="rulebook-actions">
          <a href="${RULEBOOK_PDF_URL}" target="_blank" rel="noopener" class="btn-ghost rulebook-open-link">Open in Tab</a>
          <button type="button" class="btn-ghost" id="rulebookCloseBtn">Close</button>
        </div>
      </div>
      <div class="rulebook-body">
        <iframe
          id="rulebookIframe"
          class="rulebook-iframe"
          title="Legal Metrology (Packaged Commodities) Rules, 2011"
        ></iframe>
        <div class="rulebook-fallback">
          <span>Use Cmd+F / Ctrl+F inside the viewer to jump to a rule.</span>
          <a href="${RULEBOOK_PDF_URL}" target="_blank" rel="noopener">Download / open PDF</a>
        </div>
      </div>
    `;

    document.body.appendChild(backdrop);
    document.body.appendChild(drawer);

    const iframe = document.getElementById("rulebookIframe");
    const refBadge = document.getElementById("rulebookRefBadge");
    const closeBtn = document.getElementById("rulebookCloseBtn");
    let loaded = false;

    function openRulebook(refText) {
      if (!loaded) {
        iframe.src = `${RULEBOOK_PDF_URL}#view=FitH`;
        loaded = true;
      }
      if (refText && String(refText).trim()) {
        refBadge.textContent = `Ref: ${String(refText).trim()}`;
        refBadge.hidden = false;
      } else {
        refBadge.hidden = true;
      }
      backdrop.classList.add("open");
      drawer.classList.add("open");
      backdrop.setAttribute("aria-hidden", "false");
      drawer.setAttribute("aria-hidden", "false");
      closeBtn.focus();
    }

    function closeRulebook() {
      backdrop.classList.remove("open");
      drawer.classList.remove("open");
      backdrop.setAttribute("aria-hidden", "true");
      drawer.setAttribute("aria-hidden", "true");
    }

    backdrop.addEventListener("click", closeRulebook);
    closeBtn.addEventListener("click", closeRulebook);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && drawer.classList.contains("open")) {
        closeRulebook();
      }
    });

    // Global click delegation for RULEBOOK nav button and clickable citation tags
    document.addEventListener("click", (e) => {
      const openBtn = e.target.closest("[data-open-rulebook]");
      if (openBtn) {
        e.preventDefault();
        openRulebook(null);
        return;
      }
      const refBtn = e.target.closest("[data-rulebook-ref]");
      if (refBtn) {
        e.preventDefault();
        openRulebook(refBtn.getAttribute("data-rulebook-ref"));
      }
    });

    window.Ledger.openRulebook = openRulebook;
  }

  window.Ledger = {
    RULE_LABELS,
    escapeHtml,
    scoreTone,
    formatRuleLabel,
    formatDate,
    formatShortDate,
    showError,
    clearError,
    normalizeScanRecord,
    buildViolationsHtml,
    buildExemptionsHtml,
    buildChecklistHtml,
    exportScansCsv,
    printReport,
    checkHealth,
    markActiveNav,
    fetchScans,
    animateCounter,
  };

  document.addEventListener("DOMContentLoaded", () => {
    const dateEl = document.getElementById("gazetteDate");
    if (dateEl) {
      dateEl.textContent = new Date()
        .toLocaleDateString("en-IN", { day: "2-digit", month: "short", year: "numeric" })
        .toUpperCase();
    }
    markActiveNav();
    initSlidingNavIndicator();
    initPageTransitionFallback();
    initRulebookDrawer();
    checkHealth();
  });
})();
