# EAR Audio Preview — Standalone Browser Demo & GitHub Pages

This directory hosts the standalone browser showcase and live acoustic workstation (`dist/audioPreview.js`, workers, AudioWorklet, and Omnitone) powered by `StandaloneHostBridge` (`src/webview/bridge/standaloneHostBridge.ts`) — no VS Code extension host or extra bundler step required.

## Quick Start (Local Development)

1. Build the extension/webview bundle once from the repository root:

   ```sh
   npm run webpack
   ```

2. Serve the repository root over HTTP (required for Web Workers, AudioWorklet, and WASM fetching):

   ```sh
   python3 -m http.server 8080
   ```

3. Open in Chrome/Edge/Firefox:

   ```text
   http://127.0.0.1:8080/examples/standalone-demo/
   ```

## GitHub Pages Bundle (Decoupled from VSIX & SDK Packaging)

`scripts/build-pages.mjs` assembles a self-contained static site into `_site/` (used by `.github/workflows/pages.yml`):

```sh
npm run vscode:prepublish
npm run pages:build
python3 -m http.server 8081 --directory _site
```

Because `examples/**`, `scripts/**`, `.github/**`, and `_site/` are excluded from VSIX and npm SDK builds, GitHub Pages publishing does not interfere with `npm run vsix`, `npm run package:audit`, or `npm run check:sdk`.

## Features

- **Dark Obsidian & Mineral Green Quantized Field**: Unified dark obsidian (`#0a0b0a` / `#111312`) and low-mid saturation Mineral Emerald (`#15382b`) / Detection Sage (`#4eb882`) palette matching the EAR workstation, with cursor-reactive quantized vertical line fields, masked dot-matrix backdrops, and `prefers-reduced-motion` support.
- **Built-in Acoustic Reference Fixtures**: Synthesizes 48 kHz stereo fixtures in-browser (`440 Hz Stereo`, `Log Sweep 20 Hz–20 kHz`, `Transient + Pink Noise`, and `Stereo Phase Test`) with card shortcuts straight to STFT, Live Spec, and Loudness.
- **Local Files, Drag-and-Drop & URL Streaming**: Open `.wav`, `.mp3`, `.ogg`, `.aac`, `.flac`, `.opus`, `.m4a`, or `.sph` files via `Blob.slice` chunked streaming or CORS-enabled URLs.
- **WAV Export & Persistence**: Exports edited/processed audio directly as browser WAV downloads (`<a download>`), persists settings in `localStorage`, and stores custom EQ presets in `IndexedDB`.
- **AutoEq Base URL / Offline Presets**: Defaults to `https://autoeq.app`. If browser CORS blocks direct requests on static hosting, enter a CORS-enabled proxy in **AutoEq Base** or import local `.txt` / `.json` EQ files directly inside Curve Correction.

## Acceptance E2E Check

Run the headless Chrome acceptance script from the repository root (or pass `--site-dir _site` to verify the assembled GitHub Pages bundle):

```sh
node bench/standaloneDemoAcceptance.mjs
node bench/standaloneDemoAcceptance.mjs --site-dir _site
```
