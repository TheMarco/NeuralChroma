// SPDX-License-Identifier: GPL-3.0-or-later
import SwiftUI

struct StudioSheet: View {
    let app: Studio
    let panel: Panel
    @State private var width = 1920
    @State private var height = 1080
    @State private var paper = "white"
    @State private var precision = "u8-non-linear"
    @State private var resolution = 300
    @State private var format = "png"
    @State private var depth = 8
    @State private var quality = 92.0
    @State private var name = ""
    @State private var font = "Helvetica"
    @State private var size = 48.0
    @State private var color = Color.black
    @FocusState private var focused: Bool

    private var title: String {
        switch panel {
        case .create: "New Image"
        case .resize: "Scale Image"
        case .canvas: "Canvas Size"
        case .export: "Export Image"
        case .text(let point): point == nil ? "Edit Text" : "Add Text"
        case .rename: "Rename Layer"
        case .commands: "Find Commands"
        }
    }

    private var valid: Bool {
        switch panel {
        case .create, .resize, .canvas:
            (1...32768).contains(width) && (1...32768).contains(height) && (1...2400).contains(resolution)
        case .text, .rename: !name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && (1...4096).contains(size)
        default: true
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 17) {
            Text(title).font(.title2.bold())
            if case .commands = panel {
                commandList
            } else {
                Form { fields }.textFieldStyle(.roundedBorder)
                HStack {
                    Spacer()
                    Button("Cancel") { app.panel = nil }.keyboardShortcut(.cancelAction)
                    Button(primary) { submit() }.keyboardShortcut(.defaultAction).disabled(!valid)
                }
            }
        }.padding(24).frame(width: 420).onAppear {
            color = app.foreground
            switch panel {
            case .canvas, .resize:
                width = app.doc?.width ?? width
                height = app.doc?.height ?? height
            case .rename: name = app.layer?.name ?? ""
            case .text(nil):
                if let text = app.layer?.text {
                    name = text.content
                    font = text.font
                    size = text.fontSize
                    color = Color(rgb: text.colorHex)
                }
            default: break
            }
            focused = true
        }
    }

    private var primary: String {
        switch panel {
        case .create: "Create"
        case .export: "Choose Location…"
        default: "Apply"
        }
    }

    @ViewBuilder private var fields: some View {
        switch panel {
        case .create, .resize, .canvas:
            TextField("Width (px)", value: $width, format: .number.grouping(.never)).focused($focused)
            TextField("Height (px)", value: $height, format: .number.grouping(.never))
            if case .create = panel {
                TextField("Resolution (ppi)", value: $resolution, format: .number.grouping(.never))
                Picker("Background", selection: $paper) {
                    ForEach(["white","transparent","black"], id: \.self) { Text($0.capitalized) }
                    Text("Foreground color").tag("foreground")
                }
                Picker("Precision", selection: $precision) {
                    Text("8-bit RGB").tag("u8-non-linear")
                    Text("16-bit RGB").tag("u16-non-linear")
                    Text("16-bit linear float").tag("half-linear")
                    Text("32-bit linear float").tag("float-linear")
                }
            } else if let doc = app.doc {
                Button("Match original aspect ratio to width") {
                    height = Int((Double(min(max(1, width), 32768)) * Double(doc.height) / Double(doc.width)).rounded())
                }
            }
        case .export:
            Picker("Format", selection: $format) {
                ForEach(["png","jpeg","webp","tiff"], id: \.self) { Text($0.uppercased()) }
            }
            if ["png","tiff"].contains(format) {
                Picker("Color depth", selection: $depth) {
                    Text("8-bit").tag(8)
                    Text("16-bit").tag(16)
                }
            } else {
                Slider(value: $quality, in: 1...100, step: 1) { Text("Quality  \(Int(quality))") }
            }
        case .rename:
            TextField("Layer name", text: $name).focused($focused)
        case .text(let point):
            TextField("Text", text: $name, axis: .vertical).lineLimit(2...6).focused($focused)
            Picker("Font", selection: $font) {
                ForEach(Set(NSFontManager.shared.availableFontFamilies + [font]).sorted(), id: \.self) { Text($0) }
            }
            TextField("Size (px)", value: $size, format: .number)
            ColorPicker("Text color", selection: $color, supportsOpacity: false)
            if point == nil && app.layer?.text?.hasMarkup == true {
                Text("Applying a single style replaces mixed text formatting.").foregroundStyle(.orange)
            }
        case .commands: EmptyView()
        }
    }

    private func submit() {
        app.panel = nil
        let dimensions = ["width": width, "height": height]
        switch panel {
        case .create:
            app.create(["width": width, "height": height, "background": paper == "foreground" ? app.foreground.hex : paper,
                        "precision": precision, "resolutionX": resolution, "resolutionY": resolution])
        case .resize: app.edit("image.scale", dimensions)
        case .canvas: app.edit("image.resizeCanvas", dimensions)
        case .rename: app.editLayer("layer.rename", ["name": name])
        case .text(let point):
            var args: Arguments = ["content": name, "font": font, "fontSize": size, "colorHex": color.hex]
            if let point {
                args["x"] = Int(point.x)
                args["y"] = Int(point.y)
                app.edit("text.create", args)
            } else { app.editLayer("text.update", args) }
        case .export:
            let selection = format, quality = Int(quality), bits = depth
            DispatchQueue.main.async { app.export(selection, quality: quality, depth: bits) }
        case .commands: break
        }
    }

    private var commandList: some View {
        let commands = app.commands.filter { name.isEmpty || $0.title.localizedCaseInsensitiveContains(name) }
        return VStack(spacing: 10) {
            TextField("Search commands and tools", text: $name).textFieldStyle(.roundedBorder)
                .focused($focused).onSubmit { if let first = commands.first { run(first) } }
            ScrollView {
                LazyVStack(spacing: 0) {
                    ForEach(commands, id: \.title) { item in
                        Button { run(item) } label: {
                            Text(item.title).frame(maxWidth: .infinity, alignment: .leading).padding(8)
                                .background(item.title == commands.first?.title ? Color.studioAccent.opacity(0.16) : .clear)
                                .contentShape(Rectangle())
                        }.buttonStyle(.plain)
                    }
                }
            }.frame(height: 290)
            Button("Cancel") { app.panel = nil }.keyboardShortcut(.cancelAction)
        }
    }

    private func run(_ item: Studio.Action) {
        app.panel = nil
        DispatchQueue.main.async { item.run() }
    }
}

extension Studio {
    struct Action {
        let title: String
        let run: () -> Void
        init(_ title: String, _ run: @escaping () -> Void) { self.title = title; self.run = run }
    }
    var commands: [Action] {
        var actions: [Action] = [
            Action("New Image…") { self.panel = .create },
            Action("Open…") { self.chooseFiles() },
            Action("Connect Agent — Local MCP Server…") { self.agent.presented = true },
            Action("Open Cross-Platform Editor — AI Studio, PSD") { self.openClassic() }
        ]
        if let tab = active {
            actions += [
                Action("Save") { self.save() },
                Action("Save As…") { self.save(as: true) },
                Action("Export Image…") { self.panel = .export },
                Action("Scale Image…") { self.panel = .resize },
                Action("Canvas Size…") { self.panel = .canvas },
                Action("New Layer") { self.edit("layer.create", ["name": "Layer"]) },
                Action("Fit to Window") { tab.fit() },
                Action("Compare with Original") { tab.comparison.toggle() },
                Action("Toggle Panels") { self.inspector.toggle() },
                Action("Reset Panel Layout") { self.inspector = true; self.layout.reset() },
                Action("Select All") { self.edit("select.all") },
                Action("Deselect") { self.edit("select.clear") },
            ]
            actions += Tool.allCases.map { tool in
                Action(tool.rawValue + " Tool") { self.activate(tool) }
            }
        }
        return actions
    }
}
