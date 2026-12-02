# @ear-audio/theme

Standalone EAR audio visualization SDK, ESM with TypeScript declarations (no CommonJS `require()` entry). MIT licensed. No VS Code host or player is required.

For a source checkout, build and install the SDK from [local tarballs](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md#1-安装).

Import `@ear-audio/theme/styles.css` with your bundler or link its public CSS URL in native ESM applications. Tokens and component rules are scoped below `.ear-sdk`; there is no global VS Code reset. Override custom properties on `.ear-sdk` for your palette. `themeClassName` is also exported for integrations.

```js
import { themeClassName } from "@ear-audio/theme";
import "@ear-audio/theme/styles.css";
```

See the [integration guide](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md) and the repository native ESM example for browser import maps.

完整接入、生命周期和排错说明见仓库 [SDK 接入指南](https://github.com/Eps-Acoustic-Revolution-Lab/EAR-Audio-Preview/blob/main/packages/README.md)。
