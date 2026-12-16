import {
  SequenceWorkerClient,
  type SequenceWorkerResources,
} from "./sequenceWorkerClient";
import { PageRpcClient } from "./pageRpcClient";
import Service from "../service";
import { computeAdaptiveSequenceHopSec } from "../../shared/sequenceHop";
import {
  profileFromWire,
  type SequenceFeatureProfile,
  type SequenceAnalysisProgress,
  type SequenceFeatureProfileWire,
} from "../../shared/sequenceFeatureCompute";
import {
  WebviewMessageType,
  ExtMessageType,
  type PostMessage,
} from "../../message";
import { EventType } from "../events";
import {
  activeMonitorProgram,
  monitorRenderKey,
  OfflineMonitorCancelledError,
  OfflineMonitorUnavailableError,
  type FoaMonitorSettingsSource,
  type OfflineMonitorRenderProvider,
} from "./offlineMonitorProgramService";

export type { SequenceFeatureProfile, SequenceAnalysisProgress };

/**
 * Optional FOA monitor wiring for F0/onset/chroma/melody.
 *
 * Without it the service keeps its historical behaviour: `(ch0 + ch1) / 2` of
 * the decoded buffer. With it, and only while the monitor is on, the analysis
 * reads `(L + R) / 2` of the shared render — never W and never the raw first two
 * channels, which are ambisonic components rather than a stereo image.
 */
export interface SequenceAnalysisContext {
  readonly provider: OfflineMonitorRenderProvider;
  readonly settings: FoaMonitorSettingsSource;
}

/** Dispatched when the analysed source changed and cached features are void. */
export const SEQUENCE_ANALYSIS_INVALIDATED = "sequence-analysis-invalidated";

/** `detail` of {@link SEQUENCE_ANALYSIS_INVALIDATED}. */
export interface SequenceAnalysisInvalidatedDetail {
  readonly revision: number;
}

/** Legacy channel selection: decoded 0/1 averaged, or channel 0 for mono. */
function monoDownmix(buffer: AudioBuffer): Float32Array {
  const ch0 = buffer.getChannelData(0);
  if (buffer.numberOfChannels < 2) {
    return ch0.slice();
  }
  const ch1 = buffer.getChannelData(1);
  const out = new Float32Array(ch0.length);
  for (let i = 0; i < out.length; i++) {
    out[i] = (ch0[i] + ch1[i]) * 0.5;
  }
  return out;
}

/** Independent `(L + R) / 2` of one rendered pair, as a fresh buffer. */
function monitorMono(left: Float32Array, right: Float32Array): Float32Array {
  const length = Math.min(left.length, right.length);
  const out = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    out[i] = (left[i] + right[i]) * 0.5;
  }
  return out;
}

export default class SequenceFeatureService extends Service {
  private _workers = new Set<SequenceWorkerClient>();
  private _requestIds = new Set<string>();
  private _harmonicCache: SequenceFeatureProfile | null = null;
  private _harmonicPromise: Promise<SequenceFeatureProfile | null> | null =
    null;
  private _profileCache: SequenceFeatureProfile | null = null;
  private _profileKey: string | null = null;
  /** Cached profile's hop, so the same samples at two hops are two entries. */
  private _profileHopSec: number | null = null;
  /** Last effective key seen; unchanged samples must not restart or invalidate. */
  private _lastEffectiveKey: string | null = null;
  private _analyzePromise: Promise<SequenceFeatureProfile | null> | null = null;
  private _analyzePromiseKey: string | null = null;
  /** Bumped whenever the analysed source changes; stale work must not cache. */
  private _generation = 0;
  private readonly _monitor?: SequenceAnalysisContext;
  private readonly _onMonitorSettingsChanged = () => {
    this._invalidate();
  };

  constructor(
    private _audioBuffer: AudioBuffer,
    private _rpc: PageRpcClient,
    private _send?: PostMessage,
    private _resources: SequenceWorkerResources = {},
    monitor?: SequenceAnalysisContext,
  ) {
    super();
    this._monitor = monitor;
    this._lastEffectiveKey = this._effectiveSourceKey();
    monitor?.settings.addEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onMonitorSettingsChanged,
    );
  }

  /** Analysed-source revision, matching the render provider's contract. */
  public get analysisRevision(): number {
    return this._generation;
  }

  /** `true` while the features come from a rendered L/R pair. */
  public get usesMonitorRender(): boolean {
    return activeMonitorProgram(this._monitorSettings()) !== null;
  }

  public analyzeProfile(
    hopSec?: number,
    onProgress?: SequenceAnalysisProgress,
  ): Promise<SequenceFeatureProfile | null> {
    if (this._isDisposed) {
      return Promise.resolve(null);
    }
    const effectiveHop =
      hopSec ??
      computeAdaptiveSequenceHopSec(
        this._audioBuffer.duration,
        this._audioBuffer.sampleRate,
      );
    const key = `${this._effectiveSourceKey() ?? "source"}@hop=${effectiveHop}`;
    if (
      this._profileCache &&
      this._profileKey === key &&
      this._profileHopSec === effectiveHop
    ) {
      return Promise.resolve(this._profileCache);
    }
    if (this._analyzePromise && this._analyzePromiseKey === key) {
      return this._analyzePromise;
    }

    const generation = this._generation;
    const promise = this._runAnalysis(
      effectiveHop,
      false,
      onProgress,
      generation,
    ).finally(() => {
      if (this._analyzePromise === promise) {
        this._analyzePromise = null;
        this._analyzePromiseKey = null;
      }
    });
    this._analyzePromise = promise;
    this._analyzePromiseKey = key;
    return promise;
  }

  public analyzeHarmonics(): Promise<SequenceFeatureProfile | null> {
    if (this._isDisposed) {
      return Promise.resolve(null);
    }
    if (this._harmonicCache) {
      return Promise.resolve(this._harmonicCache);
    }
    if (this._harmonicPromise) {
      return this._harmonicPromise;
    }
    const generation = this._generation;
    const promise = this._runAnalysis(0.05, true, undefined, generation)
      .then((profile) => {
        // Only the generation that asked may publish, so a parameter change
        // cannot resurrect chroma/melody computed for the previous render.
        if (profile?.harmonic && this._generation === generation) {
          this._harmonicCache = profile;
          return profile;
        }
        return profile;
      })
      .finally(() => {
        if (this._harmonicPromise === promise) {
          this._harmonicPromise = null;
        }
      });
    this._harmonicPromise = promise;
    return promise;
  }

  /** Drop optional chroma/melody without touching the F0/onset profile. */
  public clearHarmonicCache(): void {
    this._harmonicCache = null;
    this._harmonicPromise = null;
  }

  /** `true` when chroma/melody for the current render is still cached. */
  public get hasHarmonicCache(): boolean {
    return this._harmonicCache !== null;
  }

  public override dispose(): void {
    if (this._isDisposed) {
      return;
    }
    this._monitor?.settings.removeEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onMonitorSettingsChanged,
    );
    this._generation += 1;
    super.dispose();
    for (const worker of this._workers) {
      worker.dispose();
    }
    this._workers.clear();
    for (const id of this._requestIds) {
      this._rpc.cancel(id);
    }
    this._requestIds.clear();
    this._profileCache = null;
    this._profileKey = null;
    this._profileHopSec = null;
    this._harmonicCache = null;
  }

  private _monitorSettings() {
    return this._monitor?.settings.foaMonitorSettings ?? null;
  }

  /**
   * Key for the analysed samples, or `null` for the decoded source.
   *
   * Off ignores order/normalization and stereo ignores the pose, so a change to
   * those cannot change the samples and must not restart the analysis.
   */
  private _effectiveSourceKey(): string | null {
    const settings = this._monitorSettings();
    const program = activeMonitorProgram(settings);
    if (!settings || !program) {
      return null;
    }
    return monitorRenderKey(program, settings);
  }

  /** Cache key the current source would produce for `hopSec`. */
  private _keyFor(hopSec: number): string {
    return `${this._effectiveSourceKey() ?? "source"}@hop=${hopSec}`;
  }

  /**
   * Parameter change: void caches, bump the generation, cancel sequence workers
   * and host RPCs. Late replies are ignored by the generation check.
   *
   * A change that cannot alter the analyzed samples (order while off, pose while
   * stereo) returns early: the running analysis keeps its numbers instead of
   * being cancelled and restarted for identical data.
   */
  private _invalidate(): void {
    const next = this._effectiveSourceKey();
    if (next === this._lastEffectiveKey) {
      return;
    }
    this._lastEffectiveKey = next;
    this._generation += 1;
    if (next === null) {
      // Going off drops queued FOA work; a render already inside
      // `startRendering` cannot be aborted, so it finishes into nothing.
      this._monitor?.provider.cancelQueued?.();
    }
    this._profileCache = null;
    this._profileKey = null;
    this._profileHopSec = null;
    this._analyzePromise = null;
    this._analyzePromiseKey = null;
    this._harmonicCache = null;
    this._harmonicPromise = null;
    for (const worker of this._workers) {
      worker.dispose();
    }
    this._workers.clear();
    for (const id of this._requestIds) {
      this._rpc.cancel(id);
    }
    this._requestIds.clear();
    const detail: SequenceAnalysisInvalidatedDetail = {
      revision: this._generation,
    };
    this.dispatchEvent(
      new CustomEvent<SequenceAnalysisInvalidatedDetail>(
        SEQUENCE_ANALYSIS_INVALIDATED,
        { detail },
      ),
    );
  }

  /** Mono analysis samples for the current source, always a standalone copy. */
  private _analysisSamples(): Float32Array | Promise<Float32Array> {
    const context = this._monitor;
    const settings = this._monitorSettings();
    const program = activeMonitorProgram(settings);
    if (!context || !settings || !program) {
      // Source path stays synchronous so the host request is posted in the same
      // turn as the call, exactly like the pre-FOA service.
      return monoDownmix(this._audioBuffer);
    }
    return context.provider.request(program, settings).then((result) => {
      if (result.status === "cancelled") {
        throw new OfflineMonitorCancelledError();
      }
      if (result.status === "unavailable") {
        throw new OfflineMonitorUnavailableError(result.reason);
      }
      return monitorMono(result.render.left, result.render.right);
    });
  }

  /**
   * `true` when this request still owns the caches.
   *
   * Stale or aborted work must never publish and must never start the host
   * fallback, so both checks live here instead of at each call site.
   */
  private _isCurrent(generation: number): boolean {
    return !this._isDisposed && this._generation === generation;
  }

  private async _runAnalysis(
    hopSec: number,
    harmonic: boolean,
    onProgress: SequenceAnalysisProgress | undefined,
    generation: number,
  ): Promise<SequenceFeatureProfile | null> {
    const samples = this._analysisSamples();
    if (samples instanceof Promise) {
      let awaited: Float32Array;
      try {
        awaited = await samples;
      } catch (error) {
        if (!this._isCurrent(generation)) {
          return null;
        }
        throw error;
      }
      return this._runOnSamples(
        awaited,
        hopSec,
        harmonic,
        onProgress,
        generation,
      );
    }
    return this._runOnSamples(
      samples,
      hopSec,
      harmonic,
      onProgress,
      generation,
    );
  }

  private _hasWorkerResources(): boolean {
    return Boolean(
      this._resources.sequenceWorkerUri && this._resources.essentiaWasmUri,
    );
  }

  private async _runWorkerAnalysis(
    samples: Float32Array,
    hopSec: number,
    harmonic: boolean,
    onProgress: SequenceAnalysisProgress | undefined,
    generation: number,
  ): Promise<SequenceFeatureProfile | null> {
    const worker = new SequenceWorkerClient();
    this._workers.add(worker);
    try {
      const value = await worker.analyze(
        samples.slice(),
        this._audioBuffer.sampleRate,
        hopSec,
        this._resources,
        (percent) => {
          if (this._isCurrent(generation)) {
            onProgress?.(percent);
          }
        },
        harmonic,
      );
      if (!this._isCurrent(generation)) {
        return null;
      }
      const profile = profileFromWire(value);
      if (!harmonic) {
        this._profileCache = profile;
        this._profileKey = this._keyFor(hopSec);
        this._profileHopSec = hopSec;
      }
      return profile;
    } finally {
      worker.dispose();
      this._workers.delete(worker);
    }
  }

  private async _runHostAnalysis(
    samples: Float32Array,
    hopSec: number,
    harmonic: boolean,
    generation: number,
  ): Promise<SequenceFeatureProfile | null> {
    const mono = samples.slice();
    let requestId = "";
    return this._rpc
      .request(
        ExtMessageType.SEQUENCE_FEATURES,
        (id) => {
          requestId = id;
          this._requestIds.add(id);
          return {
            type: WebviewMessageType.ANALYZE_SEQUENCE_FEATURES,
            data: {
              requestId: id,
              samples: mono.buffer,
              sampleRate: this._audioBuffer.sampleRate,
              hopSec,
              ...(harmonic ? { harmonic: true } : {}),
            },
          };
        },
        10 * 60 * 1000,
        () => this._rpc.postCancellation(requestId, this._send),
        this._send,
      )
      .then((value) => {
        if (!this._isCurrent(generation) || !value) {
          return null;
        }
        const profile = profileFromWire(value as SequenceFeatureProfileWire);
        if (!harmonic) {
          this._profileCache = profile;
          this._profileKey = this._keyFor(hopSec);
          this._profileHopSec = hopSec;
        }
        return profile;
      })
      .catch((error) => {
        if (!this._isCurrent(generation)) {
          return null;
        }
        throw error;
      })
      .finally(() => this._requestIds.delete(requestId));
  }

  private async _runOnSamples(
    samples: Float32Array,
    hopSec: number,
    harmonic: boolean,
    onProgress: SequenceAnalysisProgress | undefined,
    generation: number,
  ): Promise<SequenceFeatureProfile | null> {
    if (this._resources.rustEngineAvailable === true) {
      let hostError: unknown = null;
      try {
        const hostProfile = await this._runHostAnalysis(
          samples,
          hopSec,
          harmonic,
          generation,
        );
        if (!this._isCurrent(generation)) {
          return null;
        }
        if (hostProfile && (!harmonic || hostProfile.harmonic)) {
          onProgress?.(100);
          return hostProfile;
        }
      } catch (error) {
        if (!this._isCurrent(generation)) {
          return null;
        }
        hostError = error;
        console.warn(
          "[sequenceFeatureService] Host Rust analysis unavailable; trying browser worker fallback",
          error,
        );
      }
      if (!this._isCurrent(generation)) {
        return null;
      }
      if (this._hasWorkerResources()) {
        try {
          return await this._runWorkerAnalysis(
            samples,
            hopSec,
            harmonic,
            onProgress,
            generation,
          );
        } catch (error) {
          if (!this._isCurrent(generation)) {
            return null;
          }
          throw error;
        }
      }
      if (hostError !== null) {
        throw hostError;
      }
      return null;
    }

    if (this._hasWorkerResources()) {
      try {
        return await this._runWorkerAnalysis(
          samples,
          hopSec,
          harmonic,
          onProgress,
          generation,
        );
      } catch (error) {
        if (!this._isCurrent(generation)) {
          return null;
        }
        if (harmonic) {
          throw error;
        }
        console.warn(
          "[sequenceFeatureService] Worker unavailable; using host fallback",
          error,
        );
      }
    }
    if (!this._isCurrent(generation)) {
      return null;
    }
    if (harmonic) {
      throw new Error(
        "Harmonic analysis requires the background worker. Reload the audio editor and try again.",
      );
    }
    return this._runHostAnalysis(samples, hopSec, harmonic, generation);
  }
}
