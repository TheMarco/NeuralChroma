// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif

// One drag commits one undoable edit. A numeric update to an existing filter
// keeps its other GEGL properties, its blend settings and its stack position.
private struct Adjustment: Identifiable {
    let id, title, key: String
    let range: ClosedRange<Double>
    let initial: Double

    init(_ operation: String, _ title: String, _ key: String, _ range: ClosedRange<Double>, _ initial: Double) {
        id = "gegl:" + operation
        self.title = title
        self.key = key
        self.range = range
        self.initial = initial
    }

    static let basic = [
        Adjustment("exposure", "Exposure", "exposure", -4...4, 0),
        Adjustment("brightness-contrast", "Contrast", "contrast", 0...2, 1),
        Adjustment("saturation", "Saturation", "scale", 0...2, 1),
        Adjustment("color-temperature", "White balance", "intendedTemperature", 1000...25000, 6500),
        Adjustment("hue-chroma", "Hue", "hue", -180...180, 0),
    ]
    static let effects = [
        Adjustment("shadows-highlights", "Shadows", "shadows", -100...100, 24),
        Adjustment("gaussian-blur", "Blur", "stdDevX", 0...250, 4.5),
        Adjustment("motion-blur-linear", "Motion blur", "length", 0...300, 14),
        Adjustment("unsharp-mask", "Sharpen", "scale", 0...10, 0.8),
        Adjustment("dropshadow", "Drop shadow", "radius", 0...100, 16),
        Adjustment("vignette", "Vignette", "radius", 0.1...3, 1.05),
    ]

    @MainActor func commit(_ value: Double, app: Studio, layer: Layer, effect: Layer.Effect?) {
        guard app.editing, app.layer?.id == layer.id else { return }
        var properties = [key: value]
        if key == "stdDevX" && (effect == nil || effect?.value("stdDevY") == effect?.value(key)) {
            properties["stdDevY"] = value
        }
        if let effect {
            app.editLayer("filter.revise", ["filterId": effect.id, "properties": properties])
        } else {
            let args: Arguments = ["layerId": layer.id, "operation": id, "name": title, "properties": properties]
            app.perform { engine in
                try engine.gesture("filter.previewBegin", args, id: "previewId",
                                   commit: "filter.commitLive", cancel: "filter.previewAbort")
                return [:]
            }
        }
    }
}

struct Adjustments: View {
    let app: Studio
    let tab: Tab
    let compact: Bool

    var body: some View {
        VStack(spacing: compact ? 2 : 6) {
            ForEach(Adjustment.basic) { setting in
                let filter = tab.layer?.filters.first { $0.operation == setting.id && $0.visible }
                AmountSlider(app: app, setting: setting, effect: filter)
                    .guideTarget(setting.id == "gegl:exposure" ? "exposure" :
                                 setting.id == "gegl:color-temperature" ? "balance" :
                                 setting.id == "gegl:saturation" ? "saturation" : "")
                    .frame(height: compact ? 20 : 23)
            }
            Divider().padding(.vertical, 3)
            LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 5), count: 3), spacing: 5) {
                ForEach(Adjustment.effects) { effect in
                    Button {
                        if let layer = tab.layer {
                            effect.commit(effect.initial, app: app, layer: layer, effect: nil)
                        }
                    } label: {
                        Text(effect.title).lineLimit(1).frame(maxWidth: .infinity)
                    }.help("Add \(effect.title) as an editable live effect")
                        .accessibilityLabel("Add \(effect.title)")
                }
            }
        }
        .padding(.horizontal, 12).padding(.vertical, compact ? 6 : 10)
        .disabled(tab.layer == nil || tab.mask)
        .id(tab.id.uuidString + (tab.selected ?? ""))
    }
}

private struct AmountSlider: View {
    let app: Studio
    let setting: Adjustment
    let effect: Layer.Effect?
    @State private var draft: Double?
    private var current: Double { effect?.value(setting.key) ?? setting.initial }

    var body: some View {
        let value = draft ?? current
        HStack(spacing: 7) {
            Text(setting.title).font(.system(size: 11.5)).lineLimit(1).frame(width: 80, alignment: .leading)
            Slider(value: Binding(get: { value }, set: { draft = $0 }), in: setting.range) { tracking in
                if !tracking, let draft {
                    if let layer = app.layer, draft != current {
                        setting.commit(draft, app: app, layer: layer, effect: effect)
                    }
                    self.draft = nil
                }
            }
            .accessibilityLabel(setting.title)
            .help(effect.map { "Adjust " + $0.name } ?? "Adjust to add a live effect")
            Text(value, format: .number.grouping(.never).precision(.fractionLength(setting.range.upperBound > 10 ? 0 : 2)))
                .monospacedDigit().font(.system(size: 11)).frame(width: 40, alignment: .trailing)
                .foregroundStyle(effect == nil ? Color.secondary : Color.studioAccent)
        }
    }
}

struct AppliedEffect: View {
    let app: Studio
    let effect: Layer.Effect
    @State private var expanded = false
    private var adjustment: Adjustment? {
        (Adjustment.basic + Adjustment.effects).first { $0.id == effect.operation }
    }

    var body: some View {
        VStack(spacing: 2) {
            HStack(spacing: 4) {
                Glyph(effect.visible ? "eye" : "eye.slash", "Toggle \(effect.name)") {
                    app.editLayer("filter.setVisible", ["filterId": effect.id, "visible": !effect.visible])
                }
                if adjustment != nil {
                    Button {
                        expanded.toggle()
                    } label: {
                        HStack {
                            Text(effect.name).lineLimit(1)
                            Image(systemName: expanded ? "chevron.up" : "slider.horizontal.3").foregroundStyle(.secondary)
                            Spacer(minLength: 0)
                        }.contentShape(Rectangle())
                    }.buttonStyle(.plain).help("Adjust \(effect.name)")
                } else { Text(effect.name).lineLimit(1); Spacer() }
                Glyph("xmark", "Remove \(effect.name)") { app.editLayer("filter.remove", ["filterId": effect.id]) }
            }.padding(.leading, 27)
            if expanded, let adjustment {
                AmountSlider(app: app, setting: adjustment, effect: effect)
                    .padding(.horizontal, 12).padding(.bottom, 6)
            }
        }.font(.caption).background(.primary.opacity(0.025))
    }
}
