#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""W1 illustration workflow and A05 print-size/export checks, using protocol v1."""

import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile
import zlib

from test_worker_protocol import HEADER, read_exact


PNG = b"\x89PNG\r\n\x1a\n"
ART = b"\xd0\x28\x40"
EMPTY = dict(empty=True, canReselect=False, x=0, y=0, width=0, height=0)


def illustration():
    def chunk(kind, data):
        return struct.pack(">I", len(data)) + kind + data + struct.pack(">I", zlib.crc32(kind + data))

    # RGB without alpha. A solid red rectangle sits inside a connected white border.
    header = struct.pack(">IIBBBBB", 240, 180, 8, 2, 0, 0, 0)
    white = b"\xff\xff\xff"
    rows = [white * 240 if y < 30 or y >= 150 else white * 40 + ART * 160 + white * 40
            for y in range(180)]
    pixels = zlib.compress(b"".join(b"\0" + row for row in rows))
    return PNG + chunk(b"IHDR", header) + chunk(b"IDAT", pixels) + chunk(b"IEND", b"")


def check_png(path, depth):
    data = path.read_bytes()
    assert data.startswith(PNG)
    pos = len(PNG)
    chunks = []
    while pos < len(data):
        size, kind = struct.unpack_from(">I4s", data, pos)
        end = pos + 8 + size
        payload = data[pos + 8:end]
        assert zlib.crc32(kind + payload) == struct.unpack_from(">I", data, end)[0], kind
        if kind == b"IHDR":
            assert struct.unpack_from(">IIBB", payload) == (450, 540, depth, 6)  # RGBA
        if kind == b"pHYs":
            ppm = round(150 / 0.0254)
            assert struct.unpack(">IIB", payload) == (ppm, ppm, 1)
        chunks.append(kind)
        pos = end + 4
    assert chunks[0] == b"IHDR" and chunks[-1] == b"IEND"
    assert chunks.count(b"pHYs") == 1 and chunks.index(b"pHYs") < chunks.index(b"IDAT")


class Workflow:
    """Track the returned revision, including across canvas changes and reopens."""

    def __init__(self, process):
        self.process = process
        self.state = {}
        self.sequence = 0

    def call(self, command, *, error=None, **args):
        self.sequence += 1
        request = dict(protocol=1, session="m3", requestId=str(self.sequence),
                       document=self.state.get("document"), incarnation=self.state.get("incarnation", 0),
                       baseRevision=self.state.get("revision", -1), command=command, arguments=args)
        message = json.dumps(request, ensure_ascii=False).encode()
        self.process.stdin.write(HEADER.pack(len(message), 0) + message)
        self.process.stdin.flush()
        pipe = self.process.stdout
        size, length = HEADER.unpack(read_exact(pipe, HEADER.size))
        response = json.loads(read_exact(pipe, size))
        assert response["requestId"] == request["requestId"]
        assert response["ok"] == (error is None), (command, response)
        if error:
            assert not length and response["error"]["code"] == error, response
            return
        data = response["data"]
        if command == "projection.readRect":
            assert data["format"] == "RGBA8" and length == args["width"] * args["height"] * 4
            return read_exact(pipe, length)
        assert not length
        if "snapshot" in data:
            state = data["snapshot"]
            if command in ("document.open", "document.importImage"):
                for key in ("document", "incarnation", "revision"):
                    assert data[key] == state[key]
            elif not command.startswith("document.") and command not in ("mask.setShow", "opacity.cancel"):
                if command == "image.setResolution" and all(
                    abs(args[key] - self.state[key]) < 1e-5 for key in ("resolutionX", "resolutionY")
                ):
                    assert state == self.state
                else:
                    assert state["revision"] == self.state["revision"] + 1, command
                if command != "image.setResolution":
                    assert isinstance(data["dirtyRegions"], list)
            self.state = state
        if command == "document.close":
            self.state = {}
        return data

    def pixel(self, x, y):
        return self.call("projection.readRect", x=x, y=y, width=1, height=1)

    def undo_redo(self, before):
        after = self.state
        assert after["history"]["undoDepth"] == before["history"]["undoDepth"] + 1
        for command, expected in (("history.undo", before), ("history.redo", after)):
            self.call(command)
            for key in ("layers", "selection", "dirty", "dirtyCount", "resolutionX", "resolutionY"):
                assert self.state[key] == expected[key], (command, key, self.state[key], expected[key])
            assert self.state["history"]["undoDepth"] == expected["history"]["undoDepth"]


def sel_box(selection):
    assert isinstance(selection["canReselect"], bool)
    return {k: v for k, v in selection.items() if k not in ("contours", "canReselect")}


def check_selection(client):
    call = client.call
    call("select.rect", x=3, y=5, width=30, height=40)
    assert sel_box(client.state["selection"]) == dict(empty=False, x=3, y=5, width=30, height=40)
    assert len(client.state["selection"]["contours"]) == 1
    call("select.rect", x=3, y=5, width=10, height=40, mode="subtract")
    assert sel_box(client.state["selection"]) == dict(empty=False, x=13, y=5, width=20, height=40)
    assert len(client.state["selection"]["contours"]) == 1
    call("select.rect", x=3, y=5, width=10, height=40, mode="add")
    call("select.rect", x=3, y=5, width=8, height=10, mode="intersect")
    assert sel_box(client.state["selection"]) == dict(empty=False, x=3, y=5, width=8, height=10)
    assert len(client.state["selection"]["contours"]) == 1
    call("select.all")
    assert sel_box(client.state["selection"]) == dict(empty=False, x=0, y=0, width=240, height=180)
    assert len(client.state["selection"]["contours"]) == 1
    call("select.invert")
    assert client.state["selection"] == EMPTY
    call("select.contiguous", x=120.5, y=90.5, sampleMerged=True, threshold=0, antialias=False)
    assert sel_box(client.state["selection"]) == dict(empty=False, x=40, y=30, width=160, height=120)
    assert len(client.state["selection"]["contours"]) == 1
    call("select.clear")
    assert client.state["selection"] == dict(EMPTY, canReselect=True)
    call("select.reselect")
    assert sel_box(client.state["selection"]) == dict(empty=False, x=40, y=30, width=160, height=120)


def exercise(client, directory):
    call = client.call
    source = directory / "Poster.PNG"
    source.write_bytes(illustration())
    call("document.importImage", path=str(source))
    initial = client.state
    assert initial["imported"] and initial["path"] == "" and not initial["dirty"]
    assert initial["revision"] == initial["history"]["undoDepth"] == 0
    assert initial["selection"] == EMPTY
    art, = initial["layers"]
    assert art["name"] == "Poster" and not art["hasMask"]
    target = dict(layerId=art["id"])
    call("document.saveCopy", destPath=str(source), error="INVALID_ARGUMENT")
    call("document.exportImage", destPath=str(source), format="png", error="INVALID_ARGUMENT")
    call("document.exportImage", destPath="relative.png", format="png", error="INVALID_ARGUMENT")
    call("document.exportImage", destPath=str(directory / "missing" / "out.png"), format="png",
         error="FAILED")
    gesture = call("opacity.begin", **target)
    blocked = directory / "busy.png"
    call("document.exportImage", destPath=str(blocked), format="png", error="BUSY_INTERACTION")
    assert not blocked.exists()
    call("opacity.cancel", gestureId=gesture["gestureId"])
    call("select.maskBackground", **target, error="INVALID_ARGUMENT")
    call("text.update", **target, content="Invalid", error="INVALID_TARGET")
    assert call("document.snapshot")["snapshot"] == initial
    call("select.contiguous", **target, x=0, y=0)
    selected = client.state
    assert sel_box(selected["selection"]) == dict(
        empty=False, x=0, y=0, width=240, height=180
    )
    assert len(selected["selection"]["contours"]) >= 1
    masked = call("select.maskBackground", **target)
    layer = client.state["layers"][0]
    assert layer["maskApplied"] and layer["maskId"] == masked["maskId"]
    assert client.state["selection"] == EMPTY
    client.undo_redo(selected)
    assert client.pixel(0, 0)[3] == 0 and client.pixel(120, 90) == ART + b"\xff"

    before = client.state
    call("mask.setShow", **target, show=True)
    shown = client.state
    assert shown["layers"][0]["showMask"] and client.pixel(0, 0)[3] == 255
    for key in ("dirty", "dirtyCount", "revision", "history"):
        assert shown[key] == before[key]
    inspected = directory / "inspection.png"
    call("document.exportImage", destPath=str(inspected), format="png")
    assert call("document.snapshot")["snapshot"] == shown
    assert client.pixel(0, 0)[3] == 255
    call("mask.setShow", **target, show=False)
    assert client.state == before

    title = call("text.create", name="Title", content="Café", fontSize=28, colorHex="#1A2B3C",
                 x=10, y=12, font="No such GIMP-next font")
    text = client.state["layers"][0]
    assert text["id"] == title["layerId"] and text["kind"] == "text"
    assert (text["offsetX"], text["offsetY"]) == (10, 12)
    assert text["text"]["font"]
    assert text["text"] == dict(
        content="Café", font=text["text"]["font"], fontSize=28, colorHex="#1a2b3c",
        lineSpacing=0, letterSpacing=0, justify="left", boxMode="dynamic",
        boxWidth=0, boxHeight=0, hasMarkup=False,
    )
    client.undo_redo(before)
    call("layer.translate", **target, dx=-12, dy=8)
    call("layer.alignCenter", **target)
    call("layer.alignCenter", layerId=text["id"])
    call("image.resizeCanvas", width=450, height=540)
    for node in client.state["layers"]:
        assert node["offsetX"] == (450 - node["width"]) // 2
        assert node["offsetY"] == (540 - node["height"]) // 2

    rect = dict(x=0, y=0, width=450, height=540)
    pixels = call("projection.readRect", **rect)
    for ppi in (300, 150):
        call("image.setResolution", resolutionX=ppi, resolutionY=ppi)
        assert client.state["resolutionX"] == client.state["resolutionY"] == ppi
        assert (client.state["width"], client.state["height"]) == (450, 540)
        assert call("projection.readRect", **rect) == pixels

    saved = directory / "poster.xcf"
    before = client.state
    call("document.saveCopy", destPath=str(saved))
    assert client.state == before
    outputs = [("png", "transparent.png", {}), ("png", "deep.png", dict(bitDepth=16)),
               ("jpeg", "matte.JpG", dict(matteHex="#228844", quality=95)),
               ("webp", "poster.webp", dict(quality=90))]
    for fmt, filename, options in outputs:
        path = directory / filename
        result = call("document.exportImage", destPath=str(path), format=fmt, **options)
        assert result == dict(destPath=str(path), format=fmt, width=450, height=540,
                              resolutionX=150, resolutionY=150, hasAlpha=fmt != "jpeg",
                              bytes=path.stat().st_size)
        if fmt == "png":
            check_png(path, options.get("bitDepth", 8))
        assert call("document.snapshot")["snapshot"] == before
    assert source.read_bytes() == illustration()
    call("document.close")

    # Decode the actual files. Probe inside the old white border, not just
    # the transparent padding introduced by the canvas resize.
    for fmt, filename, options in outputs:
        call("document.importImage", path=str(directory / filename))
        assert client.state["precision"] == ("u16-non-linear" if options.get("bitDepth") == 16
                                             else "u8-non-linear")
        corner = client.pixel(110, 185)
        if fmt == "jpeg":
            assert corner[3] == 255 and max(abs(a - b) for a, b in zip(corner, (34, 136, 68))) <= 3
        else:
            assert corner[3] == client.pixel(0, 0)[3] == 0
        assert client.pixel(160, 220)[3] == 255
        if fmt == "png":
            assert client.pixel(160, 220) == ART + b"\xff"
        call("document.close")
    call("document.importImage", path=str(inspected))
    assert client.pixel(0, 0)[3] == 0 and client.pixel(120, 90) == ART + b"\xff"
    call("document.close")

    call("document.open", path=str(saved))
    reopened = client.state
    assert not reopened["imported"] and not reopened["dirty"]
    assert reopened["resolutionX"] == reopened["resolutionY"] == 150
    title, art = reopened["layers"]
    assert title["kind"] == "text" and title["text"] == text["text"]
    assert art["maskApplied"] and art["hasMask"] and client.pixel(110, 185)[3] == 0
    call("text.update", layerId=title["id"], content="Revised", fontSize=32, colorHex="#224466")
    revised = client.state["layers"][0]
    assert revised["kind"] == "text" and revised["name"] == "Title"
    assert revised["text"] == dict(text["text"], content="Revised", fontSize=32, colorHex="#224466")
    client.undo_redo(reopened)
    call("text.update", layerId=title["id"], fontSize=20)
    assert client.state["layers"][0]["text"] == dict(revised["text"], fontSize=20)
    call("mask.setDisabled", layerId=art["id"], disabled=True)
    assert client.pixel(110, 185) == b"\xff" * 4
    call("document.close")

    call("document.importImage", path=str(source))
    check_selection(client)
    call("document.close")


def main():
    with tempfile.TemporaryDirectory() as directory, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as process:
        try:
            exercise(Workflow(process), Path(directory))
            process.stdin.close()
            assert process.stdout.read() == b""
            assert process.wait(timeout=15) == 0
        finally:
            if process.poll() is None:
                process.kill()


if __name__ == "__main__":
    main()
