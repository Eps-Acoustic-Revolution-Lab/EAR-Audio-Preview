# Native ESM consumer

The experimental SDK is not yet publicly available on npm. Run `npm ci` and `npm run sdk:pack` from the repository root, then install that build's tarballs in this directory:

```sh
npm install --ignore-scripts ../../artifacts/sdk-tarballs/*.tgz
npm run serve
```

Open http://localhost:8080. This uses installed packages and an import map; no bundler, source alias, extension host, or development-server transforms are involved. Select a local audio file and press Play / pause. The host owns the playback connection; the SDK adds its own analysis branch. Dispose views tears down the analysis branch without disconnecting playback.

The example uses the refreshed live renderers and scoped theme from the v0.7.1 source tree. The SDK is independently versioned. It does not include the extension's transport, theme picker, headphone correction or export tools. Bundlers resolve package exports directly and do not need this example's import map.

SDK checks from the repository root:

- `npm run sdk:check`: builds, packs, validates lockstep versions and metadata, installs all tarballs in a temporary consumer, and checks DOM-free ESM imports and strict TypeScript declarations.
- `npm run sdk:check:consumers`: builds a real minimum meter consumer with Vite 6.4.3 and Webpack 5.90.3, recording output sizes under `artifacts/sdk/consumer-builds.json`. It installs Vite in a temporary directory and uses the repository Webpack tooling; SDK imports resolve only from installed tarballs.
- Browser and audio-graph acceptance live in `bench/sdkAcceptance.mjs` and `bench/sdkAudioAcceptance.mjs`; they require Playwright and a browser. Use `EAR_PLAYWRIGHT_MODULE` for an existing external Playwright installation.

For module selection, PCM input, shared-source ownership and troubleshooting, see the [SDK integration guide](../../packages/README.md).
