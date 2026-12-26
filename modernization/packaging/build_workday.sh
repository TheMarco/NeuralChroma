#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo "Use an Apple silicon Mac"; exit 1; }
[[ -z "$(git status --porcelain)" ]] || { echo "Use a clean checkout for Workday"; exit 1; }
export MACOSX_DEPLOYMENT_TARGET=15.0
export PATH="/opt/homebrew/opt/gettext/bin:$PATH"
export PKG_CONFIG_PATH="/opt/homebrew/opt/libarchive/lib/pkgconfig:${PKG_CONFIG_PATH:-}"
export XDG_CACHE_HOME="$PWD/_build-ref/workday-cache"
unset CARGO_TARGET_DIR TAURI_CONFIG
mkdir -p "$XDG_CACHE_HOME"
archive="${1:-_build-ref/NeuralChroma-1.5.3-macos-arm64.tar.gz}"
if [[ ! -f "$archive" ]]; then
  [[ "$#" == 0 ]] || { echo "Missing release archive"; exit 1; }
  curl --fail --location --retry 2 -o "$archive" https://github.com/TheMarco/NeuralChroma/releases/download/v1.5.3/NeuralChroma-1.5.3-macos-arm64.tar.gz
fi
if [[ ! -f _build-ref/build.ninja ]]; then
  meson setup _build-ref \
    -Dmodernization-harness=true \
    -Denable-console-bin=true \
    -Drelocatable-bundle=no \
    -Dcheck-update=no \
    -Djavascript=disabled \
    -Dlua=false \
    -Dvala=disabled \
    -Dgi-docgen=disabled \
    -Dappdata-test=disabled \
    -Dheadless-tests=disabled \
    -Dc_args="-I/opt/homebrew/opt/gettext/include -I/opt/homebrew/include" \
    -Dcpp_args="-I/opt/homebrew/opt/gettext/include -I/opt/homebrew/include" \
    -Dc_link_args="-L/opt/homebrew/opt/gettext/lib -L/opt/homebrew/lib" \
    -Dcpp_link_args="-L/opt/homebrew/opt/gettext/lib -L/opt/homebrew/lib"
else
  meson configure _build-ref -Dmodernization-sanitize-worker=false
fi
(cd modernization/desktop && pnpm install --frozen-lockfile)
bash modernization/packaging/build_macos_release.sh _build-ref "$archive"
