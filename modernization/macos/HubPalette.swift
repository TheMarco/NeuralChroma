// SPDX-License-Identifier: GPL-3.0-or-later
#if canImport(NeuralHub)
import SwiftUI
import NeuralHub

// Shared PNG intake: the same validation gates Hub cards and agent-imported
// result files before they enter the editor.
enum HubPNGIntake {
    static func validatedCard(_ file: URL) throws -> URL {
        guard file.isFileURL, file.pathExtension.lowercased() == "png",
              let image = NSImage(contentsOf: file),
              let rep = image.representations.first,
              (1...8192).contains(rep.pixelsWide), (1...8192).contains(rep.pixelsHigh),
              rep.pixelsWide * rep.pixelsHigh <= 33_554_432 else {
            throw CocoaError(.fileReadCorruptFile)
        }
        return file
    }
}

// Each validated image opens as a new document only after review.
// A second finished job must not replace a pending preview.
@MainActor final class HubImportReview: ObservableObject {
    static let shared = HubImportReview()
    @Published private var pending: [URL] = []
    var pendingFile: URL? { pending.first }
    func stage(_ file: URL) {
        if !pending.contains(file) { pending.append(file) }
    }
    func finish(_ file: URL) { pending.removeAll { $0 == file } }
}

struct HubPalette: View {
    @Bindable var app: Studio
    @State private var loading = false
    @State private var reviewing = false
    @State private var card: URL?
    @State private var roles: [String: String] = [:]
    @ObservedObject private var review = HubImportReview.shared

    private struct Palette: Decodable {
        let kind: String
        let roles: [String: String]
    }

    var body: some View {
        HStack {
            Button {
                loading = true
                Task { await request() }
            } label: {
                Label(loading ? "Waiting for Hub…" : "Create in Neural Hub…", systemImage: "swatchpalette")
                    .lineLimit(1).minimumScaleFactor(0.8)
            }.disabled(loading).controlSize(.small)
            HubConnectionsButton(compact: true).buttonStyle(.plain)
            if review.pendingFile != nil {
                Button { card = review.pendingFile } label: { Image(systemName: "tray.and.arrow.down") }
                    .buttonStyle(.plain).help("Review Hub result")
            }
            if !roles.isEmpty {
                Button { reviewing = true } label: { Image(systemName: "square.grid.3x3.fill") }
                    .buttonStyle(.plain).help("Review Hub palette")
            }
        }
        .sheet(isPresented: Binding(get: { card != nil }, set: { if !$0 { card = nil } })) {
            if let card, let preview = NSImage(contentsOf: card) {
                VStack(alignment: .leading, spacing: 12) {
                    Text("Review image from Neural Hub").font(.headline)
                    Image(nsImage: preview).resizable().scaledToFit().frame(width: 256, height: 256)
                    if let rep = preview.representations.first {
                        Text("\(rep.pixelsWide) × \(rep.pixelsHigh) pixels").foregroundStyle(.secondary)
                    }
                    HStack {
                        Button("Cancel") { review.finish(card); self.card = nil }.keyboardShortcut(.cancelAction)
                        Spacer()
                        Button("Open in New Tab") {
                            self.card = nil
                            review.finish(card)
                            app.open([card])
                        }.keyboardShortcut(.defaultAction)
                    }
                }.padding(20)
            }
        }
        .popover(isPresented: $reviewing, arrowEdge: .leading) {
            VStack(alignment: .leading, spacing: 10) {
                Text("Hub palette").font(.headline)
                Text("Choose a role to set the foreground color.").foregroundStyle(.secondary)
                ScrollView {
                    LazyVGrid(columns: Array(repeating: GridItem(.flexible()), count: 2), alignment: .leading) {
                        ForEach(roles.keys.sorted(), id: \.self) { role in
                            if let hex = roles[role] {
                                Button {
                                    app.foreground = Color(rgb: hex)
                                    reviewing = false
                                } label: {
                                    HStack {
                                        RoundedRectangle(cornerRadius: 5).fill(Color(rgb: hex))
                                            .overlay(RoundedRectangle(cornerRadius: 5).stroke(.primary.opacity(0.18)))
                                            .frame(width: 26, height: 26)
                                        VStack(alignment: .leading) {
                                            Text(role).lineLimit(1)
                                            Text(hex).font(.caption.monospaced()).foregroundStyle(.secondary)
                                        }
                                    }.contentShape(Rectangle())
                                }.buttonStyle(.plain).help(role + " · " + hex)
                            }
                        }
                    }
                }.frame(maxHeight: 320)
            }.padding().frame(width: 440)
        }
    }

    private func request() async {
        defer { loading = false }
        do {
            let result = try await NeuralHub.create(["paletteRoles.v1", "image.png.v1"])
            if let file = result.file {
                card = try HubPNGIntake.validatedCard(file)
                return
            }
            let palette = try JSONDecoder().decode(Palette.self, from: result.output)
            guard palette.kind == "paletteRoles.v1", (1...128).contains(palette.roles.count),
                  palette.roles.allSatisfy({ name, hex in
                      !name.isEmpty && name.count <= 80 && name.rangeOfCharacter(from: .controlCharacters) == nil
                          && hex.count == 7 && hex.hasPrefix("#") && hex.dropFirst().allSatisfy(\.isHexDigit)
                  }) else { throw CocoaError(.fileReadCorruptFile) }
            roles = palette.roles
            reviewing = true
        } catch { app.notice = error.localizedDescription }
    }
}
#endif
