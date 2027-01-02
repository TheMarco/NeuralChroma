// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI
#if canImport(NeuralHub)
import NeuralHub
#endif
import UniformTypeIdentifiers

private extension URL {
    func sameFile(as other: URL?) -> Bool {
        guard let other else { return false }
        if resolvingSymlinksInPath() == other.resolvingSymlinksInPath() { return true }
        func identity(_ file: URL) -> NSObject? {
            try? file.resourceValues(forKeys: [.fileResourceIdentifierKey]).fileResourceIdentifier as? NSObject
        }
        guard let identifier = identity(self) else { return false }
        return identifier.isEqual(identity(other))
    }
}

// I/O stays off the main actor. Each task returns the state even if a subsequent
// preview read failed, so a successful edit can never silently clear the dirty flag.
// The queue is the sole reader and writer of the non-Sendable Engine.
private final class Session: @unchecked Sendable {
    private let queue = DispatchQueue(label: "org.neuralchroma.tab", qos: .userInitiated)
    private var engine: Engine?

    func detail(_ rect: CGRect, revision: Int) async -> CGImage? {
        await withCheckedContinuation { continuation in
            queue.async { [self] in
                guard let engine, engine.snapshot?.revision == revision else {
                    continuation.resume(returning: nil)
                    return
                }
                let pixels = try? engine.readPixels(x: Int(rect.minX), y: Int(rect.minY),
                                                    width: Int(rect.width), height: Int(rect.height))
                continuation.resume(returning: pixels)
            }
        }
    }

    struct Result {
        var state: Snapshot?
        var image: CGImage?
        var history: EditHistory?
        var thumbnails = [String: CGImage]()
        var data = Arguments()
        var error: String?
    }

    func submit(refresh: Bool, _ operation: @escaping (Engine) throws -> Arguments,
                then complete: @escaping @MainActor (Result) -> Void) {
        queue.async { [self] in
            var result = Result()
            do {
                if engine == nil { engine = try Engine() }
                guard let engine else { throw StudioError("Cannot start the image engine.") }
                result.data = try operation(engine)
                if refresh {
                    result.image = try engine.projection()
                    result.history = try? engine.history()
                    // Bound thumbnail work even for projects with thousands of layers.
                    for layer in engine.snapshot?.flattened.prefix(12) ?? [] where layer.kind == "layer" {
                        result.thumbnails[layer.id] = try? engine.thumbnail(layer)
                    }
                }
            } catch {
                result.error = error.localizedDescription
            }
            result.state = engine?.snapshot
            DispatchQueue.main.async { [result] in complete(result) }
        }
    }
}

@MainActor @Observable
final class Tab: Identifiable {
    let id = UUID()
    private let session = Session()
    var state: Snapshot?
    var recovered: URL?
    private var checkpoint: URL?
    private var checkpointRevision: Int?
    var image: CGImage?
    var thumbnails = [String: CGImage]()
    var original: CGImage?
    var history: EditHistory?
    var selected: String?
    var mask = false
    var url: URL?
    var savedDate: Date?
    var navigation = CanvasNavigation()
    var comparison = false
    private(set) var previewRevision: Int?
    var split = 0.5

    var layer: Layer? { state?.flattened.first { $0.id == selected } }
    var title: String { recovered.map(Recovery.title) ?? state?.name ?? "Untitled" }
    var dirty: Bool { recovered != nil || state?.dirty == true }

    // The timer runs only between edits. A copy uses the same serial queue as the
    // next edit, so neither can interleave with a paint or filter transaction.
    func checkpointIfNeeded(report: @escaping (String) -> Void) {
        guard let state, state.dirty, state.revision != checkpointRevision else { return }
        let url = checkpoint ?? Recovery.destination(for: id, title: title)
        checkpoint = url
        checkpointRevision = state.revision
        session.submit(refresh: false, { engine in
            try Recovery.store(engine, to: url, revision: state.revision)
            return [:]
        }) { [weak self] result in
            guard let self, self.checkpoint == url else {
                try? FileManager.default.removeItem(at: url)
                return
            }
            if let error = result.error {
                self.checkpointRevision = nil
                report("Recovery copy failed. Save your changes. " + error)
            }
        }
    }

    func clearCheckpoint() {
        if let checkpoint { try? FileManager.default.removeItem(at: checkpoint) }
        checkpoint = nil
        checkpointRevision = nil
    }

    func finishRecovery() {
        clearCheckpoint()
        if let recovered { try? FileManager.default.trashItem(at: recovered, resultingItemURL: nil) }
        recovered = nil
    }

    func select(_ id: String?) {
        if selected != id { mask = false }
        selected = id
    }

    var modificationDate: Date? {
        guard let url else { return nil }
        return try? FileManager.default.attributesOfItem(atPath: url.path)[.modificationDate] as? Date
    }

    func record(_ file: URL) {
        url = file
        savedDate = modificationDate
        NSDocumentController.shared.noteNewRecentDocumentURL(file)
    }

    func detail(_ rect: CGRect, revision: Int) async -> CGImage? {
        await session.detail(rect, revision: revision)
    }

    func fit() { navigation = CanvasNavigation() }
    func actualSize() { navigation = CanvasNavigation(zoom: 1) }

    func perform(refresh: Bool, _ operation: @escaping (Engine) throws -> Arguments,
                 then finish: @escaping (Arguments, String?) -> Void) {
        session.submit(refresh: refresh, operation) { [self] result in
            if let doc = result.state {
                if state?.size != doc.size { fit() }
                state = doc
                if !doc.dirty && checkpoint != nil { clearCheckpoint() }
                if let id = result.data["layerId"] as? String { select(id) }
                if layer == nil { select(doc.layers.first?.id) }
                if layer?.hasMask != true { mask = false }
            }
            if let frame = result.image {
                previewRevision = result.state?.revision
                image = frame
                history = result.history
                thumbnails = result.thumbnails
                if original == nil { original = frame }
            }
            finish(result.data, result.error)
        }
    }
}

enum Panel: Identifiable {
    case create, resize, canvas, export, rename, text(CGPoint?), commands
    var id: String { String(describing: self) }
}

@MainActor @Observable
final class Studio {
    var tabs: [Tab] = []
    var drafts = Recovery.drafts()
    let agent = LocalAgent()
    var active: Tab? {
        didSet { if oldValue?.id != active?.id { agent.stop() } }
    }
    var busy = false
    var notice: String?
    var panel: Panel?
    let layout = PanelLayout()
    var inspector = true
    var tool = Tool.move
    var temporaryTool: Tool?
    var activeTool: Tool { temporaryTool ?? tool }
    var foreground = Color(red: 0.16, green: 0.57, blue: 1)
    var background = Color.white
    var brushSize = 40.0
    var brushOpacity = 1.0
    var hardness = 0.82
    var selectMode = "replace"
    var shape = "rounded-rect"
    var gradient = "linear"
    var tolerance = 0.12
    var fitScale = CGFloat(1)
    private var pending: [URL] = []
    static let formats = ["xcf", "png", "jpg", "jpeg", "webp", "tif", "tiff"]
    static let sample = Bundle.main.url(forResource: "Solstice", withExtension: "xcf")
    #if canImport(NeuralHub)
    let help = GuideSession(editor: "NeuralChroma", registry: EditorGuide.registry, book: EditorGuide.book)

    var helpFlags: [String] {
        guard let tab = active, tab.image != nil, tab.state != nil else { return [] }
        var flags = ["image"]
        if let layer = tab.layer {
            flags.append("layer")
            let outlined = tab.state?.selection.empty == false
            if !layer.hasMask { flags.append("unmasked") }
            if !tab.comparison, outlined { flags.append("outline") }
            if layer.hasMask || outlined { flags.append("maskOrOutline") }
            if layer.kind != "group", layer.visible, !layer.lockContent, !tab.mask {
                flags.append("editable")
                if layer.kind == "layer", layer.text == nil { flags.append("paint") }
            }
        }
        if !tab.comparison, let name = tool.guideName { flags.append(name) }
        return flags
    }

    static func guidePanel(for name: String?) -> StudioPanel? {
        switch name {
        case "layers", "new-layer", "duplicate", "opacity": return .layers
        case "exposure", "balance", "saturation": return .adjustments
        default: return nil
        }
    }

    func revealGuideControl(_ name: String) {
        guard let group = Self.guidePanel(for: name) else { return }
        inspector = true
        if !layout.expanded(group) { layout.toggle(group) }
    }
    #endif

    var ready: Bool {
        #if canImport(NeuralHub)
        if help.presented { return false }
        #endif
        return !busy && panel == nil && !agent.presented
    }
    var editing: Bool { ready && active != nil }
    var layer: Layer? { active?.layer }
    var doc: Snapshot? { active?.state }

    func perform(on tab: Tab? = nil, refresh: Bool = true,
                 _ operation: @escaping (Engine) throws -> Arguments,
                 then finish: @escaping (Arguments) -> Void = { _ in }) {
        guard !busy, let tab = tab ?? active else { return }
        busy = true
        notice = nil
        tab.perform(refresh: refresh, operation) { [self] data, error in
            busy = false
            if let error { notice = error } else { finish(data) }
            openNext()
        }
    }

    func edit(_ command: String, _ args: Arguments = [:]) {
        perform { try $0.call(command, args) }
    }

    func editLayer(_ command: String, _ args: Arguments = [:]) {
        guard let id = layer?.id else { return }
        edit(command, args.merging(["layerId": id]) { _, new in new })
    }

    func opacity(_ value: Double) {
        guard let id = layer?.id else { return }
        perform { engine in
            try engine.gesture("opacity.begin", ["layerId": id], id: "gestureId",
                               commit: "opacity.commit", cancel: "opacity.cancel") { token in
                try engine.call("opacity.update", token.merging(["opacity": value]) { _, new in new })
            }
            return [:]
        }
    }

    func create(_ args: Arguments) {
        let tab = Tab()
        perform(on: tab, { try $0.call("document.create", args) }) { [self] _ in
            tabs.append(tab)
            active = tab
        }
    }

    func chooseFiles() {
        let picker = NSOpenPanel()
        picker.allowedContentTypes = Self.formats.compactMap { UTType(filenameExtension: $0) }
        picker.allowsMultipleSelection = true
        if picker.runModal() == .OK { open(picker.urls) }
    }

    func open(_ files: [URL]) {
        pending.append(contentsOf: files.filter(\.isFileURL))
        openNext()
    }

    func openNext() {
        while ready, !pending.isEmpty {
            let url = pending.removeFirst().standardizedFileURL
            if let existing = tabs.first(where: { url.sameFile(as: $0.url ?? $0.recovered) }) {
                active = existing
                continue
            }
            guard Self.formats.contains(url.pathExtension.lowercased()) else {
                notice = "Open \(url.lastPathComponent) in the cross-platform editor for this file type."
                continue
            }
            let tab = Tab()
            perform(on: tab, { engine in
                try engine.open(url)
                return [:]
            }) { [self] _ in
                if let index = drafts.firstIndex(where: { url.sameFile(as: $0) }) {
                    tab.recovered = drafts.remove(at: index)
                } else if !url.sameFile(as: Self.sample) { tab.record(url) }
                tabs.append(tab)
                active = tab
            }
        }
    }

    private func destination(_ ext: String, title: String, suggested: String? = nil) -> URL? {
        let picker = NSSavePanel()
        picker.title = title
        picker.allowedContentTypes = [UTType(filenameExtension: ext) ?? .data]
        let stem = suggested ?? (active?.title as NSString?)?.deletingPathExtension ?? "Untitled"
        picker.nameFieldStringValue = stem + "." + ext
        guard picker.runModal() == .OK, let url = picker.url else { return nil }
        guard url.pathExtension.lowercased() == ext else {
            notice = "Use the .\(ext) extension for this format."
            return nil
        }
        guard !url.sameFile(as: Self.sample), !url.deletingLastPathComponent().sameFile(as: Recovery.directory),
              !tabs.contains(where: { $0 !== active && url.sameFile(as: $0.url) }) else {
            notice = "Choose a different file. That document is already open or belongs to the app."
            return nil
        }
        return url
    }

    func save(as copy: Bool = false, then finish: @escaping () -> Void = {}) {
        guard let tab = active, let doc, !busy else { return }
        var args: Arguments = ["expectedRevision": doc.revision]
        var target = tab.url
        let changed = tab.modificationDate != tab.savedDate
        if copy || target == nil || doc.imported || doc.compatibility.protectedOpen || doc.path.isEmpty || changed {
            guard let file = destination("xcf", title: changed ? "File changed on disk — Save As" : "Save As") else { return }
            if (doc.compatibility.protectedOpen || changed) && file.sameFile(as: tab.url) {
                notice = "Save a separate XCF to preserve the original."
                return
            }
            args["destPath"] = file.path
            target = file
        }
        guard let file = target else { return }
        perform(refresh: false, { try $0.call("document.save", args) }) { _ in
            tab.finishRecovery()
            tab.record(file)
            finish()
        }
    }

    func export(_ format: String, quality: Int, depth: Int) {
        let ext = format == "jpeg" ? "jpg" : format
        guard let target = destination(ext, title: "Export Image") else { return }
        var args: Arguments = ["destPath": target.path, "format": format]
        if ["webp", "jpeg"].contains(format) { args["quality"] = quality }
        if ["png", "tiff"].contains(format) { args["bitDepth"] = depth }
        perform(refresh: false) { try $0.call("document.exportImage", args) }
    }

    // Exchange an explicit copy, never two independently writable versions of one XCF.
    func openClassic(_ urls: [URL] = []) {
        let installed = URL(fileURLWithPath: "/Applications/NeuralChroma.app")
        let identifier = "org.neuralchroma.studio"
        let candidate = Bundle(url: installed)?.bundleIdentifier == identifier ? installed :
            NSWorkspace.shared.urlForApplication(withBundleIdentifier: identifier)
        guard let app = candidate else {
            notice = "Install the cross-platform edition of NeuralChroma to use this workflow."
            return
        }
        let configuration = NSWorkspace.OpenConfiguration()
        let complete: @Sendable (NSRunningApplication?, Error?) -> Void = { [weak self] _, error in
            if let error { Task { @MainActor in self?.notice = error.localizedDescription } }
        }
        if urls.isEmpty {
            NSWorkspace.shared.openApplication(at: app, configuration: configuration, completionHandler: complete)
        } else {
            NSWorkspace.shared.open(urls, withApplicationAt: app, configuration: configuration, completionHandler: complete)
        }
    }

    func sendCopy() {
        guard let tab = active, let file = destination("xcf", title: "Save a copy for the cross-platform editor",
            suggested: (tab.title as NSString).deletingPathExtension + " Copy") else { return }
        guard !file.sameFile(as: tab.url) else {
            notice = "Choose a different name for the copy."
            return
        }
        perform(refresh: false, { try $0.call("document.saveCopy", ["destPath": file.path]) }) { [self] _ in
            openClassic([file])
        }
    }

    func close(_ tab: Tab, then finish: @escaping () -> Void = {}) {
        guard ready else { NSSound.beep(); return }
        let remove = { [self] in
            guard let index = tabs.firstIndex(where: { $0 === tab }) else { return }
            tab.finishRecovery()
            tabs.remove(at: index)
            if active === tab { active = tabs.isEmpty ? nil : tabs[min(index, tabs.count - 1)] }
            finish()
        }
        if tab.dirty {
            active = tab
            let alert = NSAlert()
            alert.messageText = "Save changes to “\(tab.title)”?"
            alert.informativeText = "Unsaved changes will be lost if you close this document."
            alert.addButton(withTitle: "Save")
            alert.addButton(withTitle: "Cancel")
            alert.addButton(withTitle: "Don’t Save").hasDestructiveAction = true
            switch alert.runModal() {
            case .alertFirstButtonReturn: save(then: remove)
            case .alertThirdButtonReturn: remove()
            default: break
            }
        } else { remove() }
    }

    func closeAll(then finish: @escaping () -> Void) {
        guard ready else { NSSound.beep(); return }
        if let dirty = tabs.first(where: \.dirty) {
            close(dirty) { [self] in closeAll(then: finish) }
        } else { finish() }
    }
}
