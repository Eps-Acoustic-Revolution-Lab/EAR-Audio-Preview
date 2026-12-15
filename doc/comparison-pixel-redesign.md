# Multi-File Comparison Pixel & Dot-Matrix Hardware Redesign

## Problem Statement

Multi-File Comparison previously read like a generic Linear/SaaS dashboard rather than part of the EAR Audio Preview studio hardware family:

- **SaaS Left-Border Card Chrome**: `.comparisonWave__row` used `border-left: 3px solid var(--track-color)` nested around bordered `.canvasBox` children, paired with neon green/cyan/orange track text everywhere.
- **Stacked Top Chrome & Orphan Status**: Track tabs sat above pane tabs inside a floating rounded box, with an orphan `3 / 8 audio files` line above the waveform (~115px of chrome before audio content).
- **Hidden State & Orphan Legend**: Muted tracks hid their speaker icons until hover, forcing users to scan a floating raw text legend stranded in empty black space below fixed-height 260px STFT cards.
- **Uncalibrated Oscilloscope Surfaces**: Loudness charts lacked horizontal reference hairlines, Y-axis scale plates, and time rulers; the floating transport dock used a flat generic bar with a blank meter rectangle.

## Visual & Functional Alignment with Single-File View

1. **Unified Flush Studio Chrome (`comparison.css`, `comparisonPixelArt.ts`)**:

   - Promoted `.comparisonTabs` (`STFT`, `Live Spec`, `Edit & Export`, `Loudness`) to the top 36px hairline rail matching Single-File View pixel-for-pixel, embedding `[data-status]` as a compact dot-matrix mono telemetry readout inline beside crisp 24×24 pixel-art hardware tools (`+`, `Align`, `Settings`, `?`, `Shortcuts`).
   - Replaced SaaS track tabs with a recessed dot-matrix channel patch-bay (`.comparisonTracks`), giving each channel a `01`/`02`/`03` mono index, crisp square phosphor pixel LED socket (`border-radius: 1px`) with focused double-ring bezel, neutral high-contrast filenames, crisp pixel-art speaker/reload/close icons, micro `triggerPixelMatrixRipple` tactile feedback, and persistent amber muted-speaker illumination so mute state is immediately self-explanatory without hovering.

2. **Oscilloscope Waveform & STFT Modules (`comparisonFigures.css`, `waveformStrip.ts`, `comparisonApp.ts`)**:

   - Removed `border-left: 3px solid var(--track-color)` and double card-in-card borders completely.
   - Built a flush waveform channel chassis with a 24px dot-matrix header plate (square phosphor LED + neutral mono track name + `48 kHz · 2ch · 4.00 s` telemetry), studio-calibrated phosphor waveform color (`phosphorWaveformColor`), and a full-width collapsed waveform drawer rail showing pixel LED pips for tucked tracks.
   - Upgraded STFT figures to dot-matrix oscilloscope wells with single-line headers (`track · dBFS` + compact scale telemetry), hairline time rulers, and viewport-aware display height (`computeStftDisplayHeight`) on desktop viewports so the 3-up spectrogram grid fills the canvas cleanly without dead black void.
   - Grounded `.comparisonLegend` as a recessed dot-matrix signal-bus bar with filled/hollow pixel LEDs reflecting active vs muted bus state.

3. **Calibrated Loudness Oscilloscope & Hardware Transport Console (`comparisonTransport.css`, `comparisonAlignment.css`, `comparisonSettings.css`)**:
   - Upgraded Loudness summary table to neutral high-contrast mono typography with square phosphor LEDs and dot-matrix header band, and added pixel-snapped `fillRect` horizontal reference hairlines (highlighting `-14 LUFS`), DOM Y-axis scale plates (`-6..-48`, `2k..80`, `MAX/MID/0.0`), and time axes to LUFS, F0, and Onset charts.
   - Sculpted `.comparisonTransport` into a centered floating studio console with dot-matrix chassis texture, 5-dot pixel grip latch, notched dot-tick seek groove, recessed obsidian LCD timecode well, square pixel-LED Loop switch, pixel-headphone Monitor trigger (aligned flush with the Monitor popover and pixel close icon), and a 14×2 dual-channel dot-matrix LED ladder meter visible at silence and illuminated under signal.
   - Harmonized Settings quick-bar and Alignment dialog with dot-matrix telemetry wells, pixel icons, and square pixel toggles.

## Guardrails & Verification

- **Strict Ownership**: Modified only `src/webview/comparison/**` and `doc/comparison-pixel-redesign.md`.
- **Line & Comment Discipline**: Extracted shared pixel-art, markup, and oscilloscope helpers into `comparisonPixelArt.ts` (`317L`) and figure styles into `comparisonFigures.css` (`515L`), shrinking `comparisonApp.ts` (`2354L → 2294L`) and `comparison.css` (`797L → 567L`). Zero new code comments in `.ts`/`.css`.
- **Performance & Accessibility**: Zero `transition: all`, full `@media (prefers-reduced-motion: reduce)`, CSS `contain: layout style paint`, preserved all DOM test contracts and rAF HUD caching.
- **Verification Gates**: `npm run typecheck`, `npm run lint-check`, `npm run format-check`, `npm test`, `npm run webpack`, and `node scripts/guards/run-all.mjs` all pass cleanly.
