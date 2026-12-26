#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""M4 A15 (W1 portion) offline clean-profile & side-by-side stock-GIMP isolation smoke test.

Verifies:
1. Worker runs cleanly in an isolated empty HOME / XDG_CONFIG_HOME / GIMP3_DIRECTORY
   with network proxies disabled and zero prior user settings.
2. Completes full W1 workflow (import PNG -> contiguous select -> maskBackground ->
   live Type -> resize canvas -> 150 ppi -> Save Copy XCF -> transparent PNG export
   with pHYs 150 ppi) offline.
3. Leaves a pre-existing simulated stock GIMP 3.2 profile directory completely untouched
   (byte-identical sentinel files, zero new files created inside stock profile).
4. Optionally smoke-tests the standalone Tauri desktop binary under the same clean profile
   when passed as argv[2].
"""

import hashlib
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, str(Path(__file__).resolve().parent))
from test_m3_workflows import Workflow, check_png, illustration  # noqa: E402
from test_m5_artwork import decode_png, write_rgba_png  # noqa: E402


def tree_digest(root: Path) -> list[tuple[str, str]]:
    items = []
    for p in sorted(root.rglob("*")):
        rel = str(p.relative_to(root))
        if p.is_file():
            items.append((rel, hashlib.sha256(p.read_bytes()).hexdigest()))
        else:
            items.append((rel + "/", "DIR"))
    return items


def run_a15_w1_smoke(worker_bin: Path, desktop_bin: Path | None) -> None:
    assert worker_bin.is_file(), f"Missing worker binary: {worker_bin}"

    with tempfile.TemporaryDirectory(prefix="gimp-next-a15-") as tmp:
        root = Path(tmp)
        clean_home = root / "clean-home"
        clean_cfg = root / "clean-config"
        stock_gimp_dir = clean_home / "Library" / "Application Support" / "GIMP" / "3.0"
        stock_gimp_dir.mkdir(parents=True)
        (stock_gimp_dir / "gimprc").write_text("# Simulated stock GIMP user config\n", encoding="utf-8")
        (stock_gimp_dir / "toolrc").write_text("# Stock GIMP tool order\n", encoding="utf-8")
        stock_before = tree_digest(stock_gimp_dir)

        work_dir = root / "artwork"
        work_dir.mkdir()
        source_png = work_dir / "illustration.png"
        source_png.write_bytes(illustration())
        out_xcf = work_dir / "poster.xcf"
        out_png = work_dir / "poster-print.png"

        env = os.environ.copy()
        env["HOME"] = str(clean_home)
        env["XDG_CONFIG_HOME"] = str(clean_cfg)
        shared = root / "shared"
        shared.mkdir()
        (shared / "workspace-prefs.json").write_text("stable profile sentinel")
        env["GIMP_NEXT_CONFIG_DIR"] = str(shared)
        env["GIMP_NEXT_CHANNEL"] = "stable"
        env["XDG_CACHE_HOME"] = str(root / "clean-cache")
        env["GIMP3_DIRECTORY"] = str(root / "isolated-gimp-next-profile")
        # Ensure zero implicit network access via proxy vars
        env["http_proxy"] = "http://127.0.0.1:9"
        env["https_proxy"] = "http://127.0.0.1:9"
        env["no_proxy"] = ""

        with subprocess.Popen(
            [str(worker_bin)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            env=env,
        ) as proc:
            try:
                wf = Workflow(proc)
                wf.call("document.importImage", path=str(source_png))
                art_id = wf.state["layers"][0]["id"]
                wf.call("select.contiguous", layerId=art_id, x=0, y=0)
                wf.call("select.maskBackground", layerId=art_id)
                wf.call("text.create", name="Title", content="Offline W1", fontSize=32, colorHex="#102030", x=18, y=18)
                wf.call("image.resizeCanvas", width=450, height=540)
                wf.call("image.setResolution", resolutionX=150, resolutionY=150)
                wf.call("document.saveCopy", destPath=str(out_xcf))
                exp = wf.call("document.exportImage", destPath=str(out_png), format="png", bitDepth=8)
                assert exp["hasAlpha"] is True and exp["width"] == 450 and exp["height"] == 540
                wf.call("document.close")

                # Full A15: also verify W3 offline multi-scale nearest-neighbor icon export
                icon_src = work_dir / "marker-src.png"
                red = (220, 40, 60, 255)
                write_rgba_png(
                    icon_src,
                    32,
                    32,
                    lambda x, y: red if 1 <= x < 31 and 1 <= y < 31 else (0, 0, 0, 0),
                )
                wf.call("document.importImage", path=str(icon_src))
                icon_id = wf.state["layers"][0]["id"]
                grp_id = wf.call("layer.create", name="marker-art", kind="group")["layerId"]
                wf.call("layer.reorder", layerId=icon_id, parentId=grp_id, position=0)
                m1 = work_dir / "marker.png"
                m4 = work_dir / "marker@4x.png"
                rec = wf.call(
                    "export.recipeRun",
                    source={"kind": "group", "layerId": grp_id},
                    bounds={"mode": "fixed", "x": 0, "y": 0, "width": 32, "height": 32},
                    sampling="nearest",
                    outputs=[
                        {"scale": 1.0, "destPath": str(m1), "format": "png"},
                        {"scale": 4.0, "destPath": str(m4), "format": "png"},
                    ],
                )
                assert [(o["width"], o["height"]) for o in rec["outputs"]] == [(32, 32), (128, 128)]
                wf.call("document.close")
                proc.stdin.close()
                assert proc.stdout.read() == b""
                assert proc.wait(timeout=15) == 0
            finally:
                if proc.poll() is None:
                    proc.kill()

        # Verify W1 + W3 outputs & untouched stock GIMP profile
        assert out_xcf.is_file() and out_xcf.read_bytes().startswith(b"gimp xcf")
        check_png(out_png, 8)
        w1, h1, _ = decode_png(m1)
        w4, h4, px4 = decode_png(m4)
        assert (w1, h1, w4, h4) == (32, 32, 128, 128)
        assert px4[0:4] == b"\x00\x00\x00\x00" and px4[(4 * 128 + 4) * 4 : (4 * 128 + 4) * 4 + 4] == bytes(red)
        assert source_png.read_bytes() == illustration(), "Source raster was altered"
        stock_after = tree_digest(stock_gimp_dir)
        assert stock_after == stock_before, f"Stock GIMP profile modified: {stock_before} -> {stock_after}"

        # Optional standalone desktop binary clean-profile launch smoke check
        if desktop_bin is not None:
            assert desktop_bin.is_file(), f"Missing desktop binary: {desktop_bin}"
            env["GIMP_NEXT_WORKER_BIN"] = str(worker_bin)
            app = subprocess.Popen(
                [str(desktop_bin)],
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                env=env,
            )
            verify_workday = env.get("NC_VERIFY_WORKDAY") == "1"
            profile = shared / "channel-workday"
            # App setup creates this lock in the selected profile. Cold macOS
            # runners can still be loading the GUI after the initial smoke window.
            deadline = time.monotonic() + 30
            time.sleep(2.5)
            if verify_workday:
                while (app.poll() is None and time.monotonic() < deadline
                       and not (profile / "neuralchroma.instance.lock").is_file()):
                    time.sleep(0.1)
            rc = app.poll()
            assert rc is None, f"Desktop binary exited prematurely under clean profile: rc={rc}"
            app.terminate()
            _, err = app.communicate(timeout=5)
            assert err == b"", f"Desktop binary stderr under clean profile: {err!r}"
            assert tree_digest(stock_gimp_dir) == stock_before, "Desktop binary touched stock GIMP profile"
            if verify_workday:
                entries = {p.name for p in shared.iterdir()}
                assert entries == {"workspace-prefs.json", "channel-workday"}, sorted(entries)
                assert (shared / "workspace-prefs.json").read_text() == "stable profile sentinel"
                assert (profile / "neuralchroma.instance.lock").is_file(), (
                    "Workday did not initialize its profile", sorted(p.name for p in profile.iterdir())
                )

    print("A15_W1_W3_OFFLINE_CLEAN_PROFILE_SMOKE_PASS")


def main() -> None:
    if len(sys.argv) < 2:
        sys.stderr.write("Usage: test_m4_smoke_a15.py <gimp-next-worker> [gimp-next-desktop]\n")
        sys.exit(2)
    worker = Path(sys.argv[1]).resolve()
    desktop = Path(sys.argv[2]).resolve() if len(sys.argv) >= 3 else None
    run_a15_w1_smoke(worker, desktop)


if __name__ == "__main__":
    main()
