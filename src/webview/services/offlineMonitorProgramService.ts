/**
 * Offline FOA monitor program renderer for the v0.7.0 analysis panes.
 *
 * The decoded 4-channel source is never rewritten. When the FOA monitor is on,
 * this provider renders exactly one full-length stereo pair through the shared
 * {@link FoaMonitorGraph} topology (the same graph live playback builds) and
 * hands the two channels to every analysis service that asks for the same
 * program. Loudness, sequence features, the inline pane and the fullscreen pane
 * therefore read one render instead of each building its own.
 *
 * Contract:
 *
 * - **One render per effective program.** The cache key contains the program
 *   (`stereo` / `binaural`), the decoded order, the normalization and — for
 *   binaural only — the head pose. EQ, HPF/LPF, volume, mute, monitor bands and
 *   hearing protection never enter the key: they shape playback, not the file.
 * - **Fixed 2ch OfflineAudioContext at the source rate, full length.** No FIR
 *   tail is appended and no audible control is applied, so the rendered pair is
 *   the decoded duration sample-for-sample.
 * - **One non-abortable render at a time.** `OfflineAudioContext.startRendering`
 *   cannot be cancelled, so a superseded render keeps running and its result is
 *   discarded; only the latest queued input starts next.
 * - **Immediate invalidation.** Every new effective key bumps `revision` and
 *   settles the previous waiters as `cancelled` right away, so panes can drop
 *   stale numbers before the new render exists.
 * - **Pose is debounced.** Continuous yaw/pitch changes (a drag) wait
 *   {@link OFFLINE_MONITOR_POSE_DEBOUNCE_MS} before a render starts.
 */
import Service from "../service";
import { materializeAudioBuffer } from "../utils/decodedAudioBuffer";
import {
  FOA_MONITOR_CHANNEL_COUNT,
  readonlyFoaMonitorSettings,
  type FoaMonitorSettings,
  type OfflineMonitorProgram,
} from "../types/foaMonitor";
import {
  FoaMonitorGraph,
  connectFoaStereoOutput,
  type FoaOmnitoneFactory,
} from "../utils/foaRenderGraph";

/** Debounce for continuous binaural pose changes. */
export const OFFLINE_MONITOR_POSE_DEBOUNCE_MS = 250;

/** Provider event: a newer effective key replaced every earlier request. */
export const OFFLINE_MONITOR_INVALIDATED = "offline-monitor-render-invalidated";

/** Label used when the analysis runs on the decoded channels (monitor off). */
export const SOURCE_ANALYSIS_LABEL = "Source";

/** Detail of {@link OFFLINE_MONITOR_INVALIDATED}. */
export interface OfflineMonitorInvalidatedDetail {
  readonly revision: number;
}

/** Creates the render context; injectable so tests need no real Web Audio. */
export type OfflineRenderContextFactory = (
  numberOfChannels: number,
  length: number,
  sampleRate: number,
) => OfflineAudioContext;

export interface OfflineMonitorRenderEnvironment {
  /** Render context factory. Default: `new OfflineAudioContext(...)`. */
  readonly createContext?: OfflineRenderContextFactory;
  /** Omnitone factory; omit to disable binaural renders. */
  readonly createOmnitone?: FoaOmnitoneFactory;
  /** Pose debounce in milliseconds. Default {@link OFFLINE_MONITOR_POSE_DEBOUNCE_MS}. */
  readonly poseDebounceMs?: number;
}

/** One completed render; both channels are private copies. */
export interface OfflineMonitorRender {
  readonly program: OfflineMonitorProgram;
  readonly settings: Readonly<FoaMonitorSettings>;
  readonly key: string;
  /** Provider revision the render was produced for. */
  readonly revision: number;
  readonly sampleRate: number;
  readonly length: number;
  readonly left: Float32Array;
  readonly right: Float32Array;
}

export type OfflineMonitorRenderResult =
  | { readonly status: "ready"; readonly render: OfflineMonitorRender }
  | {
      readonly status: "unavailable";
      readonly reason: string;
      readonly revision: number;
    }
  | { readonly status: "cancelled"; readonly revision: number };

/** Minimal surface analysis services consume; stubbed in unit tests. */
export interface OfflineMonitorRenderProvider {
  readonly revision: number;
  request(
    program: OfflineMonitorProgram,
    settings: Readonly<FoaMonitorSettings>,
  ): Promise<OfflineMonitorRenderResult>;
  /**
   * Drop queued work without touching the render already in flight.
   *
   * `OfflineAudioContext.startRendering` cannot be aborted, so the running pass
   * finishes into nothing; its waiters were already settled as cancelled and the
   * revision bump makes any late result stale.
   */
  cancelQueued?(): void;
}

/** Thrown when the requested FOA program cannot be rendered at all. */
export class OfflineMonitorUnavailableError extends Error {
  public constructor(public readonly reason: string) {
    super(reason);
    this.name = "OfflineMonitorUnavailableError";
  }
}

/** Thrown when a newer effective key superseded the request. */
export class OfflineMonitorCancelledError extends Error {
  public constructor() {
    super("Offline FOA render superseded");
    this.name = "OfflineMonitorCancelledError";
  }
}

/** `FOA binaural renderer unavailable` reason shared by every consumer. */
export const BINAURAL_UNAVAILABLE_REASON = "Binaural FOA renderer unavailable";

function createDefaultContext(
  numberOfChannels: number,
  length: number,
  sampleRate: number,
): OfflineAudioContext {
  return new OfflineAudioContext(numberOfChannels, length, sampleRate);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) {
    return error.message;
  }
  return String(error);
}

/** Effective cache key: program + layout, plus pose for binaural only. */
export function monitorRenderKey(
  program: OfflineMonitorProgram,
  settings: Readonly<FoaMonitorSettings>,
): string {
  const layout = `${program}|${settings.order}|${settings.normalization}`;
  if (program !== "binaural") {
    return layout;
  }
  return `${layout}|yaw=${settings.yawDeg}|pitch=${settings.pitchDeg}`;
}

function formatAngle(deg: number): string {
  return Number.isInteger(deg) ? String(deg) : deg.toFixed(1);
}

/**
 * Program the analysis must render, or `null` for the decoded source.
 *
 * `off` is the only state that analyses decode channels; both monitor programs
 * (including one whose renderer later fails) read a rendered L/R pair.
 */
export function activeMonitorProgram(
  settings: Readonly<FoaMonitorSettings> | null | undefined,
): OfflineMonitorProgram | null {
  if (!settings || settings.mode === "off") {
    return null;
  }
  return settings.mode;
}

/**
 * Human label for the current analysis source, including the binaural pose.
 *
 * Both the inline and the fullscreen pane render this string, so the label is
 * derived from settings alone instead of from whichever render arrived last.
 */
export function foaAnalysisLabel(
  settings: Readonly<FoaMonitorSettings> | null,
): string {
  if (!settings || settings.mode === "off") {
    return SOURCE_ANALYSIS_LABEL;
  }
  const layout = `${settings.order} · ${settings.normalization}`;
  if (settings.mode === "stereo") {
    return `FOA stereo render · ${layout}`;
  }
  return (
    `FOA binaural render · ${layout}` +
    ` · yaw ${formatAngle(settings.yawDeg)}°` +
    ` · pitch ${formatAngle(settings.pitchDeg)}°`
  );
}

/**
 * Settings source the analysis services read the monitor state from.
 *
 * `PlayerSettingsService` satisfies this structurally: it is an `EventTarget`
 * and exposes a frozen `foaMonitorSettings` getter.
 */
export interface FoaMonitorSettingsSource extends EventTarget {
  readonly foaMonitorSettings: Readonly<FoaMonitorSettings>;
}

interface QueuedRender {
  readonly key: string;
  readonly program: OfflineMonitorProgram;
  readonly settings: Readonly<FoaMonitorSettings>;
  readonly revision: number;
  readonly poseOnly: boolean;
  settled: boolean;
  readonly waiters: Array<(result: OfflineMonitorRenderResult) => void>;
}

/**
 * `revision` of one request, plus how long a pose-only request may still wait.
 *
 * A queued pose render keeps its own deadline (`readyAt`), so a running render
 * that finishes early cannot start it before the 250 ms debounce elapsed.
 */
interface PendingPose {
  readonly request: QueuedRender;
  readonly readyAt: number;
}

function cancelledResult(revision: number): OfflineMonitorRenderResult {
  return { status: "cancelled", revision };
}

function unavailableResult(
  reason: string,
  revision: number,
): OfflineMonitorRenderResult {
  return { status: "unavailable", reason, revision };
}

export default class OfflineMonitorProgramService
  extends Service
  implements OfflineMonitorRenderProvider
{
  private readonly _audioBuffer: AudioBuffer;
  private readonly _createContext: OfflineRenderContextFactory;
  private readonly _createOmnitone?: FoaOmnitoneFactory;
  private readonly _poseDebounceMs: number;

  private _revision = 0;
  private _cache: OfflineMonitorRender | null = null;
  private _active: QueuedRender | null = null;
  private _queued: PendingPose | null = null;
  private _timer: ReturnType<typeof setTimeout> | null = null;
  /**
   * Program of the last accepted request.
   *
   * `off` must not leave a binaural pose queued: while the monitor is off there
   * is nothing to render, so queued FOA work is dropped and the next ON is a
   * fresh program change rather than a pose-only debounce.
   */
  private _lastMode: OfflineMonitorProgram | "off" | null = null;
  private _lastRequest: {
    program: OfflineMonitorProgram;
    settings: Readonly<FoaMonitorSettings>;
  } | null = null;

  public constructor(
    audioBuffer: AudioBuffer,
    environment: OfflineMonitorRenderEnvironment = {},
  ) {
    super();
    this._audioBuffer = audioBuffer;
    this._createContext = environment.createContext ?? createDefaultContext;
    this._createOmnitone = environment.createOmnitone;
    this._poseDebounceMs =
      environment.poseDebounceMs ?? OFFLINE_MONITOR_POSE_DEBOUNCE_MS;
  }

  /** Monotonic revision; bumped by every new effective key. */
  public get revision(): number {
    return this._revision;
  }

  /** `true` when the decoded source is exactly the 4 channels the monitor needs. */
  public get isApplicable(): boolean {
    return this._audioBuffer.numberOfChannels === FOA_MONITOR_CHANNEL_COUNT;
  }

  /** Render already produced for the current key, if any. */
  public get cached(): OfflineMonitorRender | null {
    return this._cache;
  }

  /** `true` while one non-abortable render is running. */
  public get isRendering(): boolean {
    return this._active !== null;
  }

  /** Cached render for this exact key, without starting work. */
  public getCached(
    program: OfflineMonitorProgram,
    settings: Readonly<FoaMonitorSettings>,
  ): OfflineMonitorRender | null {
    const key = monitorRenderKey(program, settings);
    return this._cache?.key === key ? this._cache : null;
  }

  /** Request the render for one program; shares cache, pending work and queue. */
  public request(
    program: OfflineMonitorProgram,
    settings: Readonly<FoaMonitorSettings>,
  ): Promise<OfflineMonitorRenderResult> {
    if (this._isDisposed) {
      return Promise.resolve(cancelledResult(this._revision));
    }
    if (!this.isApplicable) {
      return Promise.resolve(
        unavailableResult(
          `FOA monitor needs ${FOA_MONITOR_CHANNEL_COUNT} channels; ` +
            `decoded source has ${this._audioBuffer.numberOfChannels}.`,
          this._revision,
        ),
      );
    }

    const snapshot = readonlyFoaMonitorSettings({ ...settings });
    const key = monitorRenderKey(program, snapshot);

    if (this._cache?.key === key) {
      this._lastMode = program;
      return Promise.resolve({ status: "ready", render: this._cache });
    }
    const joinable = this._joinable(key);
    if (joinable) {
      this._lastMode = program;
      return new Promise((resolve) => joinable.waiters.push(resolve));
    }

    const poseOnly = this._isPoseOnly(program, snapshot);
    this._invalidate();

    const request: QueuedRender = {
      key,
      program,
      settings: snapshot,
      revision: this._revision,
      poseOnly,
      settled: false,
      waiters: [],
    };
    const promise = new Promise<OfflineMonitorRenderResult>((resolve) => {
      request.waiters.push(resolve);
    });
    this._lastMode = program;
    this._lastRequest = { program, settings: snapshot };

    if (this._active) {
      // A non-abortable render is running. Keep only the latest input, but keep
      // its pose deadline: if the running pass finishes before the debounce
      // elapsed, the queued pose must still wait the remainder.
      this._queued = {
        request,
        readyAt: poseOnly ? Date.now() + Math.max(0, this._poseDebounceMs) : 0,
      };
    } else if (poseOnly && this._poseDebounceMs > 0) {
      this._queued = {
        request,
        readyAt: Date.now() + this._poseDebounceMs,
      };
      this._armTimer();
    } else {
      void this._run(request);
    }
    return promise;
  }

  /**
   * Drop FOA work (used when the monitor goes off).
   *
   * Uses the normal invalidation path, so the revision advances and both the
   * queued and the *active* waiters settle as cancelled immediately — a caller
   * must not stay pending just because `startRendering` cannot be aborted. The
   * native pass keeps running to its normal finish; because its revision is now
   * stale, its output never repopulates the cache, and a new On request for the
   * same key queues a fresh pass behind it instead of joining stale work.
   *
   * Idempotent: LoudnessService and SequenceFeatureService both announce the
   * same Off transition, so only the first call does the work.
   */
  public cancelQueued(): boolean {
    if (this._isDisposed || this._lastMode === "off") {
      return false;
    }
    this._lastMode = "off";
    this._lastRequest = null;
    this._invalidate();
    return true;
  }

  public override dispose(): void {
    if (this._isDisposed) {
      return;
    }
    const revision = (this._revision += 1);
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const queued = this._queued;
    this._queued = null;
    if (queued) {
      this._settle(queued.request, cancelledResult(revision));
    }
    const active = this._active;
    if (active) {
      this._settle(active, cancelledResult(revision));
    }
    this._cache = null;
    this._lastRequest = null;
    this._lastMode = null;
    super.dispose();
  }

  private _joinable(key: string): QueuedRender | null {
    const active = this._active;
    if (active && !active.settled && active.key === key) {
      return active;
    }
    const queued = this._queued?.request;
    if (queued && !queued.settled && queued.key === key) {
      return queued;
    }
    return null;
  }

  /** Arm (or re-arm) the debounce timer for the queued pose render. */
  private _armTimer(): void {
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const queued = this._queued;
    if (!queued) {
      return;
    }
    const delay = Math.max(0, queued.readyAt - Date.now());
    this._timer = setTimeout(() => {
      this._timer = null;
      const next = this._queued;
      this._queued = null;
      if (next && !this._isDisposed && !next.request.settled) {
        void this._run(next.request);
      }
    }, delay);
  }

  /**
   * Start the queued render once its deadline passed (or immediately for a
   * non-pose change), keeping the latest-only queue.
   */
  private _startQueuedIfReady(): void {
    const queued = this._queued;
    if (!queued || this._isDisposed || queued.request.settled) {
      return;
    }
    const remaining = queued.readyAt - Date.now();
    if (remaining > 0) {
      // The running pass finished early; honour the debounce remainder instead
      // of starting the pose render immediately.
      this._armTimer();
      return;
    }
    this._queued = null;
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    void this._run(queued.request);
  }

  /** Pose-only means no layout/program change, so the 250 ms debounce applies. */
  private _isPoseOnly(
    program: OfflineMonitorProgram,
    settings: Readonly<FoaMonitorSettings>,
  ): boolean {
    const previous = this._lastRequest;
    if (!previous || program !== "binaural") {
      return false;
    }
    if (previous.program !== program) {
      return false;
    }
    const before = previous.settings;
    return (
      before.order === settings.order &&
      before.normalization === settings.normalization &&
      (before.yawDeg !== settings.yawDeg ||
        before.pitchDeg !== settings.pitchDeg)
    );
  }

  /** Supersede everything: bump revision, settle waiters, drop the cache. */
  private _invalidate(): void {
    this._revision += 1;
    if (this._timer !== null) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    const queued = this._queued;
    this._queued = null;
    if (queued) {
      this._settle(queued.request, cancelledResult(this._revision));
    }
    // The running render cannot be aborted; settle its waiters now and throw
    // the eventual output away.
    if (this._active) {
      this._settle(this._active, cancelledResult(this._revision));
    }
    this._cache = null;
    this.dispatchEvent(
      new CustomEvent<OfflineMonitorInvalidatedDetail>(
        OFFLINE_MONITOR_INVALIDATED,
        { detail: { revision: this._revision } },
      ),
    );
  }

  private _settle(
    request: QueuedRender,
    result: OfflineMonitorRenderResult,
  ): void {
    if (request.settled) {
      return;
    }
    request.settled = true;
    const waiters = request.waiters.splice(0, request.waiters.length);
    for (const waiter of waiters) {
      waiter(result);
    }
  }

  private async _run(request: QueuedRender): Promise<void> {
    this._active = request;
    let result: OfflineMonitorRenderResult;
    try {
      result = await this._render(request);
    } catch (error) {
      result = unavailableResult(errorMessage(error), request.revision);
    }
    this._active = null;

    if (this._isDisposed) {
      this._settle(request, cancelledResult(this._revision));
      return;
    }
    if (request.revision !== this._revision) {
      // Stale: waiters were already settled when the newer key arrived.
      this._settle(request, cancelledResult(this._revision));
    } else if (result.status === "ready") {
      this._cache = result.render;
      this._settle(request, result);
    } else {
      this._settle(request, result);
    }

    const next = this._queued;
    if (next && !this._isDisposed) {
      // The running render just finished. A queued pose still owes the rest of
      // its debounce, so `_startQueuedIfReady()` may only arm the timer.
      this._startQueuedIfReady();
    }
  }

  private async _render(
    request: QueuedRender,
  ): Promise<OfflineMonitorRenderResult> {
    const buffer = this._audioBuffer;
    const length = buffer.length;
    const sampleRate = buffer.sampleRate;
    if (length <= 0) {
      return unavailableResult("Decoded source is empty.", request.revision);
    }
    if (request.program === "binaural" && !this._createOmnitone) {
      return unavailableResult(BINAURAL_UNAVAILABLE_REASON, request.revision);
    }

    // Exactly one 2ch context at the source rate, covering the whole file: no
    // FIR tail is appended and no playback control is applied.
    const context = this._createContext(2, length, sampleRate);
    const graph = new FoaMonitorGraph({
      context,
      mode: request.program,
      order: request.settings.order,
      normalization: request.settings.normalization,
      yawDeg: request.settings.yawDeg,
      pitchDeg: request.settings.pitchDeg,
      realtime: false,
      createOmnitone: this._createOmnitone,
    });

    try {
      const source = context.createBufferSource();
      source.buffer = materializeAudioBuffer(context, buffer);
      source.connect(graph.input);
      connectFoaStereoOutput(graph).connect(context.destination);

      if (request.program === "binaural") {
        const prepared = await graph.prepareBinaural();
        if (!prepared) {
          return unavailableResult(
            BINAURAL_UNAVAILABLE_REASON,
            request.revision,
          );
        }
      }

      source.start(0);
      const rendered = await context.startRendering();
      if (rendered.numberOfChannels < 2 || rendered.length !== length) {
        return unavailableResult(
          "Offline FOA render did not produce a full-length stereo pair.",
          request.revision,
        );
      }
      return {
        status: "ready",
        render: {
          program: request.program,
          settings: request.settings,
          key: request.key,
          revision: request.revision,
          sampleRate: rendered.sampleRate,
          length: rendered.length,
          // Private copies: the render buffer is discarded afterwards and the
          // cached pair is handed to analysis code that may slice or transfer.
          left: rendered.getChannelData(0).slice(),
          right: rendered.getChannelData(1).slice(),
        },
      };
    } finally {
      graph.dispose();
    }
  }
}
