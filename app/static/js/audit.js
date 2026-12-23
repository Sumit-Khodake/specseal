(function () {
  const {
    escapeHtml,
    scoreTone,
    formatDate,
    showError,
    clearError,
    buildViolationsHtml,
    buildExemptionsHtml,
    buildChecklistHtml,
    printReport,
    animateCounter,
  } = window.Ledger;

  const MAX_UPLOAD_IMAGES = 4;
  const MAX_BULK_URLS = 10;

  const state = {
    files: [], // Array of { file, previewUrl }
    imageProductImages: [],
    activeImageGalleryIndex: 0,
    urlProductImages: [],
    activeGalleryIndex: 0,
    bulkResults: [], // Array of { url, status: 'PENDING'|'RUNNING'|'OK'|'FAILED', data, error }
    viewingFromBulk: false,
    isAuditing: false,
    pipelineTimers: [],
    intakeMode: "image",
    ocrBoxes: [],
    imageSize: null,
    showBoxes: true,
    boxFilter: "all",
    hoveredBoxIdx: -1,
    highlightedField: null,
  };

  const BOX_SHORT_TAGS = {
    mrp: "MRP",
    net_quantity: "QTY",
    mfg_date: "MFG",
    expiry_best_before: "EXP",
    manufacturer: "MFGR",
    customer_care: "CARE",
    fssai_license: "FSSAI",
    generic_name: "NAME",
    ingredients_list: "INGR",
  };

  const URL_EVIDENCE_PATTERNS = [
    { field: "fssai_license", re: /\b(?:fssai|lic\.?\s*no\.?)[:\s#.\-]*\d{14}\b|\b[12]\d{13}\b/gi },
    { field: "mrp", re: /\b(?:mrp|m\.r\.p|max\.?\s+retail\s+price)\b[^|]{0,40}|₹\s*\d+(?:\.\d{1,2})?/gi },
    { field: "net_quantity", re: /\bnet\s*(?:wt|weight|qty|quantity)\s*[:\-]?\s*\d+(?:\.\d+)?\s*(?:g|gm|gms|kg|ml|l|ltr|pcs|units?|pack)\b|\b\d+(?:\.\d+)?\s*(?:g|gm|kg|ml|l|ltr|pcs|tablets?|caps?|capsules?)\b/gi },
    { field: "expiry_best_before", re: /\b(?:best\s+before|exp(?:iry|\.)?\s*(?:date)?|use\s+by|use\s+within)\s*[:\-]?\s*[^|]{2,40}/gi },
    { field: "manufacturer", re: /\b(?:manufactured\s+by|packed\s+by|marketed\s+by|mfd\.?\s*by|mfg\.?\s*by)\s*[:\-]?\s*[^|]{2,70}|\b[1-9]\d{5}\b/gi },
    { field: "customer_care", re: /\b1800[\s\-]?\d{3}[\s\-]?\d{3,4}\b|[A-Za-z0-9._%+\-]+@[A-Za-z0-9.\-]+\.[A-Za-z]{2,}/gi },
  ];

  function collectEvidenceMatches(rawText, extractedValues, productCategory) {
    const text = String(rawText || "");
    if (!text) return [];

    const candidates = [];
    const safeValues = extractedValues && typeof extractedValues === "object" ? extractedValues : {};

    // 1. Exact substrings from backend extracted_values (skip mfg_date for URLs & fssai for non-food)
    Object.entries(safeValues).forEach(([field, value]) => {
      if (field === "mfg_date") return;
      if (field === "fssai_license" && productCategory !== "food") return;
      const needle = String(value || "").trim();
      if (needle.length < 3) return;
      const idx = text.toLowerCase().indexOf(needle.toLowerCase());
      if (idx >= 0) {
        candidates.push({ start: idx, end: idx + needle.length, field, snippet: text.slice(idx, idx + needle.length) });
      }
    });

    // 2. Fallback/additional matches from lightweight regexes
    URL_EVIDENCE_PATTERNS.forEach(({ field, re }) => {
      if (field === "fssai_license" && productCategory !== "food") return;
      re.lastIndex = 0;
      let m;
      let count = 0;
      while ((m = re.exec(text)) !== null && count < 4) {
        const snippet = m[0].trim();
        if (snippet.length >= 2) {
          candidates.push({ start: m.index, end: m.index + m[0].length, field, snippet });
          count++;
        }
      }
    });

    // Sort by start index, then longer match first, and drop overlaps
    candidates.sort((a, b) => a.start - b.start || (b.end - b.start) - (a.end - a.start));
    const merged = [];
    let lastEnd = -1;
    for (const c of candidates) {
      if (c.start >= lastEnd) {
        merged.push(c);
        lastEnd = c.end;
      }
    }
    return merged;
  }

  function buildHighlightedTranscriptHtml(rawText, matches) {
    if (!rawText) return "No text extracted.";
    if (!matches.length) return escapeHtml(rawText);

    let out = "";
    let cursor = 0;
    for (const m of matches) {
      if (m.start > cursor) {
        out += escapeHtml(rawText.slice(cursor, m.start));
      }
      const tag = BOX_SHORT_TAGS[m.field] || m.field.toUpperCase();
      out += `<mark class="ev-mark" data-field="${escapeHtml(m.field)}">${escapeHtml(rawText.slice(m.start, m.end))}</mark><span class="ev-tag">${escapeHtml(tag)}</span>`;
      cursor = m.end;
    }
    if (cursor < rawText.length) {
      out += escapeHtml(rawText.slice(cursor));
    }
    return out;
  }

  function buildMatchedListHtml(matches, extractedValues, productCategory) {
    const items = [...matches];
    // Include extracted_values entries that might not have matched verbatim substring
    const seenFields = new Set(items.map((m) => m.field));
    if (extractedValues && typeof extractedValues === "object") {
      Object.entries(extractedValues).forEach(([field, val]) => {
        if (field === "mfg_date") return;
        if (field === "fssai_license" && productCategory !== "food") return;
        const snippet = String(val || "").trim();
        if (snippet && !seenFields.has(field)) {
          items.push({ field, snippet });
        }
      });
    }

    if (!items.length) {
      return `<div class="ev-empty">No matched declaration snippets detected in this listing.</div>`;
    }

    return `<div class="ev-matched-list">${items
      .map((item) => {
        const tag = BOX_SHORT_TAGS[item.field] || item.field.toUpperCase();
        return `
          <div class="ev-snippet-card" data-field="${escapeHtml(item.field)}">
            <span class="ev-tag">${escapeHtml(tag)}</span>
            <span>${escapeHtml(item.snippet)}</span>
          </div>
        `;
      })
      .join("")}</div>`;
  }

  const PIPELINE_COPY = {
    image: {
      heading: "Evaluating commodity label",
      sub: "Running local OCR, deterministic checks, and regulatory retrieval.",
      steps: [
        { title: "OpenCV CLAHE preprocessing", desc: "Contrast normalization and denoising for label legibility" },
        { title: "EasyOCR (en+hi) extraction", desc: "Reading English and Devanagari declarations from the package" },
        { title: "Deterministic checks", desc: "Scanning for MRP, net quantity, manufacturer, expiry, FSSAI & care" },
        { title: "Legal Metrology RAG & Ollama verdict", desc: "Grounding findings against retrieved statutory excerpts" },
      ],
    },
    url: {
      heading: "Auditing product listing",
      sub: "Fetching page markup, extracting declarations, and evaluating compliance.",
      steps: [
        { title: "Fetching page", desc: "Requesting listing HTML with redirect handling and timeout guard" },
        { title: "Extracting listing text", desc: "Stripping scripts, navigation, and metadata noise from the DOM" },
        { title: "Running declaration checks", desc: "Scanning for MRP, net quantity, manufacturer, expiry, FSSAI & care" },
        { title: "Legal Metrology RAG & Ollama verdict", desc: "Grounding findings against retrieved statutory excerpts" },
      ],
    },
  };

  document.addEventListener("DOMContentLoaded", () => {
    const dropzone = document.getElementById("dropzone");
    const fileInput = document.getElementById("fileInput");
    const previewImg = document.getElementById("previewImg");
    const sharedPreviewBlock = document.getElementById("sharedPreviewBlock");
    const galleryStrip = document.getElementById("galleryStrip");
    const urlImageNote = document.getElementById("urlImageNote");
    const bboxCanvas = document.getElementById("bboxCanvas");
    const bboxTooltip = document.getElementById("bboxTooltip");
    const bboxControls = document.getElementById("bboxControls");
    const bboxToggle = document.getElementById("bboxToggle");
    const bboxFilterAll = document.getElementById("bboxFilterAll");
    const bboxFilterMatched = document.getElementById("bboxFilterMatched");
    const fileNameEl = document.getElementById("fileName");
    const queuedFilesList = document.getElementById("queuedFilesList");
    const removeFileBtn = document.getElementById("removeFileBtn");
    const runAuditBtn = document.getElementById("runAuditBtn");
    const modeImageBtn = document.getElementById("modeImageBtn");
    const modeUrlBtn = document.getElementById("modeUrlBtn");
    const modeBulkBtn = document.getElementById("modeBulkBtn");
    const intakeKindLabel = document.getElementById("intakeKindLabel");
    const intakeImagePane = document.getElementById("intakeImagePane");
    const intakeUrlPane = document.getElementById("intakeUrlPane");
    const intakeBulkPane = document.getElementById("intakeBulkPane");
    const listingUrlInput = document.getElementById("listingUrlInput");
    const scanUrlBtn = document.getElementById("scanUrlBtn");
    const bulkUrlInput = document.getElementById("bulkUrlInput");
    const bulkCsvInput = document.getElementById("bulkCsvInput");
    const bulkCsvBtn = document.getElementById("bulkCsvBtn");
    const bulkUrlCount = document.getElementById("bulkUrlCount");
    const startBulkBtn = document.getElementById("startBulkBtn");
    const bulkProgress = document.getElementById("bulkProgress");
    const bulkProgressLabel = document.getElementById("bulkProgressLabel");
    const bulkProgressFill = document.getElementById("bulkProgressFill");
    const auditError = document.getElementById("auditError");
    const auditErrorMsg = document.getElementById("auditErrorMsg");
    const intakeStatusLine = document.getElementById("intakeStatusLine");
    const intakePanel = document.querySelector(".audit-intake-col");
    const resultMeta = document.getElementById("resultMeta");
    const emptyState = document.getElementById("emptyState");
    const pipelineState = document.getElementById("pipelineState");
    const pipelineHeading = pipelineState.querySelector(".pipeline-heading");
    const pipelineSub = pipelineState.querySelector(".pipeline-sub");
    const pipelineSteps = Array.from(document.querySelectorAll("#pipelineSteps .pipeline-step"));
    const bulkResultsView = document.getElementById("bulkResultsView");
    const verdictView = document.getElementById("verdictView");

    function hideTooltip() {
      bboxTooltip.hidden = true;
    }

    function clearBoxes() {
      state.ocrBoxes = [];
      state.imageSize = null;
      state.hoveredBoxIdx = -1;
      state.highlightedField = null;
      bboxControls.hidden = true;
      bboxCanvas.classList.add("hidden");
      hideTooltip();
      const ctx = bboxCanvas.getContext("2d");
      if (ctx) ctx.clearRect(0, 0, bboxCanvas.width, bboxCanvas.height);
    }

    function pointInPolygon(x, y, poly) {
      let inside = false;
      for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
        const xi = poly[i][0], yi = poly[i][1];
        const xj = poly[j][0], yj = poly[j][1];
        const intersect = yi > y !== yj > y && x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-9) + xi;
        if (intersect) inside = !inside;
      }
      return inside;
    }

    function getCanvasScale() {
      if (!state.imageSize || !state.imageSize.width || !state.imageSize.height) return null;
      const displayW = previewImg.clientWidth;
      const displayH = previewImg.clientHeight;
      if (!displayW || !displayH) return null;
      return {
        displayW,
        displayH,
        sx: displayW / state.imageSize.width,
        sy: displayH / state.imageSize.height,
      };
    }

    function getActiveGallery() {
      if (state.intakeMode === "image") {
        return {
          items: state.imageProductImages,
          activeIndex: state.activeImageGalleryIndex,
          setIndex: (idx) => { state.activeImageGalleryIndex = idx; },
        };
      }
      return {
        items: state.urlProductImages,
        activeIndex: state.activeGalleryIndex,
        setIndex: (idx) => { state.activeGalleryIndex = idx; },
      };
    }

    function renderGalleryStrip() {
      const gallery = getActiveGallery();
      const showStrip = gallery.items.length > 0 && (state.intakeMode === "url" || gallery.items.length > 1);
      galleryStrip.hidden = !showStrip;
      if (!showStrip) {
        galleryStrip.innerHTML = "";
        return;
      }

      galleryStrip.innerHTML = gallery.items
        .map((img, idx) => {
          const matchedCount = (img.ocr_boxes || []).filter((b) => Boolean(b.field)).length;
          const activeCls = idx === gallery.activeIndex ? " active" : "";
          const fieldMatchCls =
            state.highlightedField && (img.ocr_boxes || []).some((b) => b.field === state.highlightedField)
              ? " has-field-match"
              : "";
          const countCls = matchedCount > 0 ? "" : " zero";
          return `
            <button
              type="button"
              class="gallery-thumb${activeCls}${fieldMatchCls}"
              data-gallery-idx="${idx}"
              title="${escapeHtml(img.label || `Image ${idx + 1}`)} (${matchedCount} matched)"
              aria-label="${escapeHtml(img.label || `Image ${idx + 1}`)}, ${matchedCount} matched declarations"
            >
              <img src="${escapeHtml(img.data_url)}" alt="${escapeHtml(img.label || `Image ${idx + 1}`)}" />
              <span class="gallery-thumb-idx">${String(idx + 1).padStart(2, "0")}</span>
              <span class="gallery-thumb-count${countCls}">${matchedCount}</span>
            </button>
          `;
        })
        .join("");

      galleryStrip.querySelectorAll(".gallery-thumb").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          const idx = Number(btn.getAttribute("data-gallery-idx"));
          if (!Number.isNaN(idx) && gallery.items[idx]) {
            gallery.setIndex(idx);
            state.hoveredBoxIdx = -1;
            hideTooltip();
            syncActivePreview();
          }
        });
      });
    }

    function syncActivePreview() {
      const isImage = state.intakeMode === "image";
      if (isImage) urlImageNote.hidden = true;

      const gallery = getActiveGallery();
      const activeImg = gallery.items[gallery.activeIndex] || null;
      if (activeImg && activeImg.data_url) {
        state.ocrBoxes = Array.isArray(activeImg.ocr_boxes) ? activeImg.ocr_boxes : [];
        state.imageSize = activeImg.image_size || null;
        if (previewImg.getAttribute("src") !== activeImg.data_url) {
          previewImg.classList.add("swapping");
          previewImg.src = activeImg.data_url;
          requestAnimationFrame(() => {
            requestAnimationFrame(() => previewImg.classList.remove("swapping"));
          });
        }
        sharedPreviewBlock.hidden = false;
      } else if (isImage && state.files.length > 0) {
        state.ocrBoxes = [];
        state.imageSize = null;
        previewImg.src = state.files[0].previewUrl;
        sharedPreviewBlock.hidden = false;
      } else {
        state.ocrBoxes = [];
        state.imageSize = null;
        previewImg.removeAttribute("src");
        sharedPreviewBlock.hidden = true;
      }
      renderGalleryStrip();
      bboxControls.hidden = !(state.ocrBoxes.length > 0 && state.imageSize);
      drawBoxes();
    }

    function drawBoxes() {
      const hasBoxes = state.ocrBoxes.length > 0 && state.imageSize && state.showBoxes && !sharedPreviewBlock.hidden;
      bboxCanvas.classList.toggle("hidden", !hasBoxes);
      if (!hasBoxes) {
        hideTooltip();
        return;
      }

      const scale = getCanvasScale();
      if (!scale) return;

      const dpr = window.devicePixelRatio || 1;
      bboxCanvas.width = Math.round(scale.displayW * dpr);
      bboxCanvas.height = Math.round(scale.displayH * dpr);
      bboxCanvas.style.width = `${scale.displayW}px`;
      bboxCanvas.style.height = `${scale.displayH}px`;

      const ctx = bboxCanvas.getContext("2d");
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, scale.displayW, scale.displayH);

      state.ocrBoxes.forEach((box, idx) => {
        const isMatched = Boolean(box.field);
        const isCrossHighlighted = Boolean(state.highlightedField && box.field === state.highlightedField);
        const isHovered = idx === state.hoveredBoxIdx;

        if (!isMatched && state.boxFilter === "matched" && !isCrossHighlighted && !isHovered) {
          return;
        }

        const poly = (box.bbox || []).map((pt) => [pt[0] * scale.sx, pt[1] * scale.sy]);
        if (poly.length < 3) return;

        ctx.beginPath();
        ctx.moveTo(poly[0][0], poly[0][1]);
        for (let i = 1; i < poly.length; i++) ctx.lineTo(poly[i][0], poly[i][1]);
        ctx.closePath();

        if (isMatched || isCrossHighlighted) {
          ctx.fillStyle = isHovered || isCrossHighlighted ? "rgba(61, 107, 79, 0.22)" : "rgba(61, 107, 79, 0.10)";
          ctx.fill();
          ctx.lineWidth = isHovered || isCrossHighlighted ? 2.5 : 2;
          ctx.strokeStyle = "#3D6B4F";
          ctx.stroke();

          // Small mono tag above the top-left corner
          const tagText = BOX_SHORT_TAGS[box.field] || String(box.field || "").toUpperCase();
          if (tagText) {
            let minX = Infinity, minY = Infinity;
            poly.forEach(([px, py]) => {
              if (px < minX) minX = px;
              if (py < minY) minY = py;
            });
            ctx.font = '500 9px "JetBrains Mono", ui-monospace, monospace';
            const padX = 3;
            const tw = ctx.measureText(tagText).width;
            const th = 12;
            const lx = Math.max(0, Math.min(scale.displayW - tw - padX * 2, minX));
            const ly = Math.max(0, minY - th - 1);
            ctx.fillStyle = "#3D6B4F";
            ctx.fillRect(lx, ly, tw + padX * 2, th);
            ctx.fillStyle = "#FFFFFF";
            ctx.textBaseline = "top";
            ctx.fillText(tagText, lx + padX, ly + 1.5);
          }
        } else {
          ctx.fillStyle = isHovered ? "rgba(28, 27, 24, 0.08)" : "transparent";
          if (isHovered) ctx.fill();
          ctx.lineWidth = isHovered ? 1.5 : 1;
          ctx.strokeStyle = isHovered ? "rgba(28, 27, 24, 0.85)" : "rgba(107, 104, 96, 0.45)";
          ctx.stroke();
        }
      });
    }

    function setBoxFilter(mode) {
      state.boxFilter = mode;
      bboxFilterAll.classList.toggle("active", mode === "all");
      bboxFilterMatched.classList.toggle("active", mode === "matched");
      state.hoveredBoxIdx = -1;
      hideTooltip();
      drawBoxes();
    }

    bboxToggle.addEventListener("change", () => {
      state.showBoxes = bboxToggle.checked;
      drawBoxes();
    });
    bboxFilterAll.addEventListener("click", (e) => {
      e.stopPropagation();
      setBoxFilter("all");
    });
    bboxFilterMatched.addEventListener("click", (e) => {
      e.stopPropagation();
      setBoxFilter("matched");
    });

    bboxCanvas.addEventListener("mousemove", (e) => {
      const scale = getCanvasScale();
      if (!scale || !state.ocrBoxes.length) return;
      const rect = bboxCanvas.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;

      let hit = -1;
      for (let i = state.ocrBoxes.length - 1; i >= 0; i--) {
        const box = state.ocrBoxes[i];
        if (!box.field && state.boxFilter === "matched") continue;
        const poly = (box.bbox || []).map((pt) => [pt[0] * scale.sx, pt[1] * scale.sy]);
        if (poly.length >= 3 && pointInPolygon(x, y, poly)) {
          hit = i;
          break;
        }
      }

      if (hit !== state.hoveredBoxIdx) {
        state.hoveredBoxIdx = hit;
        drawBoxes();
      }

      if (hit >= 0) {
        const box = state.ocrBoxes[hit];
        const fieldLabel = box.field ? (BOX_SHORT_TAGS[box.field] || box.field.toUpperCase()) : "OCR TEXT";
        const confPct = Math.round((Number(box.confidence) || 0) * 100);
        bboxTooltip.innerHTML = `
          <div class="bbox-tooltip-head">
            <span>${escapeHtml(fieldLabel)}</span>
            <span>${confPct}%</span>
          </div>
          <div class="bbox-tooltip-text">${escapeHtml(box.text)}</div>
        `;
        bboxTooltip.hidden = false;
        const tx = Math.min(window.innerWidth - 275, e.clientX + 12);
        const ty = Math.min(window.innerHeight - 80, e.clientY + 12);
        bboxTooltip.style.left = `${Math.max(8, tx)}px`;
        bboxTooltip.style.top = `${Math.max(8, ty)}px`;
      } else {
        hideTooltip();
      }
    });

    bboxCanvas.addEventListener("mouseleave", () => {
      if (state.hoveredBoxIdx !== -1) {
        state.hoveredBoxIdx = -1;
        drawBoxes();
      }
      hideTooltip();
    });

    if (typeof ResizeObserver !== "undefined") {
      const ro = new ResizeObserver(() => drawBoxes());
      ro.observe(previewImg);
    }
    window.addEventListener("resize", () => drawBoxes());
    previewImg.addEventListener("load", () => drawBoxes());

    const modeToggleEl = document.querySelector(".mode-toggle");
    let modePillBg = null;
    if (modeToggleEl) {
      modePillBg = document.createElement("span");
      modePillBg.className = "mode-pill-bg";
      modePillBg.setAttribute("aria-hidden", "true");
      modeToggleEl.prepend(modePillBg);
    }

    function positionModePill(mode) {
      if (!modePillBg || !modeToggleEl) return;
      const idx = mode === "url" ? 1 : mode === "bulk" ? 2 : 0;
      const btn = [modeImageBtn, modeUrlBtn, modeBulkBtn][idx];
      if (!btn) return;
      modePillBg.style.width = `${btn.offsetWidth}px`;
      modePillBg.style.transform = `translateX(${btn.offsetLeft - 3}px)`;
    }

    function setIntakeMode(mode) {
      if (state.isAuditing) return;
      state.intakeMode = mode;
      clearError(auditError);
      const isImage = mode === "image";
      const isUrl = mode === "url";
      const isBulk = mode === "bulk";
      modeImageBtn.setAttribute("aria-pressed", String(isImage));
      modeUrlBtn.setAttribute("aria-pressed", String(isUrl));
      modeBulkBtn.setAttribute("aria-pressed", String(isBulk));
      positionModePill(mode);
      intakeImagePane.classList.toggle("active", isImage);
      intakeUrlPane.classList.toggle("active", isUrl);
      intakeBulkPane.classList.toggle("active", isBulk);
      intakeKindLabel.textContent = isImage ? "Image / Label" : isBulk ? "Batch URLs" : "Web Listing";
      state.hoveredBoxIdx = -1;
      state.highlightedField = null;
      hideTooltip();
      if (isBulk) {
        urlImageNote.hidden = true;
        if (!state.viewingFromBulk) {
          sharedPreviewBlock.hidden = true;
          verdictView.classList.remove("visible");
          if (state.bulkResults.length) {
            emptyState.style.display = "none";
            bulkResultsView.classList.add("visible");
            resultMeta.textContent = `${state.bulkResults.length} URL(s)`;
          } else {
            bulkResultsView.classList.remove("visible");
            emptyState.style.display = "";
            resultMeta.textContent = "Awaiting URL list";
          }
        }
      } else {
        state.viewingFromBulk = false;
        bulkResultsView.classList.remove("visible");
        syncActivePreview();
      }
    }

    modeImageBtn.addEventListener("click", () => setIntakeMode("image"));
    modeUrlBtn.addEventListener("click", () => setIntakeMode("url"));
    modeBulkBtn.addEventListener("click", () => setIntakeMode("bulk"));
    window.addEventListener("resize", () => positionModePill(state.intakeMode));
    requestAnimationFrame(() => positionModePill(state.intakeMode));

    function renderQueuedFiles() {
      if (!state.files.length) {
        queuedFilesList.hidden = true;
        queuedFilesList.innerHTML = "";
        fileNameEl.textContent = "";
        dropzone.classList.remove("has-file");
        runAuditBtn.disabled = true;
        return;
      }

      dropzone.classList.add("has-file");
      fileNameEl.textContent =
        state.files.length === 1
          ? state.files[0].file.name
          : `${state.files.length} / ${MAX_UPLOAD_IMAGES} label images queued`;
      runAuditBtn.disabled = state.isAuditing;

      queuedFilesList.hidden = false;
      queuedFilesList.innerHTML =
        `<p class="queued-file-count">Queued panels (${state.files.length}/${MAX_UPLOAD_IMAGES})</p>` +
        state.files
          .map(
            (entry, idx) => `
          <div class="queued-file-row">
            <img class="queued-file-thumb" src="${escapeHtml(entry.previewUrl)}" alt="${escapeHtml(entry.file.name)}" />
            <span class="queued-file-name">${escapeHtml(entry.file.name)}</span>
            <button type="button" class="btn-link" data-remove-idx="${idx}" ${state.isAuditing ? "disabled" : ""}>Remove</button>
          </div>`
          )
          .join("");

      queuedFilesList.querySelectorAll("[data-remove-idx]").forEach((btn) => {
        btn.addEventListener("click", (e) => {
          e.stopPropagation();
          removeFileAt(Number(btn.getAttribute("data-remove-idx")));
        });
      });
    }

    function addFiles(fileList) {
      clearError(auditError);
      const incoming = Array.from(fileList || []);
      if (!incoming.length) return;

      const remaining = MAX_UPLOAD_IMAGES - state.files.length;
      if (remaining <= 0) {
        showError(auditError, auditErrorMsg, `You can upload up to ${MAX_UPLOAD_IMAGES} label images per audit.`);
        return;
      }

      const valid = incoming.filter((f) => f && f.type && f.type.startsWith("image/"));
      if (!valid.length) {
        showError(auditError, auditErrorMsg, "Please select valid image files (JPG, PNG, or WEBP).");
        return;
      }

      const toAdd = valid.slice(0, remaining);
      if (valid.length > remaining) {
        showError(auditError, auditErrorMsg, `Only the first ${remaining} additional image(s) were added (max ${MAX_UPLOAD_IMAGES}).`);
      }

      toAdd.forEach((f) => {
        state.files.push({ file: f, previewUrl: URL.createObjectURL(f) });
      });

      state.imageProductImages = [];
      state.activeImageGalleryIndex = 0;
      fileInput.value = "";
      renderQueuedFiles();
      syncActivePreview();
    }

    function removeFileAt(idx) {
      if (state.isAuditing || Number.isNaN(idx) || !state.files[idx]) return;
      URL.revokeObjectURL(state.files[idx].previewUrl);
      state.files.splice(idx, 1);
      state.imageProductImages = [];
      state.activeImageGalleryIndex = 0;
      renderQueuedFiles();
      syncActivePreview();
    }

    function clearFile() {
      if (state.isAuditing) return;
      state.files.forEach((entry) => URL.revokeObjectURL(entry.previewUrl));
      state.files = [];
      state.imageProductImages = [];
      state.activeImageGalleryIndex = 0;
      clearBoxes();
      fileInput.value = "";
      clearError(auditError);
      renderQueuedFiles();
      syncActivePreview();
    }

    dropzone.addEventListener("click", (e) => {
      if (e.target === removeFileBtn) return;
      if (state.files.length >= MAX_UPLOAD_IMAGES) return;
      fileInput.click();
    });

    dropzone.addEventListener("keydown", (e) => {
      if ((e.key === "Enter" || e.key === " ") && state.files.length < MAX_UPLOAD_IMAGES) {
        e.preventDefault();
        fileInput.click();
      }
    });

    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files.length) addFiles(fileInput.files);
    });

    removeFileBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      clearFile();
    });

    ["dragenter", "dragover"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.add("dragover");
      });
    });

    ["dragleave", "drop"].forEach((evt) => {
      dropzone.addEventListener(evt, (e) => {
        e.preventDefault();
        e.stopPropagation();
        dropzone.classList.remove("dragover");
      });
    });

    dropzone.addEventListener("drop", (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length) addFiles(files);
    });

    listingUrlInput.addEventListener("input", () => {
      clearError(auditError);
      scanUrlBtn.disabled = state.isAuditing || !listingUrlInput.value.trim();
    });

    listingUrlInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !scanUrlBtn.disabled) {
        e.preventDefault();
        runUrlScan();
      }
    });

    function stopPipelineTimers() {
      state.pipelineTimers.forEach((t) => clearTimeout(t));
      state.pipelineTimers = [];
    }

    function applyPipelineCopy(mode) {
      const copy = PIPELINE_COPY[mode] || PIPELINE_COPY.image;
      pipelineHeading.textContent = copy.heading;
      pipelineSub.textContent = copy.sub;
      pipelineSteps.forEach((step, idx) => {
        const info = copy.steps[idx];
        if (!info) return;
        const titleEl = step.querySelector(".step-title");
        const descEl = step.querySelector(".step-desc");
        if (titleEl) titleEl.textContent = info.title;
        if (descEl) descEl.textContent = info.desc;
      });
    }

    function setPipelineStep(index) {
      pipelineSteps.forEach((step, idx) => {
        const statusEl = step.querySelector(".step-status");
        step.classList.remove("active", "done");
        if (idx < index) {
          step.classList.add("done");
          statusEl.textContent = "Complete";
        } else if (idx === index) {
          step.classList.add("active");
          statusEl.textContent = "In progress";
        } else {
          statusEl.textContent = "Queued";
        }
      });
    }

    function startPipelineAnimation(mode) {
      stopPipelineTimers();
      applyPipelineCopy(mode);
      emptyState.style.display = "none";
      bulkResultsView.classList.remove("visible");
      verdictView.classList.remove("visible");
      pipelineState.classList.add("visible");
      if (intakePanel) intakePanel.classList.add("scanning");
      if (intakeStatusLine) {
        intakeStatusLine.hidden = false;
        intakeStatusLine.textContent = mode === "url" ? "Scraping listing…" : "Enhancing image…";
      }
      resultMeta.textContent = mode === "url" ? "Fetching listing" : "Processing";
      setPipelineStep(0);
      const statusMessages = mode === "url"
        ? { 1: "Running OCR…", 2: "Checking declarations…", 3: "Evaluating rules…" }
        : { 1: "Running OCR…", 2: "Checking declarations…", 3: "Evaluating rules…" };
      [
        { delay: 900, step: 1 },
        { delay: 2400, step: 2 },
        { delay: 3700, step: 3 },
      ].forEach(({ delay, step }) => {
        state.pipelineTimers.push(
          setTimeout(() => {
            setPipelineStep(step);
            if (intakeStatusLine && statusMessages[step]) {
              intakeStatusLine.textContent = statusMessages[step];
            }
          }, delay)
        );
      });
    }

    function completePipelineAnimation() {
      stopPipelineTimers();
      setPipelineStep(4);
      if (intakePanel) intakePanel.classList.remove("scanning");
      if (intakeStatusLine) {
        intakeStatusLine.hidden = true;
        intakeStatusLine.textContent = "";
      }
    }

    function renderVerdict(data, options = {}) {
      const fromBulk = Boolean(options.fromBulk);
      state.viewingFromBulk = fromBulk;
      bulkResultsView.classList.remove("visible");
      emptyState.style.display = "none";

      const verdict = data.verdict || {};
      const score = Number(verdict.compliance_score ?? 0);
      const tone = scoreTone(score);
      const isCompliant = Boolean(verdict.is_compliant);
      const productCategory = String(data.product_category || "general").toLowerCase();
      const isUrlSource = data.source_type === "url" || Boolean(data.source_url);
      const extractedValues = data.extracted_values || {};
      const ruleChecks = data.rule_checks || {};
      const violations = Array.isArray(verdict.violations) ? verdict.violations : [];
      const exemptions = Array.isArray(data.exemptions) ? data.exemptions : [];
      const rawText = data.extracted_text || "";
      const auditedAt = formatDate(new Date().toISOString());

      const checklist = buildChecklistHtml(ruleChecks, extractedValues, productCategory, isUrlSource, true);
      const urlMatches = isUrlSource ? collectEvidenceMatches(rawText, extractedValues, productCategory) : [];

      const transcriptSectionHtml = isUrlSource
        ? `
          <div class="verdict-section verdict-section-parchment">
            <div class="ev-toolbar">
              <label class="bbox-toggle">
                <input type="checkbox" id="evHighlightToggle" checked />
                <span>Show Evidence Highlights</span>
              </label>
              <div class="bbox-pills" role="group" aria-label="Evidence view filter">
                <button type="button" class="bbox-pill active" id="evFilterAll">All Text</button>
                <button type="button" class="bbox-pill" id="evFilterMatched">Matched Only</button>
                <button type="button" class="ev-copy-btn" id="copyTranscriptBtn">Copy</button>
              </div>
            </div>
            <details class="ocr-details" open>
              <summary>Extracted Listing Text</summary>
              <div id="evContent">
                <pre class="ocr-pre" id="evPre">${buildHighlightedTranscriptHtml(rawText, urlMatches)}</pre>
              </div>
            </details>
          </div>
        `
        : `
          <div class="verdict-section verdict-section-parchment">
            <div class="ev-toolbar">
              <span class="panel-kicker">Raw OCR Transcript</span>
              <button type="button" class="ev-copy-btn" id="copyTranscriptBtn">Copy</button>
            </div>
            <details class="ocr-details">
              <summary>Show / Hide Transcript</summary>
              <pre class="ocr-pre">${escapeHtml(rawText || "No text extracted.")}</pre>
            </details>
          </div>
        `;

      const backBarHtml = fromBulk
        ? `
          <div class="bulk-back-bar no-print">
            <button type="button" class="btn-ghost" id="backToBulkBtn">← Back to Batch Results</button>
            <span class="section-count">Batch record</span>
          </div>
        `
        : "";

      verdictView.innerHTML = `
        ${backBarHtml}
        <div class="print-only-header">
          <h1 class="print-only-title">Legal Metrology Compliance Audit Report</h1>
          <p class="print-only-meta">
            Issued ${escapeHtml(auditedAt)} · Source: ${escapeHtml(isUrlSource ? "E-Commerce URL" : "Label Image")} · Category: ${escapeHtml(productCategory.toUpperCase())}
          </p>
        </div>

        <div class="verdict-hero tone-${tone}">
          <div class="verdict-top">
            <div>
              <div class="badge-row">
                <span class="badge ${isCompliant ? "badge-pass" : "badge-fail"}">
                  ${isCompliant ? "Compliant" : "Non-Compliant"}
                </span>
                <select
                  id="categoryOverrideSelect"
                  class="category-override-select no-print"
                  aria-label="Override product category"
                  title="Override category and re-score immediately"
                >
                  ${["general", "food", "cosmetic", "electronics", "medicine"]
                    .map(
                      (c) =>
                        `<option value="${c}" ${productCategory === c ? "selected" : ""}>${c.toUpperCase()}</option>`
                    )
                    .join("")}
                </select>
                <span class="badge badge-neutral">${escapeHtml(isUrlSource ? "URL" : "IMAGE")}</span>
              </div>
              <h3 class="verdict-product">${escapeHtml(verdict.product_name || "Unnamed Commodity")}</h3>
            </div>
            <div class="score-gauge-group">
              <div class="score-block" aria-label="Compliance score ${score} out of 100">
                <span class="score-value ${tone}" id="animatedScore">0</span><span class="score-denom">/100</span>
              </div>
              <svg class="score-ring" viewBox="0 0 56 56" aria-hidden="true">
                <circle class="score-ring-track" cx="28" cy="28" r="23" />
                <circle
                  class="score-ring-fill ${tone}"
                  id="scoreRingFill"
                  cx="28"
                  cy="28"
                  r="23"
                  stroke-dasharray="144.51"
                  stroke-dashoffset="144.51"
                />
              </svg>
            </div>
          </div>
          <div class="score-track" role="progressbar" aria-valuenow="${score}" aria-valuemin="0" aria-valuemax="100">
            <div class="score-fill ${tone}" id="scoreFill"></div>
          </div>
          <p class="verdict-summary">${escapeHtml(verdict.summary || "Evaluation complete.")}</p>
          <div class="verdict-actions">
            <span class="section-count">${
              isCompliant
                ? "Sec. 36(1) exposure: None (compliant)"
                : "Jan Vishwas Act, 2026 (Sec. 36(1)): 1st Warning · 2nd up to ₹5L · Subsequent ₹25L–₹50L"
            }</span>
            <button type="button" class="btn-ghost" id="printVerdictBtn">Print / Save PDF</button>
          </div>
        </div>

        <div class="verdict-section">
          <div class="section-header">
            <h4 class="section-title">Declaration Checklist</h4>
            <span class="section-count">${checklist.foundCount} / ${checklist.totalCount} ${checklist.verifyCount ? `listing fields detected · ${checklist.verifyCount} to verify on box` : "detected"}</span>
          </div>
          <ul class="checklist" id="verdictChecklist">${checklist.html}</ul>
        </div>

        ${buildExemptionsHtml(exemptions)}

        <div class="verdict-section">
          <div class="section-header">
            <h4 class="section-title">Violations &amp; Citations</h4>
            <span class="section-count">${violations.length} ${violations.length === 1 ? "issue" : "issues"}</span>
          </div>
          <div id="verdictViolations">${buildViolationsHtml(violations, true)}</div>
        </div>

        ${transcriptSectionHtml}
      `;

      pipelineState.classList.remove("visible");
      verdictView.classList.add("visible");

      // Wire URL evidence highlighter controls
      let evShowHighlights = true;
      let evFilterMode = "all";
      function renderUrlEvidence() {
        const evContent = document.getElementById("evContent");
        if (!evContent) return;
        if (evFilterMode === "matched") {
          evContent.innerHTML = buildMatchedListHtml(urlMatches, extractedValues, productCategory);
        } else if (evShowHighlights) {
          evContent.innerHTML = `<pre class="ocr-pre">${buildHighlightedTranscriptHtml(rawText, urlMatches)}</pre>`;
        } else {
          evContent.innerHTML = `<pre class="ocr-pre">${escapeHtml(rawText || "No text extracted.")}</pre>`;
        }
      }

      const copyBtn = document.getElementById("copyTranscriptBtn");
      if (copyBtn) {
        copyBtn.addEventListener("click", async () => {
          try {
            await navigator.clipboard.writeText(rawText || "");
            copyBtn.textContent = "Copied";
            copyBtn.classList.add("copied");
            setTimeout(() => {
              copyBtn.textContent = "Copy";
              copyBtn.classList.remove("copied");
            }, 1500);
          } catch {
            copyBtn.textContent = "Failed";
            setTimeout(() => { copyBtn.textContent = "Copy"; }, 1200);
          }
        });
      }

      if (isUrlSource) {
        const evToggle = document.getElementById("evHighlightToggle");
        const evAllBtn = document.getElementById("evFilterAll");
        const evMatchedBtn = document.getElementById("evFilterMatched");
        if (evToggle) {
          evToggle.addEventListener("change", () => {
            evShowHighlights = evToggle.checked;
            if (evFilterMode === "all") renderUrlEvidence();
          });
        }
        if (evAllBtn && evMatchedBtn) {
          evAllBtn.addEventListener("click", () => {
            evFilterMode = "all";
            evAllBtn.classList.add("active");
            evMatchedBtn.classList.remove("active");
            renderUrlEvidence();
          });
          evMatchedBtn.addEventListener("click", () => {
            evFilterMode = "matched";
            evMatchedBtn.classList.add("active");
            evAllBtn.classList.remove("active");
            renderUrlEvidence();
          });
        }
      }

      if (data.source_url) {
        try {
          resultMeta.textContent = new URL(data.source_url).hostname;
        } catch {
          resultMeta.textContent = "Web listing";
        }
      } else {
        resultMeta.textContent = data.filename ? String(data.filename) : "Determination ready";
      }

      document.getElementById("printVerdictBtn").addEventListener("click", () => printReport("audit"));

      const catSelect = document.getElementById("categoryOverrideSelect");
      if (catSelect) {
        catSelect.addEventListener("change", async () => {
          const nextCat = catSelect.value;
          catSelect.disabled = true;
          try {
            const res = await fetch("/api/re-evaluate", {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                extracted_text: rawText,
                source_type: isUrlSource ? "url" : "image",
                product_category: nextCat,
                product_name: verdict.product_name || "",
                source_url: data.source_url || null,
                filename: data.filename || null,
              }),
            });
            if (!res.ok) throw new Error(`Re-evaluate failed (${res.status})`);
            const updated = await res.json();
            // Preserve existing gallery images & OCR bounding boxes without re-OCR
            updated.product_images = data.product_images || [];
            updated.product_image_data_url = data.product_image_data_url || null;
            updated.ocr_boxes = data.ocr_boxes || [];
            updated.image_size = data.image_size || null;
            updated.image_url = data.image_url || null;
            renderVerdict(updated, { fromBulk });
          } catch (err) {
            catSelect.disabled = false;
            showError(auditError, auditErrorMsg, err.message || "Could not re-evaluate category.");
          }
        });
      }
      const backToBulkBtn = document.getElementById("backToBulkBtn");
      if (backToBulkBtn) {
        backToBulkBtn.addEventListener("click", () => {
          state.viewingFromBulk = false;
          verdictView.classList.remove("visible");
          sharedPreviewBlock.hidden = true;
          bulkResultsView.classList.add("visible");
          resultMeta.textContent = `${state.bulkResults.length} URL(s)`;
        });
      }

      const scoreFill = document.getElementById("scoreFill");
      const scoreRingFill = document.getElementById("scoreRingFill");
      const scoreEl = document.getElementById("animatedScore");
      const clampedScore = Math.max(0, Math.min(100, score));
      const ringCircumference = 2 * Math.PI * 23;
      requestAnimationFrame(() => {
        requestAnimationFrame(() => {
          if (scoreFill) scoreFill.style.width = `${clampedScore}%`;
          if (scoreRingFill) {
            scoreRingFill.style.strokeDashoffset = String(
              ringCircumference * (1 - clampedScore / 100)
            );
          }
        });
      });

      animateCounter(scoreEl, score, { duration: 650 });

      verdictView.querySelectorAll("#verdictChecklist .check-item").forEach((item, i) => {
        item.style.animationDelay = `${i * 35}ms`;
        item.classList.add("reveal");
        const field = item.getAttribute("data-field");
        if (field) {
          item.addEventListener("mouseenter", () => {
            let matchedAny = false;
            if (isUrlSource) {
              const targets = verdictView.querySelectorAll(
                `#evContent .ev-mark[data-field="${CSS.escape(field)}"], #evContent .ev-snippet-card[data-field="${CSS.escape(field)}"]`
              );
              if (targets.length) {
                matchedAny = true;
                targets.forEach((el) => el.classList.add("ev-active"));
                const detailsEl = verdictView.querySelector("details.ocr-details");
                if (detailsEl && !detailsEl.open) detailsEl.open = true;
                targets[0].scrollIntoView({ behavior: "smooth", block: "nearest" });
              }
            }

            // Cross-gallery auto-switch & thumbnail highlight for both URL and multi-image uploads
            const gallery = getActiveGallery();
            if (gallery.items.length) {
              const currentHas = state.ocrBoxes.some((b) => b.field === field);
              const otherIdx = gallery.items.findIndex((img) =>
                (img.ocr_boxes || []).some((b) => b.field === field)
              );
              if (otherIdx >= 0) {
                matchedAny = true;
                state.highlightedField = field;
                if (!currentHas && otherIdx !== gallery.activeIndex) {
                  gallery.setIndex(otherIdx);
                  syncActivePreview();
                } else {
                  renderGalleryStrip();
                  drawBoxes();
                }
              }
            }
            if (matchedAny) item.classList.add("cross-highlight");
          });
          item.addEventListener("mouseleave", () => {
            item.classList.remove("cross-highlight");
            if (isUrlSource) {
              verdictView.querySelectorAll("#evContent .ev-active").forEach((el) => el.classList.remove("ev-active"));
            }
            if (state.highlightedField === field) {
              state.highlightedField = null;
              renderGalleryStrip();
              drawBoxes();
            }
          });
        }
      });

      const hasReturnedBoxes = Array.isArray(data.ocr_boxes) && data.ocr_boxes.length > 0 && Boolean(data.image_size);
      const returnedGallery =
        Array.isArray(data.product_images) && data.product_images.length
          ? data.product_images
          : data.product_image_data_url
            ? [
                {
                  label: "Image 1 (Front)",
                  image_url: data.image_url || null,
                  data_url: data.product_image_data_url,
                  ocr_boxes: hasReturnedBoxes ? data.ocr_boxes : [],
                  image_size: data.image_size || null,
                },
              ]
            : [];

      if (isUrlSource) {
        state.urlProductImages = returnedGallery;
        state.activeGalleryIndex = 0;
        urlImageNote.hidden = state.urlProductImages.length > 0;
      } else {
        state.imageProductImages = returnedGallery;
        state.activeImageGalleryIndex = 0;
        urlImageNote.hidden = true;
      }

      if (returnedGallery.some((i) => (i.ocr_boxes || []).length > 0)) {
        state.showBoxes = true;
        bboxToggle.checked = true;
      }
      syncActivePreview();
      requestAnimationFrame(() => drawBoxes());

      verdictView.querySelectorAll("#verdictViolations .violation-card").forEach((card, i) => {
        card.style.animationDelay = `${240 + i * 85}ms`;
        card.classList.add("reveal");
      });
    }

    function setBusy(busy, mode) {
      state.isAuditing = busy;
      if (intakePanel) intakePanel.classList.toggle("scanning", busy);
      if (!busy && intakeStatusLine) {
        intakeStatusLine.hidden = true;
        intakeStatusLine.textContent = "";
      }
      modeImageBtn.disabled = busy;
      modeUrlBtn.disabled = busy;
      modeBulkBtn.disabled = busy;
      removeFileBtn.disabled = busy;
      listingUrlInput.disabled = busy;
      bulkUrlInput.disabled = busy;
      bulkCsvBtn.disabled = busy;
      runAuditBtn.disabled = busy || state.files.length === 0;
      scanUrlBtn.disabled = busy || !listingUrlInput.value.trim();
      startBulkBtn.disabled = busy || parseBulkUrls().length === 0;
      runAuditBtn.textContent = busy && mode === "image" ? "Auditing…" : "Run Compliance Audit";
      scanUrlBtn.textContent = busy && mode === "url" ? "Scanning…" : "Scan Listing URL";
      startBulkBtn.textContent = busy && mode === "bulk" ? "Running Batch…" : "Start Bulk Audit";
      if (state.files.length) renderQueuedFiles();
    }

    // ---- Bulk URL Scanner ----
    function parseBulkUrls() {
      const raw = bulkUrlInput.value || "";
      const seen = new Set();
      const urls = [];
      for (const line of raw.split(/[\r\n]+/)) {
        const u = line.trim();
        if (!u || !/^https?:\/\//i.test(u)) continue;
        if (seen.has(u)) continue;
        seen.add(u);
        urls.push(u);
        if (urls.length >= MAX_BULK_URLS) break;
      }
      return urls;
    }

    function updateBulkCount() {
      const count = parseBulkUrls().length;
      bulkUrlCount.textContent = `${count} / ${MAX_BULK_URLS} URLs`;
      startBulkBtn.disabled = state.isAuditing || count === 0;
    }

    function extractUrlsFromCsv(text) {
      const found = [];
      const seen = new Set();
      for (const line of String(text || "").split(/[\r\n]+/)) {
        if (!line.trim()) continue;
        // Split CSV line loosely on commas (stripping surrounding quotes)
        const cells = line.split(",").map((c) => c.trim().replace(/^["']|["']$/g, ""));
        const urlCell = cells.find((c) => /^https?:\/\//i.test(c)) || (/^https?:\/\//i.test(cells[0] || "") ? cells[0] : "");
        if (urlCell && !seen.has(urlCell)) {
          seen.add(urlCell);
          found.push(urlCell);
        }
        if (found.length >= MAX_BULK_URLS) break;
      }
      return found;
    }

    function exportBatchCsv() {
      const headers = ["Product", "URL", "Status", "Score", "Detected", "Missing Declarations", "Error"];
      const esc = (v) => `"${String(v == null ? "" : v).replace(/"/g, '""')}"`;
      const lines = [headers.map(esc).join(",")];
      state.bulkResults.forEach((r) => {
        if (r.status === "OK" && r.data) {
          const v = r.data.verdict || {};
          const rc = r.data.rule_checks || {};
          const entries = Object.entries(rc).filter(([, val]) => {
            const u = String(val || "").toUpperCase();
            return u !== "NOT_APPLICABLE" && u !== "N/A" && u !== "VERIFY_ON_BOX";
          });
          const found = entries.filter(([, val]) => String(val).toUpperCase().startsWith("FOUND")).length;
          const missing = Array.isArray(v.missing_declarations) ? v.missing_declarations.join("; ") : "";
          lines.push(
            [
              v.product_name || r.url,
              r.url,
              v.is_compliant ? "COMPLIANT" : "NON-COMPLIANT",
              v.compliance_score ?? 0,
              `${found}/${entries.length}`,
              missing,
              "",
            ]
              .map(esc)
              .join(",")
          );
        } else {
          lines.push(["", r.url, r.status, "", "", "", r.error || ""].map(esc).join(","));
        }
      });
      const blob = new Blob([lines.join("\n")], { type: "text/csv;charset=utf-8;" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "specseal-bulk-batch.csv";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    }

    function renderBulkResults() {
      emptyState.style.display = "none";
      pipelineState.classList.remove("visible");
      verdictView.classList.remove("visible");
      bulkResultsView.classList.add("visible");

      const doneCount = state.bulkResults.filter((r) => r.status === "OK" || r.status === "FAILED").length;
      const okCount = state.bulkResults.filter((r) => r.status === "OK").length;
      const failCount = state.bulkResults.filter((r) => r.status === "FAILED").length;

      const rowsHtml = state.bulkResults
        .map((r, idx) => {
          if (r.status === "OK" && r.data) {
            const v = r.data.verdict || {};
            const score = Number(v.compliance_score ?? 0);
            const tone = scoreTone(score);
            const isComp = Boolean(v.is_compliant);
            const rc = r.data.rule_checks || {};
            const entries = Object.entries(rc);
            const found = entries.filter(([, val]) => String(val).toUpperCase().startsWith("FOUND")).length;
            const missing = Array.isArray(v.missing_declarations) && v.missing_declarations.length
              ? v.missing_declarations.join(", ")
              : "None";
            const shortHost = (() => {
              try { return new URL(r.url).hostname; } catch { return r.url; }
            })();
            return `
              <tr>
                <td class="cell-product">
                  <div>${escapeHtml(v.product_name || shortHost)}</div>
                  <div class="cell-date">${escapeHtml(shortHost)}</div>
                </td>
                <td class="cell-score ${tone}">${score}/100</td>
                <td><span class="badge ${isComp ? "badge-pass" : "badge-fail"}">${isComp ? "Compliant" : "Non-Compliant"}</span></td>
                <td class="cell-mono">${found}/${entries.length}</td>
                <td class="bulk-missing-cell">${escapeHtml(missing)}</td>
                <td><button type="button" class="btn-ghost" data-bulk-view="${idx}">View</button></td>
              </tr>
            `;
          }

          if (r.status === "FAILED") {
            return `
              <tr>
                <td class="cell-product">
                  <div>${escapeHtml(r.url)}</div>
                  <div class="bulk-err-note">${escapeHtml(r.error || "Scan failed")}</div>
                </td>
                <td class="cell-mono">—</td>
                <td><span class="badge badge-fail">Failed</span></td>
                <td class="cell-mono">—</td>
                <td class="bulk-missing-cell">—</td>
                <td class="cell-mono">—</td>
              </tr>
            `;
          }

          const isRunning = r.status === "RUNNING";
          return `
            <tr>
              <td class="cell-product">${escapeHtml(r.url)}</td>
              <td class="cell-mono">—</td>
              <td><span class="badge ${isRunning ? "badge-warn" : "badge-neutral"}">${isRunning ? "Scanning" : "Queued"}</span></td>
              <td class="cell-mono">—</td>
              <td class="bulk-missing-cell">—</td>
              <td class="cell-mono">—</td>
            </tr>
          `;
        })
        .join("");

      bulkResultsView.innerHTML = `
        <div class="bulk-results-head">
          <div>
            <h3 class="bulk-results-title">Batch Audit Results</h3>
            <p class="bulk-results-sub">${doneCount} / ${state.bulkResults.length} completed · ${okCount} succeeded · ${failCount} failed</p>
          </div>
          <button type="button" class="btn-ghost" id="exportBatchCsvBtn" ${doneCount === 0 ? "disabled" : ""}>Export Batch CSV</button>
        </div>
        <div class="table-wrap">
          <table class="ledger-table">
            <thead>
              <tr>
                <th>Product / URL</th>
                <th>Score</th>
                <th>Status</th>
                <th>Detected</th>
                <th>Missing Declarations</th>
                <th>Action</th>
              </tr>
            </thead>
            <tbody>${rowsHtml}</tbody>
          </table>
        </div>
      `;

      const exportBtn = document.getElementById("exportBatchCsvBtn");
      if (exportBtn) exportBtn.addEventListener("click", exportBatchCsv);

      bulkResultsView.querySelectorAll("[data-bulk-view]").forEach((btn) => {
        btn.addEventListener("click", () => {
          const idx = Number(btn.getAttribute("data-bulk-view"));
          const item = state.bulkResults[idx];
          if (item && item.data) {
            renderVerdict(item.data, { fromBulk: true });
          }
        });
      });
    }

    async function runBulkScan() {
      const urls = parseBulkUrls();
      if (!urls.length || state.isAuditing) return;
      clearError(auditError);
      state.viewingFromBulk = false;
      state.bulkResults = urls.map((url) => ({ url, status: "PENDING", data: null, error: null }));
      bulkProgress.hidden = false;
      bulkProgressFill.style.width = "0%";
      setBusy(true, "bulk");
      resultMeta.textContent = `Batch: 0 / ${urls.length}`;
      renderBulkResults();

      for (let i = 0; i < state.bulkResults.length; i++) {
        const entry = state.bulkResults[i];
        entry.status = "RUNNING";
        bulkProgressLabel.textContent = `Scanning ${i + 1} of ${urls.length}…`;
        bulkProgressFill.style.width = `${Math.round((i / urls.length) * 100)}%`;
        resultMeta.textContent = `Scanning ${i + 1} / ${urls.length}`;
        renderBulkResults();

        try {
          const res = await fetch("/scan-url", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: entry.url }),
          });
          if (!res.ok) {
            let detail = `HTTP ${res.status}`;
            try {
              const errJson = await res.json();
              if (errJson && errJson.detail) detail = String(errJson.detail);
            } catch {}
            throw new Error(detail);
          }
          entry.data = await res.json();
          entry.status = "OK";
        } catch (err) {
          entry.status = "FAILED";
          entry.error = err.message || "Request failed";
        }

        bulkProgressFill.style.width = `${Math.round(((i + 1) / urls.length) * 100)}%`;
        renderBulkResults();
      }

      bulkProgressLabel.textContent = `Finished ${urls.length} of ${urls.length} URL(s).`;
      resultMeta.textContent = `${urls.length} URL(s) audited`;
      setBusy(false, "bulk");
    }

    bulkUrlInput.addEventListener("input", updateBulkCount);
    bulkCsvBtn.addEventListener("click", () => bulkCsvInput.click());
    bulkCsvInput.addEventListener("change", async () => {
      const file = bulkCsvInput.files && bulkCsvInput.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const extracted = extractUrlsFromCsv(text);
        if (!extracted.length) {
          showError(auditError, auditErrorMsg, "No valid http:// or https:// URLs found in the uploaded CSV.");
          return;
        }
        clearError(auditError);
        const existing = parseBulkUrls();
        const merged = Array.from(new Set([...existing, ...extracted])).slice(0, MAX_BULK_URLS);
        bulkUrlInput.value = merged.join("\n");
        updateBulkCount();
      } catch {
        showError(auditError, auditErrorMsg, "Could not read the uploaded CSV file.");
      } finally {
        bulkCsvInput.value = "";
      }
    });
    startBulkBtn.addEventListener("click", runBulkScan);

    async function runImageAudit() {
      if (!state.files.length || state.isAuditing) return;
      clearError(auditError);
      setBusy(true, "image");
      startPipelineAnimation("image");
      try {
        const formData = new FormData();
        state.files.forEach((entry) => {
          formData.append("files", entry.file);
        });
        const res = await fetch("/analyze-image", { method: "POST", body: formData });
        if (!res.ok) {
          let detail = `Server responded with status ${res.status}.`;
          try {
            const errJson = await res.json();
            if (errJson && errJson.detail) detail = String(errJson.detail);
          } catch {}
          throw new Error(detail);
        }
        const data = await res.json();
        completePipelineAnimation();
        await new Promise((r) => setTimeout(r, 320));
        renderVerdict(data);
      } catch (err) {
        stopPipelineTimers();
        pipelineState.classList.remove("visible");
        emptyState.style.display = "";
        resultMeta.textContent = "Audit failed";
        showError(auditError, auditErrorMsg, err.message || "Unable to complete compliance audit.");
      } finally {
        setBusy(false, "image");
      }
    }

    async function runUrlScan() {
      const url = listingUrlInput.value.trim();
      if (!url || state.isAuditing) return;
      clearError(auditError);
      urlImageNote.hidden = true;
      setBusy(true, "url");
      startPipelineAnimation("url");
      try {
        const res = await fetch("/scan-url", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ url }),
        });
        if (!res.ok) {
          let detail = `Server responded with status ${res.status}.`;
          try {
            const errJson = await res.json();
            if (errJson && errJson.detail) detail = String(errJson.detail);
          } catch {}
          throw new Error(detail);
        }
        const data = await res.json();
        completePipelineAnimation();
        await new Promise((r) => setTimeout(r, 320));
        renderVerdict(data);
      } catch (err) {
        stopPipelineTimers();
        pipelineState.classList.remove("visible");
        const msg = err.message || "Unable to scan listing URL.";
        const isMarketplaceBlock = /403|503|captcha|blocked|robot|timeout|timed out|fewer than 40|less than 40|javascript/i.test(msg);
        if (isMarketplaceBlock) {
          emptyState.style.display = "none";
          resultMeta.textContent = "Fetch blocked";
          renderBlockFallback(msg);
        } else {
          emptyState.style.display = "";
          resultMeta.textContent = "Scan failed";
          showError(auditError, auditErrorMsg, msg);
        }
      } finally {
        setBusy(false, "url");
      }
    }

    function renderBlockFallback(detailMsg) {
      bulkResultsView.classList.remove("visible");
      verdictView.innerHTML = `
        <div class="block-fallback-card">
          <span class="badge badge-fail">Automated Fetch Blocked</span>
          <h3 class="block-fallback-title">Marketplace blocked this request</h3>
          <p class="block-fallback-copy">
            Many e-commerce sites restrict automated scrapers with HTTP 403/503 challenges, CAPTCHAs, or client-side rendering. Please upload a screenshot of the product label instead.
          </p>
          <p class="block-fallback-detail">${escapeHtml(detailMsg)}</p>
          <div class="block-fallback-actions">
            <button type="button" class="btn-primary" id="fallbackUploadBtn" style="width:auto;margin:0;">Upload Screenshot Instead</button>
          </div>
        </div>
      `;
      verdictView.classList.add("visible");

      document.getElementById("fallbackUploadBtn").addEventListener("click", () => {
        setIntakeMode("image");
        emptyState.style.display = "";
        verdictView.classList.remove("visible");
        dropzone.focus();
      });
    }

    runAuditBtn.addEventListener("click", runImageAudit);
    scanUrlBtn.addEventListener("click", runUrlScan);
  });
})();
