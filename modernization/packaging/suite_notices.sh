#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Collect notices on the host which produced the actual worker, before Tauri
# imports its resources. None of these files are loaded as image plug-ins.
set -euo pipefail
worker=modernization/desktop/src-tauri/resources/worker
out="$worker/Notices"
mkdir -p "$out"
cp COPYING LICENSE AUTHORS modernization/packaging/THIRD_PARTY_NOTICES.md "$out/"
cp libgimp/COPYING "$out/LGPL-3.0.txt"
revision="${GITHUB_SHA:-}"
if [[ -z "$revision" ]]; then revision=$(git rev-parse HEAD); fi
[[ "$revision" =~ ^[a-f0-9]{40}$ ]]
printf '%s\n' "https://github.com/TheMarco/NeuralChroma/tree/$revision" > "$out/Sources.txt"
if [[ -f "$worker/gimp-next-worker.exe" ]]; then
  # The same MSYS2 snapshot supplied the DLLs, plugin directories and fonts.
  # Retain its license tree without changing nested or non-ASCII filenames.
  pacman -Q > "$out/BuildPackages.txt"
  tar -czf "$out/MSYS2-licenses.tar.gz" -C /ucrt64/share licenses
  {
    for binary in "$worker"/*.dll; do
      name=$(basename "$binary")
      if [[ -f "/ucrt64/bin/$name" ]]; then
        pacman -Qqo "/ucrt64/bin/$name"
      elif [[ "$name" != *gimp* ]]; then
        echo "No package for $name" >&2
        exit 1
      fi
    done
    pacman -Qqo /ucrt64/lib/gegl-0.4/*.dll /ucrt64/lib/babl-0.1/*.dll
  } | sort -u > "$out/runtime-packages.txt"
  echo "Source archive directory: https://repo.msys2.org/mingw/sources/" >> "$out/Sources.txt"
  while read -r package; do
    version=$(pacman -Q "$package" | cut -d' ' -f2)
    desc="/var/lib/pacman/local/$package-$version/desc"
    base=$(awk '$0=="%BASE%" {getline; print; exit}' "$desc")
    if [[ -z "$base" ]]; then base="${package/mingw-w64-ucrt-x86_64-/mingw-w64-}"; fi
    echo "$package $version https://packages.msys2.org/packages/$package https://packages.msys2.org/base/$base" >> "$out/Sources.txt"
  done < "$out/runtime-packages.txt"
else
  test -x "$worker/gimp-next-worker"
  printf '%s\n' 'https://download.gimp.org/babl/0.1/babl-0.1.128.tar.xz' \
    'https://download.gimp.org/gegl/0.4/gegl-0.4.72.tar.xz' >> "$out/Sources.txt"
  mkdir -p "$out/Ubuntu"
  cp -L /usr/share/common-licenses/{GPL-2,GPL-3,LGPL-2,LGPL-2.1,LGPL-3,Apache-2.0} "$out/Ubuntu/"
  for binary in "$worker/lib/"*.so*; do
    name=$(basename "$binary")
    case "$name" in libgimp*|libgegl*|libbabl*) continue ;; esac
    original=$(realpath -e "/usr/lib/x86_64-linux-gnu/$name")
    record=$(dpkg-query -S "$original")
    package=${record%%:*}
    cp -L "/usr/share/doc/$package/copyright" "$out/Ubuntu/$package.txt"
    printf '%s ' "$name" >> "$out/Sources.txt"
    dpkg-query -W -f='${source:Package} ${source:Version}\n' "$package" >> "$out/Sources.txt"
  done
fi
test -s "$out/Sources.txt"
