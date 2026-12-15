export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function seededNoiseF32(length: number, seed: number, scale = 0.8): Float32Array {
  const rng = mulberry32(seed);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = (rng() * 2 - 1) * scale;
  }
  return out;
}

export function syntheticMusicF32(length: number, sampleRate: number, seed: number): Float32Array {
  const rng = mulberry32(seed);
  const out = new Float32Array(length);
  const twoPi = 2 * Math.PI;
  const invSr = 1 / sampleRate;
  for (let i = 0; i < length; i++) {
    const t = i * invSr;
    const f0 = 220 * Math.pow(2, 0.25 * Math.sin(twoPi * 0.5 * t));
    const env = 0.4 + 0.5 * Math.abs(Math.sin(twoPi * 2.0 * t));
    const tone =
      0.5 * Math.sin(twoPi * f0 * t) +
      0.25 * Math.sin(twoPi * 2 * f0 * t) +
      0.12 * Math.sin(twoPi * 3 * f0 * t);
    out[i] = Math.max(-0.95, Math.min(0.95, env * tone + (rng() * 2 - 1) * 0.03));
  }
  return out;
}

export function shiftedCopyF32(src: Float32Array, offsetSamples: number, polarity = 1): Float32Array {
  const out = new Float32Array(src.length);
  for (let i = 0; i < src.length; i++) {
    const idx = i - offsetSamples;
    out[i] = idx >= 0 && idx < src.length ? src[idx] * polarity : 0;
  }
  return out;
}

export function makeFakeAudioBuffer(channels: Float32Array[], sampleRate: number): AudioBuffer {
  const length = channels[0]?.length ?? 0;
  return {
    sampleRate,
    numberOfChannels: channels.length,
    length,
    duration: length / sampleRate,
    getChannelData: (ch: number) => channels[ch],
    copyFromChannel: (dst: Float32Array, ch: number, offset = 0) => {
      dst.set(channels[ch].subarray(offset, offset + dst.length));
    },
    copyToChannel: (src: Float32Array, ch: number, offset = 0) => {
      channels[ch].set(src, offset);
    },
  } as unknown as AudioBuffer;
}

export function buildSpherePcmBytes(
  channels: number,
  sampleCount: number,
  sampleRate: number,
  bytesPerSample: number,
  seed: number,
): Uint8Array {
  const headerSize = 1024;
  const order = bytesPerSample === 1 ? "1" : Array.from({ length: bytesPerSample }, (_, i) => String(i)).join("");
  const lines = [
    "NIST_1A",
    `   ${headerSize}`,
    `channel_count -i ${channels}`,
    `sample_count -i ${sampleCount}`,
    `sample_rate -i ${sampleRate}`,
    `sample_n_bytes -i ${bytesPerSample}`,
    `sample_byte_format -s${order.length} ${order}`,
    "sample_coding -s3 pcm",
    "end_head",
    "",
  ];
  const headerText = lines.join("\n");
  const payloadBytes = channels * sampleCount * bytesPerSample;
  const out = new Uint8Array(headerSize + payloadBytes);
  for (let i = 0; i < headerText.length; i++) {
    out[i] = headerText.charCodeAt(i);
  }
  const rng = mulberry32(seed);
  for (let i = headerSize; i < out.length; i++) {
    out[i] = (rng() * 256) | 0;
  }
  return out;
}

const crcTable = (() => {
  const table = new Uint32Array(256);
  for (let v = 0; v < 256; v++) {
    let rem = v << 24;
    for (let b = 0; b < 8; b++) {
      rem = (rem << 1) ^ (rem & 0x80000000 ? 0x04c11db7 : 0);
    }
    table[v] = rem >>> 0;
  }
  return table;
})();

function makeOggPage(
  serial: number,
  seq: number,
  flags: number,
  granule: bigint,
  payload: Uint8Array,
): Uint8Array {
  const segCount = Math.floor(payload.length / 255) + 1;
  const page = new Uint8Array(27 + segCount + payload.length);
  const view = new DataView(page.buffer);
  view.setUint32(0, 0x5367674f, true);
  page[4] = 0;
  page[5] = flags;
  view.setBigInt64(6, granule, true);
  view.setUint32(14, serial, true);
  view.setUint32(18, seq, true);
  view.setUint32(22, 0, true);
  page[26] = segCount;
  let rem = payload.length;
  for (let i = 0; i < segCount; i++) {
    const seg = Math.min(255, rem);
    page[27 + i] = seg;
    rem -= seg;
  }
  page.set(payload, 27 + segCount);
  let crc = 0;
  for (let i = 0; i < page.length; i++) {
    crc = ((crc << 8) ^ crcTable[((crc >>> 24) ^ page[i]) & 255]) >>> 0;
  }
  view.setUint32(22, crc, true);
  return page;
}

export function buildSyntheticOggOpus(targetBytes: number, channels = 2): Uint8Array {
  const serial = 0x12345678;
  const opusHead = new Uint8Array(19);
  const headView = new DataView(opusHead.buffer);
  headView.setUint32(0, 0x7375704f, true);
  headView.setUint32(4, 0x64616548, true);
  opusHead[8] = 1;
  opusHead[9] = channels;
  headView.setUint16(10, 312, true);
  headView.setUint32(12, 48000, true);
  const pages: Uint8Array[] = [];
  pages.push(makeOggPage(serial, 0, 2, BigInt(0), opusHead));
  let total = pages[0].length;
  const payloadSize = 4000;
  const body = new Uint8Array(payloadSize);
  for (let i = 0; i < payloadSize; i++) {
    body[i] = (i * 31 + 7) & 255;
  }
  let seq = 1;
  let granule = BigInt(0);
  while (total + payloadSize + 64 < targetBytes) {
    granule += BigInt(960);
    const page = makeOggPage(serial, seq++, 0, granule, body);
    pages.push(page);
    total += page.length;
  }
  granule += BigInt(960);
  const finalPage = makeOggPage(serial, seq, 4, granule, body.subarray(0, 200));
  pages.push(finalPage);
  total += finalPage.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of pages) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

function makeBox(type: string, payload: Uint8Array): Uint8Array {
  const out = new Uint8Array(8 + payload.length);
  const view = new DataView(out.buffer);
  view.setUint32(0, out.length, false);
  for (let i = 0; i < 4; i++) {
    out[4 + i] = type.charCodeAt(i);
  }
  out.set(payload, 8);
  return out;
}

function concatBytes(parts: Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) {
    total += p.length;
  }
  const out = new Uint8Array(total);
  let off = 0;
  for (const p of parts) {
    out.set(p, off);
    off += p.length;
  }
  return out;
}

export function buildSyntheticM4a(sttsEntries: number, sampleRate: number): Uint8Array {
  const hdlrBody = new Uint8Array(20);
  new DataView(hdlrBody.buffer).setUint32(8, 0x736f756e, false);
  const hdlr = makeBox("hdlr", hdlrBody);

  const mdhdBody = new Uint8Array(24);
  new DataView(mdhdBody.buffer).setUint32(12, sampleRate, false);
  const mdhd = makeBox("mdhd", mdhdBody);

  const sttsBody = new Uint8Array(8 + sttsEntries * 8);
  const sttsView = new DataView(sttsBody.buffer);
  sttsView.setUint32(4, sttsEntries, false);
  for (let i = 0; i < sttsEntries; i++) {
    sttsView.setUint32(8 + i * 8, 1, false);
    sttsView.setUint32(12 + i * 8, 1024, false);
  }
  const stts = makeBox("stts", sttsBody);
  const stbl = makeBox("stbl", stts);
  const minf = makeBox("minf", stbl);
  const mdia = makeBox("mdia", concatBytes([mdhd, hdlr, minf]));
  const trak = makeBox("trak", mdia);
  const mvhdBody = new Uint8Array(20);
  new DataView(mvhdBody.buffer).setUint32(12, 1000, false);
  const mvhd = makeBox("mvhd", mvhdBody);
  const moov = makeBox("moov", concatBytes([mvhd, trak]));
  const ftyp = makeBox("ftyp", new Uint8Array(12));
  return concatBytes([ftyp, moov]);
}

export function buildWavWithLeadingJunk(junkBytes: number, sampleRate: number, bits: number): Uint8Array {
  const total = 12 + 8 + junkBytes + 8 + 16 + 8 + 16;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, 0x46464952, true);
  dv.setUint32(4, total - 8, true);
  dv.setUint32(8, 0x45564157, true);
  dv.setUint32(12, 0x4b4e554a, true);
  dv.setUint32(16, junkBytes, true);
  const fmtOff = 20 + junkBytes;
  dv.setUint32(fmtOff, 0x20746d66, true);
  dv.setUint32(fmtOff + 4, 16, true);
  dv.setUint16(fmtOff + 8, 1, true);
  dv.setUint16(fmtOff + 10, 2, true);
  dv.setUint32(fmtOff + 12, sampleRate, true);
  dv.setUint16(fmtOff + 22, bits, true);
  const dataOff = fmtOff + 24;
  dv.setUint32(dataOff, 0x61746164, true);
  dv.setUint32(dataOff + 4, 16, true);
  return out;
}
