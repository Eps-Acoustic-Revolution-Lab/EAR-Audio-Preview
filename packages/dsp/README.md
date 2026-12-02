# @ear-audio/dsp

Standalone EAR audio visualization SDK, ESM with TypeScript declarations (no CommonJS `require()` entry). MIT licensed. No VS Code host or player is required.

For a source checkout, build and install the SDK from [local tarballs](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md#1-安装).

Import numerical kernels from the main entry, or use individual subpaths such as `@ear-audio/dsp/liveBallistics` and `@ear-audio/dsp/frequencyWeightedRms`. View packages use these subpaths to avoid loading unrelated kernels. FFT helpers include ooura (ISC); its full license is retained in `dist/OOURA-LICENSE.txt`.

```js
import { FrequencyWeightedRms } from "@ear-audio/dsp/frequencyWeightedRms";

const rms = new FrequencyWeightedRms().compute(samples, 48000, "A");
```

See the [integration guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md) and the repository native ESM example for browser import maps.

完整接入、生命周期和排错说明见仓库 [SDK 接入指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md)。
