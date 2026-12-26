#!/usr/bin/env bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Check the independent Workday modules while older monoliths are extracted.
set -euo pipefail
cd "$(dirname "$0")"
rustfmt --edition 2021 --check build.rs src/{delivery,local_retarget,macos_clipboard,movie,movie_process,plugin_pack,press,project,retarget,studio_menu,updates}.rs \
  src/{mcp_catalog,local_mcp_rpc,m3_recovery_rehearsal,unit_tests,real_worker_tests}.rs src/psd_*.rs src/real_worker_tests/*.rs src/adobe_assets/tests/*.rs
