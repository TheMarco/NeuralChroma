# SPDX-License-Identifier: GPL-3.0-or-later
"""Project delivery checks run by the live-worker regression suite."""

from pathlib import Path

from test_m4_acceptance import Client


def check_solstice_delivery(client: Client, directory: Path) -> None:
    """Exercise two real tabs, checking rendered files against the editor, not file sizes."""
    call = client.call
    samples = Path(__file__).resolve().parents[1] / "fixtures" / "workday"
    project = samples / "Solstice Web.xcf"
    original_file = project.read_bytes()

    def verify_export(path, expected):
        active = client.state
        call("document.importImage", path=str(path))
        assert client.projection() == expected, path.name
        call("document.close")
        client.state = active

    web = call("document.open", path=str(project))["snapshot"]
    original = client.projection()
    assert len(web["layerComps"]) == 2
    for i, comp in enumerate(web["layerComps"]):
        path = directory / f"solstice-comp-{i}.png"
        call("document.exportComp", compId=comp["id"], destPath=str(path), format="png")
        assert client.projection() == original
        call("document.layerComp", action="apply", compId=comp["id"])
        verify_export(path, client.projection())
        if i == 0:
            # The fixture opens on Golden hour. Reapplying it is a no-op,
            # including when opacity was rounded to a float in the XCF.
            assert client.state == web
        else:
            assert client.state["history"]["undoDepth"] == 1
            assert client.projection() != original
            call("history.undo")
        assert client.projection() == original

    call("image.crop", x=60, y=30, width=840, height=510)
    call("image.scale", width=420, height=255)
    web, cropped = client.state, client.projection()
    assert len(web["webSlices"]) == 3
    for i, region in enumerate(web["webSlices"]):
        path = directory / f"solstice-slice-{i}.png"
        rect = {key: region[key] for key in ("x", "y", "width", "height")}
        expected = call("projection.readRect", **rect)
        call("document.exportRegion", destPath=str(path), format="png", quality=90, **rect)
        verify_export(path, expected)

    # Keep the web design open while preparing a 16-color version in another tab.
    call("document.importImage", path=str(samples / "Solstice - Gold.png"))
    gold = client.projection()
    call("select.rect", x=315, y=90, width=320, height=320)
    piece = directory / "solstice-clip.png"
    call("edit.copyToPng", merged=True, path=str(piece))
    call("select.clear")
    call("image.convertMode", mode="indexed", palette="adaptive", maxColors=16, dither="fs")
    quantized = client.projection()
    assert len(client.state["colorProfile"]["indexedColors"]) <= 16 and quantized != gold
    call("history.undo")
    assert client.projection() == gold
    call("history.redo")
    assert client.projection() == quantized
    indexed = client.state
    output = directory / "solstice-indexed.png"
    call("document.exportImage", destPath=str(output), format="png8", palette="document")
    verify_export(output, quantized)

    client.state = web
    call("layer.pastePng", path=str(piece), x=12, y=12)
    assert client.projection() != cropped
    call("history.undo")
    assert client.projection() == cropped
    saved = directory / "solstice-edited.xcf"
    call("document.save", destPath=str(saved))
    call("document.close")
    call("document.open", path=str(saved))
    assert client.projection() == cropped and client.state["webSlices"] == web["webSlices"]
    call("document.close")
    client.state = indexed
    assert client.projection() == quantized
    call("document.close")
    assert project.read_bytes() == original_file


def check_board_delivery(client: Client, directory: Path) -> None:
    call = client.call
    base = call("document.create", width=200, height=140, background="white")["snapshot"]["layers"][0]["id"]
    frame = dict(x=20, y=15, width=120, height=70)
    board = call("layer.artboard", name="Panel", layerId=base, **frame)["layerId"]
    original = client.projection()
    call("image.scale", width=400, height=280)
    doubled = {key: 2 * value for key, value in frame.items()}
    assert client.state["layers"][0]["artboard"] == doubled
    assert not client.pixel(39, 30)[3] and client.pixel(40, 30)[3] == 255
    call("history.undo")
    assert client.state["layers"][0]["artboard"] == frame and client.projection() == original
    call("history.redo")
    assert client.state["layers"][0]["artboard"] == doubled
    call("history.undo")

    # The board is still 120x70. Only 80x40 is visible after the crop.
    call("image.crop", x=40, y=35, width=80, height=40)
    cropped = client.projection()
    region = dict(frame, x=-20, y=-20, format="png", quality=90)
    path = str(directory / "padded-board.png")
    call("document.exportRegion", destPath=path, **region, error="INVALID_ARGUMENT")
    call("document.exportRegion", destPath=path, layerId=board, **dict(region, x=-21), error="INVALID_ARGUMENT")
    call("document.exportRegion", destPath=path, layerId=board, **region)
    assert client.projection() == cropped
    call("history.undo")
    assert client.projection() == original

    # Painted masks keep their holes. An empty mask has no exportable frame.
    mask = dict(layerId=board, component="mask", colorHex="#000000")
    call("select.rect", x=50, y=25, width=26, height=24)
    call("layer.fill", **mask)
    call("select.clear")
    painted = client.projection()
    call("image.scale", width=400, height=280)
    assert not client.pixel(120, 60)[3] and client.pixel(81, 62)[3] == 255
    call("history.undo")
    assert client.projection() == painted
    call("layer.fill", **mask)
    assert "artboard" not in client.state["layers"][0]
    call("history.undo")
    assert client.state["layers"][0]["artboard"] == frame
    call("document.close")

    call("document.importImage", path=path)
    assert (client.state["width"], client.state["height"]) == (120, 70)
    assert client.projection()[3::4] == bytes(
        255 if 20 <= x < 100 and 20 <= y < 60 else 0
        for y in range(70) for x in range(120)
    )
    assert call("projection.readRect", x=20, y=20, width=80, height=40) == cropped
    call("document.close")
