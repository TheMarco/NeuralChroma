// SPDX-License-Identifier: GPL-3.0-or-later
import AppKit
import Foundation
#if canImport(NeuralHub)
import NeuralHub
#endif

@MainActor @Observable
final class LocalAgent {
    enum Permission { case view, edit }
    private final class Connection {
        let id = UUID()
        let pid: pid_t
        let fd: Int32
        let source: DispatchSourceRead
        var buffer = Data()
        var processing = false
        var permission: Permission?
        var denied = false
        let lifetime = DispatchWorkItem {}
        init(_ fd: Int32, _ pid: pid_t) {
            self.fd = fd
            self.pid = pid
            source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
            source.setCancelHandler { close(fd) }
        }
        func disconnect() {
            lifetime.cancel()
            shutdown(fd, SHUT_RDWR)
            source.cancel()
        }
    }
    private var listener: MCPWire.Listener?
    private var clients: [UUID: Connection] = [:]
    private(set) var pending: UUID?
    private(set) var allowed = 0
    private(set) var lastAction = ""
    private(set) var document: UUID?
    var running: Bool { listener != nil }
    var requestingPID: pid_t? { pending.flatMap { clients[$0]?.pid } }
    var presented = false
    var error: String?
    private weak var studio: Studio?

    func start(_ app: Studio) {
        guard let tab = app.active, tab.state != nil, !running, !app.busy else { return }
        do {
            listener = try MCPWire.Listener { [weak self] fd, pid in
                guard let self, self.running, self.clients.count < 8 else { close(fd); return }
                let client = Connection(fd, pid)
                self.clients[client.id] = client
                client.source.setEventHandler { [weak self, weak client] in
                    MainActor.assumeIsolated {
                        if let self, let client { self.receive(client) }
                    }
                }
                client.source.resume()
            }
            studio = app
            document = tab.id
            error = nil
            lastAction = ""
        } catch { self.error = error.localizedDescription }
    }

    func stop() {
        listener = nil
        for client in clients.values { client.disconnect() }
        clients.removeAll()
        allowed = 0
        pending = nil
        document = nil
        lastAction = ""
    }

    private func drop(_ client: Connection) {
        guard clients.removeValue(forKey: client.id) != nil else { return }
        if pending == client.id { pending = nil }
        if client.permission != nil { allowed -= 1 }
        client.disconnect()
    }

    func decide(_ id: UUID, _ permission: Permission?) {
        guard pending == id, let client = clients[id] else { return }
        pending = nil
        if let permission {
            client.permission = permission
            allowed += 1
        } else { client.denied = true }
    }

    private func receive(_ client: Connection) {
        guard clients[client.id] != nil else { return }
        var bytes = [UInt8](repeating: 0, count: 8192)
        let n = recv(client.fd, &bytes, bytes.count, MSG_DONTWAIT)
        if n < 0 && (errno == EAGAIN || errno == EINTR) { return }
        guard n > 0, !client.processing, client.buffer.count + n <= MCPWire.maxRequest + 1 else {
            drop(client); return
        }
        client.buffer.append(contentsOf: bytes.prefix(n))
        guard client.buffer.contains(10) else { return }
        guard client.buffer.last == 10, let request = try? JSONSerialization.jsonObject(with: client.buffer) as? Arguments,
              let id = request["id"], request["method"] as? String == "tools/call",
              let params = request["params"] as? Arguments else { drop(client); return }
        client.buffer = Data()
        client.processing = true
        Task {
            let response: Arguments
            do {
                let call = try CanvasMCP.Call(params)
                response = try await invoke(call, from: client)
            } catch { response = CanvasMCP.failure(error.localizedDescription) }
            guard clients[client.id] != nil else { return }
            guard let data = try? MCPWire.encoded(["jsonrpc": "2.0", "id": id, "result": response]),
                  data.count <= MCPWire.maxReply else { drop(client); return }
            let writeFD = fcntl(client.fd, F_DUPFD_CLOEXEC, 0)
            guard writeFD >= 0 else { drop(client); return }
            client.processing = false
            DispatchQueue.global(qos: .userInitiated).async {
                defer { close(writeFD) }
                do { try MCPWire.send(writeFD, data) }
                catch { shutdown(writeFD, SHUT_RDWR) }
            }
        }
    }

    private func invoke(_ call: CanvasMCP.Call, from client: Connection) async throws -> Arguments {
        guard clients[client.id] != nil else { throw MCPWire.unavailable }
        if client.permission == nil && !client.denied {
            guard pending == nil else { throw StudioError("Another client is waiting for approval.") }
            presented = false
            pending = client.id
            let deadline = ContinuousClock.now + .seconds(45)
            while pending == client.id && ContinuousClock.now < deadline {
                try await Task.sleep(for: .milliseconds(100))
            }
            if pending == client.id { pending = nil; throw StudioError("Allow access in NeuralChroma Mac, then try again.") }
        }
        guard clients[client.id] != nil, let permission = client.permission,
              let studio, let tab = studio.active, tab.id == document, let doc = tab.state else {
            throw StudioError("Access denied. Stop and restart sharing to pair again.")
        }
        guard studio.ready, !presented, NSApp?.modalWindow == nil,
              NSApp?.mainWindow?.attachedSheet == nil, NSEvent.pressedMouseButtons == 0 else {
            throw StudioError("The editor is busy. Finish the current action and try again.")
        }
        #if canImport(NeuralHub)
        if call.isHub {
            return try await invokeHub(call, from: client, permission: permission, studio: studio)
        }
        #endif
        guard let version = call.version else {
            if call.action == "get_preview" {
                guard let image = tab.image, tab.previewRevision == doc.revision else {
                    throw StudioError("Preview unavailable for the current version.")
                }
                return try CanvasMCP.describe(tab.id, doc, image: image)
            }
            return try CanvasMCP.describe(tab.id, doc)
        }
        guard permission == .edit else { throw StudioError("View only. Ask the user to stop and restart sharing for edit access.") }
        guard version == CanvasMCP.version(tab.id, doc) else {
            throw StudioError("The canvas changed. Inspect it again before editing.")
        }
        guard !doc.compatibility.protectedOpen, doc.compatibility.canDisplayFaithfully else {
            throw StudioError("This document cannot be safely edited by an agent.")
        }
        try call.validate(doc)
        // Enter the editor's busy state before the first suspension. Once the
        // worker accepts an edit it must finish even if the client goes away.
        studio.busy = true
        let failed: Bool = await withCheckedContinuation { continuation in
            let lifetime = client.lifetime
            tab.perform(refresh: true, { engine in
                // The serial worker can be finishing a recovery checkpoint.
                // Recheck permission at the start of this edit, then let it finish.
                guard !lifetime.isCancelled else { return [:] }
                _ = try call.apply(engine, expected: doc.revision)
                // Do not transfer the human's layer selection to an agent-created layer.
                return [:]
            }) { _, error in
                studio.busy = false
                studio.notice = error
                continuation.resume(returning: error != nil)
            }
        }
        defer { studio.openNext() }
        guard !failed, let updated = tab.state else {
            throw StudioError("The image engine reported a problem. Inspect the canvas before retrying.")
        }
        if clients[client.id] != nil { lastAction = call.action.replacingOccurrences(of: "_", with: " ").capitalized }
        return try CanvasMCP.describe(tab.id, updated)
    }
    #if canImport(NeuralHub)
    private func invokeHub(_ call: CanvasMCP.Call, from client: Connection,
                           permission: Permission, studio: Studio) async throws -> Arguments {
        guard permission == .edit else {
            throw StudioError("View only. Ask the user to stop and restart sharing for edit access.")
        }
        guard let paired = document, studio.active?.id == paired, studio.active?.state != nil else {
            throw StudioError("Access denied. Stop and restart sharing to pair again.")
        }
        let result: Arguments
        do {
            result = try await NeuralHub.agentCall(name: call.action, arguments: call.args, context: "neuralchroma-tab-\(paired.uuidString)")
        } catch {
            return CanvasMCP.hubFailure()
        }
        // Recheck the document and permission after the async bridge before
        // staging anything or reporting state.
        guard clients[client.id] != nil, client.permission == .edit,
              document == paired, studio.active?.id == paired, studio.active?.state != nil else {
            throw StudioError("Access denied. Stop and restart sharing to pair again.")
        }
        if call.action == "hub_import_result" { return importResult(result) }
        guard JSONSerialization.isValidJSONObject(result) else { return CanvasMCP.hubFailure() }
        return CanvasMCP.jsonText(result)
    }

    // Return only the receipt. File paths stay in the native editor.
    private func importResult(_ result: Arguments) -> Arguments {
        guard let id = result["id"] as? String, !id.isEmpty,
              let output = result["output"] as? Arguments, output["kind"] as? String == "image.png.v1",
              let path = result["path"] as? String, !path.isEmpty,
              let file = try? HubPNGIntake.validatedCard(URL(fileURLWithPath: path)) else {
            return CanvasMCP.hubFailure()
        }
        HubImportReview.shared.stage(file)
        return CanvasMCP.jsonText(["status": "awaiting_review", "id": id])
    }
    #endif
}
