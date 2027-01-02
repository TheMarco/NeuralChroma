// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI

struct AgentPanel: View {
    let app: Studio
    @State private var copied: String?
    private var agent: LocalAgent { app.agent }
    private var executable: String { Bundle.main.executableURL!.path }
    private var quoted: String { "'" + executable.replacingOccurrences(of: "'", with: "'\\''") + "'" }

    private func copy(_ label: String, _ text: String) -> some View {
        Button(label) {
            NSPasteboard.general.clearContents()
            if NSPasteboard.general.setString(text, forType: .string) { copied = label }
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 15) {
            Label("Connect Agent", systemImage: "link").font(.title.bold())
            Text("Let a local MCP client work on one image. To generate images with a provider, use Create in Neural Hub instead.")
            GroupBox {
                VStack(alignment: .leading, spacing: 10) {
                    HStack {
                        Circle().fill(agent.running ? Color.green : Color.secondary).frame(width: 9, height: 9)
                        Text(agent.running ? "Local MCP server running" : "Local MCP server stopped").font(.headline)
                        Spacer()
                        Text("stdio").font(.body.monospaced()).foregroundStyle(.secondary)
                    }
                    if let tab = app.active {
                        Text(tab.title).lineLimit(1).truncationMode(.middle)
                        Text("Only this tab can be shared. Switching or closing it stops the server. Access ends when you stop sharing or quit.")
                    } else {
                        Text("Open or create an image, then return to Agent → Connect Agent.")
                    }
                    if let error = agent.error { Text(error).foregroundStyle(.orange) }
                    if agent.running {
                        Button("Stop Server") { agent.stop() }
                    } else {
                        Button("Start Local MCP Server") {
                            agent.start(app)
                            if agent.running { agent.presented = false }
                        }.buttonStyle(.borderedProminent).disabled(app.doc == nil || app.busy)
                    }
                }.frame(maxWidth: .infinity, alignment: .leading).padding(8)
            }
            Text("Set up your client once").font(.headline)
            Text("Copy a command and run it in Terminal, then restart your agent client. For another client, paste the JSON into its MCP settings.")
            HStack {
                copy("Copy Codex CLI", "codex mcp add neuralchroma -- \(quoted) --mcp-stdio")
                copy("Copy Claude Code", "claude mcp add --scope user neuralchroma -- \(quoted) --mcp-stdio")
                if let data = try? JSONSerialization.data(withJSONObject: ["mcpServers": ["neuralchroma": ["command": executable, "args": ["--mcp-stdio"]] as Arguments]], options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes]) {
                    copy("Copy JSON", String(decoding: data, as: UTF8.self))
                }
            }
            if let copied { Text("Copied · \(copied)").font(.callout).foregroundStyle(.secondary) }
            Text("Try asking “What layers are in this image?”").font(.headline)
            Text("On the first request, allow viewing or editing in the bar above the canvas. Only approve a request you started. A client may send previews and layer names to its AI service. Edits are undoable. You decide when to save.")
            HStack {
                Spacer()
                Button("Done") { agent.presented = false }.keyboardShortcut(.cancelAction)
            }
        }.padding(24).frame(width: 546).fixedSize(horizontal: false, vertical: true)
    }
}

struct AgentStatus: View {
    let agent: LocalAgent
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: "link").foregroundStyle(Color.studioAccent)
            if let id = agent.pending {
                Text("Local agent (PID \(String(agent.requestingPID ?? 0))) wants access to this image. Allow only a request you started.")
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()
                Button("Deny") { agent.decide(id, nil) }
                Button("View Only") { agent.decide(id, .view) }
                Button("Allow Editing") { agent.decide(id, .edit) }
            } else {
                Text("Local MCP server running").fontWeight(.medium)
                Text(agent.allowed == 0 ? "Waiting for a client" : "\(agent.allowed) connected").foregroundStyle(.secondary)
                if !agent.lastAction.isEmpty { Text("Last edit · " + agent.lastAction).lineLimit(1) }
                Spacer()
                Button("Setup…") { agent.presented = true }
            }
            Button("Stop Server") { agent.stop() }
        }.padding(.horizontal, 14).padding(.vertical, 7).background(Color.studioAccent.opacity(0.09))
    }
}
