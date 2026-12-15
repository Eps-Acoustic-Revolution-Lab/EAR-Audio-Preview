import type { BenchCase } from "../types";
import {
  buildSpherePcmBytes,
  buildSyntheticM4a,
  buildSyntheticOggOpus,
  buildWavWithLeadingJunk,
  seededNoiseF32,
} from "../generators";
import { SphereDecoder } from "../../../src/webview/decoders/sphereDecoder";
import {
  sequentialOggOpusStreams,
  singleOggOpusLength,
  trimSingleOggOpus,
} from "../../../src/webview/decoders/oggOpusLength";
import { m4aPresentation } from "../../../src/webview/decoders/m4aPresentation";
import {
  parseFlacBitsPerSample,
  parseWavBitsPerSample,
  parseWavSampleRate,
} from "../../../src/webview/utils/audioFileBitDepth";

export function buildDecodersSuite(): BenchCase[] {
  const cases: BenchCase[] = [];

  {
    const sph16 = buildSpherePcmBytes(2, 48000 * 10, 48000, 2, 201);
    cases.push({
      id: "decoders.sphere.16bit.10sStereo",
      suite: "decoders",
      warmup: 1,
      samples: 6,
      quickSamples: 2,
      fn: () => {
        const dec = new SphereDecoder(sph16);
        dec.decode();
        const len = dec.length;
        dec.dispose();
        return { samples: len, bytes: sph16.byteLength };
      },
    });
  }

  {
    const sph24 = buildSpherePcmBytes(2, 48000 * 60, 48000, 3, 202);
    cases.push({
      id: "decoders.sphere.24bit.60sStereo",
      suite: "decoders",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const dec = new SphereDecoder(sph24);
        dec.decode();
        const len = dec.length;
        dec.dispose();
        return { samples: len, bytes: sph24.byteLength };
      },
    });
  }

  {
    const sph32 = buildSpherePcmBytes(4, 48000 * 30, 48000, 4, 203);
    cases.push({
      id: "decoders.sphere.32bit.30s4ch",
      suite: "decoders",
      warmup: 1,
      samples: 4,
      quickSamples: 2,
      fn: () => {
        const dec = new SphereDecoder(sph32);
        dec.decode();
        const len = dec.length;
        dec.dispose();
        return { samples: len, bytes: sph32.byteLength };
      },
    });
  }

  {
    const ogg10mb = buildSyntheticOggOpus(10 * 1024 * 1024, 2);
    const dummyDecoded = {
      sampleRate: 48000,
      samplesDecoded: 2500000,
      channelData: [new Float32Array(2500000), new Float32Array(2500000)],
    };
    cases.push({
      id: "decoders.oggOpusTripleCrc.10mb",
      suite: "decoders",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const streams = sequentialOggOpusStreams(ogg10mb) ?? [ogg10mb];
        let total = 0;
        for (const stream of streams) {
          const trimmed = trimSingleOggOpus(stream, dummyDecoded);
          const expected = singleOggOpusLength(
            stream,
            trimmed.sampleRate,
            trimmed.channelData.length,
          );
          total += expected ?? 0;
        }
        return { bytes: ogg10mb.byteLength, expectedSamples: total };
      },
    });
    cases.push({
      id: "decoders.oggOpusSingleCrc.10mb",
      suite: "decoders",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const expected = singleOggOpusLength(ogg10mb, 48000, 2);
        return { bytes: ogg10mb.byteLength, expectedSamples: expected ?? 0 };
      },
    });
  }

  {
    const wavBytes = buildWavWithLeadingJunk(20 * 1024 * 1024, 48000, 24);
    cases.push({
      id: "decoders.wavHeaders.doubleScan.20mb",
      suite: "decoders",
      warmup: 5,
      samples: 50,
      quickSamples: 10,
      fn: () => {
        const bps = parseWavBitsPerSample(wavBytes);
        const sr = parseWavSampleRate(wavBytes);
        return { bps: bps ?? 0, sr: sr ?? 0 };
      },
    });
  }

  {
    const flacHead = new Uint8Array(64);
    flacHead[0] = 0x66;
    flacHead[1] = 0x4c;
    flacHead[2] = 0x61;
    flacHead[3] = 0x43;
    flacHead[4] = 0x00;
    flacHead[7] = 34;
    flacHead[20] = 0x17;
    cases.push({
      id: "decoders.flacHeader.bitLoop10k",
      suite: "decoders",
      warmup: 3,
      samples: 20,
      quickSamples: 5,
      fn: () => {
        let sum = 0;
        for (let i = 0; i < 10000; i++) {
          sum += parseFlacBitsPerSample(flacHead) ?? 0;
        }
        return { sum };
      },
    });
  }

  {
    const m4aBytes = buildSyntheticM4a(4000, 48000);
    cases.push({
      id: "decoders.m4aPresentation.4000stts",
      suite: "decoders",
      warmup: 5,
      samples: 50,
      quickSamples: 10,
      fn: () => {
        const res = m4aPresentation(m4aBytes, 48000, 4000 * 1024);
        return { start: res.start, length: res.length };
      },
    });
  }

  {
    const frames = 48000 * 60;
    const interleaved = seededNoiseF32(frames * 2, 204);
    cases.push({
      id: "decoders.aacDeinterleave.60sStereo",
      suite: "decoders",
      warmup: 1,
      samples: 5,
      quickSamples: 2,
      fn: () => {
        const channelData = [new Float32Array(frames), new Float32Array(frames)];
        for (let s = 0; s < frames; s++) {
          for (let ch = 0; ch < 2; ch++) {
            const val = interleaved[s * 2 + ch];
            if (!Number.isFinite(val)) {
              throw new Error("non-finite");
            }
            channelData[ch][s] = val;
          }
        }
        return { frames };
      },
    });
  }

  return cases;
}
