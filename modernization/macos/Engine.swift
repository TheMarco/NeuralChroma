// SPDX-License-Identifier: GPL-3.0-or-later
import CoreGraphics
import Foundation

typealias Arguments = [String: Any]

struct StudioError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

struct EditHistory: Decodable {
    struct Entry: Decodable {
        let undoId, steps: Int
        let label: String
    }
    var undo: [Entry] = []
    var redo: [Entry] = []
}

struct Snapshot: Decodable {
    struct History: Decodable {
        let canUndo, canRedo: Bool
        let undoLabel, redoLabel: String?
        let undoDepth: Int
    }
    struct Selection: Decodable {
        let empty: Bool
        let contours: [[Int]]?
        let x, y, width, height: Int
        var rect: CGRect { CGRect(x: x, y: y, width: width, height: height) }
    }
    struct Compatibility: Decodable { let protectedOpen, canDisplayFaithfully: Bool }
    struct Profile: Decodable { let name: String }
    let document, name, path, precision: String
    let incarnation, revision, width, height: Int
    let dirty, imported: Bool
    let resolutionX: Double
    let history: History
    let selection: Selection
    let compatibility: Compatibility
    let colorProfile: Profile
    let layers: [Layer]
    var size: CGSize { CGSize(width: width, height: height) }
    var flattened: [Layer] { layers.flatMap(\.flattened) }
}

struct Layer: Decodable, Identifiable {
    struct Effect: Decodable, Identifiable {
        let id, name, operation: String
        let visible: Bool
        // Some GEGL operations return structured properties such as curve points.
        // Expose just the numeric ones without rejecting other filters in an XCF.
        private struct Property: Decodable {
            let number: Double?
            init(from decoder: Decoder) throws {
                number = try? decoder.singleValueContainer().decode(Double.self)
            }
        }
        private let properties: [String: Property]?
        func value(_ key: String) -> Double? { properties?[key]?.number }
    }
    struct TypeSettings: Decodable {
        let content, font, colorHex: String
        let fontSize: Double
        let hasMarkup: Bool?
    }
    let id, name, kind, mode: String
    let opacity: Double
    let visible, lockContent, hasMask, maskApplied, showMask, hasAlpha: Bool
    let offsetX, offsetY, width, height: Int
    let children: [Layer]
    let filters: [Effect]
    let text: TypeSettings?
    var flattened: [Layer] { [self] + children.flatMap(\.flattened) }
    var rect: CGRect { CGRect(x: offsetX, y: offsetY, width: width, height: height) }
}

// One persistent worker per tab. The owning tab serializes all access on its I/O queue.
// Closing stdin also ends the worker if the UI exits without a clean document.close.
final class Engine {
    private let child = Process()
    private let input = Pipe()
    private let output = Pipe()
    private let session = UUID().uuidString
    private var sequence = 0
    private(set) var snapshot: Snapshot?
    private static let maxJSON = 4 * 1024 * 1024
    private static let maxPixels = 32 * 1024 * 1024

    init(contents: URL = Bundle.main.bundleURL.appendingPathComponent("Contents")) throws {
        child.executableURL = contents.appendingPathComponent("MacOS/gimp-next-worker")
        child.standardInput = input
        child.standardOutput = output
        var environment = ProcessInfo.processInfo.environment
        for name in ["GEGL", "BABL"] {
            environment[name + "_PATH"] = contents.appendingPathComponent("Resources/\(name.lowercased())-modules").path
        }
        child.environment = environment
        try child.run()
    }

    deinit {
        try? input.fileHandleForWriting.close()
        try? output.fileHandleForReading.close()
        // EOF lets the worker free its temporary GIMP profile and tile cache.
    }

    private func read(_ size: Int) throws -> Data {
        var bytes = Data()
        bytes.reserveCapacity(size)
        while bytes.count < size {
            guard let next = try output.fileHandleForReading.read(upToCount: size - bytes.count), !next.isEmpty else {
                throw StudioError("The image engine stopped responding. Keep the original document and reopen it.")
            }
            bytes.append(next)
        }
        return bytes
    }

    private func exchange(_ command: String, _ args: Arguments) throws -> (Arguments, Data) {
        guard child.isRunning else { throw StudioError("The image engine has stopped. Reopen the document.") }
        sequence += 1
        let request: Arguments = [
            "protocol": 1, "session": session, "requestId": String(sequence),
            "document": snapshot?.document as Any, "incarnation": snapshot?.incarnation ?? 0,
            "baseRevision": snapshot?.revision ?? -1, "command": command, "arguments": args,
        ]
        let json = try JSONSerialization.data(withJSONObject: request)
        guard json.count <= Self.maxJSON else { throw StudioError("The edit is too large to send to the image engine.") }
        var length = UInt32(json.count).littleEndian
        var frame = Data(bytes: &length, count: 4)
        frame.append(Data(count: 4))
        frame.append(json)
        let body: Arguments
        let pixels: Data
        do {
            try input.fileHandleForWriting.write(contentsOf: frame)
            let header = try read(8)
            func size(_ offset: Int) -> Int {
                header.withUnsafeBytes { Int(UInt32(littleEndian: $0.loadUnaligned(fromByteOffset: offset, as: UInt32.self))) }
            }
            let bytes = size(0), payload = size(4)
            guard (1...Self.maxJSON).contains(bytes), payload <= Self.maxPixels,
                  let response = try JSONSerialization.jsonObject(with: read(bytes)) as? Arguments,
                  response["protocol"] as? Int == 1, response["session"] as? String == session,
                  response["requestId"] as? String == String(sequence) else {
                throw StudioError("The image engine returned an invalid response.")
            }
            body = response
            pixels = try read(payload)
        } catch {
            // Never continue reading a stream after losing a frame boundary.
            if child.isRunning { child.terminate() }
            throw error
        }
        guard body["ok"] as? Bool == true, let data = body["data"] as? Arguments else {
            let error = body["error"] as? Arguments
            throw StudioError(error?["message"] as? String ?? "Unable to perform \(command).")
        }
        return (data, pixels)
    }

    @discardableResult
    func call(_ command: String, _ args: Arguments = [:]) throws -> Arguments {
        let (result, _) = try exchange(command, args)
        if let value = result["snapshot"] as? Arguments {
            let next = try JSONDecoder().decode(Snapshot.self, from: JSONSerialization.data(withJSONObject: value))
            if let doc = snapshot, doc.document != next.document || doc.incarnation != next.incarnation {
                throw StudioError("The image engine returned a different document.")
            }
            snapshot = next
        } else if result["compact"] as? Bool == true || result["state"] != nil {
            throw StudioError("This layer tree is too large for the native inspector. Open it in the cross-platform editor.")
        } else if command == "document.close" {
            snapshot = nil
        }
        return result
    }

    func open(_ url: URL) throws {
        try call(url.pathExtension.lowercased() == "xcf" ? "document.open" : "document.importImage", ["path": url.path])
    }

    func history() throws -> EditHistory {
        let data = try call("history.list")
        return try JSONDecoder().decode(EditHistory.self, from: JSONSerialization.data(withJSONObject: data))
    }

    func projection() throws -> CGImage {
        guard let doc = snapshot else { throw StudioError("No document is open.") }
        // Keep the preview below one 32 MiB response. Saves and exports always use the full image.
        let scale = min(1, 2560.0 / Double(max(doc.width, doc.height)))
        let width = Int(ceil(Double(doc.width) * scale)), height = Int(ceil(Double(doc.height) * scale))
        return try readPixels(x: 0, y: 0, width: width, height: height, scale: scale)
    }

    func readPixels(x: Int, y: Int, width: Int, height: Int, scale: Double = 1) throws -> CGImage {
        let (data, pixels) = try exchange("projection.readRect", [
            "x": x, "y": y, "width": width, "height": height, "scale": scale,
        ])
        return try rgba(data, pixels, width: width, height: height)
    }

    func thumbnail(_ layer: Layer) throws -> CGImage {
        let (data, pixels) = try exchange("layer.thumbnail", ["layerId": layer.id, "component": "layer", "maxSize": 64])
        guard let w = data["width"] as? Int, let h = data["height"] as? Int,
              (1...64).contains(w), (1...64).contains(h) else { throw StudioError("Invalid thumbnail size.") }
        return try rgba(data, pixels, width: w, height: h)
    }

    private func rgba(_ data: Arguments, _ pixels: Data, width: Int, height: Int) throws -> CGImage {
        guard data["format"] as? String == "RGBA8", data["width"] as? Int == width,
              data["height"] as? Int == height, data["stride"] as? Int == width * 4,
              pixels.count == width * height * 4, let source = CGDataProvider(data: pixels as CFData),
              let image = CGImage(width: width, height: height, bitsPerComponent: 8, bitsPerPixel: 32,
                bytesPerRow: 4 * width, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                bitmapInfo: CGBitmapInfo(rawValue: CGImageAlphaInfo.last.rawValue), provider: source,
                decode: nil, shouldInterpolate: true, intent: .defaultIntent) else {
            throw StudioError("The image engine returned an invalid preview.")
        }
        return image
    }

    // A failed intermediate operation must never leave the session in an active gesture.
    func gesture(_ begin: String, _ args: Arguments, id: String, commit: String, cancel: String,
                 update: (Arguments) throws -> Void = { _ in }) throws {
        guard let value = try call(begin, args)[id] else { throw StudioError("Missing interaction identifier.") }
        let token = [id: value]
        do {
            try update(token)
            try call(commit, token)
        } catch {
            _ = try? call(cancel, token)
            throw error
        }
    }

    func paint(_ settings: Arguments, points: [CGPoint]) throws {
        guard let first = points.first else { return }
        func sample(_ point: CGPoint, at index: Int) -> Arguments {
            ["x": point.x, "y": point.y, "pressure": 1.0, "timeMs": index * 8]
        }
        var start = settings
        start["coords"] = sample(first, at: 0)
        try gesture("paint.begin", start, id: "strokeId", commit: "paint.commit", cancel: "paint.cancel") { token in
            for index in stride(from: 1, to: points.count, by: 512) {
                var args = token
                args["points"] = (index..<min(index + 512, points.count)).map { sample(points[$0], at: $0) }
                try call("paint.append", args)
            }
        }
    }
}
