# EAR Audio Preview — Frontend Design Master & UI Performance Audit

Branch: `feat/rust-backend-switch` (base `755ee29`)
Scope: Unified Single-File Panel (`src/webview/styles/**`, `src/webview/components/**`) and Multi-File Comparison Panel (`src/webview/comparison/**`).

## 1. Visual Grammar & Design Token Unification

| Dimension | Before | After |
| --- | --- | --- |
| Radius scale | Flat undifferentiated `2px`/`3px`/`4px` + scattered arbitrary radii (`1px`, `1.5px`, `2px`, `3px`, `4px`) | Strict 3-step hardware scale in `src/webview/styles/earEqTokens.css`: `--r-1: 6px` (controls), `--r-2: 10px` (panels/cards), `--r-3: 14px` (elevated overlays/docks), `--r-full: 9999px` (circular FABs/LEDs) |
| Surface ladder | Flat matte black with zero subtle depth differentiation; dot-grid noise leaked behind text on `.comparisonChrome`, `.comparisonTransport`, and `.keyboardShortcutsOverlay__title` | Calibrated 5-level studio ladder (`--surface-0` canvas well `#070809` -> `--surface-1` panel `#0c0e0e` -> `--surface-2` control `#141717` -> `--surface-3` hover `#1c2020` -> `--floating-bg` translucent overlay) + subtle top specular hairline (`--edge-specular`) and zero dot-grid behind copy |
| Typography | Tracked-out `ALL CAPS` micro-labels on tabs, toggles, buttons, card tags, and section headers | Two-font system (`--font-ui` Inter/system sans, `--font-mono` JetBrains Mono/SF Mono for technical telemetry), locked 4-step dashboard scale (`10px`/`11px`/`12px`/`13.5px`), sentence-case UI labels, `font-variant-numeric: tabular-nums` enforced on live numeric readouts |
| Nested card cages | Bordered `panelRow` boxes nested inside bordered `panelCard` inside modal dialogs; 5 separate boxed metric badges in Loudness summary | De-caged `panelRow` inside `panelCard` (clean whitespace & subtle surface tint); Loudness summary unified into one hairline-separated readout bar (`Program | LUFS-I | LRA | PLR | Max dBTP`) |
| Single-File <-> Comparison alignment | Comparison tabs used hard border box, different chrome height/padding, dot-grid header/dock, uppercase `MONITOR` header, and `WINDOW TYPE` segmented control wrapped `Tri` onto an orphan second row | Both panels share `36px` solid matte chrome, sentence-case tabs with unified `.workspaceChrome__focus` sliding focus indicator, matching `Monitor`/`Transport` popovers, and balanced 2-column + full-width segmented grid in Comparison Settings with zero orphan wraps |
| Layout collisions fixed | Bottom-left Meta/Transport FABs overlapped `Analyze chroma & melody` button & status bar on Single-File Loudness pane | Added `136px` left safe-area clearance on `.harmonicTimeline` (full-width restored in fullscreen overlay) |

## 2. First-Principles Information Density (Hint & Clutter Reduction)

Removed decorative UI chrome and explanatory prose so direct-manipulation instruments (Channel Stage polar pad, Bandpass & Crossovers canvas, Filter curves, Region Trim bar, EQ canvas) speak for themselves:

- **Settings Overlay & Left Rail** (`settingsOverlayComponent.css`, `settingTabComponent.ts`, `comparisonSettings.ts`): removed decorative `01`/`02`/`03` and `::` prefixes, redundant `[STFT]`/`[LOUDNESS]` header badge beside the title, fake `ACTIVE SIGNAL` tag in the color-theme preview stage, and `STFT parameters apply on redraw` footer prose.
- **Analyze Settings** (`analyzeSettingsComponent.ts`, `analyzeSettingsComponent.css`): removed decorative ALL-CAPS right-hand card tags (`TIME · WAVEFORM`, `STFT · FILTERBANK`, `INTENSITY SCALE`, `LIVE ENGINE`, etc.).
- **Player Settings** (`playerSettingsComponent.ts`, `playerSettingsComponent.css`): removed `Drag cutoffs · click HPF/LPF tags`, `Mutes playback when the level meter peak exceeds the ceiling threshold.`, `Angles only affect Binaural...`, and condensed the 3-line FOA prose block into a single factual contract line (`Manual 4ch routing (not assumed to be ambisonic; FuMa is not supported).`).
- **Transport Popover & EQ Strip** (`transportFabComponent.css`, `eqMonitorStripComponent.ts`, `curveCorrectionOverlayComponent.ts`): hid redundant `MONITOR`/`SEEK` uppercase eyebrows, shortened `No profile — click to set` -> `No profile`, `BYPASS` -> `Bypass`, `LIVE PREVIEW` -> `Preview`, and removed idle `Drag handles · Wheel adjusts Q` prose clutter (live band/preamp telemetry remains).
- **Loudness & Harmonic Timeline** (`loudnessPane.ts`, `harmonicTimeline.ts`): changed redundant `Source Source` label to `Program Source`; removed verbose idle `Optional · one predominant melody, not polyphonic transcription` and post-analysis explanatory caption.
- **Multi-File Comparison** (`comparisonFileLoader.ts`, `comparisonAlignment.ts`): shortened permanent status disclaimer `3 / 8 audio files · analysis uses original decoded signals` -> `3 / 8 audio files`; removed two explanatory paragraphs from the Align modal dialog so Reference/Target selectors, live output readout, polarity toggle, and action buttons lead directly.

## 3. Motion System & CSS Hygiene

- **Zero `transition: all`** across all 32 CSS files under `src/webview/` (verified mechanically).
- Explicit GPU-friendly transition properties (`transform`, `opacity`, `background-color`, `border-color`, `color`, `box-shadow`) calibrated to `90ms` press / `150ms` micro / `210ms` surface enter with `cubic-bezier(0.22, 1, 0.36, 1)`.
- Added smooth state-change feedback on EQ bypass dimming, FOA route badge transitions, tab sliding indicator, overlay backdrop/surface scale+fade, and comparison track active/focus/hover actions.
- Full `@media (prefers-reduced-motion: reduce)` support across all token, layout, overlay, transport, and comparison stylesheets.
- Eliminated oversized CSS files (> 1,000 lines) with zero code comments in all edited/created CSS & TS modules:
  - `src/webview/components/liveMeters/liveMeters.css`: **1,539L -> 517L** (split with `workspaceLayout.css` 471L and `liveMonitoringBar.css` 518L).
  - `src/webview/comparison/comparison.css`: **1,528L -> 797L** (split with `comparisonTransport.css` 500L and `comparisonSettings.css` 343L; eliminated 5x duplicated `:not(...)` button selectors).

## 4. Frontend Runtime Performance Optimizations & Measurements

### Optimizations Implemented
1. **Comparison 60fps rAF HUD caching & GPU meter scaling** (`src/webview/comparison/comparisonTransportHud.ts`, `src/webview/comparison/comparisonApp.ts`):
   - Extracted `ComparisonTransportHud` (also shrinking `comparisonApp.ts` from 2,396L to 2,354L).
   - Cached all 7 transport/meter DOM nodes once at mount (zero `querySelector` calls per rAF frame).
   - Dirty-checked play state, duration, time, seek percentage, playhead progress, peak levels, and overload flags so idle frames execute **zero DOM mutations**.
   - Switched live L/R meter bars from layout-triggering `style.width` to GPU-composited `transform: scaleX(...)` with `will-change: transform`.
2. **Theme-cached `getComputedStyle` reads**:
   - Cached resolved colors and invalidated on `UI_THEME_CHANGE_EVENT` in `src/webview/components/loudness/harmonicTimeline.ts`, `src/webview/components/loudness/loudnessPane.ts` (3x per redraw eliminated), and `src/webview/components/knob/knobComponent.ts`.
3. **CSS Paint/Layout Containment**:
   - Added `contain: layout style paint` on isolated live/canvas surfaces (`.panelVisual`, `.waveBand__channel`, `.levelMeter__canvasWrap`, `.goniometerComponent`, `.spectralAnalyzerComponent`, `.phaseCorrelationSpectrumComponent`, `.lmStage__polarWrap`, `.lmBandDeck__visual`, `.loudnessComponent__canvasWrap`, `.comparisonWave__row`, `.comparisonFigure`, `.comparisonMeter__bars`, `.editExport__waveMount`).

### Measured Before vs After (`npm run bench:size` & `npm run bench`)

| Metric | Before (`755ee29`) | After | Delta |
| --- | ---: | ---: | ---: |
| `audioPreview.js` (gzip) | 723.1 KiB | 714.3 KiB | **-8.8 KiB** |
| `comparison.js` (gzip) | 594.8 KiB | 586.3 KiB | **-8.5 KiB** |
| `dist` total (gzip) | 3,169.3 KiB | 3,152.0 KiB | **-17.3 KiB** |
| Max CSS file line count | 1,539 lines | 797 lines | **-48.2%** |
| `transition: all` count | 0 | 0 | Clean |
| `anim.fftFramePrep.1024to300` | 0.0472 ms | 0.0474 ms | Parity |
| `liveBallistics.emaFrame300` | 0.0005 ms | 0.0005 ms | Parity |
| `spectralPeakDisplay.frame300` | 0.0026 ms | 0.0025 ms | -3.8% |
| `phaseCorrelation.fft2048` | 0.0517 ms | 0.0505 ms | -2.3% |

## 5. Verification Gates

- `npm run typecheck`: PASS
- `npm run lint-check`: PASS
- `npm run format-check`: PASS
- `npm test`: PASS (`151/151` suites, `1430` passed, `1` skipped, `0` failed)
- `npm run webpack`: PASS (extension, web extension, `audioPreview.js`, `comparison.js`, workers)
- `node scripts/guards/run-all.mjs`: PASS (`6/6` checks, `0` violations, `6` ratchet improvements)
