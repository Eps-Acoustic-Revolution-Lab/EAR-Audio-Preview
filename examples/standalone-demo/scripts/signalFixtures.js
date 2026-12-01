(function () {
  "use strict";

  function encodeStereoWavBlob(sampleRate, frames, fillFn) {
    var channels = 2;
    var buffer = new ArrayBuffer(44 + frames * channels * 2);
    var view = new DataView(buffer);

    function writeAscii(offset, text) {
      for (var i = 0; i < text.length; i++) {
        view.setUint8(offset + i, text.charCodeAt(i));
      }
    }

    writeAscii(0, "RIFF");
    view.setUint32(4, 36 + frames * channels * 2, true);
    writeAscii(8, "WAVE");
    writeAscii(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, channels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * channels * 2, true);
    view.setUint16(32, channels * 2, true);
    view.setUint16(34, 16, true);
    writeAscii(36, "data");
    view.setUint32(40, frames * channels * 2, true);

    var bucketCount = 64;
    var bucketSize = Math.max(1, Math.floor(frames / bucketCount));
    var peaks = new Array(bucketCount).fill(0);

    for (var i = 0; i < frames; i++) {
      var pair = fillFn(i, sampleRate, frames);
      var l = Math.max(-1, Math.min(1, pair[0]));
      var r = Math.max(-1, Math.min(1, pair[1]));
      var offset = 44 + i * channels * 2;
      view.setInt16(offset, Math.round(l * 32767), true);
      view.setInt16(offset + 2, Math.round(r * 32767), true);
      var bucket = Math.min(bucketCount - 1, Math.floor(i / bucketSize));
      var mag = Math.max(Math.abs(l), Math.abs(r));
      if (mag > peaks[bucket]) {
        peaks[bucket] = mag;
      }
    }

    return {
      blob: new Blob([buffer], { type: "audio/wav" }),
      peaks: peaks,
    };
  }

  function createFixture(kind) {
    if (kind === "logSweep") {
      var srSweep = 48000;
      var framesSweep = Math.floor(srSweep * 4);
      var f0 = 20;
      var f1 = 20000;
      var duration = framesSweep / srSweep;
      var k = Math.log(f1 / f0);
      var sweepOut = encodeStereoWavBlob(srSweep, framesSweep, function (i) {
        var t = i / srSweep;
        var phase = (2 * Math.PI * f0 * duration * (Math.exp((k * t) / duration) - 1)) / k;
        var fade = Math.min(1, t / 0.03, (duration - t) / 0.03);
        var val = Math.sin(phase) * 0.42 * fade;
        return [val, val * 0.92];
      });
      return {
        kind: "blob",
        blob: sweepOut.blob,
        fileName: "test-log-sweep-20-20k.wav",
        fileExt: "wav",
        peaks: sweepOut.peaks,
        targetTab: "#tabStft",
        label: "Log Sweep 20 Hz–20 kHz (48 kHz)",
      };
    }

    if (kind === "transientPink") {
      var srTrans = 48000;
      var framesTrans = Math.floor(srTrans * 4);
      var b0 = 0;
      var b1 = 0;
      var b2 = 0;
      var seed = 1337;
      var transOut = encodeStereoWavBlob(srTrans, framesTrans, function (i) {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        var white = (seed / 0xffffffff) * 2 - 1;
        b0 = 0.99765 * b0 + white * 0.099046;
        b1 = 0.963 * b1 + white * 0.2965164;
        b2 = 0.57 * b2 + white * 1.0526913;
        var pink = (b0 + b1 + b2 + white * 0.1848) * 0.045;
        var beatSample = i % (srTrans / 2);
        var click =
          beatSample < 1200
            ? Math.sin((2 * Math.PI * 1600 * beatSample) / srTrans) *
              Math.exp(-beatSample / 180) *
              0.72
            : 0;
        var l = pink + click;
        var r = pink * 0.9 + click * (Math.floor(i / (srTrans / 2)) % 2 === 0 ? 1 : 0.7);
        return [l, r];
      });
      return {
        kind: "blob",
        blob: transOut.blob,
        fileName: "test-transient-pink.wav",
        fileExt: "wav",
        peaks: transOut.peaks,
        targetTab: "#tabLoudness",
        label: "Transient Clicks + Pink Noise (48 kHz)",
      };
    }

    if (kind === "stereoPhase") {
      var srPhase = 48000;
      var framesPhase = Math.floor(srPhase * 4);
      var phaseOut = encodeStereoWavBlob(srPhase, framesPhase, function (i) {
        var t = i / srPhase;
        var carrier =
          0.32 * Math.sin(2 * Math.PI * 330 * t) +
          0.16 * Math.sin(2 * Math.PI * 660 * t);
        var polarity = t > 2.0 ? -1 : 1;
        var pan = 0.7 + 0.3 * Math.sin(2 * Math.PI * 0.5 * t);
        return [carrier * pan, carrier * (1.2 - pan) * polarity];
      });
      return {
        kind: "blob",
        blob: phaseOut.blob,
        fileName: "test-stereo-phase.wav",
        fileExt: "wav",
        peaks: phaseOut.peaks,
        targetTab: "#tabLiveSpec",
        label: "Stereo Polarity & Phase Test (48 kHz)",
      };
    }

    // Default: 440 Hz Stereo Reference (matches standaloneDemoAcceptance.mjs expectation)
    var sr440 = 48000;
    var frames440 = Math.floor(sr440 * 5);
    var refOut = encodeStereoWavBlob(sr440, frames440, function (i) {
      var val = Math.sin((2 * Math.PI * 440 * i) / sr440) * 0.25;
      return [val, val];
    });
    return {
      kind: "blob",
      blob: refOut.blob,
      fileName: "test-440hz-stereo.wav",
      fileExt: "wav",
      peaks: refOut.peaks,
      label: "test-440hz-stereo.wav",
    };
  }

  function extractPeaksFromBuffer(arrayBuffer) {
    var view = new DataView(arrayBuffer);
    if (arrayBuffer.byteLength < 44) return null;
    // Quick RIFF/WAVE PCM16 peak scan; other formats remain mark-backed gracefully
    var riff = String.fromCharCode(
      view.getUint8(0),
      view.getUint8(1),
      view.getUint8(2),
      view.getUint8(3),
    );
    if (riff !== "RIFF") return null;
    var bitsPerSample = view.getUint16(34, true);
    if (bitsPerSample !== 16) return null;
    var dataOffset = 44;
    var sampleCount = Math.floor((arrayBuffer.byteLength - dataOffset) / 2);
    if (sampleCount <= 0) return null;
    var buckets = 64;
    var step = Math.max(1, Math.floor(sampleCount / buckets));
    var peaks = new Array(buckets).fill(0);
    for (var b = 0; b < buckets; b++) {
      var maxAmp = 0;
      var start = b * step;
      var end = Math.min(sampleCount, start + step);
      var stride = Math.max(1, Math.floor((end - start) / 64));
      for (var s = start; s < end; s += stride) {
        var amp = Math.abs(view.getInt16(dataOffset + s * 2, true) / 32768);
        if (amp > maxAmp) maxAmp = amp;
      }
      peaks[b] = maxAmp;
    }
    return peaks;
  }

  window.EarDemoFixtures = {
    createFixture: createFixture,
    extractPeaksFromBuffer: extractPeaksFromBuffer,
  };
})();
