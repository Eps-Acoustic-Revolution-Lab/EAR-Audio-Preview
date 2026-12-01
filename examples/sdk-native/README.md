# Native ESM consumer

Install all SDK packages from npm in this directory and start a static server:

```sh
npm install @ear-audio/core @ear-audio/web-audio @ear-audio/dsp @ear-audio/theme @ear-audio/level-meter @ear-audio/spectrum @ear-audio/stereo-field @ear-audio/phase-correlation @ear-audio/descriptors @ear-audio/live-panel
npm run serve
```

Or, when testing local builds from the repository root, run `npm run sdk:pack` from the root and install the generated tarballs here:

```sh
npm install --ignore-scripts ../../artifacts/sdk-tarballs/*.tgz
npm run serve
```

Open http://localhost:8080. This uses installed packages and an import map; no bundler, source alias, extension host, or development-server transforms are involved. Select a local audio file and press Play / pause. The host owns the playback connection; the SDK adds its own analysis branch. Dispose views tears down the analysis branch without disconnecting playback.

For a single view install only its package (npm resolves `@ear-audio/core` and `@ear-audio/dsp` automatically) plus optional `@ear-audio/theme` and `@ear-audio/web-audio`. Local tarball consumption needs the dependency tarballs supplied together. Bundlers resolve the package exports directly and do not need the import map.

SDK checks from the repository root:

- `npm run sdk:check`: builds, packs, validates lockstep versions and metadata, installs all tarballs in a temporary consumer, and checks DOM-free ESM imports and strict TypeScript declarations.
- `npm run sdk:check:consumers`: builds a real minimum meter consumer with Vite 6.4.3 and Webpack 5.90.3, recording output sizes under `artifacts/sdk/consumer-builds.json`. It installs Vite in a temporary directory and uses the repository Webpack tooling; SDK imports resolve only from installed tarballs.
- Browser and audio-graph acceptance live in `bench/sdkAcceptance.mjs` and `bench/sdkAudioAcceptance.mjs`; they require Playwright and a browser. Use `EAR_PLAYWRIGHT_MODULE` for an existing external Playwright installation.

For module selection, PCM input, shared-source ownership and troubleshooting, see the [SDK integration guide](../../packages/README.md).
