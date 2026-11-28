/**
 * Shared analysis state for the inline and fullscreen Loudness panes.
 *
 * Both panes are separate component instances over the same services. This
 * object owns the single analysis pass, the render label and the two independent
 * error slots, and pushes them to every pane that subscribes. Consequences:
 *
 * - Opening fullscreen never re-runs loudness or sequence analysis; it reads the
 *   same profiles the inline pane already has.
 * - LUFS and sequence failures are tracked apart, so an F0/onset failure never
 *   blanks the loudness numbers.
 * - A monitor parameter change immediately clears both lanes and the render
 *   label, so a stale value can never be read as if it described the new
 *   program.
 *
 * The label and the invalidation source are read from the services themselves
 * (`LoudnessService.analysisLabel`), so wiring the panes needs no extra host or
 * player-plumbing changes; pass `settings` only when a caller already has the
 * `FoaMonitorSettingsSource` at hand.
 */
import { EventType } from "../../events";
import type LoudnessService from "../../services/loudnessService";
import type { LoudnessProfile } from "../../services/loudnessService";
import { LOUDNESS_ANALYSIS_INVALIDATED } from "../../services/loudnessService";
import {
  OfflineMonitorCancelledError,
  OfflineMonitorUnavailableError,
  activeMonitorProgram,
  foaAnalysisLabel,
  monitorRenderKey,
  type FoaMonitorSettingsSource,
} from "../../services/offlineMonitorProgramService";
import type SequenceFeatureService from "../../services/sequenceFeatureService";
import type { SequenceFeatureProfile } from "../../services/sequenceFeatureService";
import { SEQUENCE_ANALYSIS_INVALIDATED } from "../../services/sequenceFeatureService";

/** One analysis lane: the loudness profile or the sequence features. */
export type LaneStatus = "idle" | "analyzing" | "ready" | "error";

/** Payload pushed to panes when shared state changes. */
export interface LoudnessAnalysisSnapshot {
  /** Analysis revision; panes re-render when it changes. */
  readonly revision: number;
  readonly label: string;
  readonly loudnessStatus: LaneStatus;
  readonly loudnessMessage: string | null;
  readonly sequenceStatus: LaneStatus;
  readonly sequenceMessage: string | null;
  /** `true` while any lane still has work in flight. */
  readonly busy: boolean;
}

/** Payload carrying freshly loaded profiles to the panes. */
export interface LoudnessProfilesSnapshot {
  readonly revision: number;
  readonly loudness: LoudnessProfile | null;
  readonly sequence: SequenceFeatureProfile | null;
}

export const LOUDNESS_ANALYSIS_STATE_CHANGED =
  "loudness-analysis-state-changed";
export const LOUDNESS_PROFILES_CHANGED = "loudness-profiles-changed";

/** Message shown when the FOA renderer cannot produce the analysed pair. */
export const MONITOR_UNAVAILABLE_MESSAGE =
  "FOA monitor analysis unavailable for this program.";

/** Message for a sequence lane that produced nothing usable. */
export const SEQUENCE_UNAVAILABLE_MESSAGE = "Sequence analysis unavailable.";

const defaultLoudnessMessage = "Could not analyze loudness.";

type Lane = "loudness" | "sequence";

/** Service surface the shared state drives; narrower than the classes. */
export interface LoudnessAnalysisServices {
  readonly loudness?:
    | (Pick<LoudnessService, "analyzeFileProfile" | "analysisLabel"> &
        Partial<EventTarget>)
    | null;
  readonly sequence?:
    | (Pick<SequenceFeatureService, "analyzeProfile"> & Partial<EventTarget>)
    | null;
}

export interface LoudnessAnalysisStateOptions {
  readonly services?: LoudnessAnalysisServices;
  /** Optional direct settings source; otherwise labels come from the services. */
  readonly settings?: FoaMonitorSettingsSource;
}

export default class LoudnessAnalysisState {
  private readonly _settings?: FoaMonitorSettingsSource;
  private readonly _services: LoudnessAnalysisServices;
  private readonly _target = new EventTarget();
  private _loudnessStatus: LaneStatus = "idle";
  private _loudnessMessage: string | null = null;
  private _sequenceStatus: LaneStatus = "idle";
  private _sequenceMessage: string | null = null;
  private _loudness: LoudnessProfile | null = null;
  private _sequence: SequenceFeatureProfile | null = null;
  private _revision = 0;
  private _load: Promise<void> | null = null;
  /** Revision whose pass already finished, so later mounts do not re-run it. */
  private _loadedRevision: number | null = null;
  /** `true` once a pane asked for analysis; keeps later loads revision-aware. */
  private _started = false;
  /** `true` while a coalesced restart is queued for the next microtask. */
  private _restartQueued = false;
  /** Effective key whose analysis is on screen or in flight. */
  private _lastEffectiveKey: string | null = null;
  private _disposed = false;

  private readonly _onSourceChanged = () => {
    // The services ignore a change that cannot alter the samples (order while
    // off, pose while stereo). Mirroring that here keeps their numbers on screen
    // instead of blanking them for a re-render that will not happen.
    const next = this._effectiveKey();
    if (next === this._lastEffectiveKey) {
      return;
    }
    this._lastEffectiveKey = next;
    // Both services announce the same settings change in one dispatch, and the
    // loudness listener runs *first* in the planned webview order. Restarting
    // synchronously would spawn a sequence request against the still-old
    // sequence generation, which the sequence listener then invalidates — losing
    // F0/onset entirely. So: clear the UI now, coalesce the restart into a
    // microtask that runs after every settings/service listener finished.
    this._revision += 1;
    this._loudness = null;
    this._sequence = null;
    this._load = null;
    this._loadedRevision = null;
    this._loudnessStatus = "analyzing";
    this._loudnessMessage = null;
    this._sequenceStatus = this._services.sequence ? "analyzing" : "idle";
    this._sequenceMessage = null;
    this._emit();
    this._emitProfiles();
    this._scheduleRestart();
  };

  /**
   * Queue exactly one restart for the newest revision.
   *
   * Multiple settings dispatches in the same turn (rapid stereo → binaural →
   * off) coalesce into one restart for the settings that actually settled, and
   * a restart is dropped entirely when the state was disposed meanwhile.
   */
  private _scheduleRestart(): void {
    // Before the pane ever mounts, everything stays lazy.
    if (!this._started || this._disposed) {
      return;
    }
    if (this._restartQueued) {
      return;
    }
    this._restartQueued = true;
    queueMicrotask(() => {
      this._restartQueued = false;
      if (this._disposed || !this._started) {
        return;
      }
      // The revision may have moved on since scheduling; `ensureLoaded` always
      // reads the newest one, so only one restart runs for the settled state.
      void this.ensureLoaded();
    });
  }

  constructor(options: LoudnessAnalysisStateOptions = {}) {
    this._settings = options.settings;
    this._services = options.services ?? {};
    this._lastEffectiveKey = this._effectiveKey();
    this._settings?.addEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onSourceChanged,
    );
    // The services also announce their own invalidation, which keeps the panes
    // correct even when no settings source was supplied to this object.
    this._services.loudness?.addEventListener?.(
      LOUDNESS_ANALYSIS_INVALIDATED,
      this._onSourceChanged,
    );
    this._services.sequence?.addEventListener?.(
      SEQUENCE_ANALYSIS_INVALIDATED,
      this._onSourceChanged,
    );
  }

  public get revision(): number {
    return this._revision;
  }

  public get disposed(): boolean {
    return this._disposed;
  }

  /** Label for the data currently requested, derived from settings alone. */
  public get label(): string {
    if (this._settings) {
      return foaAnalysisLabel(this._settings.foaMonitorSettings);
    }
    return this._services.loudness?.analysisLabel ?? foaAnalysisLabel(null);
  }

  /**
   * Effective key of the current settings, or `null` for the decoded source.
   *
   * Must match the services' notion: off is always the source (order and
   * normalization cannot matter), stereo ignores the pose, binaural includes it.
   * The state mirrors it so a no-op event never clears the visible numbers.
   */
  private _effectiveKey(): string | null {
    const settings = this._settings?.foaMonitorSettings;
    if (!settings) {
      // No settings source: defer to the service's own label as identity.
      return this._services.loudness?.analysisLabel ?? null;
    }
    const program = activeMonitorProgram(settings);
    if (!program) {
      return null;
    }
    return monitorRenderKey(program, settings);
  }

  public get loudnessProfile(): LoudnessProfile | null {
    return this._loudness;
  }

  public get sequenceProfile(): SequenceFeatureProfile | null {
    return this._sequence;
  }

  public get snapshot(): LoudnessAnalysisSnapshot {
    return {
      revision: this._revision,
      label: this.label,
      loudnessStatus: this._loudnessStatus,
      loudnessMessage: this._loudnessMessage,
      sequenceStatus: this._sequenceStatus,
      sequenceMessage: this._sequenceMessage,
      busy:
        this._loudnessStatus === "analyzing" ||
        this._sequenceStatus === "analyzing",
    };
  }

  public addEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    this._target.addEventListener(type, listener);
  }

  public removeEventListener(
    type: string,
    listener: EventListenerOrEventListenerObject,
  ): void {
    this._target.removeEventListener(type, listener);
  }

  /**
   * Run the analysis once for every subscriber.
   *
   * The first pane to mount starts both lanes; opening fullscreen joins the
   * same promise. A parameter change replaces the promise, so the next caller
   * analyses the new program.
   */
  public ensureLoaded(): Promise<void> {
    if (this._disposed) {
      return Promise.resolve();
    }
    if (this._load) {
      return this._load;
    }
    const revision = this._revision;
    if (this._loadedRevision === revision) {
      // Both panes already shared this pass; mounts join the finished result
      // instead of asking the services for a second one.
      return Promise.resolve();
    }
    this._started = true;
    this._load = this._run(revision).finally(() => {
      if (this._revision === revision) {
        this._load = null;
        this._loadedRevision = revision;
      }
    });
    return this._load;
  }

  public setLane(lane: Lane, status: LaneStatus, message?: string): void {
    const next = message ?? null;
    if (lane === "loudness") {
      if (this._loudnessStatus === status && this._loudnessMessage === next) {
        return;
      }
      this._loudnessStatus = status;
      this._loudnessMessage = next;
    } else {
      if (this._sequenceStatus === status && this._sequenceMessage === next) {
        return;
      }
      this._sequenceStatus = status;
      this._sequenceMessage = next;
    }
    this._emit();
  }

  /** Sequence progress reuses the sequence lane without claiming completion. */
  public setSequenceProgress(percent: number): void {
    this.setLane(
      "sequence",
      "analyzing",
      `Analyzing features… ${Math.round(percent)}%`,
    );
  }

  public dispose(): void {
    if (this._disposed) {
      return;
    }
    this._disposed = true;
    this._settings?.removeEventListener(
      EventType.PS_UPDATE_FOA_MONITOR,
      this._onSourceChanged,
    );
    this._services.loudness?.removeEventListener?.(
      LOUDNESS_ANALYSIS_INVALIDATED,
      this._onSourceChanged,
    );
    this._services.sequence?.removeEventListener?.(
      SEQUENCE_ANALYSIS_INVALIDATED,
      this._onSourceChanged,
    );
    this._loudness = null;
    this._sequence = null;
    this._load = null;
  }

  private async _run(revision: number): Promise<void> {
    this.setLane("loudness", "analyzing");
    if (this._services.sequence) {
      this.setLane("sequence", "analyzing");
    }
    await Promise.all([
      this._runLoudness(revision),
      this._runSequence(revision),
    ]);
  }

  private async _runLoudness(revision: number): Promise<void> {
    const service = this._services.loudness;
    if (!service) {
      this.setLane("loudness", "idle");
      return;
    }
    try {
      const profile = await service.analyzeFileProfile();
      if (!this._isCurrent(revision)) {
        return;
      }
      this._loudness = profile;
      this.setLane("loudness", "ready");
      this._emitProfiles();
    } catch (error) {
      if (!this._isCurrent(revision)) {
        return;
      }
      this._loudness = null;
      if (error instanceof OfflineMonitorCancelledError) {
        // Superseded: the newer revision owns the lanes and will repaint.
        return;
      }
      this.setLane(
        "loudness",
        "error",
        error instanceof OfflineMonitorUnavailableError
          ? MONITOR_UNAVAILABLE_MESSAGE
          : defaultLoudnessMessage,
      );
      this._emitProfiles();
    }
  }

  private async _runSequence(revision: number): Promise<void> {
    const service = this._services.sequence;
    if (!service) {
      return;
    }
    try {
      const profile = await service.analyzeProfile(undefined, (percent) => {
        if (this._isCurrent(revision)) {
          this.setSequenceProgress(percent);
        }
      });
      if (!this._isCurrent(revision)) {
        return;
      }
      this._sequence = profile;
      this.setLane(
        "sequence",
        profile ? "ready" : "error",
        profile ? undefined : SEQUENCE_UNAVAILABLE_MESSAGE,
      );
      this._emitProfiles();
    } catch (error) {
      if (!this._isCurrent(revision)) {
        return;
      }
      this._sequence = null;
      if (error instanceof OfflineMonitorCancelledError) {
        return;
      }
      this.setLane(
        "sequence",
        "error",
        error instanceof OfflineMonitorUnavailableError
          ? MONITOR_UNAVAILABLE_MESSAGE
          : SEQUENCE_UNAVAILABLE_MESSAGE,
      );
      this._emitProfiles();
    }
  }

  private _isCurrent(revision: number): boolean {
    return !this._disposed && this._revision === revision;
  }

  private _emitProfiles(): void {
    this._target.dispatchEvent(
      new CustomEvent<LoudnessProfilesSnapshot>(LOUDNESS_PROFILES_CHANGED, {
        detail: {
          revision: this._revision,
          loudness: this._loudness,
          sequence: this._sequence,
        },
      }),
    );
  }

  private _emit(): void {
    this._target.dispatchEvent(
      new CustomEvent<LoudnessAnalysisSnapshot>(
        LOUDNESS_ANALYSIS_STATE_CHANGED,
        { detail: this.snapshot },
      ),
    );
  }
}
