# @ear-audio/phase-correlation

Standalone EAR audio visualization SDK, ESM with TypeScript declarations (no CommonJS `require()` entry). MIT licensed. No VS Code host or player is required.

For a source checkout, build and install the SDK from [local tarballs](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md#1-安装).

Also install `@ear-audio/core` for PCM input or `@ear-audio/web-audio` for Web Audio `AudioNode` input (`@ear-audio/core` and `@ear-audio/dsp` are resolved automatically as dependencies). See the [integration guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md) for full options and Web Audio input.

```js
import { createPcmSource } from "@ear-audio/core";
import { createPhaseCorrelation } from "@ear-audio/phase-correlation";
import "@ear-audio/theme/styles.css";

const source = createPcmSource({ sampleRate: 48000 });
const view = createPhaseCorrelation(document.querySelector("#visualization"), {
  source,
});
source.push({ left: new Float32Array(2048), right: new Float32Array(2048) });

// Call from your component unmount / teardown hook, not immediately after creation.
function cleanup() {
  view.dispose();
  source.dispose();
}
```

The host owns audio playback. This view only reads an analysis source. `setOptions`, `resize`, `reset`, `suspend`, `resume`, and idempotent `dispose` are available on the returned view. Mount in an element with a definite width and height.

See the repository native ESM example for browser import maps.

完整接入、生命周期和排错说明见仓库 [SDK 接入指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md)。
