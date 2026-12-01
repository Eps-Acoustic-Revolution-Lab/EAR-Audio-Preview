(function () {
  "use strict";

  var DISCRETE_WIDTHS = [1, 2, 3, 4];
  var SURFACE_COLORS = {
    emerald: {
      bg: "#15382b",
      line: "#eef2ec",
      highlight: "#7fd6a4",
    },
    obsidian: {
      bg: "#111312",
      line: "#d7ded6",
      highlight: "#63c78c",
    },
    slate: {
      bg: "#171d1a",
      line: "#8eb89f",
      highlight: "#eef2ec",
    },
  };

  var reducedMotionQuery =
    typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)")
      : null;

  function prefersReducedMotion() {
    return Boolean(reducedMotionQuery && reducedMotionQuery.matches);
  }

  function quantizeLuminance(luminance) {
    if (luminance < 0.14) return 0;
    if (luminance < 0.36) return 1;
    if (luminance < 0.58) return 2;
    if (luminance < 0.8) return 3;
    return 4;
  }

  function sampleProceduralMark(kind, cols, rows) {
    var grid = new Float32Array(cols * rows);
    for (var y = 0; y < rows; y++) {
      var ny = (y + 0.5) / rows;
      for (var x = 0; x < cols; x++) {
        var nx = (x + 0.5) / cols;
        var val = 0;
        if (kind === "logo") {
          var dx = nx - 0.5;
          var dy = ny - 0.44;
          var r = Math.hypot(dx, dy);
          var ring1 = Math.exp(-Math.pow((r - 0.27) * 14, 2));
          var ring2 = Math.exp(-Math.pow((r - 0.15) * 16, 2)) * 0.85;
          var arc =
            dx > -0.18 && dx < 0.22
              ? Math.exp(-Math.pow((dy + 0.02) * 10, 2)) * 0.55
              : 0;
          var bar =
            Math.abs(dx) < 0.22 && Math.abs(dy - 0.18) < 0.04 ? 0.72 : 0;
          val = Math.min(1, Math.max(ring1, ring2, arc, bar) + 0.08);
        } else if (kind === "lissajous") {
          var minDist = 1;
          for (var s = 0; s < 160; s++) {
            var t = (s / 160) * Math.PI * 2;
            var lx = 0.5 + 0.3 * Math.sin(2 * t + 0.55);
            var ly = 0.39 + 0.18 * Math.sin(3 * t);
            var dist = Math.hypot(nx - lx, ny - ly);
            if (dist < minDist) minDist = dist;
          }
          var ring =
            Math.exp(
              -Math.pow((Math.hypot(nx - 0.5, ny - 0.39) - 0.25) * 20, 2),
            ) * 0.5;
          val =
            ny >= 0.14 && ny <= 0.64
              ? Math.min(1, Math.exp(-Math.pow(minDist * 19, 2)) + ring + 0.04)
              : 0;
        } else {
          var center = 0.39;
          var env =
            Math.exp(-Math.pow((nx - 0.26) * 10, 2)) * 0.95 +
            Math.exp(-Math.pow((nx - 0.56) * 6.5, 2)) * 0.78 +
            Math.exp(-Math.pow((nx - 0.8) * 12, 2)) * 0.6;
          var halfH = 0.03 + env * 0.2;
          var dyEnv = Math.abs(ny - center);
          var carrier = 0.5 + 0.5 * Math.cos(nx * 28);
          if (ny < 0.14 || ny > 0.64) {
            val = 0;
          } else if (dyEnv < halfH) {
            val = 0.25 + 0.75 * (1 - dyEnv / halfH) * (0.45 + 0.55 * carrier);
          } else {
            val = Math.exp(-Math.pow((dyEnv - halfH) * 20, 2)) * 0.25;
          }
        }
        grid[y * cols + x] = Math.max(0, Math.min(1, val));
      }
    }
    return grid;
  }

  function sampleImageToGrid(img, cols, rows) {
    var off = document.createElement("canvas");
    off.width = cols;
    off.height = rows;
    var octx = off.getContext("2d", { willReadFrequently: true });
    if (!octx) {
      return sampleProceduralMark("logo", cols, rows);
    }
    octx.clearRect(0, 0, cols, rows);
    var padX = cols * 0.14;
    var padY = rows * 0.09;
    var drawW = cols - padX * 2;
    var drawH = rows * 0.54;
    var scale = Math.min(drawW / img.width, drawH / img.height);
    var w = img.width * scale;
    var h = img.height * scale;
    octx.drawImage(img, (cols - w) * 0.5, padY + (drawH - h) * 0.5, w, h);

    var pixels;
    try {
      pixels = octx.getImageData(0, 0, cols, rows).data;
    } catch (_err) {
      return sampleProceduralMark("logo", cols, rows);
    }
    var grid = new Float32Array(cols * rows);
    for (var i = 0; i < cols * rows; i++) {
      var r = pixels[i * 4];
      var g = pixels[i * 4 + 1];
      var b = pixels[i * 4 + 2];
      var a = pixels[i * 4 + 3] / 255;
      var lum = ((0.299 * r + 0.587 * g + 0.114 * b) / 255) * a;
      grid[i] = lum > 0.04 ? Math.min(1, lum * 1.18 + 0.12) : 0;
    }
    return grid;
  }

  function sampleWaveformEnvelope(peaks, cols, rows) {
    var grid = new Float32Array(cols * rows);
    var center = 0.42;
    for (var x = 0; x < cols; x++) {
      var idx = Math.min(
        peaks.length - 1,
        Math.floor((x / Math.max(1, cols - 1)) * (peaks.length - 1)),
      );
      var amp = Math.max(0.06, Math.min(1, peaks[idx] || 0));
      var halfH = amp * 0.32;
      for (var y = 0; y < rows; y++) {
        var ny = (y + 0.5) / rows;
        var dist = Math.abs(ny - center);
        if (dist <= halfH) {
          var core = 1 - (dist / halfH) * 0.65;
          grid[y * cols + x] = Math.min(1, 0.28 + core * 0.72);
        }
      }
    }
    return grid;
  }

  function createQuantizedLineField(canvas, options) {
    var opts = options || {};
    var cols = opts.cols || 28;
    var rows = opts.rows || 34;
    var kind = opts.kind || "logo";
    var card = opts.card || canvas.parentElement;
    var surface =
      opts.surface ||
      (card && card.getAttribute("data-surface")) ||
      "emerald";
    var ctx = canvas.getContext("2d");
    if (!ctx) {
      return {
        setSurface: function () {},
        setAudioPeaks: function () {},
        resetSource: function () {},
        getMotionState: function () {
          return { springOffset: 0, hoverStrength: 0, springVelocity: 0 };
        },
        destroy: function () {},
      };
    }

    var baseGrid = sampleProceduralMark(kind, cols, rows);
    var activeGrid = baseGrid;
    var mode = "mark";
    var driftPhase = Math.random() * Math.PI * 2;

    // Smooth continuous spring state (never teleports on enter)
    var springOffset = 0;
    var springVelocity = 0;
    var hoverTarget = 0;
    var hoverStrength = 0;
    var pointerNormX = 0.5;
    var pointerNormY = 0.42;
    var smoothX = 0.5;
    var smoothY = 0.42;
    var lastPointerX = null;

    var cachedWidth = 0;
    var cachedHeight = 0;
    var cachedDpr = 1;
    var lastTime = performance.now();
    var rafId = 0;
    var destroyed = false;

    canvas.setAttribute("data-quantized-widths", DISCRETE_WIDTHS.join(","));

    if (opts.imageSrc) {
      var img = new Image();
      img.onload = function () {
        if (destroyed) return;
        baseGrid = sampleImageToGrid(img, cols, rows);
        if (mode === "mark") {
          activeGrid = baseGrid;
          drawFrame();
        }
      };
      img.src = opts.imageSrc;
    }

    function measureCanvas() {
      var rect = canvas.getBoundingClientRect();
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      cachedWidth = rect.width;
      cachedHeight = rect.height;
      cachedDpr = dpr;
      var w = Math.max(1, Math.round(cachedWidth * dpr));
      var h = Math.max(1, Math.round(cachedHeight * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    }

    function drawFrame() {
      if (!cachedWidth || !cachedHeight) {
        measureCanvas();
      }
      if (!cachedWidth || !cachedHeight) return;

      var palette = SURFACE_COLORS[surface] || SURFACE_COLORS.emerald;
      ctx.setTransform(cachedDpr, 0, 0, cachedDpr, 0, 0);
      ctx.clearRect(0, 0, cachedWidth, cachedHeight);

      var colStep = cachedWidth / cols;
      var rowStep = cachedHeight / rows;
      var padY = rowStep * 0.16;
      var segH = Math.max(1.5, rowStep - padY * 2);
      var reduced = prefersReducedMotion();

      for (var c = 0; c < cols; c++) {
        var nx = (c + 0.5) / cols;
        var dxCursor = nx - smoothX;
        var colFocus = Math.exp(-dxCursor * dxCursor * 26) * hoverStrength;

        // Gentle traveling acoustic drift + smooth magnetic lens near cursor
        var drift = reduced ? 0 : Math.sin(driftPhase + c * 0.24) * 1.6;
        var lensPush = reduced
          ? 0
          : dxCursor * Math.exp(-dxCursor * dxCursor * 18) * 18 * hoverStrength;
        var baseX = (c + 0.5) * colStep + springOffset + drift + lensPush;

        for (var r = 0; r < rows; r++) {
          var ny = (r + 0.5) / rows;
          var lum = activeGrid[r * cols + c];
          var tier = quantizeLuminance(lum);
          if (tier === 0) continue;

          var dyCursor = ny - smoothY;
          var radialFocus =
            Math.exp(-(dxCursor * dxCursor * 22 + dyCursor * dyCursor * 18)) *
            hoverStrength;

          // Step up by at most 1 discrete tier under cursor spotlight (still 1..4px)
          var effectiveTier =
            !reduced && radialFocus > 0.42 ? Math.min(4, tier + 1) : tier;
          var strokeW = DISCRETE_WIDTHS[effectiveTier - 1];

          ctx.fillStyle =
            !reduced && radialFocus > 0.36 ? palette.highlight : palette.line;
          var x = Math.round(baseX - strokeW * 0.5);
          var y = Math.round(r * rowStep + padY);
          ctx.fillRect(x, y, strokeW, segH);
        }
      }
    }

    function tick(now) {
      if (destroyed) return;
      var dt = Math.min(0.05, Math.max(0.001, (now - lastTime) / 1000));
      lastTime = now;

      if (prefersReducedMotion()) {
        springOffset = 0;
        springVelocity = 0;
        hoverStrength = 0;
        drawFrame();
        return;
      }

      driftPhase += dt * 0.9;

      // Smooth exponential follow for hover intensity and cursor coordinates
      var follow = 1 - Math.exp(-dt * 10);
      hoverStrength += (hoverTarget - hoverStrength) * follow;
      smoothX += (pointerNormX - smoothX) * follow;
      smoothY += (pointerNormY - smoothY) * follow;

      // Continuous critically-damped spring (omega=11, zeta=0.78 -> ~120/20)
      var accel = -120 * springOffset - 17 * springVelocity;
      springVelocity += accel * dt;
      springOffset += springVelocity * dt;
      if (Math.abs(springOffset) < 0.01 && Math.abs(springVelocity) < 0.03) {
        springOffset = 0;
        springVelocity = 0;
      }

      drawFrame();
      rafId = window.requestAnimationFrame(tick);
    }

    var onEnter = function (event) {
      if (prefersReducedMotion()) return;
      hoverTarget = 1;
      if (card && event && typeof event.clientX === "number") {
        var rect = card.getBoundingClientRect();
        if (rect.width > 0 && rect.height > 0) {
          pointerNormX = Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width));
          pointerNormY = Math.max(0, Math.min(1, (event.clientY - rect.top) / rect.height));
          lastPointerX = event.clientX;
        }
      }
      // Velocity-only impulse from current continuous offset (zero frame-1 teleport)
      var dir = pointerNormX < 0.5 ? 1 : -1;
      springVelocity += dir * 48;
    };

    var onMove = function (event) {
      if (prefersReducedMotion() || !card) return;
      hoverTarget = 1;
      var rect = card.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      var rx = (event.clientX - rect.left) / rect.width;
      var ry = (event.clientY - rect.top) / rect.height;
      pointerNormX = Math.max(0, Math.min(1, rx));
      pointerNormY = Math.max(0, Math.min(1, ry));
      card.style.setProperty("--mx", (pointerNormX * 100).toFixed(1) + "%");
      card.style.setProperty("--my", (pointerNormY * 100).toFixed(1) + "%");

      if (lastPointerX !== null) {
        var deltaX = event.clientX - lastPointerX;
        springVelocity = Math.max(
          -140,
          Math.min(140, springVelocity + deltaX * 1.4),
        );
      }
      lastPointerX = event.clientX;
    };

    var onLeave = function () {
      hoverTarget = 0;
      lastPointerX = null;
      if (!prefersReducedMotion()) {
        springVelocity += (0.5 - smoothX) * 28;
      }
    };

    var onFocusIn = function () {
      if (prefersReducedMotion()) return;
      hoverTarget = 0.65;
      pointerNormX = 0.5;
      pointerNormY = 0.42;
      springVelocity += 38;
    };

    var onFocusOut = function () {
      hoverTarget = 0;
    };

    var onResize = function () {
      measureCanvas();
      drawFrame();
    };

    var resizeObserver =
      typeof window.ResizeObserver === "function"
        ? new window.ResizeObserver(onResize)
        : null;
    if (resizeObserver) {
      resizeObserver.observe(canvas);
    }

    if (card && opts.interactive !== false) {
      card.addEventListener("pointerenter", onEnter);
      card.addEventListener("pointermove", onMove);
      card.addEventListener("pointerleave", onLeave);
      card.addEventListener("focusin", onFocusIn);
      card.addEventListener("focusout", onFocusOut);
    }
    window.addEventListener("resize", onResize);

    if (
      reducedMotionQuery &&
      typeof reducedMotionQuery.addEventListener === "function"
    ) {
      reducedMotionQuery.addEventListener("change", onResize);
    }

    measureCanvas();
    drawFrame();
    if (!prefersReducedMotion() && opts.animate !== false) {
      rafId = window.requestAnimationFrame(tick);
    }

    return {
      setSurface: function (nextSurface) {
        if (!SURFACE_COLORS[nextSurface]) return;
        surface = nextSurface;
        if (card) {
          card.setAttribute("data-surface", nextSurface);
        }
        drawFrame();
      },
      setAudioPeaks: function (peaks) {
        if (!peaks || !peaks.length) return;
        mode = "audio";
        activeGrid = sampleWaveformEnvelope(peaks, cols, rows);
        if (!prefersReducedMotion()) {
          springVelocity += 56;
        }
        drawFrame();
      },
      resetSource: function () {
        mode = "mark";
        activeGrid = baseGrid;
        if (!prefersReducedMotion()) {
          springVelocity -= 42;
        }
        drawFrame();
      },
      getMotionState: function () {
        return {
          springOffset: springOffset,
          hoverStrength: hoverStrength,
          springVelocity: springVelocity,
        };
      },
      destroy: function () {
        destroyed = true;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
        }
        if (resizeObserver) {
          resizeObserver.disconnect();
        }
        if (card && opts.interactive !== false) {
          card.removeEventListener("pointerenter", onEnter);
          card.removeEventListener("pointermove", onMove);
          card.removeEventListener("pointerleave", onLeave);
          card.removeEventListener("focusin", onFocusIn);
          card.removeEventListener("focusout", onFocusOut);
        }
        window.removeEventListener("resize", onResize);
      },
    };
  }

  window.EarDemoLineField = {
    DISCRETE_WIDTHS: DISCRETE_WIDTHS.slice(),
    SURFACE_COLORS: SURFACE_COLORS,
    quantizeLuminance: quantizeLuminance,
    createQuantizedLineField: createQuantizedLineField,
  };
})();
