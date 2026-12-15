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

APP_VERSION="$(grep -m1 '^version = ' "${MANIFEST}" | sed -E 's/.*"([^"]+)".*/\1/')"
if [[ -z "${APP_VERSION}" ]]; then
  echo "ERROR: could not parse version from ${MANIFEST}" >&2
  exit 1
fi

echo "Building ${BINARY_NAME} v${APP_VERSION} (release)..."
cargo build --release --manifest-path "${MANIFEST}"

BIN_PATH="${APP_ROOT}/target/release/${BINARY_NAME}"
if [[ ! -x "${BIN_PATH}" ]]; then
  echo "ERROR: release binary not found at ${BIN_PATH}" >&2
  exit 1
fi

find "${APP_ROOT}" -maxdepth 2 -name '.DS_Store' -delete || true
rm -rf "${BUNDLE_DIR}"
mkdir -p "${MACOS_DIR}" "${RESOURCES_DIR}"

cp "${BIN_PATH}" "${MACOS_DIR}/${BINARY_NAME}"
chmod +x "${MACOS_DIR}/${BINARY_NAME}"

generate_app_icon() {
  local icns_out="$1"
  local source_png="${APP_ROOT}/../../ear_audio.png"
  if [[ ! -f "${source_png}" ]]; then
    echo "ERROR: official icon source not found at ${source_png}" >&2
    exit 1
  fi
  if ! command -v sips >/dev/null 2>&1 || ! command -v iconutil >/dev/null 2>&1; then
    echo "ERROR: macOS sips and iconutil are required to build AppIcon.icns" >&2
    exit 1
  fi
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  local iconset="${tmp_dir}/AppIcon.iconset"
  mkdir -p "${iconset}"

  sips -z 16 16     "${source_png}" --out "${iconset}/icon_16x16.png" >/dev/null
  sips -z 32 32     "${source_png}" --out "${iconset}/icon_16x16@2x.png" >/dev/null
  sips -z 32 32     "${source_png}" --out "${iconset}/icon_32x32.png" >/dev/null
  sips -z 64 64     "${source_png}" --out "${iconset}/icon_32x32@2x.png" >/dev/null
  sips -z 128 128   "${source_png}" --out "${iconset}/icon_128x128.png" >/dev/null
  sips -z 256 256   "${source_png}" --out "${iconset}/icon_128x128@2x.png" >/dev/null
  sips -z 256 256   "${source_png}" --out "${iconset}/icon_256x256.png" >/dev/null
  sips -z 512 512   "${source_png}" --out "${iconset}/icon_256x256@2x.png" >/dev/null
  sips -z 512 512   "${source_png}" --out "${iconset}/icon_512x512.png" >/dev/null
  sips -z 1024 1024 "${source_png}" --out "${iconset}/icon_512x512@2x.png" >/dev/null

  iconutil -c icns "${iconset}" -o "${icns_out}"
  rm -rf "${tmp_dir}"
  if [[ ! -s "${icns_out}" ]]; then
    echo "ERROR: failed to generate ${icns_out}" >&2
    exit 1
  fi
}

generate_app_icon "${RESOURCES_DIR}/AppIcon.icns"

cat > "${CONTENTS_DIR}/Info.plist" <<PLIST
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
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>com.ear.audio.monitor</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>EAR Monitor</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${APP_VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${APP_VERSION}</string>
  <key>LSApplicationCategoryType</key>
  <string>public.app-category.music</string>
  <key>LSMinimumSystemVersion</key>
  <string>12.0</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>NSPrincipalClass</key>
  <string>NSApplication</string>
  <key>NSSupportsAutomaticGraphicsSwitching</key>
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
      <key>CFBundleTypeExtensions</key>
      <array>
        <string>wav</string>
        <string>flac</string>
        <string>mp3</string>
        <string>ogg</string>
        <string>opus</string>
        <string>aac</string>
        <string>m4a</string>
        <string>aiff</string>
        <string>aif</string>
        <string>sph</string>
      </array>
      <key>LSItemContentTypes</key>
      <array>
        <string>public.audio</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
PLIST

plutil -lint "${CONTENTS_DIR}/Info.plist"

find "${BUNDLE_DIR}" -name '.DS_Store' -delete
if command -v xattr >/dev/null 2>&1; then
  xattr -cr "${BUNDLE_DIR}"
fi

codesign --force --deep --sign - "${BUNDLE_DIR}"
codesign --verify --deep --strict "${BUNDLE_DIR}"

echo "Created and verified macOS app bundle: ${BUNDLE_DIR} (v${APP_VERSION})"
echo "Launch with: open \"${BUNDLE_DIR}\""
