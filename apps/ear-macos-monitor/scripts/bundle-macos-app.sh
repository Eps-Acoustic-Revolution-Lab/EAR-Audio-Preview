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
  local tmp_dir
  tmp_dir="$(mktemp -d)"
  local iconset="${tmp_dir}/AppIcon.iconset"
  mkdir -p "${iconset}"
  python3 - "${iconset}" <<'PY'
import os, struct, sys, zlib

out_dir = sys.argv[1]

def write_png(path, size):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            nx = (x + 0.5) / size
            ny = (y + 0.5) / size
            r, g, b, a = 12, 14, 14, 255
            border = nx < 0.06 or nx > 0.94 or ny < 0.06 or ny > 0.94
            if border:
                r, g, b = 38, 44, 44
            else:
                cell_x = int(nx * 16)
                cell_y = int(ny * 16)
                in_dot = ((nx * 16) - cell_x - 0.5) ** 2 + ((ny * 16) - cell_y - 0.5) ** 2 < 0.14
                bar_heights = [3, 6, 9, 12, 10, 13, 8, 5]
                bar_idx = min(7, max(0, (cell_x - 4)))
                is_bar = 4 <= cell_x <= 11 and (15 - cell_y) <= bar_heights[bar_idx] and cell_y >= 2
                if is_bar and in_dot:
                    r, g, b = 152, 240, 212
                elif in_dot:
                    r, g, b = 30, 38, 38
            row.extend((r, g, b, a))
        rows.append(bytes(row))
    raw = b"".join(rows)
    def chunk(tag, data):
        crc = zlib.crc32(tag + data) & 0xFFFFFFFF
        return struct.pack("!I", len(data)) + tag + data + struct.pack("!I", crc)
    ihdr = struct.pack("!IIBBBBB", size, size, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(raw, 9)) + chunk(b"IEND", b"")
    with open(path, "wb") as fh:
        fh.write(png)

for sz in (16, 32, 128, 256, 512):
    write_png(os.path.join(out_dir, f"icon_{sz}x{sz}.png"), sz)
    write_png(os.path.join(out_dir, f"icon_{sz}x{sz}@2x.png"), sz * 2)
PY
  if command -v iconutil >/dev/null 2>&1; then
    iconutil -c icns "${iconset}" -o "${icns_out}"
  fi
  rm -rf "${tmp_dir}"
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
