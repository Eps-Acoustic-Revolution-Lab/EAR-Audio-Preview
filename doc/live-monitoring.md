# Live Monitoring

The live monitoring system provides real-time audio analysis during playback. A dedicated analyser sub-graph taps the playback signal in parallel without affecting the main output.

## Signal chain

```
source → [HPF] → [LPF] → gain → [monitor band matrix] → destination
                                └→ loudness-worklet ─┐
                                                       ├→ splitter → analyser L → gain LL → merger → destination
                                                       │           → analyser R → gain LR ↗
                                                       │                         → gain RL ↘
                                                       │                         → gain RR → merger → destination
```

The splitter → analyser → gain-matrix → merger sub-graph is created on demand when `showLevelMeter` or `showLiveAnalysis` is enabled, and destroyed when both are off. This avoids unnecessary CPU usage when meters are hidden.

### Four-channel FOA

For a four-channel file manually declared as FOA, the live source first goes through discrete channel reordering and normalization. It is decoded to L/R by the fixed Stereo matrix or Omnitone Binaural, then sent through the existing playback processing, including headphone EQ. Level meters, the goniometer, phase, Live Spec and live loudness keep their existing stereo taps on that path. The route badge describes the effective signal, not merely the requested mode. Binaural loading keeps the previous audible program, and failure returns to source playback with a retry option. Stereo and a ready Binaural renderer switch over a 10 ms crossfade.

```
four-channel source → order + normalization → Stereo or Binaural (L/R)
                                             → existing playback + live taps
```

Turning FOA Off leaves the original playback path in place. `Swap`, solo L/R and M/S channel routing remain limited to one- and two-channel sources. The Waveform and STFT/Mel views still show original channels, and offline measurements use the selected decode before live playback processing. See the [FOA details](foa-monitor.md) and [offline signal path](background-analysis.md).

### Monitoring matrix

The 2×2 gain matrix (`gLL`, `gLR`, `gRL`, `gRR`) routes analyser outputs to stereo channels based on the selected monitoring mode:

| Mode | L output | R output |
|------|----------|----------|
| `lr` | analyser L | analyser R |
| `swap` | analyser R | analyser L |
| `l` | analyser L | analyser L |
| `r` | analyser R | analyser R |
| `m` | (L+R)/2 | (L+R)/2 |
| `s` | (L−R)/2 | (L−R)/2 |

### 5-band monitor solo

When monitor band solo is active (mask ≠ 0 and ≠ `0b11111`), the signal passes through a bank of cascaded biquad bandpass filters before reaching the splitter. Each band uses two cascaded Butterworth (Q = 1/√2) filters per edge (~4th-order rolloff) to reduce adjacent-band bleed. The solo mask selects which of the 5 bands pass through; inactive bands are silenced.

Default band edges: 20 Hz, 60 Hz, 240 Hz, 900 Hz, 5000 Hz, 24000 Hz. These are configurable via `monitorBandEdgesHz`.

---

## Components

### Level Meter (`LevelMeterComponent`)

Rendered in the right column (`#liveMetersRight`). Width is controlled by CSS variable `--meter-col-width` (0 when hidden, resizable 72–220 px when visible).

- **Display mode**: L/R (default) or M/S (right-click to toggle)
- **Per channel**: RMS bar (semi-transparent overlay), peak bar (solid), peak-hold line (white, 2 s decay), clip LED (red circle, click to clear)
- **Scale**: 0, −3, −6, −12, −18, −24, −36, −48, −60 dBFS ticks
- **Color**: green (below −12 dBFS) → yellow (−12 to −3) → red (above −3)
- **Rendering**: Canvas2D with `devicePixelRatio` scaling
- **Sample peak**: Clip LED and peak-hold use the largest absolute sample in the current meter tap, converted with `20·log10`. This is sample peak in dBFS, not ITU-R BS.1770 true peak. Session true peak shown in the loudness pane comes from the loudness worklet.

### Goniometer (`GoniometerComponent`)

Stereo phase/correlation display. Three modes:

| Mode | Description |
|------|-------------|
| **Polar Sample** | Scatter plot of individual samples in polar coordinates. Configurable radial gamma and fill brightness. |
| **Polar Level** | Insight 2-style directional level display. Uses a configurable gate (% of peak) to suppress noise. |
| **Lissajous** | Classic X/Y oscilloscope view of L vs R. |

Rendering backends: WebGL2 (preferred, via `twgl.js`) or Canvas2D fallback. A correlation bar below the display shows the broadband phase correlation coefficient.

### Phase Correlation Spectrum (`PhaseCorrelationSpectrumComponent`)

Computes per-frequency-bin phase correlation ρ ∈ [−1, 1] from the live analyser FFT data. Plots ρ against frequency. Includes a broadband (full-bandwidth) correlation readout. Zero-phase bins (silence) are excluded.

### Spectral Analyzer (`SpectralAnalyzerComponent`)

Log-spaced frequency bars derived from the analyser node's FFT data:

- **Ballistics**: Configurable release rate in dB/s (range 0.5–36), peak hold time (0–3 s)
- **Tilt**: Per-octave tilt anchored at 1 kHz (0, 1.5, 3, 4.5, or 6 dB/oct), simulates the natural spectral slope of acoustic content
- **Frequency axis**: Log-spaced bins computed via `liveLogSpectrumAxis`
- **Hover readout**: Frequency + level on mouse hover

### Loudness Worklet (`loudness-worklet`)

A separate `AudioWorkletNode` (`LoudnessWorkletNode`) connects between the gain node and the splitter. It computes EBU R128 measurements (LUFS-M/S/I, LRA, max true peak) at the display rate (`interval` `1/60` second, about 16.7 ms) and posts them to the main thread via `port.onmessage`.

The worklet is loaded lazily on first play. During the loading gap, the signal passes directly to the splitter; once the worklet is ready, the graph is rewired to insert it in the chain.

Session max true peak is tracked across the current program's playback session and read through the player's own loudness getters. No production UI currently displays it: the Loudness pane shows the offline whole-file profile, not these realtime numbers. Because the processor reports a lifetime maximum, the node is replaced — not merely disconnected — whenever the audible program changes or the session peak is cleared. Snapshots it posted before that switch are dropped, so a stale measurement is never credited to the new program. Pose, order and normalization edits keep the same node.

---

## Live Spec Layout

The Live Spec pane uses a vertically split layout:

```
┌──────────────────────────┐
│ ↗ [expand button]        │
├──────────────────────────┤
│ Goniometer               │
│ (with correlation bar)   │
├────── resize handle ─────┤
│ Phase Correlation        │
│ Spectrum                 │
├────── resize handle ─────┤
│ Spectrum Analyzer        │
│ (log bars)               │
└──────────────────────────┘
```

Split handles are draggable (`ns-resize` cursor). The **↗** button opens a fixed fullscreen overlay (`z-index: 9999`) with the same layout. **Esc**, right-click on the backdrop, or right-click on the canvas closes it.

---

## FFT Sizing

Live analyser FFT size is configurable (512, 1024, 2048, or 4096). Larger sizes give finer frequency resolution at the cost of reduced time resolution. The analyser nodes use `smoothingTimeConstant = 0` (no time smoothing) — all smoothing is handled in the application-layer ballistics for precise control.

Changing the FFT size does not glitch playback since analyser nodes are not in the signal path (they tap, not block).

### Optional spectral descriptor lane

Open **Spectral descriptors** in the spectrum plot to show live power-weighted
centroid, spectral spread (standard deviation), and 85% energy rolloff in Hz.
The lane is closed by default and performs no FFT work while closed. Single-file
playback updates at up to 10 Hz; comparison mode reports each published track,
including paused seeks. Closing the editor resets this local display choice.

Measurements use a Hann-windowed FFT of the current stereo time-domain frame,
subtracting each channel's finite-frame mean before windowing and summing channel
powers rather than summing waveforms. DC is excluded; silence
shows a dash. Single-file playback measures the frame after the monitoring
matrix. Comparison mode measures each track's native session PCM and does not
follow monitor routing. Neither path applies spectrum display tilt,
A-weighting, smoothing, or peak hold. They remain FFT-based when the plot uses
CQT. Frame length and sample rate determine resolution; these are instantaneous
spectral measurements, not an offline whole-file analysis or pitch estimate.
Removing a finite-frame mean also affects signals whose period is longer than
the frame; low-frequency readings remain dependent on frame length.
