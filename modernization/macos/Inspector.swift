// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif

struct Layers: View {
    @Bindable var app: Studio
    let tab: Tab
    let doc: Snapshot
    @State private var opacity: Double?
    @State private var collapsed = Set<String>()

    private let modes = ["normal", "multiply", "screen", "overlay", "darken-only", "lighten-only",
                         "softlight", "hardlight", "difference", "addition", "subtract", "divide"]
    var body: some View {
        VStack(spacing: 0) {
            controls
            if let layer = tab.layer { settings(layer).id(layer.id) }
            Divider()
            ScrollViewReader { proxy in
                ScrollView {
                    LazyVStack(spacing: 0) { rows(doc.layers, parent: nil, depth: 0) }
                }
                .frame(minHeight: 64, idealHeight: 64).guideTarget("layers")
                .background(.black.opacity(0.075))
                .onChange(of: tab.selected) {
                    if let id = tab.selected { proxy.scrollTo(id) }
                }
            }
        }
    }

    private func settings(_ layer: Layer) -> some View {
        VStack(spacing: 4) {
            HStack(spacing: 4) {
                Text("Blend").foregroundStyle(.secondary)
                Menu(layer.mode.replacingOccurrences(of: "-", with: " ").capitalized) {
                    ForEach(modes, id: \.self) { mode in
                        Button(mode.replacingOccurrences(of: "-", with: " ").capitalized) { app.editLayer("layer.setMode", ["mode": mode]) }
                    }
                }.help("Blend mode").frame(maxWidth: .infinity)
                Spacer(minLength: 1)
                Glyph(layer.lockContent ? "lock.fill" : "lock.open", "Lock pixels", selected: layer.lockContent) {
                    app.editLayer("layer.setLockContent", ["component": "layer", "locked": !layer.lockContent])
                }
                Glyph("pencil", "Rename layer") { app.panel = .rename }
            }
            HStack {
                Text("Opacity").foregroundStyle(.secondary)
                Slider(value: Binding(get: { opacity ?? layer.opacity }, set: { opacity = $0 }), in: 0...1) { dragging in
                    if !dragging, let opacity { app.opacity(opacity); self.opacity = nil }
                }
                Text(opacity ?? layer.opacity, format: .percent.precision(.fractionLength(0))).monospacedDigit().frame(width: 42)
            }.guideTarget("opacity")
            if layer.hasMask {
                HStack(spacing: 5) {
                    Button(tab.mask ? "Edit layer" : "Edit mask") { tab.mask.toggle() }
                    Button(layer.maskApplied ? "Disable" : "Enable") { app.editLayer("mask.setDisabled", ["disabled": layer.maskApplied]) }
                    Button("Invert") { app.editLayer("mask.invert") }
                    Spacer(minLength: 0)
                    Glyph("checkmark", "Apply mask to layer") { app.editLayer("mask.delete", ["apply": true]) }
                    Glyph("trash", "Remove mask") { app.editLayer("mask.delete") }
                }
            }
            if let text = layer.text {
                HStack {
                    Button("Edit Text…") { app.panel = .text(nil) }
                    Text(text.font).lineLimit(1).foregroundStyle(.secondary)
                    Spacer(minLength: 0)
                    Text("\(Int(text.fontSize)) px").monospacedDigit().foregroundStyle(.secondary)
                }
            } else if layer.kind == "group" {
                Button("Add Layer Inside Group") {
                    collapsed.remove(layer.id)
                    app.edit("layer.create", ["parentId": layer.id, "name": "Layer"])
                }.frame(maxWidth: .infinity, alignment: .leading)
            }
        }.padding(.horizontal, 12).padding(.bottom, 8)
    }

    private func rows(_ layers: [Layer], parent: String?, depth: Int) -> AnyView {
        AnyView(ForEach(Array(layers.enumerated()), id: \.element.id) { index, layer in
            let selected = tab.selected == layer.id
            HStack(spacing: 6) {
                Glyph(layer.visible ? "eye" : "eye.slash", "Toggle \(layer.name)") {
                    app.edit("layer.setVisibility", ["layerId": layer.id, "visible": !layer.visible])
                }
                if layer.kind == "group" {
                    Glyph(collapsed.contains(layer.id) ? "folder" : "folder.fill", "Expand or collapse group") {
                        if !collapsed.insert(layer.id).inserted { collapsed.remove(layer.id) }
                    }
                } else if let image = tab.thumbnails[layer.id] {
                    Image(decorative: image, scale: 2).resizable().scaledToFit().frame(width: 34, height: 29)
                        .background(.gray.opacity(0.18)).clipShape(RoundedRectangle(cornerRadius: 3))
                } else {
                    Image(systemName: layer.text == nil ? "photo" : "textformat").frame(width: 34)
                }
                Text(layer.name).lineLimit(1).truncationMode(.middle).frame(maxWidth: .infinity, alignment: .leading)
                if layer.hasMask { Image(systemName: "circle.lefthalf.filled").help("Layer mask") }
                if layer.lockContent { Image(systemName: "lock.fill").font(.caption) }
                if !layer.filters.isEmpty { Image(systemName: "fx").help("Live effects") }
            }
            .padding(.leading, CGFloat(min(depth,6)) * 12 + 4).padding(.trailing, 12).frame(height: 32)
            .id(layer.id)
            .background(selected ? Color.studioAccent.opacity(0.2) : .clear)
            .contentShape(Rectangle()).onTapGesture { tab.select(layer.id) }
            .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
            .contextMenu {
                Button("Rename…") { tab.select(layer.id); app.panel = .rename }
                Button("Duplicate") { app.edit("layer.duplicate", ["layerId": layer.id]) }
                Button("Move Up") { reorder(layer, parent, index-1) }.disabled(index == 0)
                Button("Move Down") { reorder(layer, parent, index+1) }.disabled(index == layers.count-1)
                if layer.kind == "group" {
                    Button("Add Layer Inside") { app.edit("layer.create", ["parentId": layer.id, "name": "Layer"]) }
                }
                if layer.hasMask {
                    Button("Apply Mask") { app.edit("mask.delete", ["layerId": layer.id, "apply": true]) }
                    Button("Remove Mask") { app.edit("mask.delete", ["layerId": layer.id]) }
                }
                Button("Delete Layer", role: .destructive) { app.edit("layer.delete", ["layerId": layer.id]) }
            }
            if selected {
                ForEach(layer.filters) { filter in
                    AppliedEffect(app: app, effect: filter)
                }
            }
            if !layer.children.isEmpty && !collapsed.contains(layer.id) {
                rows(layer.children, parent: layer.id, depth: depth + 1)
            }
        })
    }

    private func reorder(_ layer: Layer, _ parent: String?, _ position: Int) {
        var args: Arguments = ["layerId": layer.id, "position": position]
        args["parentId"] = parent
        app.edit("layer.reorder", args)
    }

    private var controls: some View {
        let position = doc.layers.position(of: tab.selected)
        return HStack(spacing: 2) {
            Glyph("plus.square", "New layer (⇧⌘N)") { app.edit("layer.create", ["name": "Layer"]) }.guideTarget("new-layer")
            Glyph("folder.badge.plus", "New group") { app.edit("layer.create", ["kind": "group", "name": "Group"]) }
            Glyph("square.on.square", "Duplicate layer") { app.editLayer("layer.duplicate") }.disabled(tab.layer == nil).guideTarget("duplicate")
            Glyph("rectangle.inset.filled", "Add white mask") { app.editLayer("mask.add") }.disabled(tab.layer?.hasMask != false)
            Divider().frame(height: 15).padding(.horizontal, 3)
            Glyph("arrow.up", "Move layer up") {
                if let position, let layer = tab.layer { reorder(layer, position.parent, position.index-1) }
            }.disabled(position?.canRaise != true)
            Glyph("arrow.down", "Move layer down") {
                if let position, let layer = tab.layer { reorder(layer, position.parent, position.index+1) }
            }.disabled(position?.canLower != true)
            Glyph("square.2.layers.3d.bottom.filled", "Merge down (⌘E)") {
                app.editLayer("layer.mergeDown")
            }.disabled(position?.canLower != true)
            Spacer(minLength: 0)
            Glyph("trash", "Delete layer") { app.editLayer("layer.delete") }.disabled(tab.layer == nil)
        }.padding(.horizontal, 10).frame(height: 35)
    }
}

private struct LayerPosition {
    let parent: String?
    let index, count: Int
    var canRaise: Bool { index > 0 }
    var canLower: Bool { index + 1 < count }
}

private extension Array where Element == Layer {
    func position(of id: String?, parent: String? = nil) -> LayerPosition? {
        guard let id else { return nil }
        for (index, layer) in enumerated() {
            if layer.id == id { return LayerPosition(parent: parent, index: index, count: count) }
            if let found = layer.children.position(of: id, parent: layer.id) { return found }
        }
        return nil
    }
}
