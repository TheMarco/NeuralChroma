// SPDX-License-Identifier: GPL-3.0-or-later
import Foundation
import CoreGraphics

@main
struct Smoke {
    static func navigation() {
        var view = CanvasNavigation()
        let cursor = CGPoint(x: 110, y: -40)
        view.scroll(dx: 10, dy: -15, precise: true, horizontal: false, zooming: false, fit: 0.5, at: cursor)
        precondition(view.pan == CGSize(width: 10, height: -15) && view.zoom == nil)
        view.scroll(dx: 0, dy: 4, precise: false, horizontal: false, zooming: true, fit: 0.5, at: cursor)
        precondition(view.zoom == 1 && view.pan == CGSize(width: -90, height: 10))
        view.magnify(0.5, fit: 0.5, at: cursor)
        precondition(view.pan == CGSize(width: 10, height: -15))
        view.scroll(dx: 0, dy: 1, precise: false, horizontal: true, zooming: false, fit: 0.5, at: cursor)
        precondition(view.pan == CGSize(width: 42, height: -15))
        view.zoomTo(CGRect(x: 342, y: 210, width: 200, height: 150),
                    viewport: CGSize(width: 800, height: 600), fit: 0.5)
        precondition(view.zoom == 2 && view.pan == .zero)
    }

    static func main() throws {
        navigation()
        let contents = URL(fileURLWithPath: CommandLine.arguments[1])
        let sample = URL(fileURLWithPath: CommandLine.arguments[2])
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: false)
        defer { try? FileManager.default.removeItem(at: folder) }
        let project = folder.appendingPathComponent("Round trip.xcf")
        let png = folder.appendingPathComponent("Composite.png")
        let engine = try Engine(contents: contents)
        try engine.open(sample)
        let start = try engine.projection()
        let result = try engine.call("layer.create", ["name": "Native test"])
        let layer = result["layerId"] as! String
        try engine.paint(["tool": "brush", "layerId": layer, "component": "layer", "brushSize": 42,
                          "hardness": 1, "pressureToOpacity": false, "colorHex": "#ff00ff"],
                         points: [CGPoint(x: 22, y: 22), CGPoint(x: 120, y: 30)])
        let edited = try engine.projection()
        precondition(edited.dataProvider!.data! as Data != start.dataProvider!.data! as Data)
        try engine.call("history.undo")
        let restored = try engine.projection()
        precondition(restored.dataProvider!.data! as Data == start.dataProvider!.data! as Data)
        try engine.call("history.redo")
        try engine.call("document.save", ["destPath": project.path])
        precondition(engine.snapshot?.dirty == false)
        try engine.call("document.close")
        try engine.open(project)
        let reopened = try engine.projection()
        precondition(reopened.dataProvider!.data! as Data == edited.dataProvider!.data! as Data)
        try engine.call("document.exportImage", ["destPath": png.path, "format": "png"])
        try engine.call("document.close")
        try engine.open(png)
        precondition(engine.snapshot?.imported == true && engine.snapshot?.width == start.width)
        try engine.call("document.close")

        // A large canvas uses a reduced preview. A zoomed viewport and the saved
        // document must retain the source pixels and the native selection shape.
        try engine.call("document.create", ["width": 4096, "height": 192, "background": "white"])
        let preview = try engine.projection()
        precondition(preview.width == 2560 && preview.height == 120)
        let id = engine.snapshot!.layers[0].id
        try engine.call("select.ellipse", ["x": 3001, "y": 12, "width": 40, "height": 40, "mode": "replace"])
        precondition((engine.snapshot?.selection.contours?.first?.count ?? 0) > 8)
        try engine.call("layer.fill", ["layerId": id, "colorHex": "#ff00ff"])
        let tile = try engine.readPixels(x: 3001, y: 12, width: 40, height: 40)
        let bytes = tile.dataProvider!.data! as Data
        precondition(bytes[1] == 255 && bytes[4 * (20 * 40 + 20) + 1] == 0)
        let clip = folder.appendingPathComponent("Copy.png")
        let bounds = try engine.call("edit.copyToPng", ["layerId": id, "component": "layer", "path": clip.path, "preserveDepth": true])
        precondition(bounds["width"] as? Int == 40)
        try engine.call("select.clear")
        try engine.call("layer.pastePng", ["path": clip.path, "name": "Pasted Image"])
        precondition(engine.snapshot?.layers.first?.name == "Pasted Image")
        try engine.call("history.undo")
        try engine.gesture("opacity.begin", ["layerId": id], id: "gestureId",
                           commit: "opacity.commit", cancel: "opacity.cancel") { token in
            try engine.call("opacity.update", token.merging(["opacity": 0.5]) { _, new in new })
        }
        precondition(engine.snapshot?.layers.first?.opacity == 0.5)
        try engine.gesture("filter.previewBegin", ["layerId": id, "operation": "gegl:exposure",
            "name": "Exposure", "properties": ["exposure": 0.4]], id: "previewId",
            commit: "filter.commitLive", cancel: "filter.previewAbort")
        let effect = engine.snapshot!.layers[0].filters[0]
        precondition(effect.operation == "gegl:exposure" && effect.value("exposure") == 0.4)
        try engine.call("filter.revise", ["layerId": id, "filterId": effect.id, "properties": ["exposure": 0.7]])
        let history = try engine.history()
        precondition(history.undo.first?.steps == 1 && history.undo.count == engine.snapshot?.history.undoDepth)
        try engine.call("history.jump", ["direction": "undo", "steps": 1])
        precondition(engine.snapshot?.layers.first?.filters.first?.value("exposure") == 0.4)
        try engine.call("history.jump", ["direction": "redo", "steps": 1])
        precondition(engine.snapshot?.layers.first?.filters.first?.value("exposure") == 0.7)
        try engine.call("text.create", ["content": "Native", "fontSize": 24, "x": 24, "y": 24])
        precondition(engine.snapshot?.layers.first?.text?.content == "Native")
        try engine.call("image.crop", ["x": 0, "y": 0, "width": 220, "height": 120])
        precondition(engine.snapshot?.width == 220 && engine.snapshot?.height == 120)
        let draft = folder.appendingPathComponent("Recovery/Work.xcf")
        try Recovery.store(engine, to: draft, revision: engine.snapshot!.revision)
        precondition(engine.snapshot?.dirty == true && engine.snapshot?.path == "")
        try engine.call("document.close")
        try engine.open(draft)
        precondition(engine.snapshot?.width == 220 && engine.snapshot?.layers.first?.text?.content == "Native")
        try engine.call("document.close")
        print("Swift worker round trip passed (\(start.width) × \(start.height))")
    }
}
