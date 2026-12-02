# @ear-audio/core

Standalone EAR audio visualization SDK, ESM with TypeScript declarations (no CommonJS `require()` entry). MIT licensed. No VS Code host or player is required.

For a source checkout, build and install the SDK from [local tarballs](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md#1-安装).

`createPcmSource({ sampleRate, fftSize? })` accepts copied PCM frames through `push({ left, right? })`. Types describe a read-only analyser/source contract. Shared view settings are exported separately by `@ear-audio/core/settings`.

```js
import { createPcmSource } from "@ear-audio/core";

const source = createPcmSource({ sampleRate: 48000, fftSize: 2048 });
source.push({ left: new Float32Array(2048) });
source.dispose();
```

See the [integration guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md) and the repository native ESM example for browser import maps.

完整接入、生命周期和排错说明见仓库 [SDK 接入指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md)。
