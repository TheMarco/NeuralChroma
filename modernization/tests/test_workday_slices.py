#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Workday web-slice layout persistence against the live gimp-next-worker binary.

Covers: shrinking the canvas must not wipe surviving slices. Snapshots clip
partially out-of-bounds slices to the canvas and omit fully off-canvas ones
individually, preserving order and metadata. Strict validation stays in place
for user save (document.slices) and export (document.exportRegion), including
duplicates and sizes. Mirrors check_web_regions in test_v121_regressions.py.
"""

import struct
from pathlib import Path

from test_m4_acceptance import Client


def check_workday_slices(client: Client, td: Path) -> None:
    call = client.call
    base = call("document.create", width=50, height=42, background="white")["snapshot"]["layers"][0]["id"]
    call("layer.fill", layerId=base, colorHex="#3388aa")
    hero = dict(id="hero", name="Hero", x=4, y=3, width=22, height=20, format="png", quality=90)
    edge = dict(id="edge", name="Edge", x=40, y=32, width=10, height=10, format="png", quality=90)
    slices = [hero, edge]
    call("document.slices", slices=slices)
    assert client.state["webSlices"] == slices
    # Strict user save still rejects overflow, duplicates and bad sizes.
    call("document.slices", slices=[dict(hero, width=51)], error="INVALID_ARGUMENT")
    call("document.slices", slices=[hero, dict(edge, id="hero")], error="INVALID_ARGUMENT")
    call("document.slices", slices=[dict(hero, quality=0)], error="INVALID_ARGUMENT")
    assert client.state["webSlices"] == slices
    # Strict export still rejects out-of-bounds regions.
    bounds = {k: hero[k] for k in ("x", "y", "width", "height", "format", "quality")}
    call("document.exportRegion", destPath=str(td / "hero.png"), **bounds)
    call("document.exportRegion", destPath=str(td / "bad.png"),
         **dict(bounds, width=51), error="INVALID_ARGUMENT")
    assert client.state["webSlices"] == slices
    # Translate both axes. Hero clips at top and left, edge is fully hidden.
    call("image.crop", x=10, y=8, width=28, height=24)
    partial = dict(hero, x=0, y=0, width=16, height=15)
    assert client.state["webSlices"] == [partial]
    call("document.slices", slices=[partial])  # no spurious undo step
    call("history.undo")
    assert client.state["webSlices"] == slices
    call("history.redo")
    renamed = dict(partial, name="Banner", quality=80)
    call("document.slices", slices=[renamed])
    call("document.slices", slices=[renamed, dict(partial, id="edge")], error="INVALID_ARGUMENT")
    call("document.save", destPath=str(td / "partial.xcf"))
    call("image.resizeCanvas", width=50, height=42, offsetX=10, offsetY=8)
    restored = [dict(hero, name="Banner", quality=80), edge]
    assert client.state["webSlices"] == restored
    for expected in [[renamed], [partial], slices]:
        call("history.undo")
        assert client.state["webSlices"] == expected
    call("image.scale", width=100, height=126)
    assert client.state["webSlices"] == [
        dict(s, x=s["x"]*2, y=s["y"]*3, width=s["width"]*2, height=s["height"]*3) for s in slices
    ]
    call("history.undo")
    call("image.flip", direction="horizontal")
    assert client.state["webSlices"] == [dict(hero, x=24), dict(edge, x=0)]
    call("history.undo")
    call("image.rotate90", direction="cw")
    assert client.state["webSlices"] == [
        dict(hero, x=19, y=4, width=20, height=22), dict(edge, x=0, y=40)
    ]
    call("history.undo")
    assert client.state["webSlices"] == slices
    # Shrinking subpixel slices must not hide the last pixel, or move a
    # cropped-away slice from just outside the top left back onto the canvas.
    first = dict(hero, x=0, y=0, width=1, height=1)
    last = dict(edge, x=49, y=41, width=1, height=1)
    crossing = dict(hero, id="crossing", x=0, y=0, width=2, height=2)
    clipped = dict(edge, id="clip", x=43, y=35, width=7, height=7)
    call("document.slices", slices=[first, last, crossing, clipped])
    call("image.crop", x=1, y=1, width=43, height=35)
    corner = dict(crossing, width=1, height=1)
    before_scale = [corner, dict(clipped, x=42, y=34, width=1, height=1)]
    assert client.state["webSlices"] == before_scale
    call("image.scale", width=5, height=4)
    scaled = [corner, dict(clipped, x=4, y=3, width=1, height=1)]
    assert client.state["webSlices"] == scaled, client.state["webSlices"]
    call("history.undo")
    assert client.state["webSlices"] == before_scale
    call("history.redo")
    assert client.state["webSlices"] == scaled
    call("image.resizeCanvas", width=7, height=6, offsetX=1, offsetY=1)
    assert client.state["webSlices"] == [
        first, dict(last, x=6, y=5), crossing, dict(clipped, x=5, y=4, width=2, height=2)
    ]
    for _ in range(4):
        call("history.undo")
    assert client.state["webSlices"] == slices
    # Content-aware resize keeps x=2..47, with no uniform scaling.
    # Include the top bit of a 64-slice membership mask.
    many = [dict(hero, id=str(i)) for i in range(63)] + [edge]
    call("document.slices", slices=many)
    seam = td / "slice-seams.bin"
    seam.write_bytes(b"".join(struct.pack("<I", y*50 + x+2) for y in range(42) for x in range(46)))
    call("layer.applyRetarget", layerId=base, kind="scale", path=str(seam),
         width=46, height=42, resizeCanvas=True)
    assert client.state["webSlices"] == [dict(s, x=2) for s in many[:-1]] + [dict(edge, x=38, width=8)]
    call("history.undo")
    assert client.state["webSlices"] == many
    call("history.undo")
    assert client.state["webSlices"] == slices
    # Shrink so edge falls fully off-canvas: hero survives, edge is omitted.
    cropped = call("image.crop", x=0, y=0, width=30, height=42)["snapshot"]
    assert (cropped["width"], cropped["height"]) == (30, 42)
    assert client.state["webSlices"] == [hero]
    call("history.undo")
    assert client.state["webSlices"] == slices
    call("history.redo")
    assert client.state["webSlices"] == [hero]
    # Partial overlap is intersected with the canvas, order and metadata kept.
    call("history.undo")
    cropped = call("image.crop", x=0, y=0, width=45, height=42)["snapshot"]
    assert (cropped["width"], cropped["height"]) == (45, 42)
    clipped = [hero, dict(edge, width=5)]
    assert client.state["webSlices"] == clipped
    # Save preserves the surviving layout without editing it.
    call("document.save", destPath=str(td / "workday.xcf"))
    assert client.state["webSlices"] == clipped
    call("document.close")
    call("document.open", path=str(td / "workday.xcf"))
    assert client.state["webSlices"] == clipped
    # Strict writes still enforced after reopen.
    call("document.slices", slices=[dict(hero, width=51)], error="INVALID_ARGUMENT")
    call("document.slices", slices=[hero, dict(edge, id="hero")], error="INVALID_ARGUMENT")
    assert client.state["webSlices"] == clipped
    call("document.close")
    call("document.open", path=str(td / "partial.xcf"))
    assert client.state["webSlices"] == [renamed]
    call("image.resizeCanvas", width=50, height=42, offsetX=10, offsetY=8)
    assert client.state["webSlices"] == restored
    call("document.close")
