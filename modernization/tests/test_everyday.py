#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Small XCF and undo cases for everyday desktop operations."""
import os
import subprocess
import sys
import tempfile
from pathlib import Path

from test_m4_acceptance import Client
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
        ("text.replace", dict(edits=[same_text])),
        ("text.replace", dict(edits=[invalid], error="INVALID_ARGUMENT")),
        ("text.replace", dict(edits=[dict(layerId=first, content="Changed"), invalid],
                              error="INVALID_ARGUMENT")),
    ]:
        call(command, **args)
        # Rejected edits return no snapshot. Ask the worker for its actual history.
        assert call("document.snapshot")["snapshot"] == before, (command, args)
    call("history.redo")
    assert client.state["layers"][0]["name"] == "Return on redo"

    call("mask.properties", layerId=base, density=40, feather=1)
    call("layer.properties", layerId=base, property="tag", tag=4)
    call("history.undo")
    before = client.state
    call("mask.properties", layerId=base, density=40, feather=1)
    assert client.state == before
    call("history.redo")
    assert next(l for l in client.state["layers"] if l["id"] == base)["colorTag"] == 4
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
            check_adjusted_mask_paint(client)
            check(client, Path(tmp))
        finally:
            proc.stdin.close()
    assert proc.returncode==0
    print("Everyday workflows passed")
