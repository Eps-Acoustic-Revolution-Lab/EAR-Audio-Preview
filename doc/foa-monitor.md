# FOA monitoring (v0.7.0)

[English overview](../README.md) · [中文概览](../README.zh-CN.md)

The single-file editor uses one first-order Ambisonics (FOA) settings instance
for playback, source labels and offline measurements. Playback inserts the FOA
graph ahead of existing filters and meters. Offline LUFS and sequence analysis
share a separate, lazy stereo render of the full source. Raw plots and WAV
export never read that render.

## Scope

Owned by this foundation:

- `src/webview/types/foaMonitor.ts` — settings, validation, route and label types
- `src/webview/utils/foaMath.ts` — pure channel mapping, decode matrix, head pose
- `src/webview/utils/foaRenderGraph.ts` — Web Audio building blocks
- `src/webview/utils/omnitoneLoader.ts` — classic-script loader
- `third-party/omnitone/` — vendored Omnitone 1.3.0, Apache-2.0, notices
- `EventType.PS_UPDATE_FOA_MONITOR`, `PLAYER_FOA_ROUTE_CHANGED`,
  `OFFLINE_MONITOR_PROGRAM_CHANGED`
- `PlayerSettingsService.foaMonitorSettings` / `canUseFoaMonitor` /
  `updateFoaMonitorSettings(partial)`
- `Config.omnitoneUri` (set from `asWebviewUri`; no new host message type)
- `scripts/package-audit.mjs` checks for the vendored script and its notices

## Settings contract

```ts
type FoaMonitorMode = "off" | "stereo" | "binaural";
type FoaChannelOrder = "WYZX" | "WXYZ";
type FoaNormalization = "SN3D" | "N3D";

interface FoaMonitorSettings {
  mode: FoaMonitorMode;          // default "off"
  order: FoaChannelOrder;        // default "WYZX"
  normalization: FoaNormalization; // default "SN3D"
  yawDeg: number;                // wrapped into (−180, 180]; default 0
  pitchDeg: number;              // clamped to ±87;         default 0
}
```

Rules the implementation enforces:

- `canUseFoaMonitor` is true only for **exactly 4** decoded channels. With any
  other channel count `updateFoaMonitorSettings` forces `mode: "off"`. Values
  cannot carry over to another document.
- Selection is **manual** and **not persisted**: there is no `PlayerDefault`
  field, no `globalState` key and no workspace file. Every document starts `off`.
- `foaMonitorSettings` returns a frozen copy. An event is dispatched only when
  the sanitized snapshot actually changes.
- `rawChannelLabel(index, channelCount, settings)` returns
  `Ch 2 · X (SN3D)` for 4-channel sources (axis depends on `order`) and the
  neutral `Ch <n>` for every other layout.

Events:

| Event | `detail` |
| --- | --- |
| `PS_UPDATE_FOA_MONITOR` | `{ value: Readonly<FoaMonitorSettings> }` |
| `PLAYER_FOA_ROUTE_CHANGED` | `{ route: FoaPlaybackRoute }` |
| `OFFLINE_MONITOR_PROGRAM_CHANGED` | `{ value: "stereo" \| "binaural", settings }` |

`FoaPlaybackRoute` is `{ stage, settings, channelCount, detail? }` with
`stage: "source" | "loading" | "stereo" | "binaural" | "unavailable"`. Build one
with `foaRoute(stage, settings, channelCount, detail?)` — it is frozen.

## Channel and normalization mapping

Canonical order is **WYZX**, first-order ACN, SN3D normalized.

| Source order | Canonical taps (input channel for W, Y, Z, X) |
| --- | --- |
| `WYZX` | `[0, 1, 2, 3]` |
| `WXYZ` | `[0, 2, 3, 1]` |

`canonicalInputMap(order)` returns that permutation.
`normalizationGains("N3D")` is `[1, 1/√3, 1/√3, 1/√3]`: **W is never scaled**;
only the three direction channels are divided by `√3`. `foaCanonicalTaps(order,
normalization)` returns the combined table (`axis`, `inputIndex`, `gain`) that the
graph connects from, so order and normalization cannot drift between branches.

Fixed stereo decode, canonical SN3D domain:

```text
L = 0.5·W + 0.25·X + 0.25·Y
R = 0.5·W + 0.25·X − 0.25·Y
```

Z is unused. `foaStereoTaps()` gives the terms per side and `foaStereoMatrix()`
gives the 2×4 row-major matrix.

## Head pose

`foaOrientationElements(yawDeg, pitchDeg)` returns a **column-major** 4×4
`Ry(yaw) · Rx(pitch)` (`Float32Array(16)`), after wrapping yaw into (−180, 180]
and clamping pitch to ±87°. `foaOrientationMatrix(...)` wraps it as `{ elements }`.

It is passed to `setRotationMatrixFromCamera` **unchanged**. Omnitone inverts its
argument internally (`A.invertMatrix4(this._tempMatrix4, t.elements)`), so
inverting here as well would apply the pose backwards.

## Graph API

```ts
new FoaMonitorGraph({
  context,              // AudioContext or OfflineAudioContext
  mode,                 // default "stereo"
  order,                // default "WYZX"
  normalization,        // default "SN3D"
  yawDeg, pitchDeg,     // default 0 / 0
  realtime,             // default true
  fadeSeconds,          // default 0.01 (realtime only)
  createOmnitone,       // optional factory; omit to disable binaural
})
```

Exposed members:

| Member | Meaning |
| --- | --- |
| `input` | `GainNode`, `channelCount = 4`, `channelCountMode = "explicit"`, `channelInterpretation = "discrete"`. Connect the decoded 4-channel program here. |
| `left`, `right` | `GainNode`s, one per audible side. Connect them explicitly; the graph never connects to `destination` itself. |
| `context` | The context the graph belongs to. |
| `mode`, `order`, `normalization`, `pose` | Current state (pose is the applied/queued pose). |
| `stage` | `FoaPlaybackRouteStage` matching what is audible. |
| `hasBinauralRenderer` | `true` once a renderer exists. |
| `prepareBinaural(): Promise<boolean>` | Build/reuse the Omnitone branch. `false` means "stay on stereo". |
| `setMode(mode)` | Retarget. `binaural` starts loading and keeps stereo audible; `off` fades both sides to silence. |
| `setLayout(order, normalization)` | Rewire taps only; safe during playback. |
| `setPose(yawDeg, pitchDeg)` | Wrap/clamp and push to the renderer once it exists. |
| `dispose()` | Detach every owned node and release the renderer. |

Helpers:

- `connectFoaStereoOutput(graph)` — creates a 2-input `ChannelMergerNode` with
  `channelInterpretation = "discrete"`, connects `left → input 0` and
  `right → input 1`, and returns the merger. Use this instead of relying on a
  node's default channel mixing.
- `FoaMonitorGraph.fromPackagedScript(context, { nonce? })` — loads the vendored
  script via the loader and calls `Omnitone.createFOARenderer(context,
  { channelMap: [0, 1, 2, 3] })`. The map must stay canonical because the graph
  already presents WYZX.

Topology:

```text
input(4ch, discrete) → splitter(4)
  └→ taps W,Y,Z,X  (per-source order + normalization gains)
       ├→ stereo sums → stereo L/R fade gains ────────────────┤
       └→ merger(4) → Omnitone → splitter(2) → binaural L/R ──┤
                                                              └→ left / right
```

Realtime versus offline:

- **Realtime** (`realtime: true`, default) builds both branches. `setMode` ramps
  the two sides complementarily over `fadeSeconds` (10 ms) so their sum stays 1
  during a Stereo↔Binaural transition. A retarget mid-ramp cancels the pending
  ramp and reseeds from the value actually reached, so rapid clicking stays
  continuous instead of stepping.
- **Offline** (`realtime: false`) builds **only** the requested program and sets
  its gains directly: no automation events, no crossfade. A binaural offline
  render never allocates the stereo sums.
- Either way, a **stereo** graph never calls the Omnitone factory: no renderer,
  no convolver, no 4-channel merger.

Binaural failure is not silence: if the factory throws, `initialize()` rejects, or
no factory exists, the graph reports `stage === "unavailable"` and leaves its
internal stereo side at unity. The live player disconnects this graph and keeps
playing the original source. The offline provider reports the requested render
as unavailable and does not measure a different program under its name.

## Loader API

```ts
setOmnitoneScriptUri(uri: string | null): void
getOmnitoneScriptUri(): string | null
loadOmnitone(uri?: string | null, options?: {
  nonce?: string;                  // default: the webview's own script nonce
  document?: Document;
  appendScript?: (script: HTMLScriptElement) => void;
}): Promise<OmnitoneGlobal>
getLoadedOmnitone(): OmnitoneGlobal | null
isOmnitoneGlobal(value): value is OmnitoneGlobal
resolveWebviewNonce(document?): string | undefined
resetOmnitoneLoaderForTests(): void
```

Behaviour:

- Injects one `<script src=uri nonce async data-ear-omnitone>` into `document.head`
  and removes it after settling. That is allowed by the existing
  `script-src 'wasm-unsafe-eval' 'nonce-…' blob: ${webview.cspSource}` policy —
  no CSP relaxation, no blob URL, no `eval`.
- Successes and **pending** loads are cached **per URI**, so concurrent callers
  share one element.
- A failure evicts that URI's cache; a retry injects a fresh element.
- The resolved global must expose `createFOARenderer`; a script that loads but
  installs the wrong global is treated as a failure. `version` is informational.
- A load that settles after `setOmnitoneScriptUri` changed or after a reset is
  still returned to its own caller but never becomes the app-wide current module.
- `omnitoneUri` arrives in the existing CONFIG payload (see `src/config.ts`) and
  points at `third-party/omnitone/omnitone.min.js` inside the extension root.

## Vendored asset

`third-party/omnitone/omnitone.min.js` is the unmodified classic Omnitone 1.3.0
build, SHA-256
`c62185a3c24480f72c15558b5b59b90b4a37b8aa58d9df765592d48a17a71246`, copied from
[jinnsjj/pano-player](https://github.com/jinnsjj/pano-player) at
`18e851a7f7968b00f44baf3fe161b5838879c3e8`. It ships with
`Apache-2.0.txt`, the PanoPlayer `LICENSE-pano-player.txt` (MIT) and a `NOTICE.md`
that pins the provenance, hash, embedded HRIR filters and the single CSP
compatibility change (an empty `function(){}` rejection handler instead of
`new Function`). No PowerMap, Git LFS, network HRIR, Three.js, new AudioWorklet or
CSP relaxation is part of this foundation.

`scripts/package-audit.mjs` fails the build if the script, its notices or the
pinned hash/size drift; `scripts/omnitone-vendor.test.mjs` checks the same facts
without packaging.

## Installed VSIX smoke test

Run `npm run ci` to build and audit the VSIX. To try the production bundle in
desktop VS Code without replacing your normal installation, use separate user
data and extensions directories for both installation and launch:

```sh
smoke_dir=$(mktemp -d)
ffmpeg -f lavfi -i 'aevalsrc=0.1*sin(2*PI*220*t)|0.1*sin(2*PI*330*t)|0.1*sin(2*PI*440*t)|0.1*sin(2*PI*550*t):s=48000:d=6:c=quad' -c:a pcm_s16le "$smoke_dir/foa.wav"
ffmpeg -i "$smoke_dir/foa.wav" -c:a flac "$smoke_dir/foa.flac"
code --user-data-dir "$smoke_dir/user" --extensions-dir "$smoke_dir/extensions" --install-extension ear-audio-preview-0.7.0.vsix
code --user-data-dir "$smoke_dir/user" --extensions-dir "$smoke_dir/extensions" --new-window "$smoke_dir/foa.wav"
```

1. If a different editor opens, use **Reopen Editor With… → Audio Preview**. Check `4 ch` and `ch1`–`ch4` with FOA Off. Open Settings → Playback → FOA Monitor and select Stereo. Confirm `4 ch (FOA)` and `W/Y/Z/X` on Waveform, STFT and Edit & Export. With `WYZX`, the 440 Hz Z tone is absent from the fixed stereo render.
2. Select `WXYZ`, then switch back. The labels change in place. Compare the tone peaks in STFT and confirm the four source lanes remain in the same order. In Edit & Export, verify `As-is` is the only channel mode and export a four-channel WAV.
3. Play the file with Live Spec open. Switch from Stereo to Binaural and change yaw or pitch. Confirm the effective badge shows Binaural, playback continues, and the spectrum or meters change. Check the Webview developer console for script or CSP errors. Repeat with headphones to assess perceived motion.
4. Open Loudness and verify the selected FOA program is shown and a loudness profile and F0 are generated. Change pose in Binaural, then select Off and verify the analysis returns to Source.
5. Repeat with the FLAC. Reopen either file and verify the monitor starts Off. A stereo file should have no FOA controls.

The fixture uses distinct tones to expose sample-order mistakes. It is not a
perceptual reference for binaural localization. Jest uses a fake Web Audio
graph for routing and gain scheduling. The installed smoke test exercises the
actual Webview, packaged script and native audio graph.
