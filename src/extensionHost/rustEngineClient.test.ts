import * as childProcess from "child_process";
import * as fs from "fs";
import * as os from "os";
import * as path from "path";
import {
  EARB_HEADER_SIZE,
  EARB_VERSION,
  EarbFrameDecoder,
  FLAG_BINARY_ENVELOPE,
  FLAG_FINAL_CHUNK,
  FLAG_LITTLE_ENDIAN_F32,
  FRAME_KIND_COMMAND,
  FRAME_KIND_STFT_TILE,
  RustEngineCancelledError,
  RustEngineClient,
  RustEngineRequestError,
  RustEngineUnavailableError,
  buildWireRecord,
  decodeEarbHeader,
  discoverRustEngineBinary,
  disposeRustEngineClient,
  encodeEarbFrame,
  extractSliceArrayBuffer,
  extractSliceFloat32,
  float32ToLeBytes,
  makeBinarySliceWire,
  parseBinarySlice,
} from "./rustEngineClient";
import { analyzeStftInHost } from "./stftHost";
import { analyzeSequenceFeaturesInHost } from "./sequenceFeatureHost";

const MOCK_SIDECAR_SCRIPT = [
  "const chunks = [];",
  "let buffered = 0;",
  "const cancelled = new Set();",
  "function readExact(n) {",
  "  const merged = Buffer.concat(chunks, buffered);",
  "  chunks.length = 0;",
  "  if (merged.length > n) { chunks.push(merged.subarray(n)); }",
  "  buffered = merged.length - n;",
  "  return merged.subarray(0, n);",
  "}",
  "function writeFrame(kind, flags, jobId, meta, bin) {",
  "  const metaBuf = Buffer.from(JSON.stringify(meta), 'utf8');",
  "  const payloadLen = 4 + metaBuf.length + bin.length;",
  "  const hdr = Buffer.alloc(28);",
  "  hdr.write('EARB', 0, 4, 'ascii');",
  "  hdr.writeUInt16LE(1, 4);",
  "  hdr.writeUInt16LE(kind, 6);",
  "  hdr.writeUInt32LE(flags, 8);",
  "  hdr.writeBigUInt64LE(BigInt(jobId), 12);",
  "  hdr.writeUInt32LE(payloadLen, 20);",
  "  hdr.writeUInt32LE(metaBuf.length, 24);",
  "  process.stdout.write(Buffer.concat([hdr, metaBuf, bin]));",
  "}",
  "process.stdin.on('data', (chunk) => {",
  "  chunks.push(chunk);",
  "  buffered += chunk.length;",
  "  while (buffered >= 24) {",
  "    const peek = Buffer.concat(chunks, buffered);",
  "    const payloadLen = peek.readUInt32LE(20);",
  "    if (buffered < 24 + payloadLen) break;",
  "    const raw = readExact(24 + payloadLen);",
  "    const jobId = Number(raw.readBigUInt64LE(12));",
  "    const metaLen = raw.readUInt32LE(24);",
  "    const meta = JSON.parse(raw.subarray(28, 28 + metaLen).toString('utf8'));",
  "    const bin = raw.subarray(28 + metaLen);",
  "    if (meta.op === 'shutdown') {",
  "      writeFrame(1, 0x12, jobId, { status: 'shutdown_ack' }, Buffer.alloc(0));",
  "      process.exit(0);",
  "    } else if (meta.op === 'cancel_job') {",
  "      cancelled.add(meta.target_job_id);",
  "      writeFrame(1, 0x12, jobId, { status: 'cancelled', target_job_id: meta.target_job_id }, Buffer.alloc(0));",
  "    } else if (meta.op === 'crash_now') {",
  "      process.exit(2);",
  "    } else if (meta.op === 'slow_echo') {",
  "      setTimeout(() => {",
  "        if (cancelled.has(jobId)) {",
  "          writeFrame(1, 0x1a, jobId, { status: 'cancelled', target_job_id: jobId }, Buffer.alloc(0));",
  "          return;",
  "        }",
  "        writeFrame(2, 0x16, jobId, { status: 'ok', echo: { byte_offset: 0, byte_len: bin.length } }, bin);",
  "      }, meta.delay_ms || 120);",
  "    } else if (meta.op === 'error_test') {",
  "      writeFrame(8, 0x12, jobId, { status: 'error', message: 'invalid input' }, Buffer.alloc(0));",
  "    } else if (meta.op === 'compute_stft') {",
  "      const db = Buffer.alloc(16);",
  "      db.writeFloatLE(-6.0, 0); db.writeFloatLE(0.0, 4); db.writeFloatLE(-12.0, 8); db.writeFloatLE(-3.0, 12);",
  "      writeFrame(2, 0x16, jobId, { status: 'stft_ready', frame_count: 2, bin_count: 2, cache_hit: false, db_values: { byte_offset: 0, byte_len: 16 } }, db);",
  "    } else if (meta.op === 'compute_sequence') {",
  "      const f = Buffer.alloc(8);",
  "      f.writeFloatLE(0.01, 0); f.writeFloatLE(440.0, 4);",
  "      writeFrame(4, 0x16, jobId, { status: 'sequence_ready', frame_count: 1, sample_rate: meta.sample_rate, hop_sec: meta.hop_sec, f0_min_hz: 80, f0_max_hz: 4000, time_sec: { byte_offset: 0, byte_len: 4 }, f0_hz: { byte_offset: 4, byte_len: 4 }, f0_confidence: { byte_offset: 0, byte_len: 4 }, onset_strength: { byte_offset: 0, byte_len: 4 } }, f);",
  "    } else {",
  "      writeFrame(2, 0x16, jobId, { status: 'ok', pid: process.pid, echo: { byte_offset: 0, byte_len: bin.length } }, bin);",
  "    }",
  "  }",
  "});",
].join("\n");

function createTempExecutableMock(): { dir: string; binPath: string } {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ear-engine-mock-"));
  const scriptPath = path.join(dir, "mock-sidecar.cjs");
  fs.writeFileSync(scriptPath, MOCK_SIDECAR_SCRIPT, "utf8");
  const binPath = path.join(dir, "ear-engine-mock");
  fs.writeFileSync(
    binPath,
    `#!/bin/sh\nexec "${process.execPath}" "${scriptPath}"\n`,
    { mode: 0o755 },
  );
  return { dir, binPath };
}

function makeClient(scriptPath: string, extra = {}): RustEngineClient {
  return new RustEngineClient({
    binaryPath: process.execPath,
    binaryArgs: [scriptPath],
    ...extra,
  });
}

describe("EARB binary protocol framing", () => {
  test("encodes and decodes 24-byte header and binary f32 slices including NaN across arbitrary chunk splits", () => {
    const samples = new Float32Array([0.25, -0.5, Number.NaN, 1.5]);
    const payloadBytes = float32ToLeBytes(samples);
    const meta = buildWireRecord([
      ["status", "stft_ready"],
      ["db_values", makeBinarySliceWire(0, payloadBytes.byteLength)],
    ]);
    const encoded = encodeEarbFrame(
      FRAME_KIND_STFT_TILE,
      FLAG_FINAL_CHUNK | FLAG_LITTLE_ENDIAN_F32 | FLAG_BINARY_ENVELOPE,
      4294967301,
      meta,
      [payloadBytes],
    );
    const header = decodeEarbHeader(encoded.subarray(0, EARB_HEADER_SIZE));
    expect(header.version).toBe(EARB_VERSION);
    expect(header.kind).toBe(FRAME_KIND_STFT_TILE);
    expect(header.jobId).toBe(4294967301);

    const decoder = new EarbFrameDecoder();
    const collected = [];
    for (let i = 0; i < encoded.byteLength; i += 3) {
      const part = encoded.subarray(i, Math.min(i + 3, encoded.byteLength));
      collected.push(...decoder.push(part));
    }
    expect(collected).toHaveLength(1);
    const decoded = collected[0];
    expect(decoded.meta["status"]).toBe("stft_ready");
    const slice = parseBinarySlice(decoded.meta["db_values"], "db_values");
    const exactBuf = extractSliceArrayBuffer(decoded.binaryPayload, slice);
    expect(exactBuf.byteLength).toBe(16);
    const values = extractSliceFloat32(decoded.binaryPayload, slice);
    expect(values[0]).toBeCloseTo(0.25);
    expect(values[1]).toBeCloseTo(-0.5);
    expect(Number.isNaN(values[2])).toBe(true);
    expect(values[3]).toBeCloseTo(1.5);
  });

  test("rejects invalid magic header and unsupported version", () => {
    const valid = encodeEarbFrame(
      FRAME_KIND_COMMAND,
      FLAG_FINAL_CHUNK | FLAG_BINARY_ENVELOPE,
      1,
      buildWireRecord([["op", "shutdown"]]),
    );
    const badMagic = new Uint8Array(valid);
    badMagic[0] = 0x58;
    expect(() => decodeEarbHeader(badMagic)).toThrow(
      "Invalid EARB frame magic",
    );
    const badVersion = new Uint8Array(valid);
    badVersion[4] = 9;
    expect(() => decodeEarbHeader(badVersion)).toThrow("Unsupported EARB");
  });
});

describe("RustEngineClient lifecycle and resilience", () => {
  let tempDir = "";
  let scriptPath = "";
  let mockBin = "";
  const originalDisable = process.env.EAR_ENGINE_DISABLE;
  const originalBin = process.env.EAR_ENGINE_BIN;

  beforeAll(() => {
    const created = createTempExecutableMock();
    tempDir = created.dir;
    mockBin = created.binPath;
    scriptPath = path.join(tempDir, "mock-sidecar.cjs");
  });

  afterAll(() => {
    if (tempDir) {
      fs.rmSync(tempDir, { recursive: true, force: true });
    }
  });

  afterEach(async () => {
    await disposeRustEngineClient();
    if (originalDisable === undefined) {
      delete process.env.EAR_ENGINE_DISABLE;
    } else {
      process.env.EAR_ENGINE_DISABLE = originalDisable;
    }
    if (originalBin === undefined) {
      delete process.env.EAR_ENGINE_BIN;
    } else {
      process.env.EAR_ENGINE_BIN = originalBin;
    }
  });

  test("reuses a single persistent child process and round-trips raw LE f32 payloads", async () => {
    delete process.env.EAR_ENGINE_DISABLE;
    const client = makeClient(scriptPath);
    try {
      const input = new Float32Array([1.25, -2.5, 3.75, 0]);
      const first = await client.request(buildWireRecord([["op", "echo"]]), [
        float32ToLeBytes(input),
      ]);
      const firstPid = client.getPid();
      expect(firstPid).toBeGreaterThan(0);
      const second = await client.request(buildWireRecord([["op", "echo"]]), [
        float32ToLeBytes(input),
      ]);
      expect(client.getPid()).toBe(firstPid);
      const out = extractSliceFloat32(
        second.binaryPayload,
        parseBinarySlice(second.meta["echo"], "echo"),
      );
      expect(Array.from(out)).toEqual(Array.from(input));
      expect(first.meta["pid"]).toBe(second.meta["pid"]);
    } finally {
      await client.dispose();
    }
    expect(client.getPid()).toBeNull();
  });

  test("respects EAR_ENGINE_DISABLE=1 for binary discovery and requests", async () => {
    process.env.EAR_ENGINE_DISABLE = "1";
    expect(discoverRustEngineBinary()).toBeNull();
    const client = makeClient(scriptPath);
    expect(client.isAvailable()).toBe(false);
    await expect(
      client.request(buildWireRecord([["op", "echo"]])),
    ).rejects.toBeInstanceOf(RustEngineUnavailableError);
    await client.dispose();
  });

  test("cancels in-flight jobs cooperatively without killing the sidecar", async () => {
    delete process.env.EAR_ENGINE_DISABLE;
    const client = makeClient(scriptPath, { cancelPollMs: 5 });
    try {
      let cancelled = false;
      const slow = client.request(
        buildWireRecord([
          ["op", "slow_echo"],
          ["delay_ms", 250],
        ]),
        [],
        () => cancelled,
      );
      setTimeout(() => {
        cancelled = true;
      }, 20);
      await expect(slow).rejects.toBeInstanceOf(RustEngineCancelledError);
      const pidBefore = client.getPid();
      const followUp = await client.request(buildWireRecord([["op", "echo"]]));
      expect(followUp.meta["status"]).toBe("ok");
      expect(client.getPid()).toBe(pidBefore);
    } finally {
      await client.dispose();
    }
  });

  test("auto-respawns cleanly after SIGKILL crash injection", async () => {
    delete process.env.EAR_ENGINE_DISABLE;
    const client = makeClient(scriptPath);
    try {
      await client.request(buildWireRecord([["op", "echo"]]));
      const firstPid = client.getPid();
      expect(firstPid).toBeGreaterThan(0);

      const inFlight = client.request(
        buildWireRecord([
          ["op", "slow_echo"],
          ["delay_ms", 500],
        ]),
      );
      process.kill(firstPid as number, "SIGKILL");
      await expect(inFlight).rejects.toBeInstanceOf(RustEngineRequestError);

      const recovered = await client.request(buildWireRecord([["op", "echo"]]));
      const secondPid = client.getPid();
      expect(recovered.meta["status"]).toBe("ok");
      expect(secondPid).toBeGreaterThan(0);
      expect(secondPid).not.toBe(firstPid);
    } finally {
      await client.dispose();
    }
  });

  test("trips the crash-loop circuit breaker after repeated crashes", async () => {
    delete process.env.EAR_ENGINE_DISABLE;
    const client = makeClient(scriptPath, {
      maxCrashesInWindow: 2,
      crashWindowMs: 5000,
      circuitBreakerCooldownMs: 5000,
    });
    try {
      await expect(
        client.request(buildWireRecord([["op", "crash_now"]])),
      ).rejects.toBeInstanceOf(RustEngineRequestError);
      await expect(
        client.request(buildWireRecord([["op", "crash_now"]])),
      ).rejects.toBeInstanceOf(RustEngineRequestError);
      expect(client.isCircuitOpen()).toBe(true);
      await expect(
        client.request(buildWireRecord([["op", "echo"]])),
      ).rejects.toBeInstanceOf(RustEngineUnavailableError);
    } finally {
      await client.dispose();
    }
  });

  test("switches stftHost and sequenceFeatureHost to Rust primary via EAR_ENGINE_BIN", async () => {
    delete process.env.EAR_ENGINE_DISABLE;
    process.env.EAR_ENGINE_BIN = mockBin;
    const pcm = new Float32Array(256);
    const stft = await analyzeStftInHost(pcm, 16000, {
      windowSize: 64,
      windowType: "hann",
      hopSize: 32,
      minTime: 0,
      maxTime: 0.01,
      minFrequency: 0,
      maxFrequency: 8000,
    });
    expect(stft).not.toBeNull();
    expect(stft?.frameCount).toBe(2);
    expect(stft?.binCount).toBe(2);
    expect(Array.from(new Float32Array(stft?.dbValues as ArrayBuffer))).toEqual(
      [-6, 0, -12, -3],
    );

    const seq = await analyzeSequenceFeaturesInHost(pcm, 16000, 0.01);
    expect(seq).not.toBeNull();
    expect(seq?.sampleRate).toBe(16000);
    expect(new Float32Array(seq?.f0Hz as ArrayBuffer)[0]).toBeCloseTo(440);
  });

  test("keeps event loop alive across await dispose() in a standalone Node process", () => {
    const outDir = path.join(tempDir, "compiled-dispose-check");
    const tscBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsc");
    const build = childProcess.spawnSync(
      tscBin,
      [
        "--module",
        "commonjs",
        "--target",
        "es2020",
        "--esModuleInterop",
        "--outDir",
        outDir,
        path.resolve(__dirname, "rustEngineClient.ts"),
      ],
      { encoding: "utf8" },
    );
    expect(build.status).toBe(0);
    const clientMod = path.join(outDir, "rustEngineClient.js");
    const probeScript = [
      `const { getDefaultRustEngineClient, disposeRustEngineClient, buildWireRecord } = require(${JSON.stringify(clientMod)});`,
      "(async () => {",
      "  await getDefaultRustEngineClient().request(buildWireRecord([['op', 'echo']]));",
      "  await disposeRustEngineClient();",
      "  console.log('AFTER_DISPOSE_SENTINEL');",
      "})().catch((err) => { console.error(err); process.exit(1); });",
    ].join("\n");
    const probeEnv: NodeJS.ProcessEnv = { ...process.env };
    probeEnv["EAR_ENGINE_BIN"] = mockBin;
    probeEnv["EAR_ENGINE_DISABLE"] = "0";
    const run = childProcess.spawnSync(process.execPath, ["-e", probeScript], {
      env: probeEnv,
      encoding: "utf8",
      timeout: 10000,
    });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("AFTER_DISPOSE_SENTINEL");
  });
});
