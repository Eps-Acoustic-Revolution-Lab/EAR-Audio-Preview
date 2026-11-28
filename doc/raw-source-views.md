# Raw multichannel source views (v0.7.0) — integration contract

[English overview](../README.md) · [中文概览](../README.zh-CN.md)

This page is the hand-off contract for the raw source views owned by the
`v070-foa-source-views` branch: the waveform band, the STFT/Mel analyzer, the
figure hover readout and the metadata table. It documents exactly what an
integrator has to pass in, what is guaranteed to stay untouched, and what is
deliberately out of scope.

## Scope

Owned by this branch:

- `src/webview/components/waveBand/waveBandComponent.ts`
- `src/webview/components/analyzer/analyzerComponent.ts`
- `src/webview/components/waveform/waveFormComponent.ts` (painted label override)
- `src/webview/components/spectrogram/spectrogramComponent.ts` (label override)
- `src/webview/components/figureInteraction/figureInteractionComponent.ts`
- `src/webview/components/infoTable/infoTableComponent.ts`
- `src/webview/utils/rawChannelLabels.ts` (shared label formula)
- `src/webview/styles/figure.css` (DOM channel tags)

Not touched here, and still owned by their own branches: `webview.ts` wiring,
settings services, playback, export, offline rendering, the SDK and the
comparison views. Every new input below is **optional**, so existing call sites
compile and behave exactly as before.

## The one rule: raw means original order

A decoded buffer is plotted as-is for `>2` channels. No monitor mode, FOA
route, normalization or head pose can change which samples a raw view reads or
the order it reads them in:

- `numberOfChannels <= 2` keeps the legacy behaviour, including the mono /
  stereo / swap / mid / side `LiveMonitoringMode` folding.
- `numberOfChannels > 2` always renders **every original channel index**, in
  buffer order, regardless of `liveMonitoringMode`.

`AS_UPDATE_LIVE_MONITORING_MODE` therefore does not rebuild a raw multichannel
wave band or re-render a raw analyzer: no PCM re-read, no canvas repaint.

## Label formula

`rawChannelLabels(channelCount, { foaOrder, labels })` returns one tag per
channel index:

| Source | Tags |
| --- | --- |
| mono / stereo / any undeclared layout | `ch1 … chN` |
| 4 ch, `foaOrder: "WYZX"` (default FOA order) | `W Y Z X` |
| 4 ch, `foaOrder: "WXYZ"` | `W X Y Z` |
| 4 ch, no `foaOrder` | `ch1 … ch4` |
| any layout with explicit `labels[i]` | that text wins per index |

The FOA axes are the **original decoded order**, not the canonical `WYZX`
internal order: a `WXYZ` file really stores X on channel 2, so its channel 2 is
labelled `X`. Blank or missing explicit labels fall back to the derived tag.

`isRawMultichannelCount(n)` is the `n > 2` predicate used by both views.

## Integration signatures

```ts
// Wave band: the optional 7th argument seeds the raw labels.
new WaveBandComponent(
  rootSelector, audioBuffer, analyzeSettingsService, playerService,
  analyzeService, loudnessService,
  rawView?: { foaOrder?: FoaChannelOrder | null; labels?: readonly string[] | null },
);
// Later label/order changes retag DOM only.
waveBand.setRawViewOptions(rawView);
waveBand.channelLabels; // readonly string[], display order

// Analyzer: same optional 7th argument.
new AnalyzerComponent(
  rootSelector, audioBuffer, analyzeService, analyzeSettingsService,
  playerService, loudnessService,
  rawView?: RawSourceViewOptions,
);
analyzer.setRawViewOptions(rawView);
analyzer.channelLabels;

// Metadata: declare FOA when the user said so (4 ch only).
infoTable.showInfo(ch, rate, size, format, encoding, bitDepth, {
  foaDeclared: boolean,
});
infoTable.setFoaDeclared(boolean); // late declaration, channels row only
InfoTableComponent.channelLayoutText(channels, foaDeclared);

// Figure hover: resolve the tag per interaction.
new FigureInteractionComponent(..., channelIndex, loudnessService, {
  channelLabel?: string,               // captured fallback
  channelLabelProvider?: () => string | null | undefined, // read per hover
});
```

`rawView` values are copied on entry, so mutating the caller's array later
cannot rewrite a mounted view.

## What a label update may not do

`setRawViewOptions` rewrites `.waveBand__channelLabel` /
`.analyzer__channelLabel` text (and the matching `data-channel-label`) in
place. It must not:

- re-dispatch STFT or re-read PCM,
- repaint the audio canvas or touch the WebGL path,
- rebuild lanes or reset selection / zoom,
- re-run the analyzer.

Both views suppress the canvas-painted tag (`paintChannelLabel: false`) while a
DOM tag is present, so a lane never shows two names. Callers that do not pass a
label keep the painted `Lch` / `Rch` / `ch<n>` text.

Span text, the row's `data-channel-label` and the hover readout are all derived
from the same current options, so a retag cannot leave them disagreeing.

## Async mount and label freshness

`AnalyzerComponent` resolves each row tag **when the row actually mounts**, from
the latest raw options — not before the host STFT round-trip. A FOA order or
label change made while the STFT request is in flight is therefore painted on
completion, without a second request and without touching the committed
samples. The display plan carries channel/buffer identity only, never labels.

## Stale renders

`AnalyzerComponent` stamps every render with a monotonic token. When the host
STFT round-trip (`ensureHostStftReady`) is in flight and a newer render starts
(monitor mode, zoom, order), the older render returns **before** clearing the
result box, so a stale spectrogram can never replace a newer canvas. A render
that a newer one superseded also disposes its own derived mid/side
`AnalyzeService` instead of adopting it. A failed host round-trip leaves the
previous figure in place.

## Hover readout

`FigureInteractionComponent` takes an optional
`view: { channelLabel?, channelLabelProvider? }`. The provider is called on
**every** hover, so a lane retagged after mount is described by its current
name; the captured `channelLabel` is the fallback, then the legacy
`Ch <index+1>` header. A provider that returns blank or throws falls back
instead of breaking the readout.

The readout is built from DOM nodes (`textContent` / text nodes), never
`innerHTML` interpolation, so a caller-supplied label containing markup
characters is displayed literally. Numeric rows stay plain text; only the
window hint uses the `figureHoverReadout__meta` span.

RMS and peak always come from the figure's own channel. True peak keeps the
linked L/R program pair for mono/stereo, but on a `>2` channel buffer it
measures dBTP on the channel under the cursor — not channels 1 and 2.

## Metadata

The channels row is `${n} ch` plus a layout suffix only when the app can
actually name that layout: `mono`, `stereo`, or `FOA` for a declared
four-channel source. Other layouts stay `${n} ch` — no "unsupported" wording.

## Verified / not verified

Verified by Jest (`ui` and `utils` groups): the label formula, raw lane counts
and ordering under every monitor mode, zero `getChannelData` calls on mode or
order transitions, DOM retagging with stable canvases and unchanged view range,
a hover after retag showing the current label (span, dataset and readout agree),
a label containing markup characters rendering as literal text, a retag applied
before a deferred host STFT resolves painting the new labels without another
request, stale-render rejection, viewed-channel dBTP, and mono/stereo
regression.

Not verified here: audible playback and the real WebGL/GPU paint. Those live in
the playback, export and offline branches, and the wiring in `webview.ts`.
