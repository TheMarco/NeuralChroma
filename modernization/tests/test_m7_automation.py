#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""M7 batch automation over a persistent protocol v1 worker."""

import os
import re
import subprocess
import sys
import tempfile
from pathlib import Path

from test_m4_acceptance import Client
from test_m5_artwork import decode_png, write_rgba_png
from test_worker_protocol import FIXTURES


CATEGORIES = {"document", "session", "image", "layer", "mask", "text",
              "select", "paint", "opacity", "filter", "path", "history",
              "export", "assist", "batch", "color", "projection", "shape", "edit", "channel", "smart"}
CODECS = {"xcf": "gimp:xcf", "png": "gegl:png", "jpeg": "gegl:jpg",
          "webp": "gegl:webp", "tiff": "gegl:tiff", "hdr": "gegl:rgbe"}
GRANTS = {"read:file", "write:destination", "edit:document", "read:document", "read:selection"}
FILTERS = ("gegl:gaussian-blur", "gegl:exposure", "gegl:levels",
           "gegl:unsharp-mask", "gegl:dropshadow", "gegl:hue-chroma",
           "gegl:color-temperature", "gegl:shadows-highlights",
           "gegl:vignette", "gimp:curves")
TRIPLE = re.compile(r"^\d+\.\d+\.\d+$")


def check_inventory(client):
    inv = client.call("session.inventory")
    assert inv["gimpVersion"] == "3.2.8", inv
    assert TRIPLE.match(inv["geglVersion"]), inv
    assert TRIPLE.match(inv["bablVersion"]), inv
    assert inv["gtkLinked"] is False
    assert inv["totalGeglOperations"] > 50
    codecs = {entry["format"]: entry for entry in inv["codecs"]}
    assert len(inv["codecs"]) == len(codecs) == len(CODECS)
    for cid, prefix in CODECS.items():
        entry = codecs[cid]
        assert entry["canImport"] is True and entry["canExport"] is True, (cid, entry)
        assert entry["loaderOp"] == prefix + "-load"
        assert entry["saverOp"] == {"jpeg": "libjpeg", "hdr": "rgbe"}.get(cid, prefix + "-save")
        assert entry["required"] is (cid in ("xcf", "png", "jpeg"))
    filters = {entry["operation"]: entry for entry in inv["liveFilters"]}
    assert len(inv["liveFilters"]) == len(filters) >= 10
    for op in FILTERS:
        entry = filters[op]
        assert entry["available"] is True and entry["label"], (op, entry)


def check_commands(client):
    listed = client.call("session.commands")
    assert listed["protocol"] == 1
    assert listed["count"] == len(listed["commands"]) >= 168
    commands = {entry["id"]: entry for entry in listed["commands"]}
    assert len(commands) == listed["count"]
    assert {entry["category"] for entry in commands.values()} == CATEGORIES
    for cid, entry in commands.items():
        assert entry["version"] == 1, cid
        assert entry["category"] == cid.split(".")[0] and entry["category"] in CATEGORIES
        assert isinstance(entry["requiredGrants"], list)
        assert set(entry["requiredGrants"]) <= GRANTS, cid
        for key in ("mutatesDocument", "createsUndo", "previewSupported"):
            assert isinstance(entry[key], bool), (cid, key)
        assert not entry["createsUndo"] or entry["mutatesDocument"], cid
    for cid in ("session.inventory", "session.commands"):
        assert not commands[cid]["requiredGrants"] and not commands[cid]["mutatesDocument"]
    batch = commands["batch.resizeExport"]
    assert set(batch["requiredGrants"]) == {"read:file", "write:destination"}
    assert batch["previewSupported"] and not batch["mutatesDocument"]
    assert commands["layer.create"]["createsUndo"] and not commands["history.undo"]["createsUndo"]
    assert commands["document.open"]["requiredGrants"] == ["read:file"]


def check_batch(client, directory):
    call = client.call
    call("document.create", width=64, height=48, background="white")
    clean = client.call("document.snapshot")["snapshot"]
    assert not clean["dirty"] and not clean["warnings"]
    background = clean["layers"][0]["id"]
    original_pixels = client.projection()

    def assert_intact():
        snap = call("document.snapshot")["snapshot"]
        assert snap == clean, "batch touched the interactive document"
        assert client.projection() == original_pixels
        assert not list(directory.glob(".gimp-next-*"))

    big = directory / "wide.png"
    write_rgba_png(big, 2400, 1200,
                   lambda x, y: (0, 0, 0, 0) if x < 1200 else (200, 100, 50, 255))
    out = directory / "wide.jpg"
    args = dict(inputPath=str(big), destPath=str(out), matteHex="#224466")
    preview = call("batch.resizeExport", **args, dryRun=True)
    assert set(directory.iterdir()) == {big}, "dryRun wrote a file"
    assert preview["dryRun"] is True and "bytes" not in preview
    assert preview["inputPath"] == str(big) and preview["destPath"] == str(out)
    assert preview["format"] == "jpeg" and preview["warnings"] == []
    assert (preview["origWidth"], preview["origHeight"]) == (2400, 1200)
    assert (preview["outWidth"], preview["outHeight"]) == (1600, 800)
    assert preview["resized"] and not preview["upscaled"]
    assert preview["hadAlpha"] and preview["matteApplied"]
    assert preview["sourcePrecision"] == "u8-non-linear"
    assert preview["sourceProfile"] == clean["colorProfile"]
    assert_intact()

    result = call("batch.resizeExport", **args, quality=95)
    assert result == dict(preview, dryRun=False, bytes=out.stat().st_size)
    assert out.read_bytes().startswith(b"\xff\xd8")
    # Read the actual JPEG as a second document while the first remains open.
    jpeg = call("document.importImage", path=str(out))["snapshot"]
    assert (jpeg["width"], jpeg["height"]) == (1600, 800)
    matte, solid = (0x22, 0x44, 0x66), (200, 100, 50)
    for x, want in ((400, matte), (1200, solid)):
        got = client.sample(x, 400)["srgb8"][:3]
        assert max(abs(a - b) for a, b in zip(got, want)) <= 4, (got, want)
    call("document.close")
    client.state = clean
    assert_intact()

    small = directory / "small.png"
    write_rgba_png(small, 640, 480, lambda x, y: (10, 20, 30, 255))
    keep = directory / "small-out.png"
    kept = call("batch.resizeExport", inputPath=str(small), destPath=str(keep), format="png")
    assert (kept["origWidth"], kept["origHeight"]) == (640, 480)
    assert (kept["outWidth"], kept["outHeight"]) == (640, 480)
    assert not kept["resized"] and not kept["upscaled"] and not kept["matteApplied"]
    assert kept["bytes"] == keep.stat().st_size
    assert decode_png(keep)[:2] == (640, 480)
    assert_intact()

    missing = FIXTURES / "f0-missing-op.xcf"
    frozen = missing.read_bytes()
    legacy = call("batch.resizeExport", inputPath=str(missing),
                  destPath=str(directory / "legacy.jpg"))
    assert any("gegl:missing-op" in warning for warning in legacy["warnings"])
    assert missing.read_bytes() == frozen, "source file was modified"
    assert legacy["bytes"] == (directory / "legacy.jpg").stat().st_size
    assert_intact()

    corrupt, corrupt_out = directory / "corrupt.png", directory / "corrupt.jpg"
    # Preserve the header and trailer to exercise the decoder preflight.
    damaged = bytearray(small.read_bytes())
    damaged[damaged.index(b"IDAT") + 4] ^= 0xff
    corrupt.write_bytes(damaged)
    call("batch.resizeExport", inputPath=str(corrupt), destPath=str(corrupt_out),
         error="FAILED")
    assert not corrupt_out.exists()
    assert_intact()

    frozen = small.read_bytes()
    hardlink = directory / "alias.png"
    os.link(small, hardlink)
    for alias in (small, directory / "SMALL.PNG", hardlink):
        for dry in (False, True):
            error = call("batch.resizeExport", inputPath=str(small), destPath=str(alias),
                         dryRun=dry, error="INVALID_ARGUMENT")
            assert error["target"] == "destPath"
            assert small.read_bytes() == frozen
    # A write failure after a successful load must also release the image.
    call("batch.resizeExport", inputPath=str(small), destPath=str(directory / "missing" / "x.jpg"),
         error="FAILED")
    assert_intact()

    stroke = call("paint.begin", layerId=background, component="layer", brushSize=8,
                  hardness=1, pressureToOpacity=False, colorHex="#ff0000",
                  coords=dict(x=8, y=8, pressure=1))["strokeId"]
    call("paint.append", strokeId=stroke, points=[dict(x=16, y=8, pressure=1, timeMs=8)])
    call("paint.commit", strokeId=stroke)
    assert client.state["dirty"] and client.projection() != original_pixels
    call("history.undo")
    assert not client.state["dirty"] and client.projection() == original_pixels
    call("document.close")


def check_mask_inspection(client, directory):
    call = client.call
    asset, project, output = directory / "link.png", directory / "mask.XCF", directory / "mask.png"
    write_rgba_png(asset, 64, 64, lambda x, y: (100, 22, 203, 255))
    call("document.create", width=64, height=64, background="black")
    layer = call("layer.placeLinked", path=str(asset))["layerId"]
    call("mask.add", layerId=layer, init="white")
    composite = client.projection()
    call("mask.setShow", layerId=layer, show=True)
    inspected = client.projection()
    assert inspected != composite
    call("document.saveCopy", destPath=str(project))
    before = client.state
    call("batch.resizeExport", inputPath=str(project), destPath=str(output), format="png")
    assert decode_png(output)[2] == composite
    assert call("document.snapshot")["snapshot"] == before and client.projection() == inspected
    call("document.close")

    # Inspection is a display choice. Composite commands must read the
    # artwork, even when the displayed mask belongs to a nested layer.
    base = call("document.create", width=48, height=32, background="white")["snapshot"]["layers"][0]["id"]
    folder = call("layer.create", kind="group", name="Group")["layerId"]
    child = call("layer.create", parentId=folder, name="Red", fill="white")["layerId"]
    call("layer.fill", layerId=child, colorHex="#ff2200")
    call("select.rect", x=5, y=4, width=23, height=21)
    call("mask.add", layerId=child, init="selection")
    call("select.clear")
    composite = client.projection()
    call("mask.setShow", layerId=child, show=True)
    inspected, original = client.projection(), client.state["layers"]
    assert inspected != composite
    call("edit.copyToPng", merged=True, path=str(output))
    assert decode_png(output)[2] == composite and client.projection() == inspected
    for command, args in [
        ("layer.stampVisible", {}), ("layer.mergeVisible", {}), ("image.flatten", {}),
        ("layer.mergeDown", dict(layerId=folder)), ("layer.mergeSelected", dict(layerIds=[folder, base])),
        ("smart.convert", dict(layerIds=[folder, base])),
    ]:
        call(command, **args)
        assert client.projection() == composite, command
        call("history.undo")
        assert client.projection() == inspected and client.state["layers"] == original, command
    source = client.state
    ref = {k: source[k] for k in ("document", "incarnation", "revision")}
    client.state = {}
    target = call("document.create", width=48, height=32, background="white")["snapshot"]["layers"][0]["id"]
    call("image.applyImage", layerId=target, source=dict(ref, channel="rgb"), target="layer", blend="normal")
    assert client.projection() == composite
    call("document.close")
    client.state = source
    assert client.projection() == inspected
    call("document.close")


def check_options(client, directory):
    """Exercise the same entry point without a current document."""
    source = directory / "portrait.PNG"
    write_rgba_png(source, 30, 40, lambda x, y: (10, 20, 30, 200))
    dest = directory / "portrait.TIF"
    args = dict(inputPath=str(source), destPath=str(dest))
    for invalid in (dict(inputPath="portrait.PNG"), dict(destPath="out.jpg"),
                    dict(inputPath=str(directory / "missing.png")),
                    dict(maxLongEdge=15), dict(maxLongEdge=16385), dict(maxLongEdge=16.5),
                    dict(format="gif"), dict(format=None), dict(quality=0), dict(quality=101),
                    dict(matteHex="#abcd"), dict(bitDepth=12), dict(bitDepth=16),
                    dict(format="webp", bitDepth=16), dict(dryRun=1), dict(stripMetadata=1)):
        client.call("batch.resizeExport", **dict(args, **invalid), error="INVALID_ARGUMENT")
    assert not dest.exists()

    # 30 * 18 / 40 is exactly 13.5, so the short edge must round up.
    result = client.call("batch.resizeExport", **args, format="tiff", bitDepth=16, maxLongEdge=18)
    assert (result["outWidth"], result["outHeight"]) == (14, 18)
    assert result["bytes"] == dest.stat().st_size and result["warnings"] == []
    for fmt, depth in (("png", 16), ("webp", 8), ("jpeg", 8)):
        source, dest = dest, directory / ("converted." + fmt)
        result = client.call("batch.resizeExport", inputPath=str(source), destPath=str(dest),
                             format=fmt, bitDepth=depth)
        assert (result["origWidth"], result["origHeight"]) == (14, 18)
        assert result["sourcePrecision"] == ("u8-non-linear" if fmt == "jpeg" else "u16-non-linear")
        assert result["bytes"] == dest.stat().st_size and result["warnings"] == []
    assert not list(directory.glob(".gimp-next-*"))


def check_ux_studio_commands(client):
    call = client.call
    fonts = call("text.listFonts")["fonts"]
    assert isinstance(fonts, list) and len(fonts) > 0, fonts

    call("document.create", width=320, height=240, background="white")
    # First-class shapes (rounded rect + arrow)
    rect_id = call("shape.create", kind="rounded-rect", x=20, y=30, width=100, height=60,
                   cornerRadius=12, fillEnabled=True, fillHex="#3b82f6",
                   strokeEnabled=True, strokeHex="#ffffff", strokeWidth=3)["layerId"]
    arrow_id = call("shape.create", kind="arrow", x1=30, y1=150, x2=180, y2=180,
                    strokeHex="#ff5500", strokeWidth=4)["layerId"]

    # Alignment + Expand to canvas
    call("layer.align", layerId=rect_id, alignment="centerH")
    snap = call("document.snapshot")["snapshot"]
    rect_layer = next(l for l in snap["layers"] if l["id"] == rect_id)
    assert rect_layer["width"] < 320
    call("layer.resizeToImage", layerId=rect_id)
    snap2 = call("document.snapshot")["snapshot"]
    rect_expanded = next(l for l in snap2["layers"] if l["id"] == rect_id)
    assert (rect_expanded["width"], rect_expanded["height"]) == (320, 240)

    # Selection direct pixel move + outline stroke
    call("select.rect", x=100, y=30, width=80, height=60)
    call("select.moveContent", layerId=rect_id, dx=25, dy=15)
    snap3 = call("document.snapshot")["snapshot"]
    assert not snap3["selection"]["empty"]
    assert snap3["selection"]["x"] == 125 and snap3["selection"]["y"] == 45
    assert "shape" not in next(l for l in snap3["layers"] if l["id"] == rect_id)
    call("select.stroke", layerId=rect_id, colorHex="#ff00aa", lineWidth=3)
    moved_pixels = client.projection()
    # A stale recipe used to redraw the whole rectangle, erasing the move
    # and stroke. Undo the pixel edits to get the editable shape back.
    call("shape.update", layerId=rect_id, fillHex="#22c55e", error="INVALID_TARGET")
    assert client.projection() == moved_pixels
    call("history.undo")
    call("history.undo")
    assert next(l for l in client.state["layers"] if l["id"] == rect_id)["shape"] == rect_expanded["shape"]
    call("select.clear")

    # Drop shadow live filter + rich text typography
    pv = call("filter.previewBegin", layerId=arrow_id, operation="gegl:dropshadow",
              properties=dict(x=6, y=8, radius=10, opacity=0.6))
    call("filter.commitLive", previewId=pv["previewId"])
    txt_id = call("text.create", content="Studio", x=24, y=24, fontSize=36,
                  colorHex="#111111", justify="center", lineSpacing=4.0, letterSpacing=1.5)["layerId"]
    call("text.update", layerId=txt_id, justify="right", lineSpacing=8.0,
         letterSpacing=2.5, boxMode="fixed", boxWidth=220, boxHeight=90)
    snap4 = call("document.snapshot")["snapshot"]
    txt_layer = next(l for l in snap4["layers"] if l["id"] == txt_id)
    assert txt_layer["text"]["justify"] == "right"
    assert txt_layer["text"]["boxMode"] == "fixed"
    assert abs(txt_layer["text"]["letterSpacing"] - 2.5) < 0.01

    # Parametric re-editable shape update, rotation, pixel-alpha hit-test, grouping, lasso, refine, history, estimate
    snap_shape = call("document.snapshot")["snapshot"]
    shape_node = next(l for l in snap_shape["layers"] if l["id"] == rect_id)
    assert shape_node["shape"]["kind"] == "rounded-rect"
    call("shape.update", layerId=rect_id, fillHex="#22c55e", cornerRadius=24)
    call("layer.rotate", layerId=arrow_id, angleDeg=15.0)
    picked = call("layer.pickAt", x=120, y=50)["layerId"]
    assert picked is not None
    grp_id = call("layer.groupSelected", layerIds=[rect_id, arrow_id], name="Vector Set")["layerId"]
    assert grp_id.startswith("layer-")

    call("select.lasso", points=[dict(x=10, y=10), dict(x=90, y=15), dict(x=60, y=80)])
    call("select.refine", mode="feather", radius=4.0)
    call("select.refine", mode="grow", radius=2.0)
    call("select.clear")

    for op_name, props in (
        ("gegl:hue-chroma", dict(hue=15, chroma=12, lightness=4)),
        ("gegl:color-temperature", dict(originalTemperature=6500, intendedTemperature=7800)),
        ("gegl:shadows-highlights", dict(shadows=25, highlights=-20, whitepoint=0, radius=80)),
        ("gegl:vignette", dict(radius=0.9, softness=0.7, gamma=2.0, proportion=1.0)),
    ):
        p = call("filter.previewBegin", layerId=txt_id, operation=op_name, properties=props)
        call("filter.commitLive", previewId=p["previewId"])

    hist = call("history.list")
    assert len(hist["undo"]) >= 5
    call("history.jump", direction="undo", steps=2)
    call("history.jump", direction="redo", steps=1)

    est = call("export.estimateSize", format="jpeg", quality=85)
    assert est["bytes"] > 100 and est["width"] == 320 and est["height"] == 240
    call("document.close")


def main():
    with tempfile.TemporaryDirectory() as directory, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings"),
    ) as process:
        try:
            client = Client(process)
            check_inventory(client)
            check_commands(client)
            check_ux_studio_commands(client)
            check_batch(client, Path(directory))
            check_mask_inspection(client, Path(directory))
            check_options(client, Path(directory))
            process.stdin.close()
            assert process.wait(timeout=60) == 0, process.returncode
        finally:
            if process.poll() is None:
                process.kill()
    print("M7 automation passed")


if __name__ == "__main__":
    main()
