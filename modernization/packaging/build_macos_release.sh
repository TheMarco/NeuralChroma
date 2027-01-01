#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Packages a self-contained, verified macOS arm64 NeuralChroma release bundle
# (The AI-Age Image Studio — GPL-3.0-or-later fork of GNU GIMP 3.2.8)
# with zero-GTK gimp-next-worker, relocated libgimp* frameworks, compliance notices,
# SHA-256 checksums, Bill of Materials JSON, and live standalone A15 verification.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SWIFTUI=0
if [[ "${1:-}" == --swiftui ]]; then
  SWIFTUI=1
  shift
  [[ $# -le 1 ]] || { echo "Usage: $0 --swiftui [build-directory]" >&2; exit 2; }
fi
BUILD_DIR="$(cd "${1:-${REPO_ROOT}/_build-ref}" && pwd)"
export MACOSX_DEPLOYMENT_TARGET=15.0
VERSION="$(node -p 'require(process.argv[1]).version' "$REPO_ROOT/modernization/desktop/src-tauri/tauri.conf.json")"
DISPLAY_NAME=NeuralChroma
BUNDLE_ID=org.neuralchroma.studio
XCF_RANK=Owner
WORKDAY_RUNTIME="${2:-}"
# Newer local SDKs can otherwise pull in a Homebrew runtime that requires
# a newer macOS. This option selects only the verified third-party dylibs.
RUNTIME_ARCHIVE="${WORKDAY_RUNTIME:-${NC_MAC_RUNTIME_ARCHIVE:-}}"
ARCH="$(uname -m)"
DIST_NAME="NeuralChroma-${VERSION}-macos-${ARCH}"
OUT_DIR="${BUILD_DIR}/release/${DIST_NAME}"
if (( SWIFTUI )); then
  DISPLAY_NAME="NeuralChroma Mac"
  BUNDLE_ID=org.neuralchroma.studio.swiftui
  XCF_RANK=Alternate
  OUT_DIR="$BUILD_DIR/swiftui"
elif [[ -n "$WORKDAY_RUNTIME" ]]; then
  [[ -f "$WORKDAY_RUNTIME" && "$ARCH" == arm64 ]] || { echo "Expected a macOS arm64 Workday runtime archive" >&2; exit 1; }
  REVISION="$(git -C "$REPO_ROOT" rev-parse HEAD)"
  [[ -z "$(git -C "$REPO_ROOT" status --porcelain)" ]] || { echo "Workday requires a clean checkout" >&2; exit 1; }
  VERSION=$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["version"].split("-")[0])' "$REPO_ROOT/modernization/desktop/src-tauri/tauri.workday.conf.json")
  DISPLAY_NAME="NeuralChroma Workday"
  BUNDLE_ID=org.neuralchroma.studio.workday
  XCF_RANK=Alternate
  mkdir -p "$BUILD_DIR/release"
  OUT_DIR="$(mktemp -d "$BUILD_DIR/release/workday-${REVISION:0:10}.XXXXXX")"
fi
APP_DIR="${OUT_DIR}/${DISPLAY_NAME}.app"
DESKTOP_DIR="${REPO_ROOT}/modernization/desktop"

echo "==> [1/6] Building zero-GTK gimp-next-worker in ${BUILD_DIR}"
ninja -C "${BUILD_DIR}" modernization/adapter/gimp-next-worker

WORKER_SRC="${BUILD_DIR}/modernization/adapter/gimp-next-worker"
if otool -L "${WORKER_SRC}" | grep -iE 'lib(gtk|gdk)-'; then
  echo "ERROR: gimp-next-worker unexpectedly links GTK/GDK3!" >&2
  exit 1
fi
echo "    Verified zero GTK/GDK3 linkage in ${WORKER_SRC}"

echo "==> [2/6] Building desktop binary"
if (( SWIFTUI )); then
  DESKTOP_SRC="$BUILD_DIR/modernization/NeuralChromaMac"
  hub_flags=()
  if [[ -n "${NEURAL_HUB_SDK:-}" ]]; then
    hub_flags=(-I "$NEURAL_HUB_SDK" -L "$NEURAL_HUB_SDK" -lNeuralHub -lhub_client -framework Security)
  fi
  swiftc ${hub_flags[@]+"${hub_flags[@]}"} -parse-as-library -O -target "$ARCH-apple-macosx15.0" \
    "$REPO_ROOT"/modernization/macos/*.swift -o "$DESKTOP_SRC"
elif [[ -n "$WORKDAY_RUNTIME" ]]; then
  (cd "$DESKTOP_DIR" && pnpm build && cd src-tauri && cargo build --locked --profile workday --features tauri/custom-protocol,workday --bin gimp-next-desktop)
  DESKTOP_SRC="$DESKTOP_DIR/src-tauri/target/workday/gimp-next-desktop"
else
  (cd "${DESKTOP_DIR}" && pnpm tauri build --no-bundle)
  DESKTOP_SRC="${DESKTOP_DIR}/src-tauri/target/release/gimp-next-desktop"
fi
if [[ ! -f "${DESKTOP_SRC}" ]]; then
  echo "ERROR: Release binary missing at ${DESKTOP_SRC}" >&2
  exit 1
fi

echo "==> [3/6] Assembling self-contained ${APP_DIR}"
if (( SWIFTUI )); then
  rm -rf "$APP_DIR"
elif [[ -z "$WORKDAY_RUNTIME" ]]; then
  rm -rf "$OUT_DIR"
fi
mkdir -p \
  "${APP_DIR}/Contents/MacOS" \
  "${APP_DIR}/Contents/Frameworks" \
  "${APP_DIR}/Contents/Resources"

cp "${DESKTOP_SRC}" "${APP_DIR}/Contents/MacOS/gimp-next-desktop"
ln -sf gimp-next-desktop "${APP_DIR}/Contents/MacOS/neuralchroma"
cp "${WORKER_SRC}" "${APP_DIR}/Contents/MacOS/gimp-next-worker"
chmod 755 "${APP_DIR}/Contents/MacOS/gimp-next-desktop" "${APP_DIR}/Contents/MacOS/gimp-next-worker"

if (( SWIFTUI )); then
  cp "$REPO_ROOT/modernization/fixtures/workday/Solstice.xcf" "$APP_DIR/Contents/Resources/"
  cp "$REPO_ROOT/website/assets/solstice-gold.png" "$APP_DIR/Contents/Resources/Solstice.png"
if [[ -n "${NEURAL_HUB_SDK:-}" ]]; then
    cp "$NEURAL_HUB_SDK/NeuralHubHelp.html" "$APP_DIR/Contents/Resources/"
fi
elif [[ -f "${REPO_ROOT}/modernization/macos-helper/neuralchroma_macos_helper.swift" ]]; then
  echo "==> Compiling native Apple Vision / Metal helper (neuralchroma-macos-helper)"
  swiftc -target "$ARCH-apple-macosx15.0" -O -framework Vision -framework CoreImage -framework CoreGraphics -framework ImageIO -framework AppKit \
    "${REPO_ROOT}/modernization/macos-helper/neuralchroma_macos_helper.swift" \
    -o "${BUILD_DIR}/modernization/neuralchroma-macos-helper"
  cp "${BUILD_DIR}/modernization/neuralchroma-macos-helper" "${APP_DIR}/Contents/MacOS/neuralchroma-macos-helper"
  chmod 755 "${APP_DIR}/Contents/MacOS/neuralchroma-macos-helper"
fi

GIMP_LIBS=(
  "libgimpbase/libgimpbase-3.0.0.dylib"
  "libgimpcolor/libgimpcolor-3.0.0.dylib"
  "libgimpconfig/libgimpconfig-3.0.0.dylib"
  "libgimpmath/libgimpmath-3.0.0.dylib"
  "libgimpmodule/libgimpmodule-3.0.0.dylib"
  "libgimpthumb/libgimpthumb-3.0.0.dylib"
)

for rel in "${GIMP_LIBS[@]}"; do
  src="${BUILD_DIR}/${rel}"
  base="$(basename "${rel}")"
  cp "${src}" "${APP_DIR}/Contents/Frameworks/${base}"
  chmod 755 "${APP_DIR}/Contents/Frameworks/${base}"
done

if [[ -n "$RUNTIME_ARCHIVE" ]]; then
  python3 "$REPO_ROOT/modernization/packaging/workday.py" runtime "$RUNTIME_ARCHIVE" "$APP_DIR"
else
# Copy GEGL and Babl plugin modules into Contents/Resources/{gegl,babl}-modules
# (no dots in folder names so Apple codesign never mistakes them for nested bundles)
GEGL_MOD_DIR="$(pkg-config --variable=pluginsdir gegl-0.4 2>/dev/null || true)"
if [[ -z "${GEGL_MOD_DIR}" || ! -d "${GEGL_MOD_DIR}" ]]; then
  GEGL_PREFIX="$(pkg-config --variable=libdir gegl-0.4 2>/dev/null || true)"
  GEGL_MOD_DIR="${GEGL_PREFIX}/gegl-0.4"
fi
if [[ -d "${GEGL_MOD_DIR}" ]]; then
  mkdir -p "${APP_DIR}/Contents/Resources/gegl-modules"
  cp -R "${GEGL_MOD_DIR}/"*.dylib "${APP_DIR}/Contents/Resources/gegl-modules/" 2>/dev/null || true
fi

BABL_PREFIX="$(pkg-config --variable=libdir babl-0.1 2>/dev/null || true)"
if [[ -d "${BABL_PREFIX}/babl-0.1" ]]; then
  mkdir -p "${APP_DIR}/Contents/Resources/babl-modules"
  cp -R "${BABL_PREFIX}/babl-0.1/"*.dylib "${APP_DIR}/Contents/Resources/babl-modules/" 2>/dev/null || true
fi

fi

# Recursively bundle all non-system (Homebrew / build-tree) dylibs into Contents/Frameworks
# so NeuralChroma.app runs on clean macOS machines with zero Homebrew dependencies installed.
python3 - "${APP_DIR}" "${BUILD_DIR}" "$RUNTIME_ARCHIVE" <<'PY'
import os, shutil, subprocess, sys
from pathlib import Path

app_dir = Path(sys.argv[1])
build_dir = Path(sys.argv[2])
fw_dir = app_dir / "Contents/Frameworks"
macos_dir = app_dir / "Contents/MacOS"

def is_system_dep(dep: str) -> bool:
    return (
        dep.startswith("/System/")
        or dep.startswith("/usr/lib/")
        or dep.startswith("@executable_path/")
        or dep.startswith("@loader_path/")
        or dep.startswith("@rpath/")
    )

def list_deps(macho: Path):
    out = subprocess.check_output(["otool", "-L", str(macho)], text=True)
    deps = []
    for line in out.splitlines()[1:]:
        line = line.strip()
        if not line:
            continue
        dep = line.split(" (")[0]
        deps.append(dep)
    return deps

def resolve_dep(dep: str, parent: Path):
    if sys.argv[3]:
        raise SystemExit(f"Dependency missing from the pinned Workday runtime: {dep} for {parent.name}")
    if os.path.isfile(dep):
        return Path(os.path.realpath(dep))
    if dep.startswith("@rpath/"):
        base = dep[len("@rpath/"):]
        for candidate in [fw_dir / base, Path("/opt/homebrew/lib") / base, Path("/usr/local/lib") / base]:
            if candidate.is_file():
                return Path(os.path.realpath(candidate))
        for hit in build_dir.rglob(base):
            if hit.is_file():
                return Path(os.path.realpath(hit))
    return None

queue = [macos_dir / "gimp-next-worker"]
for sub in [fw_dir, app_dir / "Contents/Resources/gegl-modules", app_dir / "Contents/Resources/babl-modules"]:
    if sub.is_dir():
        queue.extend(sorted(sub.glob("*.dylib")))

seen = set()
copied_map = {p.name: p for p in fw_dir.glob("*.dylib")}

while queue:
    macho = queue.pop(0)
    key = str(macho.resolve())
    if key in seen or not macho.is_file():
        continue
    seen.add(key)

    os.chmod(macho, 0o755)
    for dep in list_deps(macho):
        if dep.startswith("/System/") or dep.startswith("/usr/lib/"):
            continue
        if dep.startswith("@rpath/"):
            base = dep[len("@rpath/"):]
            if base not in copied_map:
                src = resolve_dep(dep, macho)
                if src and not str(src).startswith(("/System/", "/usr/lib/")):
                    dst = fw_dir / base
                    shutil.copy2(src, dst)
                    os.chmod(dst, 0o755)
                    subprocess.run(["install_name_tool", "-id", f"@rpath/{base}", str(dst)], check=False, stderr=subprocess.DEVNULL)
                    copied_map[base] = dst
                    queue.append(dst)
            continue
        if is_system_dep(dep):
            continue
        base = os.path.basename(dep)
        if base == macho.name and macho.parent == fw_dir:
            subprocess.run(["install_name_tool", "-id", f"@rpath/{base}", str(macho)], check=False, stderr=subprocess.DEVNULL)
            continue
        if base not in copied_map:
            src = resolve_dep(dep, macho)
            if not src or not src.is_file():
                continue
            dst = fw_dir / base
            shutil.copy2(src, dst)
            os.chmod(dst, 0o755)
            subprocess.run(["install_name_tool", "-id", f"@rpath/{base}", str(dst)], check=False, stderr=subprocess.DEVNULL)
            copied_map[base] = dst
            queue.append(dst)
        subprocess.run(["install_name_tool", "-change", dep, f"@rpath/{base}", str(macho)], check=False, stderr=subprocess.DEVNULL)

# Ensure clean rpaths on worker, Frameworks, and GEGL/Babl plugin dylibs
def ensure_rpath(macho: Path, rpath: str):
    out = subprocess.check_output(["otool", "-l", str(macho)], text=True)
    lines = out.splitlines()
    existing = []
    for i, line in enumerate(lines):
        if "cmd LC_RPATH" in line and i + 2 < len(lines):
            parts = lines[i + 2].strip().split()
            if len(parts) >= 2:
                existing.append(parts[1])
    for rp in existing:
        if str(build_dir) in rp or "/opt/homebrew" in rp or "/usr/local" in rp:
            subprocess.run(["install_name_tool", "-delete_rpath", rp, str(macho)], check=False, stderr=subprocess.DEVNULL)
    if rpath not in existing:
        subprocess.run(["install_name_tool", "-add_rpath", rpath, str(macho)], check=False, stderr=subprocess.DEVNULL)

ensure_rpath(macos_dir / "gimp-next-worker", "@executable_path/../Frameworks")
for d in fw_dir.glob("*.dylib"):
    ensure_rpath(d, "@loader_path")
for sub in [app_dir / "Contents/Resources/gegl-modules", app_dir / "Contents/Resources/babl-modules"]:
    if sub.is_dir():
        for d in sub.glob("*.dylib"):
            ensure_rpath(d, "@loader_path/../../Frameworks")

print(f"    Relocated {len(copied_map)} standalone Frameworks dylibs into {fw_dir}")
PY

if otool -L "${APP_DIR}/Contents/MacOS/gimp-next-worker" | grep -E '/opt/homebrew|/usr/local'; then
  echo "ERROR: Bundled macOS worker still links external Homebrew dylibs!" >&2
  exit 1
fi

# Copy resources, icon, licenses, and recovery guidance
cp "${DESKTOP_DIR}/src-tauri/icons/icon.png" "${APP_DIR}/Contents/Resources/icon.png"
if [[ -f "${DESKTOP_DIR}/src-tauri/icons/AppIcon.icns" ]]; then
  cp "${DESKTOP_DIR}/src-tauri/icons/AppIcon.icns" "${APP_DIR}/Contents/Resources/AppIcon.icns"
fi
cp "${REPO_ROOT}/COPYING" "${APP_DIR}/Contents/Resources/COPYING"
cp "${REPO_ROOT}/LICENSE" "${APP_DIR}/Contents/Resources/LICENSE"
cp "${REPO_ROOT}/modernization/packaging/THIRD_PARTY_NOTICES.md" "${APP_DIR}/Contents/Resources/THIRD_PARTY_NOTICES.md"
cp "${REPO_ROOT}/modernization/packaging/RECOVERY_AND_COMPATIBILITY_GUIDE.md" "${APP_DIR}/Contents/Resources/RECOVERY_AND_COMPATIBILITY_GUIDE.md"
cp "${REPO_ROOT}/modernization/packaging/PLATFORM_LIMITATIONS.md" "${APP_DIR}/Contents/Resources/PLATFORM_LIMITATIONS.md"

ACTUAL_MIN_MACOS="$(python3 "$REPO_ROOT/modernization/packaging/check_macos.py" "$APP_DIR")"
echo "    Checked the deployment target across executables, frameworks and plug-ins"

cat > "${APP_DIR}/Contents/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleDisplayName</key>
  <string>${DISPLAY_NAME}</string>
  <key>CFBundleExecutable</key>
  <string>gimp-next-desktop</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>${BUNDLE_ID}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${DISPLAY_NAME}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${VERSION}</string>
  <key>CFBundleVersion</key>
  <string>${VERSION}</string>
  <key>LSMinimumSystemVersion</key>
  <string>${ACTUAL_MIN_MACOS}</string>
  <key>NSHighResolutionCapable</key>
  <true/>
  <key>CFBundleDocumentTypes</key>
  <array>
      <dict>
          <key>CFBundleTypeName</key><string>NeuralChroma / GIMP Project</string>
          <key>CFBundleTypeRole</key><string>Editor</string>
          <key>LSHandlerRank</key><string>${XCF_RANK}</string>
          <key>LSItemContentTypes</key>
          <array><string>org.gimp.xcf</string></array>
      </dict>
      <dict>
          <key>CFBundleTypeName</key><string>Images and PDF</string>
          <key>CFBundleTypeRole</key><string>Editor</string>
          <key>LSHandlerRank</key><string>Alternate</string>
          <key>LSItemContentTypes</key>
          <array><string>public.image</string><string>com.adobe.pdf</string><string>com.adobe.photoshop-image</string><string>com.adobe.photoshop-large-image</string></array>
      </dict>
      <!-- Keep extension fallbacks for images with missing or nonstandard type declarations. -->
      <dict>
          <key>CFBundleTypeName</key><string>Additional Image Formats</string>
          <key>CFBundleTypeRole</key><string>Editor</string>
          <key>LSHandlerRank</key><string>Alternate</string>
          <key>CFBundleTypeExtensions</key>
          <array><string>psd</string><string>psb</string><string>webp</string><string>heif</string><string>heic</string><string>avif</string><string>hdr</string><string>exr</string><string>svg</string><string>dng</string><string>cr2</string><string>cr3</string><string>nef</string><string>arw</string><string>orf</string><string>raf</string></array>
      </dict>
  </array>
  <key>UTImportedTypeDeclarations</key>
  <array>
      <dict>
          <key>UTTypeIdentifier</key><string>org.gimp.xcf</string>
          <key>UTTypeDescription</key><string>GIMP Image</string>
          <key>UTTypeConformsTo</key><array><string>public.data</string><string>public.image</string></array>
          <key>UTTypeTagSpecification</key>
          <dict><key>public.filename-extension</key><array><string>xcf</string></array></dict>
      </dict>
  </array>
</dict>
</plist>
EOF

SIGNING_IDENTITY="${APPLE_SIGNING_IDENTITY:--}"
ENTITLEMENTS="${REPO_ROOT}/modernization/packaging/entitlements.plist"
NOTARY_PROFILE="${APPLE_NOTARY_PROFILE:-}"

if (( SWIFTUI )); then
  # The native editor accepts only the worker's direct import formats. Keep the
  # stable app's Finder associations, updater and signing channel independent.
  python3 - "$APP_DIR/Contents/Info.plist" <<'PYPLIST'
from pathlib import Path
import plistlib, sys
path = Path(sys.argv[1])
info = plistlib.loads(path.read_bytes())
if info["CFBundleShortVersionString"] == "1.8.0":
    info["CFBundleVersion"] = "1.8.1"
info["CFBundleDocumentTypes"][1:] = [{
    "CFBundleTypeName": "Raster Image", "CFBundleTypeRole": "Editor", "LSHandlerRank": "Alternate",
    "LSItemContentTypes": ["public.png", "public.jpeg", "public.tiff", "org.webmproject.webp"],
}]
path.write_bytes(plistlib.dumps(info))
PYPLIST
  SIGNING_IDENTITY=-
  NOTARY_PROFILE=""
elif [[ -n "$WORKDAY_RUNTIME" ]]; then
  SIGNING_IDENTITY=-
  NOTARY_PROFILE=""
  export NC_VERIFY_WORKDAY=1
fi

submit_for_notarization() {
  if [[ -n "${APPLE_NOTARY_KEYCHAIN:-}" ]]; then
    set -- "$@" --keychain "${APPLE_NOTARY_KEYCHAIN}"
  fi
  xcrun notarytool submit "$@" --keychain-profile "${NOTARY_PROFILE}" --wait
}

sign_macho() {
  local target="$1"
  if [[ "${SIGNING_IDENTITY}" == "-" ]]; then
    codesign --force --sign - "${target}"
  else
    codesign --force --options runtime --timestamp --entitlements "${ENTITLEMENTS}" --sign "${SIGNING_IDENTITY}" "${target}"
  fi
}

echo "==> [4/6] Signing macOS arm64 bundle (identity: ${SIGNING_IDENTITY})"
while IFS= read -r -d '' dylib; do
  sign_macho "${dylib}"
done < <(find "${APP_DIR}/Contents/Frameworks" "${APP_DIR}/Contents/Resources/gegl-modules" "${APP_DIR}/Contents/Resources/babl-modules" -type f -name '*.dylib' -print0 2>/dev/null)

sign_macho "${APP_DIR}/Contents/MacOS/gimp-next-worker"
if [[ -f "${APP_DIR}/Contents/MacOS/neuralchroma-macos-helper" ]]; then
  sign_macho "${APP_DIR}/Contents/MacOS/neuralchroma-macos-helper"
fi
sign_macho "${APP_DIR}/Contents/MacOS/gimp-next-desktop"

if [[ "${SIGNING_IDENTITY}" == "-" ]]; then
  codesign --force --sign - "${APP_DIR}"
else
  codesign --force --options runtime --timestamp --entitlements "${ENTITLEMENTS}" --sign "${SIGNING_IDENTITY}" "${APP_DIR}"
  codesign --verify --deep --strict --verbose=2 "${APP_DIR}"
fi

echo "==> [5/6] Verifying standalone bundle (DYLD_LIBRARY_PATH unset) via A15 offline W1+W3 smoke"
if otool -L "${APP_DIR}/Contents/MacOS/gimp-next-worker" | grep -iE 'lib(gtk|gdk)-'; then
  echo "ERROR: Bundled worker links GTK/GDK3!" >&2
  exit 1
fi
env -u DYLD_LIBRARY_PATH -u LD_LIBRARY_PATH \
  GEGL_PATH="${APP_DIR}/Contents/Resources/gegl-modules" \
  BABL_PATH="${APP_DIR}/Contents/Resources/babl-modules" \
  python3 "${REPO_ROOT}/modernization/tests/test_m4_smoke_a15.py" \
  "${APP_DIR}/Contents/MacOS/gimp-next-worker" \
  "${APP_DIR}/Contents/MacOS/gimp-next-desktop"

if (( SWIFTUI )); then
  echo "==> [6/6] Checking SwiftUI bundle and native XCF round trip"
  codesign --verify --deep --strict "$APP_DIR"
  if [[ -n "$RUNTIME_ARCHIVE" ]]; then
    PYTHONPATH="$REPO_ROOT/modernization/packaging" python3 - "$APP_DIR" "$BUILD_DIR" <<'PYCHECK'
from pathlib import Path
import sys
from workday_runtime import verify_runtime
verify_runtime(Path(sys.argv[1]), Path(sys.argv[2]))
PYCHECK
  fi
  swiftc "$REPO_ROOT/modernization/macos/CanvasNavigation.swift" "$REPO_ROOT/modernization/macos/Engine.swift" "$REPO_ROOT/modernization/macos/Recovery.swift" \
    "$REPO_ROOT/modernization/macos/Tests/Smoke.swift" \
    -o "$BUILD_DIR/modernization/swift-worker-check"
  "$BUILD_DIR/modernization/swift-worker-check" "$APP_DIR/Contents" "$REPO_ROOT/modernization/fixtures/f0/f0.xcf"
  echo "Native Mac app ready at $APP_DIR"
  exit 0
fi

if [[ -n "$WORKDAY_RUNTIME" ]]; then
  codesign --verify --deep --strict "$APP_DIR"
  [[ -z "$(git -C "$REPO_ROOT" status --porcelain)" && "$(git -C "$REPO_ROOT" rev-parse HEAD)" == "$REVISION" ]] || { echo "Source changed during build" >&2; exit 1; }
  python3 "$REPO_ROOT/modernization/packaging/workday.py" tour "$APP_DIR" "$REVISION" "$BUILD_DIR"
  echo "Workday ready at $OUT_DIR"
  exit 0
fi

echo "==> [6/6] Archiving tarball, drag-to-Applications .dmg, SHA256SUMS.txt, and RELEASE_BOM.json"
if [[ -n "${NOTARY_PROFILE}" && "${SIGNING_IDENTITY}" != "-" ]]; then
  echo "==> Notarizing NeuralChroma.app via Apple notarytool (profile: ${NOTARY_PROFILE})"
  NOTARY_ZIP="${BUILD_DIR}/release/${DIST_NAME}-notary.zip"
  rm -f "${NOTARY_ZIP}"
  ditto -c -k --keepParent "${APP_DIR}" "${NOTARY_ZIP}"
  submit_for_notarization "${NOTARY_ZIP}"
  rm -f "${NOTARY_ZIP}"
  xcrun stapler staple "${APP_DIR}"
  xcrun stapler validate "${APP_DIR}"
  spctl --assess --type execute --verbose=4 "${APP_DIR}"
fi

TARBALL="${BUILD_DIR}/release/${DIST_NAME}.tar.gz"
# A rebuild must never leave a previous archive's signature beside new bytes.
rm -f "${TARBALL}.update.json"
tar -C "${OUT_DIR}" -czf "${TARBALL}" NeuralChroma.app
if [[ "${ARCH}" == arm64 && -n "${NOTARY_PROFILE}" && "${SIGNING_IDENTITY}" != "-" ]]; then
  codesign --verify --deep --strict -R='anchor apple generic and identifier "org.neuralchroma.studio" and certificate leaf[subject.OU] = "3ML6V62AF5"' "${APP_DIR}"
  if [[ -n "${NEURALCHROMA_UPDATE_KEY:-}" || -f "${HOME}/.config/neuralchroma/update-signing-key.pem" ]]; then
    node "${REPO_ROOT}/modernization/packaging/sign_update.mjs" "${TARBALL}"
  fi
fi

DMG_PATH="${BUILD_DIR}/release/${DIST_NAME}.dmg"
DMG_STAGE="${BUILD_DIR}/release/dmg-stage-${DIST_NAME}"
rm -rf "${DMG_STAGE}" "${DMG_PATH}"
mkdir -p "${DMG_STAGE}"
cp -R "${APP_DIR}" "${DMG_STAGE}/NeuralChroma.app"
ln -s /Applications "${DMG_STAGE}/Applications"
hdiutil create -volname "NeuralChroma ${VERSION}" -srcfolder "${DMG_STAGE}" -ov -format UDZO "${DMG_PATH}" >/dev/null
rm -rf "${DMG_STAGE}"

if [[ "${SIGNING_IDENTITY}" != "-" ]]; then
  codesign --force --timestamp --sign "${SIGNING_IDENTITY}" "${DMG_PATH}"
  if [[ -n "${NOTARY_PROFILE}" ]]; then
    echo "==> Notarizing and stapling ${DMG_PATH}"
    submit_for_notarization "${DMG_PATH}"
    xcrun stapler staple "${DMG_PATH}"
    xcrun stapler validate "${DMG_PATH}"
  fi
fi

(
  cd "${BUILD_DIR}/release"
  shasum -a 256 \
    "${DIST_NAME}.tar.gz" \
    "${DIST_NAME}.dmg" \
    "${DIST_NAME}/NeuralChroma.app/Contents/MacOS/gimp-next-desktop" \
    "${DIST_NAME}/NeuralChroma.app/Contents/MacOS/gimp-next-worker" \
    > "${OUT_DIR}/SHA256SUMS.txt"
  shasum -a 256 -c "${OUT_DIR}/SHA256SUMS.txt"
)

GIT_REV="$(git -C "${REPO_ROOT}" rev-parse --short HEAD 2>/dev/null || echo 'unknown')"
RUST_VER="$(rustc --version)"
CLANG_VER="$(cc --version | head -n 1)"
NODE_VER="$(node --version)"

python3 - "${OUT_DIR}/RELEASE_BOM.json" "${VERSION}" "${ARCH}" "${GIT_REV}" "${RUST_VER}" "${CLANG_VER}" "${NODE_VER}" "${APP_DIR}" "${REPO_ROOT}/modernization/protocol/schemas/protocol-v1.schema.json" "${ACTUAL_MIN_MACOS}" "$RUNTIME_ARCHIVE" "$REPO_ROOT" "$BUILD_DIR" <<'PY'
import json, subprocess, sys
from pathlib import Path
out, ver, arch, rev, rust, clang, node, app_dir, proto_path, min_macos = sys.argv[1:11]
dylibs = subprocess.check_output(["otool", "-L", f"{app_dir}/Contents/MacOS/gimp-next-worker"], text=True).splitlines()[1:]
proto = json.loads(Path(proto_path).read_text(encoding="utf-8"))
cmd_count = int(proto["properties"]["expectedCommandCount"]["const"])
bom = {
    "product": "NeuralChroma",
    "fullName": "The AI-Age Image Studio",
    "license": "GPL-3.0-or-later",
    "version": ver,
    "identifier": "org.neuralchroma.studio",
    "platform": f"macos-{arch}",
    "minimumMacOS": min_macos,
    "upstreamBaseline": "upstream/gimp-3.2.8",
    "gitRevision": rev,
    "gtkLinkedInWorker": False,
    "protocolVersion": 1,
    "commandCount": cmd_count,
    "toolchain": {"rustc": rust, "cc": clang, "node": node},
    "workerDylibDependencies": [line.strip().split(" (")[0] for line in dylibs],
    "bundledNotices": [
        "Contents/Resources/COPYING",
        "Contents/Resources/LICENSE",
        "Contents/Resources/THIRD_PARTY_NOTICES.md",
        "Contents/Resources/RECOVERY_AND_COMPATIBILITY_GUIDE.md",
        "Contents/Resources/PLATFORM_LIMITATIONS.md",
    ],
}
if sys.argv[11]:
    sys.path.insert(0, str(Path(sys.argv[12]) / "modernization/packaging"))
    from workday_runtime import verify_runtime
    from workday import RUNTIME
    bom["runtimeArchiveSHA256"] = RUNTIME
    bom["dependencies"] = verify_runtime(Path(app_dir), Path(sys.argv[13]))
Path(out).write_text(json.dumps(bom, indent=2) + "\n", encoding="utf-8")
PY

echo "RELEASE_BUNDLE_VERIFIED: ${TARBALL} + ${DMG_PATH}"
