# EAR Monitor (macOS Native) — UI Master Review (v2 Parity, 60Hz & Apple HIG Overhaul)

## Scope & Reference Alignment

Standalone native Rust macOS monitoring cockpit (`apps/ear-macos-monitor/`) upgraded to 1:1 visual, mathematical, and ergonomic parity with the EAR Audio Preview extension and Apple macOS Human Interface Guidelines.

### Reference Sources Mirrored 1:1
- `src/webview/components/liveMeters/liveMonitoringBarComponent.ts` — Polar semicircle Channel Stage lattice & 5-band trapezoidal dot-matrix geometry
- `src/webview/components/liveMeters/phaseCorrelationSpectrumComponent.ts` — Continuous log-frequency phase correlation curve (`ρ(f) ∈ [-1, +1]`), emerald/crimson fills, zero-crossing split stroke, vertical broadband bar
- `src/webview/components/liveMeters/spectralAnalyzerComponent.ts` & `goniometerComponent.ts` & `levelMeterComponent.ts` — Spectral peak chase display, 3-mode sound field dot-matrix (`Polar Sample`, `Polar Level`, `Lissajous`), clipped LED level meter columns
- `src/webview/components/curveCorrection/{curveCorrectionOverlayComponent,parametricEqEditorComponent}.ts` — Interactive biquad curve editor, draggable handles, Q scroll wheel, AutoEq catalog search & equalize
- `src/webview/components/settingTab/settingTabComponent.ts` — Categorized Settings sidebar & live persistence

## 9-Point Resolution Checklist

1. **Boundary-Perfect Dot-Matrix Fill & Clipping**:
   - Every canvas (`polar_stage.rs`, `band_deck.rs`, `goniometer_view.rs`, `corr_curve_view.rs`, `spectrum_view.rs`, `level_meter.rs`, `loudness_view.rs`, `autoeq_canvas.rs`) uses `painter.with_clip_rect(...)`.
   - `polar_stage.rs`: Exact semicircle lattice with `pitch = 5.8`, `cell_sz = 4.0`, `inner_clip_r = HUB_RADIUS + half_diag + 1.0`, `outer_clip_r = max_r - half_diag - 0.5`, `dy_start = half_cell + 1.2` — zero edge gaps, zero bleed past dome arc or baseline.
   - `band_deck.rs`: Symmetrically centered per-band column lattice clipped to each band trapezoid (`left_ok && right_ok` inset by half-cell + margin along sloped skirts) + `painter.with_clip_rect(band_clip)`.
2. **Continuous Smooth CORR Curve (`corr_curve_view.rs`)**:
   - Replaced 32-bar vertical bar chart completely with 128-point log-frequency (`20 Hz..20 kHz`) continuous curve backed by `parity_ballistics::compute_rho_curve_from_spectra` (Modified Akima + Quintic B-Spline).
   - Translucent emerald gradient + dot-matrix hatch above `0`, translucent crimson gradient + dot-matrix hatch below `0`, exact zero-crossing polyline interpolation, vertical broadband correlation bar, `CORR` numeric readout, and interactive hover crosshair.
3. **1:1 Extension Interpolation & Smoothing Parity**:
   - Wired `TelemetrySnapshot` fields from `parity_ballistics`: `spectrum_peak_display_db`, `phase_corr_curve`/`phase_corr_valid`, `polar_level_rms`/`polar_level_display_scale`, and 3-mode Sound Field (`Sample | Level | Lissajous`).
4. **Zero Square Corners on Rounded Controls (`pixel_theme.rs`, `pixel_icons.rs`, `pixel_canvas.rs`)**:
   - Set `expansion = 0.0` and uniform `Rounding::same(RADIUS_SM)` across all 5 `egui` widget visual states (`noninteractive`, `inactive`, `hovered`, `active`, `open`).
   - Replaced tight `ui.painter_at(rect)` stroke clipping on rounded buttons with `paint_rounded_pill_shell(ui.painter(), rect, radius, fill, stroke)` shrinking by `0.5px` so 1px border + AA corners stay strictly inside bounds with solid composited fills.
   - Clipped `PixelRipple` to rounded-rect interior (`rounded_rect_contains`).
5. **macOS Settings (`Cmd+,`) + Headphone EQ / AutoEq (`Cmd+Shift+E`)**:
   - `settings_window.rs`: Centered macOS HIG preferences sheet with dimmed scrim, 5 uniform sidebar categories (`Spectrum`, `Sound Field`, `Levels & Loudness`, `Filters & Crossover`, `Audio I/O`), live-bound to `AppSettings` and persisted atomically to `~/Library/Application Support/EAR Monitor/settings.json`.
   - `autoeq_window.rs` + `autoeq_canvas.rs`: Centered macOS HIG EQ studio sheet with interactive draggable handles (Fc/Gain) + scroll-wheel Q adjustment, live background `AutoEqClient` (`https://autoeq.app`), measurement/target pickers, one-click Equalize, Preamp groove slider, Bypass/Listen Match toggles, band table (`PK`/`LS`/`HS`), and local `.txt`/`.json` preset import/save/load/delete.
6. **Hardware Groove Sliders (`groove_slider.rs`)**:
   - Recessed dark groove (`SURFACE_0`), crisp `1px` bezel (`#353d44`), subtle inner top shadow, illuminated active fill bar, optional `0 dB` center notch, circular specular thumb, `tabular-nums` monospace readout, Shift fine-drag, and double-click reset. Applied to Master Out, Generator Level, HPF, LPF, Limiter Ceiling, File Seek, Settings, and EQ bands.
7. **Official `ear_audio.png` Icon (`app_icon.rs`)**:
   - Embedded repo `ear_audio.png` (512×512 RGBA) via `include_bytes!("../../../../ear_audio.png")` + `png` decoder into both `ViewportBuilder::with_icon(...)` and top macOS toolbar emblem, matching multi-res `AppIcon.icns` in `EAR Monitor.app`.
8. **Global 60Hz Refresh Cadence & `--bench-ui-60hz` (`app.rs`, `bench_ui.rs`)**:
   - Steady `16.667 ms` (`Duration::from_nanos(16_666_667)`) repaint cadence with `vsync: true` while visible.
   - Headless 180-frame `--bench-ui-60hz` benchmark measures real `EarMonitorApp::render_ui_frame` + `ctx.tessellate`: **`mean ~0.20 ms`** (`1.2%` of the 16.67 ms budget, `< 2.0 ms` target).
9. **Apple macOS Native HIG Hierarchy & Shortcuts**:
   - Full macOS shortcut map: `Cmd+,` (Settings), `Cmd+Shift+E` (Headphone EQ / AutoEq), `Cmd+O` (native macOS Open File dialog), `Cmd+R` (Reset Loudness/Peaks), `Cmd+M` (Mute), `Space` (Play/Pause), `Cmd+W` (Close active sheet/window), `Cmd+Q` (Quit), `Esc` (Dismiss sheet), `1..6` (Channel modes).
   - Native SF Pro (`SFNS.ttf`), SF Mono (`SFNSMono.ttf`), and CJK (`Arial Unicode.ttf`) typography.

## Visual Inspection Iterations

- **Iteration 1**: Captured all 4 screenshots and inspected via `read_file`. Caught horizontal layout overflow in `Settings` and `AutoEq` `ScrollArea` panes (missing inner `ui.vertical`), tight spacing between `"Phase Correlation"` title and `+1` tick, and reversed RTL ordering of segmented pills inside `setting_row`.
- **Iteration 2**: Fixed modal sheet centering + scrim, added inner `ui.vertical` containers, adjusted CORR plot top inset, tightened Channel Stage outer dot ring, switched `preview_capture.rs` to lossless compressed `png::Encoder`, and corrected left-to-right pill ordering in `Settings`. Re-captured and visually verified all 4 screenshots.
