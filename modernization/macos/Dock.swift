// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif

enum StudioPanel: String, CaseIterable, Identifiable {
    case color = "Color", adjustments = "Adjustments", layers = "Layers", history = "History"
    var id: Self { self }
}

@MainActor @Observable
final class PanelLayout {
    private static let initialLeft: Set<StudioPanel> = []
    private let defaults: UserDefaults
    private var left: Set<StudioPanel> {
        didSet { defaults.set(left.map(\.rawValue), forKey: "studio.leftPanels") }
    }
    private var collapsed: Set<StudioPanel> {
        didSet { defaults.set(collapsed.map(\.rawValue), forKey: "studio.collapsedPanels") }
    }

    init(defaults: UserDefaults = .standard) {
        self.defaults = defaults
        left = defaults.stringArray(forKey: "studio.leftPanels").map { Set($0.compactMap(StudioPanel.init)) } ?? Self.initialLeft
        collapsed = Set((defaults.stringArray(forKey: "studio.collapsedPanels") ?? []).compactMap(StudioPanel.init))
    }

    func panels(onLeft: Bool, visible: Bool) -> [StudioPanel] {
        StudioPanel.allCases.filter { left.contains($0) == onLeft && visible }
    }

    func expanded(_ panel: StudioPanel) -> Bool { !collapsed.contains(panel) }
    func toggle(_ panel: StudioPanel) { collapsed.formSymmetricDifference([panel]) }
    func move(_ panel: StudioPanel) { left.formSymmetricDifference([panel]) }
    func reset() { left = Self.initialLeft; collapsed = [] }
}

// The lists divide the free height. A short window can scroll the full dock
// when additional mask or text controls would otherwise push a panel offscreen.
struct StudioDock: View {
    let app: Studio
    let tab: Tab
    let doc: Snapshot
    let left: Bool
    let available: CGSize

    private var panels: [StudioPanel] { app.layout.panels(onLeft: left, visible: app.inspector) }
    private var width: CGFloat { panels.contains(.layers) || panels.contains(.adjustments) ? 300 : 258 }
    private var compact: Bool { available.height < 725 }
    private var side: String { left ? "right" : "left" }

    @ViewBuilder var body: some View {
        if !panels.isEmpty {
            // Give nested layer/history lists a finite proposal. Only the
            // overflow fallback scrolls the dock itself.
            ViewThatFits(in: .vertical) {
                stack
                #if canImport(NeuralHub)
                ScrollViewReader { proxy in
                    ScrollView { stack.fixedSize(horizontal: false, vertical: true) }
                        .task(id: app.help.currentTarget) {
                            guard let group = Studio.guidePanel(for: app.help.currentTarget),
                                  panels.contains(group) else { return }
                            // Expansion can itself switch the dock into overflow.
                            await Task.yield()
                            guard !Task.isCancelled else { return }
                            proxy.scrollTo(group, anchor: .top)
                        }
                }
                #else
                ScrollView { stack.fixedSize(horizontal: false, vertical: true) }
                #endif
            }
            .frame(width: width, height: available.height, alignment: .top)
            .background(Color.studioPanel)
        }
    }

    private var stack: some View {
        VStack(spacing: 0) {
            ForEach(panels) { panel in
                if panel != panels.first { Divider() }
                header(panel).id(panel)
                if app.layout.expanded(panel) {
                    switch panel {
                    case .color: PaintColors(app: app, compact: compact)
                    case .adjustments: Adjustments(app: app, tab: tab, compact: compact)
                    case .layers: Layers(app: app, tab: tab, doc: doc).id(tab.id)
                    case .history:
                        HistoryPanel(app: app, tab: tab, doc: doc)
                            .frame(minHeight: 38, idealHeight: 38, maxHeight: panels.contains(.layers) && app.layout.expanded(.layers) ? (compact ? 38 : 85) : .infinity)
                    }
                }
            }
        }.frame(width: width)
    }

    private func header(_ panel: StudioPanel) -> some View {
        let expanded = app.layout.expanded(panel)
        return HStack(spacing: 0) {
            Button { app.layout.toggle(panel) } label: {
                HStack(spacing: 0) {
                    Image(systemName: expanded ? "chevron.down" : "chevron.right")
                        .font(.system(size: 9, weight: .bold)).foregroundStyle(.secondary).frame(width: 23)
                    Text(panel.rawValue).font(.system(size: 11, weight: .semibold))
                        .padding(.horizontal, 11).frame(height: 28)
                        .background(expanded ? Color.studioPanel : Color.clear)
                        .overlay(alignment: .top) { if expanded { Color.studioAccent.frame(height: 2) } }
                    if panel == .layers { Text("\(doc.flattened.count)").foregroundStyle(.secondary).padding(.leading, 8) }
                    Spacer(minLength: 2)
                }.contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("\(expanded ? "Collapse" : "Expand") \(panel.rawValue)")
            if panel == .adjustments, let layer = tab.layer {
                Text(layer.name).lineLimit(1).truncationMode(.middle).font(.caption).foregroundStyle(.secondary)
            } else if panel == .color {
                Text(app.foreground.hex.uppercased()).font(.caption.monospaced()).textSelection(.enabled)
            }
            Glyph(left ? "sidebar.right" : "sidebar.left", "Dock \(panel.rawValue) on the \(side)") {
                app.layout.move(panel)
            }
        }
        .padding(.trailing, 4).frame(height: 28).background(Color.studioBar)
    }
}

struct Swatches: View {
    @Binding var color: Color
    var compact = false
    private static let colors = [
        "#ffffff", "#eeeeee", "#d8d8d8", "#bbbbbb", "#999999", "#808080", "#666666", "#555555", "#444444", "#333333", "#1c1c1c", "#000000",
        "#ff3645", "#ff7438", "#ffb321", "#ffe136", "#a8db32", "#37c768", "#1aceaf", "#20c1eb", "#298fff", "#645aff", "#af50ec", "#fa55ad",
        "#a91837", "#bc4a17", "#c27b12", "#af9d05", "#5b9414", "#008849", "#00857c", "#0080a7", "#1753b2", "#37259d", "#8229a9", "#a31969",
        "#ffbaba", "#ffc899", "#ffdf9b", "#fff1a4", "#d6f79f", "#a6eabe", "#98f2e3", "#97e5f8", "#aaccff", "#beb7ff", "#ddb1ff", "#ffb8df"
    ]
    var body: some View {
        let current = color.hex
        LazyVGrid(columns: Array(repeating: GridItem(.flexible(), spacing: 2), count: 12), spacing: 2) {
            ForEach(Self.colors.prefix(compact ? 24 : 48), id: \.self) { hex in
                Button { color = Color(rgb: hex) } label: {
                    Rectangle().fill(Color(rgb: hex)).frame(height: compact ? 13 : 17)
                        .overlay {
                            if current == hex {
                                Rectangle().strokeBorder(.black, lineWidth: 3).border(.white)
                            }
                        }
                }.buttonStyle(.plain).accessibilityLabel("Choose \(hex)").help(hex.uppercased())
            }
        }
    }
}

private struct PaintColors: View {
    @Bindable var app: Studio
    let compact: Bool
    var body: some View {
        VStack {
            Swatches(color: $app.foreground, compact: compact)
            #if canImport(NeuralHub)
            HubPalette(app: app)
            #endif
        }.padding(.horizontal, 10).padding(.vertical, compact ? 6 : 9)
    }
}

private struct HistoryPanel: View {
    let app: Studio
    let tab: Tab
    let doc: Snapshot

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(spacing: 1) {
                    if let history = tab.history {
                        if history.undo.count == doc.history.undoDepth {
                            row("Initial state", offset: -history.undo.count)
                        }
                        ForEach(history.undo.reversed(), id: \.undoId) { row($0.label, offset: 1 - $0.steps) }
                        ForEach(history.redo, id: \.undoId) { row($0.label, offset: $0.steps) }
                    } else {
                        Text(doc.history.undoLabel ?? "No edits yet").foregroundStyle(.secondary)
                    }
                }.padding(6)
            }
            .onChange(of: doc.revision, initial: true) { proxy.scrollTo(0, anchor: .center) }
        }
    }

    private func row(_ title: String, offset: Int) -> some View {
        Button {
            app.edit("history.jump", ["direction": offset > 0 ? "redo" : "undo", "steps": abs(offset)])
        } label: {
            HStack(spacing: 6) {
                Image(systemName: offset == 0 ? "checkmark.circle.fill" : offset > 0 ? "arrow.uturn.forward" : "clock.arrow.circlepath")
                    .foregroundStyle(offset == 0 ? Color.studioAccent : .secondary)
                Text(title).lineLimit(1)
                Spacer(minLength: 0)
            }.padding(.horizontal, 6).frame(height: 25).contentShape(Rectangle())
                .background(offset == 0 ? Color.studioAccent.opacity(0.13) : .clear, in: RoundedRectangle(cornerRadius: 4))
        }.id(offset).buttonStyle(.plain).disabled(offset == 0).help(title)
    }
}
