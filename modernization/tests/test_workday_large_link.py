# SPDX-License-Identifier: GPL-3.0-or-later
"""Standalone larger-file regression for the native Smart Object cache."""
import os
import subprocess
import sys
import tempfile
import random
import struct
import zlib
from pathlib import Path


def check_legacy_cache(client, td):
    # Created with the 182fff2 worker using smart.convert on a text layer
    # followed by layer.duplicate. Each layer originally held its own XCF.
    source = Path(__file__).resolve().parents[1] / "fixtures/legacy-smart-instances.xcf"
    converted = Path(td) / "migrated.xcf"
    call = client.call
    root = call("document.open", path=str(source))["snapshot"]
    assert not root["dirty"]
    refs = [l["smartObject"]["sourceHash"] for l in root["layers"] if "smartObject" in l]
    assert len(refs) == 2 and len(set(refs)) == 1
    call("document.save", destPath=str(converted))
    call("document.close")
    root = call("document.open", path=str(converted))["snapshot"]
    instances = [layer for layer in root["layers"] if "smartObject" in layer]
    assert len(instances) == 2
    for layer in instances:
        client.state = root
        child = call("document.openSmart", layerId=layer["id"])["snapshot"]
        assert child["layers"][0]["text"]["content"] == "Legacy"
        call("document.close")
    client.state = root
    call("document.close")


def check_large_link(client, td):
    call = client.call
    p=Path(td)/"source.png"
    rng=random.Random(22)
    size=3456
    def chunk(tag, data):
        return struct.pack(">I", len(data))+tag+data+struct.pack(">I",zlib.crc32(tag+data))
    with p.open("wb") as f:
        f.write(b"\x89PNG\r\n\x1a\n"+chunk(b"IHDR",struct.pack(">IIBBBBB",size,size,8,2,0,0,0)))
        z=zlib.compressobj(0)
        for i in range(0,size,64):
            f.write(chunk(b"IDAT",z.compress(b"".join(b"\0"+rng.randbytes(3*size) for _ in range(64)))))
        f.write(chunk(b"IDAT",z.flush()))
        f.write(chunk(b"IEND",b""))
    base=call("document.create",width=96,height=80,background="white")["snapshot"]["layers"][0]["id"]
    call("smart.convert",layerIds=[base])["layerId"]
    obj=client.state["layers"][0]["smartObject"]
    call("smart.link",objectId=obj["id"],version=obj["version"],path=str(p))
    xcf=Path(td)/"linked.xcf"
    call("document.save",destPath=str(xcf))
    print("XCF bytes", xcf.stat().st_size)
    assert xcf.stat().st_size>32*1024**2
    original = client.state["layers"][0]["id"]
    copies = [call("layer.duplicate", layerId=original)["layerId"] for _ in range(3)]
    shared = Path(td) / "shared.xcf"
    call("document.save", destPath=str(shared))
    print("XCF bytes with four instances", shared.stat().st_size)
    assert shared.stat().st_size < xcf.stat().st_size + 1024**2
    call("layer.delete", layerId=original)
    call("layer.delete", layerIds=copies)
    deleted = Path(td) / "deleted.xcf"
    call("document.save", destPath=str(deleted))
    assert deleted.stat().st_size < 1024**2
    call("history.undo")
    for layer in copies:
        call("smart.rasterize", layerId=layer)
    released = Path(td) / "released.xcf"
    call("document.save", destPath=str(released))
    assert released.stat().st_size < 1024**2
    call("history.undo")
    call("document.openSmart", layerId=copies[-1])
    assert client.state["width"] == size
    call("document.close")
    p.rename(p.with_suffix(".offline"))
    call("document.open",path=str(shared))
    obj=client.state["layers"][0]["smartObject"]
    assert obj["linkedFile"]==str(p)
    assert call("smart.link",objectId=obj["id"],version=obj["version"],embed=True)["instances"] == 4
    call("document.openSmart",layerId=client.state["layers"][0]["id"])
    assert client.state["width"]==size
    print("linked cache reopened offline")

if __name__ == "__main__":
    from test_m4_acceptance import Client
    from test_workday_patch import check_workday_patch
    from test_workday_slices import check_workday_slices

    with tempfile.TemporaryDirectory() as td, subprocess.Popen(
        [sys.argv[1]], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
        env=dict(os.environ, G_DEBUG="fatal-warnings"),
    ) as worker:
        client = Client(worker)
        try:
            check_workday_slices(client, Path(td))
            check_workday_patch(client, Path(td))
            check_legacy_cache(client, td)
            check_large_link(client, td)
        finally:
            worker.stdin.close()
            worker.wait(timeout=15)
        assert worker.returncode == 0
    print("Workday native regression checks passed")
