# EAR Audio Preview — Standalone Browser Demo

This example runs the full EAR Audio Preview webview (`dist/audioPreview.js`, workers, AudioWorklet, and Omnitone) directly in a standard browser using `StandaloneHostBridge` (`src/webview/bridge/standaloneHostBridge.ts`) — no VS Code extension host or bundler step required.

## Quick Start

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

## Features

- **Local files & drag-and-drop**: Open `.wav`, `.mp3`, `.ogg`, `.aac`, `.flac`, `.opus`, `.m4a`, or `.sph` files via `Blob.slice` chunked streaming.
- **Built-in 440 Hz Stereo Test WAV**: Generates an in-memory 5-second 48 kHz stereo 440 Hz test WAV for immediate testing of STFT (Ooura & Essentia WASM), Live Spec, Loudness (LUFS/F0/Onset), Edit & Export, and Curve Correction.
- **URL loader**: Fetch and stream audio from an HTTP/HTTPS URL (subject to server CORS headers).
- **WAV export**: Exports edited/processed regions directly as browser WAV downloads (`<a download>`).
- **Persistence & Preset Library**: Saves analyze UI preferences, onboarding state, and headphone EQ settings in `localStorage`, and stores custom EQ presets in `IndexedDB` (`earAudioPreviewStandalone` / `eqPresets`) with automatic `localStorage` fallback.
- **Configurable AutoEq Base URL**: Defaults to `https://autoeq.app`. If direct browser requests are blocked by CORS, enter a CORS-enabled AutoEq proxy URL in the **AutoEq Base** toolbar field (persisted in `localStorage`).

## Acceptance E2E Check

Run the headless Chrome acceptance script from the repository root:

```sh
node bench/standaloneDemoAcceptance.mjs
```
