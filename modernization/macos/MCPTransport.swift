// SPDX-License-Identifier: GPL-3.0-or-later
import Darwin
import Foundation

// The MCP client launches this same binary in stdio mode. Only tool calls cross
// the private local socket. Neither mode opens an HTTP port or launches the other.
enum MCPWire {
    static let maxRequest = 64 * 1024
    static let maxReply = 4 * 1024 * 1024
    static let unavailable = StudioError("Open an image in NeuralChroma Mac and choose Agent → Connect Agent… → Start Local MCP Server. Use the command copied from that installation.")

    static func location() throws -> String {
        var temp = [CChar](repeating: 0, count: 1024)
        let length = confstr(_CS_DARWIN_USER_TEMP_DIR, &temp, temp.count)
        guard length > 0, length <= temp.count else { throw unavailable }
        let parent = String(cString: temp)
        var info = stat()
        guard lstat(parent, &info) == 0, info.st_uid == getuid(), info.st_mode & 0o077 == 0,
              info.st_mode & S_IFMT == S_IFDIR else { throw unavailable }
        #if CHROMA_AGENT_TEST
        return parent + "chroma-mcp-test.sock"
        #else
        return parent + "neuralchroma-mcp.sock"
        #endif
    }

    static func connectOrBind(_ fd: Int32, path: String, server: Bool) throws {
        var addr = sockaddr_un()
        let bytes = path.utf8CString
        guard bytes.count <= MemoryLayout.size(ofValue: addr.sun_path) else { throw unavailable }
        addr.sun_family = sa_family_t(AF_UNIX)
        addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)
        withUnsafeMutableBytes(of: &addr.sun_path) { dest in
            bytes.withUnsafeBytes { dest.copyMemory(from: $0) }
        }
        let result = withUnsafePointer(to: &addr) {
            $0.withMemoryRebound(to: sockaddr.self, capacity: 1) { ptr in
                let size = socklen_t(MemoryLayout<sockaddr_un>.size)
                return server ? Darwin.bind(fd, ptr, size) : Darwin.connect(fd, ptr, size)
            }
        }
        guard result == 0 else { throw unavailable }
    }

    // Require the same user *and* the same running executable at both ends.
    // A separate, visible user decision grants access to the particular tab.
    static func peer(_ fd: Int32) -> pid_t? {
        var uid = uid_t(), gid = gid_t(), pid = pid_t()
        var size = socklen_t(MemoryLayout.size(ofValue: pid))
        var ours = [CChar](repeating: 0, count: 4096), theirs = ours
        guard getpeereid(fd, &uid, &gid) == 0, uid == getuid(),
              getsockopt(fd, SOL_LOCAL, LOCAL_PEERPID, &pid, &size) == 0, pid > 0,
              proc_pidpath(getpid(), &ours, 4096) > 0, proc_pidpath(pid, &theirs, 4096) > 0,
              ours == theirs else { return nil }
        return pid
    }

    static func socketFD() throws -> Int32 {
        let fd = socket(AF_UNIX, SOCK_STREAM, 0)
        guard fd >= 0 else { throw unavailable }
        _ = fcntl(fd, F_SETFD, FD_CLOEXEC)
        return fd
    }

    // An owner-only lease distinguishes a crashed process's socket from a
    // second running copy. Never unlink a live listener on a failed start.
    final class Listener {
        let path: String
        let lease: Int32
        let source: DispatchSourceRead
        init(acceptClient: @escaping @MainActor (Int32, pid_t) -> Void) throws {
            let path = try location()
            let lock = Darwin.open(path + ".lock", O_CREAT | O_RDWR | O_CLOEXEC | O_NOFOLLOW, 0o600)
            guard lock >= 0 else { throw unavailable }
            guard flock(lock, LOCK_EX | LOCK_NB) == 0 else {
                close(lock)
                throw StudioError("Another copy of NeuralChroma Mac is already sharing an image. Stop that server first.")
            }
            do {
                let fd = try socketFD()
                do {
                    unlink(path)
                    try connectOrBind(fd, path: path, server: true)
                    guard fcntl(fd, F_SETFL, O_NONBLOCK) == 0, listen(fd, 8) == 0 else { throw unavailable }
                } catch { close(fd); throw error }
                self.path = path
                lease = lock
                source = DispatchSource.makeReadSource(fileDescriptor: fd, queue: .main)
                source.setEventHandler {
                    let client = accept(fd, nil, nil)
                    guard client >= 0 else { return }
                    guard fcntl(client, F_SETFD, FD_CLOEXEC) == 0,
                          fcntl(client, F_SETFL, 0) == 0, let pid = peer(client) else { close(client); return }
                    var timeout = timeval(tv_sec: 8, tv_usec: 0)
                    setsockopt(client, SOL_SOCKET, SO_SNDTIMEO, &timeout, socklen_t(MemoryLayout.size(ofValue: timeout)))
                    MainActor.assumeIsolated { acceptClient(client, pid) }
                }
                source.setCancelHandler { close(fd) }
                source.resume()
            } catch { close(lock); throw error }
        }
        deinit {
            source.cancel()
            unlink(path)
            close(lease)
        }
    }

    struct Reader {
        var buffer = Data()
        mutating func takeLine(limit: Int) throws -> Data? {
            guard let end = buffer.firstIndex(of: 10) else {
                guard buffer.count <= limit else { throw unavailable }
                return nil
            }
            let value = buffer[..<end]
            guard value.count <= limit else { throw unavailable }
            buffer.removeSubrange(...end)
            return Data(value)
        }

        mutating func readChunk(_ fd: Int32) -> Bool {
            var bytes = [UInt8](repeating: 0, count: 8192)
            let count = Darwin.read(fd, &bytes, bytes.count)
            if count < 0 && errno == EINTR { return true }
            guard count > 0 else { return false }
            buffer.append(contentsOf: bytes.prefix(count))
            return true
        }

        mutating func line(_ fd: Int32, limit: Int) throws -> Data? {
            while true {
                if let frame = try takeLine(limit: limit) { return frame }
                if !readChunk(fd) { return nil }
            }
        }
    }

    // Keep monitoring the host while the user is deciding. Never leave a
    // prompt for a client that exited or withdrew its request. Bound pipelining.
    private struct Host {
        var reader = Reader()
        var waiting: [(frame: Data, id: NSObject?)] = []

        mutating func next() throws -> Data? {
            if !waiting.isEmpty { return waiting.removeFirst().frame }
            return try reader.line(STDIN_FILENO, limit: maxRequest)
        }

        mutating func reply(_ fd: Int32, id: Any) throws -> Data? {
            var output = Reader()
            var inputs = [pollfd(fd: STDIN_FILENO, events: Int16(POLLIN), revents: 0),
                          pollfd(fd: fd, events: Int16(POLLIN), revents: 0)]
            while true {
                while let frame = try reader.takeLine(limit: maxRequest) {
                    let body = try? JSONSerialization.jsonObject(with: frame) as? Arguments
                    if body?["method"] as? String == "notifications/cancelled",
                       let params = body?["params"] as? Arguments, let target = params["requestId"] as? NSObject {
                        if target.isEqual(id) { return nil }
                        waiting.removeAll { $0.id?.isEqual(target) == true }
                    } else {
                        guard waiting.count < 32 else { throw unavailable }
                        waiting.append((frame, body?["id"] as? NSObject))
                    }
                }
                if let frame = try output.takeLine(limit: maxReply) { return frame }
                let ready = poll(&inputs, 2, -1)
                if ready < 0 && errno == EINTR { continue }
                guard ready > 0 else { throw unavailable }
                if inputs[0].revents != 0, !reader.readChunk(STDIN_FILENO) { return nil }
                if inputs[1].revents != 0, !output.readChunk(fd) { throw unavailable }
            }
        }
    }

    static func send(_ fd: Int32, _ data: Data) throws {
        var line = data
        line.append(10)
        try line.withUnsafeBytes { raw in
            var done = 0
            while done < raw.count {
                let n = Darwin.write(fd, raw.baseAddress!.advanced(by: done), raw.count - done)
                if n < 0 && errno == EINTR { continue }
                guard n > 0 else { throw unavailable }
                done += n
            }
        }
    }

    static func encoded(_ object: Arguments) throws -> Data {
        try JSONSerialization.data(withJSONObject: object, options: [.withoutEscapingSlashes])
    }

    // Keep discovery available when the GUI is closed. A disconnected request
    // is never retried: an edit could have landed before the reply was lost.
    static func serveStdio() throws {
        var host = Host(), connected: Int32 = -1
        defer { if connected >= 0 { close(connected) } }
        var initialized = false
        while let frame = try host.next() {
            var id: Any = NSNull()
            func error(_ code: Int, _ message: String) throws {
                try send(STDOUT_FILENO, encoded(["jsonrpc": "2.0", "id": id, "error": ["code": code, "message": message]]))
            }
            guard let body = try? JSONSerialization.jsonObject(with: frame, options: .fragmentsAllowed) else {
                try error(-32700, "Parse error"); continue
            }
            guard let request = body as? Arguments, request["jsonrpc"] as? String == "2.0",
                  let method = request["method"] as? String else { try error(-32600, "Invalid request"); continue }
            guard let raw = request["id"] else { continue }
            guard raw is String || (raw is NSNumber && CFGetTypeID(raw as CFTypeRef) != CFBooleanGetTypeID())
            else { try error(-32600, "Invalid request id"); continue }
            id = raw
            let params = request["params"] as? Arguments ?? [:]
            let result: Arguments
            switch method {
            case "initialize":
                let supported = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"]
                let version = params["protocolVersion"] as? String ?? ""
                result = ["protocolVersion": supported.contains(version) ? version : supported[0],
                          "capabilities": ["tools": ["listChanged": false]],
                          "serverInfo": ["name": "neuralchroma-mac", "version": "1.8.5"],
                          "instructions": "Inspect the shared canvas first. Use the returned version for each edit. Reinspect after changes. Never retry a lost edit blindly."]
                initialized = true
            case "ping": result = [:]
            case _ where !initialized: try error(-32600, "Initialize first"); continue
            #if canImport(NeuralHub)
            case "tools/list": result = ["tools": CanvasMCP.advertisedTools]
            #else
            case "tools/list": result = ["tools": CanvasMCP.tools]
            #endif
            case "tools/call":
                guard let name = params["name"] as? String, CanvasMCP.allNames.contains(name),
                      params["arguments"] == nil || params["arguments"] is Arguments
                else { try error(-32602, "Unknown tool or invalid arguments"); continue }
                do {
                    // A previous sharing session may have ended while the
                    // bridge was idle. Only reconnect *before* sending.
                    if connected >= 0 {
                        var byte: UInt8 = 0
                        let n = recv(connected, &byte, 1, MSG_PEEK | MSG_DONTWAIT)
                        if n == 0 || (n < 0 && errno != EAGAIN && errno != EINTR) {
                            close(connected)
                            connected = -1
                        }
                    }
                    if connected < 0 {
                        let socket = try socketFD()
                        do {
                            try connectOrBind(socket, path: location(), server: false)
                            guard peer(socket) != nil else { throw unavailable }
                        } catch { close(socket); throw error }
                        connected = socket
                    }
                    try send(connected, frame)
                    guard let reply = try host.reply(connected, id: id) else {
                        close(connected)
                        connected = -1
                        continue
                    }
                    try send(STDOUT_FILENO, reply)
                    continue
                } catch {
                    let sent = connected >= 0
                    if sent { close(connected); connected = -1 }
                    result = CanvasMCP.failure(sent ? "Connection ended. Inspect the canvas before retrying. If sharing stopped, start the server again." : unavailable.message)
                }
            default: try error(-32601, "Method not found"); continue
            }
            try send(STDOUT_FILENO, encoded(["jsonrpc": "2.0", "id": id, "result": result]))
        }
    }
}
