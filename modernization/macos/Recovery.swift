// SPDX-License-Identifier: GPL-3.0-or-later
import Foundation

// SwiftUI owns its own drafts. Never scan or prune the cross-platform host's
// versions, preferences or recovery manifest.
struct Recovery {
    static let directory = URL.applicationSupportDirectory
        .appending(path: "org.neuralchroma.studio.swiftui/Recovery", directoryHint: .isDirectory)

    static func drafts() -> [URL] {
        let files = try? FileManager.default.contentsOfDirectory(at: directory, includingPropertiesForKeys: [.isRegularFileKey, .isSymbolicLinkKey])
        return (files ?? []).filter { file in
            guard file.pathExtension == "xcf", UUID(uuidString: String(file.lastPathComponent.prefix(36))) != nil,
                  let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey])
            else { return false }
            return values.isRegularFile == true && values.isSymbolicLink == false
        }
    }

    static func title(_ url: URL) -> String { String(url.lastPathComponent.dropFirst(37)) }

    static func destination(for id: UUID, title: String) -> URL {
        let base = (title as NSString).deletingPathExtension.replacingOccurrences(of: "/", with: "-")
        let short = base.utf8.count < 180 ? base : "Untitled"
        return directory.appendingPathComponent("\(id.uuidString)-\(short).xcf")
    }

    static func store(_ engine: Engine, to url: URL, revision: Int) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true,
                                                attributes: [.posixPermissions: 0o700])
        try engine.call("document.saveCopy", ["destPath": url.path, "expectedRevision": revision])
    }
}
