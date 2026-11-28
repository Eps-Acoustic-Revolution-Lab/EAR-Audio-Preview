import "./loudnessComponent.css";
import Component from "../../component";
import { ContextMenu } from "../contextMenu/contextMenu";
import LoudnessService from "../../services/loudnessService";
import PlayerService from "../../services/playerService";
import AnalyzeSettingsService from "../../services/analyzeSettingsService";
import SequenceFeatureService from "../../services/sequenceFeatureService";
import LoudnessPane from "./loudnessPane";
import LoudnessAnalysisState from "./loudnessAnalysisState";
import { EventType } from "../../events";

/**
 * Loudness workspace pane: compact inline chart + expandable fullscreen overlay.
 *
 * Both panes are handed the same `LoudnessAnalysisState`, so the render label,
 * the busy status and the two lane errors are identical inline and expanded;
 * the underlying render cache is shared by the services they both read.
 */
export default class LoudnessComponent extends Component {
  private _overlay: HTMLElement;
  private _inlinePane: LoudnessPane;
  private readonly _analysisState: LoudnessAnalysisState;

  constructor(
    containerEl: HTMLElement,
    loudnessService: LoudnessService,
    playerService: PlayerService,
    analyzeSettingsService: AnalyzeSettingsService,
    audioBuffer: AudioBuffer,
    sequenceFeatureService: SequenceFeatureService | null,
    analysisState?: LoudnessAnalysisState,
  ) {
    super();

    containerEl.innerHTML = `
      <div class="loudnessHost">
        <div class="loudnessHost__inline">
          <button type="button" class="loudnessHost__expandBtn" title="Expand">\u2197</button>
          <div class="js-loudnessInlineMount"></div>
        </div>
        <div class="loudnessHost__overlay hidden" role="presentation">
          <div class="js-loudnessOverlayMount"></div>
        </div>
      </div>`;

    const inlineMount = containerEl.querySelector(
      ".js-loudnessInlineMount",
    ) as HTMLElement;
    const overlayMount = containerEl.querySelector(
      ".js-loudnessOverlayMount",
    ) as HTMLElement;
    const expandBtn = containerEl.querySelector(
      ".loudnessHost__expandBtn",
    ) as HTMLButtonElement;
    this._overlay = containerEl.querySelector(
      ".loudnessHost__overlay",
    ) as HTMLElement;

    const closeOverlay = () => {
      this._overlay.classList.add("hidden");
    };

    // One state object for both panes: they share the analysis pass, the render
    // label and the two lane errors. An injected state (when the owner already
    // built one with the FOA settings source) takes precedence.
    this._analysisState =
      analysisState ??
      new LoudnessAnalysisState({
        services: {
          loudness: loudnessService,
          sequence: sequenceFeatureService,
        },
      });
    if (!analysisState) {
      this._register({ dispose: () => this._analysisState.dispose() });
    }

    this._inlinePane = this._register(
      new LoudnessPane(
        inlineMount,
        loudnessService,
        playerService,
        analyzeSettingsService,
        audioBuffer,
        "inline",
        undefined,
        sequenceFeatureService,
        this._analysisState,
      ),
    ) as LoudnessPane;

    const overlayPane = this._register(
      new LoudnessPane(
        overlayMount,
        loudnessService,
        playerService,
        analyzeSettingsService,
        audioBuffer,
        "fullscreen",
        { onExitFullscreen: closeOverlay },
        sequenceFeatureService,
        this._analysisState,
      ),
    );

    const openOverlay = () => {
      this._overlay.classList.remove("hidden");
      overlayPane.scheduleRedraw();
    };

    this._addEventlistener(expandBtn, "click", openOverlay);
    const contextMenu = this._register(new ContextMenu());

    this._addEventlistener(inlineMount, "contextmenu", (ev: MouseEvent) => {
      contextMenu.open(ev, [{ label: "Fullscreen", action: openOverlay }]);
    });
    this._addEventlistener(this._overlay, "contextmenu", (ev: MouseEvent) => {
      contextMenu.open(ev, [
        { label: "Exit fullscreen", action: closeOverlay },
      ]);
    });

    this._addEventlistener(document, "keydown", (e: KeyboardEvent) => {
      if (e.code === "Escape" && !this._overlay.classList.contains("hidden")) {
        // Mark Esc as consumed so global listeners (onboarding tour) know
        // this keypress closed the fullscreen overlay, not the tour.
        e.preventDefault();
        closeOverlay();
      }
    });

    this._addEventlistener(document, EventType.WORKSPACE_ACTIVE_PANE, ((
      ev: Event,
    ) => {
      const pane = (ev as CustomEvent<{ pane: string }>).detail?.pane;
      if (pane === "loudness") {
        requestAnimationFrame(() => this._inlinePane.scheduleRedraw());
      }
    }) as EventListener);
  }

  override dispose() {
    super.dispose();
  }
}
