#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Professional artwork workflows over a persistent protocol v1 worker."""

import math
import os
import shutil
import struct
import subprocess
import sys
import tempfile
import zlib
from pathlib import Path

from test_m4_acceptance import Client


PNG_MAGIC = b"\x89PNG\r\n\x1a\n"


def photograph():
    """One uncompressed 16-bit RGBA strip, with a transparent left column."""
    width, height = 32, 16
    bits_offset = 8 + 2 + 11 * 12 + 4
    row = bytes(8) + struct.pack("<4H", 12345, 34567, 56789, 65535) * (width - 1)
    pixels = row * height
    fields = [
        (256, 4, 1, width), (257, 4, 1, height), (258, 3, 4, bits_offset),
        (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 1, bits_offset + 8),
        (277, 3, 1, 4), (278, 4, 1, height), (279, 4, 1, len(pixels)),
        (284, 3, 1, 1), (338, 3, 1, 2),
    ]
    return (struct.pack("<2sHIH", b"II", 42, 8, len(fields))
            + b"".join(struct.pack("<HHII", *field) for field in fields)
            + struct.pack("<I4H", 0, 16, 16, 16, 16) + pixels)


def decode_tiff(path, state):
    """Decode GEGL's uncompressed chunky TIFF independently of the worker."""
    data = path.read_bytes()
    endian = {b"II": "<", b"MM": ">"}[data[:2]]

    def unpack(fmt, offset):
        return struct.unpack_from(endian + fmt, data, offset)

    magic, offset = unpack("HI", 2)
    assert magic == 42
    tags = {}
    for i in range(unpack("H", offset)[0]):
        entry = offset + 2 + i * 12
        tag, kind, n, pointer = unpack("HHII", entry)
        if kind in (3, 4, 5):
            fmt = {3: "H", 4: "I", 5: "II"}[kind] * n
            tags[tag] = unpack(fmt, entry + 8 if struct.calcsize(endian + fmt) <= 4 else pointer)
    assert tags[256] == (32,) and tags[257] == (16,)
    assert tags[258] == (16,) * 4 and tags[259] == (1,) and tags[262] == (2,)
    assert tags[277] == (4,) and tags[284] == (1,) and tags[338] == (2,)
    assert tags[296] == (2,)
    for tag, field in ((282, "resolutionX"), (283, "resolutionY")):
        numerator, denominator = tags[tag]
        assert math.isclose(numerator / denominator, state[field], abs_tol=1e-4)
    strips = b"".join(data[pos:pos + size] for pos, size in zip(tags[273], tags[279]))
    assert len(strips) == 32 * 16 * 8
    return list(struct.iter_unpack(endian + "4H", strips))


def decode_jpeg(path):
    if shutil.which("djpeg"):
        ppm = subprocess.check_output(["djpeg", "-rgb", str(path)])
        magic, size, maximum, pixels = ppm.split(b"\n", 3)
        assert (magic, size, maximum) == (b"P6", b"32 16", b"255")
        assert len(pixels) == 32 * 16 * 3
        return pixels
    from PIL import Image
    with Image.open(path) as image:
        assert image.format == "JPEG" and image.size == (32, 16)
        return image.convert("RGB").tobytes()


def check_photo(client, directory):
    call = client.call
    source = directory / "photograph.TiF"
    source.write_bytes(photograph())
    before = call("document.importImage", path=str(source))["snapshot"]
    assert before["precision"] == "u16-non-linear"
    layer = before["layers"][0]["id"]
    base = client.projection()
    sample = client.sample(16, 8)
    assert abs(sample["documentRgba"][0] - 12345 / 65535) < 1e-5
    for options in ({}, dict(scope="layer", layerId=layer, bins=256)):
        hist = call("image.histogram", **options)
        bins = options.get("bins", 64)
        assert hist["scope"] == options.get("scope", "merged") and hist["bins"] == bins
        assert hist["precision"] == before["precision"] and hist["pixelCount"] == 31 * 16
        for key, value in zip(("red", "green", "blue", "value"), (12345, 34567, 56789, 56789)):
            counts = hist[key]
            assert len(counts) == bins and sum(counts) == counts[value * bins // 65535] == 31 * 16
    call("image.histogram", bins=257, error="INVALID_ARGUMENT")
    assert call("document.snapshot")["snapshot"] == before

    begin = dict(layerId=layer, operation="gimp:curves")
    for points in ([], [[0, 1], [0, 0]], [[0, 0], [1, 2]], [[0, 0], [1, "1"]]):
        call("filter.previewBegin", **begin, properties=dict(points=points), error="INVALID_ARGUMENT")

    def preview():
        tx = call("filter.previewBegin", **begin, properties=dict(points=[[0, 0], [1, 1]]))
        for i in range(1, 11):
            props = dict(channel="red", points=[[0, 0], [0.2, 0.2 + i / 20], [1, 1]])
            call("filter.previewUpdate", previewId=tx["previewId"], properties=props)
        assert client.projection() != base
        return tx["previewId"], props

    token, _ = preview()
    assert call("filter.previewAbort", previewId=token)["snapshot"] == before
    assert client.projection() == base and not before["history"]["canUndo"]
    token, props = preview()
    committed = call("filter.commitLive", previewId=token)["snapshot"]
    assert committed["history"]["undoDepth"] == 1
    edited = client.projection()
    project = directory / "photo.xcf"
    call("document.save", destPath=str(project))
    call("document.close")
    opened = call("document.open", path=str(project))["snapshot"]
    assert client.projection() == edited and opened["precision"] == before["precision"]
    layer, = opened["layers"]
    live, = layer["filters"]
    assert live["operation"] == "gimp:curves" and live["properties"] == props
    target = dict(layerId=layer["id"], filterId=live["id"])
    revised = dict(channel="red", points=[[0, 0], [0.2, 0.1], [1, 1]])
    call("filter.revise", **target, properties=revised)
    assert client.state["layers"][0]["filters"][0]["properties"] == revised
    assert client.projection() != edited
    call("history.undo")
    assert client.projection() == edited
    call("history.redo")
    current = client.state
    sample = client.sample(16, 8)
    tiff, jpeg = directory / "adjusted.tiff", directory / "adjusted.jpg"
    for fmt, path, opts in (("tiff", tiff, dict(bitDepth=16)), ("jpeg", jpeg, dict(quality=98))):
        result = call("document.exportImage", format=fmt, destPath=str(path), **opts)
        assert result["bytes"] == path.stat().st_size and result["hasAlpha"] == (fmt == "tiff")
    assert call("document.snapshot")["snapshot"] == current
    assert current["precision"] == "u16-non-linear"
    pixels = decode_tiff(tiff, current)
    assert pixels[0][3] == 0
    assert max(abs(a - round(b * 65535)) for a, b in
               zip(pixels[8 * 32 + 16], sample["documentRgba"])) <= 1
    rgb = decode_jpeg(jpeg)
    index = (8 * 32 + 16) * 3
    assert max(abs(a - b) for a, b in zip(rgb[index:index + 3], sample["srgb8"])) <= 3
    # A revision on another channel must retain the previous channel's spline.
    blue = dict(channel="blue", points=[[0, 0], [0.75, 0.45], [1, 1]])
    call("filter.revise", **target, properties=blue)
    curves = client.state["layers"][0]["filters"][0]["properties"]
    assert curves["channel"] == "blue" and curves["points"] == blue["points"]
    assert curves["channels"] == {"red": revised["points"], "blue": blue["points"]}
    call("mask.add", layerId=layer["id"], init="white")
    hidden = call("image.histogram")
    call("mask.setShow", layerId=layer["id"], show=True)
    shown = client.state
    assert call("image.histogram") == hidden and hidden["pixelCount"] == 31 * 16
    assert call("document.snapshot")["snapshot"] == shown
    call("document.close")


def write_rgba_png(path, width, height, fn):
    def chunk(kind, data):
        return (struct.pack(">I", len(data)) + kind + data
                + struct.pack(">I", zlib.crc32(kind + data)))

    raw = b"".join(
        b"\0" + b"".join(bytes(fn(x, y)) for x in range(width))
        for y in range(height)
    )
    header = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    path.write_bytes(PNG_MAGIC + chunk(b"IHDR", header)
                     + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b""))


def decode_png(path):
    data = Path(path).read_bytes()
    assert data.startswith(PNG_MAGIC), path
    pos, width, height, depth, ctype, blobs = len(PNG_MAGIC), 0, 0, 0, 0, []
    while pos < len(data):
        size, kind = struct.unpack_from(">I4s", data, pos)
        payload = data[pos + 8:pos + 8 + size]
        assert zlib.crc32(kind + payload) == struct.unpack_from(">I", data, pos + 8 + size)[0]
        if kind == b"IHDR":
            width, height, depth, ctype, _, _, _ = struct.unpack(">IIBBBBB", payload)
        elif kind == b"IDAT":
            blobs.append(payload)
        pos += 12 + size
    assert (depth, ctype) == (8, 6), (path, depth, ctype)
    raw = zlib.decompress(b"".join(blobs))
    channels, stride, pixels = 4, width * 4, bytearray()
    prev = bytearray(stride)
    p = 0
    for _ in range(height):
        f = raw[p]
        p += 1
        cur = bytearray(raw[p:p + stride])
        p += stride
        if f == 1:
            for i in range(channels, stride):
                cur[i] = (cur[i] + cur[i - channels]) & 255
        elif f == 2:
            for i in range(stride):
                cur[i] = (cur[i] + prev[i]) & 255
        elif f == 3:
            for i in range(stride):
                a = cur[i - channels] if i >= channels else 0
                cur[i] = (cur[i] + ((a + prev[i]) >> 1)) & 255
        elif f == 4:
            for i in range(stride):
                a = cur[i - channels] if i >= channels else 0
                b, c = prev[i], prev[i - channels] if i >= channels else 0
                p_pred = a + b - c
                pa, pb, pc = abs(p_pred - a), abs(p_pred - b), abs(p_pred - c)
                pr = a if pa <= pb and pa <= pc else (b if pb <= pc else c)
                cur[i] = (cur[i] + pr) & 255
        assert f in (0, 1, 2, 3, 4), f
        pixels.extend(cur)
        prev = cur
    return width, height, bytes(pixels)


def find_layer(state, name=None, layer_id=None):
    def walk(nodes):
        for node in nodes:
            if (name is not None and node["name"] == name) or node["id"] == layer_id:
                return node
            hit = walk(node.get("children", []))
            if hit:
                return hit
        return None

    node = walk(state["layers"])
    assert node, (name, layer_id)
    return node


def check_recipe(client, directory):
    call = client.call
    icon_src = directory / "icon-src.png"
    red = (255, 0, 0, 255)
    write_rgba_png(icon_src, 32, 32,
                   lambda x, y: red if 1 <= x < 31 and 1 <= y < 31 else (0, 0, 0, 0))
    call("document.importImage", path=str(icon_src))
    icon_id = client.state["layers"][0]["id"]
    group = call("layer.create", name="Icon", kind="group")["layerId"]
    call("layer.reorder", layerId=icon_id, parentId=group, position=0)
    sibling = call("layer.create", name="Sibling", fill="white")["layerId"]
    call("layer.reorder", layerId=sibling, position=99)
    assert find_layer(client.state, layer_id=group)["kind"] == "group"
    before = call("document.snapshot")["snapshot"]

    def run(outputs, source_id=group):
        args = dict(source=dict(kind="group", layerId=source_id),
                    bounds=dict(mode="fixed", x=0, y=0, width=32, height=32),
                    sampling="nearest",
                    outputs=[dict(scale=s, destPath=str(p), format="png")
                             for s, p in outputs])
        return call("export.recipeRun", **args)

    out1, out4 = directory / "icon-1x.png", directory / "icon-4x.png"
    result = run([(1, out1), (4, out4)])
    assert [o["scale"] for o in result["outputs"]] == [1, 4]
    for entry, expect in zip(result["outputs"], (32, 128)):
        assert (entry["width"], entry["height"]) == (expect, expect)
        assert entry["format"] == "png" and entry["bytes"] == Path(entry["destPath"]).stat().st_size
    assert result["revision"] == before["revision"]
    assert call("document.snapshot")["snapshot"] == before
    w1, h1, px1 = decode_png(out1)
    w4, h4, px4 = decode_png(out4)
    assert (w1, h1, w4, h4) == (32, 32, 128, 128)
    for size, margin, pixels in ((32, 1, px1), (128, 4, px4)):
        expected = b"".join(bytes(red) if margin <= x < size - margin and
                            margin <= y < size - margin else bytes(4)
                            for y in range(size) for x in range(size))
        assert pixels == expected
    call("layer.reorder", layerId=sibling, position=0)
    call("layer.rename", layerId=group, name="IconRenamed")
    rerun = {p: directory / f"rerun-{p.name}" for p in (out1, out4)}
    again = run([(1, rerun[out1]), (4, rerun[out4])])
    assert [o["bytes"] for o in again["outputs"]] == [o["bytes"] for o in result["outputs"]]
    assert rerun[out1].read_bytes() == out1.read_bytes()
    assert rerun[out4].read_bytes() == out4.read_bytes()

    collided = [directory / "Dup.png", directory / "dup.PNG"]
    before_collide = call("document.snapshot")["snapshot"]
    call("export.recipeRun", source=dict(kind="group", layerId=group),
         bounds=dict(mode="fixed", x=0, y=0, width=32, height=32), sampling="nearest",
         outputs=[dict(scale=1, destPath=str(p), format="png") for p in collided],
         error="INVALID_ARGUMENT")
    assert not collided[0].exists() and not collided[1].exists()
    assert call("document.snapshot")["snapshot"] == before_collide

    first = directory / "must-not-exist.png"
    original = icon_src.read_bytes()
    for invalid in (dict(scale=1, destPath=str(icon_src)),
                    dict(scale=1, destPath=str(directory / "missing" / "file.png")),
                    dict(scale=17, destPath=str(directory / "invalid.png"))):
        call("export.recipeRun", source=dict(kind="document"),
             outputs=[dict(scale=1, destPath=str(first)), invalid], error="INVALID_ARGUMENT")
        assert not first.exists() and icon_src.read_bytes() == original

    # A crop outside the target must keep the offset, even at negative origins.
    padded = directory / "padded.png"
    call("export.recipeRun", source=dict(kind="layer", layerId=icon_id),
         bounds=dict(mode="fixed", x=-2, y=-3, width=36, height=38),
         outputs=[dict(scale=1, destPath=str(padded))])
    w, h, pixels = decode_png(padded)
    assert (w, h) == (36, 38)
    assert pixels == b"".join(bytes(red) if 3 <= x < 33 and 4 <= y < 34 else bytes(4)
                             for y in range(h) for x in range(w))
    call("export.recipeRun", source=dict(kind="layer", layerId=icon_id), trim=True,
         bounds=dict(mode="layer"), sampling="linear",
         outputs=[dict(scale=1, destPath=str(padded))])
    assert decode_png(padded) == (30, 30, bytes(red) * 900)

    # The top-level mask must affect an isolated group even when inspected.
    call("mask.add", layerId=group, init="black")
    call("mask.setShow", layerId=group, show=True)
    shown = client.state
    run([(1, padded)])
    assert not any(decode_png(padded)[2][3::4])
    assert call("document.snapshot")["snapshot"] == shown
    call("layer.delete", layerId=group)
    call("layer.create", name="IconRenamed", kind="group")
    missing = [directory / "gone-1x.png", directory / "gone-4x.png"]
    call("export.recipeRun", source=dict(kind="group", layerId=group),
         bounds=dict(mode="fixed", x=0, y=0, width=32, height=32), sampling="nearest",
         outputs=[dict(scale=s, destPath=str(p), format="png")
                  for s, p in ((1, missing[0]), (4, missing[1]))],
         error="MISSING_TARGET")
    assert not missing[0].exists() and not missing[1].exists()
    call("document.close")


def check_linked(client, directory):
    call = client.call
    first, second = directory / "link-a.png", directory / "link-b.png"
    write_rgba_png(first, 40, 20,
                   lambda x, y: ((x * 6) % 256, (y * 12) % 256, (x + y) % 256, 255))
    write_rgba_png(second, 40, 20,
                   lambda x, y: (0, (x * 3) % 256, (y * 9) % 256, 255))
    call("document.create", width=80, height=40)
    placed = call("layer.placeLinked", path=str(first), name="Link", x=20, y=10)
    link_id = placed["layerId"]
    node = find_layer(placed["snapshot"], layer_id=link_id)
    assert node["kind"] == "link"
    assert node["link"] == dict(path=str(first), broken=False, scaleX=1.0, scaleY=1.0,
                                originalWidth=40, originalHeight=20)
    fresh = client.projection()
    assert any(fresh)
    call("layer.setTransform", layerId=link_id, scaleX=0.2, scaleY=0.2)
    assert client.state["history"]["undoDepth"] == placed["snapshot"]["history"]["undoDepth"] + 1
    assert find_layer(client.state, layer_id=link_id)["link"]["scaleX"] == 0.2
    scaled = client.projection()
    assert scaled != fresh
    call("history.undo")
    assert client.projection() == fresh
    call("history.redo")
    assert client.projection() == scaled
    saved = directory / "linked.xcf"
    call("document.save", destPath=str(saved))
    call("document.close")
    reopened = call("document.open", path=str(saved))["snapshot"]
    link_id = find_layer(reopened, name="Link")["id"]
    node = find_layer(client.state, layer_id=link_id)
    assert node["kind"] == "link" and math.isclose(node["link"]["scaleX"], 0.2, abs_tol=1e-7)
    assert client.projection() == scaled
    call("layer.setTransform", layerId=link_id, scaleX=1.0, scaleY=1.0)
    assert client.projection() == fresh
    repaired = call("layer.repairLink", layerId=link_id, path=str(second))
    assert find_layer(repaired["snapshot"], layer_id=link_id)["link"]["path"] == str(second)
    assert client.projection() != fresh
    call("history.undo")
    assert client.projection() == fresh
    raster = call("layer.create", name="Raster", fill="white")["layerId"]
    snap = call("document.snapshot")["snapshot"]
    call("layer.setTransform", layerId=raster, scaleX=0.5, scaleY=0.5, error="RESAMPLE_REQUIRED")
    assert call("document.snapshot")["snapshot"] == snap
    call("layer.repairLink", layerId=raster, path=str(second), error="INVALID_TARGET")
    call("layer.setTransform", layerId=raster, scaleX=0.5, scaleY=0.5, allowResample=True)
    assert find_layer(client.state, layer_id=raster)["width"] == 40
    assert client.state["history"]["undoDepth"] == snap["history"]["undoDepth"] + 1
    call("document.close")

    # Move the file away and repair a genuinely broken reference at 20%.
    first.rename(directory / "moved.png")
    loaded = call("document.open", path=str(saved))["snapshot"]
    old = find_layer(loaded, name="Link")
    assert old["link"]["broken"] and old["link"]["path"] == str(first)
    assert client.projection() == scaled
    call("layer.repairLink", layerId=old["id"], path=str(second))
    new = find_layer(client.state, name="Link")
    assert client.state["history"]["undoDepth"] == 1 and not new["link"]["broken"]
    assert all(old[k] == new[k] for k in ("width", "height", "offsetX", "offsetY"))
    assert new["link"]["scaleX"] == old["link"]["scaleX"]
    repaired = client.projection()
    assert repaired != scaled
    call("history.undo")
    assert client.projection() == scaled and find_layer(client.state, name="Link") == old
    call("history.redo")
    assert client.projection() == repaired
    call("document.close")


def check_link_placement(client, directory):
    call = client.call
    source, moved = directory / "art.png", directory / "moved-art.png"
    original, saved = directory / "base.xcf", directory / "turned.xcf"
    write_rgba_png(source, 38, 14, lambda x, y: (x * 6, y * 12, 0, 255))
    call("document.create", width=73, height=77, background="transparent")
    layer = call("layer.placeLinked", path=str(source), name="Art", x=11, y=5)["layerId"]
    call("mask.add", layerId=layer, init="white")
    stroke = call("paint.begin", tool="brush", component="mask", layerId=layer,
                  brushSize=6, hardness=1, pressureToOpacity=False, colorHex="#000000",
                  coords=dict(x=14, y=10, pressure=1))["strokeId"]
    call("paint.commit", strokeId=stroke)
    call("document.save", destPath=str(original))

    def state():
        l = client.state["layers"][0]
        return (l["width"], l["height"], l["offsetX"], l["offsetY"], client.projection())

    before = state()
    call("layer.setTransform", layerId=layer, scaleX=0.5, scaleY=0.5)
    call("history.undo")
    assert state() == before
    unchanged = client.state
    call("layer.setTransform", layerId=layer, scaleX=1, scaleY=1)
    assert client.state == unchanged
    call("history.redo")
    call("history.undo")
    call("layer.properties", layerId=layer, property="position", locked=True)
    call("layer.repairLink", layerId=layer, path=str(source), error="TARGET_LOCKED")
    call("document.close")

    # A reflected, non-uniform scale stored as XCF floats used to add one
    # pixel on reopen and prevent the painted mask from attaching.
    for offline in (False, True):
        if offline:
            source.rename(moved)
        call("document.open", path=str(original))
        layer = client.state["layers"][0]["id"]
        assert client.state["layers"][0]["link"]["broken"] == offline
        assert state() == before
        call("layer.flip", layerId=layer, direction="horizontal")
        assert client.pixel(45, 10)[3] == 0 and client.pixel(14, 10)[3] == 255
        call("image.scale", width=104, height=66)
        scaled = state()
        assert scaled[:4] == (54, 12, 16, 4)
        call("image.rotate90", direction="cw")
        turned = state()
        assert turned[:4] == (12, 54, 50, 16)
        call("history.undo")
        assert state() == scaled
        call("history.redo")
        assert state() == turned
        call("document.save", destPath=str(saved))
        call("document.close")
        call("document.open", path=str(saved))
        assert state() == turned
        layer = client.state["layers"][0]["id"]
        if not offline:
            reference = turned
        else:
            call("layer.repairLink", layerId=layer, path=str(moved))
            assert state() == reference
            call("history.undo")
            assert state() == turned and client.state["layers"][0]["link"]["broken"]
            call("history.redo")
            assert state() == reference
        call("layer.setTransform", layerId=layer, scaleX=1, scaleY=1)
        assert state()[:4] == (14, 38, 50, 16)
        assert client.state["layers"][0]["link"]["scaleX"] == 1
        duplicate = call("layer.duplicate", layerId=layer, dx=-10)["layerId"]
        raw = directory / "coverage.bin"
        call("layer.exportPng", layerId=layer, mask=True, raw=True, path=str(raw))
        coverage = raw.read_bytes()
        call("layer.exportPng", layerId=duplicate, mask=True, raw=True, path=str(raw))
        assert len(coverage) == 14 * 38 and raw.read_bytes() == coverage
        call("document.close")


def check_rasterized_sources(client, directory):
    call = client.call
    source = directory / "rasterize.png"
    saved = directory / "rasterize.xcf"
    write_rgba_png(source, 40, 20, lambda x, y: (x * 6, y * 12, 0, 255))
    for kind in ("link", "text"):
        call("document.create", width=128, height=72, background="transparent")
        if kind == "link":
            layer = call("layer.placeLinked", path=str(source), x=20, y=15)["layerId"]
            call("layer.setTransform", layerId=layer, scaleX=0.5, scaleY=0.5, offsetX=18, offsetY=14)
            call("mask.add", layerId=layer, init="white")
            stroke = call("paint.begin", tool="brush", component="mask", layerId=layer,
                          brushSize=8, hardness=1, pressureToOpacity=False, colorHex="#000000",
                          coords=dict(x=21, y=16, pressure=1))["strokeId"]
            call("paint.commit", strokeId=stroke)
        else:
            layer = call("text.create", content="Title", fontSize=24, x=8, y=8,
                         colorHex="#441199")["layerId"]
        call("layer.fill", layerId=layer, colorHex="#bb0033", error="INVALID_TARGET")
        original = client.projection()
        call("layer.rasterize", layerId=layer)
        assert client.state["layers"][0]["kind"] == "layer"
        assert client.projection() == original
        call("history.undo")
        assert client.state["layers"][0]["kind"] == kind
        assert client.projection() == original
        call("history.redo")
        call("layer.setTransform", layerId=layer, scaleX=1.5, scaleY=1.5, allowResample=True)
        assert client.projection() != original
        call("history.undo")
        assert client.projection() == original
        unchanged = client.state
        call("layer.rasterize", layerId=layer)
        assert client.state == unchanged
        call("layer.fill", layerId=layer, colorHex="#bb0033")
        pixels = client.projection()
        assert pixels != original
        call("document.save", destPath=str(saved))
        call("document.close")

        # Neither a changed external source nor a missing one can replace
        # a rasterized link's pixels or reactivate its link controls.
        for missing in ((False, True) if kind == "link" else (False,)):
            if kind == "link":
                if missing:
                    source.rename(directory / "rasterize-moved.png")
                else:
                    write_rgba_png(source, 35, 22, lambda x, y: (0, 255, 255, 255))
            call("document.open", path=str(saved))
            reopened = client.state["layers"][0]
            assert reopened["kind"] == "layer" and kind not in reopened
            assert client.projection() == pixels
            call("layer.fill", layerId=reopened["id"], colorHex="#00bb33")
            assert client.projection() != pixels
            call("document.close")


def check_clone_heal(client, directory):
    call = client.call
    texture = directory / "texture.png"
    write_rgba_png(texture, 64, 64, lambda x, y: (
        (255, 0, 0, 255) if 8 <= x < 16 and 8 <= y < 16
        else (0, 0, 0, 0) if 34 <= x < 56 and 34 <= y < 56
        else ((x * 4) % 256, (y * 4) % 256, (x * 31 + y * 19) % 256, 255)))
    call("document.importImage", path=str(texture))
    art = client.state["layers"][0]["id"]
    base_opts = dict(layerId=art, component="layer", brushSize=9, hardness=1,
                     pressureToOpacity=False)

    def stroke(tool, source, target, *, cancel=False, **options):
        args = dict(base_opts, tool=tool, sourceX=source[0], sourceY=source[1],
                    aligned=True, sampleMerged=False,
                    coords=dict(x=target[0], y=target[1], pressure=1))
        args.update(options)
        sid = call("paint.begin", **args)["strokeId"]
        call("paint.append", strokeId=sid, points=[
            dict(x=target[0] + 4, y=target[1], pressure=1, timeMs=8)])
        return call("paint.cancel" if cancel else "paint.commit", strokeId=sid)

    snap = call("document.snapshot")["snapshot"]
    call("paint.begin", **dict(base_opts, tool="clone",
         coords=dict(x=40, y=40, pressure=1)), error="INVALID_ARGUMENT")
    assert call("document.snapshot")["snapshot"] == snap
    full = dict(x=0, y=0, width=64, height=64)
    before = call("projection.readRect", **full)
    committed = stroke("clone", (12, 12), (40, 40))["snapshot"]
    assert committed["history"]["undoDepth"] == snap["history"]["undoDepth"] + 1
    cloned = call("projection.readRect", **full)
    assert cloned != before
    assert cloned[(40 * 64 + 40) * 4:(40 * 64 + 40) * 4 + 4] == b"\xff\x00\x00\xff"
    call("history.undo")
    assert call("projection.readRect", **full) == before
    call("history.redo")
    assert call("projection.readRect", **full) == cloned
    original = client.state
    assert stroke("clone", (12, 12), (48, 48), cancel=True)["snapshot"] == original
    assert call("projection.readRect", **full) == cloned

    healed = stroke("heal", (30, 30), (48, 20))["snapshot"]
    assert healed["history"]["undoDepth"] == committed["history"]["undoDepth"] + 1
    after_heal = call("projection.readRect", **full)
    assert after_heal != cloned
    call("history.undo")
    assert call("projection.readRect", **full) == cloned
    original = client.state
    assert stroke("heal", (30, 30), (20, 48), cancel=True)["snapshot"] == original
    assert call("projection.readRect", **full) == cloned

    # Paint from a separate source and from the merged projection.
    dest = call("layer.create", name="Retouch")["layerId"]
    for merged in (False, True):
        stroke("clone", (12, 12), (48, 48), layerId=dest, sourceLayerId=art,
               aligned=False, sampleMerged=merged)
        assert client.pixel(48, 48) == bytes((255, 0, 0, 255))
        call("history.undo")
        assert client.projection() == cloned
    group = call("layer.create", kind="group")["layerId"]
    call("layer.setLockContent", layerId=dest, component="layer", locked=True)
    for target, error in ((group, "INVALID_TARGET"), (dest, "TARGET_LOCKED")):
        for tool in ("clone", "heal"):
            call("paint.begin", error=error, **dict(base_opts, tool=tool, layerId=target,
                 sourceX=12, sourceY=12, coords=dict(x=48, y=48, pressure=1)))
    call("document.close")


def check_paths(client, directory):
    call = client.call
    call("document.create", width=64, height=64, background="white")
    triangle = [dict(x=10, y=10, handleOutX=20, handleOutY=5),
                dict(x=50, y=10, handleInX=40, handleInY=5), dict(x=30, y=50)]
    created = call("path.create", name="Tri",
                   points=triangle, closed=True)
    assert created["snapshot"]["history"]["undoDepth"] == 1
    assert created["pathId"].startswith("path-") and isinstance(created["dirtyRegions"], list)
    entry, = created["snapshot"]["paths"]
    assert entry == dict(id=created["pathId"], name="Tri", visible=True,
                         strokeCount=1, anchorCount=3)
    saved = directory / "paths.xcf"
    call("document.save", destPath=str(saved))
    call("document.close")
    reopened = call("document.open", path=str(saved))["snapshot"]
    assert len(reopened["paths"]) == 1 and reopened["paths"][0]["name"] == "Tri"
    path_id = reopened["paths"][0]["id"]
    art = reopened["layers"][0]["id"]
    selected = call("path.toSelection", pathId=path_id, mode="replace")
    assert not selected["snapshot"]["selection"]["empty"]
    assert selected["snapshot"]["selection"]["y"] < 10
    assert selected["snapshot"]["history"]["undoDepth"] == 1
    full = dict(x=0, y=0, width=64, height=64)
    before = call("projection.readRect", **full)
    stroked = call("path.stroke", layerId=art, pathId=path_id,
                   colorHex="#ff0000", lineWidth=3)
    assert stroked["snapshot"]["history"]["undoDepth"] == 2
    assert call("projection.readRect", **full) != before
    call("history.undo")
    assert call("projection.readRect", **full) == before
    call("history.redo")
    assert call("projection.readRect", **full) != before
    call("history.undo")
    deleted = call("path.delete", pathId=path_id)
    assert deleted["snapshot"]["paths"] == [] and deleted["snapshot"]["history"]["undoDepth"] == 2
    call("history.undo")
    group = call("layer.create", kind="group")["layerId"]
    call("path.stroke", pathId=path_id, layerId=group, error="INVALID_TARGET")
    call("layer.setLockContent", layerId=art, component="layer", locked=True)
    call("path.stroke", pathId=path_id, layerId=art, error="TARGET_LOCKED")
    call("document.close")


def check_effect_coverage(client, directory):
    """Preview, history and XCF must use the same selection coverage and filter inputs."""
    call = client.call
    source = directory / "edges.png"
    project = directory / "effects.xcf"
    crop, mask = directory / "fx-crop.png", directory / "fx-selection.png"
    write_rgba_png(source, 129, 129, lambda x, y: (
        (x * 53 + y * 17) % 256, (x * 11 + y * 29) % 256, (x * 5 + y * 7) % 256, 255))

    def coverage():
        call("assist.capturePatch", cropPath=str(crop), maskPath=str(mask), padding=0)
        return decode_png(mask)

    for op, initial, revised in [
        ("gegl:vignette", dict(radius=1, softness=0.5), dict(radius=0.75)),
        ("gegl:exposure", dict(exposure=0.5), dict(exposure=1)),
        ("gegl:noise-reduction", dict(iterations=1), dict(iterations=3)),
        ("gegl:median-blur", dict(radius=2), dict(radius=3, percentile=80)),
    ]:
        layer = call("document.importImage", path=str(source))["snapshot"]["layers"][0]
        call("select.ellipse", x=19, y=24, width=84, height=69, feather=1.5)
        original = coverage()
        preview = call("filter.previewBegin", layerId=layer["id"], operation=op,
                       properties=initial)["previewId"]
        shown = client.projection()
        effect = call("filter.commitLive", previewId=preview)["filterId"]
        assert client.projection() == shown, (op, "commit")
        call("filter.revise", layerId=layer["id"], filterId=effect, properties=revised)
        edited = client.projection()
        assert edited != shown
        call("history.undo")
        assert client.projection() == shown, (op, "undo")
        assert coverage() == original, (op, "selection after undo")
        call("history.redo")
        assert client.projection() == edited, (op, "redo")
        call("document.saveCopy", destPath=str(project))
        call("document.close")
        call("document.open", path=str(project))
        assert coverage() == original, (op, "selection after reopen")
        assert client.projection() == edited, (op, "reopen")
        call("document.close")

    # Full-image and partial re-renders start at different boundaries when a
    # layer extends off canvas. In-place denoising must give the same result.
    write_rgba_png(source, 515, 256, lambda x, y: (
        (x * 13 + y * 77) % 256, (x * 33 + y * 53) % 256, (x * 73 + y * 11) % 256, 255))
    layer = call("document.importImage", path=str(source))["snapshot"]["layers"][0]
    call("layer.translate", layerId=layer["id"], dx=-7, dy=8)
    preview = call("filter.previewBegin", layerId=layer["id"], operation="gegl:noise-reduction",
                   properties={"iterations": 1})["previewId"]
    shown = client.projection()
    call("filter.commitLive", previewId=preview)
    assert client.projection() == shown, "denoise changed at tile edges"
    call("document.close")

    # At fractional zoom, a filter preview on an offset layer used to
    # change the last column of one tile on the second identical request.
    write_rgba_png(source, 1025, 1025, lambda x, y: (
        (x * 13 + y * 77) % 256, (x * 33 + y * 53) % 256,
        (x * 73 + y * 11) % 256, 64 + (x + y * 17) % 192))
    layer = call("document.importImage", path=str(source))["snapshot"]["layers"][0]
    call("layer.translate", layerId=layer["id"], dx=2, dy=-13)
    call("select.ellipse", x=128, y=128, width=768, height=768, feather=1.5)
    frame = dict(x=0, y=0, width=339, height=339, scale=0.33)
    original = call("projection.readRect", **frame)
    client.projection()
    preview = call("filter.previewBegin", layerId=layer["id"], operation="gegl:exposure",
                   properties={"exposure": 0.5})["previewId"]
    shown = call("projection.readRect", **frame)
    assert shown == call("projection.readRect", **frame), "preview edge changed on repeated read"
    call("filter.previewAbort", previewId=preview)
    assert original == call("projection.readRect", **frame)
    call("document.close")


def main():
    with tempfile.TemporaryDirectory() as directory, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings"),
    ) as process:
        try:
            client, path = Client(process), Path(directory)
            check_photo(client, path)
            check_effect_coverage(client, path)
            check_recipe(client, path)
            check_linked(client, path)
            check_rasterized_sources(client, path)
            check_link_placement(client, path)
            check_clone_heal(client, path)
            check_paths(client, path)
            process.stdin.close()
            assert process.wait(timeout=15) == 0, process.returncode
        finally:
            if process.poll() is None:
                process.kill()
    print("M5 artwork passed")


if __name__ == "__main__":
    main()
