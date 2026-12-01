(function () {
  "use strict";

  var DISCRETE_WIDTHS = [1, 2, 3, 4];
  var SURFACE_COLORS = {
    pale: { bg: "#eeeeeb", line: "#202220" },
    emerald: { bg: "#1f5c43", line: "#fafaf8" },
    night: { bg: "#111212", line: "#fafaf8" },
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
            dx > -0.18 && dx < 0.22 ? Math.exp(-Math.pow((dy + 0.02) * 10, 2)) * 0.55 : 0;
          var bar =
            Math.abs(dx) < 0.22 && Math.abs(dy - 0.18) < 0.04 ? 0.72 : 0;
          val = Math.min(1, Math.max(ring1, ring2, arc, bar) + 0.08);
        } else if (kind === "lissajous") {
          var minDist = 1;
          for (var s = 0; s < 160; s++) {
            var t = (s / 160) * Math.PI * 2;
            var lx = 0.5 + 0.3 * Math.sin(2 * t + 0.55);
            var ly = 0.38 + 0.19 * Math.sin(3 * t);
            var dist = Math.hypot(nx - lx, ny - ly);
            if (dist < minDist) minDist = dist;
          }
          var ring = Math.exp(-Math.pow((Math.hypot(nx - 0.5, ny - 0.38) - 0.25) * 20, 2)) * 0.5;
          val = ny >= 0.14 && ny <= 0.62 ? Math.min(1, Math.exp(-Math.pow(minDist * 19, 2)) + ring + 0.04) : 0;
        } else {
          // Transient / FOA harmonic envelope
          var center = 0.38;
          var env =
            Math.exp(-Math.pow((nx - 0.26) * 10, 2)) * 0.95 +
            Math.exp(-Math.pow((nx - 0.56) * 6.5, 2)) * 0.78 +
            Math.exp(-Math.pow((nx - 0.8) * 12, 2)) * 0.6;
          var halfH = 0.03 + env * 0.2;
          var dyEnv = Math.abs(ny - center);
          var carrier = 0.5 + 0.5 * Math.cos(nx * 28);
          if (ny < 0.14 || ny > 0.62) {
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
    var padY = rows * 0.08;
    var drawW = cols - padX * 2;
    var drawH = rows * 0.58;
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
    var center = 0.44;
    for (var x = 0; x < cols; x++) {
      var idx = Math.min(
        peaks.length - 1,
        Math.floor((x / Math.max(1, cols - 1)) * (peaks.length - 1)),
      );
      var amp = Math.max(0.06, Math.min(1, peaks[idx] || 0));
      var halfH = amp * 0.34;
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
        destroy: function () {},
      };
    }

    var baseGrid = sampleProceduralMark(kind, cols, rows);
    var activeGrid = baseGrid;
    var mode = "mark";
    var driftPhase = Math.random() * Math.PI * 2;
    var springOffset = 0;
    var springVelocity = 0;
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
          drawFrame(0);
        }
      };
      img.src = opts.imageSrc;
    }

    function resizeCanvas() {
      var rect = canvas.getBoundingClientRect();
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      var w = Math.max(1, Math.round(rect.width * dpr));
      var h = Math.max(1, Math.round(rect.height * dpr));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      return { width: rect.width, height: rect.height, dpr: dpr };
    }

    function drawFrame(shiftPx) {
      var dims = resizeCanvas();
      if (!dims.width || !dims.height) return;
      var palette = SURFACE_COLORS[surface] || SURFACE_COLORS.emerald;
      ctx.setTransform(dims.dpr, 0, 0, dims.dpr, 0, 0);
      ctx.clearRect(0, 0, dims.width, dims.height);

      var colStep = dims.width / cols;
      var rowStep = dims.height / rows;
      var padY = rowStep * 0.14;
      var segH = Math.max(1, rowStep - padY * 2);

      ctx.fillStyle = palette.line;

      for (var c = 0; c < cols; c++) {
        var drift = prefersReducedMotion()
          ? 0
          : Math.sin(driftPhase + c * 0.25) * 1.4;
        var baseX = (c + 0.5) * colStep + shiftPx + drift;
        for (var r = 0; r < rows; r++) {
          var lum = activeGrid[r * cols + c];
          var tier = quantizeLuminance(lum);
          if (tier === 0) continue;
          // Strictly 4 discrete stroke widths: 1px, 2px, 3px, 4px
          var strokeW = DISCRETE_WIDTHS[tier - 1];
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

      var reduced = prefersReducedMotion();
      if (reduced) {
        springOffset = 0;
        springVelocity = 0;
        drawFrame(0);
        return;
      }

      driftPhase += dt * 0.75;
      // Damped spring impulse (stiffness=180, damping=14)
      var accel = -180 * springOffset - 14 * springVelocity;
      springVelocity += accel * dt;
      springOffset += springVelocity * dt;
      if (Math.abs(springOffset) < 0.01 && Math.abs(springVelocity) < 0.05) {
        springOffset = 0;
        springVelocity = 0;
      }

      drawFrame(springOffset);
      rafId = window.requestAnimationFrame(tick);
    }

    function triggerSpring(direction) {
      if (prefersReducedMotion()) return;
      // 8px spring impulse
      springOffset = (direction || 1) * 8;
      springVelocity = (direction || 1) * 24;
    }

    var onEnter = function () {
      triggerSpring(1);
    };
    var onLeave = function () {
      triggerSpring(-0.5);
    };
    var onResize = function () {
      drawFrame(springOffset);
    };

    if (card && opts.interactive !== false) {
      card.addEventListener("pointerenter", onEnter);
      card.addEventListener("pointerleave", onLeave);
      card.addEventListener("focusin", onEnter);
    }
    window.addEventListener("resize", onResize);

    if (reducedMotionQuery && typeof reducedMotionQuery.addEventListener === "function") {
      reducedMotionQuery.addEventListener("change", onResize);
    }

    drawFrame(0);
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
        drawFrame(springOffset);
      },
      setAudioPeaks: function (peaks) {
        if (!peaks || !peaks.length) return;
        mode = "audio";
        activeGrid = sampleWaveformEnvelope(peaks, cols, rows);
        triggerSpring(1);
        drawFrame(springOffset);
      },
      resetSource: function () {
        mode = "mark";
        activeGrid = baseGrid;
        drawFrame(springOffset);
      },
      destroy: function () {
        destroyed = true;
        if (rafId) {
          window.cancelAnimationFrame(rafId);
        }
        if (card && opts.interactive !== false) {
          card.removeEventListener("pointerenter", onEnter);
          card.removeEventListener("pointerleave", onLeave);
          card.removeEventListener("focusin", onEnter);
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
