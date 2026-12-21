#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Exercise protocol v1 over a single worker's stdin/stdout pipes."""

import json
from pathlib import Path
import struct
import subprocess
import sys
import tempfile


FIXTURES = Path(__file__).resolve().parents[1] / "fixtures" / "f0"
HEADER = struct.Struct("<II")


def read_exact(pipe, count):
    result = bytearray()
    while len(result) < count:
        part = pipe.read(count - len(result))
        if not part:
            raise EOFError(f"worker stopped after {len(result)} of {count} bytes")
        result.extend(part)
    return bytes(result)


class Client:
    def __init__(self, process):
        self.process = process
        self.document = None
        self.incarnation = 0
        self.sequence = 0

    def call(self, command, *, error=None, base=-1, **args):
        self.sequence += 1
        request = {
            "protocol": 1,
            "requestId": str(self.sequence),
            "session": "m1-test",
            "command": command,
            "document": self.document,
            "incarnation": self.incarnation,
            "baseRevision": base,
            "arguments": args,
        }
        message = json.dumps(request, ensure_ascii=False).encode("utf-8")
        self.process.stdin.write(HEADER.pack(len(message), 0))
        self.process.stdin.write(message)
        self.process.stdin.flush()

        stdout = self.process.stdout
        size, length = HEADER.unpack(read_exact(stdout, HEADER.size))
        assert 0 < size <= 4 * 1024**2 and length <= 32 * 1024**2, (size, length)
        response = json.loads(read_exact(stdout, size).decode("utf-8"))
        payload = read_exact(stdout, length)
        # Invalid frames are rejected before the worker reads the request ID.
        assert response["requestId"] == ("" if error == "INVALID_JSON" else request["requestId"])
        for key in ("protocol", "session"):
            assert response[key] == request[key], (command, response)
        assert response["workerMs"] >= 0
        assert response["ok"] is (error is None), (command, response)
        if error:
            assert response["error"]["code"] == error, (command, response)
            assert response["error"]["message"] and response["error"]["target"]
            assert not payload
            return

        data = response["data"]
        if command in ("projection.readRect", "layer.thumbnail"):
            depth = args.get("bitDepth", 8) if command == "projection.readRect" else 8
            assert data["format"] == f"RGBA{depth}" and data["stride"] == (depth // 2) * data["width"]
            assert len(payload) == data["stride"] * data["height"]
            if command == "layer.thumbnail":
                assert payload and "dirtyRegions" not in data
                assert data["layerId"] == args["layerId"] and data["component"] == args["component"]
            return data, payload

        assert not payload, command
        if command in ("document.open", "document.create"):
            state = data["snapshot"]
            for key in ("document", "incarnation", "revision"):
                assert data[key] == state[key]
            self.document = state["document"]
            self.incarnation = state["incarnation"]
            self.width, self.height = state["width"], state["height"]
        elif not command.startswith(("session.", "document.")):
            for rect in data["dirtyRegions"]:
                assert 0 <= rect["x"] < rect["x"] + rect["width"] <= self.width
                assert 0 <= rect["y"] < rect["y"] + rect["height"] <= self.height
        return data

    def snapshot(self):
        return self.call("document.snapshot")["snapshot"]


def layer(state, name):
    return next(item for item in state["layers"] if item["name"] == name)


def edit(client, command, **args):
    """Check that one native undo and redo restore the full layer tree."""
    start = client.snapshot()
    result = client.call(command, base=start["revision"], **args)
    edited = result["snapshot"]
    assert edited["revision"] == start["revision"] + 1, command
    assert edited["history"]["undoDepth"] == start["history"]["undoDepth"] + 1, command
    assert edited["history"]["canUndo"] and edited["dirty"]
    for step, expected in (("history.undo", start), ("history.redo", edited)):
        state = client.call(step)["snapshot"]
        assert state["revision"] == expected["revision"] + 2, command
        assert state["history"]["undoDepth"] == expected["history"]["undoDepth"], command
        assert state["layers"] == expected["layers"], command
        assert state["dirtyCount"] == expected["dirtyCount"], command
    return result


def check_projection(client):
    read = "projection.readRect"
    rect = dict(x=0, y=0, width=256, height=256)
    # Zooming in and back out must not change a settled composite. Rendering
    # the graph directly at reduced resolution made this depend on cache state.
    fit = dict(x=0, y=0, width=256, height=192, scale=0.25)
    before = client.call(read, **fit)[1]
    client.call(read, x=0, y=0, width=1024, height=768)
    assert client.call(read, **fit)[1] == before
    meta, full = client.call(read, **rect)
    assert meta["scale"] == 1 and len(full) == 256 * 256 * 4 and any(full)
    meta, half = client.call(read, **rect, scale=0.5)
    assert meta["scale"] == 0.5 and len(half) == len(full) and any(half) and half != full
    # Offsets and dimensions both refer to the scaled output grid.
    meta, tile = client.call(read, x=32, y=64, width=16, height=1, scale=0.5)
    start = 4 * (64 * 256 + 32)
    assert tile == half[start:start + 16 * 4]
    # Straddle both boundaries of an internal render block. A cropped
    # subregion must agree with the full render, including its row stride.
    combined = client.call(read, x=0, y=0, width=512, height=384, scale=0.5)[1]
    crossing = client.call(read, x=247, y=253, width=23, height=19, scale=0.5)[1]
    assert crossing == b"".join(combined[4 * (y * 512 + 247):4 * (y * 512 + 270)]
                                for y in range(253, 272))
    # Deep, PSD and near-100% reads must also sample on the same grid.
    for depth, psd, scale, x, y, w, h in (
        (16, False, 0.33, 290, 98, 43, 82),
        (16, True, 0.08, 10, 56, 64, 5),
        (8, True, 0.72, 333, 75, 262, 331),
        (8, False, 0.99995, 611, 103, 162, 529),
    ):
        options = dict(scale=scale, bitDepth=depth, psd=psd)
        info, whole = client.call(read, x=0, y=0, width=1024, height=768, **options)
        crop = client.call(read, x=x, y=y, width=w, height=h, **options)[1]
        bpp = depth // 2
        assert crop == b"".join(whole[i * info["stride"] + x * bpp:i * info["stride"] + (x + w) * bpp]
                                for i in range(y, y + h)), options
    meta, tile = client.call(read, x=500, y=375, width=100, height=100, scale=0.5)
    assert (meta["width"], meta["height"], len(tile)) == (12, 9, 12 * 9 * 4)
    client.call(read, **rect, scale=0.05, error="INVALID_ARGUMENT")


def check_opacity(client, subject):
    call = client.call
    start = client.snapshot()
    def fit():
        return tuple(call("projection.readRect", x=0, y=0, width=256, height=192, scale=scale)[1]
                     for scale in (0.25, 0.5))
    original = fit()
    assert fit() == original
    begin = call("opacity.begin", layerId=subject)
    gesture = begin["gestureId"]
    assert begin["baseline"] == layer(start, "Subject")["opacity"]
    call("opacity.begin", layerId=subject, error="BUSY_INTERACTION")
    call("layer.create", error="BUSY_INTERACTION")
    for tick in range(10):
        update = call("opacity.update", gestureId=gesture, opacity=0.1 + tick * 0.05)
        assert update["dirtyRegions"]
        if tick == 0:
            first = fit()
            assert all(a != b for a, b in zip(first, original)) and fit() == first
    assert all(a != b for a, b in zip(fit(), first))
    canceled = call("opacity.cancel", gestureId=gesture)
    assert canceled["canceled"] and canceled["snapshot"] == start
    assert fit() == original

    gesture = call("opacity.begin", layerId=subject)["gestureId"]
    call("opacity.update", gestureId=gesture, opacity=0.4)
    result = call("opacity.commit", gestureId=gesture, base=start["revision"])
    state = result["snapshot"]
    assert result["committed"] and state["dirty"]
    assert state["revision"] == start["revision"] + 1
    assert state["history"]["undoDepth"] == start["history"]["undoDepth"] + 1
    assert state["history"]["canUndo"] and state["history"]["undoLabel"]
    assert layer(state, "Subject")["opacity"] == 0.4
    call("layer.setVisibility", layerId=subject, visible=False,
         base=start["revision"], error="STALE_REVISION")


def check_paint(client, background):
    call = client.call
    start = client.snapshot()
    brush = dict(layerId=background, component="layer", brushSize=32, hardness=1,
                 pressureToOpacity=False, colorHex="#00ff00",
                 coords=dict(x=80, y=80, pressure=1))
    sample = dict(x=80, y=80, width=1, height=1)
    original = call("projection.readRect", **sample)[1]
    stroke = call("paint.begin", **brush)["strokeId"]
    canceled = call("paint.cancel", strokeId=stroke)
    assert canceled["canceled"] and canceled["snapshot"] == start
    assert call("projection.readRect", **sample)[1] == original

    stroke = call("paint.begin", **brush)["strokeId"]
    points = [dict(x=x, y=80, pressure=1, xtilt=0.1, ytilt=0, timeMs=i * 8)
              for i, x in enumerate(range(90, 151, 10), 1)]
    assert call("paint.append", strokeId=stroke, points=points)["dirtyRegions"]
    call("layer.rename", layerId=background, name="Busy", error="BUSY_INTERACTION")
    result = call("paint.commit", strokeId=stroke)
    assert result["committed"] and result["snapshot"]["revision"] == start["revision"] + 1
    assert result["snapshot"]["history"]["undoDepth"] == start["history"]["undoDepth"] + 1
    assert layer(result["snapshot"], "Background")["id"] == background
    assert call("projection.readRect", **sample)[1] == b"\x00\xff\x00\xff"


def check_filters(client, background):
    call = client.call
    start = client.snapshot()
    blur = dict(layerId=background, operation="gegl:gaussian-blur",
                name="Worker blur", stdDevX=1, stdDevY=1)
    preview = call("filter.previewBegin", **blur)["previewId"]
    assert not layer(client.snapshot(), "Background")["filters"]
    aborted = call("filter.previewAbort", previewId=preview)
    assert aborted["aborted"] and aborted["snapshot"] == start

    preview = call("filter.previewBegin", **blur)["previewId"]
    values = dict(stdDevX=2.5, stdDevY=3.5)
    assert call("filter.previewUpdate", previewId=preview, **values)["dirtyRegions"]
    assert client.snapshot()["history"] == start["history"]
    result = call("filter.commitLive", previewId=preview)
    target = dict(layerId=background, filterId=result["filterId"])

    def effect(state):
        return next(f for f in layer(state, "Background")["filters"]
                    if f["id"] == target["filterId"])

    assert effect(result["snapshot"])["properties"] == values
    assert result["snapshot"]["revision"] == start["revision"] + 1
    revised = dict(stdDevX=4, stdDevY=5)
    state = call("filter.revise", **target, **revised)["snapshot"]
    assert effect(state)["properties"] == revised
    assert state["revision"] == start["revision"] + 2

    # Undo must roll back an in-flight preview before popping native history.
    gesture = call("opacity.begin", layerId=background)["gestureId"]
    call("opacity.update", gestureId=gesture, opacity=0.25)
    undo = call("history.undo")["snapshot"]
    assert layer(undo, "Background")["opacity"] == 1
    assert undo["revision"] == state["revision"] + 1 and undo["history"]["canRedo"]
    assert effect(undo)["properties"] == values
    redo = call("history.redo")["snapshot"]
    assert redo["revision"] == undo["revision"] + 1
    assert effect(redo)["properties"] == revised
    for visible in (False, True):
        result = call("filter.setVisible", **target, visible=visible)
        assert effect(result["snapshot"])["visible"] is visible

    # Undo detaches the copied layer. Redo must reattach its filters too.
    duplicate = edit(client, "layer.duplicate", layerId=background)
    copied = next(n for n in duplicate["snapshot"]["layers"] if n["id"] == duplicate["layerId"])
    assert copied["filters"][0]["properties"] == revised
    call("history.undo")

    # The blur affects the previously painted stroke. Check the projection,
    # including after redo, so a restored but disconnected filter cannot pass.
    def pixels():
        return call("projection.readRect", x=48, y=48, width=128, height=64)[1]

    blurred = pixels()
    removed = edit(client, "filter.remove", **target)
    assert not layer(removed["snapshot"], "Background")["filters"]
    assert pixels() != blurred
    call("filter.remove", **target, error="INVALID_TARGET")
    kept = call("history.undo")["snapshot"]
    assert effect(kept)["properties"] == revised and pixels() == blurred


def check_document_create(client, directory):
    call = client.call
    start = call("document.create", width=64, height=48)["snapshot"]
    assert start == client.snapshot() and start["name"] == "Untitled.xcf" and start["path"] == ""
    assert start["precision"] == "u8-non-linear" and start["resolutionX"] == start["resolutionY"] == 300
    assert start["revision"] == start["dirtyCount"] == start["history"]["undoDepth"] == 0
    assert not start["dirty"] and not start["history"]["canUndo"]
    assert [item["name"] for item in start["layers"]] == ["Background"]
    bg = start["layers"][0]
    assert (bg["width"], bg["height"], bg["mode"]) == (64, 48, "normal")
    assert not bg["maskApplied"] and not bg["showMask"]
    sample = dict(x=0, y=0, width=1, height=1)
    assert call("projection.readRect", **sample)[1] == bytes(4)
    call("document.close")

    dest = directory / "created.xcf"
    for precision, background, pixel in (
        ("u16-non-linear", "white", b"\xff\xff\xff\xff"),
        ("half-linear", "black", b"\x00\x00\x00\xff"),
        ("float-linear", "transparent", bytes(4)),
        ("u16-linear", "#3366cc", b"\x33\x66\xcc\xff"),
    ):
        snap = call("document.create", name=str(dest), width=32, height=24,
                    precision=precision, background=background,
                    resolutionX=72.5, resolutionY=144)["snapshot"]
        assert snap["precision"] == precision and snap["name"] == dest.name and not snap["path"]
        assert snap["resolutionX"] == 72.5 and snap["resolutionY"] == 144
        assert not snap["dirty"] and snap["history"]["undoDepth"] == 0
        assert call("projection.readRect", **sample)[1] == pixel
        if background.startswith("#"):
            # A new document's display name must never block Save Copy.
            assert call("document.saveCopy", destPath=str(dest))["snapshot"] == snap
            call("document.close")
            copy = call("document.open", path=str(dest))["snapshot"]
            assert copy["path"] == str(dest)
            for key in ("width", "height", "precision", "resolutionX", "resolutionY"):
                assert copy[key] == snap[key]
            assert call("projection.readRect", **sample)[1] == pixel
        call("document.close")

    for invalid in (dict(width=0), dict(height=32769), dict(resolutionX=0.5),
                    dict(resolutionY=2401), dict(background="#12345z"),
                    dict(precision="u8-linear"), dict(precision=None)):
        args = {"width": 32, "height": 24, **invalid}
        call("document.create", error="INVALID_ARGUMENT", **args)


def check_nested_rename(client, copy):
    def rename(name, expected):
        data = edit(client, "layer.rename", layerId=copy, name=name)
        assert set(data) == {"dirtyRegions", "snapshot", "createdUndoId"}, data.keys()
        assert isinstance(data["createdUndoId"], int) and data["createdUndoId"] > 0, data
        child = layer(data["snapshot"], "Group")["children"][0]
        assert (child["id"], child["name"]) == (copy, expected), child

    rename("Café", "Café")
    # edit() exercised undo/redo, so take the current revision for the no-op.
    before = client.snapshot()
    noop = client.call("layer.rename", layerId=copy, name="Café", base=before["revision"])
    assert set(noop) == {"dirtyRegions", "snapshot"}
    assert noop["snapshot"]["revision"] == before["revision"]
    assert noop["snapshot"]["history"]["undoDepth"] == before["history"]["undoDepth"]
    assert noop["snapshot"] == before

    rename("é" * 128, "é" * 128)
    before = client.snapshot()
    call = client.call
    for name in ("", "é" * 129):
        call("layer.rename", layerId=copy, name=name, error="INVALID_ARGUMENT")
    call("layer.rename", layerId=copy, name="Bad\u0000Suffix", error="INVALID_JSON")
    call("layer.rename", layerId=copy, name="", base=before["revision"] - 1, error="STALE_REVISION")
    call("layer.rename", name="", error="INVALID_TARGET")
    call("layer.rename", layerId="layer-999999", name="", error="INVALID_TARGET")
    assert client.snapshot() == before

    rename("Paper", "Paper #1")
    rename("Café \t\n", "Café")


def check_layer_edits(client):
    call = client.call
    call("document.create", width=96, height=64)
    group = edit(client, "layer.create", name="Group", kind="group")
    gid = group["layerId"]
    assert group["snapshot"]["layers"][0]["id"] == gid
    assert layer(group["snapshot"], "Group")["kind"] == "group"
    nested = edit(client, "layer.create", name="Paper", fill="white", parentId=gid)
    original = nested["layerId"]
    duplicate = edit(client, "layer.duplicate", layerId=original)
    copy = duplicate["layerId"]
    children = layer(duplicate["snapshot"], "Group")["children"]
    assert copy != original and [kid["id"] for kid in children] == [copy, original]
    check_nested_rename(client, copy)
    moved = edit(client, "layer.reorder", layerId=copy, parentId=None, position=1)
    assert moved["snapshot"]["layers"][1]["id"] == copy
    mode = edit(client, "layer.setMode", layerId=copy, mode="multiply")
    assert layer(mode["snapshot"], "Café")["mode"] == "multiply"
    mode = edit(client, "layer.setMode", layerId=gid, mode="pass-through")
    assert layer(mode["snapshot"], "Group")["mode"] == "pass-through"
    translated = edit(client, "layer.translate", layerId=copy, dx=-5, dy=7)
    node = layer(translated["snapshot"], "Café")
    assert (node["offsetX"], node["offsetY"]) == (-5, 7)

    child = edit(client, "layer.create", kind="group", parentId=gid)["layerId"]
    reordered = edit(client, "layer.reorder", layerId=child, parentId=gid, position=99)
    assert layer(reordered["snapshot"], "Group")["children"][-1]["id"] == child
    before = client.snapshot()
    for parent in (gid, child):
        call("layer.reorder", layerId=gid, parentId=parent, position=0, error="INVALID_ARGUMENT")
    call("layer.create", parentId=copy, error="INVALID_TARGET")
    call("layer.create", fill="red", error="INVALID_ARGUMENT")
    call("layer.reorder", layerId=copy, position=-1, error="INVALID_ARGUMENT")
    for mode in ("pass-through", "unknown", "behind"):
        call("layer.setMode", layerId=copy, mode=mode, error="INVALID_ARGUMENT")
    call("layer.translate", layerId=copy, dx=1, dy=32769, error="INVALID_ARGUMENT")
    assert call("layer.translate", layerId=copy, dx=0, dy=0)["snapshot"] == before
    call("layer.setLockContent", layerId=copy, component="layer", locked=True)
    call("layer.translate", layerId=copy, dx=1, dy=0, error="TARGET_LOCKED")
    call("layer.setLockContent", layerId=copy, component="layer", locked=False)
    deleted = edit(client, "layer.delete", layerId=copy)
    assert all(n["id"] != copy for n in deleted["snapshot"]["layers"])
    call("layer.duplicate", layerId=copy, error="INVALID_TARGET")
    call("document.close")


def check_masks_and_thumbnails(client):
    call = client.call
    call("document.create", width=192, height=96, background="white")
    gid = edit(client, "layer.create", name="Group", kind="group")["layerId"]
    lid = edit(client, "layer.create", name="Ink", fill="black", parentId=gid)["layerId"]

    def ink(state):
        return layer(state, "Group")["children"][0]

    def thumbnail(target, component, size, pixel, **args):
        before = client.snapshot()
        meta, pixels = call("layer.thumbnail", layerId=target, component=component, **args)
        assert (meta["width"], meta["height"]) == (size, size // 2)
        assert meta["revision"] == before["revision"] and client.snapshot() == before
        assert pixels == pixel * (size * size // 2)

    black, white = b"\x00\x00\x00\xff", b"\xff" * 4
    thumbnail(lid, "layer", 56, black)
    thumbnail(gid, "layer", 8, black, maxSize=1)
    call("layer.thumbnail", layerId=lid, component="mask", error="INVALID_TARGET")
    call("layer.thumbnail", layerId=lid, component="layer", maxSize="big", error="INVALID_ARGUMENT")
    added = edit(client, "mask.add", layerId=lid, init="alpha")
    node = ink(added["snapshot"])
    assert node["maskId"] == added["maskId"] and node["hasMask"] and node["maskApplied"]
    thumbnail(lid, "mask", 128, white, maxSize=200)
    call("mask.add", layerId=lid, error="INVALID_ARGUMENT")
    call("mask.setShow", layerId=lid, show=1, error="INVALID_ARGUMENT")
    before = client.snapshot()
    shown = call("mask.setShow", layerId=lid, show=True)
    assert shown["dirtyRegions"] and ink(shown["snapshot"])["showMask"]
    for key in ("revision", "history", "dirty", "dirtyCount"):
        assert shown["snapshot"][key] == before[key]
    assert call("mask.setShow", layerId=lid, show=False)["snapshot"] == before
    assert not ink(edit(client, "mask.delete", layerId=lid)["snapshot"])["hasMask"]

    edit(client, "mask.add", layerId=lid, init="black")
    thumbnail(lid, "mask", 56, black)
    sample = dict(x=0, y=0, width=1, height=1)
    assert call("projection.readRect", **sample)[1] == white
    disabled = edit(client, "mask.setDisabled", layerId=lid, disabled=True)
    assert not ink(disabled["snapshot"])["maskApplied"]
    assert call("projection.readRect", **sample)[1] == black
    edit(client, "mask.setDisabled", layerId=lid, disabled=False)
    applied = edit(client, "mask.delete", layerId=lid, apply=True)
    assert not ink(applied["snapshot"])["hasMask"]
    thumbnail(lid, "layer", 56, bytes(4))
    for command in ("mask.delete", "mask.setShow", "mask.setDisabled"):
        call(command, layerId=lid, error="INVALID_TARGET")

    edit(client, "mask.add", layerId=gid)
    thumbnail(gid, "mask", 56, white)
    call("mask.delete", layerId=gid, apply=True, error="INVALID_ARGUMENT")
    edit(client, "mask.delete", layerId=gid)
    call("document.close")


def exercise(client, directory):
    call = client.call
    assert call("session.ping")["pong"]
    state = call("document.open", path=str(FIXTURES / "f0.xcf"))["snapshot"]
    assert state == client.snapshot() and not state["warnings"]
    assert (state["width"], state["height"], state["revision"]) == (1024, 768, 0)
    assert not state["dirty"] and state["dirtyCount"] == 0
    assert call("history.undo")["snapshot"] == state
    assert layer(state, "Title")["kind"] == "text"
    assert layer(state, "OverlayGroup")["children"][0]["name"] == "Badge"
    subject = layer(state, "Subject")
    assert subject["maskId"].startswith("mask-")
    assert subject["filters"][0]["properties"] == {"stdDevX": 3, "stdDevY": 3}
    background = layer(state, "Background")["id"]
    check_projection(client)

    mask = dict(layerId=subject["id"], component="mask")
    # A partially painted mask must return opaque grayscale, including midtones.
    _, pixels = call("layer.thumbnail", **mask)
    assert pixels[0::4] == pixels[1::4] == pixels[2::4]
    assert len(set(pixels[0::4])) > 2 and set(pixels[3::4]) == {255}
    shown = call("mask.setShow", layerId=subject["id"], show=True)["snapshot"]
    assert not shown["dirty"] and not shown["history"]["canUndo"] and shown["revision"] == 0
    assert call("mask.setShow", layerId=subject["id"], show=False)["snapshot"] == state
    locked = call("layer.setLockContent", **mask, locked=True)["snapshot"]
    assert layer(locked, "Subject")["maskLockContent"]
    call("paint.begin", **mask, brushSize=20, hardness=1, pressureToOpacity=True,
         colorHex="#000000", coords=dict(x=300, y=220, pressure=1), error="TARGET_LOCKED")
    call("layer.setLockContent", **mask, locked=False)
    check_opacity(client, subject["id"])
    check_paint(client, background)
    check_filters(client, background)
    hidden = call("layer.setVisibility", layerId=subject["id"], visible=False)
    assert hidden["dirtyRegions"] and not layer(hidden["snapshot"], "Subject")["visible"]

    dest = directory / "worker-copy.xcf"
    call("document.saveCopy", destPath=str(dest))
    assert dest.read_bytes().startswith(b"gimp xcf")
    assert client.snapshot() == hidden["snapshot"]

    # Keep both images alive. A valid native ID from the first document
    # must not resolve in the reopened copy, even for the same layer name.
    saved = client.document, client.incarnation
    copy = call("document.open", path=str(dest))["snapshot"]
    assert copy["incarnation"] > saved[1] and not layer(copy, "Subject")["visible"]
    call("layer.setVisibility", layerId=subject["id"], visible=True, error="INVALID_TARGET")
    call("opacity.begin", layerId=layer(copy, "Background")["id"])
    call("document.close")
    client.document, client.incarnation = saved
    assert client.snapshot() == hidden["snapshot"]

    old_incarnation = client.incarnation
    assert call("document.close")["closed"]
    call("document.snapshot", error="STALE_INCARNATION")
    missing = call("document.open", path=str(FIXTURES / "f0-missing-op.xcf"))["snapshot"]
    assert missing["incarnation"] > old_incarnation and missing["warnings"]
    assert client.snapshot()["warnings"] == missing["warnings"]
    call("document.close")

    check_document_create(client, directory)
    check_layer_edits(client)
    check_masks_and_thumbnails(client)


def main():
    with tempfile.TemporaryDirectory() as directory, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE
    ) as process:
        try:
            exercise(Client(process), Path(directory))
            process.stdin.close()
            assert process.stdout.read() == b"", "unexpected bytes after last response"
            assert process.wait(timeout=15) == 0
        finally:
            if process.poll() is None:
                process.kill()


if __name__ == "__main__":
    main()
