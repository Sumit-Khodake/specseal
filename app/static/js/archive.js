(function () {
  const {
    escapeHtml,
    scoreTone,
    formatDate,
    showError,
    clearError,
    buildViolationsHtml,
    buildExemptionsHtml,
    exportScansCsv,
    printReport,
    fetchScans,
  } = window.Ledger;

  const state = {
    allScans: [],
    filtered: [],
    sortKey: "created_at",
    sortDir: "desc",
  };

  document.addEventListener("DOMContentLoaded", () => {
    const searchInput = document.getElementById("archiveSearch");
    const categoryFilter = document.getElementById("categoryFilter");
    const sourceFilter = document.getElementById("sourceFilter");
    const statusFilter = document.getElementById("statusFilter");
    const refreshBtn = document.getElementById("refreshArchiveBtn");
    const exportCsvBtn = document.getElementById("exportCsvBtn");
    const archiveError = document.getElementById("archiveError");
    const archiveErrorMsg = document.getElementById("archiveErrorMsg");
    const archiveBody = document.getElementById("archiveBody");

    const drawerBackdrop = document.getElementById("drawerBackdrop");
    const archiveDrawer = document.getElementById("archiveDrawer");
    const drawerKicker = document.getElementById("drawerKicker");
    const drawerCloseBtn = document.getElementById("drawerCloseBtn");
    const drawerPrintBtn = document.getElementById("drawerPrintBtn");
    const drawerBody = document.getElementById("drawerBody");

    function applyFiltersAndRender() {
      const q = (searchInput.value || "").trim().toLowerCase();
      const cat = categoryFilter.value;
      const src = sourceFilter.value;
      const status = statusFilter.value;

      const list = state.allScans.filter((row) => {
        if (cat !== "ALL" && row.product_category.toUpperCase() !== cat) return false;
        if (src !== "ALL" && row.source_type.toUpperCase() !== src) return false;
        if (status === "COMPLIANT" && !row.is_compliant) return false;
        if (status === "NON-COMPLIANT" && row.is_compliant) return false;
        if (q) {
          const hay = `${row.product_name} ${row.product_category} ${row.extracted_text}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      });

      const dir = state.sortDir === "asc" ? 1 : -1;
      list.sort((a, b) => {
        let av = a[state.sortKey];
        let bv = b[state.sortKey];
        if (state.sortKey === "compliance_score") {
          return (Number(av) - Number(bv)) * dir;
        }
        if (state.sortKey === "is_compliant") {
          return (Number(av) - Number(bv)) * dir;
        }
        if (state.sortKey === "created_at") {
          return (new Date(av || 0).getTime() - new Date(bv || 0).getTime()) * dir;
        }
        return String(av || "").localeCompare(String(bv || "")) * dir;
      });

      state.filtered = list;
      exportCsvBtn.disabled = list.length === 0;
      renderTable(list);
    }

    function sortIndicator(key) {
      const isSorted = state.sortKey === key;
      const arrow = isSorted ? (state.sortDir === "asc" ? "▲" : "▼") : "↕";
      return { cls: isSorted ? "sortable sorted" : "sortable", arrow };
    }

    function renderTable(rows) {
      if (!rows.length) {
        const msg = state.allScans.length
          ? "No audits match your current search or filter criteria."
          : "No audits recorded yet. Run an analysis on the Audit Desk to populate the ledger.";
        archiveBody.innerHTML = `<div class="table-empty">${escapeHtml(msg)}</div>`;
        return;
      }

      const cols = [
        { key: "product_name", label: "Product" },
        { key: "product_category", label: "Category" },
        { key: "source_type", label: "Source" },
        { key: "is_compliant", label: "Status" },
        { key: "compliance_score", label: "Score" },
        { key: "created_at", label: "Recorded" },
      ];

      const headHtml = cols
        .map((c) => {
          const s = sortIndicator(c.key);
          return `<th class="${s.cls}" data-sort="${c.key}">${escapeHtml(c.label)}<span class="sort-arrow">${s.arrow}</span></th>`;
        })
        .join("");

      const bodyHtml = rows
        .map((row, idx) => {
          const tone = scoreTone(row.compliance_score);
          return `
            <tr class="clickable row-reveal" style="animation-delay:${Math.min(idx * 28, 340)}ms" data-index="${idx}" tabindex="0" role="button" aria-label="View audit for ${escapeHtml(row.product_name)}">
              <td class="cell-product">${escapeHtml(row.product_name)}</td>
              <td><span class="badge badge-neutral">${escapeHtml(row.product_category.toUpperCase())}</span></td>
              <td><span class="badge badge-neutral">${escapeHtml(row.source_type.toUpperCase())}</span></td>
              <td>
                <span class="badge ${row.is_compliant ? "badge-pass" : "badge-fail"}">
                  ${row.is_compliant ? "Compliant" : "Non-Compliant"}
                </span>
              </td>
              <td class="cell-score ${tone}">${row.compliance_score}/100</td>
              <td class="cell-date">${escapeHtml(formatDate(row.created_at))}</td>
            </tr>
          `;
        })
        .join("");

      archiveBody.innerHTML = `
        <div class="table-wrap">
          <table class="ledger-table">
            <thead><tr>${headHtml}</tr></thead>
            <tbody>${bodyHtml}</tbody>
          </table>
        </div>
        <div class="table-footer">
          <span>Showing ${rows.length} of ${state.allScans.length} recorded audits</span>
          <span>Click any row for full report &amp; PDF print</span>
        </div>
      `;

      archiveBody.querySelectorAll("th.sortable").forEach((th) => {
        th.addEventListener("click", () => {
          const key = th.getAttribute("data-sort");
          if (state.sortKey === key) {
            state.sortDir = state.sortDir === "asc" ? "desc" : "asc";
          } else {
            state.sortKey = key;
            state.sortDir = key === "product_name" ? "asc" : "desc";
          }
          applyFiltersAndRender();
        });
      });

      archiveBody.querySelectorAll("tbody tr").forEach((tr) => {
        const open = () => {
          const idx = Number(tr.getAttribute("data-index"));
          if (!Number.isNaN(idx) && state.filtered[idx]) openDrawer(state.filtered[idx]);
        };
        tr.addEventListener("click", open);
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        });
      });
    }

    function openDrawer(scan) {
      const tone = scoreTone(scan.compliance_score);
      drawerKicker.textContent = scan.id != null ? `Archive Record · #${scan.id}` : "Archive Record";

      const checklistRowsHtml = scan.missing_declarations.length
        ? `
          <div class="verdict-section">
            <div class="section-header">
              <h4 class="section-title">Missing Declarations</h4>
              <span class="section-count">${scan.missing_declarations.length} missing</span>
            </div>
            <div class="missing-list">
              ${scan.missing_declarations
                .map((m) => `<span class="badge badge-fail">${escapeHtml(m)}</span>`)
                .join("")}
            </div>
          </div>`
        : "";

      drawerBody.innerHTML = `
        <div class="print-only-header">
          <h1 class="print-only-title">Legal Metrology Compliance Audit Report</h1>
          <p class="print-only-meta">
            Record #${escapeHtml(scan.id ?? "—")} · Recorded ${escapeHtml(formatDate(scan.created_at))} · Source: ${escapeHtml(scan.source_type.toUpperCase())} · Category: ${escapeHtml(scan.product_category.toUpperCase())}
          </p>
        </div>

        <div class="verdict-hero">
          <div class="verdict-top">
            <div>
              <div class="badge-row">
                <span class="badge ${scan.is_compliant ? "badge-pass" : "badge-fail"}">
                  ${scan.is_compliant ? "Compliant" : "Non-Compliant"}
                </span>
                <span class="badge badge-neutral">${escapeHtml(scan.product_category.toUpperCase())}</span>
                <span class="badge badge-neutral">${escapeHtml(scan.source_type.toUpperCase())}</span>
              </div>
              <h3 class="verdict-product" id="drawerTitle">${escapeHtml(scan.product_name)}</h3>
              <div class="drawer-meta">
                Recorded ${escapeHtml(formatDate(scan.created_at))} · ${
                  scan.is_compliant
                    ? "Sec. 36(1): Compliant"
                    : "Jan Vishwas 2026 (Sec. 36(1)): 1st Warning · 2nd ≤₹5L · Subseq. ₹25L–₹50L"
                }
              </div>
            </div>
            <div class="score-block">
              <span class="score-value ${tone}">${scan.compliance_score}</span><span class="score-denom">/100</span>
            </div>
          </div>
          <div class="score-track">
            <div class="score-fill ${tone}" id="drawerScoreFill"></div>
          </div>
          <p class="verdict-summary">${escapeHtml(scan.summary)}</p>
        </div>

        ${checklistRowsHtml}
        ${buildExemptionsHtml(scan.exemptions)}

        <div class="verdict-section">
          <div class="section-header">
            <h4 class="section-title">Violations &amp; Citations</h4>
            <span class="section-count">${scan.violations.length} ${scan.violations.length === 1 ? "issue" : "issues"}</span>
          </div>
          ${buildViolationsHtml(scan.violations, false)}
        </div>

        <div class="verdict-section">
          <details class="ocr-details" open>
            <summary>${escapeHtml(scan.source_type === "url" ? "Extracted Listing Text" : "Raw OCR Transcript")}</summary>
            <pre class="ocr-pre">${escapeHtml(scan.extracted_text || "No transcript stored.")}</pre>
          </details>
        </div>
      `;

      drawerBackdrop.classList.add("open");
      archiveDrawer.classList.add("open");
      archiveDrawer.setAttribute("aria-hidden", "false");
      drawerBackdrop.setAttribute("aria-hidden", "false");
      document.body.style.overflow = "hidden";

      const fill = document.getElementById("drawerScoreFill");
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (fill) fill.style.width = `${scan.compliance_score}%`;
        });
      });

      drawerCloseBtn.focus();
    }

    function closeDrawer() {
      drawerBackdrop.classList.remove("open");
      archiveDrawer.classList.remove("open");
      archiveDrawer.setAttribute("aria-hidden", "true");
      drawerBackdrop.setAttribute("aria-hidden", "true");
      document.body.style.overflow = "";
    }

    async function load() {
      clearError(archiveError);
      refreshBtn.disabled = true;
      archiveBody.innerHTML = `<div class="table-empty">Loading compliance archive…</div>`;
      try {
        state.allScans = await fetchScans();
        applyFiltersAndRender();
      } catch (err) {
        archiveBody.innerHTML = `<div class="table-empty">Could not load recorded audits.</div>`;
        showError(archiveError, archiveErrorMsg, err.message || "Failed to fetch /scans.");
      } finally {
        refreshBtn.disabled = false;
      }
    }

    searchInput.addEventListener("input", applyFiltersAndRender);
    categoryFilter.addEventListener("change", applyFiltersAndRender);
    sourceFilter.addEventListener("change", applyFiltersAndRender);
    statusFilter.addEventListener("change", applyFiltersAndRender);
    refreshBtn.addEventListener("click", load);
    exportCsvBtn.addEventListener("click", () => exportScansCsv(state.filtered));
    drawerPrintBtn.addEventListener("click", () => printReport("drawer"));
    drawerCloseBtn.addEventListener("click", closeDrawer);
    drawerBackdrop.addEventListener("click", closeDrawer);
    document.addEventListener("keydown", (e) => {
      if (e.key === "Escape" && archiveDrawer.classList.contains("open")) closeDrawer();
    });

    load();
  });
})();
