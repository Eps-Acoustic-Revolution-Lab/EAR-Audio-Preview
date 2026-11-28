/**
 * Reusable Web Audio building blocks for the v0.7.0 FOA monitor.
 *
 * The graph never rewrites decoded audio. It takes a 4-channel discrete input and
 * produces one explicit left node and one explicit right node, so the realtime
 * playback service and the offline renderer wire the same topology and differ
 * only in how they consume the pair.
 *
 * Topology (canonical WYZX, SN3D):
 *
 * ```text
 * input(4ch, discrete) → splitter(4)
 *   └→ taps W,Y,Z,X  (per-source channel order + normalization gains)
 *        ├→ stereo sums → stereo L/R fade gains ────────────────┐
 *        └→ merger(4) → Omnitone → splitter(2) → binaural L/R ──┤
 *                                                               └→ left / right
 * ```
 *
 * Realtime uses a 10 ms complementary linear crossfade, so retargeting mid-fade
 * keeps the two paths summing to unity. Offline builds only the requested path
 * and sets its gain directly: an OfflineAudioContext render is deterministic and
 * has no live crossfade to protect.
 *
 * A stereo graph never calls the Omnitone factory, so selecting stereo on a
 * 4-channel file allocates no HRIR renderer, no convolver and no merger.
 */
import { Disposable } from "../../dispose";
import {
  clampPitchDeg,
  normalizeYawDeg,
  type FoaChannelOrder,
  type FoaMonitorMode,
  type FoaNormalization,
  type FoaPlaybackRouteStage,
} from "../types/foaMonitor";
import {
  FOA_CANONICAL_AXES,
  FOA_MONITOR_FADE_SECONDS,
  foaCanonicalTaps,
  foaOrientationMatrix,
  foaStereoTaps,
} from "./foaMath";
import { loadOmnitone } from "./omnitoneLoader";

/** Minimal surface the graph needs from a loaded Omnitone FOARenderer. */
export interface FoaOmnitoneRenderer {
  /** 4-channel discrete input of the Omnitone router. */
  readonly input: AudioNode;
  /** Stereo output of the Omnitone convolver chain. */
  readonly output: AudioNode;
  /**
   * Load HRIRs and build Omnitone's internal graph.
   *
   * Resolves once the renderer can accept audio. Rejects when the local script or
   * its embedded HRIRs cannot be used.
   */
  initialize(): Promise<void>;
  /**
   * Apply a head-pose rotation matrix. Omnitone's implementation inverts its
   * argument once, so the graph passes {@link foaOrientationMatrix} unchanged.
   */
  setRotationMatrixFromCamera(camera: { elements: ArrayLike<number> }): void;
  /** Optional teardown for a renderer that owns extra resources. */
  dispose?(): void;
}

/** Creates one Omnitone renderer for the given context; may be lazy. */
export type FoaOmnitoneFactory = (
  context: BaseAudioContext,
) => FoaOmnitoneRenderer | Promise<FoaOmnitoneRenderer>;

export interface FoaRenderGraphOptions {
  /** Graph owner; `AudioContext` (realtime) or `OfflineAudioContext` (render). */
  context: BaseAudioContext;
  /** Initial monitor program. Default `stereo`. */
  mode?: FoaMonitorMode;
  /** Decoded source channel order. Default `WYZX`. */
  order?: FoaChannelOrder;
  /** Decoded source normalization. Default `SN3D`. */
  normalization?: FoaNormalization;
  /** Initial head yaw in degrees. Default 0. */
  yawDeg?: number;
  /** Initial head pitch in degrees. Default 0. */
  pitchDeg?: number;
  /**
   * `true` (default) crossfades over {@link fadeSeconds}; `false` is the offline
   * contract — only the requested path, gains set immediately.
   */
  realtime?: boolean;
  /** Realtime crossfade length. Default {@link FOA_MONITOR_FADE_SECONDS}. */
  fadeSeconds?: number;
  /**
   * Omnitone renderer factory. Omit it to disable binaural entirely; the graph
   * then reports `unavailable` and never allocates a renderer.
   */
  createOmnitone?: FoaOmnitoneFactory;
}

/**
 * Route the graph's two outputs into one stereo node, explicitly.
 *
 * Both sides are merged at fixed positions (left → input 0, right → input 1) with
 * `discrete` interpretation, so the pair is never re-mixed by speaker rules. The
 * returned merger is the single node a realtime playback chain hands to its own
 * post-monitor stage or connects to `context.destination`.
 */
export function connectFoaStereoOutput(
  graph: FoaMonitorGraph,
): ChannelMergerNode {
  const context = graph.context;
  const merger = context.createChannelMerger(2);
  merger.channelInterpretation = "discrete";
  graph.left.connect(merger, 0, 0);
  graph.right.connect(merger, 0, 1);
  return merger;
}

/** One side's tracked ramp, used to reseed a retarget mid-fade. */
interface FadeState {
  readonly stereoFrom: number;
  readonly stereoTo: number;
  readonly binauralFrom: number;
  readonly binauralTo: number;
  readonly startedAt: number;
  readonly duration: number;
}

export class FoaMonitorGraph extends Disposable {
  /** Audible left output; connect it explicitly to destination channel 0. */
  public readonly left: GainNode;
  /** Audible right output; connect it explicitly to destination channel 1. */
  public readonly right: GainNode;
  /** 4-channel discrete program input for the decoded source. */
  public readonly input: GainNode;

  /** Context this graph belongs to (same one every node was created with). */
  public get context(): BaseAudioContext {
    return this._context;
  }

  private readonly _context: BaseAudioContext;
  private readonly _realtime: boolean;
  private readonly _fadeSeconds: number;
  private readonly _createOmnitone?: FoaOmnitoneFactory;
  private readonly _splitter: ChannelSplitterNode;
  private readonly _taps: GainNode[] = [];
  private readonly _stereoTerms: GainNode[] = [];

  private _stereoLeft: GainNode | null = null;
  private _stereoRight: GainNode | null = null;
  private _binauralLeft: GainNode | null = null;
  private _binauralRight: GainNode | null = null;
  private _binauralMerger: ChannelMergerNode | null = null;
  private _binauralSplitter: ChannelSplitterNode | null = null;
  private _renderer: FoaOmnitoneRenderer | null = null;

  private _mode: FoaMonitorMode;
  private _order: FoaChannelOrder;
  private _normalization: FoaNormalization;
  private _yawDeg: number;
  private _pitchDeg: number;

  private _fade: FadeState | null = null;
  private _binauralState: "idle" | "loading" | "ready" | "failed" = "idle";
  private _binauralPrepare: Promise<boolean> | null = null;

  constructor(options: FoaRenderGraphOptions) {
    super();
    this._context = options.context;
    this._realtime = options.realtime !== false;
    this._createOmnitone = options.createOmnitone;
    this._fadeSeconds = this._realtime
      ? Math.max(0, options.fadeSeconds ?? FOA_MONITOR_FADE_SECONDS)
      : 0;

    this._mode = options.mode ?? "stereo";
    this._order = options.order ?? "WYZX";
    this._normalization = options.normalization ?? "SN3D";
    this._yawDeg = normalizeYawDeg(options.yawDeg ?? 0);
    this._pitchDeg = clampPitchDeg(options.pitchDeg ?? 0);

    const ctx = this._context;
    this.input = ctx.createGain();
    this.input.channelCount = 4;
    this.input.channelCountMode = "explicit";
    this.input.channelInterpretation = "discrete";
    this.input.gain.value = 1;

    this.left = ctx.createGain();
    this.left.gain.value = 1;
    this.right = ctx.createGain();
    this.right.gain.value = 1;

    this._splitter = ctx.createChannelSplitter(4);
    this.input.connect(this._splitter);
    for (let index = 0; index < FOA_CANONICAL_AXES.length; index++) {
      const tap = ctx.createGain();
      tap.gain.value = 1;
      this._taps.push(tap);
    }
    this._applyLayout();

    // The offline contract renders exactly one program: a binaural render must
    // not build the stereo sums it would never use.
    if (this._realtime || this._mode !== "binaural") {
      this._buildStereoBranch();
    }
    if (this._mode === "binaural") {
      // Start loading immediately in both modes; `prepareBinaural()` is
      // idempotent, so a caller awaiting it shares this same attempt.
      void this.prepareBinaural();
    }
    // The very first application is not a transition: the graph must start at
    // the requested program instead of fading in from silence.
    this._applyGains(true);
  }

  /** Monitor program the graph is heading towards. */
  public get mode(): FoaMonitorMode {
    return this._mode;
  }

  /** Decoded source channel order currently mapped. */
  public get order(): FoaChannelOrder {
    return this._order;
  }

  /** Decoded source normalization currently mapped. */
  public get normalization(): FoaNormalization {
    return this._normalization;
  }

  /** Head pose currently applied (or queued until the renderer is ready). */
  public get pose(): { readonly yawDeg: number; readonly pitchDeg: number } {
    return { yawDeg: this._yawDeg, pitchDeg: this._pitchDeg };
  }

  /** `true` once an Omnitone renderer exists for this graph. */
  public get hasBinauralRenderer(): boolean {
    return this._renderer !== null;
  }

  /** Route stage for {@link FoaPlaybackRoute}. */
  public get stage(): FoaPlaybackRouteStage {
    if (this._isDisposed) {
      return "unavailable";
    }
    if (this._mode === "off") {
      return "source";
    }
    if (this._mode !== "binaural") {
      return "stereo";
    }
    if (this._binauralState === "failed") {
      return "unavailable";
    }
    return this._binauralState === "ready" ? "binaural" : "loading";
  }

  /**
   * Build (or reuse) the Omnitone branch and fade to it.
   *
   * Resolves `false` when no factory was supplied or HRIR initialization failed;
   * the caller should then stay on stereo. Realtime keeps stereo audible while
   * the renderer loads, so this is safe to call during playback.
   */
  public prepareBinaural(): Promise<boolean> {
    if (this._isDisposed) {
      return Promise.resolve(false);
    }
    if (this._binauralState === "ready") {
      return Promise.resolve(true);
    }
    if (!this._binauralPrepare) {
      this._binauralPrepare = this._prepareBinaural().catch(() => false);
    }
    return this._binauralPrepare;
  }

  /**
   * Switch the audible program.
   *
   * `binaural` starts loading and keeps stereo audible until HRIRs are ready;
   * `stereo` fades back immediately; `off` silences the graph.
   */
  public setMode(mode: FoaMonitorMode): void {
    if (this._isDisposed || mode === this._mode) {
      return;
    }
    this._mode = mode;
    if (mode === "binaural") {
      void this.prepareBinaural();
    }
    this._applyGains();
  }

  /**
   * Remap the decoded source layout (channel order and normalization).
   *
   * Only the splitter→tap wiring and the tap gains change; the audible path is
   * untouched, so this stays safe during playback.
   */
  public setLayout(
    order: FoaChannelOrder,
    normalization: FoaNormalization,
  ): void {
    if (this._isDisposed) {
      return;
    }
    if (order === this._order && normalization === this._normalization) {
      return;
    }
    this._order = order;
    this._normalization = normalization;
    this._applyLayout();
  }

  /** Apply a head pose in degrees; the renderer sees it once it is ready. */
  public setPose(yawDeg: number, pitchDeg: number): void {
    if (this._isDisposed) {
      return;
    }
    this._yawDeg = normalizeYawDeg(yawDeg);
    this._pitchDeg = clampPitchDeg(pitchDeg);
    this._applyPose();
  }

  /**
   * Create the Omnitone FOARenderer for a context, loading the packaged classic
   * script on first use.
   *
   * `channelMap` stays `[0, 1, 2, 3]`: the graph already presents canonical WYZX,
   * so Omnitone must not remap it again. HRIRs come from the script's embedded
   * data; no network request is made.
   */
  public static async fromPackagedScript(
    context: BaseAudioContext,
    options: { nonce?: string } = {},
  ): Promise<FoaOmnitoneRenderer> {
    const omnitone = await loadOmnitone(undefined, { nonce: options.nonce });
    return omnitone.createFOARenderer(context, {
      channelMap: [0, 1, 2, 3],
    }) as unknown as FoaOmnitoneRenderer;
  }

  public dispose(): void {
    if (this._isDisposed) {
      return;
    }
    super.dispose();
    const nodes: Array<{ disconnect(): void } | null> = [
      this.input,
      this._splitter,
      ...this._taps,
      ...this._stereoTerms,
      this._stereoLeft,
      this._stereoRight,
      this._binauralMerger,
      this._binauralSplitter,
      this._binauralLeft,
      this._binauralRight,
      this.left,
      this.right,
    ];
    for (const node of nodes) {
      try {
        node?.disconnect();
      } catch {
        /* already detached */
      }
    }
    const renderer = this._renderer;
    this._renderer = null;
    try {
      renderer?.dispose?.();
    } catch {
      /* teardown must not throw out of dispose */
    }
    this._binauralState = "idle";
  }

  private async _prepareBinaural(): Promise<boolean> {
    if (!this._createOmnitone) {
      this._binauralState = "failed";
      return false;
    }
    this._binauralState = "loading";
    let renderer: FoaOmnitoneRenderer | null = null;
    try {
      renderer = await this._createOmnitone(this._context);
      if (this._isDisposed) {
        renderer.dispose?.();
        return false;
      }
      await renderer.initialize();
      if (this._isDisposed) {
        renderer.dispose?.();
        return false;
      }
    } catch {
      try {
        renderer?.dispose?.();
      } catch {
        /* ignore teardown failure of a renderer that never became usable */
      }
      this._binauralState = "failed";
      // Allow a later attempt (e.g. after the user retries) to re-create it.
      this._binauralPrepare = null;
      this._applyGains();
      return false;
    }
    this._renderer = renderer;
    this._buildBinauralBranch(renderer);
    this._binauralState = "ready";
    this._applyPose();
    this._applyGains();
    return true;
  }

  private _buildStereoBranch(): void {
    const ctx = this._context;
    const left = ctx.createGain();
    const right = ctx.createGain();
    const terms = foaStereoTaps();
    const connectSide = (
      bus: GainNode,
      side: readonly { axis: string; gain: number }[],
    ): void => {
      for (const term of side) {
        const index = FOA_CANONICAL_AXES.indexOf(
          term.axis as (typeof FOA_CANONICAL_AXES)[number],
        );
        const tap = this._taps[index];
        if (!tap) {
          continue;
        }
        const gain = ctx.createGain();
        gain.gain.value = term.gain;
        this._stereoTerms.push(gain);
        tap.connect(gain);
        gain.connect(bus);
      }
    };
    connectSide(left, terms.left);
    connectSide(right, terms.right);
    left.connect(this.left);
    right.connect(this.right);
    this._stereoLeft = left;
    this._stereoRight = right;
  }

  private _buildBinauralBranch(renderer: FoaOmnitoneRenderer): void {
    const ctx = this._context;
    const merger = ctx.createChannelMerger(4);
    this._taps.forEach((tap, index) => {
      tap.connect(merger, 0, index);
    });
    merger.connect(renderer.input);
    const splitter = ctx.createChannelSplitter(2);
    renderer.output.connect(splitter);
    const left = ctx.createGain();
    const right = ctx.createGain();
    splitter.connect(left, 0);
    splitter.connect(right, 1);
    left.connect(this.left);
    right.connect(this.right);
    this._binauralMerger = merger;
    this._binauralSplitter = splitter;
    this._binauralLeft = left;
    this._binauralRight = right;
  }

  private _applyLayout(): void {
    const taps = foaCanonicalTaps(this._order, this._normalization);
    this._splitter.disconnect();
    taps.forEach((tap, index) => {
      const node = this._taps[index];
      node.gain.value = tap.gain;
      this._splitter.connect(node, tap.inputIndex, 0);
    });
  }

  private _applyPose(): void {
    this._renderer?.setRotationMatrixFromCamera(
      foaOrientationMatrix(this._yawDeg, this._pitchDeg),
    );
  }

  /** Target gains for the current mode; binaural stays 0 until it is ready. */
  private _targetGains(): { stereo: number; binaural: number } {
    switch (this._mode) {
      case "binaural":
        return this._binauralState === "ready"
          ? { stereo: 0, binaural: 1 }
          : { stereo: 1, binaural: 0 };
      case "stereo":
        return { stereo: 1, binaural: 0 };
      default:
        return { stereo: 0, binaural: 0 };
    }
  }

  private _applyGains(immediate = false): void {
    const target = this._targetGains();
    if (!this._realtime || immediate) {
      // No transition: either an offline render (one program, one fixed gain,
      // no automation) or the graph's initial state.
      this._fade = {
        stereoFrom: target.stereo,
        stereoTo: target.stereo,
        binauralFrom: target.binaural,
        binauralTo: target.binaural,
        startedAt: this._context.currentTime,
        duration: 0,
      };
      this._setGain(this._stereoLeft, target.stereo);
      this._setGain(this._stereoRight, target.stereo);
      this._setGain(this._binauralLeft, target.binaural);
      this._setGain(this._binauralRight, target.binaural);
      return;
    }
    this._fadeTo(target);
  }

  /**
   * Complementary linear fade.
   *
   * Both sides ramp from their current value to opposite targets over the same
   * interval, so their sum stays 1 for the whole ramp. A retarget cancels the
   * pending ramp and re-seeds from the value reached so far, which keeps the
   * signal continuous when the user flips programs rapidly.
   */
  private _fadeTo(target: { stereo: number; binaural: number }): void {
    const now = this._context.currentTime;
    const current = this._currentGains(now);
    const pairs: Array<{ node: GainNode | null; from: number; to: number }> = [
      { node: this._stereoLeft, from: current.stereo, to: target.stereo },
      { node: this._stereoRight, from: current.stereo, to: target.stereo },
      {
        node: this._binauralLeft,
        from: current.binaural,
        to: target.binaural,
      },
      {
        node: this._binauralRight,
        from: current.binaural,
        to: target.binaural,
      },
    ];
    const duration = this._fadeSeconds;
    this._fade = {
      stereoFrom: current.stereo,
      stereoTo: target.stereo,
      binauralFrom: current.binaural,
      binauralTo: target.binaural,
      startedAt: now,
      duration,
    };
    for (const { node, from, to } of pairs) {
      if (!node) {
        continue;
      }
      const param = node.gain;
      param.cancelScheduledValues(now);
      param.setValueAtTime(from, now);
      if (duration > 0 && from !== to) {
        param.linearRampToValueAtTime(to, now + duration);
      } else {
        param.value = to;
      }
    }
  }

  /** Gain pair at `now`, derived from the tracked ramp rather than the nodes. */
  private _currentGains(now: number): { stereo: number; binaural: number } {
    const fade = this._fade;
    if (!fade || fade.duration <= 0) {
      return { stereo: fade?.stereoTo ?? 0, binaural: fade?.binauralTo ?? 0 };
    }
    const elapsed = now - fade.startedAt;
    if (elapsed >= fade.duration) {
      return { stereo: fade.stereoTo, binaural: fade.binauralTo };
    }
    const progress = Math.max(0, elapsed) / fade.duration;
    return {
      stereo: fade.stereoFrom + (fade.stereoTo - fade.stereoFrom) * progress,
      binaural:
        fade.binauralFrom + (fade.binauralTo - fade.binauralFrom) * progress,
    };
  }

  private _setGain(node: GainNode | null, value: number): void {
    if (!node) {
      return;
    }
    node.gain.cancelScheduledValues(0);
    node.gain.value = value;
  }
}
