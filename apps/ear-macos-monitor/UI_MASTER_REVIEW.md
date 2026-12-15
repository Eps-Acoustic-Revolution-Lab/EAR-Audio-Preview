# EAR Monitor (Native Rust macOS App) — UI Master Review

## 1. Visual Direction & `gemini-frontend-design` Critique

### Before (Initial `egui` Prototype)
- **Generic dark-slate neon dashboard**: Used navy `#090d14`/`#0d131e` chrome paired with competing neon cyan (`#38bdf8`), violet (`#a78bfa`), emerald (`#34d399`), and amber (`#f59e0b`) accents rather than EAR Audio Preview's restrained Obsidian Mono studio palette.
- **Button walls & nested card cages**: The bottom bar exposed 6 text buttons (`L/R | SWAP | L | R | MID | SIDE`), 10 separate band buttons (`SUB M ... AIR M`), and 9 conditioning buttons in two cluttered wrapped rows. The loudness section wrapped 6 readouts inside 6 individual bordered cards.
- **Verbose explanatory copy**: The top bar rendered multi-sentence prose hints (`"CoreAudio input feeds meters/DSP continuously..."`, `"Drop WAV/FLAC/MP3/M4A/OGG/SPH file into window..."`).
- **Missing EAR dot-matrix / pixel hardware DNA**: Analyzer cavities had flat fills with no phosphor dot-matrix lattice, zero pixel-art hardware icons, solid bar level meters, and hard binary state snaps without transition interpolation.
- **Per-frame `egui` allocations & CJK font gaps**: `spectrum_view.rs` allocated 95 `vec![...]` polygons per frame, `loudness_view.rs` allocated fresh trace `Vec<Pos2>` buffers per frame, and macOS CJK CoreAudio device names rendered as missing-glyph tofu boxes (`▢`).

### After (EAR Obsidian Mono Dot-Matrix Instrument)
Aligned directly to EAR Audio Preview's Single-File View design grammar (`earEqTokens.css`, `uiTheme.ts`, `pixelIcons.ts`, `dotMatrixCanvas.ts`, `liveMonitoringBarComponent.ts`, `levelMeterComponent.ts`, `goniometerComponent.ts`, `spectralAnalyzerComponent.ts`):

- **Obsidian Matte Surface Ladder**: `#070809` (`SURFACE_0` deep cavity), `#0c0e0e` (`SURFACE_1` module chassis), `#141717` (`SURFACE_2` hover plate), `#1c2020` (`SURFACE_3` active press), `#232827` (`EDGE_LINE` 1px borders), and subtle 1px top specular hardware highlights (`SPECULAR_TOP`).
- **3-Step Hardware Radius Ladder**: `4px` (`RADIUS_SM` pills/segments/handles), `8px` (`RADIUS_MD` oscilloscope wells/polar pad/band deck/meter cavity), and `12px` (`RADIUS_LG` instrument module frames).
- **3-Size Typography Discipline**: `10.0px` micro ticks/readouts, `11.5px` controls & labels, `13.5px` wordmark lead (`EAR Monitor`), with monospace tabular alignment on every live numeric readout and graceful macOS Unicode/CJK fallback (`/System/Library/Fonts/Supplemental/Arial Unicode.ttf`) eliminating tofu boxes on localized CoreAudio device names (`MacBook Pro麦克风`, `MacBook Pro扬声器`).
- **Semantic Restraint**: Primary phosphor silver-white (`#cfd6d3` / `#f7faf8`) carries geometry and active state; studio mineral emerald (`#4cb27e`), tungsten amber (`#c9a24b`), coral-crimson (`#cf5c5c`), and calm teal (`#5aa8a2`) appear only for semantic signal levels, phase polarity, limiter GR, and EBU R128 traces.

---

## 2. Single-File Alignment & Direct-Manipulation Instruments

| Instrument | Module | Lines | Single-File Parity & Key Features |
| :--- | :--- | ---: | :--- |
| Theme & Motion Tokens | `src/ui/pixel_theme.rs` | 274 | Obsidian Mono palette, 3-step radii, 1px specular top hairlines, segmented tracks, `exp_approach` / `ease_out_cubic`, CJK fallback font |
| Pixel-Art Hardware Icons | `src/ui/pixel_icons.rs` | 367 | 16 bit-packed 10×10 run-length-batched crisp icons (`BrandMark`, `Play`, `Pause`, `Loop`, `Mic`, `File`, `Wave`, `SpeakerOn`, `SpeakerMuted`, `SwapLr`, `SlidersEq`, `Refresh`, `Reset`, `Hpf`, `Lpf`, `Limiter`) |
| GPU Dot-Matrix & Scratch | `src/ui/pixel_canvas.rs` | 290 | `TextureOptions::NEAREST_REPEAT` 8×8 backdrop & 4×4 hatch GPU tiles (4 vertices/quad), `UiScratchBuffers` single-mesh area/hatch builders, click `PixelRipple`, dashed guides, obsidian label plates |
| Channel Stage Polar Pad | `src/ui/polar_stage.rs` | 472 | Interactive 180° semicircle chunky rounded-pixel dot matrix replacing 6 text buttons; direct sector click/hover (`STEREO`, `LEFT`, `RIGHT`, `MID`, `SIDE`), center pivot hub, top-right pixel `⇄` Swap toggle + crossing dashed arc, 160ms cubic ease-out mode transition, live directional envelope pulse, click ripple |
| Bandpass & Crossovers | `src/ui/band_deck.rs` | 425 | Interactive 5-band trapezoidal dot-matrix canvas (`20 / 60 / 240 / 900 / 5.0k / 24k Hz`) replacing 10 band buttons; live dancing spectrum energy cells inside active trapezoids, left-click solo/toggle, Shift/right-click mute (crimson dashed baseline), 160ms exponential height/glow transitions |
| Conditioning Console | `src/ui/matrix_bar.rs` | 378 | Unites `Channel Stage` (left), `Bandpass & Crossovers` (center), and 3 hairline-separated conditioning rows (HPF/LPF, Headphone EQ + Harman/Vocal/Match, Master Out + 0 dB + Limiter + GR micro-bar) |
| Dot-Matrix Level Meter | `src/ui/level_meter.rs` | 299 | Discrete twin-column segmented LED dot matrix with peak/RMS brightness separation, 2s peak-hold bar, clickable top clip capsules, `+6..-60 dB` groove ticks, segmented `L/R` / `M/S` switcher, compact tabular `R`/`P` footer |
| Log Spectrum Analyzer | `src/ui/spectrum_view.rs` | 249 | GPU-tiled dot-matrix backdrop, dashed dB/Hz reticle, single-mesh phosphor fill + dot-matrix hatch overlay, bright peak/main traces, segmented `Tilt dB/oct` & `Z/A` weighting, hover crosshair with obsidian label plate |
| Sound Field & Phase | `src/ui/goniometer_view.rs` | 414 | Polar upper-semicircle dome (`M`, `L`, `R`, `-OOP`, `+OOP`) + Lissajous full circle (`M`, `L`, `R`, `-S`, `+S`) over dot-matrix backdrop, segmented dot-matrix `CORR` bar, 32-band bipolar phase spectrum |
| Compact EBU R128 Strip | `src/ui/loudness_view.rs` | 231 | Single unified horizontal readout bar (`M`, `S`, `I`, `LRA`, `TP`, `PLR`) separated by 1px hairlines (zero nested cards), pixel `Reset` pill, dot-matrix `-14/-23/-36` LUFS history plot |
| Compact Hardware Header | `src/ui/top_bar.rs` | 368 | Single-line wordmark + segmented `Input`/`File`/`Generator` switcher with pixel icons, CoreAudio `In`/`Out` pickers + pixel refresh, live LED + `kHz` readout, zero verbose hint prose |
| App Shell & Preview Hook | `src/ui/app.rs`, `src/ui/preview_capture.rs`, `src/ui/theme.rs`, `src/ui/mod.rs` | 597 | Top-aligned 2-column central grid (`Spectrum` + `Loudness` | `Sound Field`) + right `Levels` rail + bottom monitoring console; zero-dependency pure-Rust PNG capture hook (`EAR_CAPTURE_SCREENSHOT`) via `ViewportCommand::Screenshot` |

---

## 3. Motion Physics & 60fps `egui` Performance Hygiene

- **Calibrated Transitions**:
  - `polar_stage.rs`: `160ms` `ease_out_cubic` crossfade across polar sector pixels between `from_mode` and `current_mode`, plus `32ms` attack / `135ms` release directional audio envelope pulse.
  - `band_deck.rs`: Exponential approach (`tau = 55ms`, ~160ms settle) on per-band trapezoid height and luminance, plus `26ms` attack / `120ms` release spectrum energy columns.
  - `PixelRipple`: Bounded 24-cell radial dot-matrix click feedback (`340ms` Gaussian-sine envelope) on polar pad and bandpass deck interactions.
- **GPU & Allocation Hygiene**:
  - Dot-matrix backdrops (`8×8` pitch) and spectrum hatch fills (`4×4` pitch) upload once to `egui::TextureHandle` with `TextureOptions::NEAREST_REPEAT` — rendering any plot backdrop takes **1 textured quad (4 vertices, 2 triangles)** instead of thousands of `RectShape`s.
  - `spectrum_view.rs` replaces 95 per-frame `vec![...]` polygon allocations with 2 single triangle-strip `Mesh`es built via reusable `UiScratchBuffers` (`spectrum_main`, `spectrum_peak`, `vertices`, `indices`).
  - `loudness_view.rs` reuses `scratch.loudness_m` and `scratch.loudness_s` buffers across frames.
  - Pixel icons coalesce horizontal adjacent lit pixels into run-length rectangles, cutting icon quad count by ~60%.

---

## 4. Visual Verification & Defects Caught on Real Rendered Screenshots

Real 2× Retina OpenGL screenshots were captured directly from the compiled `ear-macos-monitor` binary via `EAR_CAPTURE_SCREENSHOT` across three live audio states (`default` stereo pink noise, `mid_band` Mid + LO-MID/HI-MID solo + HPF + Harman EQ + Lissajous, `swap_side` Swapped arc + Sub muted) and inspected directly:

1. **Fixed Sound Field vertical centering clip**: Initial pass used `ui.horizontal()` in `CentralPanel`, which vertically centered the right column and clipped the goniometer below the viewport. Switched to `ui.horizontal_top()` + explicit `allocate_ui_with_layout(..., Layout::top_down(Align::LEFT))` and `set_min_size`, rendering the full Polar dome / Lissajous reticle, `CORR` bar, and 32-band phase spectrum cleanly aligned with the left column.
2. **Fixed Channel Stage `⇄` Swap button Z-order & height alignment**: Initial pass drew `ui.put(swap_rect, ...)` before `paint_hardware_well`, hiding the swap icon under the background fill, and subtracted an unused `header_h`. Moved `ui.put` after canvas paint, aligned height 1:1 with `Bandpass & Crossovers`, and increased `top_clear` to `34px` for balanced header clearance.
3. **Fixed Conditioning Console bottom-right text collision**: Initial pass caused the `Lim` slider's `" dB"` readout to collide with `GR +0.0`. Tightened slider widths (`52px` / `44px`), widened the right console budget, and brightened the GR micro-bar border for clean clearance.
4. **Fixed macOS CJK device name tofu boxes (`▢`)**: Added `/System/Library/Fonts/Supplemental/Arial Unicode.ttf` as a graceful fallback font so `MacBook Pro麦克风` and `MacBook Pro扬声器` render cleanly.
5. **Refined Bandpass crossover handle clearance & spectrum hatch contrast**: Lowered `band_plot_rect` top to `+40px` so crossover square handles sit cleanly below the `FULL` / `RESET` header row, and tuned spectrum hatch alpha (`62`) for crisper phosphor curve contrast.

---

## 5. Verification Gate Summary

- `cargo fmt --check`: **PASS**
- `cargo clippy --all-targets -- -D warnings`: **PASS** (0 warnings, `#![forbid(unsafe_code)]`, `unwrap`/`expect`/`panic` denied)
- `cargo build --release`: **PASS**
- `cargo test --release`: **PASS** (`9/9` unit tests + `101/101` integration probes)
- `ear-xtask check-file-lines apps/ear-macos-monitor/src/ui`: **PASS** (`15/15` files, max `472L <= 1,000L`)
- `ear-xtask check-loop-depth apps/ear-macos-monitor/src/ui`: **PASS** (`15/15` files, `<= 3`)
- `ear-xtask check-zero-comments apps/ear-macos-monitor/src/ui`: **PASS** (`15/15` files, `0` comments)
