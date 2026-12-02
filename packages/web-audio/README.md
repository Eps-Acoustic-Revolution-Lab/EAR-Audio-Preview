# @ear-audio/web-audio

Standalone EAR audio visualization SDK, ESM with TypeScript declarations (no CommonJS `require()` entry). MIT licensed. No VS Code host or player is required.

For a source checkout, build and install the SDK from [local tarballs](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md#1-安装).

`createAudioSource({ context, node, fftSize?, channelCount? })` attaches an analysis branch to a host-owned Web Audio graph. Connect the playback route yourself. Disposing the source removes its branch while preserving other connections. `AudioContext` and `OfflineAudioContext` are supported.

```js
import { createAudioSource } from "@ear-audio/web-audio";

const source = createAudioSource({ context, node, channelCount: 2 });
// Pass `source` to any @ear-audio/* view, then call `source.dispose()` on teardown.
```

See the [integration guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md) and the repository native ESM example for browser import maps.

完整接入、生命周期和排错说明见仓库 [SDK 接入指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md)。
