// SPDX-License-Identifier: GPL-3.0-or-later
// Test only. Drive a second copy of this executable over real stdio and the
// private socket. Exercise the regular Studio, Tab, worker and approval path.
import AppKit

@MainActor
private final class Client {
    let process = Process(), input = Pipe(), output = Pipe()
    var sequence = 0
    init() throws {
        process.executableURL = Bundle.main.executableURL!
        process.arguments = ["--mcp-stdio"]
        process.standardInput = input
        process.standardOutput = output
        try process.run()
    }
    func close() { try? input.fileHandleForWriting.close() }
    func send(_ method: String, _ params: Arguments) throws {
        sequence += 1
        try MCPWire.send(input.fileHandleForWriting.fileDescriptor, MCPWire.encoded([
            "jsonrpc": "2.0", "method": method, "id": sequence, "params": params]))
    }
    func request(_ method: String, _ params: Arguments = [:]) async throws -> Arguments {
        try send(method, params)
        let fd = output.fileHandleForReading.fileDescriptor
        let line = try await Task.detached { () -> Data? in
            var reader = MCPWire.Reader()
            return try reader.line(fd, limit: MCPWire.maxReply)
        }.value
        guard let line, let body = try JSONSerialization.jsonObject(with: line) as? Arguments,
              body["id"] as? Int == sequence else { throw StudioError("Bad stdio reply") }
        return body["result"] as? Arguments ?? body
    }
    func call(_ name: String, _ args: Arguments = [:], error: String? = nil) async throws -> Arguments {
        let result = try await request("tools/call", ["name": "neuralchroma_" + name, "arguments": args])
        let parts = result["content"] as? [Arguments] ?? []
        let text = parts.first?["text"] as? String ?? ""
        if let error {
            guard result["isError"] as? Bool == true, text.contains(error) else {
                throw StudioError("\(name) expected \(error), got \(result)")
            }
            return [:]
        }
        guard result["isError"] == nil, let info = try? JSONSerialization.jsonObject(with: Data(text.utf8)) as? Arguments
        else { throw StudioError("\(name) failed: \(text)") }
        if name == "get_preview" {
            guard parts.count == 2, let png = parts[1]["data"] as? String,
                  let bytes = Data(base64Encoded: png), NSImage(data: bytes) != nil else { throw StudioError("Bad preview") }
        }
        return info
    }
}

@main enum AgentSmoke {
    @MainActor static func main() async {
        if CommandLine.arguments.contains("--mcp-stdio") { ChromaEntry.main(); return }
        signal(SIGPIPE, SIG_IGN)
        do { try await exercise() } catch {
            FileHandle.standardError.write(Data(("FAIL: " + error.localizedDescription + "\n").utf8))
            exit(1)
        }
    }
    @MainActor static func exercise() async throws {
        let app = Studio(), client = try Client()
        defer { app.agent.stop(); client.close() }
        func idle() async throws {
            while app.busy { try await Task.sleep(for: .milliseconds(20)) }
            if let message = app.notice { throw StudioError(message) }
        }
        func share(_ permission: LocalAgent.Permission?) throws {
            app.agent.stop()
            app.agent.start(app)
            guard app.agent.running else { throw StudioError(app.agent.error ?? "Listener unavailable") }
            Task { @MainActor in
                while app.agent.pending == nil { try? await Task.sleep(for: .milliseconds(20)) }
                app.agent.decide(app.agent.pending!, permission)
            }
        }
        let hello = try await client.request("initialize", ["protocolVersion": "2025-06-18"])
        precondition(hello["protocolVersion"] as? String == "2025-06-18")
        let result = try await client.request("tools/list")
        precondition((result["tools"] as? [Arguments])?.count == 14)
        let unknown = try await client.request("tools/call", ["name": "neuralchroma_save"])
        precondition(unknown["error"] != nil)
        _ = try await client.call("get_scene_graph", error: "Start Local MCP Server")
        app.create(["width": 320, "height": 240, "background": "white"])
        try await idle()
        app.agent.start(app)
        try client.send("tools/call", ["name": "neuralchroma_get_scene_graph"])
        while app.agent.pending == nil { try await Task.sleep(for: .milliseconds(20)) }
        try MCPWire.send(client.input.fileHandleForWriting.fileDescriptor, MCPWire.encoded([
            "jsonrpc": "2.0", "method": "notifications/cancelled", "params": ["requestId": client.sequence]]))
        _ = try await client.request("ping")
        try await Task.sleep(for: .milliseconds(200))
        precondition(app.agent.pending == nil && app.agent.allowed == 0)
        try share(nil)
        _ = try await client.call("get_scene_graph", error: "Access denied")
        try share(.view)
        let view = try await client.call("get_preview")
        let original = view["version"] as! String
        _ = try await client.call("create_layer", ["version": original, "name": "blocked"], error: "View only")
        try share(.edit)
        var scene = try await client.call("get_scene_graph")
        precondition(scene["version"] as? String == original)
        app.edit("layer.create", ["name": "Human"])
        try await idle()
        _ = try await client.call("create_layer", ["version": original, "name": "stale"], error: "canvas changed")
        scene = try await client.call("get_scene_graph")
        var version = scene["version"] as! String
        let count = app.doc!.flattened.count
        _ = try await client.call("crop", ["version": version, "x": 300, "y": 1, "width": 30, "height": 30], error: "Outside")
        _ = try await client.call("set_visibility", ["version": version, "layerId": "x", "visible": 1], error: "Invalid visible")
        _ = try await client.call("rename_layer", ["version": version, "layerId": "missing", "name": "No"], error: "missing or locked")
        func edit(_ name: String, _ args: Arguments) async throws {
            scene = try await client.call(name, args.merging(["version": version]) { _, v in v })
            guard let next = scene["version"] as? String, next != version, app.notice == nil else {
                throw StudioError("\(name) did not advance revision")
            }
            version = next
        }
        let humanLayer = app.active!.selected
        try await edit("create_layer", ["name": "Agent"])
        precondition(app.doc!.flattened.count == count + 1 && app.active!.selected == humanLayer)
        let id = app.doc!.flattened.first { $0.name == "Agent" }!.id
        _ = try await client.call("rename_layer", ["layerId": id, "version": version,
            "name": String(repeating: "画", count: 90)], error: "256 UTF-8 bytes")
        try await edit("rename_layer", ["layerId": id, "name": String(repeating: "画", count: 70)])
        try await edit("set_visibility", ["layerId": id, "visible": false])
        try await edit("set_visibility", ["layerId": id, "visible": true])
        try await edit("set_opacity", ["layerId": id, "opacity": 0.4])
        try await edit("translate_layer", ["layerId": id, "dx": 3, "dy": -4])
        try await edit("duplicate_layer", ["layerId": id])
        try await edit("add_exposure", ["layerId": id, "exposure": 0.25])
        try await edit("add_text", ["content": "Hello", "x": 10, "y": 5, "fontSize": 20, "colorHex": "#123456"])
        try await edit("add_shape", ["kind": "rect", "x": 10, "y": 40, "width": 40, "height": 50, "fillHex": "#abcdef"])
        try await edit("flip", ["direction": "horizontal"])
        try await edit("rotate", ["direction": "cw"])
        precondition(app.doc!.width == 240)
        try await edit("crop", ["x": 10, "y": 20, "width": 140, "height": 160])
        precondition(app.doc!.width == 140)
        _ = try await client.call("get_preview")
        app.edit("history.undo")
        try await idle()
        precondition(app.doc!.width == 240)
        app.edit("history.redo")
        try await idle()
        precondition(app.doc!.width == 140)
        // A bridge can exit while a reply is in flight. Neither stopping
        // nor writing the reply may terminate the editor or lose its tab.
        try client.send("tools/call", ["name": "neuralchroma_get_preview"])
        client.process.terminate()
        try await Task.sleep(for: .milliseconds(200))
        precondition(app.agent.allowed == 0 && app.doc!.width == 140)
        app.active = nil
        precondition(!app.agent.running && app.agent.allowed == 0)
        print("PASS: 14 tools, consent, stop/restart, stale and invalid edits, preview, undo/redo, client exit and tab change")
    }
}
