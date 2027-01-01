// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI

enum Tool: String, CaseIterable, Identifiable {
    case move = "Move", marquee = "Rectangle Select", ellipse = "Ellipse Select"
    case lasso = "Lasso", wand = "Magic Wand", crop = "Crop"
    case brush = "Brush", pencil = "Pencil", eraser = "Eraser"
    case fill = "Bucket Fill", gradient = "Gradient", sample = "Eyedropper"
    case text = "Text", shape = "Shape", hand = "Hand", zoom = "Zoom"

    var id: Self { self }
    var paint: Bool { self == .brush || self == .pencil || self == .eraser }
    var selecting: Bool { [.marquee, .ellipse, .lasso, .wand].contains(self) }
    var glyph: (symbol: String, key: Character) {
        switch self {
        case .move: ("arrow.up.and.down.and.arrow.left.and.right", "v")
        case .marquee: ("rectangle.dashed", "m")
        case .ellipse: ("circle.dashed", "o")
        case .lasso: ("lasso", "l")
        case .wand: ("wand.and.stars", "w")
        case .crop: ("crop", "c")
        case .brush: ("paintbrush.pointed.fill", "b")
        case .pencil: ("pencil", "n")
        case .eraser: ("eraser", "e")
        case .fill: ("paintbrush.fill", "f")
        case .gradient: ("rectangle.lefthalf.filled", "g")
        case .sample: ("eyedropper", "i")
        case .text: ("textformat", "t")
        case .shape: ("square.on.circle", "u")
        case .hand: ("hand.raised", "h")
        case .zoom: ("magnifyingglass", "z")
        }
    }
}

extension Color {
    var hex: String {
        let color = NSColor(self).usingColorSpace(.sRGB) ?? .black
        return "#" + [color.redComponent, color.greenComponent, color.blueComponent]
            .map { String(format: "%02x", Int((min(1, max(0, $0)) * 255).rounded())) }.joined()
    }
    init(rgb: String) {
        let n = Int(rgb.trimmingCharacters(in: CharacterSet(charactersIn: "#")), radix: 16) ?? 0
        self.init(red: Double(n >> 16 & 255) / 255, green: Double(n >> 8 & 255) / 255, blue: Double(n & 255) / 255)
    }
}

extension Studio {
    func apply(_ points: [CGPoint]) {
        guard let a = points.first, let b = points.last, let tab = active, doc != nil else { return }
        let x = Int(a.x), y = Int(a.y)
        let rect = CGRect(x: min(a.x,b.x), y: min(a.y,b.y), width: abs(a.x-b.x), height: abs(a.y-b.y)).integral
        let bounds: Arguments = ["x": Int(rect.minX), "y": Int(rect.minY), "width": Int(rect.width), "height": Int(rect.height)]
        let component = tab.mask ? "mask" : "layer"
        switch tool {
        case .hand, .zoom: break // View-only tools are handled by CanvasInput.
        case .move:
            let dx = Int((b.x-a.x).rounded()), dy = Int((b.y-a.y).rounded())
            if dx == 0 && dy == 0 {
                perform(refresh: false) { try $0.call("layer.pickAt", ["x": x, "y": y]) }
            } else {
                editLayer("layer.translate", ["dx": dx, "dy": dy])
            }
        case .crop, .marquee, .ellipse, .shape:
            let openShape = tool == .shape && (shape == "line" || shape == "arrow")
            guard openShape ? hypot(b.x - a.x, b.y - a.y) >= 2 : min(rect.width, rect.height) >= 2 else { return }
            var args = bounds
            if tool == .crop {
                edit("image.crop", args)
            } else if tool == .shape {
                args["kind"] = shape
                args["fillHex"] = foreground.hex
                args["strokeHex"] = foreground.hex
                args["x1"] = a.x
                args["y1"] = a.y
                args["x2"] = b.x
                args["y2"] = b.y
                edit("shape.create", args)
            } else {
                args["mode"] = selectMode
                edit(tool == .ellipse ? "select.ellipse" : "select.rect", args)
            }
        case .lasso:
            guard points.count >= 3 else { return }
            let step = max(1, (points.count + 4095) / 4096)
            let samples = stride(from: 0, to: points.count, by: step).map { ["x": points[$0].x, "y": points[$0].y] }
            edit("select.lasso", ["points": samples, "mode": selectMode])
        case .wand:
            edit("select.contiguous", ["x": x, "y": y, "sampleMerged": true, "threshold": tolerance * 255, "mode": selectMode])
        case .sample:
            perform(refresh: false, { try $0.call("color.sample", ["x": x, "y": y]) }) { [self] data in
                if let hex = data["srgbHex"] as? String { foreground = Color(rgb: hex) }
            }
        case .text:
            if let layer, layer.text != nil && layer.rect.contains(a) { panel = .text(nil) }
            else { panel = .text(a) }
        case .brush, .pencil, .eraser:
            guard let layer else { return }
            let settings: Arguments = [
                "tool": tool.rawValue.lowercased(), "layerId": layer.id, "component": component,
                "brushSize": brushSize, "hardness": hardness, "opacity": brushOpacity,
                "pressureToOpacity": false, "colorHex": foreground.hex,
            ]
            perform { engine in
                try engine.paint(settings, points: points)
                return [:]
            }
        case .fill:
            editLayer("paint.bucketFill", ["x": x, "y": y, "component": component, "threshold": tolerance * 255,
                                            "colorHex": foreground.hex, "fillTransparent": true])
        case .gradient:
            guard a != b else { return }
            editLayer("paint.gradient", ["startX": a.x, "startY": a.y, "endX": b.x, "endY": b.y,
                                         "target": component, "fgHex": foreground.hex, "bgHex": background.hex,
                                         "shape": gradient])
        }
    }

    func copyPixels(merged: Bool = false, cut: Bool = false) {
        guard let id = layer?.id else { return }
        let path = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
        var args: Arguments = ["path": path.path, "merged": merged, "preserveDepth": true]
        if !merged {
            args["layerId"] = id
            args["component"] = active?.mask == true ? "mask" : "layer"
        }
        perform(refresh: false, { engine in
            defer { try? FileManager.default.removeItem(at: path) }
            try engine.call("edit.copyToPng", args)
            return ["png": try Data(contentsOf: path)]
        }) { [self] data in
            guard let png = data["png"] as? Data else { return }
            NSPasteboard.general.clearContents()
            guard NSPasteboard.general.setData(png, forType: .png) else {
                notice = "Could not write the image to the clipboard."
                return
            }
            // Clear only after macOS accepts the image. Otherwise Cut can lose pixels.
            if cut { editLayer("select.clearPixels", ["component": args["component"] ?? "layer"]) }
        }
    }

    func paste() {
        let board = NSPasteboard.general
        guard let png = board.data(forType: .png) ?? board.data(forType: .tiff)
            .flatMap({ NSBitmapImageRep(data: $0)?.representation(using: .png, properties: [:]) }) else {
            notice = "Copy an image to the clipboard first."
            return
        }
        perform { engine in
            let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".png")
            defer { try? FileManager.default.removeItem(at: file) }
            try png.write(to: file, options: .withoutOverwriting)
            return try engine.call("layer.pastePng", ["path": file.path, "name": "Pasted Image"])
        }
    }
}
