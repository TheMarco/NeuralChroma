// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif

extension Tool {
    static let gradients = ["linear", "radial", "bilinear", "conical"]

    var instruction: String {
        switch self {
        case .move: "Click to pick a layer · Drag to move · Space-drag to pan"
        case .marquee, .ellipse: "Drag to select an area"
        case .lasso: "Draw around the area to select"
        case .wand: "Click to select similar connected colors"
        case .crop: "Drag to crop the image"
        case .brush, .pencil: "Drag to paint · [ ] adjust size · X swaps colors"
        case .eraser: "Drag to erase pixels"
        case .fill: "Click to fill a connected area"
        case .gradient: "Drag from the first color to the second"
        case .sample: "Click to sample a color"
        case .shape: "Drag to create a shape on a new layer"
        case .text: "Click to add or edit text"
        case .hand: "Drag to pan · Double-click Hand to fit"
        case .zoom: "Click to zoom in · Option-click to zoom out · Drag to zoom to an area"
        }
    }
}

struct ToolOptions: View {
    @Bindable var app: Studio
    let tab: Tab
    let doc: Snapshot
    @AppStorage("studio.zoomWheel") private var zoomWheel = false

    var body: some View {
        HStack(spacing: 10) {
            Text(tab.comparison ? "Compare" : app.activeTool.rawValue).fontWeight(.medium)
                .lineLimit(1).frame(width: 104, alignment: .leading)
            divider
            if tab.comparison {
                Text("Drag the divider to compare the original with your edits.")
                Button("Done") { tab.comparison = false }
            } else {
                HStack(spacing: 6) {
                    PaintWell(name: "Foreground", color: $app.foreground, size: 19).guideTarget("foreground")
                    PaintWell(name: "Background", color: $app.background, size: 19)
                }
                divider
                controls
                Spacer(minLength: 2)
                if !doc.selection.empty {
                    Button("Invert") { app.edit("select.invert") }.guideTarget("invert")
                    Button("Deselect") { app.edit("select.clear") }
                    divider
                }
                ViewThatFits(in: .horizontal) {
                    HStack {
                        Button("Image Size…") { app.panel = .resize }
                        Button("Canvas Size…") { app.panel = .canvas }
                    }.fixedSize()
                    HStack(spacing: 0) {
                        Glyph("arrow.up.left.and.down.right.magnifyingglass", "Image Size") { app.panel = .resize }
                        Glyph("rectangle.dashed", "Canvas Size") { app.panel = .canvas }
                    }
                }
            }
        }
        .padding(.horizontal, 17).frame(maxWidth: .infinity, alignment: .leading)
        .lineLimit(1).frame(height: 39).background(Color.studioBar)
    }

    private var divider: some View { Divider().frame(height: 20) }

    @ViewBuilder private var controls: some View {
        switch app.activeTool {
        case .move:
            HStack(spacing: 0) {
                ForEach(["left", "centerH", "right", "top", "centerV", "bottom"], id: \.self) { alignment in
                    let horizontal = ["left", "centerH", "right"].contains(alignment)
                    let side = alignment.hasPrefix("center") ? "center" : alignment
                    let axis = horizontal ? "horizontal" : "vertical"
                    Glyph("align.\(axis).\(side)", "Align layer \(side) · \(axis)") {
                        app.editLayer("layer.align", ["alignment": alignment])
                    }
                }
            }.disabled(tab.layer == nil)
            divider
            transforms(layer: true).disabled(tab.layer == nil)
        case .brush, .pencil, .eraser:
            Text("Size")
            Slider(value: Binding(get: { app.brushSize }, set: { app.brushSize = $0.rounded() }), in: 1...500)
                .frame(minWidth: 55, maxWidth: 105).accessibilityLabel("Size")
            Text("\(Int(app.brushSize)) px").monospacedDigit().frame(width: 43)
            percent("Hardness", $app.hardness)
            percent("Opacity", $app.brushOpacity, minimum: 0.01)
        case .marquee, .ellipse, .lasso, .wand:
            Picker("Selection mode", selection: $app.selectMode) {
                ForEach(["replace", "add", "subtract", "intersect"], id: \.self) { Text($0.capitalized).tag($0) }
            }.labelsHidden().pickerStyle(.segmented).fixedSize()
            if app.tool == .wand { percent("Tolerance", $app.tolerance) }
            if doc.selection.empty { Button("Select All") { app.edit("select.all") } }
        case .fill:
            percent("Tolerance", $app.tolerance)
            Button("Fill Layer") { app.editLayer("layer.fill", ["colorHex": app.foreground.hex]) }.disabled(tab.layer == nil)
        case .gradient:
            Picker("Gradient type", selection: $app.gradient) {
                ForEach(Tool.gradients, id: \.self) { Text($0.capitalized).tag($0) }
            }.labelsHidden().pickerStyle(.segmented).fixedSize()
            Glyph("arrow.left.arrow.right", "Swap colors (X)") { app.swapColors() }
        case .sample:
            Text("Sample composite").foregroundStyle(.secondary)
            Text(app.foreground.hex.uppercased()).monospaced().textSelection(.enabled)
        case .text:
            Button("New Text…") { app.panel = .text(.init(x: doc.size.width / 2, y: doc.size.height / 2)) }
            Button("Edit Text…") { app.panel = .text(nil) }.disabled(tab.layer?.text == nil)
            if let text = tab.layer?.text { Text("\(text.font) · \(Int(text.fontSize)) px").lineLimit(1) }
        case .shape:
            Picker("Shape", selection: $app.shape) {
                ForEach(ShapeTool.allCases) { shape in
                    Text(shape == .rounded ? "Rounded" : shape.title).tag(shape.rawValue)
                }
            }.labelsHidden().pickerStyle(.segmented).fixedSize()
        case .crop:
            Button("Crop to Selection") {
                let s = doc.selection
                app.edit("image.crop", ["x": s.x, "y": s.y, "width": s.width, "height": s.height])
            }.disabled(doc.selection.empty)
            Button("Trim Transparency") { app.edit("image.trim") }
            divider
            transforms(layer: false)
        case .hand, .zoom:
            Button("Fit to Window") { tab.fit() }
            Button("100%") { tab.actualSize() }
            Toggle("Zoom with mouse wheel", isOn: $zoomWheel)
                .help("Option reverses wheel behavior. Two-finger scrolling pans the canvas.")
        }
    }

    private func percent(_ name: String, _ value: Binding<Double>, minimum: Double = 0) -> some View {
        HStack(spacing: 5) {
            Text(name).fixedSize()
            Slider(value: value, in: minimum...1).frame(minWidth: 52, maxWidth: 91).accessibilityLabel(name)
            Text(value.wrappedValue, format: .percent.precision(.fractionLength(0))).monospacedDigit().frame(width: 37)
        }
    }

    private func transforms(layer: Bool) -> some View {
        let target = layer ? "layer" : "image"
        func change(_ command: String, _ direction: String) {
            if layer { app.editLayer("layer." + command, ["direction": direction]) }
            else { app.edit("image." + command, ["direction": direction]) }
        }
        return HStack(spacing: 0) {
            Glyph("rotate.left", "Rotate \(target) left") { change("rotate90", "ccw") }
            Glyph("rotate.right", "Rotate \(target) right") { change("rotate90", "cw") }
            Glyph("arrow.left.and.right.righttriangle.left.righttriangle.right", "Flip \(target) horizontally") {
                change("flip", "horizontal")
            }
            Glyph("arrow.up.and.down.righttriangle.up.righttriangle.down", "Flip \(target) vertically") {
                change("flip", "vertical")
            }
        }
    }
}
