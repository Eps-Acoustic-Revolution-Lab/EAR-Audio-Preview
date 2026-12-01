(function () {
  "use strict";

  var AUTOEQ_STORAGE_KEY = "earAudioPreview.standaloneDemo.autoEqBaseUrl.v1";
  var DEFAULT_AUTOEQ_URL = "https://autoeq.app";

  var fileInput = document.getElementById("demoFileInput");
  var pickFileBtn = document.getElementById("demoPickFileBtn");
  var emptyPickBtn = document.getElementById("demoEmptyPickBtn");
  var empty440Btn = document.getElementById("demoEmpty440Btn");
  var heroPickBtn = document.getElementById("demoHeroPickBtn");
  var hero440Btn = document.getElementById("demoHero440Btn");
  var load440Btn = document.getElementById("demoLoad440Btn");
  var urlInput = document.getElementById("demoUrlInput");
  var loadUrlBtn = document.getElementById("demoLoadUrlBtn");
  var autoEqInput = document.getElementById("demoAutoEqInput");
  var saveAutoEqBtn = document.getElementById("demoSaveAutoEqBtn");
  var statusEl = document.getElementById("demoStatus");
  var statusDotEl = document.getElementById("demoStatusDot");
  var workbenchSection = document.getElementById("workbench");
  var heroSurfaceBadge = document.getElementById("heroFieldSurfaceCode");
  var heroModeToggleBtn = document.getElementById("heroModeToggleBtn");

  var previewHandle = null;
  var lastPeaks = null;
  var heroSignalMode = "mark";

  function setStatus(message, isError) {
    if (statusEl) {
      statusEl.textContent = message;
      statusEl.classList.toggle("demoToolbar__status--error", Boolean(isError));
    }
    if (statusDotEl) {
      statusDotEl.classList.toggle("statusDot--error", Boolean(isError));
    }
  }

  function setInputInvalid(inputEl, invalid) {
    if (!inputEl) return;
    if (invalid) {
      inputEl.setAttribute("aria-invalid", "true");
      inputEl.classList.add("paramInput--invalid");
    } else {
      inputEl.removeAttribute("aria-invalid");
      inputEl.classList.remove("paramInput--invalid");
    }
  }

  function readSavedAutoEqBaseUrl() {
    try {
      var saved = window.localStorage.getItem(AUTOEQ_STORAGE_KEY);
      return saved && saved.trim() ? saved.trim() : DEFAULT_AUTOEQ_URL;
    } catch (_e) {
      return DEFAULT_AUTOEQ_URL;
    }
  }

  function saveAutoEqBaseUrl(value) {
    var trimmed = (value || "").trim();
    if (trimmed && !/^https?:\/\/|^\/|\./.test(trimmed)) {
      setInputInvalid(autoEqInput, true);
      setStatus("Invalid AutoEq server URL", true);
      return readSavedAutoEqBaseUrl();
    }
    setInputInvalid(autoEqInput, false);
    var normalized = trimmed || DEFAULT_AUTOEQ_URL;
    autoEqInput.value = normalized;
    try {
      window.localStorage.setItem(AUTOEQ_STORAGE_KEY, normalized);
    } catch (_e) {
      /* ignore storage restrictions */
    }
    if (previewHandle) {
      previewHandle.setAutoEqBaseUrl(normalized);
    }
    setStatus("AutoEq base URL: " + normalized, false);
    return normalized;
  }

  // Initialize interactive Quantized Line Fields
  var lineFieldApi = window.EarDemoLineField;
  var heroCanvas = document.getElementById("heroLineFieldCanvas");
  var heroField =
    lineFieldApi && heroCanvas
      ? lineFieldApi.createQuantizedLineField(heroCanvas, {
          card: document.getElementById("heroLineFieldCard"),
          surface: "emerald",
          kind: "logo",
          imageSrc: heroCanvas.getAttribute("data-mark-src") || "",
          cols: 30,
          rows: 36,
        })
      : null;

  var capStftCanvas = document.getElementById("capStftLineField");
  if (lineFieldApi && capStftCanvas) {
    lineFieldApi.createQuantizedLineField(capStftCanvas, {
      card: document.getElementById("capStftCard"),
      surface: "slate",
      kind: "lissajous",
      cols: 28,
      rows: 32,
    });
  }

  var capLoudnessCanvas = document.getElementById("capLoudnessLineField");
  if (lineFieldApi && capLoudnessCanvas) {
    lineFieldApi.createQuantizedLineField(capLoudnessCanvas, {
      card: document.getElementById("capLoudnessCard"),
      surface: "emerald",
      kind: "envelope",
      cols: 28,
      rows: 32,
    });
  }

  var emptyBgCanvas = document.getElementById("demoEmptyLineField");
  if (lineFieldApi && emptyBgCanvas) {
    lineFieldApi.createQuantizedLineField(emptyBgCanvas, {
      card: document.getElementById("workbenchBay"),
      surface: "obsidian",
      kind: "envelope",
      cols: 36,
      rows: 22,
    });
  }

  window.__earDemoHeroField = heroField;

  // Scroll-triggered reveal animations (disabled when prefers-reduced-motion)
  var revealBlocks = Array.prototype.slice.call(
    document.querySelectorAll(".revealBlock"),
  );
  var reducedMotion =
    typeof window.matchMedia === "function" &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (
    !reducedMotion &&
    typeof window.IntersectionObserver === "function" &&
    revealBlocks.length
  ) {
    var observer = new window.IntersectionObserver(
      function (entries) {
        entries.forEach(function (entry) {
          if (entry.isIntersecting) {
            entry.target.classList.remove("is-pending");
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: "0px 0px -40px 0px" },
    );
    revealBlocks.forEach(function (el) {
      var rect = el.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.9) {
        el.classList.add("is-pending");
        observer.observe(el);
      }
    });
  }

  // Hero surface switcher (Emerald / Obsidian / Slate)
  var surfaceLabels = {
    emerald: "EMERALD FIELD",
    obsidian: "OBSIDIAN FIELD",
    slate: "MOSS SLATE",
  };
  var surfaceButtons = Array.prototype.slice.call(
    document.querySelectorAll("[data-hero-surface]"),
  );
  surfaceButtons.forEach(function (btn) {
    btn.addEventListener("click", function () {
      var target = btn.getAttribute("data-hero-surface");
      if (!target || !heroField) return;
      heroField.setSurface(target);
      surfaceButtons.forEach(function (other) {
        other.setAttribute("aria-pressed", String(other === btn));
      });
      if (heroSurfaceBadge && surfaceLabels[target]) {
        heroSurfaceBadge.textContent = surfaceLabels[target];
      }
    });
  });

  function syncHeroModeUi() {
    if (!heroModeToggleBtn) return;
    heroModeToggleBtn.textContent =
      heroSignalMode === "audio" ? "Mode: Signal Envelope" : "Mode: Acoustic Mark";
    heroModeToggleBtn.setAttribute(
      "aria-pressed",
      String(heroSignalMode === "audio"),
    );
  }

  if (heroModeToggleBtn) {
    heroModeToggleBtn.addEventListener("click", function () {
      if (!heroField) return;
      if (heroSignalMode === "mark" && lastPeaks) {
        heroSignalMode = "audio";
        heroField.setAudioPeaks(lastPeaks);
      } else {
        heroSignalMode = "mark";
        heroField.resetSource();
      }
      syncHeroModeUi();
    });
  }

  function switchTargetTabWhenReady(tabSelector) {
    if (!tabSelector) return;
    var attempts = 0;
    var timer = window.setInterval(function () {
      attempts += 1;
      var tab = document.querySelector(tabSelector);
      var fab = document.querySelector("#settingsFab:not([disabled])");
      if (tab && fab) {
        window.clearInterval(timer);
        tab.click();
      } else if (attempts > 80) {
        window.clearInterval(timer);
      }
    }, 100);
  }

  function updateHeroPeaksFromBlob(blob) {
    if (!blob || !window.EarDemoFixtures) return;
    blob
      .arrayBuffer()
      .then(function (buf) {
        var peaks = window.EarDemoFixtures.extractPeaksFromBuffer(buf);
        if (peaks && heroField) {
          lastPeaks = peaks;
          heroSignalMode = "audio";
          heroField.setAudioPeaks(peaks);
          syncHeroModeUi();
        }
      })
      .catch(function () {
        /* ignore non-PCM formats */
      });
  }

  function loadSource(source, label, options) {
    var opts = options || {};
    var api = window.EarAudioPreview;
    if (!api || typeof api.createStandaloneAudioPreview !== "function") {
      setStatus(
        "Audio engine unavailable — build dist/audioPreview.js first",
        true,
      );
      return;
    }
    var baseUrl = (autoEqInput.value || "").trim() || readSavedAutoEqBaseUrl();
    setStatus("Loading " + label + "…", false);
    if (!previewHandle) {
      previewHandle = api.createStandaloneAudioPreview({
        source: source,
        autoEqBaseUrl: baseUrl,
        onStatus: function (msg) {
          setStatus(msg, false);
        },
        onError: function (msg) {
          setStatus(msg, true);
        },
      });
    } else {
      previewHandle.setAutoEqBaseUrl(baseUrl);
      previewHandle.loadSource(source);
    }
    setStatus("Loaded " + label, false);

    if (opts.peaks && heroField) {
      lastPeaks = opts.peaks;
      heroSignalMode = "audio";
      heroField.setAudioPeaks(opts.peaks);
      syncHeroModeUi();
    } else if (source.kind === "blob" && source.blob) {
      updateHeroPeaksFromBlob(source.blob);
    }

    if (opts.scrollToWorkbench && workbenchSection) {
      workbenchSection.scrollIntoView({ behavior: "smooth", block: "start" });
    }
    if (opts.targetTab) {
      switchTargetTabWhenReady(opts.targetTab);
    }
  }

  function loadNamedFixture(kind, options) {
    if (!window.EarDemoFixtures) return;
    var fixture = window.EarDemoFixtures.createFixture(kind);
    loadSource(
      {
        kind: "blob",
        blob: fixture.blob,
        fileName: fixture.fileName,
        fileExt: fixture.fileExt,
      },
      fixture.label,
      {
        peaks: fixture.peaks,
        targetTab: (options && options.targetTab) || fixture.targetTab,
        scrollToWorkbench: Boolean(options && options.scrollToWorkbench),
      },
    );
  }

  autoEqInput.value = readSavedAutoEqBaseUrl();

  function openFilePicker() {
    if (fileInput) fileInput.click();
  }

  if (pickFileBtn) pickFileBtn.addEventListener("click", openFilePicker);
  if (emptyPickBtn) emptyPickBtn.addEventListener("click", openFilePicker);
  if (heroPickBtn) heroPickBtn.addEventListener("click", openFilePicker);

  if (fileInput) {
    fileInput.addEventListener("change", function () {
      var file = fileInput.files && fileInput.files[0];
      if (!file) return;
      loadSource({ kind: "blob", blob: file, fileName: file.name }, file.name, {
        scrollToWorkbench: true,
      });
      fileInput.value = "";
    });
  }

  if (load440Btn) {
    load440Btn.addEventListener("click", function () {
      loadNamedFixture("sine440");
    });
  }
  if (empty440Btn) {
    empty440Btn.addEventListener("click", function () {
      loadNamedFixture("sine440");
    });
  }
  if (hero440Btn) {
    hero440Btn.addEventListener("click", function () {
      loadNamedFixture("sine440", { scrollToWorkbench: true });
    });
  }

  Array.prototype.slice
    .call(document.querySelectorAll("[data-fixture]"))
    .forEach(function (btn) {
      btn.addEventListener("click", function () {
        var kind = btn.getAttribute("data-fixture");
        var tab = btn.getAttribute("data-target-tab") || undefined;
        var scroll = btn.getAttribute("data-scroll-workbench") === "true";
        if (kind) {
          loadNamedFixture(kind, {
            targetTab: tab,
            scrollToWorkbench: scroll,
          });
        }
      });
    });

  if (loadUrlBtn) {
    loadUrlBtn.addEventListener("click", function () {
      var url = (urlInput.value || "").trim();
      if (!url) {
        setInputInvalid(urlInput, true);
        setStatus("Enter an audio URL first", true);
        urlInput.focus();
        return;
      }
      setInputInvalid(urlInput, false);
      loadSource({ kind: "url", url: url }, url);
    });
  }

  if (urlInput) {
    urlInput.addEventListener("input", function () {
      if ((urlInput.value || "").trim()) {
        setInputInvalid(urlInput, false);
      }
    });
  }

  if (saveAutoEqBtn) {
    saveAutoEqBtn.addEventListener("click", function () {
      saveAutoEqBaseUrl(autoEqInput.value);
    });
  }

  if (autoEqInput) {
    autoEqInput.addEventListener("change", function () {
      saveAutoEqBaseUrl(autoEqInput.value);
    });
  }

  document.addEventListener("dragover", function (event) {
    event.preventDefault();
    document.body.classList.add("demo-dragover");
  });

  document.addEventListener("dragleave", function (event) {
    if (event.relatedTarget === null) {
      document.body.classList.remove("demo-dragover");
    }
  });

  document.addEventListener("drop", function (event) {
    event.preventDefault();
    document.body.classList.remove("demo-dragover");
    var file =
      event.dataTransfer &&
      event.dataTransfer.files &&
      event.dataTransfer.files[0];
    if (!file) return;
    loadSource({ kind: "blob", blob: file, fileName: file.name }, file.name, {
      scrollToWorkbench: true,
    });
  });
})();
