(function () {
  const {
    escapeHtml,
    formatRuleLabel,
    formatShortDate,
    showError,
    clearError,
    fetchScans,
    animateCounter,
  } = window.Ledger;

  const PALETTE = {
    ink: "#1C1B18",
    muted: "#6B6860",
    border: "#E2DDD2",
    sage: "#3D6B4F",
    red: "#9E2F2B",
    ochre: "#A66E1B",
    slate: "#4A5568",
    bg: "#F7F5F0",
  };

  let chartInstances = [];

  function destroyCharts() {
    chartInstances.forEach((c) => {
      try { c.destroy(); } catch {}
    });
    chartInstances = [];
  }

  function applyChartDefaults() {
    if (typeof Chart === "undefined") return;
    Chart.defaults.font.family = '"JetBrains Mono", ui-monospace, Menlo, monospace';
    Chart.defaults.font.size = 11;
    Chart.defaults.color = PALETTE.muted;
    Chart.defaults.plugins.tooltip.backgroundColor = PALETTE.ink;
    Chart.defaults.plugins.tooltip.titleColor = "#FFFFFF";
    Chart.defaults.plugins.tooltip.bodyColor = "#F7F5F0";
    Chart.defaults.plugins.tooltip.cornerRadius = 2;
    Chart.defaults.plugins.tooltip.padding = 10;
    Chart.defaults.plugins.tooltip.displayColors = true;
    Chart.defaults.animation.duration = 450;
  }

  function renderAnalytics(scans) {
    destroyCharts();

    const total = scans.length;
    const imageCount = scans.filter((s) => s.source_type === "image").length;
    const urlCount = scans.filter((s) => s.source_type === "url").length;
    const compliantCount = scans.filter((s) => s.is_compliant).length;
    const nonCompliantCount = total - compliantCount;
    const avgScore = total
      ? Math.round(scans.reduce((acc, s) => acc + s.compliance_score, 0) / total)
      : 0;
    const complianceRate = total ? Math.round((compliantCount / total) * 100) : 0;
    const penaltyExposure = scans.reduce((acc, s) => acc + (s.penalty_estimate || 0), 0);

    document.querySelectorAll(".kpi-card").forEach((card, i) => {
      card.style.animationDelay = `${i * 55}ms`;
    });
    document.querySelectorAll(".charts-grid .panel").forEach((panel, i) => {
      panel.style.animationDelay = `${140 + i * 65}ms`;
    });

    const totalEl = document.getElementById("kpiTotal");
    animateCounter(totalEl, total, { duration: 600 });
    document.getElementById("kpiTotalSub").textContent = `${imageCount} IMAGE · ${urlCount} URL`;

    const avgEl = document.getElementById("kpiAvgScore");
    if (total) {
      animateCounter(avgEl, avgScore, { duration: 650 });
    } else {
      avgEl.textContent = "—";
    }
    avgEl.className = `kpi-value ${total ? (avgScore >= 80 ? "pass" : avgScore >= 50 ? "warn" : "fail") : ""}`;

    const rateEl = document.getElementById("kpiRate");
    if (total) {
      animateCounter(rateEl, complianceRate, { duration: 650, suffix: "%" });
    } else {
      rateEl.textContent = "—";
    }
    rateEl.className = `kpi-value ${total ? (complianceRate >= 80 ? "pass" : complianceRate >= 50 ? "warn" : "fail") : ""}`;
    document.getElementById("kpiRateSub").textContent = `${compliantCount} compliant · ${nonCompliantCount} non-compliant`;

    const penEl = document.getElementById("kpiPenalty");
    animateCounter(penEl, penaltyExposure, {
      duration: 720,
      prefix: "₹",
      format: (n) => Math.round(n).toLocaleString("en-IN"),
    });
    penEl.className = `kpi-value ${penaltyExposure > 0 ? "fail" : "pass"}`;

    document.getElementById("donutComplianceTotal").textContent = String(total);

    // Aggregate missing declarations
    const missingCounts = {};
    scans.forEach((s) => {
      s.missing_declarations.forEach((field) => {
        const key = String(field || "").trim().toLowerCase();
        if (!key) return;
        missingCounts[key] = (missingCounts[key] || 0) + 1;
      });
    });
    const missingEntries = Object.entries(missingCounts)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 8);

    // Aggregate severities
    let highCount = 0;
    let medCount = 0;
    let lowCount = 0;
    const ruleRefCounts = {};
    scans.forEach((s) => {
      const seenRulesInScan = new Set();
      s.violations.forEach((v) => {
        const sev = String(v.severity || "MEDIUM").toUpperCase();
        if (sev === "HIGH") highCount++;
        else if (sev === "LOW") lowCount++;
        else medCount++;
        const ref = String(v.rule_reference || "").trim();
        if (ref) seenRulesInScan.add(ref);
      });
      s.exemptions.forEach((ex) => {
        const ref = String(ex.rule || "").trim();
        if (ref) seenRulesInScan.add(ref);
      });
      seenRulesInScan.forEach((ref) => {
        ruleRefCounts[ref] = (ruleRefCounts[ref] || 0) + 1;
      });
    });
    document.getElementById("donutSeverityTotal").textContent = String(highCount + medCount + lowCount);

    // Average score by category
    const categories = ["food", "medicine", "general"];
    const catScores = categories.map((cat) => {
      const subset = scans.filter((s) => s.product_category === cat);
      if (!subset.length) return 0;
      return Math.round(subset.reduce((a, b) => a + b.compliance_score, 0) / subset.length);
    });

    // Chronological trend
    const chronological = [...scans].sort(
      (a, b) => new Date(a.created_at || 0).getTime() - new Date(b.created_at || 0).getTime()
    );

    // Render charts if Chart.js loaded
    if (typeof Chart !== "undefined") {
      // 1. Compliance Split Donut
      chartInstances.push(
        new Chart(document.getElementById("chartCompliance"), {
          type: "doughnut",
          data: {
            labels: ["Compliant", "Non-Compliant"],
            datasets: [
              {
                data: total ? [compliantCount, nonCompliantCount] : [1, 0],
                backgroundColor: total ? [PALETTE.sage, PALETTE.red] : [PALETTE.border, PALETTE.border],
                borderColor: "#FFFFFF",
                borderWidth: 2,
                hoverOffset: 2,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "68%",
            plugins: {
              legend: {
                position: "bottom",
                labels: { boxWidth: 10, padding: 14, color: PALETTE.ink },
              },
            },
          },
        })
      );

      // 2. Most Frequently Missing Declarations (Horizontal Bar)
      chartInstances.push(
        new Chart(document.getElementById("chartMissing"), {
          type: "bar",
          data: {
            labels: missingEntries.length ? missingEntries.map(([k]) => formatRuleLabel(k)) : ["No missing fields"],
            datasets: [
              {
                label: "Scans Missing",
                data: missingEntries.length ? missingEntries.map(([, v]) => v) : [0],
                backgroundColor: PALETTE.red,
                borderRadius: 1,
                maxBarThickness: 20,
              },
            ],
          },
          options: {
            indexAxis: "y",
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              x: {
                beginAtZero: true,
                ticks: { precision: 0 },
                grid: { color: PALETTE.border },
                border: { color: PALETTE.border },
              },
              y: {
                grid: { display: false },
                border: { color: PALETTE.border },
              },
            },
          },
        })
      );

      // 3. Violation Severity Split (Donut)
      const totalSev = highCount + medCount + lowCount;
      chartInstances.push(
        new Chart(document.getElementById("chartSeverity"), {
          type: "doughnut",
          data: {
            labels: lowCount ? ["HIGH", "MEDIUM", "LOW"] : ["HIGH", "MEDIUM"],
            datasets: [
              {
                data: totalSev
                  ? lowCount
                    ? [highCount, medCount, lowCount]
                    : [highCount, medCount]
                  : [1, 0],
                backgroundColor: totalSev
                  ? lowCount
                    ? [PALETTE.red, PALETTE.ochre, PALETTE.slate]
                    : [PALETTE.red, PALETTE.ochre]
                  : [PALETTE.border, PALETTE.border],
                borderColor: "#FFFFFF",
                borderWidth: 2,
                hoverOffset: 2,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            cutout: "68%",
            plugins: {
              legend: {
                position: "bottom",
                labels: { boxWidth: 10, padding: 14, color: PALETTE.ink },
              },
            },
          },
        })
      );

      // 4. Average Score by Category (Bar)
      chartInstances.push(
        new Chart(document.getElementById("chartCategory"), {
          type: "bar",
          data: {
            labels: ["FOOD", "MEDICINE", "GENERAL"],
            datasets: [
              {
                label: "Avg Score",
                data: catScores,
                backgroundColor: [PALETTE.sage, PALETTE.slate, PALETTE.ochre],
                borderRadius: 1,
                maxBarThickness: 46,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              y: {
                beginAtZero: true,
                max: 100,
                grid: { color: PALETTE.border },
                border: { color: PALETTE.border },
              },
              x: {
                grid: { display: false },
                border: { color: PALETTE.border },
              },
            },
          },
        })
      );

      // 5. Compliance Score Trend (Full-Width Line)
      chartInstances.push(
        new Chart(document.getElementById("chartTrend"), {
          type: "line",
          data: {
            labels: chronological.map((s) => formatShortDate(s.created_at)),
            datasets: [
              {
                label: "Compliance Score",
                data: chronological.map((s) => s.compliance_score),
                borderColor: PALETTE.ink,
                backgroundColor: PALETTE.ink,
                borderWidth: 1.75,
                pointRadius: 3.5,
                pointHoverRadius: 5,
                pointBackgroundColor: "#FFFFFF",
                pointBorderColor: PALETTE.ink,
                pointBorderWidth: 1.75,
                tension: 0.15,
                fill: false,
              },
            ],
          },
          options: {
            responsive: true,
            maintainAspectRatio: false,
            plugins: { legend: { display: false } },
            scales: {
              y: {
                beginAtZero: true,
                max: 100,
                grid: { color: PALETTE.border },
                border: { color: PALETTE.border },
              },
              x: {
                grid: { display: false },
                border: { color: PALETTE.border },
              },
            },
          },
        })
      );
    }

    // Top Cited Rules Summary Table
    const ruleEntries = Object.entries(ruleRefCounts).sort((a, b) => b[1] - a[1]);
    const rulesTableBody = document.getElementById("rulesSummaryBody");
    if (!ruleEntries.length) {
      rulesTableBody.innerHTML = `<div class="table-empty">No rule citations recorded across available scans.</div>`;
    } else {
      const rowsHtml = ruleEntries
        .map(([rule, count]) => {
          const share = total ? Math.round((count / total) * 100) : 0;
          return `
            <tr>
              <td class="cell-mono">${escapeHtml(rule)}</td>
              <td class="cell-mono">${count}</td>
              <td class="cell-mono">${share}% of scans</td>
            </tr>
          `;
        })
        .join("");

      rulesTableBody.innerHTML = `
        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Cited Rule / Standard</th>
                <th>Scans Triggered</th>
                <th>Share</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;
    }
  }

  document.addEventListener("DOMContentLoaded", () => {
    const refreshBtn = document.getElementById("refreshAnalyticsBtn");
    const errorBanner = document.getElementById("analyticsError");
    const errorMsg = document.getElementById("analyticsErrorMsg");

    applyChartDefaults();

    async function load() {
      clearError(errorBanner);
      refreshBtn.disabled = true;
      try {
        const scans = await fetchScans();
        renderAnalytics(scans);
      } catch (err) {
        showError(errorBanner, errorMsg, err.message || "Failed to load scan analytics.");
      } finally {
        refreshBtn.disabled = false;
      }
    }

    refreshBtn.addEventListener("click", load);
    load();
  });
})();
