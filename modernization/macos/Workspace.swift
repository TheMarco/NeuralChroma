// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif
import Combine

struct Glyph: View {
    let symbol: String
    let title: String
    var selected = false
    @State private var hover = false
    let action: () -> Void

    init(_ symbol: String, _ title: String, selected: Bool = false, action: @escaping () -> Void) {
        self.symbol = symbol
        self.title = title
        self.selected = selected
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 14, weight: .medium))
                .foregroundStyle(selected ? Color.studioAccent : Color.primary)
                .frame(width: 30, height: 29)
                .background(selected ? Color.studioAccent.opacity(0.18) : hover ? .primary.opacity(0.09) : .clear, in: RoundedRectangle(cornerRadius: 6))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).onHover { hover = $0 }.help(title).accessibilityLabel(title)
            .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

struct Workspace: View {
    @Bindable var app: Studio
    private let checkpointTimer = Timer.publish(every: 30, on: .main, in: .common).autoconnect()

    var body: some View {
        VStack(spacing: 0) {
            header
            Divider()
            if app.agent.running {
                AgentStatus(agent: app.agent)
                Divider()
            }
            if let message = app.notice {
                HStack {
                    Image(systemName: "exclamationmark.triangle").foregroundStyle(.orange)
                    Text(message).textSelection(.enabled)
                    Spacer()
                    Glyph("xmark", "Dismiss") { app.notice = nil }
                }.padding(.horizontal, 14).padding(.vertical, 3).background(.orange.opacity(0.12))
                Divider()
            }
            if let tab = app.active, let doc = tab.state, let image = tab.image {
                if app.tabs.count > 1 {
                    documentTabs
                    Divider()
                }
                ToolOptions(app: app, tab: tab, doc: doc)
                Divider()
                GeometryReader { area in
                    HStack(spacing: 0) {
                        StudioDock(app: app, tab: tab, doc: doc, left: true, available: area.size)
                        Toolbox(app: app)
                        Divider()
                        VStack(spacing: 0) {
                            Viewport(app: app, tab: tab, doc: doc, image: image).id(tab.id).guideTarget("canvas")
                            Divider()
                            footer(tab, doc)
                        }
                        StudioDock(app: app, tab: tab, doc: doc, left: false, available: area.size)
                    }
                }
            } else {
                Welcome(app: app)
            }
        }
        .font(.system(size: 12)).controlSize(.small)
        .background(Color.studioPanel)
        .disabled(app.busy)
        .onReceive(checkpointTimer) { _ in
            guard app.ready else { return }
            for tab in app.tabs { tab.checkpointIfNeeded { app.notice = $0 } }
        }
        .dropDestination(for: URL.self) { urls, _ in app.open(urls); return true }
        .sheet(isPresented: Binding(get: { app.agent.presented }, set: { app.agent.presented = $0 }), onDismiss: { app.openNext() }) {
            AgentPanel(app: app)
        }
        .sheet(item: $app.panel, onDismiss: { app.openNext() }) { panel in
            StudioSheet(app: app, panel: panel)
        }
        #if canImport(NeuralHub)
        .guidedHelp(app.help, document: app.active?.id.uuidString, flags: app.helpFlags) {
            app.revealGuideControl($0)
        }
        .onChange(of: app.help.presented) { _, open in
            if !open { app.openNext() }
        }
        #endif
    }

    private var header: some View {
        GeometryReader { area in
            let wide = area.size.width >= 1240
            HStack(spacing: 7) {
                HStack(spacing: 6) {
                    Image(nsImage: NSApp.applicationIconImage).resizable().frame(width: 35, height: 35)
                    Text("NeuralChroma").font(.system(size: 15, weight: .semibold)).tracking(-0.4)
                }.padding(.trailing, 6)
                Divider().frame(height: 20)
                StudioButton("plus.square", "New", label: wide, help: "New Image (⌘N)") { app.panel = .create }.guideTarget("new")
                StudioButton("folder", "Open", label: wide, help: "Open (⌘O)") { app.chooseFiles() }.guideTarget("open")
                if let tab = app.active {
                    StudioButton("square.and.arrow.down", "Save", label: wide, help: "Save (⌘S)") { app.save() }
                    StudioButton("doc.on.doc", "Save As", label: wide, help: "Save As (⇧⌘S)") { app.save(as: true) }.guideTarget("save")
                    Divider().frame(height: 20)
                    Glyph("arrow.uturn.backward", "Undo (⌘Z)") { app.edit("history.undo") }.disabled(tab.state?.history.canUndo != true).guideTarget("undo")
                    Glyph("arrow.uturn.forward", "Redo (⇧⌘Z)") { app.edit("history.redo") }.disabled(tab.state?.history.canRedo != true).guideTarget("redo")
                    Spacer(minLength: 4)
                    Image(systemName: "doc").foregroundStyle(.secondary)
                    Text(tab.title + (tab.dirty ? "  •" : "")).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                        .help(tab.url?.path ?? tab.title)
                }
                Spacer(minLength: 4)
                if app.busy { ProgressView().controlSize(.small) }
                #if canImport(NeuralHub)
                StudioButton("questionmark.circle", "Ask", label: wide, help: "Ask NeuralChroma") {
                    app.help.open()
                }.guideTarget("help")
                #endif
                StudioButton("link", "Connect Agent", label: wide, selected: app.agent.running,
                             help: "Connect Agent · Local MCP Server") { app.agent.presented = true }
                    .accessibilityLabel("Connect Agent")
                StudioButton("magnifyingglass", "Commands", label: wide, help: "Find Commands (⌘K)") { app.panel = .commands }
                    .guideTarget("commands")
                if let tab = app.active {
                    StudioButton("rectangle.split.2x1", "Compare", selected: tab.comparison,
                                 help: "Compare with original") { tab.comparison.toggle() }.guideTarget("compare")
                    Divider().frame(height: 20)
                    HStack(spacing: 0) {
                        StudioButton("sidebar.right", "Panels", label: wide, selected: app.inspector, help: "Show or hide panels (⌥⌘I)") {
                            app.inspector.toggle()
                        }
                        Menu { PanelCommands(app: app) } label: {
                            Image(systemName: "chevron.down").font(.caption)
                        }.menuStyle(.borderlessButton).menuIndicator(.hidden).fixedSize().help("Panel layout")
                            .accessibilityLabel("Panel layout")
                    }
                    Button { app.panel = .export } label: {
                        Label("Export", systemImage: "square.and.arrow.up")
                            .font(.system(size: 12, weight: .semibold)).foregroundStyle(.black)
                            .frame(width: 94, height: 30)
                            .background(Color(red: 0.72, green: 0.65, blue: 1), in: RoundedRectangle(cornerRadius: 7))
                    }.buttonStyle(.plain).padding(.leading, 5).guideTarget("export")
                }
            }.padding(.horizontal, 14).frame(height: 45)
        }.frame(height: 45)
    }

    private var documentTabs: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 1) {
                ForEach(app.tabs) { tab in
                    HStack(spacing: 4) {
                        Button { app.active = tab } label: {
                            Text(tab.title + (tab.dirty ? "  •" : "")).lineLimit(1).truncationMode(.middle)
                                .frame(maxWidth: 180).padding(.vertical, 8).contentShape(Rectangle())
                        }
                        Glyph("xmark", "Close \(tab.title)") { app.close(tab) }
                    }.padding(.leading, 14).background(tab === app.active ? Color.studioAccent.opacity(0.16) : .clear)
                }
            }
        }.buttonStyle(.plain).frame(height: 32).background(.black.opacity(0.08))
    }

    private func footer(_ tab: Tab, _ doc: Snapshot) -> some View {
        let warning = doc.compatibility.protectedOpen || !doc.compatibility.canDisplayFaithfully
        let info = "\(doc.width) × \(doc.height) px · \(Int(doc.resolutionX)) ppi · \(doc.precision) · \(doc.colorProfile.name)"
        return HStack(spacing: 4) {
            Glyph("minus", "Zoom Out") { tab.navigation.magnify(0.8, fit: app.fitScale) }
            ZoomField(tab: tab, fit: app.fitScale).id(tab.id)
            Glyph("plus", "Zoom In") { tab.navigation.magnify(1.25, fit: app.fitScale) }
            Button("Fit") { tab.fit() }.buttonStyle(.plain).help("Fit to window (⌘0)")
            Divider().frame(height: 13).padding(.horizontal, 6)
            if warning {
                Label("Compatibility warning — Save As", systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange).lineLimit(1).help("Compatibility warning — Save As")
            } else {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 12) {
                        Text("\(doc.width) × \(doc.height) px").monospacedDigit().help(info)
                        Text(tab.comparison ? "Original on left · Current on right" : app.activeTool.instruction)
                            .foregroundStyle(.secondary)
                    }.fixedSize()
                    Text("\(doc.width) × \(doc.height) px").fixedSize().help(info)
                    EmptyView()
                }
            }
            Spacer(minLength: 0)
            ViewThatFits(in: .horizontal) {
                Text("Rev \(doc.revision)").fixedSize().foregroundStyle(.secondary)
                EmptyView()
            }
        }.padding(.horizontal, 8).frame(height: 29).font(.system(size: 11))
    }
}

private struct ZoomField: View {
    let tab: Tab
    let fit: CGFloat
    @State private var draft: String?
    @FocusState private var focused: Bool

    var body: some View {
        let scale = tab.navigation.zoom ?? fit
        let percent = String(format: "%.0f%%", scale * 100)
        TextField("Zoom", text: Binding(get: { draft ?? percent }, set: { draft = $0 }))
            .textFieldStyle(.plain).monospacedDigit().multilineTextAlignment(.center)
            .frame(width: 49, height: 20).focused($focused)
            .background(.black.opacity(focused ? 0.16 : 0.07), in: RoundedRectangle(cornerRadius: 4))
            .accessibilityLabel("Zoom percentage").help("Enter a zoom percentage · ⌘1 for actual size")
            .onSubmit {
                if let draft, let number = Double(draft.trimmingCharacters(in: CharacterSet(charactersIn: "% "))),
                   number.isFinite && number > 0 {
                    tab.navigation.magnify(number / 100 / scale, fit: fit)
                }
                focused = false
            }
            .onExitCommand { focused = false }
            .onChange(of: focused) { if !focused { draft = nil } }
    }
}

struct Welcome: View {
    let app: Studio
    private var recent: [URL] { Array(NSDocumentController.shared.recentDocumentURLs.prefix(6)) }

    var body: some View {
        HStack(alignment: .top, spacing: 48) {
            VStack(alignment: .leading, spacing: 16) {
                Text("Start editing").font(.system(size: 27, weight: .semibold)).tracking(-0.7)
                HStack {
                    Button { app.panel = .create } label: { Label("New Image", systemImage: "plus") }
                        .buttonStyle(.borderedProminent)
                    Button { app.chooseFiles() } label: { Label("Open…", systemImage: "folder") }
                }.controlSize(.large)
                Divider().padding(.vertical, 4)
                if !app.drafts.isEmpty {
                    Menu("Recover Interrupted Work (\(app.drafts.count))") {
                        ForEach(app.drafts, id: \.self) { draft in
                            Button(Recovery.title(draft)) { app.open([draft]) }
                        }
                    }
                }
                if recent.isEmpty {
                    Text("Drop an XCF, PNG, JPEG, WebP or TIFF here to open it.").foregroundStyle(.secondary)
                        .font(.body).lineSpacing(3).fixedSize(horizontal: false, vertical: true)
                } else {
                    Text("Recent").font(.headline)
                    ForEach(recent, id: \.self) { url in
                        Button { app.open([url]) } label: {
                            Label(url.lastPathComponent, systemImage: "doc").lineLimit(1).truncationMode(.middle)
                        }.buttonStyle(.plain).help(url.path)
                    }
                }
                Button("Open Cross-Platform Editor…") { app.openClassic() }.buttonStyle(.link)
                    .help("AI Studio, Photoshop interchange and other advanced tools")
            }.frame(width: 275, alignment: .leading)
            if let sample = Studio.sample, let url = Bundle.main.url(forResource: "Solstice", withExtension: "png"),
               let image = NSImage(contentsOf: url) {
                Button { app.open([sample]) } label: {
                    VStack(alignment: .leading, spacing: 12) {
                        Image(nsImage: image).resizable().scaledToFit().clipShape(RoundedRectangle(cornerRadius: 10))
                        HStack {
                            Text("Solstice").font(.headline)
                            Text("Layered XCF").foregroundStyle(.secondary)
                            Spacer()
                            Label("Open example", systemImage: "arrow.up.right").foregroundStyle(Color.studioAccent)
                        }
                    }.frame(maxWidth: 470)
                }.buttonStyle(.plain).accessibilityLabel("Open Solstice example")
            }
        }.padding(48).frame(maxWidth: .infinity, maxHeight: .infinity).background(.black.opacity(0.15))
    }
}

struct StudioButton: View {
    let symbol, title, help: String
    let label, selected: Bool
    let action: () -> Void

    init(_ symbol: String, _ title: String, label: Bool = true, selected: Bool = false,
         help: String, action: @escaping () -> Void) {
        self.symbol = symbol
        self.title = title
        self.label = label
        self.selected = selected
        self.help = help
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: symbol).font(.system(size: 14, weight: .medium))
                if label { Text(title).fontWeight(.medium) }
            }
            .padding(.horizontal, 7).frame(height: 29).fixedSize()
            .foregroundStyle(selected ? Color.studioAccent : Color.primary)
            .background(selected ? Color.studioAccent.opacity(0.15) : .clear, in: RoundedRectangle(cornerRadius: 6))
            .contentShape(Rectangle())
        }.buttonStyle(.plain).help(help).accessibilityLabel(help)
    }
}

struct PanelCommands: View {
    let app: Studio

    var body: some View {
        ForEach(StudioPanel.allCases) { panel in
            Button {
                if !app.inspector {
                    app.inspector = true
                    if !app.layout.expanded(panel) { app.layout.toggle(panel) }
                } else { app.layout.toggle(panel) }
            } label: {
                if app.layout.expanded(panel) && app.inspector {
                    Label(panel.rawValue, systemImage: "checkmark")
                } else { Text(panel.rawValue) }
            }
        }
        Divider()
        Button("Reset Panel Layout") { app.inspector = true; app.layout.reset() }
    }
}
