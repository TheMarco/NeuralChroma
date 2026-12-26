#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Workday Patch check: HDR float patch with adaptation, undo, bounded LDR result."""

import struct
from pathlib import Path

from test_m4_acceptance import Client


def make_hdr_halves_tiff(path: Path, width: int, height: int,
                         left: tuple, right: tuple) -> None:
    """Uncompressed 32-bit IEEE float RGB TIFF; left/right halves differ for patch."""
    rows = b"".join(
        struct.pack("<%df" % (3 * width),
                    *[c for x in range(width) for c in (left if x < width // 2 else right)])
        for _ in range(height)
    )
    bps_offset, sf_offset, data_offset = 134, 140, 146
    entries = [
        (256, 4, 1, width), (257, 4, 1, height), (258, 3, 3, bps_offset),
        (259, 3, 1, 1), (262, 3, 1, 2), (273, 4, 1, data_offset),
        (277, 3, 1, 3), (278, 4, 1, height), (279, 4, 1, len(rows)), (339, 3, 3, sf_offset),
    ]
    out = bytearray(b"II" + struct.pack("<HI", 42, 8))
    out.extend(struct.pack("<H", len(entries)))
    for tag, typ, cnt, val in entries:
        out.extend(struct.pack("<HHII", tag, typ, cnt, val))
    out.extend(struct.pack("<I", 0))
    out.extend(struct.pack("<HHH", 32, 32, 32))
    out.extend(struct.pack("<HHH", 3, 3, 3))
    out.extend(rows)
    path.write_bytes(bytes(out))


def check_workday_patch(client: Client, td: Path) -> None:
    """HDR patch with adaptation preserves out-of-range light; LDR stays bounded."""
    call = client.call
    src = td / "workday-hdr.tif"
    left, right = (3.0, -0.5, 0.5), (0.25, 0.5, 1.5)
    make_hdr_halves_tiff(src, 32, 32, left, right)
    snap = call("document.importImage", path=str(src))["snapshot"]
    assert snap["precision"] in ("float-linear", "float-non-linear"), snap["precision"]
    layer = snap["layers"][0]["id"]
    if not snap["layers"][0]["hasAlpha"]:
        call("layer.addAlpha", layerId=layer)
    before = client.sample(8, 8)["documentRgba"]
    assert before[0] > 2.0 and before[1] < 0.0, before
    call("select.rect", x=4, y=4, width=8, height=8)
    call("layer.fill", layerId=layer, colorHex="#ff0000")
    filled = client.sample(8, 8)["documentRgba"]
    call("layer.retouch", layerId=layer, kind="patch", dx=16, dy=0, adaptation=1)
    got = client.sample(8, 8)["documentRgba"]
    # shift = 1.0 * mean(dest - source) at the boundary: R 0.25+2.75, G 0.5-1.0, B 1.5-1.0.
    assert got[0] > 2.0, got
    assert got[1] < -0.1, got
    assert abs(got[2] - 0.5) < 0.05, got
    call("history.undo")
    assert client.sample(8, 8)["documentRgba"] == filled
    call("history.undo")
    assert client.sample(8, 8)["documentRgba"] == before
    call("document.close")

    # Bounded normal result on an integer image keeps the historical clamp.
    call("document.create", width=32, height=32, background="white")
    layer = client.state["layers"][0]["id"]
    call("select.rect", x=4, y=4, width=8, height=8)
    call("layer.fill", layerId=layer, colorHex="#ff0000")
    call("layer.retouch", layerId=layer, kind="patch", dx=12, dy=0, adaptation=1)
    px = client.pixel(8, 8)
    assert px[1] == 255 and all(0 <= v <= 255 for v in px), px
    call("history.undo")
    assert client.pixel(8, 8)[0] == 255
    call("document.close")
