#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""M8 frozen schema conformance, cross-layer command parity, M6 disposition, and i18n check."""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

from test_m4_acceptance import Client


SCHEMA_FILES = (
    "protocol-v1.schema.json",
    "workspace-prefs-v1.schema.json",
    "export-recipe-v1.schema.json",
    "recovery-manifest-v1.schema.json",
    "assist-config-v1.schema.json",
)


def check_frozen_schemas(root: Path) -> dict:
    schema_dir = root / "modernization" / "protocol" / "schemas"
    loaded = {}
    for fname in SCHEMA_FILES:
        path = schema_dir / fname
        assert path.is_file(), f"Missing frozen schema {path}"
        doc = json.loads(path.read_text(encoding="utf-8"))
        assert doc.get("$schema") == "https://json-schema.org/draft/2020-12/schema", fname
        assert doc.get("$id", "").endswith(f"/{fname}"), fname
        if fname != "protocol-v1.schema.json":
            assert doc.get("additionalProperties") is True, (
                f"{fname} must allow additionalProperties for forward/downgrade tolerance"
            )
        loaded[fname] = doc

    # M6 disposition invariant: optional local assistance stays strictly opt-in (enabled=false default)
    assist_schema = loaded["assist-config-v1.schema.json"]
    assert assist_schema["properties"]["enabled"]["default"] is False, "M6 must remain disabled by default"
    assist_rs = (root / "modernization" / "desktop" / "src-tauri" / "src" / "assist.rs").read_text(
        encoding="utf-8"
    )
    assert "enabled: false," in assist_rs, "assist.rs Default must keep enabled: false"
    return loaded


def check_live_worker_schema_and_host_parity(worker_bin: Path, root: Path, proto_schema: dict) -> None:
    expected_count = proto_schema["properties"]["expectedCommandCount"]["const"]
    cmd_schema = proto_schema["properties"]["commandDescriptor"]
    required_keys = set(cmd_schema["required"])
    allowed_grants = set(cmd_schema["properties"]["requiredGrants"]["items"]["enum"])
    id_re = re.compile(cmd_schema["properties"]["id"]["pattern"])

    with subprocess.Popen(
        [str(worker_bin)],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings"),
    ) as process:
        try:
            client = Client(process)
            inv = client.call("session.inventory")
            assert inv["gtkLinked"] is False, inv
            assert inv["gimpVersion"] == "3.2.8", inv

            catalog = client.call("session.commands")
            assert catalog["protocol"] == 1
            assert catalog["count"] == expected_count == len(catalog["commands"]), catalog["count"]

            live_ids = set()
            for entry in catalog["commands"]:
                assert required_keys <= set(entry.keys()), f"Missing keys in {entry}"
                assert id_re.match(entry["id"]), entry["id"]
                assert entry["version"] == 1, entry
                assert isinstance(entry["mutatesDocument"], bool), entry
                assert isinstance(entry["createsUndo"], bool), entry
                assert isinstance(entry["previewSupported"], bool), entry
                assert set(entry["requiredGrants"]) <= allowed_grants, entry
                live_ids.add(entry["id"])

            # Cross-layer parity: every non-binary, non-bootstrap command in worker must be declared json_allowed in Rust commands/registry.rs
            registry_rs = (
                root / "modernization" / "desktop" / "src-tauri" / "src" / "commands" / "registry.rs"
            ).read_text(encoding="utf-8")
            m = re.search(r"commands!\s*\{(.*?)\n\}", registry_rs, re.S)
            assert m, "Could not locate commands! registry block in commands/registry.rs"
            rust_cmds = {
                row.group(1)
                for line in m.group(1).splitlines()
                if "json_allowed" in line
                for row in [re.search(r'"([a-z]+\.[A-Za-z0-9]+)"', line)]
                if row
            }
            host_special = {
                "session.hello",
                "session.shutdown",
                "projection.readRect",
                "layer.thumbnail",
                "smart.bytes",
                "filter.maskBytes",
            }
            missing_in_rust = live_ids - rust_cmds - host_special
            assert not missing_in_rust, f"Commands missing from Rust allowlist: {sorted(missing_in_rust)}"
            process.stdin.close()
            assert process.wait(timeout=60) == 0, process.returncode
        finally:
            if process.poll() is None:
                process.kill()


def check_i18n_and_keyboard_help(root: Path) -> None:
    desktop = root / "modernization" / "desktop" / "src"
    i18n_path = desktop / "i18n.ts"
    assert i18n_path.is_file(), "Missing localization module src/i18n.ts"
    i18n_src = i18n_path.read_text(encoding="utf-8")
    for loc in ("en:", "es:", "de:"):
        assert loc in i18n_src, f"Missing locale dictionary {loc} in i18n.ts"
    assert "Intl.NumberFormat" in i18n_src and "Intl.DateTimeFormat" in i18n_src, (
        "i18n.ts must use Intl formatting APIs"
    )

    # Extract per-locale keys to verify zero missing translations across en/es/de
    blocks = {}
    for code in ("en", "es", "de"):
        m = re.search(rf"\b{code}:\s*\{{(.*?)\n  \}},", i18n_src, re.S)
        assert m, f"Could not parse locale block '{code}' in i18n.ts"
        blocks[code] = set(re.findall(r'^\s*"([a-zA-Z0-9_.-]+)"\s*:', m.group(1), re.M))
        assert len(blocks[code]) >= 20, f"Locale '{code}' too small: {len(blocks[code])}"
    assert blocks["en"] == blocks["es"] == blocks["de"], (
        f"Locale key mismatch: es-diff={blocks['en'] ^ blocks['es']}, de-diff={blocks['en'] ^ blocks['de']}"
    )

    help_dlg = desktop / "components" / "KeyboardHelpDialog.tsx"
    assert help_dlg.is_file(), "Missing KeyboardHelpDialog.tsx"
    help_src = help_dlg.read_text(encoding="utf-8")
    assert "<dialog" in help_src and "showModal()" in help_src, "KeyboardHelpDialog must be native <dialog>"


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit("Usage: test_m8_schema_upgrade.py <gimp-next-worker>")
    worker_bin = Path(sys.argv[1]).resolve()
    root = Path(__file__).resolve().parents[2]
    schemas = check_frozen_schemas(root)
    proto = schemas["protocol-v1.schema.json"]
    expected_count = proto["properties"]["expectedCommandCount"]["const"]
    check_live_worker_schema_and_host_parity(worker_bin, root, proto)
    check_i18n_and_keyboard_help(root)
    print(f"M8_SCHEMA_FREEZE_PARITY_AND_I18N_PASS (5 frozen schemas, {expected_count} commands verified, 3 locales)")


if __name__ == "__main__":
    main()
