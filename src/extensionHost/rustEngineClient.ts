import type * as ChildProcessModule from "child_process";
import {
  EarbFrameDecoder,
  FLAG_CANCELLED,
  FRAME_KIND_COMMAND,
  FRAME_KIND_ERROR,
  FRAME_KIND_PROGRESS,
  REQUEST_FLAGS_BINARY,
  REQUEST_FLAGS_META_ONLY,
  buildWireRecord,
  encodeEarbHeaderAndMeta,
  type DecodedEarbFrame,
} from "./rustEngineProtocol";
import {
  discoverRustEngineBinary,
  isRustEngineDisabled,
  loadNodeRuntime,
} from "./rustEngineRuntime";

export {
  EarbFrameDecoder,
  EARB_HEADER_SIZE,
  EARB_VERSION,
  FLAG_BINARY_ENVELOPE,
  FLAG_CANCELLED,
  FLAG_FINAL_CHUNK,
  FLAG_LITTLE_ENDIAN_F32,
  FRAME_KIND_COMMAND,
  FRAME_KIND_COMPARISON_RESULT,
  FRAME_KIND_ERROR,
  FRAME_KIND_PROGRESS,
  FRAME_KIND_SEQUENCE_PROFILE,
  FRAME_KIND_STFT_TILE,
  buildWireRecord,
  decodeEarbHeader,
  encodeEarbFrame,
  encodeEarbHeaderAndMeta,
  extractSliceArrayBuffer,
  extractSliceFloat32,
  float32ToLeBytes,
  makeBinarySliceWire,
  parseBinarySlice,
  type BinarySliceDescriptor,
  type DecodedEarbFrame,
  type EarbFrameHeader,
} from "./rustEngineProtocol";
export {
  discoverRustEngineBinary,
  isRustEngineDisabled,
  toNonNegativeInt,
} from "./rustEngineRuntime";

const DEFAULT_REQUEST_TIMEOUT_MS = 60000;
const DEFAULT_SHUTDOWN_TIMEOUT_MS = 500;
const DEFAULT_CANCEL_POLL_MS = 15;
const DEFAULT_MAX_CRASHES_IN_WINDOW = 3;
const DEFAULT_CRASH_WINDOW_MS = 10000;
const DEFAULT_CIRCUIT_COOLDOWN_MS = 30000;

interface Unrefable {
  ref?: () => void;
  unref?: () => void;
}

interface PendingJob {
  resolve: (frame: DecodedEarbFrame) => void;
  reject: (err: Error) => void;
  timeoutTimer: ReturnType<typeof setTimeout> | null;
  cancelTimer: ReturnType<typeof setInterval> | null;
}

export interface RustEngineClientOptions {
  binaryPath?: string;
  binaryArgs?: string[];
  requestTimeoutMs?: number;
  shutdownTimeoutMs?: number;
  cancelPollMs?: number;
  maxCrashesInWindow?: number;
  crashWindowMs?: number;
  circuitBreakerCooldownMs?: number;
}

export class RustEngineUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RustEngineUnavailableError";
  }
}

export class RustEngineCancelledError extends Error {
  constructor(message = "Rust engine job cancelled") {
    super(message);
    this.name = "RustEngineCancelledError";
  }
}

export class RustEngineRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "RustEngineRequestError";
  }
}

function asNodeBuffer(bytes: Uint8Array): Buffer {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

function setHandleRefState(target: unknown, referenced: boolean): void {
  const handle = target as Unrefable | null | undefined;
  if (!handle) {
    return;
  }
  if (referenced) {
    handle.ref?.();
  } else {
    handle.unref?.();
  }
}

export class RustEngineClient {
  private readonly _options: RustEngineClientOptions;
  private readonly _decoder = new EarbFrameDecoder();
  private readonly _pending = new Map<number, PendingJob>();
  private readonly _crashTimestamps: number[] = [];
  private _child: ChildProcessModule.ChildProcessWithoutNullStreams | null =
    null;
  private _spawning: Promise<ChildProcessModule.ChildProcessWithoutNullStreams> | null =
    null;
  private _activeBinaryPath: string | null = null;
  private _nextJobId = 1;
  private _circuitOpenUntil = 0;
  private _disposing = false;
  private _exitHookBound = false;
  private readonly _onProcessExit = (): void => {
    const child = this._child;
    if (child && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch {
        return;
      }
    }
  };

  constructor(options: RustEngineClientOptions = {}) {
    this._options = options;
  }

  public getPid(): number | null {
    return this._child?.pid ?? null;
  }

  public isCircuitOpen(): boolean {
    return Date.now() < this._circuitOpenUntil;
  }

  public isAvailable(): boolean {
    if (isRustEngineDisabled() || this.isCircuitOpen()) {
      return false;
    }
    return discoverRustEngineBinary(this._options.binaryPath) !== null;
  }

  public async request(
    meta: Record<string, unknown>,
    binaryChunks: ReadonlyArray<Uint8Array> = [],
    shouldCancel?: () => boolean,
  ): Promise<DecodedEarbFrame> {
    if (shouldCancel?.()) {
      throw new RustEngineCancelledError();
    }
    if (isRustEngineDisabled()) {
      throw new RustEngineUnavailableError(
        "Rust engine disabled via EAR_ENGINE_DISABLE=1",
      );
    }
    if (this.isCircuitOpen()) {
      throw new RustEngineUnavailableError(
        "Rust engine circuit breaker is open after repeated crashes",
      );
    }
    const child = await this.ensureChildProcess();
    if (shouldCancel?.()) {
      throw new RustEngineCancelledError();
    }
    const jobId = this._nextJobId++;
    let binaryByteLen = 0;
    for (let i = 0; i < binaryChunks.length; i++) {
      binaryByteLen += binaryChunks[i].byteLength;
    }
    const flags =
      binaryByteLen > 0 ? REQUEST_FLAGS_BINARY : REQUEST_FLAGS_META_ONLY;
    const prefix = encodeEarbHeaderAndMeta(
      FRAME_KIND_COMMAND,
      flags,
      jobId,
      meta,
      binaryByteLen,
    );
    return new Promise<DecodedEarbFrame>((resolve, reject) => {
      const pending: PendingJob = {
        resolve,
        reject,
        timeoutTimer: null,
        cancelTimer: null,
      };
      const timeoutMs =
        this._options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
      if (timeoutMs > 0) {
        pending.timeoutTimer = setTimeout(() => {
          this.settlePending(
            jobId,
            null,
            new RustEngineRequestError(
              `Rust engine request ${jobId} timed out after ${timeoutMs}ms`,
            ),
          );
          this.sendCancelJob(jobId);
        }, timeoutMs);
        setHandleRefState(pending.timeoutTimer, false);
      }
      if (shouldCancel) {
        const pollMs = this._options.cancelPollMs ?? DEFAULT_CANCEL_POLL_MS;
        pending.cancelTimer = setInterval(() => {
          if (shouldCancel()) {
            this.settlePending(jobId, null, new RustEngineCancelledError());
            this.sendCancelJob(jobId);
          }
        }, pollMs);
        setHandleRefState(pending.cancelTimer, false);
      }
      this._pending.set(jobId, pending);
      this.syncChildRefState();
      try {
        this.writeFrame(child, prefix, binaryChunks);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        this.settlePending(
          jobId,
          null,
          new RustEngineRequestError(`Failed to write EARB frame: ${message}`),
        );
      }
    });
  }

  public async dispose(): Promise<void> {
    const child = this._child;
    if (!child) {
      return;
    }
    this._disposing = true;
    this.rejectAllPending(
      new RustEngineCancelledError("Rust engine client disposed"),
    );
    const exitPromise = new Promise<void>((resolve) => {
      child.once("close", () => resolve());
    });
    try {
      const shutdownJobId = this._nextJobId++;
      const prefix = encodeEarbHeaderAndMeta(
        FRAME_KIND_COMMAND,
        REQUEST_FLAGS_META_ONLY,
        shutdownJobId,
        buildWireRecord([["op", "shutdown"]]),
        0,
      );
      this.writeFrame(child, prefix, []);
      child.stdin.end();
    } catch {
      this.terminateChild(child, "SIGTERM");
    }
    const shutdownTimeoutMs =
      this._options.shutdownTimeoutMs ?? DEFAULT_SHUTDOWN_TIMEOUT_MS;
    await this.waitForExitOrKill(child, exitPromise, shutdownTimeoutMs);
    this.cleanupChildState(child);
    this._disposing = false;
  }

  private async ensureChildProcess(): Promise<ChildProcessModule.ChildProcessWithoutNullStreams> {
    if (this._spawning) {
      return this._spawning;
    }
    const task = this.spawnOrReuseChildProcess();
    this._spawning = task;
    try {
      return await task;
    } finally {
      if (this._spawning === task) {
        this._spawning = null;
      }
    }
  }

  private async spawnOrReuseChildProcess(): Promise<ChildProcessModule.ChildProcessWithoutNullStreams> {
    const resolvedBin = discoverRustEngineBinary(this._options.binaryPath);
    if (!resolvedBin) {
      throw new RustEngineUnavailableError(
        "Rust ear-engine binary is unavailable",
      );
    }
    if (this._child && this._activeBinaryPath !== resolvedBin) {
      await this.dispose();
    }
    if (this._child && this._child.exitCode === null && !this._child.killed) {
      return this._child;
    }
    const runtime = loadNodeRuntime();
    if (!runtime) {
      throw new RustEngineUnavailableError(
        "Node child_process runtime is unavailable",
      );
    }
    const args = this._options.binaryArgs ?? [];
    const child = runtime.childProcess.spawn(resolvedBin, args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    this._child = child;
    this._activeBinaryPath = resolvedBin;
    this._decoder.reset();
    this.bindExitHook();
    child.stdin.on("error", () => undefined);
    child.stderr.on("data", () => undefined);
    child.stdout.on("data", (chunk: Buffer) => {
      if (this._child === child) {
        this.handleStdoutChunk(chunk);
      }
    });
    child.on("error", (err: NodeJS.ErrnoException) => {
      if (this._child !== child) {
        return;
      }
      this.cleanupChildState(child);
      const isMissing = err.code === "ENOENT" || err.code === "EACCES";
      const wrapped = isMissing
        ? new RustEngineUnavailableError(
            `Unable to spawn ear-engine: ${err.message}`,
          )
        : new RustEngineRequestError(
            `ear-engine process error: ${err.message}`,
          );
      if (!isMissing && !this._disposing) {
        this.recordCrash();
      }
      this.rejectAllPending(wrapped);
    });
    child.on("close", (code, signal) => {
      if (this._child !== child) {
        return;
      }
      this.cleanupChildState(child);
      if (this._disposing) {
        return;
      }
      this.recordCrash();
      this.rejectAllPending(
        new RustEngineRequestError(
          `ear-engine exited unexpectedly (code=${String(code)}, signal=${String(signal)})`,
        ),
      );
    });
    this.syncChildRefState();
    return child;
  }

  private handleStdoutChunk(chunk: Buffer): void {
    const bytes = new Uint8Array(
      chunk.buffer,
      chunk.byteOffset,
      chunk.byteLength,
    );
    let frames: DecodedEarbFrame[];
    try {
      frames = this._decoder.push(bytes);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const child = this._child;
      if (child) {
        this.terminateChild(child, "SIGTERM");
        this.cleanupChildState(child);
      }
      this.recordCrash();
      this.rejectAllPending(
        new RustEngineRequestError(`EARB stream decode failure: ${message}`),
      );
      return;
    }
    for (let i = 0; i < frames.length; i++) {
      this.dispatchFrame(frames[i]);
    }
  }

  private dispatchFrame(frame: DecodedEarbFrame): void {
    if (frame.header.kind === FRAME_KIND_PROGRESS) {
      return;
    }
    const jobId = frame.header.jobId;
    if (!this._pending.has(jobId)) {
      return;
    }
    this._crashTimestamps.length = 0;
    const status = frame.meta["status"];
    if (status === "cancelled" || (frame.header.flags & FLAG_CANCELLED) !== 0) {
      this.settlePending(jobId, null, new RustEngineCancelledError());
      return;
    }
    if (status === "error" || frame.header.kind === FRAME_KIND_ERROR) {
      const message =
        typeof frame.meta["message"] === "string"
          ? frame.meta["message"]
          : "Rust engine returned an error";
      this.settlePending(jobId, null, new RustEngineRequestError(message));
      return;
    }
    this.settlePending(jobId, frame, null);
  }

  private sendCancelJob(targetJobId: number): void {
    const child = this._child;
    if (!child || child.killed || child.stdin.destroyed) {
      return;
    }
    try {
      const cancelJobId = this._nextJobId++;
      const prefix = encodeEarbHeaderAndMeta(
        FRAME_KIND_COMMAND,
        REQUEST_FLAGS_META_ONLY,
        cancelJobId,
        buildWireRecord([
          ["op", "cancel_job"],
          ["target_job_id", targetJobId],
        ]),
        0,
      );
      this.writeFrame(child, prefix, []);
    } catch {
      return;
    }
  }

  private writeFrame(
    child: ChildProcessModule.ChildProcessWithoutNullStreams,
    prefix: Uint8Array,
    binaryChunks: ReadonlyArray<Uint8Array>,
  ): void {
    child.stdin.cork();
    try {
      child.stdin.write(asNodeBuffer(prefix));
      for (let i = 0; i < binaryChunks.length; i++) {
        if (binaryChunks[i].byteLength > 0) {
          child.stdin.write(asNodeBuffer(binaryChunks[i]));
        }
      }
    } finally {
      child.stdin.uncork();
    }
  }

  private settlePending(
    jobId: number,
    frame: DecodedEarbFrame | null,
    error: Error | null,
  ): void {
    const pending = this._pending.get(jobId);
    if (!pending) {
      return;
    }
    this._pending.delete(jobId);
    if (pending.timeoutTimer !== null) {
      clearTimeout(pending.timeoutTimer);
    }
    if (pending.cancelTimer !== null) {
      clearInterval(pending.cancelTimer);
    }
    this.syncChildRefState();
    if (error) {
      pending.reject(error);
    } else if (frame) {
      pending.resolve(frame);
    }
  }

  private rejectAllPending(error: Error): void {
    const jobIds = Array.from(this._pending.keys());
    for (let i = 0; i < jobIds.length; i++) {
      this.settlePending(jobIds[i], null, error);
    }
  }

  private recordCrash(): void {
    const now = Date.now();
    const windowMs = this._options.crashWindowMs ?? DEFAULT_CRASH_WINDOW_MS;
    const maxCrashes =
      this._options.maxCrashesInWindow ?? DEFAULT_MAX_CRASHES_IN_WINDOW;
    this._crashTimestamps.push(now);
    while (
      this._crashTimestamps.length > 0 &&
      now - this._crashTimestamps[0] > windowMs
    ) {
      this._crashTimestamps.shift();
    }
    if (this._crashTimestamps.length >= maxCrashes) {
      const cooldownMs =
        this._options.circuitBreakerCooldownMs ?? DEFAULT_CIRCUIT_COOLDOWN_MS;
      this._circuitOpenUntil = now + cooldownMs;
      this._crashTimestamps.length = 0;
    }
  }

  private async waitForExitOrKill(
    child: ChildProcessModule.ChildProcessWithoutNullStreams,
    exitPromise: Promise<void>,
    timeoutMs: number,
  ): Promise<void> {
    if (child.exitCode !== null || child.signalCode !== null) {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | null = null;
    const timedOut = await Promise.race([
      exitPromise.then(() => false),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(true), timeoutMs);
        setHandleRefState(timer, false);
      }),
    ]);
    if (timer !== null) {
      clearTimeout(timer);
    }
    if (timedOut && child.exitCode === null && child.signalCode === null) {
      this.terminateChild(child, "SIGTERM");
      let killTimer: ReturnType<typeof setTimeout> | null = null;
      await Promise.race([
        exitPromise,
        new Promise<void>((resolve) => {
          killTimer = setTimeout(() => {
            this.terminateChild(child, "SIGKILL");
            resolve();
          }, 100);
          setHandleRefState(killTimer, false);
        }),
      ]);
      if (killTimer !== null) {
        clearTimeout(killTimer);
      }
    }
  }

  private terminateChild(
    child: ChildProcessModule.ChildProcessWithoutNullStreams,
    signal: NodeJS.Signals,
  ): void {
    try {
      if (!child.killed) {
        child.kill(signal);
      }
    } catch {
      return;
    }
  }

  private cleanupChildState(
    child: ChildProcessModule.ChildProcessWithoutNullStreams,
  ): void {
    if (this._child === child) {
      this._child = null;
      this._activeBinaryPath = null;
      this._decoder.reset();
    }
    this.unbindExitHook();
  }

  private syncChildRefState(): void {
    const child = this._child;
    if (!child) {
      return;
    }
    const active = this._pending.size > 0;
    setHandleRefState(child, active);
    setHandleRefState(child.stdin, active);
    setHandleRefState(child.stdout, active);
    setHandleRefState(child.stderr, active);
  }

  private bindExitHook(): void {
    if (this._exitHookBound || typeof process === "undefined") {
      return;
    }
    process.once("exit", this._onProcessExit);
    this._exitHookBound = true;
  }

  private unbindExitHook(): void {
    if (!this._exitHookBound || typeof process === "undefined") {
      return;
    }
    process.removeListener("exit", this._onProcessExit);
    this._exitHookBound = false;
  }
}

let defaultClient: RustEngineClient | null = null;

export function getDefaultRustEngineClient(): RustEngineClient {
  if (!defaultClient) {
    defaultClient = new RustEngineClient();
  }
  return defaultClient;
}

export function getRustEnginePid(): number | null {
  return defaultClient?.getPid() ?? null;
}

export async function disposeRustEngineClient(): Promise<void> {
  const client = defaultClient;
  defaultClient = null;
  if (client) {
    await client.dispose();
  }
}
