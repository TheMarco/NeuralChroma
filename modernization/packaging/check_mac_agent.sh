#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
set -euo pipefail
cd "$(dirname "$0")/../macos"
contents="${1:?Pass the Contents folder of a built NeuralChroma Mac app}"
contents="$(cd "$contents" && pwd)"
test -x "$contents/MacOS/gimp-next-worker"
test -d "$contents/Resources"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
bundle="$tmp/AgentSmoke.app/Contents"
mkdir -p "$bundle/MacOS"
ln -s "$contents/Resources" "$bundle/Resources"
ln -s "$contents/MacOS/gimp-next-worker" "$bundle/MacOS/gimp-next-worker"
swiftc -D CHROMA_AGENT_TEST -parse-as-library -swift-version 5 -target "$(uname -m)-apple-macosx15.0" \
    ./*.swift Tests/AgentSmoke.swift -o "$bundle/MacOS/AgentSmoke"
python3 - "$bundle/MacOS/AgentSmoke" <<'PY'
import subprocess, sys
sys.exit(subprocess.run([sys.argv[1]], timeout=90).returncode)
PY
