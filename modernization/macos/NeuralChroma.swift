// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif
import Darwin

#if !CHROMA_AGENT_TEST
@main
#endif
enum ChromaEntry {
    @MainActor static func main() {
        // Broken pipes must never terminate the editor or its stdio bridge.
        signal(SIGPIPE, SIG_IGN)
        if CommandLine.arguments.dropFirst().first == "--mcp-stdio" {
            do { try MCPWire.serveStdio() } catch { exit(1) }
            return
        }
        NeuralChroma.main()
    }
}

struct NeuralChroma: App {
    @NSApplicationDelegateAdaptor(StudioDelegate.self) private var delegate
    @AppStorage("studio.appearance") private var appearance = "Dark"

    @AppStorage("studio.zoomWheel") private var zoomWheel = false

    private var scheme: ColorScheme? {
        appearance == "System" ? nil : (appearance == "Light" ? .light : .dark)
    }

    var body: some Scene {
        Window("NeuralChroma", id: "studio") {
            Workspace(app: delegate.studio)
                .frame(minWidth: 920, minHeight: 640)
                .background(WindowAnchor(studio: delegate.studio))
                .preferredColorScheme(scheme)
                .tint(.studioAccent)
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1370, height: 890)
        .commands {
            #if canImport(NeuralHub)
            HubConnectionCommands(manual: .chroma)
            CommandGroup(before: .help) {
                Button("Ask NeuralChroma…") { delegate.studio.help.open() }
                    .disabled(!delegate.studio.ready)
            }
            #endif
            StudioCommands(app: delegate.studio)
        }

        Settings {
            Form {
                Toggle("Zoom with mouse wheel", isOn: $zoomWheel)
                Picker("Appearance", selection: $appearance) {
                    ForEach(["System", "Light", "Dark"], id: \.self) { Text($0) }
                }.pickerStyle(.segmented)
            }.padding(24).frame(width: 370).preferredColorScheme(scheme)
        }
    }
}

@MainActor
final class StudioDelegate: NSObject, NSApplicationDelegate {
    let studio = Studio()

    func applicationDidFinishLaunching(_ notification: Notification) {
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        let files = CommandLine.arguments.dropFirst().filter { $0.hasPrefix("/") && FileManager.default.fileExists(atPath: $0) }
        studio.open(files.map { URL(fileURLWithPath: $0) })
    }

    func application(_ application: NSApplication, open urls: [URL]) { studio.open(urls) }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { true }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard studio.ready else { NSSound.beep(); return .terminateCancel }
        guard studio.tabs.contains(where: \.dirty) else { return .terminateNow }
        DispatchQueue.main.async { [studio] in studio.closeAll { NSApp.terminate(nil) } }
        return .terminateCancel
    }
}

// SwiftUI owns the window delegate. Forward every other callback to it while
// intercepting the red close button before the view or unsaved tabs disappear.
private struct WindowAnchor: NSViewRepresentable {
    let studio: Studio
    final class Proxy: NSView, NSWindowDelegate {
        weak var owner: NSWindowDelegate?
        weak var studio: Studio?

        override func viewDidMoveToWindow() {
            super.viewDidMoveToWindow()
            guard let window, window.delegate !== self else { return }
            owner = window.delegate
            window.delegate = self
        }
        override func viewWillMove(toWindow newWindow: NSWindow?) {
            if let window, window.delegate === self { window.delegate = owner }
            super.viewWillMove(toWindow: newWindow)
        }
        override func responds(to selector: Selector!) -> Bool {
            super.responds(to: selector) || owner?.responds(to: selector) == true
        }
        override func forwardingTarget(for selector: Selector!) -> Any? {
            owner?.responds(to: selector) == true ? owner : super.forwardingTarget(for: selector)
        }
        func windowShouldClose(_ sender: NSWindow) -> Bool {
            guard let studio, studio.ready else { NSSound.beep(); return false }
            if studio.tabs.contains(where: \.dirty) {
                studio.closeAll { sender.performClose(nil) }
                return false
            }
            return owner?.windowShouldClose?(sender) ?? true
        }
    }
    func makeNSView(context: Context) -> Proxy {
        let anchor = Proxy()
        anchor.studio = studio
        return anchor
    }
    func updateNSView(_ nsView: Proxy, context: Context) {}
}

struct StudioCommands: Commands {
    let app: Studio
    private var tab: Tab? { app.active }

    private func route(_ action: Selector, _ edit: () -> Void) {
        if NSApp.keyWindow?.firstResponder is NSText || NSApp.modalWindow != nil || app.panel != nil ||
            !(NSApp.keyWindow?.delegate is WindowAnchor.Proxy) {
            NSApp.sendAction(action, to: nil, from: nil)
        } else if app.editing { edit() }
    }

    var body: some Commands {
        CommandGroup(replacing: .newItem) {
            Button("New Image…") { app.panel = .create }.keyboardShortcut("n").disabled(!app.ready)
            Button("Open…") { app.chooseFiles() }.keyboardShortcut("o").disabled(!app.ready)
            Menu("Open Recent") {
                ForEach(NSDocumentController.shared.recentDocumentURLs, id: \.self) { url in
                    Button(url.lastPathComponent) { app.open([url]) }
                }
                Divider()
                Button("Clear Menu") { NSDocumentController.shared.clearRecentDocuments(nil) }
            }.disabled(!app.ready)
            Button("Close Document") { if let tab { app.close(tab) } }
                .keyboardShortcut("w").disabled(!app.editing)
        }
        CommandGroup(replacing: .saveItem) {
            Group {
                Button("Save") { app.save() }.keyboardShortcut("s")
                Button("Save As…") { app.save(as: true) }.keyboardShortcut("s", modifiers: [.command,.shift])
                Button("Export Image…") { app.panel = .export }.keyboardShortcut("e", modifiers: [.command,.shift])
                Divider()
                Button("Save a Copy in Cross-Platform Editor…") { app.sendCopy() }
            }.disabled(!app.editing)
            Button("Open Cross-Platform Editor…") { app.openClassic() }.disabled(!app.ready)
        }
        CommandGroup(replacing: .undoRedo) {
            Button("Undo " + (app.doc?.history.undoLabel ?? "")) { app.edit("history.undo") }
                .keyboardShortcut("z").disabled(!app.editing || app.doc?.history.canUndo != true)
            Button("Redo " + (app.doc?.history.redoLabel ?? "")) { app.edit("history.redo") }
                .keyboardShortcut("z", modifiers: [.command,.shift]).disabled(!app.editing || app.doc?.history.canRedo != true)
        }
        CommandGroup(replacing: .pasteboard) {
            Button("Cut") { route(#selector(NSText.cut(_:))) { app.copyPixels(cut: true) } }.keyboardShortcut("x")
            Button("Copy") { route(#selector(NSText.copy(_:))) { app.copyPixels() } }.keyboardShortcut("c")
            Button("Copy Merged") { app.copyPixels(merged: true) }.keyboardShortcut("c", modifiers: [.command,.shift])
                .disabled(!app.editing || app.layer == nil)
            Button("Paste") { route(#selector(NSText.paste(_:))) { app.paste() } }.keyboardShortcut("v")
            Button("Select All") { route(#selector(NSText.selectAll(_:))) { app.edit("select.all") } }.keyboardShortcut("a")
            Divider()
            Button("Find Commands…") { app.panel = .commands }.keyboardShortcut("k").disabled(!app.ready)
        }
        CommandMenu("Agent") {
            Button("Connect Agent…") { app.agent.presented = true }.disabled(!app.ready)
            if app.agent.running {
                Button("Stop Local MCP Server") { app.agent.stop() }
            }
        }
        CommandMenu("Image") {
            Group {
                Button("Scale Image…") { app.panel = .resize }
                Button("Canvas Size…") { app.panel = .canvas }
                Button("Trim Transparent Edges") { app.edit("image.trim") }
                Divider()
                Button("Rotate Right") { app.edit("image.rotate90", ["direction": "cw"]) }
                Button("Rotate Left") { app.edit("image.rotate90", ["direction": "ccw"]) }
                Button("Flip Horizontally") { app.edit("image.flip", ["direction": "horizontal"]) }
                Button("Flip Vertically") { app.edit("image.flip", ["direction": "vertical"]) }
                Divider()
                Button("Flatten Image") { app.edit("image.flatten") }
            }.disabled(!app.editing)
        }
        CommandMenu("Layer") {
            Button("New Layer") { app.edit("layer.create", ["name": "Layer"]) }
                .keyboardShortcut("n", modifiers: [.command,.shift]).disabled(!app.editing)
            Button("New Group") { app.edit("layer.create", ["name": "Group", "kind": "group"]) }.disabled(!app.editing)
            Divider()
            Group {
                Button("Duplicate") { app.editLayer("layer.duplicate") }.keyboardShortcut("j")
                Button("Layer via Copy") { app.editLayer("layer.viaCopy", ["cut": false]) }
                Button("Rename…") { app.panel = .rename }
                Button("Merge Down") { app.editLayer("layer.mergeDown") }.keyboardShortcut("e")
                Button("Fill with Foreground") { app.editLayer("layer.fill", ["colorHex": app.foreground.hex]) }
                Button("Add Alpha Channel") { app.editLayer("layer.addAlpha") }.disabled(app.layer?.hasAlpha == true)
                Button("Layer to Image Size") { app.editLayer("layer.resizeToImage") }
                Button("Delete Layer") { app.editLayer("layer.delete") }
            }.disabled(!app.editing || app.layer == nil)
        }
        CommandMenu("Select") {
            Group {
                Button("All Pixels") { app.edit("select.all") }.keyboardShortcut("a", modifiers: [.command, .shift])
                Button("Deselect") { app.edit("select.clear") }.keyboardShortcut("d")
                Button("Reselect") { app.edit("select.reselect") }.keyboardShortcut("d", modifiers: [.command,.shift])
                Button("Invert Selection") { app.edit("select.invert") }.keyboardShortcut("i", modifiers: [.command,.shift])
                Button("Select Layer Alpha") { app.editLayer("select.fromLayerAlpha") }
                Button("Clear Selected Pixels") { app.editLayer("select.clearPixels") }.disabled(app.doc?.selection.empty != false)
                Button("Mask Background") { app.editLayer("select.maskBackground") }.disabled(app.doc?.selection.empty != false)
            }.disabled(!app.editing)
        }
        CommandMenu("Tools") {
            ForEach(Tool.allCases) { tool in
                Button(tool.rawValue) { app.activate(tool) }
                    .keyboardShortcut(KeyEquivalent(tool.glyph.key), modifiers: []).disabled(!app.editing)
            }
            Divider()
            Button("Decrease Brush Size") { app.brushSize = max(1, app.brushSize - 2) }
                .keyboardShortcut("[", modifiers: []).disabled(!app.editing || !app.tool.paint)
            Button("Increase Brush Size") { app.brushSize = min(500, app.brushSize + 2) }
                .keyboardShortcut("]", modifiers: []).disabled(!app.editing || !app.tool.paint)
            Button("Default Colors") { app.resetColors() }.keyboardShortcut("d", modifiers: []).disabled(!app.editing)
            Button("Swap Colors") { app.swapColors() }.keyboardShortcut("x", modifiers: []).disabled(!app.editing)
        }
        CommandGroup(after: .toolbar) {
            Group {
                Button("Fit to Window") { tab?.fit() }.keyboardShortcut("0")
                Button("Actual Size") { tab?.actualSize() }.keyboardShortcut("1")
                Button("Zoom In") { tab?.navigation.magnify(1.25, fit: app.fitScale) }.keyboardShortcut("=")
                Button("Zoom Out") { tab?.navigation.magnify(0.8, fit: app.fitScale) }.keyboardShortcut("-")
                Button("Compare with Original") { tab?.comparison.toggle() }.keyboardShortcut("\\", modifiers: [])
                Button(app.inspector ? "Hide Panels" : "Show Panels") { app.inspector.toggle() }
                    .keyboardShortcut("i", modifiers: [.command,.option])
                Menu("Panels") { PanelCommands(app: app) }
            }.disabled(!app.editing)
        }
    }
}
