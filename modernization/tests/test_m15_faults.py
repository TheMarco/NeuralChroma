#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""M1.5 fault probes. Run with python3 test_m15_faults.py /path/to/gimp-next-worker."""

import hashlib
import json
import os
from pathlib import Path
import resource
import signal
import struct
import subprocess
import sys
import tempfile

from test_worker_protocol import Client, FIXTURES, HEADER, layer, read_exact


F0 = FIXTURES / "f0.xcf"
BRUSH = dict(component="layer", brushSize=32, hardness=1, pressureToOpacity=False,
             colorHex="#00ff00", coords=dict(x=80, y=80, pressure=1))


def spawn(worker, profile, *, preexec_fn=None, debug="fatal-warnings"):
    # A killed worker cannot clean up its own temporary profile.
    return subprocess.Popen(
        [worker, "--gimpdir", str(profile)], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG=debug), preexec_fn=preexec_fn,
    )


def file_sig(path):
    return path.stat().st_mtime_ns, hashlib.sha256(path.read_bytes()).digest()


def open_f0(client):
    state = client.call("document.open", path=str(F0))["snapshot"]
    assert state["revision"] == state["dirtyCount"] == 0 and not state["dirty"]
    profile = state["colorProfile"]
    assert isinstance(profile["name"], str) and profile["name"]
    assert profile["isRgb"] is True and profile["isLinear"] is False
    assert profile["isBuiltin"] is True
    return state


def pixels(client):
    # Include both the brush path and Subject. Use the whole F0 projection
    # so changes outside the edited area are detected too.
    meta, data = client.call("projection.readRect", x=0, y=0, width=1024, height=768)
    assert (meta["width"], meta["height"]) == (1024, 768)
    return data


def check_rerender(actual, expected):
    # As in verify_f0_roundtrip.py, independently rendered projections can
    # round a channel differently by one. Rejected calls still require exact bytes.
    if actual != expected:
        assert len(actual) == len(expected)
        delta = max(abs(a - b) for a, b in zip(actual, expected))
        assert delta <= 1, delta


def exercise_stale(client):
    call = client.call
    state = open_f0(client)
    # Only one transaction can be live on a document. Close mid-operation
    # for each kind, then replay its messages against a new incarnation.
    cases = [
        ("opacity.begin", "Subject", {}, "gestureId",
         "opacity.update", dict(opacity=0.3), "opacity.commit", "opacity.cancel"),
        ("filter.previewBegin", "Background",
         dict(operation="gegl:gaussian-blur", name="M1.5 blur", stdDevX=1, stdDevY=1),
         "previewId", "filter.previewUpdate", dict(stdDevX=2.5, stdDevY=3.5),
         "filter.commitLive", "filter.previewAbort"),
        ("paint.begin", "Background", BRUSH, "strokeId", "paint.append",
         dict(points=[dict(x=120, y=80, pressure=1, timeMs=8)]),
         "paint.commit", "paint.cancel"),
    ]
    for begin, target, args, key, update, changes, commit, cancel in cases:
        old = client.document, client.incarnation
        token = call(begin, layerId=layer(state, target)["id"], **args)[key]
        stale = {key: token}
        call(update, **stale, **changes)
        assert call("document.close")["closed"]
        state = open_f0(client)
        original = pixels(client)
        current = client.document, client.incarnation
        assert current[1] > old[1]
        # Check both halves of the identity independently.
        for address in (old, (current[0], old[1]), (old[0], current[1])):
            client.document, client.incarnation = address
            call(update, **stale, **changes, error="STALE_INCARNATION")
        client.document, client.incarnation = current
        call(commit, **stale, error="STALE_INTERACTION")
        assert client.snapshot() == state and pixels(client) == original

        live = call(begin, layerId=layer(state, target)["id"], **args)[key]
        assert live != token
        before = client.snapshot(), pixels(client)
        for command, extra in ((update, changes), (commit, {}), (cancel, {})):
            call(command, **stale, **extra, error="STALE_INTERACTION")
            assert (client.snapshot(), pixels(client)) == before, command
        call(cancel, **{key: live})
        assert client.snapshot() == state
        check_rerender(pixels(client), original)

    subject = layer(state, "Subject")["id"]
    changed = call("layer.setVisibility", layerId=subject, visible=False, base=0)["snapshot"]
    assert changed["revision"] == 1 and changed["dirty"]
    hidden = pixels(client)
    assert hidden != original
    call("layer.setVisibility", layerId=subject, visible=True, base=0, error="STALE_REVISION")
    assert client.snapshot() == changed and pixels(client) == hidden
    call("document.close")


def exercise_savecopy(client, directory, sig):
    state = open_f0(client)
    before = client.call("layer.setVisibility", layerId=layer(state, "Subject")["id"],
                         visible=False)["snapshot"]
    assert before["dirty"] and before["revision"] == 1

    def reject(dest):
        client.call("document.saveCopy", destPath=str(dest), error="FAILED")
        assert client.snapshot() == before, dest
        assert file_sig(F0) == sig

    reject(directory / "missing" / "copy.xcf")
    assert not (directory / "missing").exists()
    locked = directory / "locked"
    locked.mkdir()
    pinned = locked / "pinned.xcf"
    pinned.write_bytes(b"existing writable file")
    locked.chmod(0o555)
    try:
        reject(locked / "new.xcf")
        reject(pinned)
        assert list(locked.iterdir()) == [pinned]
        assert pinned.read_bytes() == b"existing writable file"
    finally:
        locked.chmod(0o755)

    target = directory / "readonly.xcf"
    target.write_bytes(b"read-only bytes")
    target.chmod(0o444)
    try:
        contents = set(directory.iterdir())
        reject(target)
        assert target.read_bytes() == b"read-only bytes"
        assert set(directory.iterdir()) == contents
    finally:
        target.chmod(0o644)
    client.call("document.close")


def exercise_sigkill(worker, profile, directory):
    def limit_writes():
        # Fail partway through the XCF write with EFBIG, without killing
        # the child or changing the test runner's limits.
        signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
        resource.setrlimit(resource.RLIMIT_FSIZE, (16 * 1024, 16 * 1024))

    with spawn(worker, profile, preexec_fn=limit_writes) as proc:
        try:
            client = Client(proc)
            first = open_f0(client)
            original = pixels(client)
            dest = directory / "short-write.xcf"
            dest.write_bytes(b"previous copy")
            contents = set(directory.iterdir())
            client.call("document.saveCopy", destPath=str(dest), error="FAILED")
            assert dest.read_bytes() == b"previous copy" and set(directory.iterdir()) == contents
            assert client.snapshot() == first and pixels(client) == original

            # This fixture exceeds the write limit as RGBE, full-quality JPEG,
            # raw layer pixels and a clipboard PNG. A failed encoder must leave the worker
            # usable, the old destination intact, and no partial files behind.
            for fmt in ("hdr", "jpeg", "raw", "png"):
                target = directory / f"previous.{fmt}"
                target.write_bytes(b"original export")
                contents = set(directory.iterdir())
                if fmt == "raw":
                    client.call("layer.exportPng", layerId=layer(first, "Background")["id"],
                                raw=True, path=str(target), error="FAILED")
                elif fmt == "png":
                    client.call("edit.copyToPng", layerId=layer(first, "Background")["id"],
                                cut=True, path=str(target), error="FAILED")
                else:
                    client.call("document.exportImage", destPath=str(target), format=fmt,
                                quality=100, stripMetadata=True, error="FAILED")
                assert target.read_bytes() == b"original export" and set(directory.iterdir()) == contents
                assert client.snapshot() == first and pixels(client) == original

            client.call("paint.begin", layerId=layer(first, "Background")["id"], **BRUSH)
            assert pixels(client) != original
            second = open_f0(client)
            assert second["document"] != first["document"]
            gesture = client.call("opacity.begin", layerId=layer(second, "Subject")["id"])
            client.call("opacity.update", gestureId=gesture["gestureId"], opacity=0.3)
            proc.kill()
            assert proc.wait(timeout=15) == -signal.SIGKILL, proc.returncode
            assert proc.stdout.read() == b"", "expected EOF after SIGKILL"
            return original
        finally:
            if proc.poll() is None:
                proc.kill()


def exercise_late_export_failure(worker, directory):
    # Save an ICC-tagged photo with a real EXIF Artist. A TIFF writer
    # can leave a valid directory pointing to an incomplete final strip.
    photo = directory / "tagged.jpg"
    target = directory / "late.tiff"
    with spawn(worker, directory / "normal-profile") as proc:
        client = Client(proc)
        open_f0(client)
        client.call("image.colorProfile", action="assign", preset="adobe-rgb")
        client.call("document.exportImage", format="jpeg", destPath=str(photo))
        client.call("document.close")
        artist = b"NeuralChroma test photo"
        tag = (b"Exif\0\0II*\0\x08\0\0\0" + struct.pack("<HHHIII", 1, 315, 2, len(artist) + 1, 26, 0)
               + artist + b"\0")
        source = photo.read_bytes()
        photo.write_bytes(source[:2] + b"\xff\xe1" + struct.pack(">H", len(tag) + 2) + tag + source[2:])
        state = client.call("document.importImage", path=str(photo))["snapshot"]
        client.document, client.incarnation = state["document"], state["incarnation"]
        client.call("document.exportImage", format="tiff", destPath=str(target), stripMetadata=True)
        bare = target.stat().st_size
        client.call("document.exportImage", format="tiff", destPath=str(target))
        limit = target.stat().st_size - 1
        assert limit > bare and artist in target.read_bytes()
        proc.stdin.close()
        assert proc.wait(timeout=15) == 0

    for fmt, cap in (("webp", 16384), ("tiff", limit)):
        def limit_writes():
            signal.signal(signal.SIGXFSZ, signal.SIG_IGN)
            resource.setrlimit(resource.RLIMIT_FSIZE, (cap, cap))

        # GEGL's WebP sink reports the intentional short write as a
        # warning. Let the adapter inspect the file and reject it.
        debug = "fatal-criticals" if fmt == "webp" else "fatal-warnings"
        with spawn(worker, directory / f"{fmt}-profile", preexec_fn=limit_writes, debug=debug) as proc:
            client = Client(proc)
            state = client.call("document.importImage", path=str(photo))["snapshot"]
            client.document, client.incarnation = state["document"], state["incarnation"]
            assert not state["colorProfile"]["isBuiltin"]
            dest = directory / f"late.{fmt}"
            dest.write_bytes(b"previous export")
            contents = set(directory.iterdir())
            client.call("document.exportImage", format=fmt, quality=100, destPath=str(dest), error="FAILED")
            assert dest.read_bytes() == b"previous export" and set(directory.iterdir()) == contents
            assert client.snapshot() == state
            proc.stdin.close()
            assert proc.wait(timeout=15) == 0


def exercise_restart(client, directory, original):
    state = open_f0(client)
    check_rerender(pixels(client), original)
    _, tile = client.call("projection.readRect", x=0, y=0, width=256, height=256)
    assert len(tile) == 256 * 256 * 4 and any(tile)
    changed = client.call("layer.setVisibility", layerId=layer(state, "Subject")["id"],
                          visible=False)["snapshot"]
    edited = pixels(client)
    assert edited != original
    dest = directory / "after-crash.xcf"
    dest.write_bytes(b"previous copy")
    result = client.call("document.saveCopy", destPath=str(dest))
    assert result["snapshot"] == changed and dest.read_bytes().startswith(b"gimp xcf")
    client.call("document.close")
    copy = client.call("document.open", path=str(dest))["snapshot"]
    assert not layer(copy, "Subject")["visible"] and not copy["dirty"]
    assert copy["colorProfile"] == state["colorProfile"]
    check_rerender(pixels(client), edited)
    # Exercise source aliases only on the disposable, successfully reopened copy.
    alias = directory / "alias.xcf"
    os.link(dest, alias)
    saved = file_sig(dest)
    for target in (dest, alias):
        client.call("document.saveCopy", destPath=str(target), error="INVALID_ARGUMENT")
        assert file_sig(target) == saved and client.snapshot() == copy
    client.call("document.close")


def exercise_malformed(client):
    proc = client.process

    def reject(payload, code, binary=b""):
        proc.stdin.write(HEADER.pack(len(payload), len(binary)) + payload + binary)
        proc.stdin.flush()
        size, length = HEADER.unpack(read_exact(proc.stdout, HEADER.size))
        assert 0 < size <= 4 * 1024**2 and length == 0
        response = json.loads(read_exact(proc.stdout, size))
        assert response["protocol"] == 1 and response["ok"] is False, response
        err = response["error"]
        assert err["code"] == code and err["message"] and err["target"], response
        assert client.call("session.ping")["pong"]

    state = open_f0(client)
    base = dict(protocol=1, requestId="raw", session="m1-test", command="session.ping",
                document=client.document, incarnation=client.incarnation, arguments={})

    def frame(**fields):
        return json.dumps({**base, **fields}).encode()

    for payload in (b"{not json", b"[1, 2]", b"null", b"", b'{"bad":"\xff"}',
                    frame(command="session.ping\0suffix")):
        reject(payload, "INVALID_JSON")
    reject(frame(protocol=2), "UNSUPPORTED_PROTOCOL")
    reject(frame(session=None), "INVALID_ARGUMENT")
    reject(frame(session="other-session"), "STALE_SESSION")
    reject(frame(), "INVALID_ARGUMENT", bytes(range(16)))
    reject(frame(command="unknown"), "UNKNOWN_COMMAND")

    rect = dict(x=0, y=0, width=10, height=10)
    for bad in (float("nan"), float("inf"), -float("inf")):
        reject(frame(command="projection.readRect", arguments=dict(rect, width=bad)),
               "INVALID_JSON")
    overflow = frame(command="projection.readRect", arguments=dict(rect, scale="huge"))
    reject(overflow.replace(b'"huge"', b"1e999"), "INVALID_ARGUMENT")
    for field, values in (("width", (-1, 0, 2**31, 2**64)),
                          ("height", (-1, 0, 2**31)),
                          ("x", (-(2**31) - 1, 2**31)),
                          ("scale", (0, -1, 0.05, 1.5, 1e30))):
        for value in values:
            client.call("projection.readRect", error="INVALID_ARGUMENT",
                        **{**rect, field: value})
    for color in ("not-a-color", "#xyzxyz", "", "#12345", None):
        client.call("paint.begin", layerId=layer(state, "Background")["id"],
                    error="INVALID_ARGUMENT", **dict(BRUSH, colorHex=color))
    assert client.call("session.ping")["pong"] and client.snapshot() == state
    client.call("document.close")


def exercise_long_preview(client):
    # Every projection flush queues a weak reference until the GLib main
    # context runs. The old pipe loop exhausted the limit at 32,765 updates.
    snap = client.call("document.create", width=12, height=13, background="white")["snapshot"]
    rect = dict(x=0, y=0, width=12, height=13)
    before = client.call("projection.readRect", **rect)[1]
    gesture = client.call("opacity.begin", layerId=snap["layers"][0]["id"])["gestureId"]
    for i in range(33000):
        client.call("opacity.update", gestureId=gesture, opacity=(1 + i % 98) / 100)
    canceled = client.call("opacity.cancel", gestureId=gesture)
    assert canceled["snapshot"] == snap
    assert client.call("projection.readRect", **rect)[1] == before
    client.call("document.close")


def exercise_cycles(client):
    samples = []
    for cycle in range(10):
        state = open_f0(client)
        gesture = client.call("opacity.begin", layerId=layer(state, "Subject")["id"])["gestureId"]
        client.call("opacity.update", gestureId=gesture, opacity=0.2 + cycle * 0.05)
        assert client.call("opacity.commit", gestureId=gesture)["committed"]
        client.call("projection.readRect", x=0, y=0, width=256, height=256)
        assert client.call("document.close")["closed"]
        samples.append(int(subprocess.check_output(
            ["ps", "-o", "rss=", "-p", str(client.process.pid)])))
    print(f"Post-close RSS (KiB) by cycle: {samples}")
    # Allow allocator and tile cache warm-up, then catch retained F0 images.
    assert max(samples[4:]) - samples[4] < 64 * 1024, samples


def main():
    worker = sys.argv[1]
    sig = file_sig(F0)
    with tempfile.TemporaryDirectory() as directory:
        path = Path(directory)
        profile = path / "profile"
        original = exercise_sigkill(worker, profile, path)
        exercise_late_export_failure(worker, path)
        assert file_sig(F0) == sig
        with spawn(worker, profile) as proc:
            try:
                client = Client(proc)
                exercise_restart(client, path, original)
                assert file_sig(F0) == sig
                exercise_stale(client)
                exercise_savecopy(client, path, sig)
                exercise_malformed(client)
                exercise_cycles(client)
                exercise_long_preview(client)
                proc.stdin.close()
                assert proc.wait(timeout=15) == 0, proc.returncode
                assert proc.stdout.read() == b"", "unexpected bytes after last response"
            finally:
                if proc.poll() is None:
                    proc.kill()
                assert file_sig(F0) == sig, "original f0.xcf changed"
    print("M1.5 fault probes passed")


if __name__ == "__main__":
    main()
