import { PIXEL_ICON_SLIDERS, pixelIconSvg } from "../../utils/pixelIcons";

export function buildWebviewRootHtml(fabLoadRingRadiusPx: number): string {
  return `
      <div id="stickyHeaderChrome" class="stickyHeaderChrome">
        <div class="workspaceChrome">
          <div
            id="workspaceStrip"
            class="workspaceChrome__tabs"
            role="tablist"
            aria-label="Visualization mode"
          >
            <div class="workspaceChrome__focus earEqSlidingFocus" aria-hidden="true"></div>
            <button
              type="button"
              class="workspacePane__tab js-paneSelect-stft"
              role="tab"
              aria-selected="false"
              aria-controls="deckStft"
              id="tabStft"
            >STFT</button>
            <button
              type="button"
              class="workspacePane__tab js-paneSelect-liveSpec"
              role="tab"
              aria-selected="false"
              aria-controls="deckLive"
              id="tabLiveSpec"
            >Live Spec</button>
            <button
              type="button"
              class="workspacePane__tab js-paneSelect-edit"
              role="tab"
              aria-selected="false"
              aria-controls="deckEdit"
              id="tabEdit"
            >Edit &amp; Export</button>
            <button
              type="button"
              class="workspacePane__tab js-paneSelect-loudness"
              role="tab"
              aria-selected="false"
              aria-controls="deckLoudness"
              id="tabLoudness"
            >Loudness</button>
          </div>
          <button
            type="button"
            class="workspaceChrome__meterToggle js-toggleLevelMeter"
            aria-pressed="false"
            aria-label="Toggle level meter"
            title="Level meter"
          >
            <svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
              <rect x="4" y="10" width="4" height="10" rx="1"/>
              <rect x="10" y="4" width="4" height="16" rx="1"/>
              <rect x="16" y="13" width="4" height="7" rx="1"/>
            </svg>
          </button>
          <button
            type="button"
            class="workspaceChrome__settingsBtn js-openTour"
            aria-label="Open getting-started guide"
            title="Getting started guide"
          >
            <span class="workspaceChrome__helpGlyph" aria-hidden="true">?</span>
          </button>
          <button
            type="button"
            class="workspaceChrome__settingsBtn js-openSettings"
            aria-label="Pane settings"
            aria-haspopup="dialog"
            aria-expanded="false"
            aria-controls="settingsOverlay"
            title="Settings (⌘/)"
          >
            ${pixelIconSvg(PIXEL_ICON_SLIDERS, "workspaceChrome__settingsIcon", 16)}
          </button>
        </div>
      </div>
      <div id="mainVisualizer" class="mainVisualizer">
        <div class="mainVisualizer__vizColumn">
          <div id="waveBand" class="waveBand">
            <div class="waveBand__channels"></div>
            <div class="waveBand__resizeHandle" title="Drag to resize waveform height" aria-hidden="true"></div>
          </div>
          <div id="graphDeck" class="graphDeck">
            <div
              id="deckStft"
              class="graphDeck__pane graphDeck__pane--stft"
              role="tabpanel"
              aria-labelledby="tabStft"
              hidden
            >
              <div class="graphDeck__body">
                <div id="stftGraphMount" class="graphDeck__graph workspacePane__graph" hidden></div>
              </div>
            </div>
            <div
              id="deckLive"
              class="graphDeck__pane graphDeck__pane--live"
              role="tabpanel"
              aria-labelledby="tabLiveSpec"
              hidden
            >
              <div class="graphDeck__body">
                <div id="liveSpecGraphMount" class="graphDeck__graph workspacePane__graph" hidden></div>
              </div>
            </div>
            <div
              id="deckEdit"
              class="graphDeck__pane graphDeck__pane--edit"
              role="tabpanel"
              aria-labelledby="tabEdit"
              hidden
            >
              <div class="graphDeck__body">
                <div id="editGraphMount" class="graphDeck__graph workspacePane__graph" hidden></div>
              </div>
            </div>
            <div
              id="deckLoudness"
              class="graphDeck__pane graphDeck__pane--loudness"
              role="tabpanel"
              aria-labelledby="tabLoudness"
              hidden
            >
              <div class="graphDeck__body">
                <div id="loudnessGraphMount" class="graphDeck__graph workspacePane__graph" hidden></div>
              </div>
            </div>
          </div>
        </div>
        <div id="meterColumnResizeHandle" class="meterColumnResizeHandle" title="Drag to resize level meter width" aria-hidden="true"></div>
        <div id="liveMetersRight"></div>
      </div>
      <div id="settingsOverlayMount"></div>
      <div id="keyboardShortcutsOverlay"></div>
      <div id="onboardingTourMount"></div>
      <div id="curveCorrectionOverlayMount"></div>
      <div id="transportDock" class="transportDock"></div>
      <div id="viewportLoader" class="viewportLoader" hidden aria-hidden="true">
        <canvas class="viewportLoader__canvas"></canvas>
        <div class="viewportLoader__readout">
          <span class="viewportLoader__pct js-viewportLoaderPct">0%</span>
          <span class="viewportLoader__stage js-viewportLoaderStage">LOADING STREAM</span>
        </div>
      </div>
      <div id="viewportRippleHost" class="viewportRippleHost" aria-hidden="true"></div>
      <div id="settingsDock" class="settingsDock">
        <div id="metaPopoverMount"></div>
        <button
          type="button"
          class="settingsDock__fab js-settingsFab"
          id="settingsFab"
          aria-label="Audio info"
          aria-busy="false"
          disabled
          title="Loading audio…"
        >
          <svg
            class="settingsDock__fabRingSvg settingsDock__fabRingSvg--hidden"
            viewBox="0 0 52 52"
            width="52"
            height="52"
            aria-hidden="true"
            focusable="false"
          >
            <circle
              class="settingsDock__fabRingTrack"
              cx="26"
              cy="26"
              r="${fabLoadRingRadiusPx}"
              fill="none"
              stroke-width="2"
            />
            <circle
              class="settingsDock__fabRingBar"
              cx="26"
              cy="26"
              r="${fabLoadRingRadiusPx}"
              fill="none"
              stroke-width="2.75"
              stroke-linecap="round"
              transform="rotate(-90 26 26)"
            />
          </svg>
          <span
            class="settingsDock__fabPercent js-settingsFabPercent"
            aria-hidden="true"
          >0%</span>
          <span class="settingsDock__fabIcon" aria-hidden="true">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" xmlns="http://www.w3.org/2000/svg">
              <line x1="4" y1="7" x2="20" y2="7"/>
              <line x1="4" y1="12" x2="16" y2="12"/>
              <line x1="4" y1="17" x2="12" y2="17"/>
            </svg>
          </span>
        </button>
      </div>
    `;
}
