export const EARB_HEADER_SIZE = 24;
export const EARB_VERSION = 1;
export const MAX_EARB_PAYLOAD_BYTES = 268435456;

export const FRAME_KIND_COMMAND = 1;
export const FRAME_KIND_STFT_TILE = 2;
export const FRAME_KIND_LOUDNESS_PROFILE = 3;
export const FRAME_KIND_SEQUENCE_PROFILE = 4;
export const FRAME_KIND_HARMONIC_PROFILE = 5;
export const FRAME_KIND_ALIGNMENT_RESULT = 6;
export const FRAME_KIND_AUDIO_CHUNK = 7;
export const FRAME_KIND_ERROR = 8;
export const FRAME_KIND_PROGRESS = 9;
export const FRAME_KIND_CONFIG = 10;
export const FRAME_KIND_COMPARISON_RESULT = 11;

export const FLAG_FINAL_CHUNK = 0x02;
export const FLAG_LITTLE_ENDIAN_F32 = 0x04;
export const FLAG_CANCELLED = 0x08;
export const FLAG_BINARY_ENVELOPE = 0x10;

export const REQUEST_FLAGS_BINARY =
  FLAG_FINAL_CHUNK | FLAG_LITTLE_ENDIAN_F32 | FLAG_BINARY_ENVELOPE;
export const REQUEST_FLAGS_META_ONLY = FLAG_FINAL_CHUNK | FLAG_BINARY_ENVELOPE;

const MAGIC_E = 0x45;
const MAGIC_A = 0x41;
const MAGIC_R = 0x52;
const MAGIC_B = 0x42;
const TWO_POW_32 = 4294967296;

const IS_LITTLE_ENDIAN = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

export interface BinarySliceDescriptor {
  byteOffset: number;
  byteLen: number;
}

export interface EarbFrameHeader {
  version: number;
  kind: number;
  flags: number;
  jobId: number;
  payloadLen: number;
}

export interface DecodedEarbFrame {
  header: EarbFrameHeader;
  meta: Record<string, unknown>;
  binaryPayload: Uint8Array;
}

export function encodeUtf8(text: string): Uint8Array {
  if (typeof Buffer === "function") {
    const buf = Buffer.from(text, "utf8");
    return new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  }
  return new TextEncoder().encode(text);
}

export function decodeUtf8(bytes: Uint8Array): string {
  if (typeof Buffer === "function") {
    return Buffer.from(
      bytes.buffer,
      bytes.byteOffset,
      bytes.byteLength,
    ).toString("utf8");
  }
  return new TextDecoder("utf-8").decode(bytes);
}

export function buildWireRecord(
  entries: ReadonlyArray<readonly [string, unknown]>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (let i = 0; i < entries.length; i++) {
    const [key, value] = entries[i];
    if (value !== undefined) {
      out[key] = value;
    }
  }
  return out;
}

export function makeBinarySliceWire(
  byteOffset: number,
  byteLen: number,
): Record<string, number> {
  return buildWireRecord([
    ["byte_offset", byteOffset],
    ["byte_len", byteLen],
  ]) as Record<string, number>;
}

export function parseBinarySlice(
  raw: unknown,
  label: string,
): BinarySliceDescriptor {
  if (!raw || typeof raw !== "object") {
    throw new Error(`Invalid binary slice descriptor for ${label}`);
  }
  const obj = raw as Record<string, unknown>;
  const byteOffset = obj["byte_offset"];
  const byteLen = obj["byte_len"];
  if (
    typeof byteOffset !== "number" ||
    typeof byteLen !== "number" ||
    !Number.isInteger(byteOffset) ||
    !Number.isInteger(byteLen) ||
    byteOffset < 0 ||
    byteLen < 0
  ) {
    throw new Error(`Malformed binary slice bounds for ${label}`);
  }
  return { byteOffset, byteLen };
}

export function float32ToLeBytes(values: Float32Array): Uint8Array {
  if (IS_LITTLE_ENDIAN) {
    return new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  }
  const out = new Uint8Array(values.length * 4);
  const view = new DataView(out.buffer);
  for (let i = 0; i < values.length; i++) {
    view.setFloat32(i * 4, values[i], true);
  }
  return out;
}

export function extractSliceArrayBuffer(
  payload: Uint8Array,
  slice: BinarySliceDescriptor,
): ArrayBuffer {
  const end = slice.byteOffset + slice.byteLen;
  if (slice.byteOffset < 0 || end > payload.byteLength) {
    throw new Error(
      `Binary slice [${slice.byteOffset}, ${end}) exceeds payload size ${payload.byteLength}`,
    );
  }
  if (IS_LITTLE_ENDIAN) {
    return new Uint8Array(payload.subarray(slice.byteOffset, end)).buffer;
  }
  const count = slice.byteLen >> 2;
  const out = new Float32Array(count);
  const view = new DataView(
    payload.buffer,
    payload.byteOffset + slice.byteOffset,
    slice.byteLen,
  );
  for (let i = 0; i < count; i++) {
    out[i] = view.getFloat32(i * 4, true);
  }
  return out.buffer;
}

export function extractSliceFloat32(
  payload: Uint8Array,
  slice: BinarySliceDescriptor,
): Float32Array {
  if ((slice.byteLen & 3) !== 0) {
    throw new Error(
      `Float32 binary slice byte length ${slice.byteLen} is not a multiple of 4`,
    );
  }
  return new Float32Array(extractSliceArrayBuffer(payload, slice));
}

export function encodeEarbHeaderAndMeta(
  kind: number,
  flags: number,
  jobId: number,
  meta: Record<string, unknown>,
  binaryByteLen: number,
): Uint8Array {
  const metaBytes = encodeUtf8(JSON.stringify(meta));
  const payloadLen = 4 + metaBytes.byteLength + binaryByteLen;
  if (payloadLen > MAX_EARB_PAYLOAD_BYTES) {
    throw new Error(
      `EARB frame payload ${payloadLen} exceeds maximum ${MAX_EARB_PAYLOAD_BYTES}`,
    );
  }
  const prefix = new Uint8Array(EARB_HEADER_SIZE + 4 + metaBytes.byteLength);
  const view = new DataView(prefix.buffer);
  prefix[0] = MAGIC_E;
  prefix[1] = MAGIC_A;
  prefix[2] = MAGIC_R;
  prefix[3] = MAGIC_B;
  view.setUint16(4, EARB_VERSION, true);
  view.setUint16(6, kind, true);
  view.setUint32(8, flags >>> 0, true);
  view.setUint32(12, jobId >>> 0, true);
  view.setUint32(16, Math.floor(jobId / TWO_POW_32) >>> 0, true);
  view.setUint32(20, payloadLen >>> 0, true);
  view.setUint32(24, metaBytes.byteLength >>> 0, true);
  prefix.set(metaBytes, EARB_HEADER_SIZE + 4);
  return prefix;
}

export function encodeEarbFrame(
  kind: number,
  flags: number,
  jobId: number,
  meta: Record<string, unknown>,
  binaryChunks: ReadonlyArray<Uint8Array> = [],
): Uint8Array {
  let binaryByteLen = 0;
  for (let i = 0; i < binaryChunks.length; i++) {
    binaryByteLen += binaryChunks[i].byteLength;
  }
  const prefix = encodeEarbHeaderAndMeta(
    kind,
    flags,
    jobId,
    meta,
    binaryByteLen,
  );
  if (binaryByteLen === 0) {
    return prefix;
  }
  const frame = new Uint8Array(prefix.byteLength + binaryByteLen);
  frame.set(prefix, 0);
  let offset = prefix.byteLength;
  for (let i = 0; i < binaryChunks.length; i++) {
    frame.set(binaryChunks[i], offset);
    offset += binaryChunks[i].byteLength;
  }
  return frame;
}

export function decodeEarbHeader(bytes: Uint8Array): EarbFrameHeader {
  if (bytes.byteLength < EARB_HEADER_SIZE) {
    throw new Error(
      `EARB header truncated: got ${bytes.byteLength} of ${EARB_HEADER_SIZE} bytes`,
    );
  }
  if (
    bytes[0] !== MAGIC_E ||
    bytes[1] !== MAGIC_A ||
    bytes[2] !== MAGIC_R ||
    bytes[3] !== MAGIC_B
  ) {
    throw new Error("Invalid EARB frame magic bytes");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, EARB_HEADER_SIZE);
  const version = view.getUint16(4, true);
  if (version !== EARB_VERSION) {
    throw new Error(`Unsupported EARB protocol version: ${version}`);
  }
  const kind = view.getUint16(6, true);
  const flags = view.getUint32(8, true);
  const jobIdLow = view.getUint32(12, true);
  const jobIdHigh = view.getUint32(16, true);
  const payloadLen = view.getUint32(20, true);
  if (payloadLen > MAX_EARB_PAYLOAD_BYTES) {
    throw new Error(
      `EARB payload length ${payloadLen} exceeds maximum ${MAX_EARB_PAYLOAD_BYTES}`,
    );
  }
  return {
    version,
    kind,
    flags,
    jobId: jobIdHigh * TWO_POW_32 + jobIdLow,
    payloadLen,
  };
}

export class EarbFrameDecoder {
  private readonly _chunks: Uint8Array[] = [];
  private _headOffset = 0;
  private _bufferedBytes = 0;
  private readonly _headerScratch = new Uint8Array(EARB_HEADER_SIZE);

  public reset(): void {
    this._chunks.length = 0;
    this._headOffset = 0;
    this._bufferedBytes = 0;
  }

  public push(chunk: Uint8Array): DecodedEarbFrame[] {
    if (chunk.byteLength > 0) {
      this._chunks.push(chunk);
      this._bufferedBytes += chunk.byteLength;
    }
    const frames: DecodedEarbFrame[] = [];
    while (this._bufferedBytes >= EARB_HEADER_SIZE) {
      const header = decodeEarbHeader(this.peekHeaderBytes());
      const frameSize = EARB_HEADER_SIZE + header.payloadLen;
      if (this._bufferedBytes < frameSize) {
        break;
      }
      this.discardBytes(EARB_HEADER_SIZE);
      const body = this.consumeBytes(header.payloadLen);
      frames.push(this.parseFrameBody(header, body));
    }
    return frames;
  }

  private peekHeaderBytes(): Uint8Array {
    const first = this._chunks[0];
    if (first.byteLength - this._headOffset >= EARB_HEADER_SIZE) {
      return first.subarray(
        this._headOffset,
        this._headOffset + EARB_HEADER_SIZE,
      );
    }
    let copied = 0;
    let chunkIndex = 0;
    let offset = this._headOffset;
    while (copied < EARB_HEADER_SIZE && chunkIndex < this._chunks.length) {
      const src = this._chunks[chunkIndex];
      const take = Math.min(EARB_HEADER_SIZE - copied, src.byteLength - offset);
      this._headerScratch.set(src.subarray(offset, offset + take), copied);
      copied += take;
      chunkIndex += 1;
      offset = 0;
    }
    return this._headerScratch;
  }

  private discardBytes(count: number): void {
    let remaining = count;
    while (remaining > 0 && this._chunks.length > 0) {
      const head = this._chunks[0];
      const available = head.byteLength - this._headOffset;
      if (remaining < available) {
        this._headOffset += remaining;
        this._bufferedBytes -= remaining;
        return;
      }
      remaining -= available;
      this._bufferedBytes -= available;
      this._chunks.shift();
      this._headOffset = 0;
    }
  }

  private consumeBytes(count: number): Uint8Array {
    if (count === 0) {
      return new Uint8Array(0);
    }
    const head = this._chunks[0];
    const available = head.byteLength - this._headOffset;
    if (available >= count) {
      const slice = head.subarray(this._headOffset, this._headOffset + count);
      this.discardBytes(count);
      return slice;
    }
    const out = new Uint8Array(count);
    let written = 0;
    while (written < count && this._chunks.length > 0) {
      const current = this._chunks[0];
      const avail = current.byteLength - this._headOffset;
      const take = Math.min(count - written, avail);
      out.set(
        current.subarray(this._headOffset, this._headOffset + take),
        written,
      );
      written += take;
      this.discardBytes(take);
    }
    return out;
  }

  private parseFrameBody(
    header: EarbFrameHeader,
    body: Uint8Array,
  ): DecodedEarbFrame {
    if (body.byteLength < 4) {
      throw new Error("EARB frame body missing 4-byte metadata length prefix");
    }
    const view = new DataView(body.buffer, body.byteOffset, 4);
    const metaLen = view.getUint32(0, true);
    if (4 + metaLen > body.byteLength) {
      throw new Error(
        `EARB metadata length ${metaLen} exceeds body length ${body.byteLength}`,
      );
    }
    const metaText = decodeUtf8(body.subarray(4, 4 + metaLen));
    const parsed = JSON.parse(metaText) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("EARB metadata payload must be a JSON object");
    }
    return {
      header,
      meta: parsed as Record<string, unknown>,
      binaryPayload: body.subarray(4 + metaLen),
    };
  }
}
