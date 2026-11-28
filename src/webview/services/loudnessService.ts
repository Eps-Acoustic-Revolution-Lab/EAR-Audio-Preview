import {
  LoudnessWorkletNode,
  type LoudnessMeasurements,
  type LoudnessSnapshot,
} from "loudness-worklet";
import {
  ensureEbur128Loaded,
  ebur128TruePeakMono,
  ebur128TruePeakStereo,
} from "../utils/ebur128Loader";
import { loadLoudnessWorkletModule } from "../utils/loudnessWorkletLoader";
import Service from "../service";
import { EventType } from "../events";
import {
  activeMonitorProgram,
  foaAnalysisLabel,
  monitorRenderKey,
  OfflineMonitorCancelledError,
  OfflineMonitorUnavailableError,
  SOURCE_ANALYSIS_LABEL,
  type FoaMonitorSettingsSource,
  type OfflineMonitorRender,
  type OfflineMonitorRenderProvider,
} from "./offlineMonitorProgramService";

export interface LoudnessProfile {
  timeSec: Float32Array;
  momentaryLufs: Float32Array;
  shortTermLufs: Float32Array;
  truePeakDbTp: Float32Array;
  integratedLufs: number;
  loudnessRangeLu: number;
  maxTruePeakDbTp: number;
  plrLu: number;
}

export interface TruePeakWindowResult {
  l: number;
  r: number;
  max: number;
}

/**
 * Optional FOA monitor wiring for the whole-file profile.
 *
 * Without it the service keeps its historical behaviour: the worklet reads the
 * decoded buffer exactly as stored and the file true peak selects decoded
 * channels 0/1. With it, and only while the monitor is on, LUFS-M/S/I, LRA, PLR
 * and file dBTP all come from the one shared rendered L/R pair.
 */
export interface LoudnessAnalysisContext {
  readonly provider: OfflineMonitorRenderProvider;
  readonly settings: FoaMonitorSettingsSource;
  /** Builds the 2-channel buffer the worklet pass reads (injectable for tests). */
  readonly createStereoBuffer?: (
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
  ) => AudioBuffer;
  /**
   * Whole-file worklet pass (injectable so tests need no real Web Audio).
   *
   * Defaults to a real `OfflineAudioContext` render of the loudness worklet.
   */
  readonly runWorkletPass?: (
    buffer: AudioBuffer,
    hopSec: number,
  ) => Promise<LoudnessProfile>;
}

/** Dispatched when the analysed source changes; old numbers must be dropped. */
export const LOUDNESS_ANALYSIS_INVALIDATED = "loudness-analysis-invalidated";

/** `detail` of {@link LOUDNESS_ANALYSIS_INVALIDATED}. */
export interface LoudnessAnalysisInvalidatedDetail {
  readonly label: string;
}

const silenceLufs = -70;

function sanitizeLufs(v: number): number {
  if (!Number.isFinite(v) || v <= silenceLufs) {
    return NaN;
  }
  return v;
}

function primaryMeasurement(
  snap: LoudnessSnapshot | undefined,
): LoudnessMeasurements | null {
  if (!snap?.currentMeasurements?.length) {
    return null;
  }
  return snap.currentMeasurements[0];
}

function finiteMax(values: number[]): number {
  const finite = values.filter((v) => Number.isFinite(v));
  return finite.length ? Math.max(...finite) : NaN;
}

function defaultStereoBuffer(
  left: Float32Array,
  right: Float32Array,
  sampleRate: number,
): AudioBuffer {
  // `OfflineAudioContext.createBuffer` works on every Chromium the extension
  // supports; the `AudioBuffer` constructor does not on older VS Code webviews.
  // The context is 1 sample long: it is only a buffer factory here, and the
  // full-length render context is created separately by the worklet pass.
  const length = Math.max(1, left.length);
  const factory = new OfflineAudioContext(2, 1, sampleRate);
  const buffer = factory.createBuffer(2, length, sampleRate);
  buffer.copyToChannel(left, 0);
  buffer.copyToChannel(right, 1);
  return buffer;
}

export function mergeSnapshots(snapshots: LoudnessSnapshot[]): LoudnessProfile {
  const times: number[] = [];
  const momentary: number[] = [];
  const shortTerm: number[] = [];
  const truePeak: number[] = [];
  let previousMaximumTruePeak = Number.NEGATIVE_INFINITY;

  for (const snap of snapshots) {
    const m = primaryMeasurement(snap);
    if (!m) {
      continue;
    }
    times.push(snap.currentTime);
    momentary.push(sanitizeLufs(m.momentaryLoudness));
    shortTerm.push(sanitizeLufs(m.shortTermLoudness));
    const currentMaximumTruePeak = m.maximumTruePeakLevel;
    truePeak.push(
      Number.isFinite(currentMaximumTruePeak) &&
        currentMaximumTruePeak > previousMaximumTruePeak + 1e-6
        ? currentMaximumTruePeak
        : NaN,
    );
    if (
      Number.isFinite(currentMaximumTruePeak) &&
      currentMaximumTruePeak > previousMaximumTruePeak
    ) {
      previousMaximumTruePeak = currentMaximumTruePeak;
    }
  }

  const last = snapshots[snapshots.length - 1];
  const finalM = primaryMeasurement(last);
  const integratedLufs = finalM?.integratedLoudness ?? NaN;
  const loudnessRangeLu = finalM?.loudnessRange ?? NaN;
  const maxTruePeakDbTp = finalM?.maximumTruePeakLevel ?? NaN;
  const plrLu =
    Number.isFinite(integratedLufs) && Number.isFinite(maxTruePeakDbTp)
      ? maxTruePeakDbTp - integratedLufs
      : NaN;

  return {
    timeSec: Float32Array.from(times),
    momentaryLufs: Float32Array.from(momentary),
    shortTermLufs: Float32Array.from(shortTerm),
    truePeakDbTp: Float32Array.from(truePeak),
    integratedLufs,
    loudnessRangeLu,
    maxTruePeakDbTp,
    plrLu,
  };
}

export default class LoudnessService extends Service {
  private _audioBuffer: AudioBuffer;
  private _profileCache: LoudnessProfile | null = null;
  private _profileKey: string | null = null;
  private _profilePromise: Promise<LoudnessProfile> | null = null;
  private _profilePromiseKey: string | null = null;
  /**
   * Monotonic counter of effective-source changes.
   *
   * Cache keys include it so A → B → A cannot let the *old* A job install its
   * result over the newer A job: the old job's revision no longer matches.
   */
  private _sourceRevision = 0;
  /** Last effective key seen, used to skip a restart when samples are unchanged. */
  private _lastEffectiveKey: string | null = null;
  private readonly _monitor?: LoudnessAnalysisContext;
  private readonly _createStereoBuffer: (
    left: Float32Array,
    right: Float32Array,
    sampleRate: number,
  ) => AudioBuffer;
  private readonly _runWorkletPass: (
    buffer: AudioBuffer,
    hopSec: number,
  ) => Promise<LoudnessProfile>;
  private readonly _onMonitorSettingsChanged = () => {
    this._invalidateAnalysis();
  };

  constructor(audioBuffer: AudioBuffer, monitor?: LoudnessAnalysisContext) {
    super();
    this._audioBuffer = audioBuffer;
    this._monitor = monitor;
    this._createStereoBuffer =
      monitor?.createStereoBuffer ?? defaultStereoBuffer;
    this._runWorkletPass =
      monitor?.runWorkletPass ??
      ((buffer, hop) => this._workletProfile(buffer, hop));
    this._lastEffectiveKey = this._effectiveSourceKey();
    monitor?.settings.addEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onMonitorSettingsChanged,
    );
  }

  /** Preload ebur128 WASM (webpack async chunk). Safe to call multiple times. */
  public async ensureReady(): Promise<void> {
    try {
      await ensureEbur128Loaded();
    } catch {
      // True Peak is optional for UI rendering; callers receive NaN fallbacks.
    }
  }

  public get cachedProfile(): LoudnessProfile | null {
    return this._profileCache;
  }

  /** Analysed source label: `Source` or the exact FOA program and pose. */
  public get analysisLabel(): string {
    return foaAnalysisLabel(this._monitorSettings());
  }

  /** `true` while the whole-file profile comes from a rendered L/R pair. */
  public get usesMonitorRender(): boolean {
    return activeMonitorProgram(this._monitorSettings()) !== null;
  }

  /** Whole-file EBU R128 profile via OfflineAudioContext + loudness-worklet. */
  public analyzeFileProfile(hopSec = 0.1): Promise<LoudnessProfile> {
    if (this._isDisposed) {
      return Promise.reject(new OfflineMonitorCancelledError());
    }
    // Both the effective source (program, layout, and — for binaural — pose) and
    // the hop the numbers were measured with belong in the key: the same file
    // at two hops is two different measurements.
    const sourceKey = this._effectiveSourceKey() ?? "source";
    const key = `${sourceKey}@hop=${hopSec}`;
    if (this._profileCache && this._profileKey === key) {
      return Promise.resolve(this._profileCache);
    }
    if (this._profilePromise && this._profilePromiseKey === key) {
      return this._profilePromise;
    }

    const program = activeMonitorProgram(this._monitorSettings());
    const revision = this._sourceRevision;
    const pass = this._runWorkletPass;
    const promise = (
      program === null || !this._monitor
        ? this._runSourceAnalysis(hopSec, pass)
        : this._runMonitorAnalysis(hopSec, pass)
    )
      .then((profile) => {
        // Only the job that still owns this exact key may cache. A→B→A leaves
        // the first A job with an older revision, so it can never overwrite the
        // newer A measurement.
        if (
          !this._isDisposed &&
          this._sourceRevision === revision &&
          this._profileKeyTarget(hopSec) === key
        ) {
          this._profileCache = profile;
          this._profileKey = key;
        }
        return profile;
      })
      .finally(() => {
        if (this._profilePromise === promise) {
          this._profilePromise = null;
          this._profilePromiseKey = null;
        }
      });
    this._profilePromise = promise;
    this._profilePromiseKey = key;
    return promise;
  }

  /** True peak (dBTP) for a window slice — used by waveform hover. */
  public truePeakWindow(
    left: Float32Array,
    right: Float32Array | null,
    sampleRate: number,
  ): TruePeakWindowResult {
    if (left.length < 1) {
      return { l: NaN, r: NaN, max: NaN };
    }
    if (right && right.length === left.length) {
      const lDb = this._safeTruePeakMono(sampleRate, left);
      const rDb = this._safeTruePeakMono(sampleRate, right);
      const linked = this._safeTruePeakStereo(sampleRate, left, right);
      return {
        l: lDb,
        r: rDb,
        max: finiteMax([lDb, rDb, linked]),
      };
    }
    const lDb = this._safeTruePeakMono(sampleRate, left);
    return { l: lDb, r: NaN, max: lDb };
  }

  /**
   * Full-file true peak per channel (InfoTable summary).
   *
   * Always the decoded source channels 0/1: waveform and live helpers keep
   * reading what the caller supplied, never a monitor render.
   */
  public truePeakFile(): TruePeakWindowResult {
    const sr = this._audioBuffer.sampleRate;
    const ch0 = this._audioBuffer.getChannelData(0);
    if (this._audioBuffer.numberOfChannels >= 2) {
      const ch1 = this._audioBuffer.getChannelData(1);
      return this.truePeakWindow(ch0, ch1, sr);
    }
    return this.truePeakWindow(ch0, null, sr);
  }

  /** Per-buffer true peak for live meter (analyser time-domain chunk). */
  public truePeakBuffer(samples: Float32Array, sampleRate: number): number {
    if (samples.length < 1) {
      return NaN;
    }
    return this._safeTruePeakMono(sampleRate, samples);
  }

  public override dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._monitor?.settings.removeEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onMonitorSettingsChanged,
    );
    this._profileCache = null;
    this._profilePromise = null;
    super.dispose();
  }

  private _monitorSettings() {
    return this._monitor?.settings.foaMonitorSettings ?? null;
  }

  /**
   * Key for the analysed samples, or `null` for the decoded source.
   *
   * Off ignores order/normalization and stereo ignores the pose, so changing
   * them while they cannot affect the samples must not invalidate or restart.
   */
  private _effectiveSourceKey(): string | null {
    const settings = this._monitorSettings();
    const program = activeMonitorProgram(settings);
    if (!settings || !program) {
      return null;
    }
    return monitorRenderKey(program, settings);
  }

  /** Key the in-flight job would install if it finished right now. */
  private _profileKeyTarget(hopSec: number): string {
    return `${this._effectiveSourceKey() ?? "source"}@hop=${hopSec}`;
  }

  /** Drop cached/generated results the moment the analysed source changes. */
  private _invalidateAnalysis(): void {
    const next = this._effectiveSourceKey();
    if (next === this._lastEffectiveKey) {
      // Order/normalization while off, or pose while stereo: the samples are
      // byte-identical, so there is nothing to invalidate or restart.
      return;
    }
    this._lastEffectiveKey = next;
    this._sourceRevision += 1;
    if (next === null) {
      // Going off drops queued FOA work: nothing may render for the monitor. A
      // pass already in `startRendering` cannot be aborted, so it finishes into
      // nothing and its revision is stale.
      this._monitor?.provider.cancelQueued?.();
    }
    this._profileCache = null;
    this._profileKey = null;
    // A pending promise belongs to the previous source. Its own `then` checks
    // the revision before caching, so late completion never installs stale
    // numbers and never masks a newer request.
    this._profilePromise = null;
    this._profilePromiseKey = null;
    const detail: LoudnessAnalysisInvalidatedDetail = {
      label: this.analysisLabel,
    };
    this.dispatchEvent(
      new CustomEvent<LoudnessAnalysisInvalidatedDetail>(
        LOUDNESS_ANALYSIS_INVALIDATED,
        { detail },
      ),
    );
  }

  private async _runSourceAnalysis(
    hopSec: number,
    pass: (buffer: AudioBuffer, hopSec: number) => Promise<LoudnessProfile>,
  ): Promise<LoudnessProfile> {
    await this.ensureReady();
    const profile = await pass(this._audioBuffer, hopSec);
    return this._applyFileTruePeak(profile, this.truePeakFile());
  }

  /**
   * Whole-file profile from the shared FOA render.
   *
   * A cancelled request (a newer effective key) and an unavailable renderer are
   * surfaced as errors: the pane must never show legacy numbers under an FOA
   * label.
   */
  private async _runMonitorAnalysis(
    hopSec: number,
    pass: (buffer: AudioBuffer, hopSec: number) => Promise<LoudnessProfile>,
  ): Promise<LoudnessProfile> {
    const context = this._monitor;
    const settings = this._monitorSettings();
    const program = activeMonitorProgram(settings);
    if (!context || !settings || !program) {
      return this._runSourceAnalysis(hopSec, pass);
    }
    const result = await context.provider.request(program, settings);
    if (result.status === "cancelled") {
      throw new OfflineMonitorCancelledError();
    }
    if (result.status === "unavailable") {
      throw new OfflineMonitorUnavailableError(result.reason);
    }
    if (this._isDisposed) {
      throw new OfflineMonitorCancelledError();
    }
    // The running render cannot be aborted. If the source changed while it was
    // rendering (for example the monitor went off), the output is stale: do not
    // spend a whole worklet pass measuring numbers nobody may display.
    if (this._effectiveSourceKey() !== monitorRenderKey(program, settings)) {
      throw new OfflineMonitorCancelledError();
    }
    await this.ensureReady();
    const render = result.render;
    const buffer = this._createStereoBuffer(
      render.left,
      render.right,
      render.sampleRate,
    );
    const profile = await pass(buffer, hopSec);
    if (this._isDisposed) {
      throw new OfflineMonitorCancelledError();
    }
    return this._applyFileTruePeak(
      profile,
      this.truePeakWindow(render.left, render.right, render.sampleRate),
    );
  }

  /** One worklet pass over `buffer`; no file true peak is applied here. */
  private async _workletProfile(
    buffer: AudioBuffer,
    hopSec: number,
  ): Promise<LoudnessProfile> {
    const { numberOfChannels, length, sampleRate, duration } = buffer;
    const ctx = new OfflineAudioContext(numberOfChannels, length, sampleRate);
    await loadLoudnessWorkletModule(ctx);

    const snapshots: LoudnessSnapshot[] = [];
    const worklet = new LoudnessWorkletNode(ctx, {
      processorOptions: {
        interval: hopSec,
        capacity: duration,
      },
    });
    worklet.port.onmessage = (e: MessageEvent<LoudnessSnapshot>) => {
      snapshots.push(e.data);
    };

    const source = new AudioBufferSourceNode(ctx, { buffer });
    source.connect(worklet).connect(ctx.destination);
    source.start();
    await ctx.startRendering();
    worklet.disconnect();

    return mergeSnapshots(snapshots);
  }

  private _applyFileTruePeak(
    profile: LoudnessProfile,
    fileTp: TruePeakWindowResult,
  ): LoudnessProfile {
    if (Number.isFinite(fileTp.max) && fileTp.max > profile.maxTruePeakDbTp) {
      return {
        ...profile,
        maxTruePeakDbTp: fileTp.max,
        plrLu: Number.isFinite(profile.integratedLufs)
          ? fileTp.max - profile.integratedLufs
          : profile.plrLu,
      };
    }
    return profile;
  }

  private _safeTruePeakMono(sampleRate: number, samples: Float32Array): number {
    try {
      return ebur128TruePeakMono(sampleRate, samples);
    } catch {
      return NaN;
    }
  }

  private _safeTruePeakStereo(
    sampleRate: number,
    left: Float32Array,
    right: Float32Array,
  ): number {
    try {
      return ebur128TruePeakStereo(sampleRate, left, right);
    } catch {
      return NaN;
    }
  }
}

/** Label for the decoded source, re-exported for pane fallbacks. */
export { SOURCE_ANALYSIS_LABEL };

/** The channels of one monitor render, narrowed for callers that need them. */
export type LoudnessMonitorRender = OfflineMonitorRender;

export function formatLufs(value: number, digits = 1): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(digits)} LUFS`;
}

export function formatLu(value: number, digits = 1): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  return `${value.toFixed(digits)} LU`;
}

export function formatDbTp(value: number, digits = 1): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)} dBTP`;
}

export function formatDbFs(value: number, digits = 1): string {
  if (!Number.isFinite(value)) {
    return "—";
  }
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(digits)} dBFS`;
}
