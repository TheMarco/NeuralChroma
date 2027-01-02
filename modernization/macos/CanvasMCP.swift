// SPDX-License-Identifier: GPL-3.0-or-later
import AppKit
import ImageIO
#if canImport(NeuralHub)
import NeuralHub
#endif

// Only typed, reversible canvas operations. There is deliberately no worker
// passthrough, filesystem, clipboard, history rewind or provider credential tool.
enum CanvasMCP {
    private static let prefix = "neuralchroma_"
    private static func tool(_ suffix: String, _ description: String, _ fields: [String: Arguments] = [:],
                             read: Bool = false) -> Arguments {
        var properties = fields
        if !read {
            properties["version"] = ["type": "string", "description": "Use the latest version from get_scene_graph or the last successful edit."]
        }
        return ["name": prefix + suffix, "description": description,
                "annotations": ["readOnlyHint": read, "openWorldHint": false],
                "inputSchema": ["type": "object", "properties": properties,
                                "required": properties.keys.sorted(), "additionalProperties": false] as Arguments]
    }

    private static func options(_ values: [String]) -> Arguments { ["type": "string", "enum": values] }
    private static func integer(_ min: Int, _ max: Int) -> Arguments { ["type": "integer", "minimum": min, "maximum": max] }
    private static let layer: Arguments = ["type": "string", "maxLength": 256]
    private static let name: Arguments = ["type": "string", "maxLength": 128, "description": "Layer name, up to 256 UTF-8 bytes."]
    private static let color: Arguments = ["type": "string", "pattern": "^#[0-9a-fA-F]{6}$"]
    private static let origin = ["x": integer(0, 99999), "y": integer(0, 99999)]
    private static let box = origin.merging(["width": integer(1, 16384), "height": integer(1, 16384)]) { x, _ in x }
    static let tools: [Arguments] = [
        tool("get_scene_graph", "Read the shared image dimensions, version and up to 256 layers. Use layer IDs for edits.", read: true),
        tool("get_preview", "View a scaled PNG of the shared canvas with its version and full dimensions.", read: true),
        tool("create_layer", "Add a transparent layer.", ["name": name]),
        tool("rename_layer", "Rename a layer.", ["layerId": layer, "name": name]),
        tool("duplicate_layer", "Duplicate a layer.", ["layerId": layer]),
        tool("set_visibility", "Show or hide a layer.", ["layerId": layer, "visible": ["type": "boolean"]]),
        tool("set_opacity", "Set layer opacity from 0 to 1.", ["layerId": layer, "opacity": ["type": "number", "minimum": 0, "maximum": 1]]),
        tool("translate_layer", "Move a layer by pixel offsets.", ["layerId": layer, "dx": integer(-16384, 16384), "dy": integer(-16384, 16384)]),
        tool("add_exposure", "Add an editable exposure filter in stops.", ["layerId": layer, "exposure": ["type":"number", "minimum": -4, "maximum": 4]]),
        tool("add_text", "Add an editable text layer at x,y in image pixels.", origin.merging([
            "content": ["type": "string", "maxLength": 256], "fontSize": integer(4, 256), "colorHex": color]) { x, _ in x }),
        tool("add_shape", "Add a solid shape inside the image.", box.merging([
            "kind": options(["rect", "rounded-rect", "ellipse"]), "fillHex": color]) { x, _ in x }),
        tool("crop", "Crop the image to pixel bounds.", box),
        tool("rotate", "Rotate a quarter turn clockwise or counterclockwise.", ["direction": options(["cw", "ccw"])]),
        tool("flip", "Flip the image.", ["direction": options(["horizontal", "vertical"])])
    ]
    static let names = Set(tools.compactMap { $0["name"] as? String })
    // Shared Neural Hub tools. Advertised and routed only when the Hub SDK is
    // present; without it this set is empty so the Mac MCP keeps its 14 tools.
    #if canImport(NeuralHub)
    static let hubNames: Set<String> = ["hub_list_providers", "hub_list_tools", "hub_get_tool_schema",
                                        "hub_execute_tool", "hub_job_status", "hub_import_result",
                                        "hub_prepare_plan", "hub_list_jobs", "hub_cancel_job"]
    static var advertisedHubTools: [Arguments] {
        NeuralHub.agentTools.filter { ($0["name"] as? String).map(hubNames.contains) ?? false }
    }
    static var advertisedTools: [Arguments] { tools + advertisedHubTools }
    #else
    static let hubNames: Set<String> = []
    static var advertisedTools: [Arguments] { tools }
    #endif
    static var allNames: Set<String> { names.union(hubNames) }

    static func hubFailure() -> Arguments {
        ["isError": true, "content": [["type": "text", "text": "Neural Hub is unavailable right now. Try again later."]]]
    }

    static func jsonText(_ values: Arguments) -> Arguments {
        (try? content(values)) ?? hubFailure()
    }

    static func failure(_ text: String) -> Arguments {
        ["isError": true, "content": [["type": "text", "text": text]]]
    }

    private static func content(_ values: Arguments, preview: String? = nil) throws -> Arguments {
        let text = String(decoding: try MCPWire.encoded(values), as: UTF8.self)
        var parts: [Arguments] = [["type": "text", "text": text]]
        if let preview { parts.append(["type": "image", "mimeType": "image/png", "data": preview]) }
        return ["content": parts]
    }

    struct Call {
        let action: String
        let args: Arguments
        let version: String?
        let isHub: Bool
        init(_ params: Arguments) throws {
            let invalid = StudioError("Check the tool name and arguments against tools/list.")
            // Hub tools keep their names and arguments unchanged. The Hub SDK
            // owns their validation, so no canvas schema or version applies.
            if let key = params["name"] as? String, hubNames.contains(key) {
                guard params["arguments"] == nil || params["arguments"] is Arguments else { throw invalid }
                action = key
                args = params["arguments"] as? Arguments ?? [:]
                version = nil
                isHub = true
                return
            }
            guard let key = params["name"] as? String,
                  let entry = tools.first(where: { $0["name"] as? String == key }),
                  let schema = entry["inputSchema"] as? Arguments,
                  let properties = schema["properties"] as? [String: Arguments],
                  params["arguments"] == nil || params["arguments"] is Arguments else { throw invalid }
            var args = params["arguments"] as? Arguments ?? [:]
            guard Set(args.keys) == Set(properties.keys) else { throw invalid }
            for (field, spec) in properties {
                let bad = StudioError("Invalid \(field). Check tools/list for the allowed values.")
                switch spec["type"] as? String {
                case "string":
                    guard let s = args[field] as? String, !s.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
                          !s.utf8.contains(0), s.unicodeScalars.count <= (spec["maxLength"] as? Int ?? 256) else { throw bad }
                    if field == "name", s.utf8.count > 256 {
                        throw StudioError("Layer names must fit in 256 UTF-8 bytes.")
                    }
                    if let options = spec["enum"] as? [String], !options.contains(s) { throw bad }
                    if let pattern = spec["pattern"] as? String, s.count != 7 || s.range(of: pattern, options: .regularExpression) == nil { throw bad }
                case "boolean":
                    guard let n = args[field] as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID() else { throw bad }
                case "integer", "number":
                    guard let n = args[field] as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID(),
                          let lo = spec["minimum"] as? Int, let hi = spec["maximum"] as? Int,
                          (Double(lo)...Double(hi)).contains(n.doubleValue) else { throw bad }
                    if spec["type"] as? String == "integer" {
                        guard n.doubleValue.rounded() == n.doubleValue else { throw bad }
                        args[field] = n.intValue
                    }
                default: throw invalid
                }
            }
            action = String(key.dropFirst(prefix.count))
            version = args.removeValue(forKey: "version") as? String
            self.args = args
            isHub = false
        }

        func validate(_ doc: Snapshot) throws {
            if let id = args["layerId"] as? String {
                guard let layer = doc.flattened.first(where: { $0.id == id }), !layer.lockContent else {
                    throw StudioError("Layer is missing or locked.")
                }
            }
            if let x = args["x"] as? Int, let y = args["y"] as? Int {
                guard x + (args["width"] as? Int ?? 1) <= doc.width,
                      y + (args["height"] as? Int ?? 1) <= doc.height else { throw StudioError("Outside the canvas.") }
            }
        }

        func apply(_ engine: Engine, expected: Int) throws -> Arguments {
            guard let doc = engine.snapshot, doc.revision == expected else { throw StudioError("Image changed.") }
            try validate(doc)
            switch action {
            case "create_layer": return try engine.call("layer.create", args)
            case "rename_layer": return try engine.call("layer.rename", args)
            case "duplicate_layer": return try engine.call("layer.duplicate", args)
            case "set_visibility": return try engine.call("layer.setVisibility", args)
            case "translate_layer": return try engine.call("layer.translate", args)
            case "rotate": return try engine.call("image.rotate90", args)
            case "flip": return try engine.call("image.flip", args)
            case "add_text": return try engine.call("text.create", args)
            case "add_shape":
                var shape = args
                shape["strokeHex"] = args["fillHex"]
                return try engine.call("shape.create", shape)
            case "crop": return try engine.call("image.crop", args)
            case "set_opacity":
                try engine.gesture("opacity.begin", ["layerId": args["layerId"]!], id: "gestureId",
                                   commit: "opacity.commit", cancel: "opacity.cancel") { token in
                    try engine.call("opacity.update", token.merging(["opacity": args["opacity"]!]) { _, v in v })
                }
                return [:]
            case "add_exposure":
                try engine.gesture("filter.previewBegin", ["layerId": args["layerId"]!, "operation": "gegl:exposure",
                    "name": "Exposure", "properties": ["exposure": args["exposure"]!]], id: "previewId",
                    commit: "filter.commitLive", cancel: "filter.previewAbort")
                return [:]
            default: throw StudioError("Unsupported edit.")
            }
        }
    }

    static func version(_ tabID: UUID, _ doc: Snapshot) -> String {
        "\(tabID.uuidString)-\(doc.incarnation)-\(doc.revision)"
    }

    static func describe(_ tabID: UUID, _ doc: Snapshot, image: CGImage? = nil) throws -> Arguments {
        var info: Arguments = ["version": version(tabID, doc), "width": doc.width, "height": doc.height]
        if let image {
            let scale = min(1, 640.0 / Double(max(image.width, image.height)))
            let w = max(1, Int(Double(image.width) * scale)), h = max(1, Int(Double(image.height) * scale))
            let bytes = NSMutableData()
            let error = StudioError("Preview unavailable.")
            guard let ctx = CGContext(data: nil, width: w, height: h, bitsPerComponent: 8,
                                      bytesPerRow: w * 4, space: CGColorSpaceCreateDeviceRGB(),
                                      bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
                  let writer = CGImageDestinationCreateWithData(bytes, "public.png" as CFString, 1, nil) else { throw error }
            ctx.draw(image, in: CGRect(x: 0, y: 0, width: w, height: h))
            guard let png = ctx.makeImage() else { throw error }
            CGImageDestinationAddImage(writer, png, nil)
            guard CGImageDestinationFinalize(writer) else { throw error }
            return try content(info, preview: (bytes as Data).base64EncodedString())
        }
        let all = doc.flattened
        info["layerCount"] = all.count
        info["layers"] = all.prefix(256).map { l -> Arguments in
            ["id": l.id, "name": String(l.name.prefix(128)), "kind": l.kind, "visible": l.visible,
             "locked": l.lockContent, "opacity": l.opacity, "x": l.offsetX, "y": l.offsetY, "width": l.width, "height": l.height]
        }
        return try content(info)
    }
}
