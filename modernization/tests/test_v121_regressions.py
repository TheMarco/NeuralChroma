#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""v1.2.1 regression tests against the live zero-GTK gimp-next-worker binary.

Covers:
  - D8: Wrong JSON types (null/int/object) on string enum arguments never SIGSEGV
  - F8: hue-saturation & color-balance adjustment layers attach real live GEGL filters
  - F9: groupSelected & mergeSelected preserve stack order regardless of input click order
  - F10: invalid afterLayerId / layerId in adjustment, frequencySeparation, select.byRange fail cleanly without mutating
  - F11: shape.update with omitted fields preserves existing shape metadata cleanly
  - F12: mask.fromPng writes linear Y u8 values (50% gray == 128, not gamma-crushed ~55)
"""

import base64
import os
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import zlib

from test_m4_acceptance import Client, deep_png


def make_float32_rgb_tiff(path: Path, width: int, height: int, rgb: tuple[float, float, float]) -> None:
    """Write a minimal valid uncompressed 32-bit IEEE float RGB TIFF (supports HDR > 1.0)."""
    pixel_bytes = struct.pack("<fff", *rgb) * (width * height)
    # Header (8) + IFD count (2) + 10 entries (120) + next IFD (4) = 134 bytes
    bps_offset = 134
    sf_offset = bps_offset + 6
    data_offset = sf_offset + 6
    entries = [
        (256, 4, 1, width),            # ImageWidth (LONG)
        (257, 4, 1, height),           # ImageLength (LONG)
        (258, 3, 3, bps_offset),       # BitsPerSample (3x SHORT)
        (259, 3, 1, 1),                # Compression = None
        (262, 3, 1, 2),                # PhotometricInterpretation = RGB
        (273, 4, 1, data_offset),      # StripOffsets
        (277, 3, 1, 3),                # SamplesPerPixel = 3
        (278, 4, 1, height),           # RowsPerStrip
        (279, 4, 1, len(pixel_bytes)), # StripByteCounts
        (339, 3, 3, sf_offset),        # SampleFormat = IEEEFP (3,3,3)
    ]
    out = bytearray(b"II" + struct.pack("<HI", 42, 8))
    out.extend(struct.pack("<H", len(entries)))
    for tag, typ, cnt, val in entries:
        out.extend(struct.pack("<HHII", tag, typ, cnt, val))
    out.extend(struct.pack("<I", 0))
    out.extend(struct.pack("<HHH", 32, 32, 32))
    out.extend(struct.pack("<HHH", 3, 3, 3))
    out.extend(pixel_bytes)
    path.write_bytes(bytes(out))


def inject_exif_orientation_jpeg(jpg_bytes: bytes, orientation: int) -> bytes:
    """Insert a valid EXIF APP1 segment with Orientation tag right after JPEG SOI (FF D8)."""
    assert jpg_bytes[:2] == b"\xff\xd8"
    tiff_hdr = b"II" + struct.pack("<HI", 42, 8)
    ifd0 = struct.pack("<H", 1) + struct.pack("<HHII", 0x0112, 3, 1, orientation) + struct.pack("<I", 0)
    exif_payload = b"Exif\x00\x00" + tiff_hdr + ifd0
    app1 = b"\xff\xe1" + struct.pack(">H", len(exif_payload) + 2) + exif_payload
    return jpg_bytes[:2] + app1 + jpg_bytes[2:]


def make_solid_png(path: Path, width: int, height: int, rgba: tuple[int, int, int, int]) -> None:
    def chunk(ctype: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(ctype + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + ctype + data + struct.pack(">I", crc)

    raw = bytearray()
    row = bytes(rgba) * width
    for _ in range(height):
        raw.append(0)
        raw.extend(row)
    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    png = b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(bytes(raw))) + chunk(b"IEND", b"")
    path.write_bytes(png)


def check_batch_metadata(client: Client, jpeg: Path) -> None:
    # A single EXIF Artist tag, carried through a real decode and resize.
    artist = b"NeuralChroma test photographer"
    exif = (b"Exif\0\0II*\0\x08\0\0\0"
            + struct.pack("<HHHIII", 1, 315, 2, len(artist) + 1, 26, 0) + artist + b"\0")
    data = jpeg.read_bytes()
    source = jpeg.with_name("tagged.jpg")
    source.write_bytes(data[:2] + b"\xff\xe1" + struct.pack(">H", len(exif) + 2) + exif + data[2:])
    for strip in (False, True):
        dest = jpeg.with_name(f"export-{strip}.jpg")
        client.call("batch.resizeExport", inputPath=str(source), destPath=str(dest),
                    format="jpeg", maxLongEdge=20, stripMetadata=strip)
        assert (artist in dest.read_bytes()) == (not strip)


def check_jfif_resolution(client: Client, directory: Path) -> None:
    """Retain physical print size even without an EXIF resolution tag."""
    original = client.state
    path = directory / "density.jpg"
    client.call("document.create", width=32, height=20, resolutionX=243, resolutionY=137)
    client.call("document.exportImage", destPath=str(path), format="jpeg", stripMetadata=True)
    client.call("document.close")
    raw = path.read_bytes()
    assert raw[6:11] == b"JFIF\0" and struct.unpack(">BHH", raw[13:18]) == (1, 243, 137)
    for data, expected in (
        (raw, (243, 137)),
        (raw[:13] + struct.pack(">BHH", 2, 95, 100) + raw[18:], (241.3, 254)),
        (inject_exif_orientation_jpeg(raw, 6), (137, 243)),
    ):
        path.write_bytes(data)
        snap = client.call("document.importImage", path=str(path))["snapshot"]
        got = (snap["resolutionX"], snap["resolutionY"])
        assert all(abs(a - b) < 0.01 for a, b in zip(got, expected)), (got, expected)
        client.call("document.close")
    client.state = original


def check_hdr_exports(client: Client, source: Path) -> None:
    """Omitting bitDepth must not clip float highlights during resampling."""
    direct, recipe, batch = [source.with_name(name + ".hdr") for name in ("direct", "recipe", "batch")]
    result = client.call("document.exportImage", destPath=str(direct), format="hdr")
    assert not result["hasAlpha"]
    client.call("export.recipeRun", source={"kind": "document"},
                outputs=[{"destPath": str(recipe), "format": "hdr", "scale": 0.5}])
    client.call("batch.resizeExport", inputPath=str(source), destPath=str(batch),
                format="hdr", maxLongEdge=16)
    original = client.state
    for path, size in [(direct, 32), (recipe, 16), (batch, 16)]:
        client.call("document.importImage", path=str(path))
        assert (client.state["width"], client.state["height"]) == (size, size)
        assert client.sample(size // 2, size // 2)["documentRgba"][0] > 2.0, path
        client.call("document.close")
        client.state = original


def check_rgbe_scanlines(client: Client, directory: Path) -> None:
    """Plain RGBE blue can start with 2, 2 just like a compressed scanline."""
    call = client.call
    target = directory / "blue.hdr"
    for width in (3, 16):
        layer = call("document.create", width=width, height=2)["snapshot"]["layers"][0]["id"]
        call("layer.fill", layerId=layer, colorHex="#2222ff")
        call("document.exportImage", destPath=str(target), format="hdr")
        call("document.close")
        call("document.importImage", path=str(target))
        assert client.pixel(0, 0) == client.pixel(width - 1, 1) == bytes((34, 34, 255, 255))
        call("document.close")

    # The same swatch encoded as modern per-channel RLE.
    header = b"#?RADIANCE\nFORMAT=32-bit_rle_rgbe\n\n-Y 2 +X 16\n"
    row = bytes((2, 2, 0, 16, 144, 2, 144, 2, 144, 128, 144, 129))
    target.write_bytes(header + row * 2)
    call("document.importImage", path=str(target))
    assert client.pixel(15, 1) == bytes((34, 34, 255, 255))
    call("document.close")
    corrected = header.replace(b"FORMAT=", b"EXPOSURE=0.5\nCOLORCORR=1 0.8 0.6\nFORMAT=")
    target.write_bytes(corrected + bytes((128, 128, 128, 129)) * 32)
    call("document.importImage", path=str(target))
    assert client.pixel(0, 0) == bytes((188, 170, 149, 255))
    call("document.close")
    target.write_bytes(header + bytes((128, 0, 0, 129)) * 31)
    call("document.importImage", path=str(target), error="FAILED")


def check_layer_export_destinations(client: Client, directory: Path) -> None:
    call = client.call
    width, height = 513, 515  # Cross a raw transfer strip with a partial final row block.
    layer = call("document.create", width=width, height=height)["snapshot"]["layers"][0]["id"]
    call("layer.fill", layerId=layer, colorHex="#0080ff")
    call("mask.add", layerId=layer, init="white")
    project = directory / "source.xcf"
    saved = call("document.save", destPath=str(project))["snapshot"]
    original = project.read_bytes()
    targets = [project]
    if os.name == "posix":
        alias = directory / "alias.png"
        os.link(project, alias)
        targets.append(alias)
    for target in targets:
        for options in ({}, {"mask": True}, {"raw": True}, {"bitDepth": 16}, {"mask": True, "raw": True}):
            call("layer.exportPng", layerId=layer, path=str(target), error="INVALID_ARGUMENT", **options)
        call("edit.copyToPng", layerId=layer, path=str(target), cut=True, error="INVALID_ARGUMENT")
        assert target.read_bytes() == original
    raw = directory / "layer.rgba"
    call("layer.exportPng", layerId=layer, path=str(raw), raw=True)
    assert raw.read_bytes() == bytes((0, 128, 255, 255)) * (width * height)
    assert call("document.snapshot")["snapshot"] == saved
    assert not list(directory.glob(".gimp-next-*.tmp"))
    call("document.close")


def check_other_open_files(client: Client, directory: Path) -> None:
    call = client.call
    project = directory / "first.xcf"
    alias = directory / "alias-to-first.xcf"
    raster = directory / "source.png"
    unused = directory / "recipe-first.png"
    call("document.create", width=31, height=19, background="white")
    first = call("document.save", destPath=str(project))["snapshot"]
    call("document.exportImage", destPath=str(raster), format="png")
    os.link(project, alias)
    second = call("document.importImage", path=str(raster))["snapshot"]
    third = call("document.create", width=12, height=12)["snapshot"]
    layer = third["layers"][0]["id"]
    call("layer.fill", layerId=layer, colorHex="#774422")
    edited = client.state
    originals = {p: (p.read_bytes(), p.stat().st_mtime_ns) for p in (project, alias, raster)}
    for command, args in [
        ("document.save", dict(destPath=str(project))),
        ("document.saveCopy", dict(destPath=str(alias))),
        ("layer.exportPng", dict(path=str(project), layerId=layer, raw=True)),
        ("edit.copyToPng", dict(path=str(raster), layerId=layer, cut=True)),
        ("edit.copyToPng", dict(path=str(alias), merged=True)),
        ("document.exportImage", dict(destPath=str(raster), format="png")),
        ("export.recipeRun", dict(source={"kind": "document"}, outputs=[
            dict(destPath=str(unused), format="png"), dict(destPath=str(raster), format="png")])),
        ("batch.resizeExport", dict(inputPath=str(project), destPath=str(raster), format="png", dryRun=True)),
        ("batch.resizeExport", dict(inputPath=str(project), destPath=str(raster), format="png")),
    ]:
        call(command, **args, error="INVALID_ARGUMENT")
        assert not unused.exists(), "recipe wrote the first output before validating all destinations"
        assert call("document.snapshot")["snapshot"] == edited
        for path, expected in originals.items():
            assert (path.read_bytes(), path.stat().st_mtime_ns) == expected, (command, path)
    # An external move leaves the open project owning its original location,
    # even though there is no longer an inode to compare against.
    folder_link = directory / "linked"
    folder_link.symlink_to(directory, target_is_directory=True)
    moved = project.rename(directory / "moved.xcf")
    for target in (folder_link / project.name, directory / "FIRST.XCF"):
        call("document.saveCopy", destPath=str(target), error="INVALID_ARGUMENT")
        assert not target.exists()
    sibling = directory / "elsewhere"
    sibling.mkdir()
    call("document.saveCopy", destPath=str(sibling / project.name))
    assert (sibling / project.name).exists()
    moved.rename(project)
    call("document.close")
    client.state = second
    call("document.exportImage", destPath=str(raster), format="png", allowOverwriteSource=True)
    call("document.close")
    client.state = first
    call("document.save")
    call("document.close")


def check_color_modes(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=96, height=90, background="white")
    layer = client.state["layers"][0]["id"]
    call("layer.fill", layerId=layer, colorHex="#805a3c")

    def reject(command, **args):
        state = client.state
        pixels = client.projection()
        call(command, error="INVALID_ARGUMENT", **args)
        assert call("document.snapshot")["snapshot"] == state and client.projection() == pixels

    call("image.convertPrecision", precision="u16")
    reject("image.convertMode", mode="indexed")
    call("history.undo")
    call("layer.create", kind="group", name="Folder")
    reject("image.convertMode", mode="indexed")
    call("history.undo")
    call("image.convertMode", mode="grayscale")
    gray = client.state
    before = client.projection()
    call("image.convertMode", mode="indexed")
    indexed = client.state
    assert indexed["colorProfile"]["baseType"] == "indexed"
    assert indexed["history"]["undoDepth"] == gray["history"]["undoDepth"] + 1
    reject("image.convertPrecision", precision="u16")
    call("image.convertMode", mode="indexed")
    assert client.state == indexed
    call("history.undo")
    assert client.state["colorProfile"] == gray["colorProfile"] and client.projection() == before
    call("history.undo")
    call("text.create", content="RGB", fontSize=18, x=20, y=20, colorHex="#00ff00")
    call("image.convertMode", mode="indexed", maxColors=16)
    assert client.state["layers"][0]["kind"] == "text"
    rendered = client.projection()
    call("history.undo")
    call("history.redo")
    assert client.projection() == rendered
    call("document.close")

    # Warm the indexed-to-float conversion on a masked layer, then
    # replace the palette. Every index must use the current table.
    layer = call("document.create", width=256, height=256)["snapshot"]["layers"][0]["id"]
    call("paint.gradient", layerId=layer, startX=0, startY=0, endX=255, endY=0,
         fgHex="#000000", bgHex="#ffffff")
    call("mask.add", layerId=layer, init="white")
    call("image.convertMode", mode="indexed")
    original = client.projection()
    assert len(set(original[::4])) > 32
    call("image.convertMode", mode="indexed", maxColors=8)
    reduced = client.projection()
    assert len(set(reduced[::4])) <= 8
    call("history.undo")
    assert client.projection() == original
    call("history.redo")
    assert client.projection() == reduced
    path = directory / "reduced.xcf"
    call("document.saveCopy", destPath=str(path))
    call("document.close")
    call("document.open", path=str(path))
    assert client.projection() == reduced
    call("document.close")


def check_indexed_options(client: Client, directory: Path) -> None:
    call = client.call
    layer = call("document.create", width=256, height=48)["snapshot"]["layers"][0]["id"]
    call("paint.gradient", layerId=layer, startX=0, startY=0, endX=255, endY=0,
         fgHex="#000000", bgHex="#ffffff")
    initial = client.state
    pixels = client.projection()
    preview = call("image.previewIndexed", palette="adaptive", maxColors=4, dither="none")
    assert 1 < len(preview["colors"]) <= 4
    assert preview["indexed"].startswith("iVBOR") and preview["indexed"] != preview["original"]
    assert call("document.snapshot")["snapshot"] == initial and client.projection() == pixels

    results = set()
    for dither in ("none", "fs", "fs-low-bleed", "pattern"):
        call("image.convertMode", mode="indexed", palette="mono", dither=dither)
        assert client.state["colorProfile"]["indexedColors"] == ["#000000", "#ffffff"]
        results.add(client.projection())
        call("history.undo")
    assert len(results) == 4
    call("image.convertMode", mode="indexed", palette="web", removeUnused=False)
    assert len(client.state["colorProfile"]["indexedColors"]) == 216
    web = client.state
    for bad in [dict(maxColors=1), dict(maxColors=257), dict(dither="unknown"), dict(palette=None),
                dict(ditherAlpha=1), dict(ditherText="false"), dict(removeUnused=None),
                dict(palette="custom", colors=[]), dict(palette="custom", colors=["#010101", "bad"])]:
        call("image.convertMode", mode="indexed", error="INVALID_ARGUMENT", **bad)
        assert call("document.snapshot")["snapshot"] == web
    colors = ["#000000", "#ff0000", "#ffffff"]
    call("image.convertMode", mode="indexed", palette="custom", colors=colors, removeUnused=False)
    assert client.state["colorProfile"]["indexedColors"] == colors
    assert client.state["history"]["undoDepth"] == web["history"]["undoDepth"] + 1
    call("history.undo")
    assert client.state["colorProfile"] == web["colorProfile"]
    call("history.redo")
    assert client.state["colorProfile"]["indexedColors"] == colors
    call("document.close")

    # All samples fall below the normal alpha threshold. A fully transparent
    # conversion still needs a valid colormap. Alpha dithering retains coverage.
    path = directory / "low-alpha.png"
    make_solid_png(path, 32, 32, (201, 100, 30, 100))
    call("document.importImage", path=str(path))
    assert call("image.previewIndexed", palette="adaptive")["colors"]
    call("image.convertMode", mode="indexed", palette="adaptive", ditherAlpha=False)
    assert set(client.projection()[3::4]) == {0}
    call("history.undo")
    call("image.convertMode", mode="indexed", palette="adaptive", ditherAlpha=True)
    assert set(client.projection()[3::4]) == {0, 255}
    call("document.close")


def check_png8_export(client: Client, directory: Path) -> None:
    call = client.call
    layer = call("document.create", width=256, height=48)["snapshot"]["layers"][0]["id"]
    call("paint.gradient", layerId=layer, startX=0, startY=0, endX=255, endY=0,
         fgHex="#000000", bgHex="#ffffff")
    path = directory / "optimized.png"
    for palette in ("adaptive", "document"):
        if palette == "document":
            call("image.convertMode", mode="indexed", maxColors=8)
        opts = dict(format="png8", palette=palette, maxColors=4, dither="fs")
        before, state = client.projection(), client.state
        preview = call("export.estimateSize", preview=True, **opts)
        output = call("document.exportImage", destPath=str(path), **opts)
        data = path.read_bytes()
        assert data[24:26] == bytes((8, 3)) and b"PLTE" in data
        assert preview["bytes"] == output["bytes"] == len(data)
        assert preview["indexed"].startswith("iVBOR") and preview["original"] != ""
        pos = data.index(b"PLTE")
        length, = struct.unpack(">I", data[pos-4:pos])
        assert length == 3 * output["colors"]
        if palette == "document":
            table = state["colorProfile"]["indexedColors"]
            assert data[pos+4:pos+4+length] == bytes.fromhex("".join(color[1:] for color in table))
        else:
            assert 1 < output["colors"] <= 4
        assert client.projection() == before and call("document.snapshot")["snapshot"] == state
    call("document.close")
    make_solid_png(path, 32, 32, (201, 100, 30, 100))
    call("document.importImage", path=str(path))
    alpha = directory / "alpha-optimized.png"
    result = call("document.exportImage", format="png8", ditherAlpha=True, maxColors=2, destPath=str(alpha))
    assert result["colors"] == 2 and b"tRNS" in alpha.read_bytes()
    call("document.exportImage", format="png8", transparent=False, matteHex="#ff0000", destPath=str(alpha))
    assert b"tRNS" not in alpha.read_bytes()
    call("document.close")


def check_channel_blending(client: Client, td: Path) -> None:
    call = client.call
    call("document.create",width=32,height=24,background="white")
    layer=client.state["layers"][0]["id"]
    call("layer.fill",layerId=layer,colorHex="#804020")
    original=client.projection()
    def mask(c="selection"):
        return call("projection.readRect",x=0,y=0,width=32,height=24,maskView=dict(channelId=c,grayscale=True,opacity=1))[::4]
    red=dict(channel="red",layerId=layer)
    green=dict(channel="green",layerId="merged")
    alpha=call("image.calculations",source=red,second=green,target="new",name="Product",blend="multiply")["channelId"]
    assert set(mask(alpha))=={32},set(mask(alpha))
    call("image.calculations",source=red,second=green,target="selection",blend="subtract",scale=2,offset=128)
    assert set(mask())=={160},set(mask())
    call("history.undo")
    call("select.rect",x=1,y=1,width=6,height=7)
    call("image.applyImage",layerId=layer,source=dict(channel=alpha,invert=True),target="layer",blend="normal")
    assert client.pixel(2,2)==bytes([223,223,223,255]),client.pixel(2,2)
    assert client.pixel(12,12)==original[:4]
    call("history.undo")
    assert client.projection()==original
    call("image.applyImage",source=red,target=alpha,blend="normal")
    assert mask(alpha)[33]==128 and mask(alpha)[0]==32
    call("history.undo")
    assert set(mask(alpha))=={32}
    call("mask.add",layerId=layer,init="white")
    call("image.applyImage",source=red,layerId=layer,target="mask",blend="normal")
    assert client.pixel(2,2)[3]==128,client.pixel(2,2)
    call("history.undo")
    assert client.projection()==original
    call("document.close")
    call("document.create",width=18,height=16,background="white")
    layer=client.state["layers"][0]["id"]
    dst=client.state
    client.state={}
    call("document.create",width=18,height=16,background="white")
    call("layer.fill",layerId=client.state["layers"][0]["id"],colorHex="#2255aa")
    src=client.state
    client.state=dst
    external={k:src[k] for k in ("document","incarnation","revision")}
    call("image.applyImage",target="layer",layerId=layer,source=dict(external,channel="rgb"),blend="normal")
    assert client.pixel(3,4)==bytes([34,85,170,255])
    call("history.undo")
    call("image.applyImage",target="layer",layerId=layer,source=dict(external,revision=0,channel="blue"),blend="normal",error="STALE_REVISION")
    assert client.pixel(3,4)==bytes([255,255,255,255])
    call("document.close")
    client.state=src
    call("document.close")


def check_linked_design(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=100,height=80,background="white")["snapshot"]["layers"][0]["id"]
    def rect(x):
        return [{"x":i,"y":j} for i,j in [(x,0),(x+30,0),(x+30,80),(x,80)]]
    path=call("path.create",name="Frame",points=rect(0),closed=True)["pathId"]
    assert len(call("path.geometry",pathId=path)["points"])==4
    call("path.vectorMask",action="link",pathId=path,layerId=base)
    assert client.projection()[3]==255 and client.projection()[203]==0
    call("path.edit",pathId=path,points=rect(40),closed=True)
    assert client.projection()[3]==0 and client.projection()[203]==255
    call("history.undo")
    assert client.projection()[3]==255
    call("path.delete",pathId=path,error="INVALID_TARGET")
    cid=call("document.layerComp",action="create",name="Visible")["compId"]
    call("layer.setVisibility",layerId=base,visible=False)
    dest=Path(td)/"comp.png"
    call("document.exportComp",compId=cid,destPath=str(dest),format="png")
    assert dest.stat().st_size and not client.state["layers"][0]["visible"]
    call("document.exportComp",compId=cid,destPath=str(dest),format="png",error="INVALID_ARGUMENT")
    previous=client.state
    call("document.importImage",path=str(dest))
    assert client.projection()[3]==255 and client.projection()[203]==0
    call("document.close")
    client.state=previous
    one=call("text.create",content="One",fontSize=16,colorHex="#223344")["layerId"]
    sid=call("text.style",action="create",kind="paragraph",layerId=one,name="Heading")["styleId"]
    two=call("text.create",content="Two",fontSize=12)["layerId"]
    call("text.style",action="apply",styleId=sid,layerId=two)
    assert client.state["typeStyles"][0]["linkedCount"]==2
    call("text.update",layerId=one,fontSize=20)
    call("text.style",action="update",styleId=sid,layerId=one)
    def info(lid):
        return next(l for l in client.state["layers"] if l["id"]==lid)
    assert info(two)["text"]["content"]=="Two" and info(two)["text"]["fontSize"]==20
    call("history.undo")
    assert info(two)["text"]["fontSize"]==16
    stack=[dict(operation="gegl:gaussian-blur",properties={"stdDevX":2,"stdDevY":2},opacity=0.6),dict(operation="gegl:invert-gamma",properties={},visible=False)]
    call("filter.applyStack",layerId=base,filters=[dict(operation="unsupported")]+stack,error="INVALID_ARGUMENT")
    call("filter.applyStack",layerId=base,filters=stack)
    assert [f["operation"] for f in info(base)["filters"]]==[f["operation"] for f in stack]
    assert not info(base)["filters"][1]["visible"] and abs(info(base)["filters"][0]["opacity"]-.6)<.01
    call("history.undo")
    assert not info(base)["filters"]
    call("layer.setVisibility",layerId=base,visible=True)
    call("image.plates",mode="spot",name="Copper",colorHex="#db8741")
    config=dict(font="Sans",fontSize=13,content="XCF",colorHex="#008060",letterSpacing=0,baseline=0,kerning=True,ligatures=True)
    call("text.onPath",config=config,pathId=path)
    project=str(Path(td)/"design.xcf")
    call("document.save",destPath=project)
    call("document.close")
    call("document.open",path=project)
    assert client.state["typeStyles"][0]["linkedCount"]==2
    assert client.state["alphaChannels"][0]["plate"]["mode"]=="spot"
    linked=next(l for l in client.state["layers"] if l.get("vectorMask"))
    type_layer=next(l for l in client.state["layers"] if l.get("pathType"))
    assert linked["vectorPathId"]==type_layer["typePathId"]==client.state["paths"][0]["id"]
    call("path.edit",pathId=linked["vectorPathId"],points=rect(40),closed=True)
    call("path.vectorMask",action="unlink",layerId=linked["id"])
    assert info(linked["id"])["hasMask"] and not info(linked["id"]).get("vectorMask")
    call("document.close")


def check_rgb_paint(client: Client) -> None:
    call = client.call
    base=call("document.create",width=40,height=40,background="#335577")["snapshot"]["layers"][0]["id"]
    args=dict(tool="brush",layerId=base,component="layer",brushSize=10,hardness=1,colorHex="#ffffff",pressureToOpacity=False,coords=dict(x=20,y=20,pressure=1))
    orig=client.pixel(20,20)
    for i,ch in enumerate(["red","green","blue"]):
        sid=call("paint.begin",**args,rgbChannel=ch)["strokeId"]
        call("paint.commit",strokeId=sid)
        pix=client.pixel(20,20)
        assert pix[i]==255 and all(pix[j]==orig[j] for j in range(4) if i!=j)
        call("history.undo")
        assert client.pixel(20,20)==orig
    call("paint.begin", **args, rgbChannel="alpha", error="INVALID_ARGUMENT")
    sid=call("paint.begin", **dict(args,tool="pencil"), rgbChannel="red")["strokeId"]
    call("paint.cancel",strokeId=sid)
    assert client.pixel(20,20)==orig
    sid=call("paint.begin", **args)["strokeId"]
    call("paint.commit",strokeId=sid)
    assert client.pixel(20,20)==bytes([255,255,255,255])
    call("document.close")

    base = call("document.create", width=40, height=40, background="transparent")["snapshot"]["layers"][0]["id"]
    args["layerId"] = base
    sid = call("paint.begin", **dict(args, colorHex="#000000"), opacity=0.5)["strokeId"]
    call("paint.commit", strokeId=sid)
    before = client.pixel(20, 20)
    sid = call("paint.begin", **args, rgbChannel="red")["strokeId"]
    call("paint.commit", strokeId=sid)
    after = client.pixel(20, 20)
    assert 0 < before[3] < 255 and after[0] > before[0] and after[1:] == before[1:]
    call("document.close")


def check_mixer_brush(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=100,height=80,background="#000000")["snapshot"]["layers"][0]["id"]
    tip=call("paint.captureTip")
    assert tip["width"]==100 and set(base64.b64decode(tip["mask"]))=={255}
    sid=call("paint.begin",tool="smudge",layerId=base,component="layer",brushSize=16,hardness=1,colorHex="#ff0000",flow=55,rate=70,pressureToOpacity=False,coords=dict(x=10,y=20,pressure=1))["strokeId"]
    call("paint.append",strokeId=sid,points=[dict(x=60,y=20,pressure=1,timeMs=400)])
    call("paint.commit",strokeId=sid)
    assert client.projection()[(20*100+35)*4]>0
    call("history.undo")
    assert client.projection()[(20*100+35)*4]==0
    sid=call("paint.begin",tool="smudge",layerId=base,component="layer",brushSize=8,hardness=1,colorHex="#ff0000",flow=100,loadLength=28,rate=0,pressureToOpacity=False,coords=dict(x=10,y=40,pressure=1))["strokeId"]
    call("paint.append",strokeId=sid,points=[dict(x=90,y=40,pressure=1,timeMs=500)])
    call("paint.commit",strokeId=sid)
    assert client.pixel(11,40)[0]>160 and client.pixel(76,40)[0]<10, (client.pixel(11,40),client.pixel(76,40))
    call("document.close")


def check_path_type_and_boards(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=260,height=180,background="transparent")["snapshot"]["layers"][0]["id"]
    path=call("path.create",name="Line",points=[dict(x=5,y=55),dict(x=250,y=55)])["pathId"]
    config=dict(font="Sans",fontSize=28,content="Live text",colorHex="#282828",letterSpacing=1,baseline=0,kerning=True,ligatures=True)
    layer=call("text.onPath",config=config,pathId=path)["layerId"]
    original=client.projection()
    assert any(original[3::4])
    call("path.edit",pathId=path,points=[dict(x=5,y=135),dict(x=250,y=135)])
    assert original!=client.projection()
    call("history.undo")
    assert client.projection()==original
    call("text.onPath",layerId=layer,pathId=path,config=dict(config,content="Edited"))
    assert original!=client.projection()
    call("layer.fill",layerId=base,colorHex="#008866")
    board=call("layer.artboard",name="Cover",layerId=base,x=15,y=20,width=75,height=100)["layerId"]
    group=next(l for l in client.state["layers"] if l["id"]==board)
    assert group["artboard"]==dict(x=15,y=20,width=75,height=100),group
    assert not client.projection()[3] and client.projection()[4*(30*260+20)+3]
    call("history.undo")
    assert client.projection()[3]
    call("document.close")


def check_ink_proof(client: Client) -> None:
    call = client.call
    call("document.create",width=40,height=30,background="#ff0000")
    uid=call("image.plates",mode="cmyk")["setId"]
    call("image.plates",mode="cmyk",setId=uid,inkLimit=90,error="INVALID_ARGUMENT")
    call("image.plates",mode="cmyk",setId=uid,inkLimit=150)
    assert client.pixel(10,10)[2]>0, client.pixel(10,10)
    call("history.undo")
    call("select.rect",x=4,y=4,width=10,height=10)
    call("image.plates",mode="spot",name="Black ink",colorHex="#000000",solidity=100)
    call("image.plates",mode="cmyk",setId=uid,overprint=True)
    assert client.pixel(7,7)[0]<10 and client.pixel(27,10)[0]>245
    call("history.undo")
    assert client.pixel(7,7)[0]>245
    call("document.close")


def check_process_plates(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=100,height=80,background="#ba3456")["snapshot"]["layers"][0]["id"]
    orig=client.projection()
    for mode in ("cmyk","lab","rgb"):
        uid=call("image.plates",mode=mode)["setId"]
        assert len([c for c in client.state["alphaChannels"] if c["plate"]["setId"]==uid])==(5 if mode=="cmyk" else 4)
        call("image.plates",mode=mode,setId=uid)
        pix=client.projection()
        assert max(abs(pix[i]-orig[i]) for i in range(4))<5,(mode,pix[:4],orig[:4])
        call("history.undo")
        call("history.undo")
    call("image.plates",mode="spot",name="Copper",colorHex="#cc7733")
    assert client.state["alphaChannels"][0]["plate"]["colorHex"]=="#cc7733"
    mix=[0,0,100,0,0,100,0,0,100,0,0,0]
    adj=call("layer.addAdjustment",kind="channel-mixer",values=mix,afterLayerId=base)["layerId"]
    assert client.projection()[:3]==bytes([86,52,186]),client.projection()[:4]
    call("layer.reviseMix",kind="channel-mixer",layerId=adj,values=[100,0,0,0,0,100,0,0,0,0,100,0])
    assert client.projection()==orig,client.projection()[:4]
    call("history.undo")
    assert client.projection()!=orig
    call("history.undo")
    call("layer.addAdjustment",kind="selective-color",values=[100]+[0]*35,relative=False,afterLayerId=base)
    assert client.projection()[0]<186
    call("document.close")


def check_smart_placement(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=100,height=80,background="#0066aa")["snapshot"]["layers"][0]["id"]
    layer=call("smart.convert",layerIds=[base])["layerId"]
    quad=[0.2,0,0.8,0,1,1,0,1]
    call("smart.resize",layerId=layer,width=100,height=80,quad=quad)
    assert client.state["layers"][0]["smartObject"]["quad"]==quad
    assert client.projection()[3]==0 and client.projection()[203]==255,client.projection()[:4]
    call("smart.resize",layerId=layer,width=100,height=80,quad=[0]*8,error="INVALID_ARGUMENT")
    call("history.undo")
    assert client.projection()[3]==255
    call("history.redo")
    obj=client.state["layers"][0]["smartObject"]
    path=str(Path(td)/"linked.png")
    call("document.exportImage",destPath=path,format="png")
    call("smart.link",objectId=obj["id"],version=obj["version"],path=path)
    new=client.state["layers"][0]["smartObject"]
    assert new["linkedFile"]==path and new["quad"]==quad and new["version"]!=obj["version"]
    original=client.projection()
    call("smart.link",objectId=new["id"],version=new["version"],embed=True)
    assert "linkedFile" not in client.state["layers"][0]["smartObject"] and client.projection()==original
    call("history.undo")
    assert client.state["layers"][0]["smartObject"]["linkedFile"]==path
    call("smart.link",objectId=obj["id"],version=obj["version"],path=path,error="STALE_REVISION")
    call("history.undo")
    assert "linkedFile" not in client.state["layers"][0]["smartObject"]
    call("layer.flip", layerId=layer, direction="vertical")
    assert client.state["layers"][0]["smartObject"]["quad"] == [0.2, 1, 0.8, 1, 1, 0, 0, 0]
    call("smart.resize", layerId=layer, width=100, height=80,
         quad=[0, 0, 1, 1, 1, 0, 0, 1], error="INVALID_ARGUMENT")
    call("document.close")


def check_divergent_smart_copies(client: Client, td: Path) -> None:
    """A project copied back after independent edits must still allow both saves."""
    call = client.call

    def recolor(item, color):
        parent = client.state
        meta = item["smartObject"]
        child = call("document.openSmart", layerId=item["id"])["snapshot"]
        call("layer.fill", layerId=child["layers"][0]["id"], colorHex=color)
        child = client.state
        client.state = parent
        result = call("smart.apply", objectId=meta["id"], version=meta["version"],
                      sourceDocument=child["document"], sourceRevision=child["revision"],
                      sourceIncarnation=child["incarnation"])
        parent = client.state
        client.state = child
        call("document.close")
        client.state = parent
        return result["instances"]

    base = call("document.create", width=48, height=32, background="white")["snapshot"]["layers"][0]
    call("smart.convert", layerIds=[base["id"]])
    original = client.state
    original_meta = original["layers"][0]["smartObject"]
    branch = call("document.duplicate")["snapshot"]
    assert recolor(branch["layers"][0], "#ff0000") == 1
    first = client.state["layers"][0]["id"]
    second = call("layer.duplicate", layerId=first)["layerId"]
    group = call("layer.create", kind="group", name="New design")["layerId"]
    call("layer.reorder", layerId=second, parentId=group, position=0)
    branch = client.state
    client.state = original
    call("layer.copyFromDocument", sourceDocument=branch["document"], sourceIncarnation=branch["incarnation"],
         sourceRevision=branch["revision"], layerIds=[group, first])
    copied = client.state
    client.state = branch
    call("document.close")
    client.state = copied
    new_id = copied["layers"][0]["children"][0]["smartObject"]["id"]
    assert new_id != original_meta["id"] and copied["layers"][1]["smartObject"]["id"] == new_id
    assert copied["layers"][2]["smartObject"] == original_meta
    call("history.undo")
    assert client.state["layers"] == original["layers"]
    call("history.redo")
    assert client.state["layers"] == copied["layers"]
    assert recolor(client.state["layers"][1], "#0000ff") == 2
    assert client.state["layers"][2]["smartObject"] == original_meta
    assert client.projection()[:4] == bytes.fromhex("0000ffff")

    # Recreate the old on-disk collision by replacing only the two instance IDs.
    path = td / "divergent-sources.xcf"
    call("document.save", destPath=str(path))
    call("document.close")
    saved = path.read_bytes()
    assert saved.count(new_id.encode()) == 2
    path.write_bytes(saved.replace(new_id.encode(), original_meta["id"].encode()))
    state = call("document.open", path=str(path))["snapshot"]
    assert not state["dirty"] and not state["history"]["canUndo"]
    assert recolor(state["layers"][2], "#00ff00") == 1
    assert recolor(client.state["layers"][1], "#ff00ff") == 2
    call("document.close")


def check_preview_masks(client: Client, td: Path) -> None:
    """Preview pixels stay locked while their own layer masks remain editable."""
    call = client.call
    call("document.create", width=40, height=32, background="white")
    base = client.state["layers"][0]["id"]
    smart = call("smart.convert", layerIds=[base])["layerId"]
    call("mask.add", layerId=smart, init="white")
    call("layer.fill", layerId=smart, component="mask", colorHex="#000000")
    assert client.pixel(4, 4)[3] == 0
    call("mask.properties", layerId=smart, density=60, feather=0)
    assert client.pixel(4, 4)[3] == 102
    solid = dict(kind="solid", color="#116633", color2="#ffffff", style="linear",
                 angle=0, scale=100, pattern="checker")
    fill = call("layer.fillSource", action="create", config=solid)["layerId"]
    call("mask.transfer", sourceLayerId=smart, layerId=fill, move=False, replace=False)
    call("mask.properties", layerId=fill, density=100, feather=0)
    assert client.pixel(4, 4)[3] == 102
    for layer in [smart, fill]:
        before = client.state
        call("mask.delete", layerId=layer, apply=True, error="TARGET_LOCKED")
        call("layer.fill", layerId=layer, colorHex="#000000", error="TARGET_LOCKED")
        assert call("document.snapshot")["snapshot"] == before
    call("layer.setLockContent", layerId=smart, component="mask", locked=True)
    transfer = dict(sourceLayerId=fill, layerId=smart, move=True, replace=True)
    call("mask.transfer", **transfer, error="INVALID_TARGET")
    call("layer.setLockContent", layerId=smart, component="mask", locked=False)
    call("mask.transfer", **transfer)
    assert not client.state["layers"][0]["hasMask"]
    call("history.undo")
    path = str(td / "preview-masks.xcf")
    call("document.save", destPath=path)
    call("document.close")
    parent = call("document.open", path=path)["snapshot"]
    obj = parent["layers"][1]
    meta = obj["smartObject"]
    source = call("document.openSmart", layerId=obj["id"])["snapshot"]
    call("layer.fill", layerId=source["layers"][0]["id"], colorHex="#0022ff")
    call("mask.add", layerId=source["layers"][0]["id"], init="white")
    call("mask.setShow", layerId=source["layers"][0]["id"], show=True)
    assert client.pixel(4, 4) == bytes([255, 255, 255, 255])
    child = client.state
    client.state = parent
    call("smart.apply", objectId=meta["id"], version=meta["version"], sourceDocument=child["document"],
         sourceRevision=child["revision"], sourceIncarnation=child["incarnation"])
    assert client.pixel(4, 4) == bytes([0, 34, 255, 102])
    call("history.undo")
    assert client.pixel(4, 4) == bytes([255, 255, 255, 102])
    call("document.close")
    client.state = child
    assert call("document.snapshot")["snapshot"]["layers"][0]["showMask"]
    assert client.pixel(4, 4) == bytes([255, 255, 255, 255])
    call("document.close")


def check_smart_orientation(client: Client, td: Path) -> None:
    """Turns survive source updates, including a mirrored, scaled instance in a group."""
    call = client.call
    call("document.create", width=75, height=50, background="white")
    base = client.state["layers"][0]["id"]
    stroke = call("paint.begin", layerId=base, component="layer", tool="brush",
                  colorHex="#ff0000", brushSize=15, hardness=1, pressureToOpacity=False,
                  coords=dict(x=11, y=10, pressure=1))["strokeId"]
    call("paint.commit", strokeId=stroke)
    layer = call("smart.convert", layerIds=[base])["layerId"]
    copy = call("layer.duplicate", layerId=layer)["layerId"]
    group = call("layer.create", kind="group", name="Shared artwork")["layerId"]
    call("layer.reorder", layerId=copy, parentId=group, position=0)
    size = dict(layerId=copy, width=36, height=21, offsetX=35, offsetY=21)
    call("smart.resize", **size)
    call("layer.setLockContent", layerId=group, component="layer", locked=True)
    call("layer.flip", layerId=copy, direction="horizontal", error="TARGET_LOCKED")
    call("smart.resize", layerId=copy, width=30, height=20, error="TARGET_LOCKED")
    call("layer.setLockContent", layerId=group, component="layer", locked=False)
    call("layer.properties", layerId=copy, property="position", locked=True)
    call("layer.rotate90", layerId=group, direction="cw", error="TARGET_LOCKED")
    call("layer.properties", layerId=copy, property="position", locked=False)
    initial = client.projection()
    call("layer.flip", layerId=group, direction="horizontal")
    mirrored = client.projection()
    assert mirrored != initial
    call("history.undo")
    before = client.state
    assert client.projection() == initial
    for args in ({}, {"quad": [0, 0, 1, 0, 1, 1, 0, 1]}):
        call("smart.resize", **size, **args)
        assert client.state == before
    call("history.redo")
    assert client.projection() == mirrored
    call("image.rotate90", direction="cw")
    turned = client.projection()
    call("history.undo")
    assert client.projection() == mirrored
    call("history.redo")
    path = str(td / "turned-objects.xcf")
    call("document.save", destPath=path)
    call("document.close")
    parent = call("document.open", path=path)["snapshot"]
    a = parent["layers"][0]["children"][0]
    b = parent["layers"][1]
    assert a["smartObject"]["quad"] == [1, 1, 1, 0, 0, 0, 0, 1]
    assert b["smartObject"]["quad"] == [1, 0, 1, 1, 0, 1, 0, 0]
    assert client.projection() == turned
    child = call("document.openSmart", layerId=a["id"])["snapshot"]
    client.state = parent
    meta = a["smartObject"]
    result = call("smart.apply", objectId=meta["id"], version=meta["version"],
                  sourceDocument=child["document"], sourceRevision=child["revision"],
                  sourceIncarnation=child["incarnation"])
    assert result["instances"] == 2
    assert client.projection() == turned
    call("document.close")
    client.state = child
    call("document.close")



def check_plate_paint(client: Client) -> None:
    call = client.call
    layer=call("document.create",width=96,height=72,background="#bf7755")["snapshot"]["layers"][0]["id"]
    uid=call("image.plates",mode="rgb")["setId"]
    red=client.state["alphaChannels"][0]["id"]
    stroke=call("paint.begin",layerId=layer,tool="brush",maskTarget=red,component="layer",brushSize=22,hardness=1,colorHex="#000000",pressureToOpacity=False,coords=dict(x=10,y=10,pressure=1))["strokeId"]
    call("paint.commit",strokeId=stroke)
    call("image.plates",mode="rgb",setId=uid)
    assert client.sample(10,10)["srgb8"]==[0,119,85,255],client.sample(10,10)["srgb8"]
    assert client.sample(50,50)["srgb8"]==[191,119,85,255]
    call("document.close")
    if Path("/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc").is_file():
        base=call("document.create",width=96,height=72,background="#bf7755")["snapshot"]["layers"][0]["id"]
        call("image.colorProfile",action="softProof",preset="cmyk",intent="relative",bpc=True)
        uid=call("image.plates",mode="cmyk")["setId"]
        assert client.state["alphaChannels"][0]["plate"]["profile"]
        call("image.plates",mode="cmyk",setId=uid)
        assert max(abs(c-v) for c,v in zip(client.sample(10,10)["srgb8"],[191,119,85,255])) < 8
        call("document.close")


def check_web_regions(client: Client, td: Path) -> None:
    call = client.call
    base = call("document.create", width=50, height=42, background="white")["snapshot"]["layers"][0]["id"]
    call("layer.fill", layerId=base, colorHex="#3388aa")
    rect = dict(x=4, y=3, width=22, height=20)
    board = call("layer.artboard", layerId=base, name="Backdrop", **rect)["layerId"]
    cover = call("layer.create", name="Overlay", position=0)["layerId"]
    call("layer.fill", layerId=cover, colorHex="#ff0000")
    region = dict(rect, format="png", quality=90)
    slices = [dict(region, id="hero", name="Hero")]
    call("document.slices", slices=[dict(slices[0], width=51)], error="INVALID_ARGUMENT")
    call("document.slices", slices=slices)
    assert client.state["webSlices"] == slices
    call("history.undo")
    assert not client.state["webSlices"]
    call("history.redo")
    original = client.projection()
    assert client.pixel(8,8) == bytes([255,0,0,255])
    out = str(td / "board.png")
    call("document.exportRegion", layerId=board, destPath=out, **region)
    call("document.exportRegion", layerId=board, destPath=out, **region, error="INVALID_ARGUMENT")
    for fmt in ("jpeg","webp"):
        call("document.exportRegion", destPath=str(td / ("slice."+fmt)), **dict(region,format=fmt))
    assert original == client.projection()
    project = str(td / "web.xcf")
    call("document.save", destPath=project)
    call("document.close")
    call("document.open", path=project)
    assert client.state["webSlices"] == slices
    call("document.close")
    call("document.importImage", path=out)
    assert (client.state["width"], client.state["height"]) == (22,20)
    assert client.pixel(8,8) == bytes([51,136,170,255])
    call("document.close")


def check_saved_warp_rig(client: Client, td: Path) -> None:
    call=client.call
    source=call("document.create", width=24, height=16, background="white")["snapshot"]["layers"][0]["id"]
    raw=td/"warp.rgba"
    raw.write_bytes(bytes([42,64,32,255])*(24*16))
    pins=[dict(x=5,y=4,toX=8,toY=6,angle=30),dict(x=18,y=14,toX=18,toY=14)]
    call("layer.pastePng", path=str(raw), width=24,height=16,raw=True,bitDepth=8,
         name="Warp",warpRig=dict(sourceId=source,pins=pins,stiffness=1.5))
    path=str(td/"warp.xcf")
    call("document.save",destPath=path)
    call("document.close")
    call("document.open",path=path)
    layers=client.state["layers"]
    rig=layers[0]["warpRig"]
    assert rig["pins"]==pins and rig["sourceId"]==layers[1]["id"] and rig["stiffness"]==1.5
    call("document.close")


def check_dynamic_tips(client: Client) -> None:
    call=client.call
    layer=call("document.create",width=160,height=96,background="transparent")["snapshot"]["layers"][0]
    tip=base64.b64encode(bytes([255])*256).decode()
    texture=dict(width=2,height=1,mask=base64.b64encode(bytes([255,0])).decode(),repeat=2,motion=0.5,depth=1,fixed=True)
    preset=dict(sampled=True,width=16,height=16,mask=tip,spacing=0.1,angle=0,roundness=100,scatter=0,pressureSize=False,sizeJitter=0,opacityJitter=0)
    args=dict(layerId=layer["id"],tool="brush",component="layer",colorHex="#ee0000",brushSize=32,hardness=1,opacity=1,pressureToOpacity=False,coords=dict(x=24,y=40,pressure=1))
    call("paint.begin",**args,brushPreset=dict(preset,texture=dict(texture,width=4)),error="INVALID_ARGUMENT")
    for fixed in [True,False]:
        sid=call("paint.begin",**args,brushPreset=dict(preset,texture=dict(texture,fixed=fixed)))["strokeId"]
        call("paint.append",strokeId=sid,points=[dict(x=134,y=40,pressure=1,timeMs=300)])
        call("paint.commit",strokeId=sid)
        row=client.projection()[160*40*4+3:160*41*4:4]
        if fixed:
            assert row[32:80:4] == bytes([255,255,0,0]*3)
        else:
            assert sum(row[32:80]) > 40*255
        call("history.undo")
    call("document.close")


def check_artboard_parent_lock(client: Client) -> None:
    call = client.call
    call("document.create", width=100, height=100,background="white")
    board=call("layer.artboard",name="Ink",x=1,y=1,width=90,height=80)["layerId"]
    call("layer.setLockContent",layerId=board,component="layer",locked=True)
    solid=dict(kind="solid",color="#116633",color2="#ffffff",style="linear",angle=0,scale=100,pattern="checker")
    call("layer.fillSource",action="create",parentId=board,position=0,config=solid,error="LOCKED")
    call("layer.setLockContent",layerId=board,component="layer",locked=False)
    fill=call("layer.fillSource",action="create",parentId=board,position=0,config=solid)["layerId"]
    assert client.state["layers"][0]["children"][0]["id"]==fill
    call("document.close")


def check_emoji_layout(client: Client, td: Path) -> None:
    call = client.call
    for cluster in ["✈️", "🧑‍🎨", "👍🏽", "🇵🇹", "1️⃣"]:
        call("document.create", width=240, height=100, background="transparent")
        text = "A" + cluster + "Z"
        after = 1 + len(cluster)
        last = dict(start=after, end=after + 1, colorHex="#009944", underline=True)
        full = [dict(start=1, end=after, fontSize=32, bold=True), last]
        split = [dict(start=1, end=2, fontSize=32, bold=True),
                 dict(start=2, end=after, fontSize=18, italic=True), last]
        layer = call("text.create", x=4, y=5, content=text, fontSize=27, styleRuns=full)["layerId"]
        original = client.projection()
        call("text.update", layerId=layer, content=text, styleRuns=split)
        assert client.projection() == original, cluster
        call("history.undo")
        assert client.state["layers"][0]["text"]["styleRuns"] == full
        call("history.redo")
        path = str(td / "emoji.xcf")
        call("document.save", destPath=path)
        call("document.close")
        call("document.open", path=path)
        info = client.state["layers"][0]["text"]
        assert info["content"] == text and info["styleRuns"] == split
        assert client.projection() == original
        call("document.close")


def check_inline_type(client: Client, td: Path) -> None:
    call = client.call
    call("document.create",width=300,height=180,background="white")
    content="Aé🌤 & Blue"
    style=[dict(start=0,end=2,bold=True,italic=True,colorHex="#bc1122"),dict(start=6,end=10,fontSize=29,underline=True,strike=True,font="Sans")]
    id=call("text.create",content=content,fontSize=21,colorHex="#007799",styleRuns=style)["layerId"]
    def info():
        return client.state["layers"][0]["text"]
    assert info()["styleRuns"]==style and info()["content"]==content
    call("text.update",layerId=id,content=content,styleRuns=style[::-1],error="INVALID_ARGUMENT")
    call("text.update",layerId=id,content=content,styleRuns=[])
    assert not info()["hasMarkup"] and info()["content"]==content
    call("history.undo")
    assert info()["styleRuns"]==style
    project=str(Path(td)/"inline.xcf")
    call("document.save",destPath=project)
    call("document.close")
    call("document.open",path=project)
    assert info()["styleRuns"]==style and info()["content"]==content
    layer = client.state["layers"][0]["id"]
    call("text.update", layerId=layer, letterSpacing=1.25, clearMarkup=False)
    assert info()["styleRuns"] == style
    call("text.update", layerId=layer, content="Aé!🌤 & Blue", clearMarkup=False)
    assert info()["styleRuns"] == [dict(style[0], end=3), dict(style[1], start=7, end=11)]
    call("history.undo")
    before = client.state
    call("text.update", layerId=layer, content=content, clearMarkup=False)
    assert client.state == before
    call("history.redo")
    call("text.update", layerId=layer, styleRuns=[])
    assert not info()["hasMarkup"] and info()["content"] == "Aé!🌤 & Blue"
    call("text.replace", edits=[
        dict(layerId=layer, content="Old title", styleRuns=[dict(start=0, end=3, italic=True)]),
        dict(layerId=layer, content="<New> title", clearMarkup=False),
    ])
    assert info()["styleRuns"] == [dict(start=0, end=5, italic=True)]
    call("history.undo")
    assert info()["content"] == "Aé!🌤 & Blue" and not info()["hasMarkup"]
    call("document.close")


def check_stylus(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=100,height=100,background="transparent")["snapshot"]["layers"][0]["id"]
    preset=dict(sampled=False,spacing=.2,angle=0,roundness=20,scatter=0,sizeJitter=0,opacityJitter=0,pressureSize=False)
    def dab(transfer,tx=0,ty=0):
        args=dict(tool="brush",layerId=base,component="layer",brushSize=40,hardness=1,colorHex="#ffffff",pressureToOpacity=True,coords=dict(x=50,y=50,pressure=.5,xtilt=tx,ytilt=ty),brushPreset=dict(preset,transfer=transfer))
        sid=call("paint.begin",**args)["strokeId"]
        call("paint.commit",strokeId=sid)
        pixels=client.projection()[3::4]
        call("history.undo")
        return pixels
    a=dab(dict(opacityMid=10))
    b=dab(dict(opacityMid=90))
    c=dab(dict(tiltAngle=True),0.8,0)
    d=dab(dict(tiltAngle=True),0,0.8)
    e=dab(dict(tiltSize=True),0,0.8)
    assert max(a)<max(b) and c!=d and sum(e)<sum(c)
    call("document.close")


def check_recipe_history(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=72,height=42,background="#997753")["snapshot"]["layers"][0]["id"]
    old=client.projection()
    call("filter.applyStack",layerId=base,filters=[dict(operation="gegl:color-temperature",
         properties={"originalTemperature":6500,"intendedTemperature":7500})])
    warm=client.projection()
    assert warm[0]>old[0] and warm[2]<old[2]
    call("history.undo")
    filters=[dict(operation=op,properties=v) for op,v in [
      ("gegl:unsharp-mask", {"stdDev":2,"scale":0.8,"threshold":0}),
      ("gegl:color-temperature",{"originalTemperature":6500,"intendedTemperature":7500}),
      ("gegl:exposure",{"exposure":0.45}),
      ("gegl:saturation",{"scale":1.25}),
      ("gegl:shadows-highlights",{"shadows":20,"highlights":0}),
      ("gegl:brightness-contrast",{"contrast":1.25})]]
    call("filter.applyStack",layerId=base,filters=filters)
    result=client.projection()
    assert result!=old and len(client.state["layers"][0]["filters"])==6
    call("history.undo")
    assert client.projection()==old
    call("history.redo")
    assert client.projection()==result
    assert [f["operation"] for f in client.state["layers"][0]["filters"]]==[f["operation"] for f in filters]
    project=str(Path(td)/"grade.xcf")
    call('document.saveCopy',destPath=project)
    call("document.close")
    reopen=call('document.open',path=project,asCopy=True)["snapshot"]
    assert not reopen["path"] and reopen["dirty"]
    assert len(reopen["layers"][0]["filters"])==6
    call("document.close")


def check_selection_coverage(client: Client, td: Path) -> None:
    call = client.call
    base=call('document.create',width=30,height=16,background='white')['snapshot']['layers'][0]['id']
    layer=call('layer.duplicate',layerId=base,dx=-5,dy=3)['layerId']
    p=Path(td)/"sel.gray"
    call('select.rect',x=2,y=4,width=7,height=4)
    rev=client.state['revision']
    call('layer.exportPng',layerId=layer,raw=True,selection=True,path=str(p))
    px=p.read_bytes()
    assert len(px)==480 and sum(px)==7*4*255,(len(px),sum(px))
    assert px[1*30+7]==255 and px[1*30+6]==0 and px[5*30+7]==0
    assert client.state['revision']==rev
    call('select.clear')
    call('layer.exportPng',layerId=layer,raw=True,selection=True,path=str(p),error="INVALID_TARGET")
    call('document.close')


def check_compound_mask(client: Client, td: Path) -> None:
    call = client.call
    base=call("document.create",width=60,height=60,background="#ff0000")["snapshot"]["layers"][0]["id"]
    def rect(left,right):
        return [dict(x=left,y=4),dict(x=right,y=4),dict(x=right,y=50),dict(x=left,y=50)]
    first=call("path.create",name="Outer",closed=True,points=rect(4,50))["pathId"]
    second=call("path.create",name="Cutout",closed=True,points=rect(10,18))["pathId"]
    call("path.vectorMask",action="link",layerId=base,pathId=first)
    call("path.vectorMask",action="combine",operation="subtract",layerId=base,pathId=second)
    assert client.pixel(14,20)[3]==0 and client.pixel(30,20)[3]==255
    call("path.edit",pathId=second,points=rect(22,38),closed=True)
    assert client.pixel(14,20)[3]==255 and client.pixel(30,20)[3]==0
    call("history.undo")
    assert client.pixel(14,20)[3]==0 and client.pixel(30,20)[3]==255
    project=str(Path(td)/"shapes.xcf")
    call("document.save",destPath=project)
    call("document.close")
    call("document.open",path=project)
    layer=client.state["layers"][0]
    assert layer["vectorParts"][0]["op"]=="subtract"
    call("path.vectorMask",action="unlink",layerId=layer["id"])
    call("path.vectorMask",action="wrap",layerId=layer["id"],pathId=layer["vectorPathId"])
    group=client.state["layers"][0]
    assert group["vectorMask"] and group["children"][0]["hasMask"]
    call("history.undo")
    assert client.state["layers"][0]["id"]==layer["id"]
    call("document.close")


def check_masked_stack_copy(client: Client) -> None:
    call = client.call
    base=call("document.create",width=64,height=48,background="white")["snapshot"]["layers"][0]["id"]
    target=call("layer.create",name="Copy",position=0)["layerId"]
    call("layer.fill",layerId=target,colorHex="#ffffff")
    call("select.rect",x=8,y=8,width=20,height=28)
    call("filter.mask",layerId=base,action="selection")
    call("select.clear")
    args=dict(layerId=target,filters=[dict(operation="gegl:invert-gamma",properties={})],maskFromLayer=base)
    call("filter.applyStack",**args)
    top=client.state["layers"][0]
    assert len(top["filters"])==1 and top["hasFilterMask"],top
    assert client.pixel(10,10)[0]<10 and client.pixel(52,10)[0]>240,(client.pixel(10,10),client.pixel(52,10))
    call("history.undo")
    assert not client.state["layers"][0].get("hasFilterMask") and not client.state["layers"][0]["filters"]
    call("document.close")


def check_production_tools(client: Client, td: Path) -> None:
    check_masked_stack_copy(client)
    check_selection_coverage(client, td)
    check_recipe_history(client, td)
    check_compound_mask(client, td)
    check_stylus(client, td)
    check_inline_type(client, td)
    check_emoji_layout(client, td)
    check_artboard_parent_lock(client)
    check_dynamic_tips(client)
    check_rgb_paint(client)
    check_saved_warp_rig(client, td)
    from test_workday_slices import check_workday_slices
    from test_workday_patch import check_workday_patch
    check_web_regions(client, td)
    check_workday_slices(client, td)
    check_workday_patch(client, td)
    check_linked_design(client, td)
    check_mixer_brush(client, td)
    check_path_type_and_boards(client, td)
    check_process_plates(client, td)
    check_ink_proof(client)
    check_plate_paint(client)
    check_smart_placement(client, td)
    check_smart_orientation(client, td)
    check_divergent_smart_copies(client, td)


def check_layer_comps(client: Client, td: Path) -> None:
    call = client.call
    call("document.create",width=24,height=20,background="white")
    temporary = call("layer.create", name="Temporary")["layerId"]
    call("layer.delete", layerId=temporary)
    layer=call("layer.create",name="Icon",position=0)["layerId"]
    call("layer.fill",layerId=layer,colorHex="#ffa900")
    cid=call("document.layerComp",action="create",name="Original")["compId"]
    assert client.state["layerComps"][0]["id"]==cid
    call("layer.translate",layerId=layer,dx=5,dy=2)
    call("layer.rename",layerId=layer,name="Renamed")
    call("layer.setVisibility",layerId=layer,visible=False)
    call("layer.setMode",layerId=layer,mode="multiply")
    g=call("opacity.begin",layerId=layer)["gestureId"]
    call("opacity.update",gestureId=g,opacity=0.55)
    call("opacity.commit",gestureId=g)
    sid=call("document.layerComp",action="create",name="Hide",appearance=False,position=False)["compId"]
    # A hole in the original tattoo sequence must not break a duplicated comp.
    snapshot = call("document.historySnapshot", action="create", name="Variants")["snapshotId"]
    original = client.state
    for options in ({}, {"snapshotId": snapshot}):
        call("document.duplicate", **options)
        result = call("document.layerComp", action="apply", compId=cid)
        assert result["missingLayers"] == 0 and client.state["layers"][0]["offsetX"] == 0
        assert client.state["layers"][0]["visible"]
        call("document.close")
        client.state = original
    project=str(td / "comps.xcf")
    call("document.save",destPath=project)
    call("document.close")
    call("document.open",path=project)
    assert len(client.state["layerComps"])==2
    call("document.layerComp",action="apply",compId=cid)
    l=client.state["layers"][0]
    assert (l["offsetX"],l["visible"],l["mode"],l["opacity"],l["name"])==(0,True,"normal",1,"Renamed"),l
    call("history.undo")
    l=client.state["layers"][0]
    assert l["offsetX"]==5 and not l["visible"] and l["mode"]=="multiply" and abs(l["opacity"]-0.55)<0.002,l
    call("history.redo")
    call("document.layerComp",action="apply",compId=sid)
    l=client.state["layers"][0]
    assert not l["visible"] and l["offsetX"]==0 and l["mode"]=="normal"
    call("document.layerComp",action="delete",compId=cid)
    assert len(client.state["layerComps"])==1
    call("history.undo")
    assert len(client.state["layerComps"])==2
    call("document.close")


def check_comp_history_and_canvas(client: Client, td: Path) -> None:
    call = client.call
    call("document.create", width=100, height=80, background="transparent")
    layer = call("layer.create", name="Title", fill="white")["layerId"]
    gesture = call("opacity.begin", layerId=layer)["gestureId"]
    call("opacity.update", gestureId=gesture, opacity=0.55)
    call("opacity.commit", gestureId=gesture)
    call("layer.translate", layerId=layer, dx=10, dy=8)
    left = call("document.layerComp", action="create", name="Left")["compId"]
    visibility = call("document.layerComp", action="create", name="Show",
                      position=False, appearance=False)["compId"]
    call("layer.translate", layerId=layer, dx=20, dy=0)
    right = call("document.layerComp", action="create", name="Right")["compId"]
    call("image.rotate90", direction="cw")
    turned = client.projection()
    call("history.undo")
    before = client.state
    for comp, action, args in ((right, "apply", {}), (right, "update", {}),
                               (right, "rename", {"name": "Right"}), (visibility, "update", {})):
        response = call("document.layerComp", action=action, compId=comp, **args)
        assert response["compId"] == comp and client.state == before
    call("history.redo")
    assert client.projection() == turned
    call("image.scale", width=160, height=200)
    call("image.crop", x=5, y=6, width=142, height=180, deletePixels=False)
    call("image.resizeCanvas", width=166, height=197, offsetX=9, offsetY=8)
    saved = str(td / "layouts.xcf")
    call("document.save", destPath=saved)
    call("document.close")
    call("document.open", path=saved)
    before = client.state
    call("document.layerComp", action="apply", compId=right)
    call("document.layerComp", action="update", compId=right)
    assert client.state == before and not before["dirty"]
    assert before["layers"][0]["offsetY"] == 62
    call("document.layerComp", action="apply", compId=left)
    assert client.state["layers"][0]["offsetY"] == 22
    assert client.state["history"]["undoDepth"] == 1
    call("history.undo")
    assert client.state["layers"][0]["offsetY"] == 62
    call("layer.delete", layerId=before["layers"][0]["id"])
    before = client.state
    result = call("document.layerComp", action="apply", compId=left)
    assert result["missingLayers"] == 1 and client.state == before
    call("document.close")


def check_fill_transforms(client: Client, td: Path) -> None:
    call = client.call
    for kind, command, transform in (
        ("gradient", "image.flip", dict(direction="horizontal")),
        ("pattern", "layer.rotate90", dict(direction="cw")),
        ("pattern", "image.scale", dict(width=87, height=32, interpolation="linear")),
    ):
        call("document.create", width=56, height=41, background="transparent")
        config = dict(kind=kind, color="#770099", color2="#f07332", style="linear",
                      angle=24, scale=100, pattern="stripes")
        layer = call("layer.fillSource", action="create", config=config)["layerId"]
        if command.startswith("layer."):
            transform["layerId"] = layer
        # A color change before and after a transform must put identical
        # pixels on the canvas, even after reopening the project.
        call("layer.fillSource", action="edit", layerId=layer, config=dict(config, color="#aa1199"))
        call(command, **transform)
        expected = client.projection()
        call("history.undo")
        call("history.undo")
        call(command, **transform)
        original = client.projection()
        path = str(td / "turned-fill.xcf")
        call("document.save", destPath=path)
        call("document.close")
        call("document.open", path=path)
        info = client.state["layers"][0]
        current = info["fillSource"]
        assert "placement" not in current
        if kind == "gradient":
            assert current["angle"] == 156
        call("layer.fillSource", action="edit", layerId=info["id"], config=dict(current, color="#aa1199"))
        assert client.projection() == expected
        call("history.undo")
        before = client.state
        call("layer.fillSource", action="edit", layerId=info["id"], config=current)
        assert client.state == before and client.projection() == original
        call("history.redo")
        assert client.projection() == expected
        if kind == "gradient":
            call("layer.fillSource", action="edit", layerId=info["id"], config=dict(current, angle=90))
            assert client.state["layers"][0]["fillSource"]["angle"] == 90
            assert client.pixel(0, 0) == client.pixel(55, 0) != client.pixel(0, 40)
        call("document.close")


def check_editable_fill_layers(client: Client, td: Path) -> None:
    call = client.call
    call("document.create",width=21,height=15,background="transparent")
    call("select.rect",x=2,y=1,width=17,height=10)
    solid=dict(kind="solid",color="#116633",color2="#ffffff",style="linear",angle=0,scale=100,pattern="checker")
    layer=call("layer.fillSource",action="create",config=solid,useSelection=True)["layerId"]
    assert client.pixel(3,3)==bytes([17,102,51,255]) and client.pixel(0,0)[3]==0
    assert client.state["layers"][0]["hasMask"] and client.state["layers"][0]["lockContent"]
    call("select.clear")
    call("image.applyImage",layerId=layer,target="mask",blend="normal",source={"layerId":layer,"channel":"green"})
    assert client.pixel(3,3)[3]==102
    call("history.undo")
    assert client.pixel(3,3)[3]==255
    stroke=call("paint.begin",tool="brush",layerId=layer,component="mask",brushSize=6,hardness=1,colorHex="#000000",pressureToOpacity=False,coords=dict(x=6,y=6,pressure=1))["strokeId"]
    call("paint.commit",strokeId=stroke)
    assert client.pixel(6,6)[3]==0
    call("history.undo")
    assert client.pixel(6,6)[3]==255
    call("layer.fill",layerId=layer,colorHex="#000000",error="TARGET_LOCKED")
    call("layer.setLockContent",layerId=layer,component="mask",locked=True)
    call("image.applyImage",layerId=layer,target="mask",blend="normal",source={"layerId":layer,"channel":"green"},error="LOCKED")
    call("layer.setLockContent",layerId=layer,component="mask",locked=False)
    before=client.projection()
    gradient=dict(solid,kind="gradient",stops=[dict(hex="#000000",position=0),dict(hex="#ff0000",position=0.5),dict(hex="#ffffff",position=1)])
    call("layer.fillSource",action="edit",layerId=layer,config=gradient)
    assert client.pixel(10,3)==bytes([255,0,0,255]) and client.pixel(0,0)[3]==0
    call("history.undo")
    assert client.projection()==before and client.state["layers"][0]["fillSource"]==solid
    raw=base64.b64encode(bytes([255,0,0,255,0,255,0,255])).decode()
    pattern=dict(solid,kind="pattern",pattern="image",tile=dict(name="Stripe",width=2,height=1,rgba=raw))
    call("layer.fillSource",action="edit",layerId=layer,config=pattern)
    assert client.pixel(3,2)[1]==255 and client.pixel(4,2)[0]==255
    project=str(td / "fill.xcf")
    call("document.save",destPath=project)
    call("document.close")
    call("document.open",path=project)
    l=client.state["layers"][0]
    layer=l["id"]
    assert "rgba" not in l["fillSource"]["tile"] and l["hasMask"]
    assert call("layer.fillTile",layerId=layer)["rgba"]==raw
    other = dict(pattern["tile"], rgba=base64.b64encode(bytes([0, 0, 255, 255] * 2)).decode())
    call("layer.fillSource", action="edit", layerId=layer, config=dict(pattern, tile=other))
    assert client.pixel(4, 2)[2] == 255
    call("history.undo")
    assert call("layer.fillTile", layerId=layer)["rgba"] == raw
    call("layer.fillSource",action="edit",layerId=layer,config=dict(pattern,scale=200))
    assert client.pixel(4,3)[0]==255 and client.pixel(5,3)[0]==255
    assert client.pixel(0,0)[3]==0
    call("layer.fillSource",action="rasterize",layerId=layer)
    assert "fillSource" not in client.state["layers"][0] and not client.state["layers"][0]["lockContent"]
    call("history.undo")
    assert client.state["layers"][0]["fillSource"]["scale"]==200
    call("document.close")


def check_retouch(client: Client, td: Path) -> None:
    """Session sources, partial coverage, single-step undo, and masked native remapping."""
    call = client.call
    call("document.create", width=32, height=32, background="white")
    layer = client.state["layers"][0]["id"]
    before = client.projection()
    clean = (client.state["revision"], client.state["dirty"])
    sid = call("document.historySnapshot", action="create", name="Original")["snapshotId"]
    call("document.historySnapshot", action="rename", snapshotId=sid, name="Clean plate")
    assert (client.state["revision"], client.state["dirty"]) == clean
    assert client.state["historySnapshots"][0]["name"] == "Clean plate"
    call("select.rect", x=4, y=4, width=8, height=8)
    call("layer.fill", layerId=layer, colorHex="#ff0000")
    red = client.projection()
    for kind in ("patch", "history", "restore"):
        call("layer.retouch", layerId=layer, kind=kind, snapshotId=sid, dx=12, dy=0,
             points=[dict(x=8, y=8)], size=6)
        assert client.pixel(8, 8)[1] == 255
        if kind == "history":
            assert client.pixel(4, 4)[1] == 0
        else:
            assert client.projection() == before
        call("history.undo")
        assert client.projection() == red
    call("layer.retouch", layerId=layer, kind="patch", dx=-8, dy=0, error="INVALID_ARGUMENT")
    # Repair data comes from the host. Dragging an overlapping area must
    # sample the original pixels, and the selection follows in the same undo.
    path = td / "retarget.bin"
    path.write_bytes(before)
    call("layer.applyRetarget", layerId=layer, kind="move", dx=5, dy=0,
         path=str(path), width=32, height=32)
    assert client.state["selection"]["x"] == 9
    assert client.pixel(6, 8)[1] == 255 and client.pixel(14, 8)[1] == 0
    call("history.undo")
    assert client.state["selection"]["x"] == 4 and client.projection() == red
    call("mask.add", layerId=layer, init="selection")
    masked = client.projection()
    path.write_bytes(b"".join(struct.pack("<I", y*32+x+2) for y in range(32) for x in range(26)))
    call("layer.applyRetarget", layerId=layer, kind="scale", path=str(path), width=26, height=32, resizeCanvas=True)
    assert client.state["layers"][0]["width"] == 26
    assert client.projection() == b"".join(masked[(y*32+2)*4:(y*32+28)*4] for y in range(32))
    call("history.undo")
    assert client.state["layers"][0]["width"] == 32 and client.projection() == masked
    call("history.undo")
    call("select.ellipse", x=5, y=5, width=6, height=6, feather=1)
    call("layer.retouch", layerId=layer, kind="history", snapshotId=sid, source="merged",
         points=[dict(x=8, y=8)], size=22, opacity=0.5)
    assert 0 < client.pixel(5, 5)[1] < client.pixel(8, 8)[1] < 150
    call("history.undo")
    assert client.projection() == red
    # Open a full copy without affecting the active document or its undo stack.
    original = client.state
    call("document.duplicate", snapshotId=sid)
    assert client.projection() == before and not client.state["historySnapshots"]
    call("document.close")
    client.state = original
    call("document.historySnapshot", action="delete", snapshotId=sid)
    assert not client.state["historySnapshots"]
    call("layer.retouch", layerId=layer, kind="restore", snapshotId=sid, error="INVALID_TARGET")
    assert client.projection() == red
    call("document.close")


def check_guided_selections(client: Client, td: Path) -> None:
    """Separated objects, single-pixel strands and an injected instance label mask."""
    call = client.call
    call("document.create", width=112, height=90, background="white")
    layer = client.state["layers"][0]["id"]

    def fill(x, y, width, height, color):
        call("select.rect", x=x, y=y, width=width, height=height)
        call("layer.fill", layerId=layer, colorHex=color)

    def coverage():
        view = dict(channelId="selection", grayscale=True, opacity=0.5)
        return call("projection.readRect", x=0, y=0, width=112, height=90, maskView=view)[::4]

    def trace(*points):
        return [dict(x=x, y=y) for x, y in points]

    fill(20, 10, 34, 65, "#000000")
    fill(54, 42, 8, 1, "#808080")
    fill(54, 50, 8, 1, "#202020")
    fill(85, 10, 15, 25, "#cc0033")
    call("select.clear")
    art = client.projection()
    call("select.edge", kind="hair", error="NO_SELECTION")
    call("select.edge", kind="quick", points=trace((25, 15), (27, 28)), size=8)
    quick = coverage()
    assert quick[15*112+25] == quick[32*112+50] == 255
    assert quick[20*112+90] == quick[42*112+59] == 0
    assert sum(quick) == 34*65*255
    call("select.edge", kind="quick", points=trace((20, 10), (20, 10)), size=50, tolerance=0)
    assert coverage() == quick
    call("select.edge", kind="object", points=trace((89, 18)), mode="add")
    both = coverage()
    assert sum(both) == (34*65 + 15*25)*255
    call("select.edge", kind="object", points=trace((105, 39), (80, 6)), mode="subtract")
    assert coverage() == quick
    call("history.undo")
    assert coverage() == both
    call("select.edge", kind="object", points=trace((6, 5)), error="NO_EDGE")
    call("select.edge", kind="object", points=trace((2, 2)), instance="AAA=", mapWidth=3, mapHeight=1,
         error="INVALID_ARGUMENT")
    call("select.edge", kind="quick", points=trace((-1, 80)), error="INVALID_ARGUMENT")
    assert coverage() == both
    call("select.edge", kind="object", points=trace((14, 3)), mapWidth=2, mapHeight=1,
         instance=base64.b64encode(bytes([255, 0])).decode())
    assert coverage()[0] == 255 and coverage()[-1] == 0
    call("select.rect", x=20, y=10, width=34, height=65)
    call("select.edge", kind="refine", points=trace((57, 42)), size=8, radius=9)
    local = coverage()
    assert 105 <= local[42*112+57] <= 147 and local[50*112+57] == 0
    assert all(a == b for i, (a,b) in enumerate(zip(quick, local)) if abs(i//112-42) > 4)
    call("history.undo")
    assert coverage() == quick
    call("select.edge", kind="hair", radius=11)
    refined = coverage()
    assert 120 <= refined[42*112+57] <= 136 and refined[50*112+57] > 210
    assert refined[0] == 0 and refined[35*112+35] == 255 and art == client.projection()
    path = str(td / "edges.xcf")
    call("document.save", destPath=path)
    call("document.close")
    call("document.open", path=path)
    assert coverage() == refined and art == client.projection()
    call("document.close")


def check_selection_channels(client: Client, td: Path) -> None:
    """Coverage, display isolation, native undo and named channels in XCF."""
    call = client.call
    call("document.create", width=64, height=64, background="white")
    layer = client.state["layers"][0]["id"]
    art = client.projection()
    rect = dict(x=0, y=0, width=64, height=64)

    def view(target="selection", gray=True):
        return call("projection.readRect", **rect, maskView=dict(channelId=target, grayscale=gray, opacity=0.5))

    def mask(target="selection"):
        return view(target)[::4]

    def paint(target, color, x, y, end="paint.commit"):
        stroke = call("paint.begin", tool="brush", layerId=layer, component="layer", maskTarget=target,
                      brushSize=8, hardness=1, colorHex=color, pressureToOpacity=False,
                      coords=dict(x=x, y=y, pressure=1))["strokeId"]
        call(end, strokeId=stroke)

    call("select.save", name="Empty", error="NO_SELECTION")
    call("select.rect", x=12, y=14, width=24, height=18, feather=2)
    original = mask()
    assert len(set(original)) > 4
    assert view(gray=False)[:4] == bytes([255, 128, 128, 255])
    assert client.projection() == art
    sky = call("select.save", name="Sky")["channelId"]
    assert mask(sky) == original and not client.state["alphaChannels"][0]["visible"]
    call("select.save", name="Sky", error="INVALID_ARGUMENT")
    call("select.clear")
    call("select.load", channelId=sky, invert=True)
    assert mask() == bytes(255 - x for x in original) and mask(sky) == original
    call("select.load", channelId=sky, operation="replace")
    paint("selection", "#ffffff", 5, 5)
    assert mask()[325] == 255 and client.state["selection"]["x"] < 5
    assert mask(sky) == original and client.projection() == art
    call("history.undo")
    assert mask() == original
    paint("selection", "#000000", 22, 22, "paint.cancel")
    assert mask() == original
    paint("selection", "#000000", 22, 22)
    assert mask()[22*65] == 0
    call("history.undo")
    assert mask() == original
    call("select.rect", x=0, y=0, width=5, height=5)
    call("select.load", channelId=sky, operation="add")
    assert mask()[0] == mask()[22*65] == 255
    call("select.load", channelId=sky, operation="subtract")
    assert mask()[0] == 255 and mask()[22*65] == 0
    call("select.load", channelId=sky, operation="intersect")
    assert max(mask()) == 0
    alpha = call("channel.manage", action="create", name="Alpha 1")["channelId"]
    paint(alpha, "#ffffff", 5, 5)
    assert mask(alpha)[325] == 255 and max(mask()) == 0 and client.projection() == art
    call("select.load", channelId=sky)
    call("select.save", channelId=alpha, operation="add")
    assert mask(alpha)[325] == mask(alpha)[22*65] == 255
    copy = call("channel.manage", action="duplicate", channelId=sky)["channelId"]
    call("channel.manage", action="invert", channelId=copy)
    assert mask(copy) == bytes(255 - x for x in original)
    call("history.undo")
    assert mask(copy) == original
    call("channel.manage", action="delete", channelId=copy)
    call("select.load", channelId=copy, error="INVALID_TARGET")
    call("paint.begin", layerId=layer, maskTarget=copy, error="INVALID_TARGET")
    call("channel.manage", action="rename", channelId=sky, name="Sky Ω")
    call("select.clear")
    dest = str(td / "saved-selection.xcf")
    call("document.save", destPath=dest)
    call("document.close")
    call("document.open", path=dest)
    channels = {entry["name"]: entry["id"] for entry in client.state["alphaChannels"]}
    assert set(channels) == {"Sky Ω", "Alpha 1"}
    call("select.load", channelId=channels["Sky Ω"])
    assert mask() == original and client.projection() == art
    call("document.close")


def check_rgb_effects(client: Client, td: Path) -> None:
    """RGB Blend If tests the source and backdrop independently, even with neutral gray."""
    call = client.call
    def rgb():
        return tuple(client.pixel(0, 0)[:3])

    base = call("document.create", width=32, height=20, background="#0000ff")["snapshot"]["layers"][0]["id"]
    top = call("layer.create", name="This Layer", fill="white")["layerId"]
    call("layer.fill", layerId=top, colorHex="#ff0000")
    neutral = [0, 0, 255, 255]
    cut = [0, 0, 180, 200]

    def set_range(channel, src=neutral, dst=neutral):
        call("layer.applyStyle", layerId=top, styles={"blendIf": {
            "enabled": True, "thisLayer": neutral, "underlying": neutral,
            "channels": {channel: {"thisLayer": src, "underlying": dst}}}})

    red, blue = (255, 0, 0), (0, 0, 255)
    set_range("blue", src=cut)
    assert rgb() == red
    set_range("red", src=cut)
    assert rgb() == blue
    call("history.undo")
    assert rgb() == red
    set_range("blue", dst=cut)
    assert rgb() == blue
    call("layer.fill", layerId=base, colorHex="#00ff00")
    assert rgb() == red
    call("document.close")

    base = call("document.create", width=32, height=24, background="#4080c0")["snapshot"]["layers"][0]["id"]
    original = rgb()
    adj = call("layer.addAdjustment", kind="levels")
    args = dict(layerId=adj["layerId"], filterId=adj["filterId"])
    assert rgb() == original
    props = {"levelChannels": {"red": {"gamma": 2.0}, "blue": {"outHigh": 0.5}}}
    call("filter.revise", **args, properties=props)
    target = rgb()
    assert abs(target[0] - 128) <= 1 and target[1:] == (128, 96), target
    call("history.undo")
    assert rgb() == original
    call("history.redo")
    assert rgb() == target
    call("filter.revise", **args, properties={"gamma": 0.5})
    assert all(abs(a - b) <= 1 for a, b in zip(rgb(), (64, 64, 36)))
    call("history.undo")
    dest = str(td / "RGB Levels.xcf")
    call("document.save", destPath=dest)
    call("document.close")
    saved = call("document.open", path=dest)["snapshot"]
    assert saved["layers"][0]["filters"][0]["properties"]["levelChannels"]["red"]["gamma"] == 2.0
    assert rgb() == target
    call("document.close")

    base = call("document.create", width=32, height=24, background="#4080c0")["snapshot"]["layers"][0]["id"]
    preview = call("filter.previewBegin", layerId=base, operation="gimp:levels", properties=props)
    assert rgb() == target
    call("filter.previewUpdate", previewId=preview["previewId"], properties={"levelChannels": {}})
    assert rgb() == original
    call("filter.previewAbort", previewId=preview["previewId"])
    call("document.close")


def check_lut_edits(client: Client, td: Path) -> None:
    call = client.call
    base = call("document.create", width=257, height=129, background="#d9004d")["snapshot"]["layers"][0]["id"]
    original = client.projection()
    path = td / "colors.cube"
    cube = "LUT_3D_SIZE 2\n0 0 0\n1 0 0\n0 1 0\n1 1 0\n0 0 1\n1 0 1\n0 1 1\n1 1 1\n"
    args = dict(layerId=base, cubePath=str(path), asNewLayer=False)
    for domain in ("DOMAIN_MIN 0 0 0\nDOMAIN_MAX 0.5 0.5 0.5", "LUT_3D_INPUT_RANGE 0 0.5"):
        path.write_text(f'# Test range\nTITLE "Warm"\n{domain} # remap\n{cube}')
        call("layer.applyLut", **args)
        assert client.projection() == bytes.fromhex("ff009aff") * (257 * 129)
        call("history.undo")
        assert client.projection() == original
    before = client.state
    path.write_text(cube)
    call("layer.applyLut", **args)
    call("layer.applyLut", layerId=base, preset="noir-bw", strength=0, asNewLayer=False)
    call("layer.applyLut", layerId=base, preset="unknown", error="INVALID_ARGUMENT")
    for bad in (cube + "0 1 1\n", cube.replace("1 0 0", "1 nan 0"), cube.replace("SIZE 2", "SIZE 2x"),
                "DOMAIN_MAX 0 0 0\n" + cube, cube.replace("0 1 0\n", "")):
        path.write_text(bad)
        call("layer.applyLut", **args, error="INVALID_ARGUMENT")
    assert call("document.snapshot")["snapshot"] == before
    call("history.redo")
    assert client.pixel(256, 128).hex() == "ff009aff"
    call("document.close")


def check_merge_effects(client: Client, td: Path) -> None:
    call = client.call
    # Ordinary stacks round at drawable precision before blending (F0).
    # Baking the visible filter must leave the disabled one intact for undo.
    call("document.create", width=48, height=32, background="white")
    top = call("layer.create", name="Direct", fill="white")["layerId"]
    call("filter.applyStack", layerId=top, filters=[
        dict(operation="gegl:invert-gamma", properties={}),
        dict(operation="gegl:invert-gamma", properties={}, visible=False),
    ])
    call("select.rect", x=2, y=3, width=6, height=7)
    original, pixels = client.state, client.projection()
    call("layer.mergeDown", layerId=top)
    assert client.pixel(15, 20)[0] == 0 and client.projection() == pixels
    call("history.undo")
    assert client.state["layers"] == original["layers"] and client.projection() == pixels
    call("history.redo")
    assert client.state["selection"] == original["selection"] and client.projection() == pixels
    call("document.close")

    for command in ("layer.mergeDown", "layer.mergeVisible", "image.flatten"):
        base = call("document.create", width=48, height=32, background="white")["snapshot"]["layers"][0]["id"]
        call("layer.setVisibility", layerId=base, visible=False)
        before = client.state
        call("layer.mergeVisible", discardInvisible=True, error="INVALID_TARGET")
        assert call("document.snapshot")["snapshot"] == before
        call("history.undo")
        call("select.rect", x=3, y=4, width=11, height=12)
        call("filter.mask", layerId=base, action="selection")
        call("select.clear")
        call("filter.applyStack", layerId=base, filters=[
            dict(operation="gegl:invert-gamma", properties={}),
            dict(operation="gegl:invert-gamma", properties={}, visible=False),
        ])
        adjustment = call("layer.addAdjustment", kind="invert", afterLayerId=base)["layerId"]
        call("select.rect", x=0, y=0, width=8, height=8)
        original = client.state
        pixels = client.projection()
        assert client.pixel(4, 5)[0] == 255 and client.pixel(21, 10)[0] == 0
        call(command, **({"layerId": adjustment} if command == "layer.mergeDown" else {}))
        result = client.state["layers"]
        assert len(result) == 1 and not result[0].get("hasFilterMask") and not result[0]["filters"]
        assert client.projection() == pixels and client.state["selection"] == original["selection"], command
        call("history.undo")
        assert client.state["layers"] == original["layers"] and client.projection() == pixels
        call("history.redo")
        assert client.projection() == pixels and client.state["layers"] == result
        call("history.undo")
        dest = str(td / f"{command}-undo.xcf")
        call("document.save", destPath=dest)
        call("document.close")
        call("document.open", path=dest)
        assert client.projection() == pixels and len(client.state["layers"][1]["filters"]) == 2
        call("document.close")

    call("document.create", width=48, height=32, background="white")
    group = call("layer.create", name="Folder", kind="group")["layerId"]
    call("layer.create", name="Child", fill="white", parentId=group)
    call("filter.applyStack", layerId=group, filters=[
        dict(operation="gegl:invert-gamma", properties={}, visible=False)])
    before = client.state
    call("layer.rasterize", layerId=group)
    assert not client.state["layers"][0]["filters"]
    call("history.undo")
    assert client.state["layers"] == before["layers"]
    call("document.close")

    # A pass-through group must never absorb unselected visible siblings.
    base = call("document.create", width=48, height=32, background="#44ff55")["snapshot"]["layers"][0]["id"]
    call("layer.setLockContent", layerId=base, component="layer", locked=True)
    hidden = call("layer.create", name="Hidden", fill="white")["layerId"]
    call("layer.setVisibility", layerId=hidden, visible=False)
    group = call("layer.create", name="Group", kind="group")["layerId"]
    child = call("layer.create", name="Child", fill="white", parentId=group)["layerId"]
    call("layer.fill", layerId=child, colorHex="#ff7722")
    call("layer.setMode", layerId=child, mode="multiply")
    call("layer.setMode", layerId=group, mode="pass-through")
    before, pixels = client.state, client.projection()
    call("layer.rasterize", layerId=group)
    assert client.state["layers"][1:] == before["layers"][1:] and client.projection() == pixels
    call("history.undo")
    assert client.state["layers"] == before["layers"] and client.projection() == pixels
    call("layer.create", name="Mixed modes", fill="white", parentId=group)
    call("layer.rename", layerId=group, name="Keep this redo")
    call("history.undo")
    before, pixels = client.state, client.projection()
    for command in ("layer.mergeDown", "layer.rasterize", "layer.mergeSelected"):
        args = dict(layerIds=[group]) if command == "layer.mergeSelected" else dict(layerId=group)
        call(command, **args, error="INVALID_TARGET")
        assert call("document.snapshot")["snapshot"] == before and client.projection() == pixels
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Keep this redo"
    call("document.close")


def check_filter_mask_alignment(client: Client, td: Path) -> None:
    call = client.call
    layer = call("document.create", width=24, height=18, background="white")["snapshot"]["layers"][0]["id"]
    call("select.rect", x=1, y=1, width=6, height=7)
    call("filter.mask", layerId=layer, action="selection")
    version = client.state["layers"][0]["filterMaskVersion"]
    call("select.clear")
    call("history.undo")
    before = client.state
    assert call("filter.mask", layerId=layer, action="selection")["version"] == version
    assert client.state == before
    call("history.redo")
    call("filter.applyStack", layerId=layer, filters=[dict(operation="gegl:invert-gamma", properties={})])
    original = client.projection()
    for command, args, x, y, width, height in (
        ("layer.flip", dict(layerId=layer, direction="horizontal"), 17, 1, 6, 7),
        ("image.rotate90", dict(direction="cw"), 10, 1, 7, 6),
        ("image.crop", dict(x=4, y=2, width=17, height=14, deletePixels=True), 0, 0, 3, 6),
    ):
        call(command, **args)
        call("filter.mask", layerId=layer, action="invert", version=version, error="STALE_REVISION")
        pixels = client.projection()
        w = client.state["width"]
        assert {(i % w, i // w) for i, value in enumerate(pixels[::4]) if value == 0} == {
            (u, v) for v in range(y, y + height) for u in range(x, x + width)
        }, command
        call("history.undo")
        assert client.projection() == original and client.state["layers"][0]["filterMaskVersion"] == version
        call("history.redo")
        assert client.projection() == pixels
        call("history.undo")

    call("image.scale", width=37, height=28, interpolation="linear")
    pixels = client.projection()
    parent = client.state
    source = call("document.openFilterMask", layerId=layer)["snapshot"]
    assert client.projection()[::4] == bytes(255 - v for v in pixels[::4])
    client.state = parent
    call("filter.mask", layerId=layer, action="contents", version=version,
         sourceDocument=source["document"], sourceIncarnation=source["incarnation"],
         sourceRevision=source["revision"])
    assert client.state == parent
    client.state = source
    call("document.close")
    client.state = parent

    call("layer.translate", layerId=layer, dx=6, dy=3)
    translated = client.projection()
    call("layer.resizeToImage", layerId=layer)
    assert client.projection() == translated
    call("image.straighten", angle=17)
    turned = client.projection()
    call("history.undo")
    assert client.projection() == translated
    call("history.redo")
    dest = str(td / "filter-mask.xcf")
    call("document.save", destPath=dest)
    call("document.close")
    call("document.open", path=dest)
    assert client.projection() == turned
    call("document.close")


def check_live_effects(client: Client, td: Path) -> None:
    """Probe live backdrop pixels, stack edits, mask contents and XCF persistence."""
    call = client.call
    for kind, options in (
        ("gradient-map", dict(startColor="#33aa55", endColor="#6688bb")),
        ("invert", {}),
        ("selective-color", dict(values=[100] + [0] * 35, relative=False)),
    ):
        base = call("document.create", width=32, height=17, background="#ff0044")["snapshot"]["layers"][0]["id"]
        backdrop = client.projection()
        adj = call("layer.addAdjustment", kind=kind, afterLayerId=base, **options)["layerId"]
        pixels = client.projection()
        assert pixels != backdrop
        call("filter.mask", layerId=adj, action="invert")
        assert client.projection() == backdrop
        call("history.undo")
        before = client.state
        for command, params in (
            ("layer.fill", dict(colorHex="#aa3344")),
            ("paint.begin", dict(component="layer", tool="brush", brushSize=8, coords=dict(x=6, y=6, pressure=1))),
            ("mask.delete", dict(apply=True)),
            ("select.clearPixels", {}),
            ("layer.applyLut", dict(asNewLayer=False, preset="noir-bw")),
        ):
            call(command, layerId=adj, error="INVALID_TARGET", **params)
        if kind == "gradient-map":
            call("layer.gradientMap", layerId=adj, startColor="#33AA55", endColor="#6688BB")
        call("layer.addAdjustment", kind="invert", parentId=base, error="INVALID_TARGET")
        assert call("document.snapshot")["snapshot"] == before
        call("layer.fill", layerId=adj, component="mask", colorHex="#000000")
        assert client.projection() == backdrop
        call("history.undo")
        call("layer.setVisibility", layerId=adj, visible=False)
        call("layer.rasterize", layerId=adj)
        frozen = client.state["layers"][0]
        assert not frozen.get("adjustment") and not frozen["visible"] and frozen["hasMask"]
        call("history.undo")
        assert client.state["layers"][0]["adjustment"]["kind"] == kind
        call("history.redo")
        call("layer.setVisibility", layerId=adj, visible=True)
        call("layer.fill", layerId=base, colorHex="#ffffaa")
        assert client.projection() == pixels, kind
        call("document.close")

    def pixel():
        return tuple(client.projection()[:4])

    yellow, blue = (255, 255, 0, 255), (0, 0, 255, 255)
    base = call("document.create", width=40, height=40, background="#ffff00")["snapshot"]["layers"][0]["id"]
    adj = call("layer.addAdjustment", kind="invert", afterLayerId=base)
    layer = adj["layerId"]
    assert pixel() == blue
    call("layer.fill", layerId=base, colorHex="#0000ff")
    assert pixel() == yellow
    call("filter.revise", layerId=layer, filterId=adj["filterId"], opacity=0.5, blendMode="multiply")
    assert pixel()[:2] == (0, 0) and 180 < pixel()[2] < 195
    call("history.undo")
    assert pixel() == yellow
    gradient = call("layer.addAdjustment", kind="gradient-map", startColor="#112233", endColor="#ff0000")
    first = pixel()
    assert first[0] > 220 and first[1] < 10
    call("layer.gradientMap", layerId=gradient["layerId"], startColor="#000000", endColor="#00ff00")
    assert pixel()[1] > 220 and pixel()[0] == 0
    call("history.undo")
    assert pixel() == first
    call("layer.applyStyle", layerId=layer, styles={"blendIf": {
        "enabled": True, "thisLayer": [0, 0, 100, 120], "underlying": [0, 0, 255, 255]}})
    assert pixel()[0] < 60
    call("history.undo")
    assert pixel() == first
    call("document.close")

    base = call("document.create", width=40, height=40, background="#0000ff")["snapshot"]["layers"][0]["id"]
    layer = call("smart.convert", layerIds=[base])["layerId"]
    for operation in ("gegl:invert-gamma", "gegl:gaussian-blur"):
        preview = call("filter.previewBegin", layerId=layer, operation=operation, properties={})
        fx = call("filter.commitLive", previewId=preview["previewId"])["filterId"]
    call("filter.revise", layerId=layer, filterId=fx, direction="down")
    assert client.state["layers"][0]["filters"][1]["id"] == fx
    call("history.undo")
    assert client.state["layers"][0]["filters"][0]["id"] == fx
    call("filter.remove", layerId=layer, filterId=fx)
    assert pixel() == yellow
    parent = client.state
    child = call("document.openFilterMask", layerId=layer)["snapshot"]
    assert pixel() == (255, 255, 255, 255)
    call("layer.fill", layerId=child["layers"][0]["id"], colorHex="#000000")
    source = client.state
    client.state = parent
    call("filter.mask", layerId=layer, action="contents", version="none",
         sourceDocument=source["document"], sourceIncarnation=source["incarnation"], sourceRevision=source["revision"])
    assert pixel() == blue
    call("history.undo")
    assert pixel() == yellow
    call("history.redo")
    assert pixel() == blue
    dest = str(td / "Masked.xcf")
    call("document.save", destPath=dest)
    call("document.close")
    client.state = source
    call("document.close")
    root = call("document.open", path=dest)["snapshot"]
    assert pixel() == blue
    call("filter.mask", layerId=root["layers"][0]["id"], action="invert")
    assert pixel() == yellow
    call("document.close")


def check_smart_objects(client: Client, td: Path) -> None:
    """Shared edits, independent copies, undo and editable XCF round trips."""
    call = client.call
    call("document.create", width=128, height=100, background="white")
    text = call("text.create", content="Live", fontSize=28, colorHex="#f00000", x=12, y=17)["layerId"]
    original = client.projection()
    layer = call("smart.convert", layerIds=[text])["layerId"]
    assert client.projection() == original
    shared = call("layer.duplicate", layerId=layer, dx=60)["layerId"]
    other = call("smart.copy", layerId=layer)["layerId"]
    call("smart.resize", layerId=shared, width=32, height=30)
    parent = client.state
    meta = next(i["smartObject"] for i in parent["layers"] if i["id"] == layer)
    assert sum(i.get("smartObject", {}).get("id") == meta["id"] for i in parent["layers"]) == 2
    # Copy into a different image and nest it. Both documents must own
    # the source data, independently of the original document's lifetime.
    call("document.create", width=128, height=100, background="white")
    copied = call("layer.copyFromDocument", sourceDocument=parent["document"],
                  sourceIncarnation=parent["incarnation"], sourceRevision=parent["revision"],
                  layerIds=[layer])["layerId"]
    nested = call("smart.convert", layerIds=[copied])["layerId"]
    destination = client.state
    nested_doc = call("document.openSmart", layerId=nested)["snapshot"]
    child = call("document.openSmart", layerId=nested_doc["layers"][0]["id"])["snapshot"]
    assert child["layers"][0]["text"]["content"] == "Live"
    for state in [child, nested_doc, destination]:
        client.state = state
        call("document.close")
    client.state = parent
    before = client.projection()
    child = call("document.openSmart", layerId=layer)["snapshot"]
    assert child["layers"][0]["text"]["content"] == "Live"
    call("text.update", layerId=child["layers"][0]["id"], content="Edit", colorHex="#0000ff")
    source = client.state
    client.state = parent
    args = dict(objectId=meta["id"], version=meta["version"], sourceDocument=source["document"],
                sourceRevision=source["revision"], sourceIncarnation=source["incarnation"])
    result = call("smart.apply", **args)
    assert result["instances"] == 2
    updated = client.projection()
    assert before != updated
    call("smart.apply", error="STALE_REVISION", **args)
    call("history.undo")
    assert client.projection() == before
    call("history.redo")
    assert client.projection() == updated
    call("smart.rasterize", layerId=other)
    assert "smartObject" not in next(i for i in client.state["layers"] if i["id"] == other)
    call("history.undo")
    dest = str(td / "Objects.xcf")
    call("document.save", destPath=dest)
    call("document.close")
    client.state = source
    assert not call("document.snapshot")["snapshot"]["dirty"]
    call("document.close")
    root = call("document.open", path=dest)["snapshot"]
    assert client.projection() == updated
    for obj in root["layers"]:
        if "smartObject" not in obj:
            continue
        client.state = root
        child = call("document.openSmart", layerId=obj["id"])["snapshot"]
        expected = "Edit" if obj["smartObject"]["id"] == meta["id"] else "Live"
        assert child["layers"][0]["text"]["content"] == expected
        call("document.close")
    client.state = root
    call("document.close")

    call("document.create", width=128, height=90, background="white")
    a = call("text.create", content="Alpha", fontSize=18, colorHex="#df0000", x=21, y=12)["layerId"]
    b = call("text.create", content="Beta", fontSize=18, colorHex="#0020ef", x=27, y=47)["layerId"]
    before = client.projection()
    layer = call("smart.convert", layerIds=[a, b])["layerId"]
    obj = client.state["layers"][0]
    assert client.projection() == before
    call("layer.fill", layerId=layer, colorHex="#ffffff", error="TARGET_LOCKED")
    call("layer.translate", layerId=layer, dx=9, dy=4)
    assert client.state["layers"][0]["offsetX"] == obj["offsetX"] + 9
    call("smart.resize", layerId=layer, width=13, height=14, offsetX=obj["offsetX"], offsetY=obj["offsetY"])
    call("smart.resize", layerId=layer, width=obj["width"], height=obj["height"])
    assert client.projection() == before
    parent = client.state
    contents = call("document.openSmart", layerId=layer)["snapshot"]
    assert [i["text"]["content"] for i in contents["layers"]] == ["Beta", "Alpha"]
    call("document.close")
    client.state = parent
    call("layer.delete", layerId=layer)
    assert len(client.state["layers"]) == 1
    call("history.undo")
    assert client.projection() == before
    parent = client.state
    call("document.create", width=48, height=36, background="white")
    call("text.create", content="New", fontSize=14, colorHex="#101010", x=3, y=4)
    source = client.state
    assert source["dirty"]
    client.state = parent
    call("smart.apply", replace=True, objectId=obj["smartObject"]["id"], version=obj["smartObject"]["version"],
         sourceDocument=source["document"], sourceRevision=source["revision"], sourceIncarnation=source["incarnation"])
    assert client.projection() != before
    call("history.undo")
    assert client.projection() == before
    call("document.close")
    client.state = source
    assert call("document.snapshot")["snapshot"]["dirty"]
    call("document.close")


def check_editor_workflows(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=64, height=64, background="transparent")
    call("select.rect", x=12, y=14, width=24, height=18)
    before = client.state["selection"]
    pixels = client.projection()
    call("select.clear")
    assert client.state["selection"]["canReselect"]
    call("select.reselect")
    assert client.state["selection"]["contours"] == before["contours"]
    for mode in ("smooth", "border", "transform", "grow", "shrink", "feather"):
        call("select.refine", mode=mode, radius=2, width=18, height=12, angle=90, offsetX=1)
        sel = client.state["selection"]
        if mode == "transform":
            assert (sel["x"], sel["y"], sel["width"], sel["height"]) == (19, 14, 12, 18)
        assert client.projection() == pixels
        call("history.undo")
        assert client.state["selection"]["contours"] == before["contours"]
    patch = directory / "paste-special.png"
    make_solid_png(patch, 40, 40, (201, 100, 30, 255))
    for mode, area in (("outside", 40*40 - 24*18), ("inside", 24*18)):
        call("layer.pastePng", path=str(patch), maskMode=mode)
        assert client.state["layers"][0]["hasMask"] and client.state["selection"]["empty"]
        assert sum(client.projection()[3::4]) == 255 * area
        call("history.undo")
        assert not client.state["selection"]["empty"]
    call("history.redo")
    badge = dict(id="badge", name="Badge", x=16, y=20, width=8, height=6, format="png", quality=85)
    call("document.slices", slices=[badge])
    for mode in ("transparent", "top-left", "bottom-right"):
        call("image.trim", mode=mode)
        assert client.state["webSlices"] == [dict(badge, x=4, y=6)]
        assert (client.state["width"], client.state["height"]) == (24, 18)
        call("history.undo")
    assert client.state["webSlices"] == [badge]
    call("image.convertMode", mode="indexed", maxColors=4)
    colors = client.state["colorProfile"]["indexedColors"]
    original = client.projection()
    call("image.setColorTable", colors=colors + ["#abcdef"], error="INVALID_ARGUMENT")
    call("image.setColorTable", colors=["#ff0000"] * len(colors))
    assert client.projection() != original
    call("history.undo")
    assert client.projection() == original
    call("history.undo")
    text = call("text.create", content="RGB", fontSize=18, x=20, y=20, colorHex="#00ff00")["layerId"]
    source = client.state
    pixels = client.projection()
    dup = call("document.duplicate")["snapshot"]
    assert dup["document"] != source["document"] and dup["dirty"] and not dup["path"]
    assert client.projection() == pixels and dup["layers"][0]["kind"] == "text"
    call("layer.copyFromDocument", sourceDocument=source["document"], sourceIncarnation=source["incarnation"],
         sourceRevision=source["revision"], layerIds=[text, source["layers"][1]["id"]])
    assert len(client.state["layers"]) == len(dup["layers"]) + 2
    call("history.undo")
    assert len(client.state["layers"]) == len(dup["layers"])
    call("history.redo")
    assert client.state["layers"][0]["kind"] == "text" and client.state["layers"][1]["hasMask"]
    call("document.close")
    client.state = source
    assert client.projection() == pixels
    call("document.close")


def check_copy_effects(client: Client) -> None:
    call = client.call
    layer = call("document.create", width=64, height=64, background="white")["snapshot"]["layers"][0]["id"]
    preview = call("filter.previewBegin", layerId=layer, operation="gegl:invert-gamma", name="Invert", properties={})
    call("filter.commitLive", previewId=preview["previewId"])
    styles = {"stroke": {"enabled": True, "size": 2, "color": "#ff0000"}}
    call("layer.applyStyle", layerId=layer, styles=styles)
    source = client.state
    pixels = client.projection()
    call("document.create", width=64, height=64, background="transparent")
    args = dict(sourceDocument=source["document"], sourceIncarnation=source["incarnation"], layerIds=[layer])
    call("layer.copyFromDocument", **args, sourceRevision=0, error="STALE_REVISION")
    target = call("layer.copyFromDocument", **args, sourceRevision=source["revision"])["layerId"]
    assert client.projection() == pixels and client.state["layers"][1]["styles"] == styles
    call("history.undo")
    assert len(client.state["layers"]) == 1
    call("history.redo")
    assert client.projection() == pixels and len(client.state["layers"][1]["filters"]) == 1
    call("layer.applyStyle", layerId=target, styles={})
    assert len(client.state["layers"]) == 2
    call("document.close")
    client.state = source
    assert client.projection() == pixels
    call("document.close")


def check_webp_profile(client: Client, directory: Path) -> None:
    """Samples and the WebP ICC tag must describe the same color space."""
    call = client.call
    for profile in ("adobe-rgb", "linear-srgb"):
        layer = call("document.create", width=64, height=32)["snapshot"]["layers"][0]["id"]
        call("layer.fill", layerId=layer, colorHex="#d14030")
        call("image.colorProfile", action="assign", preset=profile)
        expected = client.sample(16, 16)["srgb8"]
        original = client.state
        for strip in (False, True):
            path = directory / f"{profile}-{strip}.webp"
            call("document.exportImage", destPath=str(path), format="webp", quality=100,
                 stripMetadata=strip)
            assert b"ICCP" in path.read_bytes()
            call("document.importImage", path=str(path))
            actual = client.sample(16, 16)["srgb8"]
            assert max(abs(x - y) for x, y in zip(actual, expected)) <= 5, (profile, actual, expected)
            call("document.close")
            client.state = original
            assert client.sample(16, 16)["srgb8"] == expected
        call("document.close")


def check_indexed_profiles(client: Client, directory: Path) -> None:
    call = client.call
    for action in ("assign", "convert"):
        layer = call("document.create", width=80, height=64)["snapshot"]["layers"][0]["id"]
        call("layer.fill", layerId=layer, colorHex="#b17022")
        call("image.convertMode", mode="indexed")
        original = client.projection()
        call("image.colorProfile", action=action, preset="adobe-rgb")
        tagged = client.projection()
        if action == "assign":
            assert tagged != original
            assert [round(v * 255) for v in client.sample(1, 1)["documentRgba"]] == [177, 112, 34, 255]
        else:
            assert max(abs(a - b) for a, b in zip(original, tagged)) <= 2
        call("history.undo")
        assert client.projection() == original
        call("history.redo")
        assert client.projection() == tagged
        for mode in ("indexed", "rgb"):
            if mode == "rgb":
                call("image.convertMode", mode=mode)
                assert client.projection() == tagged
            path = directory / f"profile-{action}-{mode}.xcf"
            call("document.saveCopy", destPath=str(path))
            if mode == "indexed":
                # Stock GIMP interprets colors in the working space in
                # effect when it reads PROP_COLORMAP. The ICC parasite
                # therefore has to precede the palette on disk.
                raw = path.read_bytes()
                pos = 30 if raw[9:10] == b"v" and int(raw[10:13]) >= 4 else 26
                properties = []
                while True:
                    kind, size = struct.unpack_from(">II", raw, pos)
                    if kind == 0:
                        break
                    properties.append(kind)
                    pos += 8 + size
                assert properties.index(21) < properties.index(1)
            call("document.close")
            call("document.open", path=str(path))
            assert client.projection() == tagged, (mode, action)
        call("document.close")


def check_soft_proof(client: Client, directory: Path) -> None:
    call = client.call
    layer = call("document.create", width=96, height=72)["snapshot"]["layers"][0]["id"]
    call("paint.gradient", layerId=layer, startX=0, startY=0, endX=95, endY=0,
         fgHex="#10208c", bgHex="#e58055")
    call("image.colorProfile", action="assign", preset="adobe-rgb")
    working = client.state["colorProfile"]
    original = client.projection()
    call("image.colorProfile", action="softProof", preset="srgb", intent="absolute", bpc=True)
    proofed = client.state["colorProfile"]
    assert proofed["simulationName"] and proofed["name"] == working["name"]
    preview = client.projection()
    call("history.undo")
    assert client.state["colorProfile"] == working and client.projection() == original
    call("history.redo")
    assert client.state["colorProfile"] == proofed and client.projection() == preview

    def reopen_twice(name, profile, pixels):
        for index in range(2):
            path = directory / f"{name}-{index}.xcf"
            call("document.saveCopy", destPath=str(path))
            call("document.close")
            call("document.open", path=str(path))
            assert client.state["colorProfile"] == profile
            assert client.projection() == pixels and not client.state["dirty"]

    reopen_twice("web-proof", proofed, preview)
    call("image.colorProfile", action="softProof", preset="none")
    assert client.projection() == original
    call("image.convertMode", mode="grayscale")
    if Path("/System/Library/ColorSync/Profiles/Generic CMYK Profile.icc").is_file():
        gray = client.projection()
        sample = client.sample(35, 10)["srgb8"]
        call("image.colorProfile", action="softProof", preset="cmyk", intent="absolute", bpc=False)
        press = client.projection()
        assert press != gray and client.sample(35, 10)["srgb8"] == sample
        call("image.colorProfile", action="softProof", preset="cmyk", intent="relative", bpc=True)
        relative = client.projection()
        call("history.undo")
        assert client.projection() == press
        call("history.redo")
        assert client.projection() == relative
        reopen_twice("gray-proof", client.state["colorProfile"], relative)
        path = directory / "gray.png"
        call("document.exportImage", format="png", destPath=str(path))
        call("document.close")
        call("document.importImage", path=str(path))
        assert client.projection() == gray
    call("document.close")


def check_rotated_text(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=320, height=320, background="transparent")
    empty = client.projection()
    layer = call("text.create", content="Studio 42", fontSize=32, colorHex="#942420",
                 rotation=90, anchorX="center", anchorY="middle", x=160, y=160)["layerId"]
    title = client.state["layers"][0]
    assert title["kind"] == "text" and title["height"] > title["width"]
    original = client.projection()
    assert sum(bool(a) for a in original[3::4]) > 100
    call("history.undo")
    assert client.projection() == empty
    call("history.redo")
    assert client.projection() == original
    call("mask.add", layerId=layer, init="white")
    for command, args in [("image.convertPrecision", dict(precision="u16")),
                          ("image.convertMode", dict(mode="grayscale")),
                          ("layer.rasterize", dict(layerId=layer))]:
        call(command, **args)
        converted = client.projection()
        assert converted[3::4] == original[3::4], command
        call("history.undo")
        assert client.projection() == original
        restored = client.state["layers"][0]
        assert restored["kind"] == "text" and restored["hasMask"]
    project = str(directory / "title.xcf")
    call("document.saveCopy", destPath=project)
    call("document.close")
    loaded = call("document.open", path=project)["snapshot"]
    assert not loaded["warnings"] and client.projection() == original
    assert abs(loaded["layers"][0]["text"]["rotation"] - 90) < 1e-6
    layer = loaded["layers"][0]["id"]
    call("text.update", layerId=layer, content="Studio 24")
    changed = client.projection()
    assert changed != original and changed != empty
    assert client.state["layers"][0]["height"] > client.state["layers"][0]["width"]
    call("history.undo")
    assert client.projection() == original
    call("history.redo")
    assert client.projection() == changed
    call("document.close")


def check_masked_text(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=300, height=220, background="white")
    layer = call("text.create", content="Studio 42", x=30, y=55, fontSize=30,
                 colorHex="#086956")["layerId"]
    call("mask.add", layerId=layer, init="alpha")
    raw = directory / "text-mask.raw"

    def capture():
        call("layer.exportPng", layerId=layer, mask=True, raw=True, path=str(raw))
        return raw.read_bytes(), client.projection()

    previous = capture()
    # These native transforms rasterize text. On undo, swapping out the
    # transformed pixels must happen before regenerating the editable glyphs.
    for command, args in (
        ("image.flip", dict(direction="vertical")),
        ("image.rotate90", dict(direction="cw")),
        ("layer.flip", dict(layerId=layer, direction="horizontal")),
        ("layer.rotate90", dict(layerId=layer, direction="ccw")),
    ):
        call(command, **args)
        transformed = capture()
        assert transformed != previous
        for _ in range(2):
            call("history.undo")
            assert client.state["layers"][0]["kind"] == "text" and capture() == previous
            call("history.redo")
            assert capture() == transformed, command
        call("history.undo")
    call("mask.delete", layerId=layer, apply=True)
    applied = client.projection()
    call("history.undo")
    assert client.state["layers"][0]["kind"] == "text" and capture() == previous
    call("history.redo")
    assert client.projection() == applied
    call("history.undo")

    changes = [dict(colorHex="#3fe493"), dict(fontSize=17), dict(content="ÆStudio 42"),
               dict(letterSpacing=4, justify="right")]
    for edit in changes:
        before = capture()
        call("text.update", layerId=layer, **edit)
        after = capture()
        call("history.undo")
        assert capture() == before
        call("history.redo")
        assert capture() == after
    call("history.jump", direction="undo", steps=len(changes))
    assert capture() == previous
    call("history.jump", direction="redo", steps=len(changes))
    assert capture() == after
    call("document.close")


def check_shape_pixel_edits(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=116, height=90, background="transparent")
    layer = call("shape.create", kind="rect", x=10, y=10, width=90, height=70,
                 fillEnabled=True, fillHex="#2244aa", strokeEnabled=False)["layerId"]
    call("select.rect", x=30, y=25, width=50, height=40)
    call("layer.create", name="Return on redo")
    call("history.undo")
    before, original = client.state, client.projection()

    def stroke(x, component="layer", replicas=None, cancel=False):
        sid = call("paint.begin", layerId=layer, component=component, tool="brush",
                   colorHex="#ff0000", brushSize=10, hardness=1, pressureToOpacity=False,
                   coords=dict(x=x, y=40, pressure=1))["strokeId"]
        if cancel:
            call("paint.cancel", strokeId=sid)
        else:
            call("paint.commit", strokeId=sid, replicas=replicas or [])

    stroke(50, cancel=True)
    stroke(15)
    stroke(15, replicas=[[dict(x=90, y=40, pressure=1)]])
    assert client.state == before and client.projection() == original
    stroke(15, replicas=[[dict(x=50, y=40, pressure=1)]])
    painted = client.projection()
    assert client.pixel(50, 40) == bytes([255, 0, 0, 255])
    assert "shape" not in client.state["layers"][0]
    call("shape.update", layerId=layer, strokeEnabled=True, error="INVALID_TARGET")
    assert client.projection() == painted
    call("history.undo")
    assert client.state["layers"] == before["layers"] and client.projection() == original
    call("history.redo")
    assert "shape" not in client.state["layers"][0] and client.projection() == painted
    call("history.undo")

    call("mask.add", layerId=layer, init="white")
    stroke(50, component="mask")
    assert client.state["layers"][0]["shape"] == before["layers"][0]["shape"]
    masked = client.projection()
    call("mask.delete", layerId=layer, apply=True)
    assert "shape" not in client.state["layers"][0] and client.projection() == masked
    call("history.undo")
    assert client.state["layers"][0]["hasMask"] and "shape" in client.state["layers"][0]
    call("layer.rasterize", layerId=layer)
    assert "shape" not in client.state["layers"][0] and client.projection() == masked
    path = str(directory / "rasterized.xcf")
    call("document.save", destPath=path)
    call("document.close")
    call("document.open", path=path)
    assert "shape" not in client.state["layers"][0] and client.projection() == masked
    call("document.close")


def check_shape_transforms(client: Client, directory: Path) -> None:
    """Changing only color must commute with shape placement, even after reopening."""
    call = client.call
    arrow = dict(kind="arrow", x1=24, y1=42, x2=186, y2=123, strokeEnabled=True, strokeWidth=6)
    path = dict(kind="path", svgPath="M 22 19 C 42 111 89 10 128 98 L 80 130 Z")
    box = dict(kind="rect", x=60, y=40, width=96, height=55)
    recolor = dict(fillHex="#cc5577", strokeHex="#0044aa")
    for geometry, command, options in [
        (arrow, "image.rotate90", dict(direction="cw")),
        (path, "layer.flip", dict(direction="vertical")),
        (arrow, "layer.rotate", dict(angleDeg=19)),
        (box, "image.scale", dict(width=120, height=96)),
        (path, "layer.setTransform", dict(scaleX=1.2, scaleY=0.75, allowResample=True)),
        (box, "layer.resizeToImage", {}),
        (arrow, "image.crop", dict(x=26, y=20, width=92, height=94, deletePixels=True)),
    ]:
        call("document.create", width=240, height=192, background="white")
        layer = call("shape.create", **geometry)["layerId"]
        if command == "image.rotate90":
            call("mask.add", layerId=layer, init="alpha")
        if command.startswith("layer."):
            options["layerId"] = layer
        call("shape.update", layerId=layer, **recolor)
        call(command, **options)
        expected = client.projection()
        call("history.undo")
        call("history.undo")
        call(command, **options)
        before = client.projection()
        assert before != expected, command
        project = str(directory / "shape-placement.xcf")
        call("document.save", destPath=project)
        call("document.close")
        layer = call("document.open", path=project)["snapshot"]["layers"][0]["id"]
        call("shape.update", layerId=layer, **recolor)
        assert client.projection() == expected, command
        call("history.undo")
        assert client.projection() == before
        unchanged = client.state
        call("shape.update", layerId=layer, fillHex=unchanged["layers"][0]["shape"]["fillHex"])
        assert client.state == unchanged
        call("history.redo")
        assert client.projection() == expected
        call("document.close")

    call("document.create", width=240, height=192, background="white")
    layer = call("shape.create", **box, fillHex="#ff0000")["layerId"]
    call("image.flip", direction="horizontal")
    call("shape.update", layerId=layer, strokeEnabled=True, strokeWidth=24, strokeHex="#0000ff")
    assert client.pixel(76, 60) == bytes.fromhex("0000ffff")
    call("shape.update", layerId=layer, x=13, y=19, width=44, height=37, strokeEnabled=False)
    assert client.pixel(13, 19) == bytes.fromhex("ff0000ff")
    assert client.pixel(57, 56) == bytes.fromhex("ffffffff")
    call("layer.properties", layerId=layer, property="position", locked=True)
    call("shape.update", layerId=layer, x=110, error="TARGET_LOCKED")
    call("layer.setTransform", layerId=layer, scaleX=0.75, scaleY=0.75,
         offsetX=5, allowResample=True, error="TARGET_LOCKED")
    call("shape.update", layerId=layer, fillHex="#336699")
    assert client.pixel(13, 19) == bytes.fromhex("336699ff")
    call("document.close")


def check_shape_edits(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=320, height=270, background="white")
    layer = call("shape.create", kind="rect", x=103, y=82, width=80, height=60)["layerId"]
    call("mask.add", layerId=layer, init="white")
    before = client.projection()
    call("shape.update", layerId=layer, x=210)
    assert client.pixel(240, 100) == before[4 * (100 * 320 + 133):4 * (100 * 320 + 134)]
    call("history.undo")
    assert client.projection() == before
    history = client.state["history"]["undoDepth"]
    call("shape.update", layerId=layer, width=132, height=112, strokeEnabled=True)
    after = client.projection()
    updated = client.state["layers"][0]
    assert client.state["history"]["undoDepth"] == history + 1
    raw = directory / "mask.raw"
    call("layer.exportPng", layerId=layer, path=str(raw), mask=True, raw=True)
    assert raw.stat().st_size == updated["width"] * updated["height"]
    assert client.pixel(181, 140) == before[4 * (140 * 320 + 181):4 * (140 * 320 + 182)]
    call("history.undo")
    assert client.projection() == before
    call("history.redo")
    assert client.projection() == after
    project = str(directory / "shapes.xcf")
    call("document.saveCopy", destPath=project)
    call("document.close")
    reopened = call("document.open", path=project)["snapshot"]
    assert reopened["layers"][0]["hasMask"] and not reopened["warnings"]
    assert client.projection() == after

    path = call("shape.create", kind="path", svgPath="M120 80 h60 v50 h-60 Z")["layerId"]
    call("layer.translate", layerId=path, dx=15, dy=14)
    for color in ("#ac2111", "#eecc00"):
        call("shape.update", layerId=path, fillHex=color)
        assert client.pixel(193, 140) == bytes.fromhex(color[1:] + "ff")
    previous = client.state
    for patch in (dict(kind="invalid"), dict(fillOpacity=2), dict(strokeEnabled="true"),
                  dict(rotation=4500), dict(lineJoin="invalid"), dict(fillGradient=False),
                  dict(dashArray=[0, 0])):
        call("shape.update", layerId=path, error="INVALID_ARGUMENT", **patch)
        assert call("document.snapshot")["snapshot"] == previous

    # A quarter-turn followed by translation must not drift by a pixel
    # when the shape is rendered again with the same style.
    box = call("shape.create", kind="rounded-rect", x=81, y=24, width=83, height=99,
               rotation=90, fillHex="#90e178")["layerId"]
    call("mask.add", layerId=box, init="alpha")
    call("layer.translate", layerId=box, dx=5, dy=11)
    before = client.projection()
    previous = client.state["layers"][0]
    call("shape.update", layerId=box, fillHex="#90e178")
    assert client.state["layers"][0] == previous
    assert client.projection() == before
    call("document.close")


def check_nested_selection(client: Client) -> None:
    call = client.call
    call("document.create", width=32, height=16, background="white")
    group = call("layer.create", kind="group", name="Masked", position=0)["layerId"]
    child = call("layer.create", kind="layer", name="Red", parentId=group, position=0)["layerId"]
    call("layer.fill", layerId=child, colorHex="#ff0000")
    call("mask.add", layerId=group, init="black")
    background = client.state["layers"][-1]["id"]
    assert call("layer.pickAt", x=8, y=4)["layerId"] == background
    call("mask.setDisabled", layerId=group, disabled=True)
    assert call("layer.pickAt", x=8, y=4)["layerId"] == child
    call("history.undo")
    assert call("layer.pickAt", x=8, y=4)["layerId"] == background
    original = client.state
    pixels = client.projection()
    for cmd in ["layer.groupSelected", "layer.mergeSelected"]:
        call(cmd, layerIds=[child, group, child])
        assert client.projection() == pixels, f"{cmd} removed the child from its masked group"
        assert len(client.state["layers"]) == 2
        assert client.state["history"]["undoDepth"] == original["history"]["undoDepth"] + 1
        call("history.undo")
        assert client.state["layers"] == original["layers"]
    call("document.close")


def check_clipboard_precision(client: Client, directory: Path) -> None:
    call = client.call
    src, clip, raw = (directory / p for p in ("deep-copy.png", "clip.png", "pasted.raw"))
    # Selecting outside an offset layer (or over a transparent hole) cannot
    # replace the previous copy, create a blank layer or consume an undo step.
    layer = call("document.create", width=40, height=30, background="white")["snapshot"]["layers"][0]["id"]
    call("layer.translate", layerId=layer, dx=20, dy=10)
    call("select.rect", x=0, y=0, width=10, height=10)
    clip.write_bytes(b"previous copy")
    before = client.state
    for cut in (False, True):
        call("edit.copyToPng", path=str(clip), layerId=layer, cut=cut, error="FAILED")
        call("layer.viaCopy", layerId=layer, cut=cut, error="NO_SELECTION")
    assert clip.read_bytes() == b"previous copy"
    assert call("document.snapshot")["snapshot"] == before
    call("select.rect", x=15, y=5, width=10, height=10)
    call("edit.copyToPng", path=str(clip), layerId=layer, cut=True)
    cut_pixels = clip.read_bytes()
    assert cut_pixels.startswith(b"\x89PNG")
    call("edit.copyToPng", path=str(clip), merged=True, error="FAILED")
    assert clip.read_bytes() == cut_pixels
    call("history.undo")
    call("edit.copyToPng", path=str(clip), merged=True)
    call("document.close")
    call("document.importImage", path=str(clip))
    assert client.pixel(0, 0)[3] == 0 and client.pixel(5, 5)[3] == 255
    call("document.close")

    src.write_bytes(deep_png())
    layer = call("document.importImage", path=str(src))["snapshot"]["layers"][0]["id"]
    call("select.rect", x=1, y=2, width=16, height=8)
    call("edit.copyToPng", path=str(clip), layerId=layer)
    assert clip.read_bytes()[24] == 8
    original = client.projection()
    rect = call("edit.copyToPng", path=str(clip), layerId=layer, cut=True, preserveDepth=True)
    assert clip.read_bytes()[24] == 16
    pasted = call("layer.pastePng", path=str(clip), x=rect["x"], y=rect["y"])["layerId"]
    call("layer.exportPng", path=str(raw), layerId=pasted, raw=True, bitDepth=16)
    assert raw.read_bytes() == struct.pack("=4H", 12345, 34567, 56789, 65535) * (16 * 8)
    assert client.projection() == original
    call("history.undo")
    call("history.undo")
    assert client.projection() == original
    call("document.close")


def check_mask_clipboard(client: Client, directory: Path) -> None:
    call = client.call
    layer = call("document.create", width=40, height=32, background="white")["snapshot"]["layers"][0]["id"]
    clip = directory / "mask-copy.png"
    target = dict(layerId=layer, component="mask")
    call("layer.fill", layerId=layer, colorHex="#1177ff")
    call("layer.translate", layerId=layer, dx=4, dy=3)
    call("mask.add", layerId=layer, init="white")
    call("select.rect", x=10, y=8, width=12, height=10)
    call("layer.fill", **target, colorHex="#000000", opacity=0.5)
    original = client.projection()
    for command, args in [("edit.copyToPng", dict(path=str(clip), cut=True)),
                          ("select.clearPixels", {})]:
        call("layer.setLockContent", **target, locked=True)
        call(command, **target, **args, error="TARGET_LOCKED")
        assert not clip.exists()
        call("layer.setLockContent", **target, locked=False)
        call(command, **target, **args)
        assert client.pixel(10, 8)[3] == 0 and client.pixel(9, 8)[3] == 255
        call("mask.delete", layerId=layer, apply=False)
        assert client.pixel(10, 8) == bytes((17, 119, 255, 255))
        call("history.undo")
        call("history.undo")
        assert client.projection() == original
        if clip.exists():
            state = client.state
            call("document.importImage", path=str(clip))
            assert (client.state["width"], client.state["height"]) == (12, 10)
            r, g, b, a = client.pixel(0, 0)
            assert r == g == b and 127 <= r <= 128 and a == 255, (r, g, b, a)
            call("document.close")
            client.state = state
            clip.unlink()
    call("mask.delete", layerId=layer, apply=False)
    call("edit.copyToPng", **target, path=str(clip), cut=True, error="INVALID_TARGET")
    call("select.clearPixels", **target, error="INVALID_TARGET")
    assert not clip.exists()
    call("document.close")


def check_mask_png_coverage(client: Client, directory: Path) -> None:
    """PNG samples represent mask coverage directly, even at 16 bits."""
    call = client.call
    source = directory / "gradient.png"
    source.write_bytes(deep_png())
    layer = call("document.importImage", path=str(source))["snapshot"]["layers"][0]["id"]
    call("mask.fromPng", layerId=layer, path=str(source))
    mask = directory / "exported-mask.png"
    raw = directory / "mask.u16"

    def coverage():
        call("layer.exportPng", layerId=layer, mask=True, path=str(raw), raw=True, bitDepth=16)
        return struct.unpack("=512H", raw.read_bytes())

    before = coverage()
    assert any(v % 257 for v in before), "fixture must exercise the low bits"
    call("layer.exportPng", layerId=layer, mask=True, path=str(mask), preserveDepth=True)
    assert mask.read_bytes()[24] == 16
    call("mask.fromPng", layerId=layer, path=str(mask))
    assert max(abs(a - b) for a, b in zip(before, coverage())) <= 1
    call("document.close")


def check_sampled_brush(client: Client) -> None:
    """A sampled L keeps its empty corner, symmetry, pressure response and undo."""
    call = client.call
    layer = call("document.create", width=200, height=128, background="transparent")["snapshot"]["layers"][0]
    tip = bytes(255 if x < 4 or y >= 12 else 0 for y in range(16) for x in range(16))
    preset = dict(sampled=True, width=16, height=16, mask=base64.b64encode(tip).decode(),
                  angle=0, roundness=100, scatter=0, spacing=0.25, pressureSize=False,
                  sizeJitter=0, opacityJitter=0)
    args = dict(layerId=layer["id"], tool="brush", component="layer", colorHex="#ff0000",
                brushSize=32, hardness=1, opacity=1, pressureToOpacity=False,
                coords=dict(x=56, y=56, pressure=1))
    call("paint.begin", **args, brushPreset=dict(preset, mask="AA=="), error="INVALID_ARGUMENT")

    def paint(options, replicas=None, line=False):
        sid = call("paint.begin", **args, brushPreset=options)["strokeId"]
        if line:
            call("paint.append", strokeId=sid, points=[dict(x=185, y=56, pressure=1, timeMs=400)])
        call("paint.commit", strokeId=sid, replicas=replicas or [])
        alpha = client.projection()[3::4]
        call("history.undo")
        assert not any(client.projection()[3::4])
        return alpha

    alpha = paint(preset, [[dict(x=150, y=56, pressure=1)]])
    for x in (56, 150):
        assert alpha[46 * 200 + x - 11] > 220 and alpha[46 * 200 + x + 10] < 5
    args["coords"]["pressure"] = 0.25
    small = paint(dict(preset, pressureSize=True))
    assert 0 < sum(v > 0 for v in small) < 100
    args["pressureToOpacity"] = True
    assert 0 < max(paint(preset)) < 100
    args.update(brushSize=12, pressureToOpacity=False, coords=dict(x=15, y=56, pressure=1))
    assert sum(paint(dict(preset, spacing=2), line=True)) < sum(paint(preset, line=True))
    # Exercise randomized dynamics without requiring specific random samples.
    assert any(paint(dict(preset, scatter=100, sizeJitter=30, opacityJitter=40), line=True))
    call("document.close")


def check_cancel_selected_paint(client: Client) -> None:
    """An aborted stroke must release its selection buffer before GEGL exits."""
    call = client.call
    layer = call("document.create", width=127, height=129, background="white")["snapshot"]["layers"][0]
    call("select.ellipse", x=3, y=5, width=106, height=89, feather=2)
    before, pixels = client.state, client.projection()
    for x in (45, 124):  # Inside and outside the selection.
        stroke = call("paint.begin", layerId=layer["id"], component="layer", tool="brush",
                      brushSize=5, hardness=1, colorHex="#ff0000", pressureToOpacity=False,
                      coords=dict(x=x, y=49, pressure=1))["strokeId"]
        assert call("paint.cancel", strokeId=stroke)["snapshot"] == before
        assert client.projection() == pixels
    call("document.close")


def check_offset_transforms(client: Client) -> None:
    """A transformed layer must vacate its old pixels, including partial edge tiles."""
    call = client.call
    for command, direction, w, h in [("image.flip", "vertical", 129, 257),
                                      ("image.rotate90", "cw", 129, 129)]:
        layer = call("document.create", width=w, height=h, background="white")["snapshot"]["layers"][0]
        call("layer.translate", layerId=layer["id"], dx=-5, dy=5)
        before = client.projection()
        assert before[-4*w:-4*w+4] == b"\xff" * 4
        for op, args in [(command, {"direction": direction}), ("history.undo", {}),
                         ("history.redo", {}), ("history.jump", {"direction": "undo", "steps": 1})]:
            changed = call(op, **args)
            assert any(r["x"] == 0 and r["y"] + r["height"] == h for r in changed["dirtyRegions"])
            if op in ("history.undo", "history.jump"):
                assert client.projection() == before
            else:
                assert client.projection() == before[5*w*4:] + bytes(5*w*4)
        call("document.close")


def check_clip_geometry(client: Client, directory: Path) -> None:
    call = client.call
    call("document.create", width=48, height=32, background="white")
    base = client.state["layers"][0]["id"]
    call("layer.translate", layerId=base, dx=12, dy=0)
    top = call("layer.create", name="Tint", fill="white")["layerId"]
    call("layer.fill", layerId=top, colorHex="#ff2200")
    call("layer.setMode", layerId=top, mode="normal-legacy")
    before = client.state
    call("layer.setClipping", layerId=top, clipped=True, error="INVALID_TARGET")
    assert call("document.snapshot")["snapshot"] == before
    call("layer.setMode", layerId=top, mode="normal")
    call("layer.setClipping", layerId=top, clipped=True)
    call("layer.setMode", layerId=top, mode="multiply")
    call("history.undo")
    before, pixels = client.state, client.projection()
    assert client.pixel(4, 4)[3] == 0
    call("layer.setClipping", layerId=top, clipped=True)
    for preview in (True, False):
        call("layer.setMode", layerId=base, layerIds=[base, top], mode="normal-legacy",
             preview=preview, error="INVALID_ARGUMENT")
        assert call("document.snapshot")["snapshot"] == before
        assert client.projection() == pixels
    call("history.redo")
    assert client.state["layers"][0]["clipped"] and client.pixel(4, 4)[3] == 0
    call("layer.setMode", layerId=top, mode="normal")
    before = client.state
    call("layer.rasterize", layerId=top)
    assert client.state == before
    call("layer.setClipping", layerId=top, clipped=False)
    assert client.pixel(4, 4).hex() == "ff2200ff"
    call("document.close")

    # The filter mask controls which pixels are inverted. Clipping limits
    # the resulting composite, even over a fully opaque background.
    call("document.create", width=48, height=32, background="white")
    base = call("layer.create", name="Base", fill="white")["layerId"]
    call("layer.translate", layerId=base, dx=12, dy=0)
    top = call("layer.create", name="Tint", fill="white")["layerId"]
    call("layer.fill", layerId=top, colorHex="#ff2200")
    call("layer.setClipping", layerId=top, clipped=True)
    call("select.rect", x=3, y=4, width=20, height=21)
    call("filter.mask", layerId=top, action="selection")
    call("select.clear")
    call("filter.applyStack", layerId=top, filters=[dict(operation="gegl:invert-gamma", properties={})])
    call("select.rect", x=1, y=1, width=3, height=4)
    selection, pixels = client.state["selection"], client.projection()
    assert client.pixel(1, 2).hex() == client.pixel(5, 8).hex() == "ffffffff"
    assert client.pixel(15, 8).hex() == "00ddffff" and client.pixel(33, 8).hex() == "ff2200ff"
    for command in ("layer.rasterize", "history.undo", "history.redo"):
        call(command, **({"layerId": top} if command == "layer.rasterize" else {}))
        layer = client.state["layers"][0]
        assert layer["clipped"] and bool(layer.get("hasFilterMask")) == (command == "history.undo")
        assert bool(layer["filters"]) == (command == "history.undo")
        assert client.state["selection"] == selection and client.projection() == pixels, command
    call("layer.setClipping", layerId=top, clipped=False)
    assert client.pixel(1, 2).hex() == "ff2200ff" and client.pixel(5, 8).hex() == "00ddffff"
    call("document.close")

    # Clipping must follow size changes and their undo entries.
    call = client.call
    base = call("document.create", width=64, height=255)["snapshot"]["layers"][0]["id"]
    call("layer.fill", layerId=base, colorHex="#0000ff")
    overlay = call("layer.create", kind="layer", name="Overlay", position=0)["layerId"]
    call("layer.fill", layerId=overlay, colorHex="#ff0000")
    call("layer.setClipping", layerId=overlay, clipped=True)
    for command, args, width, height in [
        ("image.rotate90", {"direction": "cw"}, 255, 64),
        ("history.undo", {}, 64, 255),
        ("history.redo", {}, 255, 64),
        ("image.scale", {"width": 290, "height": 110, "interpolation": "none"}, 290, 110),
        ("history.undo", {}, 255, 64),
        ("history.redo", {}, 290, 110),
    ]:
        call(command, **args)
        assert (client.state["width"], client.state["height"]) == (width, height)
        assert client.projection() == bytes((255, 0, 0, 255)) * (width * height), command
    call("document.close")

    # Clipping an opaque RGB layer adds alpha. Undo must restore the
    # original layer format along with the composite mode in one step.
    source = directory / "opaque.png"
    source.write_bytes(deep_png())
    base = call("document.importImage", path=str(source))["snapshot"]["layers"][0]["id"]
    for command, args in [("layer.rotate90", dict(direction="cw")),
                          ("paint.gradient", dict(startX=0, startY=8, endX=32, endY=8))]:
        before = client.state
        pixels = client.projection()
        call(command, layerId=base, **args)
        assert client.state["history"]["undoDepth"] == before["history"]["undoDepth"] + 1, command
        call("history.undo")
        assert client.state["layers"] == before["layers"] and client.projection() == pixels, command
    overlay = call("layer.duplicate", layerId=base)["layerId"]
    call("layer.fill", layerId=overlay, colorHex="#ff0000")
    original = client.state["layers"]
    assert not original[0]["hasAlpha"]
    call("layer.setLockContent", layerId=overlay, component="layer", locked=True)
    call("layer.setClipping", layerId=overlay, clipped=True, error="TARGET_LOCKED")
    call("layer.setLockContent", layerId=overlay, component="layer", locked=False)
    call("layer.setClipping", layerId=overlay, clipped=True)
    assert client.pixel(8, 8) == bytes((255, 0, 0, 255))
    call("history.undo")
    assert client.state["layers"] == original
    call("document.close")


def main() -> None:
    if len(sys.argv) < 2:
        sys.exit("Usage: test_v121_regressions.py <gimp-next-worker>")
    worker_bin = Path(sys.argv[1]).resolve()

    with tempfile.TemporaryDirectory(prefix="nc-v121-reg-") as tmp:
        tmp_dir = Path(tmp)
        with subprocess.Popen(
            [str(worker_bin)],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            env=dict(os.environ, G_DEBUG="fatal-warnings"),
        ) as proc:
            try:
                client = Client(proc)
                check_channel_blending(client, tmp_dir)
                check_layer_comps(client, tmp_dir)
                check_comp_history_and_canvas(client, tmp_dir)
                check_production_tools(client, tmp_dir)
                check_editable_fill_layers(client, tmp_dir)
                check_fill_transforms(client, tmp_dir)
                check_retouch(client, tmp_dir)
                check_guided_selections(client, tmp_dir)
                check_selection_channels(client, tmp_dir)
                check_rgb_effects(client, tmp_dir)
                check_lut_edits(client, tmp_dir)
                check_merge_effects(client, tmp_dir)
                check_filter_mask_alignment(client, tmp_dir)
                check_live_effects(client, tmp_dir)
                check_smart_objects(client, tmp_dir)
                check_preview_masks(client, tmp_dir)
                check_sampled_brush(client)
                check_cancel_selected_paint(client)
                check_offset_transforms(client)
                check_clip_geometry(client, tmp_dir)
                check_shape_edits(client, tmp_dir)
                check_shape_transforms(client, tmp_dir)
                check_shape_pixel_edits(client, tmp_dir)
                check_masked_text(client, tmp_dir)
                check_rotated_text(client, tmp_dir)
                check_color_modes(client, tmp_dir)
                check_indexed_options(client, tmp_dir)
                check_png8_export(client, tmp_dir)
                check_editor_workflows(client, tmp_dir)
                check_copy_effects(client)
                check_indexed_profiles(client, tmp_dir)
                check_webp_profile(client, tmp_dir)
                check_soft_proof(client, tmp_dir)
                check_nested_selection(client)
                check_rgbe_scanlines(client, tmp_dir)
                check_mask_png_coverage(client, tmp_dir)
                check_clipboard_precision(client, tmp_dir)
                check_mask_clipboard(client, tmp_dir)
                from test_project_delivery import check_board_delivery, check_solstice_delivery
                check_solstice_delivery(client, tmp_dir)
                check_board_delivery(client, tmp_dir)
                check_layer_export_destinations(client, tmp_dir)
                check_other_open_files(client, tmp_dir)

                created = client.call(
                    "document.create",
                    name="V121Reg",
                    width=64,
                    height=64,
                    background="white",
                )
                base_layer = created["snapshot"]["layers"][0]["id"]

                # D8: Wrong JSON types for string fields must return structured errors and NOT SIGSEGV
                bad_calls = [
                    ("document.create", {"name": "Bad", "width": 32, "height": 32, "background": 123}),
                    ("layer.create", {"kind": None, "name": "BadKind"}),
                    ("layer.setMode", {"layerId": base_layer, "mode": 42}),
                    ("image.convertMode", {"mode": None}),
                    ("image.convertPrecision", {"precision": 99}),
                    ("layer.addAdjustment", {"kind": None}),
                ]
                for cmd, args in bad_calls:
                    client.call(cmd, error="INVALID_ARGUMENT", **args)
                    assert proc.poll() is None, f"D8 worker crashed on {cmd}({args})!"

                # Verify worker still alive & responsive after malformed calls
                ping = client.call("session.ping")
                assert ping.get("pong") is True

                # Fill base layer mid-gray so tonal adjustments like Color Balance visibly shift RGB channels
                client.call("layer.fill", layerId=base_layer, colorHex="#808080")

                # F8: hue-saturation & color-balance adjustment layers must succeed and attach live filters
                hs = client.call(
                    "layer.addAdjustment",
                    kind="hue-saturation",
                    afterLayerId=base_layer,
                )
                hs_id = hs["layerId"]
                hs_node = next(l for l in hs["snapshot"]["layers"] if l["id"] == hs_id)
                assert len(hs_node.get("filters", [])) >= 1, f"F8 hue-saturation attached no filter: {hs_node}"
                assert hs_node["filters"][0]["operation"] == "gegl:hue-chroma", hs_node["filters"]

                cb = client.call(
                    "layer.addAdjustment",
                    kind="color-balance",
                    afterLayerId=hs_id,
                )
                cb_id = cb["layerId"]
                cb_fid = cb["filterId"]
                cb_node = next(l for l in cb["snapshot"]["layers"] if l["id"] == cb_id)
                assert len(cb_node.get("filters", [])) >= 1, f"F8 color-balance attached no filter: {cb_node}"
                assert cb_node["filters"][0]["operation"] == "gimp:color-balance", cb_node["filters"]
                assert cb_node["filters"][0]["properties"].get("range") == "midtones", cb_node["filters"][0]

                # v1.2.2: Color Balance filter properties must be live-editable and actually shift rendered pixels!
                before_px = client.call("color.sample", x=32, y=32)
                cb_rev = client.call(
                    "filter.revise",
                    layerId=cb_id,
                    filterId=cb_fid,
                    properties={
                        "range": "midtones",
                        "cyanRed": 0.9,
                        "magentaGreen": -0.5,
                        "yellowBlue": -0.6,
                        "preserveLuminosity": False,
                    },
                )
                cb_rev_node = next(l for l in cb_rev["snapshot"]["layers"] if l["id"] == cb_id)
                cb_props = cb_rev_node["filters"][0]["properties"]
                assert abs(float(cb_props["cyanRed"]) - 0.9) < 0.01, cb_props
                assert abs(float(cb_props["yellowBlue"]) - (-0.6)) < 0.01, cb_props
                after_px = client.call("color.sample", x=32, y=32)
                br, bg, bb = before_px["srgb8"][:3]
                ar, ag, ab = after_px["srgb8"][:3]
                assert ar > br + 25 and ar > ab + 35, (
                    f"Color Balance revise did not affect rendered pixels! before={before_px['srgb8']}, after={after_px['srgb8']}"
                )
                cb = cb_rev

                # F10: Invalid afterLayerId / layerId must fail cleanly without mutating document
                rev_before = cb["snapshot"]["revision"]
                n_layers_before = len(cb["snapshot"]["layers"])
                for cmd, args in [
                    ("layer.addAdjustment", {"kind": "exposure", "afterLayerId": "nonexistent-layer"}),
                    ("image.frequencySeparation", {"layerId": "nonexistent-layer", "radius": 3.0}),
                    ("select.byRange", {"layerId": "nonexistent-layer", "range": "highlights"}),
                ]:
                    client.call(cmd, error="INVALID_TARGET", **args)
                snap_after = client.call("document.snapshot")["snapshot"]
                assert snap_after["revision"] == rev_before, "F10 failed command mutated revision"
                assert len(snap_after["layers"]) == n_layers_before, "F10 failed command mutated layer list"

                # F9: groupSelected must preserve top-to-bottom stack order even when IDs are supplied bottom-to-top
                l_a = client.call("layer.create", kind="layer", name="BottomA", position=0)["layerId"]
                l_b = client.call("layer.create", kind="layer", name="TopB", position=0)["layerId"]
                # Stack top-to-bottom is [TopB, BottomA, ...]; pass reversed click order [BottomA, TopB]
                grp = client.call(
                    "layer.groupSelected",
                    layerIds=[l_a, l_b],
                    name="OrderedGroup",
                )
                grp_id = grp.get("groupId") or grp.get("layerId")
                assert grp_id, f"Missing group ID in {grp}"
                grp_node = next(l for l in grp["snapshot"]["layers"] if l["id"] == grp_id)
                child_names = [c["name"] for c in grp_node["children"]]
                assert child_names == ["TopB", "BottomA"], f"F9 expected ['TopB', 'BottomA'], got {child_names}"

                # F11: shape.update omitting optional fields must preserve existing fill/stroke without UAF
                sh = client.call(
                    "shape.create",
                    kind="rounded-rect",
                    x=8,
                    y=8,
                    width=32,
                    height=24,
                    fillHex="#12ab34",
                    strokeHex="#ff0088",
                    strokeWidth=3.0,
                    cornerRadius=6.0,
                )
                sh_id = sh["layerId"]
                sh2 = client.call(
                    "shape.update",
                    layerId=sh_id,
                    cornerRadius=12.0,
                )
                sh_node = next(l for l in sh2["snapshot"]["layers"] if l["id"] == sh_id)
                shape_meta = sh_node.get("shape") or {}
                assert shape_meta.get("fillHex") == "#12ab34", f"F11 corrupted fillHex: {shape_meta}"
                assert shape_meta.get("strokeHex") == "#ff0088", f"F11 corrupted strokeHex: {shape_meta}"
                assert abs(float(shape_meta.get("cornerRadius", 0)) - 12.0) < 0.01, shape_meta

                # F12: mask.fromPng must write linear Y u8 (50% gray == 128, not gamma-crushed ~55)
                gray_png = tmp_dir / "gray128.png"
                make_solid_png(gray_png, 64, 64, (128, 128, 128, 255))
                m_layer = client.call("layer.create", kind="layer", name="MaskLinearTest", position=0)["layerId"]
                client.call(
                    "mask.fromPng",
                    layerId=m_layer,
                    path=str(gray_png),
                )
                mask_raw = tmp_dir / "mask_out.gray"
                client.call(
                    "layer.exportPng",
                    layerId=m_layer,
                    path=str(mask_raw),
                    raw=True,
                    mask=True,
                    bitDepth=8,
                )
                exported = mask_raw.read_bytes()
                assert len(exported) == 64 * 64
                center_val = exported[32 * 64 + 32]
                assert 126 <= center_val <= 130, f"F12 expected linear mask ~128, got {center_val} (gamma crush!)"

                # v1.2.2-A: Clipping mask MUST visibly clip to the base layer alpha even over an opaque white background!
                clip_doc = client.call(
                    "document.create",
                    name="ClipOverOpaqueBg",
                    width=64,
                    height=64,
                    background="white",
                )
                clip_bg = clip_doc["snapshot"]["layers"][0]["id"]
                client.call("layer.fill", layerId=clip_bg, colorHex="#ffffff")
                # Verify background is genuinely opaque white before testing clipping
                bg_check = client.call("color.sample", x=5, y=5)["srgb8"]
                assert bg_check == [255, 255, 255, 255], f"Expected opaque white bg, got {bg_check}"
                # Create a transparent subject layer with an opaque blue 20x20 square centered at (22, 22)
                subj_png = tmp_dir / "subj20.png"
                make_solid_png(subj_png, 20, 20, (0, 64, 255, 255))
                subj_res = client.call(
                    "layer.pastePng",
                    path=str(subj_png),
                    name="SubjectSquare",
                    x=22,
                    y=22,
                )
                # Create a solid red 64x64 overlay above SubjectSquare and clip it to SubjectSquare
                ov_id = client.call("layer.create", kind="layer", name="RedOverlay", position=0)["layerId"]
                client.call("layer.fill", layerId=ov_id, colorHex="#ff0000")
                client.call("layer.setClipping", layerId=ov_id, clipped=True)

                inside = client.call("color.sample", x=32, y=32)["srgb8"]
                outside = client.call("color.sample", x=5, y=5)["srgb8"]
                assert client.call("layer.pickAt", x=32.5, y=32.5)["layerId"] == ov_id
                assert client.call("layer.pickAt", x=5.5, y=5.5)["layerId"] == clip_bg
                assert inside[0] > 230 and inside[1] < 25 and inside[2] < 25, (
                    f"Clipped overlay inside base square should be RED, got {inside}"
                )
                assert outside[0] > 240 and outside[1] > 240 and outside[2] > 240, (
                    f"Clipped overlay outside base square over opaque white bg MUST be WHITE (not leaked red!), got {outside}"
                )
                # Batch opens XCF without registering an editor tab. Compare all pixels.
                clip_xcf = tmp_dir / "clipped.xcf"
                clip_png = tmp_dir / "clipped.png"
                client.call("document.saveCopy", destPath=str(clip_xcf))
                before_batch = client.state
                expected_pixels = client.projection()
                client.call("batch.resizeExport", inputPath=str(clip_xcf), destPath=str(clip_png), format="png")
                client.call("document.importImage", path=str(clip_png))
                assert client.projection() == expected_pixels
                client.call("document.close")
                client.state = before_batch
                # Unclipping must non-destructively restore full red overlay outside the square
                client.call("layer.setClipping", layerId=ov_id, clipped=False)
                assert client.call("layer.pickAt", x=5.5, y=5.5)["layerId"] == ov_id
                outside_unclipped = client.call("color.sample", x=5, y=5)["srgb8"]
                assert outside_unclipped[0] > 230 and outside_unclipped[1] < 25, (
                    f"Unclipped overlay should restore full red, got {outside_unclipped}"
                )

                # v1.2.2-B: Sideways phone photo (EXIF Orientation = 6 -> 90 deg CW) must auto-rotate upright on import!
                orient_doc = client.call("document.create", name="SidewaysSrc", width=40, height=20, background="white")
                orient_layer = orient_doc["snapshot"]["layers"][0]["id"]
                client.call("layer.fill", layerId=orient_layer, colorHex="#0000ff")
                client.call("select.rect", x=0, y=0, width=20, height=20)
                client.call("layer.fill", layerId=orient_layer, colorHex="#ff0000")
                client.call("select.clear")
                raw_jpg = tmp_dir / "raw_40x20.jpg"
                client.call("document.exportImage", destPath=str(raw_jpg), format="jpeg", quality=98)
                check_batch_metadata(client, raw_jpg)
                check_jfif_resolution(client, tmp_dir)
                exif_jpg = tmp_dir / "sideways_exif6.jpg"
                exif_jpg.write_bytes(inject_exif_orientation_jpeg(raw_jpg.read_bytes(), 6))

                imp_rot = client.call("document.importImage", path=str(exif_jpg))
                rot_snap = imp_rot["snapshot"]
                assert (rot_snap["width"], rot_snap["height"]) == (20, 40), (
                    f"EXIF Orientation=6 40x20 JPEG must rotate to 20x40 upright, got {rot_snap['width']}x{rot_snap['height']}"
                )
                top_px = client.call("color.sample", x=10, y=5)["srgb8"]
                bot_px = client.call("color.sample", x=10, y=35)["srgb8"]
                assert top_px[0] > 200 and top_px[2] < 60, f"Rotated top should be RED (left half rotated 90 CW), got {top_px}"
                assert bot_px[2] > 200 and bot_px[0] < 60, f"Rotated bottom should be BLUE, got {bot_px}"

                # v1.2.2-C: 32-bit float TIFF must import at 32-bit float precision (NOT 8-bit!) preserving HDR > 1.0
                hdr_tif = tmp_dir / "hdr_float32.tif"
                make_float32_rgb_tiff(hdr_tif, 32, 32, (2.5, 0.5, 0.25))
                imp_tif = client.call("document.importImage", path=str(hdr_tif))
                tif_snap = imp_tif["snapshot"]
                assert tif_snap["precision"] in ("float-linear", "float-non-linear"), (
                    f"32-bit float TIFF must open at 32-bit float precision, got {tif_snap['precision']}"
                )
                hdr_px = client.call("color.sample", x=8, y=8)["documentRgba"]
                assert hdr_px[0] > 2.0 and abs(hdr_px[1] - 0.5) < 0.05, (
                    f"32-bit float TIFF must preserve HDR values > 1.0, got {hdr_px}"
                )
                check_hdr_exports(client, hdr_tif)

                # v1.4.2-A: Non-undoable blend mode hover preview + baselineMode commit (preserves Redo & Undo!)
                ux_doc = client.call(
                    "document.create",
                    name="UxParityV142",
                    width=64,
                    height=64,
                    background="white",
                )
                ux_layer = ux_doc["snapshot"]["layers"][0]["id"]
                client.call("layer.fill", layerId=ux_layer, colorHex="#808080")
                client.call("layer.rename", layerId=ux_layer, name="RenamedBeforeUndo")
                client.call("history.undo")  # puts "Rename layer" on Redo stack
                hist_before = client.call("history.list")
                assert len(hist_before["redo"]) >= 1, f"Expected redo entry before blend preview: {hist_before}"
                undo_depth_before = len(hist_before["undo"])

                # Hover preview 3 blend modes with preview=True: must NOT alter undo/redo stack!
                for m in ("multiply", "screen", "overlay"):
                    prev_snap = client.call("layer.setMode", layerId=ux_layer, mode=m, preview=True)["snapshot"]
                    assert prev_snap["layers"][0]["mode"] == m
                hist_during = client.call("history.list")
                assert len(hist_during["undo"]) == undo_depth_before, f"preview=True polluted undo: {hist_during}"
                assert len(hist_during["redo"]) == len(hist_before["redo"]), f"preview=True cleared redo: {hist_during}"

                # Commit blend mode with baselineMode="normal": ONE undo step reverts straight to "normal"
                client.call("layer.setMode", layerId=ux_layer, mode="difference", baselineMode="normal")
                after_undo_blend = client.call("history.undo")["snapshot"]
                assert after_undo_blend["layers"][0]["mode"] == "normal", (
                    f"Single undo after baselineMode commit must restore normal, got {after_undo_blend['layers'][0]['mode']}"
                )

                # v1.4.2-B: paint.begin opacity + paint.commit replicas (Symmetry/Wrap) = 1 single Undo step!
                undo_before_sym = len(client.call("history.list")["undo"])
                beg = client.call(
                    "paint.begin",
                    layerId=ux_layer,
                    component="layer",
                    tool="brush",
                    brushSize=8.0,
                    hardness=1.0,
                    pressureToOpacity=False,
                    opacity=0.5,
                    colorHex="#ff0000",
                    coords={"x": 12.0, "y": 12.0, "pressure": 1.0},
                )
                sid = beg["strokeId"]
                client.call("paint.append", strokeId=sid, points=[{"x": 14.0, "y": 12.0, "pressure": 1.0, "timeMs": 10}])
                client.call(
                    "paint.commit",
                    strokeId=sid,
                    replicas=[
                        [{"x": 52.0, "y": 12.0, "pressure": 1.0, "timeMs": 0}, {"x": 50.0, "y": 12.0, "pressure": 1.0, "timeMs": 10}],
                        [{"x": 12.0, "y": 52.0, "pressure": 1.0, "timeMs": 0}, {"x": 14.0, "y": 52.0, "pressure": 1.0, "timeMs": 10}],
                    ],
                )
                # Both primary and mirrored replica pixels must have been painted!
                p_main = client.call("color.sample", x=12, y=12)["srgb8"]
                p_rep = client.call("color.sample", x=52, y=12)["srgb8"]
                assert p_main[0] > p_main[2] + 30 and p_rep[0] > p_rep[2] + 30, (
                    f"Symmetry replica stroke did not paint both points: main={p_main}, rep={p_rep}"
                )
                undo_after_sym = len(client.call("history.list")["undo"])
                assert undo_after_sym == undo_before_sym + 1, (
                    f"Symmetry stroke with replicas must consume 1 undo step, got {undo_after_sym - undo_before_sym}"
                )
                client.call("history.undo")
                p_rep_undone = client.call("color.sample", x=52, y=12)["srgb8"]
                assert abs(p_rep_undone[0] - p_rep_undone[2]) < 5, (
                    f"Single undo must revert replica pixels too, got {p_rep_undone}"
                )

                # v1.4.2-C: layer.fill & paint.bucketFill & paint.gradient targeting mask component!
                client.call("mask.add", layerId=ux_layer, init="white")
                client.call("layer.fill", layerId=ux_layer, component="mask", colorHex="#000000")
                mask_raw2 = tmp_dir / "mask_filled.gray"
                client.call("layer.exportPng", layerId=ux_layer, path=str(mask_raw2), raw=True, mask=True, bitDepth=8)
                assert mask_raw2.read_bytes()[32 * 64 + 32] < 5, "layer.fill on mask failed to fill black"
                client.call("paint.bucketFill", layerId=ux_layer, component="mask", x=32, y=32, colorHex="#ffffff", threshold=20.0)
                client.call("layer.exportPng", layerId=ux_layer, path=str(mask_raw2), raw=True, mask=True, bitDepth=8)
                assert mask_raw2.read_bytes()[32 * 64 + 32] > 250, "paint.bucketFill on mask failed to fill white"
                client.call(
                    "paint.gradient",
                    layerId=ux_layer,
                    component="mask",
                    startX=0.0,
                    startY=32.0,
                    endX=63.0,
                    endY=32.0,
                    fgHex="#000000",
                    bgHex="#ffffff",
                    shape="linear",
                )
                client.call("layer.exportPng", layerId=ux_layer, path=str(mask_raw2), raw=True, mask=True, bitDepth=8)
                grad_bytes = mask_raw2.read_bytes()
                assert grad_bytes[32 * 64 + 2] < 40 and grad_bytes[32 * 64 + 61] > 215, (
                    f"paint.gradient on mask failed: left={grad_bytes[32 * 64 + 2]}, right={grad_bytes[32 * 64 + 61]}"
                )

                # v1.4.2-D: layer.duplicate with dx/dy & layer.setTransform with offsetX/offsetY = 1 Undo step each!
                undo_before_dup = len(client.call("history.list")["undo"])
                dup_res = client.call("layer.duplicate", layerId=ux_layer, dx=10, dy=15)
                dup_id = dup_res["layerId"]
                dup_node = next(l for l in dup_res["snapshot"]["layers"] if l["id"] == dup_id)
                assert dup_node["offsetX"] == 10 and dup_node["offsetY"] == 15, f"Duplicate offset wrong: {dup_node}"
                assert len(client.call("history.list")["undo"]) == undo_before_dup + 1

                undo_before_xf = len(client.call("history.list")["undo"])
                xf_res = client.call(
                    "layer.setTransform",
                    layerId=dup_id,
                    scaleX=0.5,
                    scaleY=0.5,
                    offsetX=4,
                    offsetY=6,
                    allowResample=True,
                )
                xf_node = next(l for l in xf_res["snapshot"]["layers"] if l["id"] == dup_id)
                assert xf_node["offsetX"] == 4 and xf_node["offsetY"] == 6, f"setTransform offset wrong: {xf_node}"
                assert len(client.call("history.list")["undo"]) == undo_before_xf + 1

                proc.stdin.close()
                assert proc.wait(timeout=60) == 0, proc.returncode
            finally:
                if proc.poll() is None:
                    proc.kill()

    print("V121_WORKER_REGRESSIONS_PASS (D8, F8, F9, F10, F11, F12 verified)")


if __name__ == "__main__":
    main()
