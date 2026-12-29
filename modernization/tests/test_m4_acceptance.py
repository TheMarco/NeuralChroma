#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Daily editing and public alpha gates over one persistent protocol v1 worker."""

import json
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import zlib

from test_m3_workflows import PNG, illustration
from test_worker_protocol import FIXTURES, HEADER, read_exact


class Client:
    def __init__(self, process):
        self.process = process
        self.state = {}
        self.sequence = 0

    def call(self, command, *, error=None, base=None, **args):
        self.sequence += 1
        request = dict(protocol=1, session="m4", requestId=str(self.sequence),
                       document=self.state.get("document"),
                       incarnation=self.state.get("incarnation", 0),
                       baseRevision=self.state.get("revision", -1) if base is None else base,
                       command=command, arguments=args)
        message = json.dumps(request).encode()
        self.process.stdin.write(HEADER.pack(len(message), 0) + message)
        self.process.stdin.flush()
        pipe = self.process.stdout
        size, length = HEADER.unpack(read_exact(pipe, HEADER.size))
        response = json.loads(read_exact(pipe, size))
        assert response["requestId"] == request["requestId"]
        assert response["ok"] is (error is None), (command, response)
        if error:
            assert not length and response["error"]["code"] == error, (command, response)
            return response["error"]
        data = response["data"]
        if command == "projection.readRect":
            assert length == args["width"] * args["height"] * 4
            return read_exact(pipe, length)
        assert not length
        if "snapshot" in data:
            state = data["snapshot"]
            if command == "document.save":
                assert state["revision"] == data["savedRevision"] == self.state["revision"]
            elif not command.startswith("document."):
                unchanged = command in ("opacity.cancel", "paint.cancel", "filter.previewAbort",
                                        "mask.setShow") or (
                    command == "opacity.commit" and data.get("committed") is False and state == self.state
                ) or (
                    command == "layer.translate" and args["dx"] == args["dy"] == 0 and state == self.state
                ) or (
                    command == "edit.copyToPng" and not args.get("cut")
                ) or (
                    command in ("image.convertMode", "image.convertPrecision", "image.guides", "filter.mask", "layer.gradientMap", "layer.applyLut",
                                "image.crop", "image.scale", "image.resizeCanvas", "image.setResolution",
                                "select.all", "select.clear", "select.reselect", "select.load",
                                "select.save", "channel.manage", "smart.resize", "shape.update", "layer.setTransform",
                                "layer.properties", "layer.reorder", "text.update", "text.replace", "mask.properties",
                                "paint.commit", "paint.gradient", "paint.bucketFill", "layer.fill", "select.clearPixels", "select.moveContent",
                                "layer.fillSource", "layer.resizeToImage", "layer.rotate", "layer.setMode", "layer.setClipping", "layer.rasterize", "layer.align", "layer.alignCenter", "layer.addAlpha")
                    and state == self.state
                )
                assert state["revision"] == self.state["revision"] + int(not unchanged), command
                if command != "image.setResolution":
                    assert isinstance(data["dirtyRegions"], list)
            self.state = state
        if command == "document.close":
            self.state = {}
        return data

    def projection(self):
        return self.call("projection.readRect", x=0, y=0,
                         width=self.state["width"], height=self.state["height"])

    def pixel(self, x, y):
        return self.call("projection.readRect", x=x, y=y, width=1, height=1)

    def sample(self, x, y, **args):
        data = self.call("color.sample", x=x, y=y, **args)
        assert (data["x"], data["y"]) == (x, y)
        assert data["scope"] == args.get("scope", "merged")
        assert data["radius"] == args.get("radius", 0)
        assert data["precision"] == self.state["precision"]
        assert data["profile"] == self.state["colorProfile"]
        assert len(data["documentRgba"]) == len(data["srgb8"]) == 4
        assert data["srgbHex"] == "#" + bytes(data["srgb8"][:3]).hex()
        assert isinstance(data["outOfGamut"], bool)
        return data


def deep_png():
    """16-bit RGB, including low bits which would be lost in an 8-bit round trip."""
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    header = struct.pack(">IIBBBBB", 32, 16, 16, 2, 0, 0, 0)
    row = b"\0" + b"".join(struct.pack(">HHH", 12345 if x else 0, 34567, 56789)
                           for x in range(32))
    return PNG + chunk(b"IHDR", header) + chunk(b"IDAT", zlib.compress(row * 16)) + chunk(b"IEND", b"")


def check_exports(client, directory, x, y):
    call = client.call
    sample = client.sample(x, y)
    before = client.state
    for fmt, name, options in (("png", "deep.png", dict(bitDepth=16)),
                               ("jpeg", "color.jpg", dict(quality=98))):
        path = directory / name
        result = call("document.exportImage", format=fmt, destPath=str(path), **options)
        assert result["bytes"] == path.stat().st_size and result["hasAlpha"] == (fmt == "png")
        call("document.importImage", path=str(path))
        exported = client.sample(x, y)
        if fmt == "png":
            assert path.read_bytes()[24] == 16 and exported["precision"] == "u16-non-linear"
            if before["colorProfile"]["isBuiltin"]:
                assert abs(exported["documentRgba"][0] - 12345 / 65535) < 1e-5
        assert (
            exported["profile"]["isBuiltin"] == before["colorProfile"]["isBuiltin"]
            and exported["srgb8"][3] == 255
        )
        if not before["colorProfile"]["isBuiltin"]:
            assert exported["profile"]["name"] == before["colorProfile"]["name"]
        tolerance = 1 if fmt == "png" else 4
        assert max(abs(a - b) for a, b in zip(exported["srgb8"], sample["srgb8"])) <= tolerance, (
            fmt, exported, sample)
        call("document.close")
        client.state = before
    assert call("document.snapshot")["snapshot"] == before


def check_color(client, directory):
    call = client.call
    source = directory / "source.png"
    source.write_bytes(deep_png())
    start = call("document.importImage", path=str(source))["snapshot"]
    art = start["layers"][0]["id"]
    assert start["precision"] == "u16-non-linear"
    sample = client.sample(16, 8)
    assert abs(sample["documentRgba"][0] - 12345 / 65535) < 1e-5
    assert sample["srgb8"] == [48, 135, 221, 255] and not sample["outOfGamut"]
    # The clipped corner square contains two columns and two rows.
    average = client.sample(0, 0, radius=1)
    assert abs(average["documentRgba"][0] - 12345 / 65535 / 2) < 1e-5
    for args in (dict(x=-1, y=0), dict(x=32, y=0), dict(x=0, y=16), dict(x=0.2, y=0),
                 dict(x=0, y=0, radius=11), dict(x=0, y=0, radius=-1),
                 dict(x=0, y=0, radius=1.5), dict(x=0, y=0, scope="bogus")):
        call("color.sample", error="INVALID_ARGUMENT", **args)
    call("color.sample", x=0, y=0, scope="layer", layerId="layer-0", error="INVALID_TARGET")
    assert call("document.snapshot")["snapshot"] == start
    check_exports(client, directory, 16, 8)
    call("mask.add", layerId=art, init="black")
    merged = client.sample(16, 8)
    assert merged["srgb8"][3] == 0
    shown = call("mask.setShow", layerId=art, show=True)["snapshot"]
    assert client.pixel(16, 8) == bytes([0, 0, 0, 255])
    assert client.sample(16, 8) == merged
    assert client.pixel(16, 8) == bytes([0, 0, 0, 255])
    assert call("document.snapshot")["snapshot"] == shown
    call("layer.translate", layerId=art, dx=4, dy=2)
    local = dict(scope="layer", layerId=art)
    assert client.sample(3, 8, **local)["documentRgba"] == [0, 0, 0, 0]
    assert client.sample(4, 8, **local)["srgb8"][0] == 0
    assert client.sample(5, 8, **local)["documentRgba"] == sample["documentRgba"]
    call("document.close")


def check_adobe(client, directory):
    generated = FIXTURES.parent / "generated"
    override = os.environ.get("GIMP_NEXT_F5")
    candidates = [generated / "f5_adobe_rgb_16bit.xcf", generated / "f5.xcf"]
    path = Path(override) if override else next((p for p in candidates if p.is_file()), None)
    if not path:
        print("Optional F5 unavailable. Ran the self-contained 16-bit checks.")
        return
    call = client.call
    start = call("document.open", path=str(path))["snapshot"]
    assert start["precision"] == "u16-non-linear"
    assert "adobe" in start["colorProfile"]["name"].lower()
    w, y = start["width"], start["height"] // 4
    x = w * 13 // 16  # Opaque midtone patch
    tone = client.sample(x, y)
    assert abs(tone["documentRgba"][0] * 255 - tone["srgb8"][0]) > 5, tone
    assert not tone["outOfGamut"]
    assert list(client.pixel(x, y)) == tone["srgb8"]
    # generate_m14_fixtures writes sRGB primaries into an Adobe RGB buffer.
    # Their converted values land on the sRGB boundary. Stretch the patches
    # to actual Adobe primaries for the unbounded float gamut check.
    preview = call("filter.previewBegin", layerId=start["layers"][0]["id"],
                   operation="gegl:levels", inLow=0.35, inHigh=0.65)["previewId"]
    for pos, rgb in ((1, [1, 0, 0]), (3, [0, 1, 0])):
        saturated = client.sample(w * pos // 16, y)
        assert saturated["documentRgba"] == rgb + [1], saturated
        assert saturated["srgb8"] == [v * 255 for v in rgb] + [255]
        assert saturated["outOfGamut"], saturated
    assert call("filter.previewAbort", previewId=preview)["snapshot"] == start
    copy = directory / "f5-copy.xcf"
    call("document.saveCopy", destPath=str(copy))
    call("document.close")
    call("document.open", path=str(copy))
    assert client.sample(x, y) == tone
    check_exports(client, directory, x, y)
    call("document.close")
    print("A07 Adobe RGB passed")


def check_isolation(client):
    call = client.call
    path = str(FIXTURES / "f0.xcf")
    first = call("document.open", path=path)["snapshot"]
    old_layer = first["layers"][-1]["id"]
    gesture = call("opacity.begin", layerId=old_layer)["gestureId"]
    call("opacity.update", gestureId=gesture, opacity=0.3)
    second = call("document.create", width=64, height=48)["snapshot"]
    other = second["layers"][0]["id"]
    call("layer.addAlpha", layerId=old_layer, error="INVALID_TARGET")
    current = call("opacity.begin", layerId=other)["gestureId"]
    call("opacity.commit", gestureId=gesture, error="STALE_INTERACTION")
    call("opacity.cancel", gestureId=current)
    preview = call("filter.previewBegin", layerId=other, operation="gegl:exposure")["previewId"]
    client.state = first
    call("opacity.cancel", gestureId=gesture)
    live = call("filter.previewBegin", layerId=old_layer, operation="gegl:levels")["previewId"]
    call("filter.previewUpdate", previewId=preview, inHigh=0.8, error="STALE_INTERACTION")
    call("layer.delete", layerId=old_layer, error="BUSY_INTERACTION")
    call("document.close")  # Cancel the first document's active preview.
    client.state = second
    call("filter.commitLive", previewId=live, error="STALE_INTERACTION")
    call("filter.previewAbort", previewId=preview)
    call("document.close")
    reopened = call("document.open", path=path)["snapshot"]
    assert reopened["incarnation"] > second["incarnation"]
    client.state = first
    call("document.snapshot", error="STALE_INCARNATION")
    client.state = reopened
    call("opacity.update", gestureId=gesture, opacity=0.1, error="STALE_INTERACTION")
    call("filter.previewAbort", previewId=live, error="STALE_INTERACTION")
    target = reopened["layers"][-1]["id"]
    call("layer.rename", layerId=target, name="Changed")
    call("layer.rename", layerId=target, name="Stale", base=0, error="STALE_REVISION")
    assert call("document.snapshot")["snapshot"]["layers"][-1]["name"] == "Changed"
    call("document.close")


def check_paint(client, source):
    call = client.call
    initial = call("document.importImage", path=str(source))["snapshot"]
    art, = initial["layers"]
    layer = art["id"]
    assert not art["hasAlpha"]
    brush = dict(layerId=layer, component="layer", brushSize=9, hardness=1,
                 pressureToOpacity=False, colorHex="#00ff00", coords=dict(x=80, y=80, pressure=1))
    eraser = dict(brush, tool="eraser")
    for tool in ("spray", "", None, 7):
        call("paint.begin", **brush, tool=tool, error="INVALID_ARGUMENT")
    failure = call("paint.begin", **eraser, error="NO_ALPHA_CHANNEL")
    assert failure["target"] == "layerId"
    assert failure["message"] == "Layer has no alpha channel; add an alpha channel before erasing to transparency"
    assert call("document.snapshot")["snapshot"] == initial
    call("layer.setLockContent", layerId=layer, component="layer", locked=True)
    assert client.state["dirty"]
    call("layer.addAlpha", layerId=layer, error="TARGET_LOCKED")
    call("layer.setLockContent", layerId=layer, component="layer", locked=False)
    depth = client.state["history"]["undoDepth"]
    added = call("layer.addAlpha", layerId=layer)["snapshot"]
    assert added["layers"][0]["hasAlpha"] and added["history"]["undoDepth"] == depth + 1
    assert not call("history.undo")["snapshot"]["layers"][0]["hasAlpha"]
    call("history.redo")

    def stroke(options, *, cancel=False, line=False):
        sid = call("paint.begin", **options)["strokeId"]
        if line:
            call("paint.append", strokeId=sid, points=[
                dict(x=90, y=80, pressure=1, timeMs=8), dict(x=96, y=80, pressure=1, timeMs=16)])
        return call("paint.cancel" if cancel else "paint.commit", strokeId=sid)["snapshot"]

    pencil = dict(brush, tool="pencil", brushSize=1, hardness=0,
                  coords=dict(x=80.9, y=80.1, pressure=1))
    for options in (eraser, pencil):
        before, pixels = client.state, client.projection()
        assert stroke(options, cancel=True, line=True) == before
        assert client.projection() == pixels
        after = stroke(options, line=True)
        assert after["history"]["undoDepth"] == before["history"]["undoDepth"] + 1
        if options is eraser:
            assert client.sample(80, 80)["srgb8"][3] == client.pixel(80, 80)[3] == 0
        else:
            line = bytes([0, 255, 0, 255]) * 17
            offset = (80 * before["width"] + 80) * 4
            assert client.projection() == pixels[:offset] + line + pixels[offset + len(line):]
        call("history.undo")
        assert client.projection() == pixels

    stroke(brush)
    assert client.pixel(80, 80) == bytes([0, 255, 0, 255])
    start = client.state["revision"]
    for x in range(100, 132, 2):
        stroke(dict(pencil, coords=dict(x=x, y=90, pressure=1)))
        assert client.pixel(x, 90) == bytes([0, 255, 0, 255])
    assert client.state["revision"] == start + 16

    call("mask.add", layerId=layer, init="white")
    mask = dict(eraser, component="mask", colorHex="#ffffff")
    before, pixels = client.state, client.projection()
    assert stroke(mask, cancel=True) == before and client.projection() == pixels
    stroke(mask)
    assert client.pixel(80, 80)[3] == 0
    assert client.sample(80, 80, scope="layer", layerId=layer)["srgb8"][3] == 255
    call("mask.setShow", layerId=layer, show=True)
    assert client.pixel(80, 80) == bytes([0, 0, 0, 255])
    group = call("layer.create", kind="group", name="Group")["layerId"]
    call("layer.addAlpha", layerId=group, error="INVALID_TARGET")
    call("document.close")


def check_crop(client, source):
    call = client.call
    original = call("document.importImage", path=str(source))["snapshot"]
    full = client.projection()
    rect = dict(x=30, y=20, width=80, height=60)
    expected = call("projection.readRect", **rect)
    for bad in (dict(x=-1), dict(y=-1), dict(width=0), dict(height=0),
                dict(width=2**63-1), dict(y=121), dict(deletePixels=1)):
        call("image.crop", error="INVALID_ARGUMENT", **dict(rect, **bad))
    assert call("document.snapshot")["snapshot"] == original
    for trim in (False, True):
        cropped = call("image.crop", **rect, **(dict(deletePixels=True) if trim else {}))["snapshot"]
        assert (cropped["width"], cropped["height"]) == (80, 60)
        node, = cropped["layers"]
        bounds = (node["offsetX"], node["offsetY"], node["width"], node["height"])
        assert bounds == ((0, 0, 80, 60) if trim else (-30, -20, 240, 180))
        assert cropped["history"]["undoDepth"] == 1 and client.projection() == expected
        for move, pixels in (("undo", full), ("redo", expected), ("undo", full)):
            call("history." + move)
            assert client.projection() == pixels
    call("document.close")


FILTERS = (
    ("gegl:gaussian-blur", dict(stdDevX=2, stdDevY=3), dict(stdDevX=5, stdDevY=4),
     dict(stdDevX=251)),
    ("gegl:exposure", dict(blackLevel=0.01, exposure=0.5), dict(blackLevel=-0.02, exposure=1),
     dict(blackLevel=0.11)),
    ("gegl:levels", dict(inLow=0.1, inHigh=0.9, outLow=0.05, outHigh=0.8),
     dict(inLow=0.2, inHigh=1, outLow=0, outHigh=0.7), dict(outHigh=1.01)),
    ("gegl:unsharp-mask", dict(stdDev=2, scale=0.8, threshold=0.05),
     dict(stdDev=4, scale=1.2, threshold=0.1), dict(stdDev=0)),
)


def check_filters(client, source, directory):
    call = client.call
    for operation, values, revised, invalid in FILTERS:
        start = call("document.importImage", path=str(source))["snapshot"]
        pixels = client.projection()
        layer = start["layers"][0]["id"]
        begin = dict(layerId=layer, operation=operation)
        call("filter.previewBegin", **begin, properties=invalid, error="INVALID_ARGUMENT")
        call("filter.previewBegin", **begin, properties=[], error="INVALID_ARGUMENT")
        preview = call("filter.previewBegin", **begin, **values)["previewId"]
        call("filter.previewUpdate", previewId=preview, properties=revised)
        assert client.projection() != pixels, operation
        call("filter.previewUpdate", previewId=preview, **invalid, error="INVALID_ARGUMENT")
        assert call("filter.previewAbort", previewId=preview)["snapshot"] == start
        assert client.projection() == pixels

        preview = call("filter.previewBegin", **begin, properties=revised)["previewId"]
        call("filter.previewUpdate", previewId=preview, **values)
        commit = call("filter.commitLive", previewId=preview)
        target = dict(layerId=layer, filterId=commit["filterId"])
        assert client.state["layers"][0]["filters"][0]["properties"] == values
        call("filter.revise", **target, properties=revised)
        effect, = client.state["layers"][0]["filters"]
        assert effect["properties"] == revised and effect["visible"]
        filtered = client.projection()
        call("filter.setVisible", **target, visible=False)
        assert not client.state["layers"][0]["filters"][0]["visible"]
        assert client.projection() == pixels
        call("filter.setVisible", **target, visible=True)
        assert client.projection() == filtered
        dest = directory / (operation.split(":")[1] + ".xcf")
        call("document.saveCopy", destPath=str(dest))
        call("document.close")
        reopened = call("document.open", path=str(dest))["snapshot"]
        assert not reopened["warnings"]
        node, = reopened["layers"]
        effect, = node["filters"]
        assert effect["operation"] == operation and effect["visible"]
        # XCF can store GEGL doubles as single precision.
        assert effect["properties"].keys() == revised.keys()
        for key, value in revised.items():
            assert abs(effect["properties"][key] - value) < 1e-6, effect
        target = dict(layerId=node["id"], filterId=effect["id"])
        call("filter.setVisible", **target, visible=False)
        assert client.state["dirty"]
        call("filter.setVisible", **target, visible=True)
        call("filter.revise", **target, **values)
        assert client.state["layers"][0]["filters"][0]["properties"] == values
        call("filter.remove", **target)
        assert not client.state["layers"][0]["filters"] and client.projection() == pixels
        call("document.close")


def check_protected(client, directory):
    call = client.call
    fixture = FIXTURES / "f0-missing-op.xcf"
    original = fixture.read_bytes()
    # Even a regression in the overwrite guard must leave the tracked XCF intact.
    source = directory / fixture.name
    source.write_bytes(original)
    stamp = source.stat().st_mtime_ns
    state = call("document.open", path=str(source))["snapshot"]
    report = state["compatibility"]
    assert report["protectedOpen"] and not report["canDisplayFaithfully"]
    issue = next(i for i in report["issues"] if i["resource"] == "gegl:missing-op-xx")
    assert issue["classification"] == "needs-resource" and not issue["canDisplayFaithfully"]
    assert issue["summary"] and issue["detail"] in state["warnings"]
    assert issue["layerName"] == "Subject"
    assert issue["layerId"] == next(n["id"] for n in state["layers"] if n["name"] == "Subject")
    call("document.save", error="PROTECTED_DOCUMENT")
    call("document.save", destPath=str(source), error="PROTECTED_DOCUMENT")
    if os.name == "posix":
        alias = directory / "alias.xcf"
        os.link(source, alias)
        call("document.save", destPath=str(alias), error="PROTECTED_DOCUMENT")
        assert alias.samefile(source)
    copy = directory / "missing-copy.xcf"
    assert call("document.saveCopy", destPath=str(copy))["snapshot"] == state
    assert copy.read_bytes().startswith(b"gimp xcf")
    converted = directory / "converted.xcf"
    saved = call("document.save", destPath=str(converted))["snapshot"]
    assert saved["path"] == str(converted) and not saved["compatibility"]["protectedOpen"]
    call("document.save")
    call("document.close")
    clean = call("document.open", path=str(copy))["snapshot"]
    assert clean["compatibility"] == dict(protectedOpen=False, canDisplayFaithfully=True, issues=[])
    call("document.close")
    assert source.stat().st_mtime_ns == stamp and source.read_bytes() == original
    assert fixture.read_bytes() == original


def check_save(client, source, directory):
    call = client.call
    dest = directory / "project.xcf"
    created = call("document.create", width=48, height=32)["snapshot"]
    call("document.save", error="INVALID_ARGUMENT")
    gesture = call("opacity.begin", layerId=created["layers"][0]["id"])["gestureId"]
    call("document.save", destPath=str(dest), error="BUSY_INTERACTION")
    assert not dest.exists()
    call("opacity.cancel", gestureId=gesture)
    call("document.close")

    imported = call("document.importImage", path=str(source))["snapshot"]
    call("document.save", error="IMPORTED_DOCUMENT")
    call("document.save", destPath=str(source), error="IMPORTED_DOCUMENT")
    layer = imported["layers"][0]["id"]
    call("layer.rename", layerId=layer, name="First")
    first = call("document.save", destPath=str(dest), expectedRevision=1)
    saved = first["snapshot"]
    assert first["destPath"] == saved["path"] == str(dest) and saved["name"] == dest.name
    assert not saved["imported"] and not saved["dirty"] and saved["dirtyCount"] == 0
    original = dest.read_bytes()
    call("document.saveCopy", destPath=str(dest), error="INVALID_ARGUMENT")
    edited = call("layer.rename", layerId=layer, name="Second")["snapshot"]
    assert edited["revision"] == 2 and edited["dirty"]
    call("document.save", expectedRevision=1, error="STALE_REVISION")
    call("document.save", destPath=str(directory / "missing" / "out.xcf"), error="FAILED")
    assert call("document.snapshot")["snapshot"] == edited and dest.read_bytes() == original
    # Read the previous revision from disk while the edited document stays open.
    assert call("document.open", path=str(dest))["snapshot"]["layers"][0]["name"] == "First"
    call("document.close")
    client.state = edited
    second = call("document.save", expectedRevision=2)
    assert second["destPath"] == str(dest) and not second["snapshot"]["dirty"]
    assert dest.read_bytes() != original
    call("history.undo")
    assert client.state["dirty"]
    call("history.redo")
    assert not client.state["dirty"]
    # Metadata changes bypass v1 undo. They must remain dirty even when
    # native history moves back to the saved position.
    call("history.undo")
    call("layer.setLockContent", layerId=layer, component="layer", locked=True)
    assert client.state["dirty"]
    call("history.redo")
    assert client.state["dirty"]
    call("document.close")
    reopened = call("document.open", path=str(dest))["snapshot"]
    assert not reopened["dirty"] and reopened["layers"][0]["name"] == "Second"
    call("layer.setLockContent", layerId=reopened["layers"][0]["id"], component="layer", locked=True)
    assert not call("document.save", destPath=str(dest))["snapshot"]["dirty"]
    call("document.close")
    assert source.read_bytes() == illustration()
    assert not list(directory.glob(".gimp-next-*.tmp"))


def main():
    with tempfile.TemporaryDirectory() as directory, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings"),
    ) as process:
        try:
            client = Client(process)
            path = Path(directory)
            source = path / "illustration.png"
            source.write_bytes(illustration())
            check_color(client, path)
            check_adobe(client, path)
            check_isolation(client)
            check_paint(client, source)
            check_crop(client, source)
            check_filters(client, source, path)
            check_protected(client, path)
            check_save(client, source, path)
            process.stdin.close()
            assert process.wait(timeout=15) == 0, process.returncode
        finally:
            if process.poll() is None:
                process.kill()
    print("M4 acceptance passed")


if __name__ == "__main__":
    main()
