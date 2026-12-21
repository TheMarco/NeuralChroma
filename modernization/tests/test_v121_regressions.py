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
    """The internal clip filter must follow size changes and their undo entries."""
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
                check_cancel_selected_paint(client)
                check_offset_transforms(client)
                check_clip_geometry(client, tmp_dir)
                check_shape_edits(client, tmp_dir)
                check_masked_text(client, tmp_dir)
                check_rotated_text(client, tmp_dir)
                check_color_modes(client, tmp_dir)
                check_indexed_profiles(client, tmp_dir)
                check_webp_profile(client, tmp_dir)
                check_soft_proof(client, tmp_dir)
                check_nested_selection(client)
                check_rgbe_scanlines(client, tmp_dir)
                check_mask_png_coverage(client, tmp_dir)
                check_clipboard_precision(client, tmp_dir)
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
