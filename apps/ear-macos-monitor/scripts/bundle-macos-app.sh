#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
MANIFEST="${APP_ROOT}/Cargo.toml"
BINARY_NAME="ear-macos-monitor"
APP_NAME="EAR Monitor"
BUNDLE_DIR="${APP_ROOT}/dist/${APP_NAME}.app"
CONTENTS_DIR="${BUNDLE_DIR}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"

export PATH="$HOME/.cargo/bin:$PATH"

echo "Building ${BINARY_NAME} (release)..."
cargo build --release --manifest-path "${MANIFEST}"

BIN_PATH="${APP_ROOT}/target/release/${BINARY_NAME}"
if [[ ! -x "${BIN_PATH}" ]]; then
  echo "ERROR: release binary not found at ${BIN_PATH}" >&2
  exit 1
fi

rm -rf "${BUNDLE_DIR}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${BIN_PATH}" "${MACOS_DIR}/${BINARY_NAME}"
chmod +x "${MACOS_DIR}/${BINARY_NAME}"

cat > "${CONTENTS_DIR}/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>EAR Monitor</string>
  <key>CFBundleExecutable</key>
  <string>ear-macos-monitor</string>
  <key>CFBundleIdentifier</key>
  <string>com.ear.audio.monitor</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>EAR Monitor</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>0.1.0</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSMicrophoneUsageDescription</key>
  <string>EAR Monitor captures CoreAudio input streams (such as microphones, audio interfaces, or BlackHole virtual loopback devices) for real-time loudness, spectral, and phase monitoring.</string>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key>
      <string>Audio File</string>
      <key>CFBundleTypeRole</key>
      <string>Viewer</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>public.audio</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
PLIST

if command -v codesign >/dev/null 2>&1; then
  codesign --force --deep --sign - "${BUNDLE_DIR}" >/dev/null 2>&1 || true
fi

echo "Created macOS app bundle: ${BUNDLE_DIR}"
echo "Launch with: open \"${BUNDLE_DIR}\""
