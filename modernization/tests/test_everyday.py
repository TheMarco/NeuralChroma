#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Small XCF and undo cases for everyday desktop operations."""
import os
import struct
import subprocess
import sys
import tempfile
from pathlib import Path

from test_m4_acceptance import Client, illustration
from test_m5_artwork import write_rgba_png


def check_guide_history(client):
    call = client.call
    call("document.create", width=40, height=30)
    guides = [dict(axis="v", pos=8), dict(axis="h", pos=14)]
    call("image.guides", guides=guides)
    call("layer.create", name="Return on redo")
    call("history.undo")
    before = client.state
    assert before["history"]["redoDepth"] == 1
    for lines in [before["guides"], before["guides"][::-1]]:
        call("image.guides", guides=lines)
        assert client.state == before, "unchanged guides must preserve history"
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Return on redo"
    call("image.guides", guides=[guides[0], guides[0]])
    assert client.state["guides"] == [guides[0], guides[0]]
    call("document.close")


def check_preview_history(client):
    call = client.call
    call("document.create", width=36, height=24, background="white")
    base = client.state["layers"][0]["id"]
    top = call("layer.create", name="Front")["layerId"]
    call("layer.fill", layerId=top, colorHex="#441122")
    call("layer.setMode", layerId=top, mode="multiply")
    call("layer.create", name="Return on redo")
    call("history.undo")
    before, pixels = client.state, client.projection()
    result = call("layer.setMode", layerId=top, mode="multiply")
    assert result["committed"] is False and client.state == before
    for ids in [[top], [base, top, base]]:
        gesture = call("opacity.begin", layerId=top, layerIds=ids)["gestureId"]
        for value in [0.25, 1]:
            call("opacity.update", gestureId=gesture, opacity=value)
        assert call("opacity.commit", gestureId=gesture)["committed"] is False
        assert client.state == before
    call("layer.setMode", layerId=top, mode="screen", preview=True)
    assert client.projection() != pixels
    rev = client.state["revision"]
    result = call("layer.setMode", layerId=top, mode="multiply", baselineMode="multiply")
    assert result["committed"] is False and result["restoredPreview"]
    assert client.state["revision"] == rev + 1 and client.projection() == pixels
    assert client.state["history"] == before["history"]
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Return on redo"
    call("document.close")


def check_edit_history(client):
    call = client.call
    call("document.create", width=240, height=120)
    base = call("layer.create", name="Base")["layerId"]
    call("mask.add", layerId=base, init="black")
    call("layer.properties", layerId=base, property="tag", tag=3)
    first, second = [call("text.create", content=label, fontSize=20)["layerId"]
                     for label in ("First", "Second")]
    same_text = dict(layerId=first, content="First", styleRuns=[])
    invalid = dict(layerId=second, content="New", styleRuns=[dict(start=0, end=4, bold=True)])
    call("layer.create", name="Return on redo")
    call("history.undo")
    before = client.state
    assert before["history"]["redoDepth"] == 1
    for command, args in [
        ("layer.reorder", dict(layerId=second, layerIds=[first, second], position=0)),
        ("layer.properties", dict(layerId=base, property="tag", tag=3)),
        ("layer.properties", dict(layerId=base, property="alpha", locked=False)),
        ("layer.properties", dict(layerId=base, property="position", locked=False)),
        ("mask.properties", dict(layerId=base, density=100, feather=0)),
        ("text.update", same_text),
        ("text.update", dict(layerId=first, fontSize=20)),
        ("text.replace", dict(edits=[same_text])),
        ("text.replace", dict(edits=[dict(layerId=first, content="Draft"), same_text])),
        ("text.replace", dict(edits=[dict(layerId=first, content="Draft", fontSize=12),
                                      dict(**same_text, fontSize=20)])),
        ("text.replace", dict(edits=[invalid, dict(layerId=second, content="Second")],
                              error="INVALID_ARGUMENT")),
        ("text.replace", dict(edits=[invalid], error="INVALID_ARGUMENT")),
        ("text.replace", dict(edits=[dict(layerId=first, content="Changed"), invalid],
                              error="INVALID_ARGUMENT")),
    ]:
        call(command, **args)
        # Rejected edits return no snapshot. Ask the worker for its actual history.
        assert call("document.snapshot")["snapshot"] == before, (command, args)
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Return on redo"

    call("text.replace", edits=[dict(layerId=first, content="Draft", fontSize=24),
                                dict(layerId=first, content="Final")])
    title = next(l for l in client.state["layers"] if l["id"] == first)
    assert title["text"]["content"] == "Final" and title["text"]["fontSize"] == 24
    call("history.undo")
    title = next(l for l in client.state["layers"] if l["id"] == first)
    assert title["text"]["content"] == "First" and title["text"]["fontSize"] == 20

    call("mask.properties", layerId=base, density=40, feather=1)
    call("layer.properties", layerId=base, property="tag", tag=4)
    call("history.undo")
    before = client.state
    call("mask.properties", layerId=base, density=40, feather=1)
    assert client.state == before
    call("history.redo")
    assert next(l for l in client.state["layers"] if l["id"] == base)["colorTag"] == 4
    call("document.close")


def check_opaque_expansion(client, path):
    call = client.call
    source = path / "opaque.png"
    source.write_bytes(illustration())
    call("document.importImage", path=str(source))
    layer = client.state["layers"][0]["id"]
    call("layer.translate", layerId=layer, dx=7, dy=0)
    shifted = client.projection()
    assert not client.state["layers"][0]["hasAlpha"]
    call("layer.resizeToImage", layerId=layer, preserveOutside=True)
    assert client.projection() == shifted, "auto-expansion must not paint a background"
    assert client.state["layers"][0]["hasAlpha"]
    call("history.undo")
    assert client.state["layers"][0]["offsetX"] == 7
    assert not client.state["layers"][0]["hasAlpha"]
    call("document.close")


def check_paint_expansion(client):
    call = client.call
    call("document.create", width=32, height=24, background="white")
    layer = client.state["layers"][0]["id"]
    original = client.projection()
    call("layer.translate", layerId=layer, dx=8, dy=-6)
    translated = client.projection()
    call("layer.resizeToImage", layerId=layer, preserveOutside=True)
    expanded = client.state["layers"][0]
    assert (expanded["offsetX"], expanded["offsetY"], expanded["width"], expanded["height"]) == (0, -6, 40, 30)
    assert client.projection() == translated
    call("history.undo")
    assert client.state["layers"][0]["offsetX"] == 8 and client.projection() == translated
    call("history.redo")
    before = client.state
    call("layer.resizeToImage", layerId=layer, preserveOutside=True)
    assert client.state == before
    call("layer.translate", layerId=layer, dx=-8, dy=6)
    assert client.projection() == original, "auto-expansion must preserve pixels outside the canvas"
    call("document.close")


def check_selection_history(client):
    call = client.call
    call("document.create", width=59, height=43)

    def preserve(commands):
        created = call("layer.create", name="Return on redo")["layerId"]
        call("history.undo")
        before = client.state
        for command, args in commands:
            result = call(command, **args)
            assert client.state == before, f"{command} should preserve redo and revision"
            if "channelId" in args:
                assert result["channelId"] == args["channelId"]
        call("history.redo")
        assert client.state["layers"][0]["id"] == created

    preserve([("select.clear", {})])
    call("select.all")
    preserve([("select.all", {})])
    rect = dict(x=10, y=9, width=18, height=14)
    call("select.rect", **rect, feather=2)
    channel = call("select.save", name="Soft")["channelId"]
    call("select.clear")
    call("select.reselect")
    preserve([
        ("select.reselect", {}),
        ("select.load", dict(channelId=channel)),
        ("select.save", dict(channelId=channel)),
        ("channel.manage", dict(action="rename", channelId=channel, name="Soft")),
    ])
    call("select.rect", **rect)
    call("select.load", channelId=channel)
    assert client.state["selection"]["width"] > rect["width"]
    call("history.undo")
    assert client.state["selection"]["width"] == rect["width"]
    call("document.close")


def check_combined_canvas_size(client):
    call = client.call
    call("document.create", width=80, height=60, background="white")
    call("select.rect", x=12, y=9, width=10, height=10)
    call("select.clear")
    before = client.state
    args = dict(width=120, height=91, offsetX=8, offsetY=4, resolutionX=144.5, resolutionY=72.25)
    call("image.resizeCanvas", **args)
    changed = client.state
    assert changed["revision"] == before["revision"] + 1
    assert changed["history"]["undoDepth"] == before["history"]["undoDepth"] + 1
    assert all(changed[k] == args[k] for k in ("width", "height", "resolutionX", "resolutionY"))
    call("history.undo")
    assert all(client.state[k] == before[k] for k in ("layers", "width", "height", "resolutionX", "resolutionY"))
    undone = client.state
    call("image.setResolution", resolutionX=before["resolutionX"], resolutionY=before["resolutionY"])
    assert client.state == undone
    call("image.resizeCanvas", **{**args, "resolutionY": 0}, error="INVALID_ARGUMENT")
    assert call("document.snapshot")["snapshot"] == undone
    call("history.redo")
    call("select.reselect")
    assert (client.state["selection"]["x"], client.state["selection"]["y"]) == (20, 13)
    call("document.close")


def check_scale_warnings(client):
    call = client.call
    call("document.create", width=100, height=66, background="white")
    detail = call("layer.create", name="Red detail")["layerId"]
    call("layer.fill", layerId=detail, colorHex="#df0022")
    obj = call("smart.convert", layerIds=[detail])["layerId"]
    call("smart.resize", layerId=obj, width=3, height=2, offsetX=10, offsetY=10)
    call("layer.create", name="Redo")
    call("history.undo")
    before = client.state
    small = dict(width=10, height=7)
    call("image.scale", **small, error="SCALE_REQUIRES_CONFIRMATION")
    assert call("document.snapshot")["snapshot"] == before
    call("history.redo")
    call("history.undo")
    call("image.scale", **small, confirmScale=True)
    assert len(client.state["layers"]) == 1
    call("history.undo")
    assert client.state["layers"] == before["layers"]
    call("document.close")

    # A tiny non-destructive crop can hide an extreme upsample.
    call("document.create", width=100, height=80)
    call("image.crop", x=0, y=0, width=1, height=1, deletePixels=False)
    before = client.state
    call("image.scale", width=100, height=100, error="SCALE_REQUIRES_CONFIRMATION")
    call("image.scale", width=6000, height=1, confirmScale=True, error="INVALID_ARGUMENT")
    assert call("document.snapshot")["snapshot"] == before
    call("document.close")


def check_reselect_transforms(client):
    call = client.call

    def bounds():
        return tuple(client.state["selection"][k] for k in ("x", "y", "width", "height"))

    call("document.create", width=80, height=40)
    call("select.rect", x=53, y=5, width=12, height=8)
    call("select.clear")
    call("image.rotate90", direction="cw")
    call("image.crop", x=0, y=0, width=20, height=30)
    assert not client.state["selection"]["canReselect"]
    call("select.reselect", error="NO_SELECTION")
    call("history.undo")
    call("select.reselect")
    assert bounds() == (27, 53, 8, 12)
    call("history.undo")
    call("history.undo")
    call("image.flip", direction="horizontal")
    call("image.resizeCanvas", width=85, height=48, offsetX=3, offsetY=4)
    call("select.reselect")
    assert bounds() == (18, 9, 12, 8)
    call("select.rect", x=2, y=7, width=20, height=6)
    call("select.clear")
    call("history.undo")
    call("select.reselect")
    assert bounds() == (18, 9, 12, 8), "undo must also restore the previous Reselect target"
    assert not client.state["alphaChannels"]
    call("document.close")

    for precision in ("f16", "f32", "f32-non-linear"):
        call("document.create", width=128, height=79, background="white")
        call("image.convertPrecision", precision=precision)
        # Cubic resampling of zero produces negative zeros near the corners.
        call("image.straighten", angle=12)
        assert client.state["selection"]["empty"]
        call("select.rect", x=17, y=5, width=22, height=36)
        call("select.clear")
        call("image.scale", width=150, height=100, interpolation="cubic")
        call("select.reselect")
        before = client.state
        assert not before["selection"]["empty"]
        call("select.reselect")
        assert client.state == before
        call("select.clear")
        call("image.convertPrecision", precision="u16")
        call("select.reselect")
        assert not client.state["selection"]["empty"]
        before = client.state
        call("select.reselect")
        assert client.state == before
        call("document.close")


def check_xcf_sample_points(client, path):
    call = client.call
    source = path / "sample.xcf"
    saved = path / "moved.xcf"
    call("document.create", width=64, height=48)
    # Four XCF guides occupy exactly the same 20 bytes as one sample point.
    # Substitute the property in a worker-created XCF to keep all offsets intact.
    call("image.guides", guides=[dict(axis="h", pos=n) for n in range(1, 5)])
    call("document.save", destPath=str(source))
    call("document.close")
    template = source.read_bytes()
    offset = template.index(struct.pack(">II", 18, 20))  # PROP_GUIDES
    header = struct.pack(">II", 39, 20)  # PROP_SAMPLE_POINTS
    crop = dict(x=5, y=1, width=25, height=24)
    for point, command, args, expected in [
        ((0, 0), "image.flip", dict(direction="horizontal"), (63, 0)),
        ((0, 0), "image.flip", dict(direction="vertical"), (0, 47)),
        ((0, 0), "image.rotate90", dict(direction="cw"), (47, 0)),
        ((0, 0), "image.rotate90", dict(direction="ccw"), (0, 63)),
        ((0, 0), "image.rotate90", dict(direction="180"), (63, 47)),
        # Rotate the pixel center (31.5, 23.5) about (32, 24) to (31.88, 23.30).
        ((31, 23), "image.straighten", dict(angle=35), (31, 23)),
        ((30, 20), "image.crop", crop, None),
        ((29, 25), "image.crop", crop, None),
        ((29, 24), "image.crop", crop, (24, 23)),
    ]:
        payload = struct.pack(">5I", *point, 0, 0, 0)
        source.write_bytes(template[:offset] + header + payload + template[offset + 28:])
        call("document.open", path=str(source))
        call(command, **args)
        for step, want in [(None, expected), ("history.undo", point), ("history.redo", expected)]:
            if step:
                call(step)
            call("document.save", destPath=str(saved))
            data = saved.read_bytes()
            pos = data.find(header)
            actual = None if pos < 0 else struct.unpack_from(">II", data, pos + 8)
            assert actual == want, (point, command, args, step, actual, want)
        call("document.close")


def check_crop_guides(client):
    call = client.call
    call("document.create", width=60, height=40)
    layer = client.state["layers"][0]["id"]
    call("layer.translate", layerId=layer, dx=32, dy=20)
    guides = [dict(axis="v", pos=43), dict(axis="h", pos=28), dict(axis="h", pos=38)]
    call("image.guides", guides=guides)
    call("image.crop", x=3, y=3, width=49, height=31, deletePixels=True)
    assert client.state["layers"][0]["width"] == 20
    expected = [dict(axis="h", pos=25), dict(axis="v", pos=40)]
    assert sorted(client.state["guides"], key=lambda g: g["axis"]) == expected
    call("history.undo")
    assert sorted(g["pos"] for g in client.state["guides"]) == [28, 38, 43]
    call("history.redo")
    assert sorted(client.state["guides"], key=lambda g: g["axis"]) == expected
    call("document.close")


def check_canvas_history(client):
    call = client.call
    size = dict(width=41, height=59)
    call("document.create", **size)
    call("image.guides", guides=[dict(axis="v", pos=21)])
    call("layer.create", name="Return on redo")
    call("history.undo")
    before = client.state
    for command, args in [
        ("image.resizeCanvas", {}),
        ("image.scale", dict(interpolation="cubic")),
        ("image.crop", dict(x=0, y=0)),
        ("image.crop", dict(x=0, y=0, deletePixels=True)),
    ]:
        call(command, **size, **args)
        assert client.state == before, f"{command} should preserve redo and revision"
    call("history.redo")
    call("image.resizeCanvas", **size, offsetX=-4, offsetY=3)
    assert client.state["layers"][0]["offsetX"] == -4
    assert client.state["guides"] == [dict(axis="v", pos=17)]
    shifted = client.state
    call("image.crop", x=0, y=0, **size)
    assert client.state == shifted
    call("image.crop", x=0, y=0, deletePixels=True, **size)
    layer = client.state["layers"][0]
    assert (layer["offsetX"], layer["offsetY"], layer["width"], layer["height"]) == (0, 3, 37, 56)
    call("history.undo")
    assert client.state["layers"] == shifted["layers"]
    call("document.close")


def check_pixel_targets(client, directory):
    call = client.call
    call("document.create", width=60, height=48, background="white")
    layer = client.state["layers"][0]["id"]
    call("layer.setTransform", layerId=layer, scaleX=.5, scaleY=.5, offsetX=13, offsetY=9,
         allowResample=True)
    call("select.all")
    call("select.rect", x=12, y=8, width=32, height=26, mode="subtract")
    call("layer.create", name="Return on redo")
    call("history.undo")
    before = client.state
    # The selection surrounds the layer without touching it.
    for command, args in [
        ("select.clearPixels", {}),
        ("layer.fill", {}),
        ("paint.gradient", dict(startX=1, startY=1, endX=20, endY=1, target="mask")),
        ("paint.bucketFill", dict(x=15, y=11)),
        ("select.moveContent", dict(dx=2, dy=0, error="NO_SELECTION")),
    ]:
        call(command, layerId=layer, **args)
        assert call("document.snapshot")["snapshot"] == before
    call("select.rect", x=30, y=26, width=1, height=1, mode="add")
    call("select.clearPixels", layerId=layer)
    assert client.pixel(30, 26)[3] == 0 and client.pixel(31, 26)[3] == 255
    before = client.state
    call("select.moveContent", layerId=layer, dx=1, dy=0, error="NO_SELECTION")
    assert call("document.snapshot")["snapshot"] == before
    call("history.undo")

    call("select.rect", x=15, y=11, width=18, height=14)
    call("layer.properties", layerId=layer, property="alpha", locked=True)
    call("layer.create", name="Return on redo")
    call("history.undo")
    clip = directory / "cut.png"
    clip.write_bytes(b"previous copy")
    before = client.state
    for command, args in [
        ("select.clearPixels", {}),
        ("select.moveContent", dict(dx=2, dy=0)),
        ("layer.viaCopy", dict(cut=True)),
        ("edit.copyToPng", dict(cut=True, path=str(clip))),
        ("paint.begin", dict(tool="eraser", component="layer", brushSize=8, hardness=1,
                             coords=dict(x=20, y=15, pressure=1))),
    ]:
        call(command, layerId=layer, error="TARGET_LOCKED", **args)
        assert call("document.snapshot")["snapshot"] == before
    assert clip.read_bytes() == b"previous copy"
    call("layer.fill", layerId=layer, colorHex="#2233ff")
    assert client.pixel(20, 15) == bytes([34, 51, 255, 255])
    call("mask.add", layerId=layer, init="white")
    call("edit.copyToPng", layerId=layer, component="mask", path=str(clip), cut=True)
    assert client.pixel(20, 15)[3] == 0 and clip.read_bytes().startswith(b"\x89PNG")
    call("history.undo")
    assert client.pixel(20, 15)[3] == 255
    call("document.close")


def check_alignment(client):
    call = client.call
    call("document.create", width=40, height=32, background="white")
    base = client.state["layers"][0]["id"]
    child = call("layer.create", name="Child")["layerId"]
    call("layer.translate", layerId=child, dx=30, dy=0)
    group = call("layer.create", name="Group", kind="group")["layerId"]
    call("layer.reorder", layerId=child, parentId=group, position=0)
    selected = [base, group, child, group]
    call("layer.properties", layerId=child, property="position", locked=True)
    before = client.state
    call("layer.align", layerIds=selected, alignment="right", error="TARGET_LOCKED")
    assert call("document.snapshot")["snapshot"] == before
    call("history.undo")
    call("layer.align", layerIds=selected, alignment="left")
    assert client.state["layers"][0]["children"][0]["offsetX"] == 0
    call("history.undo")
    before = client.state
    assert before["layers"][0]["offsetX"] == 30
    for alignment in ["top", "bottom", "distributeH", "distributeV"]:
        call("layer.align", layerIds=selected, alignment=alignment)
        assert client.state == before
    call("history.redo")
    assert client.state["layers"][0]["offsetX"] == 0
    # The original selection is 61px wide. After centering, the 40px
    # parent and 21px sibling must retain the same centers on repeat.
    other = call("layer.create", name="Odd")["layerId"]
    call("layer.setTransform", layerId=other, scaleX=0.525, scaleY=1,
         offsetX=40, offsetY=0, allowResample=True)
    call("layer.align", layerIds=[group, other], alignment="centerH")
    before = client.state
    assert [l["offsetX"] for l in before["layers"][:2]] == [19, 10]
    call("layer.align", layerIds=[group, other], alignment="centerH")
    assert client.state == before
    call("document.close")


def check_layer_geometry_history(client):
    call = client.call
    call("document.create", width=31, height=19, background="white")
    layer = call("layer.create", name="Artwork")["layerId"]
    call("layer.create", name="Return on redo")
    call("history.undo")
    before = client.state
    for command, args in [
        ("layer.resizeToImage", {}),
        ("layer.rotate", dict(angleDeg=360)),
        ("layer.rotate", dict(angleDeg=-360)),
        ("layer.alignCenter", {}),
        ("layer.addAlpha", {}),
    ]:
        call(command, layerId=layer, **args)
        assert client.state == before, f"{command} should preserve redo and revision"
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Return on redo"
    call("layer.translate", layerId=layer, dx=6, dy=0)
    call("layer.properties", layerId=layer, property="position", locked=True)
    call("layer.resizeToImage", layerId=layer, error="TARGET_LOCKED")
    call("layer.properties", layerId=layer, property="position", locked=False)
    assert client.state["layers"][1]["offsetX"] == 6
    call("layer.resizeToImage", layerId=layer)
    assert client.state["layers"][1]["offsetX"] == 0
    call("history.undo")
    assert client.state["layers"][1]["offsetX"] == 6
    call("document.close")


def check_mask_orientation(client, path):
    call = client.call
    for command, direction, density, dot in [
        ("image.flip", "horizontal", 0, (33, 6)),
        ("layer.flip", "vertical", 25, (6, 17)),
        ("image.rotate90", "cw", 25, (17, 6)),
        ("image.rotate90", "ccw", 0, (6, 33)),
        ("layer.rotate90", "180", 0, (33, 17)),
    ]:
        call("document.create", width=40, height=24, background="white")
        layer = client.state["layers"][0]["id"]
        call("mask.add", layerId=layer, init="black")
        stroke = call("paint.begin", tool="brush", layerId=layer, component="mask",
                      brushSize=6, hardness=1, pressureToOpacity=False, colorHex="#ffffff",
                      coords=dict(x=6, y=6, pressure=1))["strokeId"]
        call("paint.commit", strokeId=stroke)
        call("mask.properties", layerId=layer, density=density, feather=2)
        original = client.state["layers"][0]["maskSettings"]
        args = dict(layerId=layer) if command.startswith("layer.") else {}
        call(command, direction=direction, **args)
        call("history.undo")
        assert client.state["layers"][0]["maskSettings"] == original
        call("history.redo")
        project = str(path / "turned.xcf")
        call("document.save", destPath=project)
        call("document.close")
        call("document.open", path=project)
        turned = client.state["layers"][0]
        assert turned["maskSettings"]["density"] == density
        call("mask.properties", layerId=turned["id"], density=100, feather=0)
        assert client.pixel(*dot)[3] == 255 and client.pixel(6, 6)[3] == 0, (command, direction)
        call("document.close")


def check_offset_mask_transfer(client):
    call = client.call
    call("document.create", width=32, height=24, background="white")
    dst = client.state["layers"][0]["id"]
    src = call("layer.create", name="Offset")["layerId"]
    call("mask.add", layerId=src, init="white")
    call("mask.properties", layerId=src, density=50, feather=0)
    call("layer.translate", layerId=src, dx=5, dy=-3)
    call("mask.transfer", sourceLayerId=src, layerId=dst, move=True, replace=False)
    assert "maskSettings" not in client.state["layers"][-1]
    assert client.pixel(4, 20)[3] == 0 and client.pixel(5, 20)[3] == 255
    assert client.pixel(31, 20)[3] == 255 and client.pixel(31, 21)[3] == 0
    call("document.close")


def check_mask_transfer(client, path):
    call = client.call
    call("document.create", width=32, height=32, background="white")
    dst = client.state["layers"][0]["id"]
    src = call("layer.create", name="Source")["layerId"]
    call("mask.add", layerId=src, init="black")
    call("mask.properties", layerId=src, density=30, feather=2)
    call("mask.setDisabled", layerId=src, disabled=True)
    settings = client.state["layers"][0]["maskSettings"]
    for move in (False, True):
        if move:
            call("mask.add", layerId=dst, init="white")
        call("mask.transfer", sourceLayerId=src, layerId=dst, move=move, replace=move)
        source, target = client.state["layers"]
        assert source["hasMask"] != move
        assert target.get("maskSettings") == settings, "transfer must preserve editable mask settings"
        assert not target["maskApplied"], "transferring a disabled mask must keep it disabled"
        call("history.undo")
        source, target = client.state["layers"]
        assert source["maskSettings"] == settings and not source["maskApplied"]
        assert target["hasMask"] == move and "maskSettings" not in target
    call("history.redo")
    out = path / "transferred.xcf"
    call("document.save", destPath=str(out))
    call("document.close")
    call("document.open", path=str(out))
    target = client.state["layers"][-1]
    assert target["maskSettings"] == settings and not target["maskApplied"]
    assert client.pixel(4, 4)[3] == 255
    call("mask.setDisabled", layerId=target["id"], disabled=False)
    assert 175 <= client.pixel(4, 4)[3] <= 181
    call("mask.properties", layerId=target["id"], density=100, feather=0)
    assert client.pixel(4, 4)[3] == 0, "reset should recover the original black mask"
    call("document.close")


def check_adjusted_mask_paint(client):
    call = client.call
    call("document.create", width=32, height=32, background="white")
    layer = client.state["layers"][0]["id"]
    call("mask.add", layerId=layer, init="black")
    call("mask.properties", layerId=layer, density=30, feather=2)
    alpha = client.pixel(24, 24)[3]
    assert 177 <= alpha <= 180
    sid = call("paint.begin", tool="brush", layerId=layer, component="mask",
               colorHex="#ffffff", brushSize=6, hardness=1, pressureToOpacity=False,
               coords=dict(x=5, y=5, pressure=1))["strokeId"]
    call("paint.commit", strokeId=sid)
    assert client.pixel(5, 5)[3] > alpha
    assert "maskSettings" not in client.state["layers"][0], "paint invalidates density"
    call("history.undo")
    assert client.state["layers"][0]["maskSettings"]["density"] == 30
    call("history.redo")
    assert "maskSettings" not in client.state["layers"][0]
    painted = client.projection()
    call("mask.properties", layerId=layer, density=100, feather=0)
    assert client.projection() == painted and client.pixel(24, 24)[3] == alpha
    call("document.close")


def check(client, path):
    call = client.call
    source = path / "dots.png"
    write_rgba_png(source, 32, 24, lambda x,y:
                   (255,0,0,255) if 5 <= y <= 10 and (3 <= x <= 6 or 23 <= x <= 26)
                   else (255,0,0,128) if x==7 and y==7 else (0,0,0,0))
    call("document.importImage", path=str(source))
    base = client.state["layers"][0]["id"]
    call("select.contiguous", layerId=base, x=4,y=7, threshold=1, **{"global":True})
    assert client.state["selection"]["width"] == 24, client.state["selection"]
    call("select.clear")
    call("layer.translate", layerId=base, dx=2,dy=1)
    for merged in (False,True):
        call("select.contiguous",layerId=base,x=6,y=8,threshold=1,sampleMerged=merged,**{"global":True})
        assert client.state["selection"]["width"] == 24 and client.state["selection"]["x"] == 5
        call("select.clear")
    call("layer.translate",layerId=base,dx=-2,dy=-1)
    call("layer.properties", layerId=base, property="alpha", locked=True)
    initial = client.projection()
    call("layer.fill", layerId=base, colorHex="#00ff00")
    assert client.projection()[3::4] == initial[3::4] and client.projection() != initial, "alpha lock during fill"
    call("history.undo")
    sid = call("paint.begin",tool="brush",layerId=base,component="layer",
               brushSize=10,hardness=1,pressureToOpacity=False,colorHex="#00ff00",
               coords=dict(x=4,y=7,pressure=1))["strokeId"]
    call("paint.commit",strokeId=sid)
    assert client.projection()[3::4] == initial[3::4] and client.projection() != initial, "alpha lock during paint"
    call("history.undo")
    call("layer.properties", layerId=base, property="tag", tag=3)
    call("layer.properties", layerId=base, property="position", locked=True)
    call("layer.translate", layerId=base, dx=1,dy=1,error="TARGET_LOCKED")
    call("image.guides", guides=[dict(axis="h",pos=10)])
    ids = [call("layer.create",name=name)["layerId"] for name in ["One","Two","Three"]]
    call("layer.reorder",layerId=ids[0],layerIds=ids[::2],position=3)
    assert [l["id"] for l in client.state["layers"]] == [ids[1],base,ids[2],ids[0]]
    call("history.undo")
    assert [l["id"] for l in client.state["layers"]] == ids[::-1]+[base]
    group = call("layer.create", name="Folder", kind="group")["layerId"]
    call("layer.reorder", layerId=ids[0], layerIds=[ids[0],ids[2]], parentId=group, position=0)
    assert [l["id"] for l in client.state["layers"][0]["children"]] == ids[2::-2]
    call("layer.reorder", layerId=ids[2], layerIds=[group,ids[2]], position=2)
    folder = next(l for l in client.state["layers"] if l["id"] == group)
    assert [l["id"] for l in folder["children"]] == ids[2::-2]
    for _ in range(3):
        call("history.undo")
    assert [l["id"] for l in client.state["layers"]] == ids[::-1]+[base]
    call("layer.fill", layerId=ids[1], colorHex="#0000ff")
    assert call("layer.pickAt", x=4,y=7,all=True)["layerIds"] == [ids[1],base]
    assert call("layer.pickAt", x=12,y=7,all=True)["layerIds"] == [ids[1]]
    call("history.undo")
    call("mask.add", layerId=base,init="alpha")
    call("mask.transfer",sourceLayerId=base,layerId=ids[0],move=False,replace=False)
    assert client.state["layers"][-1]["hasMask"] and client.state["layers"][-2]["hasMask"]
    call("history.undo")
    call("mask.transfer",sourceLayerId=base,layerId=ids[0],move=True,replace=False)
    assert not client.state["layers"][-1]["hasMask"]
    call("history.undo")
    original = client.projection()
    call("mask.properties",layerId=base,density=30,feather=3)
    assert original != client.projection()
    out = path / "layers.xcf"
    call("document.save",destPath=str(out))
    call("document.close")
    call("document.open",path=str(out))
    l = client.state["layers"][-1]
    assert l["lockAlpha"] and l["lockPosition"] and l["colorTag"]==3
    assert client.state["guides"] == [dict(axis="h",pos=10)]
    assert l["maskSettings"]["density"] == 30
    call("mask.properties",layerId=l["id"],density=100,feather=0)
    assert original==client.projection()
    call("layer.properties",layerId=l["id"],property="position",locked=False)
    call("document.slices",slices=[dict(id="box",x=5,y=4,width=12,height=12,name="Box",format="png",quality=90)])
    old_slices = client.state["webSlices"]
    call("image.straighten", angle=7)
    assert client.state["webSlices"] != old_slices
    assert original!=client.projection()
    call("history.undo")
    assert original==client.projection()
    assert client.state["webSlices"] == old_slices
    call("document.close")
    write_rgba_png(source,32,32,lambda x,y: (0,0,0,255) if x==16 and y!=10 else (255,255,255,255))
    call("document.importImage",path=str(source))
    l = call("layer.create",name="Flats")["layerId"]
    call("paint.bucketFill",layerId=l,x=5,y=5,colorHex="#ff0000",gap=2,grow=0,sampleMerged=True)
    assert client.pixel(5,5) == bytes([255,0,0,255]) and client.pixel(20,5)==bytes([255]*4)
    call("history.undo")
    assert client.pixel(5,5) == bytes([255]*4)
    call("document.close")
    write_rgba_png(source,64,64,lambda x,y: (x*3,y*3,(x*31+y*19)%256,255))
    call("document.importImage",path=str(source))
    retouch = call("layer.create",name="Retouch")["layerId"]
    before = client.projection()
    for tool in ("clone","heal"):
        sid = call("paint.begin", tool=tool, layerId=retouch, component="layer",
                   aligned=True, sampleMerged=True, brushSize=9, hardness=1,
                   pressureToOpacity=False, sourceX=14,sourceY=13,
                   coords=dict(x=33,y=38,pressure=1))["strokeId"]
        call("paint.append",strokeId=sid,points=[dict(x=38,y=38,pressure=1,timeMs=8)])
        call("paint.commit",strokeId=sid)
        assert before != client.projection(), tool
        call("history.undo")
        assert before == client.projection()
    call("document.close")
    call("document.create",width=400,height=200)
    for label in ("A","B"):
        call("text.create",name=label,content="Year 2026",fontSize=20)
    call("image.straighten", angle=5, error="INVALID_TARGET")
    edits = [dict(layerId=l["id"],content="Year 2027",styleRuns=[dict(start=5,end=9,bold=True)]) for l in client.state["layers"] if l.get("text")]
    assert len(edits)==2
    call("text.replace",edits=edits)
    assert all(l["text"]["content"]=="Year 2027" for l in client.state["layers"] if l.get("text"))
    assert all(l["text"]["styleRuns"][0]["bold"] for l in client.state["layers"] if l.get("text"))
    styled = client.state
    call("text.replace", edits=edits)
    assert client.state == styled, "reapplying the same styled text must not create a history step"
    call("history.undo")
    assert all(l["text"]["content"]=="Year 2026" for l in client.state["layers"] if l.get("text"))
    first, second = path/"original.xcf", path/"variant.xcf"
    call("document.save", destPath=str(first))
    original = first.read_bytes()
    call("document.save", destPath=str(second))
    call("layer.create",name="Variant only")
    call("document.save")
    assert first.read_bytes() == original
    call("document.close")
    call("document.open", path=str(second))
    assert any(l["name"]=="Variant only" for l in client.state["layers"])
    call("document.close")


if __name__=="__main__":
    with tempfile.TemporaryDirectory() as tmp, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings")) as proc:
        try:
            client = Client(proc)
            check_guide_history(client)
            check_edit_history(client)
            check_preview_history(client)
            check_mask_transfer(client, Path(tmp))
            check_selection_history(client)
            check_reselect_transforms(client)
            check_scale_warnings(client)
            check_combined_canvas_size(client)
            check_xcf_sample_points(client, Path(tmp))
            check_crop_guides(client)
            check_canvas_history(client)
            check_layer_geometry_history(client)
            check_alignment(client)
            check_pixel_targets(client, Path(tmp))
            check_paint_expansion(client)
            check_opaque_expansion(client, Path(tmp))
            check_mask_orientation(client, Path(tmp))
            check_offset_mask_transfer(client)
            check_adjusted_mask_paint(client)
            check(client, Path(tmp))
        finally:
            proc.stdin.close()
    assert proc.returncode==0
    print("Everyday workflows passed")
