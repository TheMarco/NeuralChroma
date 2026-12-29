// SPDX-License-Identifier: GPL-3.0-or-later
// Protocol v1 worker commands and local Vision shortcuts. Returns describe
// successful data before strip_snapshot_from_step_data trims batch results.
// The live registry test checks routes, effect flags and filesystem grants.

use serde_json::{json, Value};

pub(crate) fn mutates_document(command: &str) -> bool {
    // Only an explicitly read-only command can safely omit its damage report.
    static READ_ONLY: std::sync::OnceLock<std::collections::HashSet<String>> = std::sync::OnceLock::new();
    let read_only = READ_ONLY.get_or_init(|| {
        all_protocol_command_schemas()
            .into_iter()
            .filter(|entry| entry["mutatesDocument"] == false)
            .filter_map(|entry| entry["command"].as_str().map(str::to_owned))
            .collect()
    });
    !read_only.contains(command)
}

fn cmd_entry(
    command: &str,
    category: &str,
    mutates: bool,
    creates_undo: bool,
    external_agent_allowed: bool,
    summary: &str,
    arguments: Value,
    returns: &str,
    example_args: Value,
) -> Value {
    json!({
        "command": command,
        "category": category,
        "mutatesDocument": mutates,
        "createsUndo": creates_undo,
        "externalAgentAllowed": external_agent_allowed,
        "summary": summary,
        "arguments": arguments,
        "returns": returns,
        "example": { "command": command, "arguments": example_args }
    })
}

pub fn all_protocol_command_schemas() -> Vec<Value> {
    let indexed_options = json!({
        "palette": "'adaptive' (default) | 'web' | 'mono' | 'custom'",
        "maxColors": "int? (2..256, adaptive only, default 256)",
        "colors": "array of 2..256 #RRGGBB strings, required for custom",
        "dither": "'none' | 'fs' (default) | 'fs-low-bleed' | 'pattern'",
        "ditherAlpha": "bool? (default false)",
        "ditherText": "bool? (default false, may rasterize text)",
        "removeUnused": "bool? (web and custom only, default true)"
    });
    let mut mode_options = indexed_options.clone();
    mode_options["mode"] = json!("'rgb'|'grayscale'|'indexed'|'cmyk-proof' (required)");
    vec![
        // ================= SESSION (4) =================
        cmd_entry(
            "session.ping", "session", false, false, true,
            "Check worker health and protocol version. The response envelope carries the session ID.",
            json!({}),
            "{ pong, protocol, gimpVersion }",
            json!({}),
        ),
        cmd_entry(
            "session.inventory", "session", false, false, true,
            "Report engine versions, the GEGL operation count, codec support and available live filters.",
            json!({}),
            "{ gimpVersion, geglVersion, bablVersion, gtkLinked, totalGeglOperations, codecs: [{ format, loaderOp, saverOp, required, canImport, canExport }], liveFilters: [{ operation, label, available }] }",
            json!({}),
        ),
        cmd_entry(
            "session.commands", "session", false, false, true,
            "Returns the live Protocol v1 command registry reported by the C worker.",
            json!({}),
            "{ protocol, count, commands: [{ id, category, version, mutatesDocument, createsUndo, previewSupported, requiredGrants }] }",
            json!({}),
        ),
        cmd_entry(
            "session.documents", "session", false, false, true,
            "Lists all currently open documents in the worker session (document ID, incarnation, name, dimensions, revision, layerCount).",
            json!({}),
            "{ count, documents: [{ document, incarnation, name, path, width, height, revision, layerCount }] }",
            json!({}),
        ),

        cmd_entry(
            "document.openFilterMask", "filter", false, false, true,
            "Open the Smart Filter stack mask as a paintable document.",
            json!({"layerId":"string"}), "{ document, incarnation, snapshot }", json!({"layerId":"layer-1"}),
        ),
        cmd_entry(
            "filter.mask", "filter", true, true, false,
            "Change stack coverage independently of the layer mask.",
            json!({"layerId":"string","action":"selection|contents|invert|remove|import","version":"string?",
                "sourceDocument":"string?","sourceIncarnation":"int?","sourceRevision":"int?","path":"string?"}),
            "{ version, snapshot, dirtyRegions }", json!({"layerId":"layer-1","action":"selection"}),
        ),
        cmd_entry(
            "filter.maskBytes", "filter", false, false, false,
            "Read the layer-local stack mask as a binary coverage plane.",
            json!({"layerId":"string"}), "{ x,y,width,height } plus Y8", json!({"layerId":"layer-1"}),
        ),
        cmd_entry(
            "layer.gradientMap", "layer", true, true, true,
            "Change the shadow and highlight colors of a Gradient Map adjustment.",
            json!({"layerId":"string","startColor":"#rrggbb","endColor":"#rrggbb"}),
            "{ snapshot, dirtyRegions }", json!({"layerId":"layer-1","startColor":"#102030","endColor":"#ffffee"}),
        ),
        cmd_entry(
            "smart.convert", "layer", true, true, true,
            "Convert adjacent selected layers to an editable embedded document.",
            json!({"layerIds": "string[]"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"layerIds": ["layer-1"]}),
        ),
        cmd_entry(
            "document.openSmart", "layer", false, false, true,
            "Open native Smart Object contents in a separate document.",
            json!({"layerId": "string"}),
            "{ document, incarnation, snapshot }", json!({"layerId": "layer-1"}),
        ),
        cmd_entry(
            "smart.apply", "layer", true, true, true,
            "Refresh all instances of a versioned Smart Object from its open source document.",
            json!({"sourceDocument": "string", "sourceIncarnation": "int", "sourceRevision": "int", "objectId": "UUID", "version": "UUID", "replace": "bool? (embed a copy and keep the source dirty)"}),
            "{ instances, version, snapshot, dirtyRegions }", json!({"sourceDocument": "doc-2", "sourceIncarnation": 2, "sourceRevision": 1, "objectId": "<id>", "version": "<version>"}),
        ),
        cmd_entry(
            "smart.copy", "layer", true, true, true,
            "Duplicate a Smart Object with an independent source. For a shared instance use layer.duplicate.",
            json!({"layerId": "string"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"layerId": "layer-1"}),
        ),
        cmd_entry(
            "smart.rasterize", "layer", true, true, true,
            "Release the editable embedded source, retaining the current pixels.",
            json!({"layerId": "string"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"layerId": "layer-1"}),
        ),
        cmd_entry(
            "smart.resize", "layer", true, true, true,
            "Resize or project an embedded instance while retaining its source.",
            json!({"layerId": "string", "width": "int", "height": "int", "offsetX": "int?", "offsetY": "int?", "quad":"optional 8 normalized coordinates for source corners TL, TR, BR, BL"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"layerId": "layer-1", "width": 200, "height": 100}),
        ),
        cmd_entry(
            "smart.attach", "layer", true, true, false,
            "Attach a staged PSD, PSB, JPEG or PNG source to its imported preview.",
            json!({"layerId": "string", "path": "absolute path", "format": "string", "objectId": "UUID", "version": "UUID", "sourceWidth": "int", "sourceHeight": "int"}),
            "{ snapshot, dirtyRegions }", json!({"layerId": "layer-1", "path": "/tmp/source.psd", "format": "psd", "sourceWidth": 50, "sourceHeight": 50, "objectId": "<id>", "version": "<version>"}),
        ),
        cmd_entry(
            "smart.bytes", "layer", false, false, false,
            "Read the original placed file for export or editing.",
            json!({"layerId": "string"}),
            "{ format } + binary", json!({"layerId": "layer-1"}),
        ),
        // ================= DOCUMENT (8) =================
        cmd_entry(
            "document.duplicate", "document", false, false, true,
            "Duplicate the current image or a named snapshot in a new unsaved document.",
            json!({"snapshotId":"optional string"}), "{ document, incarnation, revision, snapshot }", json!({}),
        ),
        cmd_entry(
            "path.geometry", "path", false, false, true,
            "Read Bezier anchors and control handles.",
            json!({"pathId": "string"}), "{ result }", json!({}),
        ),
        cmd_entry(
            "path.edit", "path", true, true, true,
            "Edit one contour and redraw linked vector masks.",
            json!({"pathId": "string", "points": "array of anchors", "closed": "boolean"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "path.vectorMask", "path", true, true, true,
            "Link a closed contour or keep its pixels and detach.",
            json!({"action": "link|unlink|combine|wrap", "operation":"add|subtract|intersect for combine", "pathId": "string except for unlink", "layerId": "string"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "text.style", "text", true, true, true,
            "Manage linked whole-layer typography.",
            json!({"action": "create|apply|rename|delete|update|detach", "kind": "character|paragraph", "layerId": "string?", "styleId": "string?", "name": "string?"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "filter.applyStack", "filter", true, true, true,
            "Add a stack of editable filters in one undo group.",
            json!({"layerId":"string","filters":"1..32 objects with operation and properties, top first","maskFromLayer":"optional source layer ID to copy coverage"}),
            "{ snapshot, dirtyRegions }", json!({"layerId":"$activeLayer","filters":[{"operation":"gegl:invert-gamma","properties":{}}]}),
        ),
        cmd_entry(
            "document.exportComp", "document", false, false, false,
            "Export an isolated Layer Comp to a new file.",
            json!({"compId": "string", "destPath": "absolute path", "format": "png|jpeg|webp|tiff"}), "{ result }", json!({}),
        ),
        cmd_entry(
            "paint.captureTip", "paint", false, false, true,
            "Sample visible darkness and selection coverage for a brush tip. Use the mask with paint.begin brushPreset. File import and export stay in the editor.",
            json!({}), "{ width, height, mask (base64 coverage) }", json!({}),
        ),
        cmd_entry(
            "paint.exportAbr", "paint", false, false, false,
            "Write a new ABR v2 sampled tip.",
            json!({"destPath": "unused .abr path", "name": "string", "brushPreset": "sampled tip"}), "{ result }", json!({}),
        ),
        cmd_entry(
            "text.onPath", "text", true, true, true,
            "Add, edit or rasterize linked path typography.",
            json!({"pathId": "string", "layerId": "string?", "config": "type recipe", "action": "rasterize?"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "layer.artboard", "layer", true, true, true,
            "Create a clipped layer group with fixed frame bounds.",
            json!({"name": "string", "x": "int", "y": "int", "width": "positive int", "height": "positive int", "layerId": "optional artwork"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"name":"Cover","x":0,"y":0,"width":16,"height":16}),
        ),
        cmd_entry(
            "image.plates", "image", true, true, true,
            "Separate into paintable channels, recompose a set or add a spot ink.",
            json!({"mode": "cmyk|lab|rgb|spot", "setId": "string to recompose", "inkLimit":"100..400% CMYK warning overlay?", "overprint":"bool? preview spot inks", "colorHex": "spot ink", "solidity":"0..100?", "name": "spot name"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "layer.reviseMix", "layer", true, true, true,
            "Edit Channel Mixer or Selective Color adjustment settings.",
            json!({"kind": "channel-mixer|selective-color", "layerId": "string", "values": "12 or 36 percentages", "relative": "boolean"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "smart.link", "layer", true, true, false,
            "Update shared Smart Object instances from an explicitly selected file.",
            json!({"objectId": "UUID", "version": "UUID", "path": "absolute source path unless embedding", "embed": "bool? use cached contents without file access"}), "{ snapshot, dirtyRegions }", json!({}),
        ),
        cmd_entry(
            "document.exportRegion", "document", false, false, false,
            "Export a rectangular slice or isolated group.",
            json!({"x": "int", "y": "int", "width": "int", "height": "int", "quality": "int", "format": "string", "destPath": "string", "layerId": "string?"}), "{ result }", json!({}),
        ),
        cmd_entry(
            "document.slices", "document", true, true, true,
            "Store web slices with the XCF document.",
            json!({"slices":"All visible slices, 0..64. Each has a unique nonempty id (<=128 bytes), name (<=512 bytes), integer x,y,width,height inside the canvas, format png|jpeg|webp and quality 1..100. Preserve IDs when renaming or changing quality. Omitted visible slices are removed. Hidden slices stay in the document."}),
            "{ snapshot, dirtyRegions }", json!({"slices":[{"id":"hero","name":"Hero","x":0,"y":0,"width":16,"height":16,"format":"png","quality":90}]}),
        ),
        cmd_entry(
            "document.layerComp", "document", true, true, true,
            "Capture, update, rename, delete or apply a persistent layer comp.",
            json!({"action":"create|apply|update|rename|delete","compId":"string except create","name":"string for create or rename",
                "visibility":"optional boolean","appearance":"optional boolean","position":"optional boolean"}),
            "{ compId?, missingLayers?, snapshot, dirtyRegions }", json!({"action":"create","name":"Alternative"}),
        ),
        cmd_entry(
            "image.applyImage", "image", true, true, true,
            "Blend a channel or RGB source into a pixel layer, mask or saved alpha channel through the active selection.",
            json!({"source":"{document?,incarnation?,revision?,layerId?,channel,invert?}","target":"layer|mask|channel ID",
                "layerId":"string","blend":"mode","scale":"1..2","offset":"-255..255","opacity":"0..1","preserveTransparency":"boolean"}),
            "{ snapshot, dirtyRegions }", json!({"layerId":"layer-1","source":{"channel":"red"},"target":"mask","blend":"normal"}),
        ),
        cmd_entry(
            "image.calculations", "image", true, true, true,
            "Combine two grayscale channel sources in a new alpha channel or the selection.",
            json!({"source":"{document?,incarnation?,revision?,layerId?,channel,invert?}","second":"same source fields",
                "target":"new|selection","name":"new channel name","blend":"mode","scale":"1..2","offset":"-255..255","opacity":"0..1"}),
            "{ channelId?, snapshot, dirtyRegions }", json!({"source":{"channel":"red"},"second":{"channel":"green"},"target":"selection","blend":"multiply"}),
        ),
        cmd_entry(
            "layer.fillSource", "layer", true, true, true,
            "Create, edit or rasterize a solid, gradient or repeating pattern layer without replacing its mask.",
            json!({"action":"create|edit|rasterize","layerId":"anchor or edit target","parentId":"group?","position":"int?","name":"optional string","useSelection":"boolean on create",
                "config":"{kind,color,color2,style,angle,scale,pattern,stops?,tile?}"}),
            "{ layerId, snapshot, dirtyRegions }", json!({"action":"create","config":{"kind":"solid","color":"#ff0000","color2":"#ffffff",
                "style":"linear","angle":0,"scale":100,"pattern":"checker"}}),
        ),
        cmd_entry(
            "layer.fillTile", "layer", false, false, true,
            "Read an embedded fill tile as base64 RGBA8.", json!({"layerId":"string"}), "{ rgba }", json!({"layerId":"layer-1"}),
        ),
        cmd_entry(
            "document.historySnapshot", "document", false, false, true,
            "Create, rename or delete a named layered snapshot for this document session.",
            json!({"action":"create|rename|delete","name":"string for create or rename","snapshotId":"string for rename or delete"}),
            "{ snapshotId?, snapshot }", json!({"action":"create","name":"Before repair"}),
        ),
        cmd_entry(
            "layer.retouch", "layer", true, true, true,
            "Drag a selected patch to sample a source, brush from a snapshot or restore a whole layer.",
            json!({"kind":"patch|history|restore","layerId":"string","snapshotId":"history/restore source",
                "source":"layer|merged","points":"array of {x,y}","size":"1..1000","opacity":"0..1",
                "hardness":"0..1","adaptation":"0..1","dx":"int","dy":"int"}),
            "{ dirtyRegions, snapshot }", json!({"kind":"patch","layerId":"layer-1","dx":10,"dy":0}),
        ),
        cmd_entry(
            "layer.applyRetarget", "layer", true, true, false,
            "Apply a local repair or little-endian source-index map to a pixel layer.",
            json!({"layerId":"string","kind":"move|scale","path":"absolute file path","width":"int","height":"int",
                "dx":"int","dy":"int","resizeCanvas":"boolean"}),
            "{ dirtyRegions, snapshot }", json!({"kind":"scale","layerId":"layer-1","width":400,"height":300,"path":"/tmp/map.bin"}),
        ),
        cmd_entry(
            "layer.copyFromDocument", "layer", true, true, true,
            "Copy layers from another open document at a specific revision into this document.",
            json!({"sourceDocument":"string", "sourceIncarnation":"int", "sourceRevision":"int", "layerIds":"string[]"}),
            "{ layerId, dirtyRegions, snapshot }",
            json!({"sourceDocument":"doc-1", "sourceIncarnation":1, "sourceRevision":3, "layerIds":["layer-2"]}),
        ),
        cmd_entry(
            "image.setColorTable", "image", true, true, true,
            "Replace the RGB entries of an indexed image in place, keeping all pixel indices.",
            json!({"colors":"#rrggbb[] (same length as current palette)"}), "{ dirtyRegions, snapshot }",
            json!({"colors":["#ff0000","#000000"]}),
        ),
        cmd_entry(
            "image.trim", "image", true, true, true,
            "Trim transparent edges or edges matching a corner of the visible image.",
            json!({"mode":"'transparent'|'top-left'|'bottom-right'"}), "{ dirtyRegions, snapshot }",
            json!({"mode":"transparent"}),
        ),
        cmd_entry(
            "select.save", "selection", true, true, true,
            "Save selection coverage in a new hidden alpha channel or combine it with an existing channel.",
            json!({"name":"string for new channel","channelId":"existing channel instead of name","operation":"replace|add|subtract|intersect"}),
            "{ channelId, dirtyRegions, snapshot }", json!({"name":"Sky"}),
        ),
        cmd_entry(
            "select.load", "selection", true, true, true,
            "Combine a named alpha channel with the selection, optionally inverting the source first.",
            json!({"channelId":"string","operation":"replace|add|subtract|intersect","invert":"boolean?"}),
            "{ channelId, dirtyRegions, snapshot }", json!({"channelId":"channel-3","operation":"replace"}),
        ),
        cmd_entry(
            "channel.manage", "selection", true, true, true,
            "Create, rename, duplicate, invert or delete a saved alpha channel.",
            json!({"action":"create|rename|duplicate|invert|delete","channelId":"required except for create","name":"required for create or rename"}),
            "{ channelId?, dirtyRegions, snapshot }", json!({"action":"create","name":"Alpha 1"}),
        ),
        cmd_entry(
            "select.reselect", "selection", true, true, true,
            "Restore the most recently deselected mask in this document.",
            json!({}), "{ dirtyRegions, snapshot }", json!({}),
        ),
        cmd_entry(
            "document.create", "document", false, false, true,
            "Create a new empty canvas document with optional background color/transparency and bit-depth precision.",
            json!({
                "name": "string? (default 'Untitled.xcf')",
                "width": "int (1..32768, required)",
                "height": "int (1..32768, required)",
                "background": "'transparent'|'white'|'black'|'#rrggbb' (default 'transparent')",
                "precision": "'u8-non-linear'|'u16-non-linear'|'u16-linear'|'half-linear'|'float-linear' (default 'u8-non-linear')",
                "resolutionX": "number? (1..2400 DPI, default 300)",
                "resolutionY": "number? (1..2400 DPI, default 300)"
            }),
            "{ document, incarnation, revision, snapshot }",
            json!({ "name": "Technical Diagram", "width": 1600, "height": 1000, "background": "#0f172a" }),
        ),
        cmd_entry(
            "document.open", "document", false, false, false,
            "Open an XCF file from disk. Open asCopy to detach the working copy from the original.",
            json!({ "path": "string (absolute file path)", "compact": "boolean?", "asCopy": "boolean?" }),
            "{ document, incarnation, revision, snapshot } or { compact, state, warnings }",
            json!({ "path": "/path/to/artwork.xcf" }),
        ),
        cmd_entry(
            "document.importImage", "document", false, false, false,
            "Import a raster image file as a new document (interactive desktop only; external agents use neuralchroma_add_image_layer).",
            json!({ "path": "string (absolute file path)", "compact": "boolean?" }),
            "{ document, incarnation, revision, snapshot } or { compact, state, warnings }",
            json!({ "path": "/path/to/photo.png" }),
        ),
        cmd_entry(
            "document.state", "document", false, false, true,
            "Bounded document and history summary without the layer tree.",
            json!({}),
            "{ document, incarnation, session, revision, dirty, path, name, width, height, history: { undoDepth, redoDepth } }",
            json!({}),
        ),
        cmd_entry(
            "document.snapshot", "document", false, false, true,
            "Fetch full live document state including layer tree, masks, filters, paths, selection, precision, color profile, and history (undoDepth, undoCount, undoTopId, redoDepth). undoTopId is process-local and zero for an empty stack.",
            json!({}),
            "{ snapshot }",
            json!({}),
        ),
        cmd_entry(
            "document.save", "document", true, false, false,
            "Save the current XCF, supplying destPath for new, imported or protected documents. expectedRevision must match the current revision if supplied.",
            json!({ "destPath": "string? (absolute path)", "expectedRevision": "int?", "compact": "bool?" }),
            "{ destPath, savedRevision, snapshot | state }",
            json!({ "destPath": "/path/to/artwork.xcf" }),
        ),
        cmd_entry(
            "document.saveCopy", "document", false, false, false,
            "Save a copy of the document to destPath without changing active path (interactive desktop only).",
            json!({ "destPath": "string (absolute path)", "expectedRevision": "int?", "compact": "bool?" }),
            "{ destPath, savedRevision, snapshot | state }",
            json!({ "destPath": "/path/to/copy.xcf" }),
        ),
        cmd_entry(
            "document.exportImage", "document", false, false, false,
            "Export the flattened image to disk. External agents can use neuralchroma_export_preview.",
            json!({
                "destPath": "string (absolute path)",
                "format": "'png'|'png8'|'jpeg'|'webp'|'tiff'|'hdr' (required)",
                "palette": "'document'|'adaptive'? (PNG-8)", "maxColors":"int? (2..256)",
                "dither":"'none'|'fs'|'fs-low-bleed'|'pattern'?", "transparent":"bool?", "ditherAlpha":"bool?",
                "quality": "int? (1..100)",
                "bitDepth": "int? (default 8, 16 for PNG/TIFF, 32 for TIFF/HDR)",
                "matteHex": "'#rrggbb'?",
                "stripMetadata": "bool? (omit source EXIF, XMP and IPTC)",
                "allowOverwriteSource": "bool? (default false; explicit overwrite of an imported raster)"
            }),
            "{ destPath, format, width, height, bytes, resolutionX, resolutionY, hasAlpha }",
            json!({ "destPath": "/path/to/output.png", "format": "png" }),
        ),
        cmd_entry(
            "document.finalizeImport", "document", false, false, false,
            "Clear import build steps from the undo stack and mark an import clean. An explicitly empty sourcePath detaches staging and protects the unsaved result.",
            json!({
                "sourcePath": "string? (optional original source file path)",
                "exifPath": "string? (absolute path to raw TIFF EXIF data)",
                "xmpPath": "string? (absolute path to an XMP packet)"
            }),
            "{ snapshot }",
            json!({}),
        ),
        cmd_entry(
            "document.close", "document", false, false, true,
            "Close the active document in the worker session. Local MCP automatically falls back to another open document if available.",
            json!({}),
            "{ closed: true, dirtyRegions }",
            json!({}),
        ),

        // ================= BATCH / EXPORT / ASSIST / PROJECTION / COLOR (7) =================
        cmd_entry(
            "batch.resizeExport", "batch", false, false, false,
            "Resize and export a file on disk in one headless worker call (interactive desktop Batch Automation only).",
            json!({
                "inputPath": "string (absolute path)",
                "destPath": "string (absolute path)",
                "maxLongEdge": "int? (16..16384, default 1600)",
                "stripMetadata": "bool? (omit source EXIF, XMP and IPTC)",
                "format": "'png'|'jpeg'|'webp'|'tiff'|'hdr' (default 'jpeg')",
                "quality": "int? (1..100)",
                "matteHex": "'#rrggbb'?",
                "dryRun": "bool? (omit file write and bytes when true)",
                "bitDepth": "int? (default 8, 16 for PNG/TIFF, 32 for TIFF/HDR)"
            }),
            "{ inputPath, destPath, dryRun, format, origWidth, origHeight, outWidth, outHeight, resized, upscaled, matteApplied, bytes?, warnings, sourcePrecision, sourceProfile, hadAlpha }",
            json!({ "inputPath": "/in/a.png", "destPath": "/out/a.jpg", "maxLongEdge": 1920, "format": "jpeg", "quality": 90 }),
        ),
        cmd_entry(
            "export.recipeRun", "export", false, false, false,
            "Run a multi-output export recipe to disk (interactive desktop only).",
            json!({
                "source": "{ kind: 'document'|'layer'|'group', layerId?: string } (required, layerId required for layer/group)",
                "bounds": "{ mode: 'document'|'layer'|'fixed', x?, y?, width?, height? } (default document, layer requires a layer/group source, fixed requires all four integers)",
                "sampling": "'nearest'|'linear'|'cubic' (default 'cubic')",
                "trim": "bool? (default false)",
                "stripMetadata": "bool? (strip source metadata from all outputs)",
                "outputs": "1..16 objects { destPath: absolute path, stripMetadata?: bool, scale: 0.05..16, format?: 'png'|'jpeg'|'webp'|'tiff'|'hdr' (default 'png'), quality?: 1..100, matteHex?: '#rrggbb', bitDepth?: 8|16 (PNG/TIFF)|32 (TIFF/HDR) }"
            }),
            "{ revision, outputs: [{ destPath, format, width, height, bytes, scale }] }",
            json!({ "source": { "kind": "document" }, "outputs": [{ "destPath": "/out/hero@2x.png", "scale": 2.0 }] }),
        ),
        cmd_entry(
            "export.estimateSize", "export", false, false, true,
            "Estimate export size by encoding a temporary file at the requested format and quality.",
            json!({
                "format": "'png'|'png8'|'jpeg'|'webp'|'tiff'|'hdr' (default 'jpeg')",
                "palette": "'document'|'adaptive'? (PNG-8)", "maxColors":"int? (2..256)",
                "dither":"'none'|'fs'|'fs-low-bleed'|'pattern'?", "transparent":"bool?", "ditherAlpha":"bool?",
                "preview":"bool? (include original and optimized PNG-8 previews)",
                "quality": "int? (1..100, default 90)",
                "bitDepth": "int? (default 8, 16 for PNG/TIFF, 32 for TIFF/HDR)",
                "matteHex": "'#rrggbb'?"
            }),
            "{ format, bytes, width, height, colors?, original?, indexed? }",
            json!({ "format": "jpeg", "quality": 85 }),
        ),
        cmd_entry(
            "edit.copyToPng", "edit", true, true, false,
            "Copy or cut a selection, layer or mask to a PNG file on disk (interactive desktop only).",
            json!({ "path": "string (absolute path)", "layerId": "string?", "component": "'layer'|'mask' (optional with layerId, omit for merged)", "merged": "bool?", "cut": "bool? (requires unlocked pixels or a mask and merged=false)", "preserveDepth": "bool? (use 16-bit PNG for higher precision images, default false)" }),
            "{ x, y, width, height, path, dirtyRegions, snapshot }",
            json!({ "path": "/tmp/clipboard.png", "merged": true }),
        ),
        cmd_entry(
            "assist.capturePatch", "assist", false, false, false,
            "Capture a padded selection crop and mask PNG for generative inpainting (internal desktop host use).",
            json!({
                "scope": "'merged'|'layer' (default 'merged')",
                "layerId": "string (required for layer scope)",
                "cropPath": "string (absolute path)",
                "maskPath": "string (absolute path)",
                "padding": "int? (0..256, default 32)"
            }),
            "{ revision, incarnation, scope, layerId, bounds, selectionBounds, cropPath, maskPath, patchSha256, sourcePrecision, convertedTo8BitSrgb }",
            json!({ "cropPath": "/tmp/crop.png", "maskPath": "/tmp/mask.png", "padding": 32 }),
        ),
        cmd_entry(
            "assist.insertCandidate", "assist", true, true, false,
            "Insert an inpainted candidate PNG with soft mask at exact coordinates (internal desktop host use).",
            json!({
                "candidatePath": "string (absolute path)", "maskPath": "string (absolute path)",
                "x": "int (-32768..32768)", "y": "int (-32768..32768)",
                "width": "positive int", "height": "positive int",
                "sourceLayerId": "string?", "expectedRevision": "int?", "allowStalePlacement": "bool?",
                "name": "string? (default 'Repair Candidate')"
            }),
            "{ layerId, maskId, placedAboveDeletedSource, dirtyRegions, snapshot }",
            json!({ "candidatePath": "/tmp/cand.png", "maskPath": "/tmp/mask.png", "x": 0, "y": 0, "width": 512, "height": 512 }),
        ),
        cmd_entry(
            "projection.readRect", "query", false, false, false,
            "Read a clipped rectangle in scaled output coordinates. Binary payload is limited to 32 MiB.",
            json!({ "x": "int", "y": "int", "width": "positive int", "height": "positive int", "scale": "number? (>0.05 and <=1, default 1)", "bitDepth": "int? (8|16|32 with psd)", "psd":"bool?" }),
            "{ x, y, width, height, stride, scale, format, revision } + binary RGBA8, RGBA16 or linear RGBA32F",
            json!({ "x": 0, "y": 0, "width": 512, "height": 512, "scale": 1.0 }),
        ),
        cmd_entry(
            "color.sample", "query", false, false, true,
            "Sample document RGBA and sRGB at a canvas coordinate, optionally averaging nearby pixels.",
            json!({
                "x": "int (required)",
                "y": "int (required)",
                "radius": "int? (0..10, default 0)",
                "scope": "'merged'|'layer' (default 'merged')",
                "layerId": "string? (required when scope='layer')"
            }),
            "{ x, y, scope, radius, documentRgba, srgb8, srgbHex, outOfGamut, profile, precision }",
            json!({ "x": 320, "y": 240, "radius": 3, "scope": "merged" }),
        ),

        // ================= IMAGE (12) =================
        cmd_entry(
            "image.histogram", "query", false, false, true,
            "Compute RGB and value histogram of the merged canvas or a single layer.",
            json!({
                "scope": "'merged'|'layer' (default 'merged')",
                "layerId": "string? (when scope='layer')",
                "bins": "int? (16..256, default 64)"
            }),
            "{ precision, scope, bins, pixelCount, red, green, blue, value }",
            json!({ "scope": "merged", "bins": 64 }),
        ),
        cmd_entry(
            "image.setResolution", "image", true, true, true,
            "Set document print resolution in PPI/DPI.",
            json!({ "resolutionX": "number (1..2400)", "resolutionY": "number (1..2400)" }),
            "{ snapshot }",
            json!({ "resolutionX": 300, "resolutionY": 300 }),
        ),
        cmd_entry(
            "image.convertMode", "image", true, true, true,
            "Convert to RGB, grayscale or indexed mode, or enable CMYK soft proofing. Indexed color requires 8-bit non-linear precision and no layer groups.",
            mode_options,
            "{ dirtyRegions, snapshot }",
            json!({ "mode": "indexed", "palette": "adaptive", "maxColors": 32, "dither": "none" }),
        ),
        cmd_entry(
            "image.previewIndexed", "query", false, false, true,
            "Preview indexed conversion on a merged sRGB sample, up to 480 pixels per side.",
            indexed_options,
            "{ original, indexed, colors } (base64 PNGs and preview palette in #RRGGBB)",
            json!({ "palette": "mono", "dither": "pattern" }),
        ),
        cmd_entry(
            "image.convertPrecision", "image", true, true, true,
            "Convert document channel precision. Convert indexed color to RGB or grayscale before increasing bit depth.",
            json!({ "precision": "'u8'|'u16'|'u16-linear'|'f16'|'u32'|'f32'|'f32-non-linear' (required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "precision": "u16-linear" }),
        ),
        cmd_entry(
            "image.colorProfile", "image", true, true, false,
            "Inspect, assign, convert, or soft-proof ICC color profiles (sRGB, Display P3, Adobe RGB, ProPhoto, CMYK). External agents may use presets only.",
            json!({
                "action": "'info'|'assign'|'convert'|'softProof' (default 'info')",
                "preset": "'srgb' (default)|'linear-srgb'|'adobe-rgb'|'gray-srgb'|'display-p3'|'dci-p3'|'prophoto-rgb'|'rec2020'|'acescg'|'cmyk' or 'none' to disable soft proofing. Some presets require installed profiles.",
                "iccPath": "string? (absolute local ICC path overrides the preset, blocked for external agents)",
                "intent": "'perceptual'|'relative'|'saturation'|'absolute' (default 'relative')",
                "bpc": "bool? (black point compensation, default true)"
            }),
            "{ profileLabel, profileSummary, isLinear, simulationLabel, dirtyRegions, snapshot }",
            json!({ "action": "convert", "preset": "display-p3", "intent": "perceptual", "bpc": true }),
        ),
        cmd_entry(
            "image.resizeCanvas", "image", true, true, true,
            "Resize canvas boundaries without scaling pixel content.",
            json!({
                "width": "int (1..32768, required)",
                "height": "int (1..32768, required)",
                "offsetX": "int? (default centered)",
                "offsetY": "int? (default centered)",
                "resolutionX": "number? (1..2400 ppi, supply both axes)",
                "resolutionY": "number? (1..2400 ppi, supply both axes)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "width": 2048, "height": 2048 }),
        ),
        cmd_entry(
            "image.scale", "image", true, true, true,
            "Resample/scale the entire document to new pixel dimensions.",
            json!({
                "width": "int (1..32768, required)",
                "height": "int (1..32768, required)",
                "interpolation": "'none'|'linear'|'cubic'|'nohalo'|'lohalo' (default 'cubic')",
                "confirmScale": "bool? (acknowledge a SCALE_REQUIRES_CONFIRMATION warning about layer loss or memory use)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "width": 1280, "height": 720, "interpolation": "nohalo" }),
        ),
        cmd_entry(
            "image.flip", "image", true, true, true,
            "Flip the entire image horizontally or vertically.",
            json!({ "direction": "'horizontal'|'vertical' (default 'horizontal')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "direction": "horizontal" }),
        ),
        cmd_entry(
            "image.rotate90", "image", true, true, true,
            "Rotate the entire image by 90° CW, 90° CCW, or 180°.",
            json!({ "direction": "'cw'|'ccw'|'180' (default 'cw')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "direction": "cw" }),
        ),
        cmd_entry(
            "image.flatten", "image", true, true, true,
            "Flatten all visible layers into a single opaque Background layer.",
            json!({}),
            "{ layerId, dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "image.crop", "image", true, true, true,
            "Crop to a positive rectangle within the canvas. Optionally delete pixels outside the crop.",
            json!({
                "x": "int (required)",
                "y": "int (required)",
                "width": "int (required)",
                "height": "int (required)",
                "deletePixels": "bool? (default false — preserves cropped layer pixels when false)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "x": 0, "y": 0, "width": 1080, "height": 1080, "deletePixels": false }),
        ),
        cmd_entry(
            "image.frequencySeparation", "image", true, true, true,
            "Separate texture (Grain Merge) and tone into two layers inside a group.",
            json!({ "layerId": "string? (defaults to the merged projection)", "radius": "number? (0.5..60, default 4.0)" }),
            "{ groupId, lowLayerId, highLayerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "radius": 4.5 }),
        ),

        // ================= LAYER (38) =================
        cmd_entry(
            "layer.thumbnail", "query", false, false, false,
            "Binary query reading a downscaled layer or mask thumbnail (desktop Layers panel use).",
            json!({ "layerId": "string", "component": "'layer'|'mask'", "maxSize": "int? (8..128, default 56)" }),
            "{ layerId, component, width, height, stride, format, revision } + binary RGBA8",
            json!({ "layerId": "$activeLayer", "component": "layer", "maxSize": 64 }),
        ),
        cmd_entry(
            "layer.create", "layer", true, true, true,
            "Create a new empty raster layer or layer group at an optional parent group and stack position.",
            json!({
                "kind": "'layer'|'group' (default 'layer')",
                "artboard":"optional frame for top-level group with mask",
                "name": "string? (1..256 UTF-8 bytes)",
                "fill": "'transparent'|'white'|'black' (default 'transparent', raster layers only)",
                "parentId": "string|null? (parent group layer ID or name)",
                "position": "int? (0 = top of parent)"
            }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "kind": "group", "name": "Engine Assembly" }),
        ),
        cmd_entry(
            "layer.duplicate", "layer", true, true, true,
            "Duplicate layers or groups with masks and filters in one undo step. A Smart Object becomes a shared instance. Use smart.copy for independent contents.",
            json!({ "layerId": "string?", "layerIds": "string[]? (multi-layer single undo)", "dx": "int? (-32768..32768)", "dy": "int? (-32768..32768)" }),
            "{ layerId, layerIds, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.viaCopy", "layer", true, true, true,
            "Copy or cut selected pixels to a new layer. Without a selection, copy duplicates the entire layer and cut fails.",
            json!({ "layerId": "string", "cut": "bool? (default false)", "dx": "int? (duplicate only)", "dy": "int? (duplicate only)" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "cut": false }),
        ),
        cmd_entry(
            "layer.delete", "layer", true, true, true,
            "Delete one or more layers or layer groups in a single undo step.",
            json!({ "layerId": "string?", "layerIds": "string[]? (multi-layer single undo)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.mergeDown", "layer", true, true, true,
            "Merge into the next visible layer, or collapse a group without consuming its siblings. A Pass Through group that needs the backdrop must be isolated first.",
            json!({ "layerId": "string" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.mergeSelected", "layer", true, true, true,
            "Merge multiple specified layers into a single raster layer.",
            json!({ "layerIds": "string[] (1+ layer IDs or names, one distinct layer invokes mergeDown)" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerIds": ["layer-2", "layer-3"] }),
        ),
        cmd_entry(
            "layer.mergeVisible", "layer", true, true, true,
            "Merge all visible layers into one layer (optionally discarding hidden layers).",
            json!({ "discardInvisible": "bool? (default false)" }),
            "{ layerId?, dirtyRegions, snapshot }",
            json!({ "discardInvisible": false }),
        ),
        cmd_entry(
            "layer.stampVisible", "layer", true, true, true,
            "Create a new top layer containing a merged copy of all visible layers (Photoshop Shift+Opt+Cmd+E).",
            json!({ "name": "string?" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "name": "Stamped Composite" }),
        ),
        cmd_entry(
            "layer.groupSelected", "layer", true, true, true,
            "Group multiple layers together inside a new named Layer Group (Photoshop Cmd+G).",
            json!({
                "layerIds": "string[] (1..128 layer IDs or layer names, required)",
                "name": "string? (default 'Group')"
            }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerIds": ["Piston", "Connecting Rod"], "name": "Reciprocating Assembly" }),
        ),
        cmd_entry(
            "layer.ungroup", "layer", true, true, true,
            "Promote the children and remove the group. Returns the first promoted layerId if any.",
            json!({ "layerId": "string (group layer ID or name)" }),
            "{ layerId?, dirtyRegions, snapshot }",
            json!({ "layerId": "Group" }),
        ),
        cmd_entry(
            "layer.rasterize", "layer", true, true, true,
            "Bake live type, a shape, a linked layer, an adjustment or visible filters into pixels. A group can be rasterized if it does not depend on its backdrop. Smart Objects and fill layers have separate rasterize commands.",
            json!({ "layerId": "string" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.flip", "layer", true, true, true,
            "Flip a single layer horizontally or vertically in place.",
            json!({ "layerId": "string", "direction": "'horizontal'|'vertical' (default 'horizontal')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "direction": "horizontal" }),
        ),
        cmd_entry(
            "layer.rotate90", "layer", true, true, true,
            "Rotate a single layer by 90° CW, 90° CCW, or 180°.",
            json!({ "layerId": "string", "direction": "'cw'|'ccw'|'180' (default 'cw')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "direction": "cw" }),
        ),
        cmd_entry(
            "layer.rotate", "layer", true, true, true,
            "Rotate a layer by an arbitrary angle in degrees (-360..360) around its center.",
            json!({ "layerId": "string", "angleDeg": "number (-360..360, required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "angleDeg": 21.0 }),
        ),
        cmd_entry(
            "layer.setTransform", "layer", true, true, true,
            "Scale a layer non-uniformly or uniformly (scaleX, scaleY in 0.05..10.0).",
            json!({
                "layerId": "string",
                "scaleX": "number (0.05..10.0)",
                "scaleY": "number (0.05..10.0)",
                "allowResample": "bool? (default false, must be true for raster layers)",
                "offsetX": "int? (-32768..32768)",
                "offsetY": "int? (-32768..32768)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "scaleX": 1.25, "scaleY": 1.25, "allowResample": true }),
        ),
        cmd_entry(
            "layer.fill", "layer", true, true, true,
            "Fill a raster layer (respecting active selection if any) with a solid hex color and opacity.",
            json!({ "layerId": "string", "colorHex": "'#rrggbb' (default '#000000')", "opacity": "number? (0.0..1.0, default 1.0)", "component": "'layer'|'mask' (default 'layer')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "colorHex": "#1e293b", "opacity": 1.0 }),
        ),
        cmd_entry(
            "layer.properties", "layer", true, true, true,
            "Set a color tag or independent alpha or position lock.",
            json!({"layerId":"string","layerIds":"string[]?","property":"alpha|position|tag","tag":"0..8","locked":"boolean"}),
            "{ dirtyRegions, snapshot }", json!({"layerId":"$activeLayer","property":"tag","tag":1}),
        ),
        cmd_entry(
            "mask.transfer", "mask", true, true, true,
            "Copy or move a mask in document coordinates.",
            json!({"layerId":"string","sourceLayerId":"string","move":"boolean","replace":"boolean"}),
            "{ dirtyRegions, snapshot }", json!({"sourceLayerId":"layer-1","layerId":"layer-2","move":false,"replace":false}),
        ),
        cmd_entry(
            "mask.properties", "mask", true, true, true,
            "Edit mask density and feather.",
            json!({"layerId":"string","density":"0..100","feather":"0..250"}),
            "{ dirtyRegions, snapshot }", json!({"layerId":"$activeLayer","density":80,"feather":2}),
        ),
        cmd_entry(
            "image.guides", "image", true, true, true,
            "Set the document guides.",
            json!({"guides":"array of {axis: h|v, pos: integer}"}),
            "{ dirtyRegions, snapshot }", json!({"guides":[]}),
        ),
        cmd_entry(
            "image.straighten", "image", true, true, true,
            "Straighten raster artwork around the canvas center.",
            json!({"angle":"degrees, -45..45"}),
            "{ dirtyRegions, snapshot }", json!({"angle":1.5}),
        ),
        cmd_entry(
            "text.replace", "text", true, true, true,
            "Apply text edits in one undo group.",
            json!({"edits":"1..256 text.update objects, each with layerId and content. Edits to the same layer are combined in order."}),
            "{ dirtyRegions, snapshot }", json!({"edits":[{"layerId":"layer-1","content":"Hello"}]}),
        ),
        cmd_entry(
            "layer.rename", "layer", true, true, true,
            "Rename a layer or group. An exact match leaves revision and undo depth unchanged. Read the final name in the snapshot after trimming trailing whitespace and resolving duplicates.",
            json!({ "layerId": "string", "name": "string (required, 1..256 UTF-8 bytes)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "name": "Hero Subject" }),
        ),
        cmd_entry(
            "layer.reorder", "layer", true, true, true,
            "Move layers in visual order into a new stack position or group.",
            json!({
                "layerId": "string (required)",
                "layerIds": "optional list of up to 256 selected layers including the dragged layer",
                "parentId": "string|null? (target group ID/name, or null for root level)",
                "position": "int (0 = top of parent stack)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "Headline", "parentId": "Callouts", "position": 0 }),
        ),
        cmd_entry(
            "layer.setMode", "layer", true, true, true,
            "Set the blend mode on one or more layers in a single undo step.",
            json!({
                "layerId": "string?",
                "layerIds": "string[]? (multi-layer single undo)",
                "mode": "GIMP layer mode nick valid for the target, e.g. 'normal', 'multiply', 'screen', 'overlay' or 'pass-through' (groups only)",
                "preview": "bool? (default false)",
                "restorePreview": "bool? (restore pending hover only, no mode or targets required, safe after undo)",
                "baselineMode": "string? (original mode when committing a preview)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "mode": "multiply" }),
        ),
        cmd_entry(
            "layer.setVisibility", "layer", true, true, true,
            "Show or hide a layer or group.",
            json!({ "layerId": "string", "visible": "bool (required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "visible": false }),
        ),
        cmd_entry(
            "layer.setLockContent", "layer", true, false, true,
            "Lock or unlock a layer's pixel content against accidental edits.",
            json!({ "layerId": "string", "locked": "bool (required)", "component": "'layer'|'mask' (required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "component": "layer", "locked": true }),
        ),
        cmd_entry(
            "layer.setClipping", "layer", true, true, true,
            "Clip a layer to the opaque pixels of the layer directly beneath it (Photoshop Clipping Mask, Opt+Cmd+G).",
            json!({ "layerId": "string", "clipped": "bool (required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "clipped": true }),
        ),
        cmd_entry(
            "layer.translate", "layer", true, true, true,
            "Translate (move) one or more layers by (dx, dy) pixels in a single undo step.",
            json!({ "layerId": "string?", "layerIds": "string[]? (multi-layer single undo)", "dx": "int (-32768..32768)", "dy": "int (-32768..32768)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "dx": 40, "dy": -20 }),
        ),
        cmd_entry(
            "layer.alignCenter", "layer", true, true, true,
            "Center a layer horizontally and vertically inside the document canvas.",
            json!({ "layerId": "string" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.align", "layer", true, true, true,
            "Align or distribute one or more layers relative to the canvas or another reference layer (`relativeTo`).",
            json!({
                "alignment": "'left'|'centerH'|'right'|'top'|'centerV'|'bottom'|'distributeH'|'distributeV' (required)",
                "layerId": "string? (single layer)",
                "layerIds": "string[]? (1..256 layers, distribution needs at least three)",
                "relativeTo": "string? (optional reference layer ID or name; defaults to canvas for a single layer or combined bounds for multiple layers)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "Label", "alignment": "centerH", "relativeTo": "Cylinder Body" }),
        ),
        cmd_entry(
            "layer.resizeToImage", "layer", true, true, true,
            "Match the layer boundary to the canvas. Use preserveOutside to expand without cropping off-canvas pixels.",
            json!({ "layerId": "string", "preserveOutside": "bool? (default false)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.pickAt", "query", false, false, true,
            "Find visible layers under a document point, starting with the topmost hit.",
            json!({ "x": "number (required)", "y": "number (required)", "all":"bool? (include the hit stack)" }),
            "{ layerId: string|null, layerIds?: string[] }",
            json!({ "x": 500, "y": 300 }),
        ),
        cmd_entry(
            "layer.addAlpha", "layer", true, true, true,
            "Add an alpha transparency channel to a layer if it does not already have one.",
            json!({ "layerId": "string" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.addAdjustment", "filter", true, true, true,
            "Create a non-destructive Adjustment Layer with built-in white mask and live GEGL/GIMP filter (clippable to layer below).",
            json!({
                "kind": "'curves'|'levels'|'hue-saturation'|'color-balance'|'brightness-contrast'|'exposure'|'bw-mono'|'vibrance'|'invert'|'color-temperature'|'gradient-map'|'posterize'|'threshold'|'channel-mixer'|'selective-color' (required)",
                "values":"Mixer matrix of 12 or selective color table of 36 percentages", "relative":"boolean for selective color",
                "startColor": "string? (#RRGGBB, Gradient Map shadows)",
                "endColor": "string? (#RRGGBB, Gradient Map highlights)",
                "name": "string?",
                "clipToBelow": "bool? (default false)",
                "afterLayerId": "string? (insert directly above this layer)",
                "parentId": "string? (optional parent group ID or name)",
                "position": "int? (stack position inside parent)"
            }),
            "{ filterId?, layerId, dirtyRegions, snapshot }",
            json!({ "kind": "exposure", "name": "Highlight Lift", "clipToBelow": true, "afterLayerId": "$activeLayer" }),
        ),
        cmd_entry(
            "layer.applyStyle", "style", true, true, true,
            "Apply layer styles as a companion FX layer. Disabling all styles removes the companion and omits fxLayerId.",
            json!({
                "layerId": "string (required; raster, text, or shape layer)",
                "styles": {
                    "globalLightAngle": "number? (degrees, default 135)",
                    "dropShadow": "{ enabled: bool, color?: '#000000', opacity?: 0.55, blur?: 16, distance?: 10, angle?: number }?",
                    "innerShadow": "{ enabled: bool, color?: '#000000', opacity?: 0.55, blur?: 10, distance?: 6, angle?: number }?",
                    "outerGlow": "{ enabled: bool, color?: '#5EA3FF', opacity?: 0.75, radius?: 16 }?",
                    "innerGlow": "{ enabled: bool, color?: '#FFFFFF', opacity?: 0.65, radius?: 12 }?",
                    "bevel": "{ enabled: bool, size?: 6, opacity?: 0.55, angle?: number }?",
                    "stroke": "{ enabled: bool, color?: '#FFFFFF', size?: 4, opacity?: 1.0, position?: 'outside'|'inside'|'center' }?",
                    "colorOverlay": "{ enabled: bool, color?: '#3B82F6', opacity?: 0.5 }?",
                    "gradientOverlay": "{ enabled: bool, startColor?: '#3B82F6', endColor?: '#A855F7', opacity?: 0.65, angle?: 90 }?"
                }
            }),
            "{ fxLayerId?, dirtyRegions, snapshot }",
            json!({
                "layerId": "$activeLayer",
                "styles": {
                    "globalLightAngle": 120,
                    "bevel": { "enabled": true, "size": 5, "opacity": 0.6 },
                    "dropShadow": { "enabled": true, "color": "#000000", "blur": 14, "distance": 8, "opacity": 0.45 }
                }
            }),
        ),
        cmd_entry(
            "layer.applyLut", "filter", true, true, false,
            "Grade a layer using a built-in preset or a local .cube file. External agents may use presets only.",
            json!({
                "layerId": "string",
                "component": "'layer'|'mask' (default 'layer')",
                "preset": "'teal-orange'|'kodak-portra'|'fuji-velvia'|'matte-film'|'noir-bw'|'bleach-bypass' (required without cubePath)",
                "cubePath": "string? (absolute .cube file path, overrides preset, desktop only)",
                "strength": "number? (0..1, default 1)",
                "asNewLayer": "bool? (default true, false updates pixels in place)"
            }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "preset": "kodak-portra", "strength": 0.8 }),
        ),
        cmd_entry(
            "layer.setAiRecipe", "layer", true, true, true,
            "Attach reproducible non-destructive AI generation recipe metadata (provider, model, prompt, seed) onto a layer.",
            json!({ "layerId": "string", "recipe": "object|null (JSON metadata, null removes the recipe)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "recipe": { "provider": "fal", "prompt": "studio lighting" } }),
        ),
        cmd_entry(
            "layer.pastePng", "layer", true, true, false,
            "Import a PNG or raw RGBA file from disk as a new layer (desktop only; external agents use neuralchroma_add_image_layer).",
            json!({ "path": "string (absolute path)", "name": "string?", "x": "int?", "y": "int?", "parentId": "string?", "position": "int?",
                "linear":"bool? (32-bit raw linear RGBA)",
                "warpRig": "optional original layer ID, pins and stiffness",
                "maskMode": "'none'|'inside'|'outside'?",
                "iccPath": "string? (absolute source ICC profile path)",
                "raw": "bool?", "bitDepth": "8 | 16 | 32 (float), default 8",
                "width": "int (1..32768, required for raw)", "height": "int (1..32768, required for raw)" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "path": "/tmp/img.png", "name": "Overlay" }),
        ),
        cmd_entry(
            "layer.exportPng", "layer", false, false, false,
            "Write a layer or mask to PNG or raw pixels. With selection and raw, return layer-aligned 8-bit selection coverage. With preserveDepth, deep images export as 32-bit floats for raw or 16-bit samples for PNG.",
            json!({ "layerId": "string", "path": "string", "mask": "bool?", "selection": "bool?", "asRgba": "bool?", "raw": "bool?", "preserveDepth": "bool?", "bitDepth": "8 | 16 | 32 (float, raw only), default 8" }),
            "{ x, y, width, height, path, revision, disabled?, bitDepth? }",
            json!({ "layerId": "$activeLayer", "path": "/tmp/layer.png" }),
        ),
        cmd_entry(
            "layer.replacePixels", "layer", true, true, false,
            "Replace layer pixels from a PNG or raw RGBA file on disk (desktop only).",
            json!({
                "layerId": "string", "component": "'layer'|'mask' (default 'layer')", "path": "string (absolute path)", "raw": "bool? (default false)",
                "bitDepth": "8 | 16 | 32 (float), default 8", "width": "int (1..32768, required for raw)", "height": "int (1..32768, required for raw)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "path": "/tmp/updated.png" }),
        ),
        cmd_entry(
            "layer.placeLinked", "layer", true, true, false,
            "Place an external file as a smart/linked layer (desktop only).",
            json!({ "path": "string (absolute path)", "name": "string?", "x": "int?", "y": "int?" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "path": "/path/to/logo.png" }),
        ),
        cmd_entry(
            "layer.repairLink", "layer", true, true, false,
            "Relink a missing smart/linked layer to a new file path (desktop only).",
            json!({ "layerId": "string", "path": "string (absolute path)" }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "path": "/path/to/logo.png" }),
        ),

        // ================= VECTOR SHAPES (2) =================
        cmd_entry(
            "shape.create", "shape", true, true, true,
            "Create a high-precision vector shape layer (rect, rounded-rect, ellipse, line, arrow, polygon, polyline, or arbitrary SVG cubic-Bezier/arc path) with rotation, multi-stop linear/radial gradient fill, CAD hatch/grid pattern fill, dashed strokes, line caps/joins, and independent fill/stroke opacity.",
            json!({
                "kind": "'rect'|'rounded-rect'|'ellipse'|'line'|'arrow'|'polygon'|'polyline'|'path' (required)",
                "x": "number? (required for rect/rounded-rect/ellipse; optional for line/arrow if x1/y1/x2/y2 given)",
                "y": "number?",
                "width": "number (>=2, required for rect/rounded-rect/ellipse)",
                "height": "number (>=2, required for rect/rounded-rect/ellipse)",
                "x1": "number? (explicit start X for line/arrow)",
                "y1": "number? (explicit start Y for line/arrow)",
                "x2": "number? (explicit end X for line/arrow)",
                "y2": "number? (explicit end Y for line/arrow)",
                "points": "array? of 2..4096 points [x,y] or {x,y} (required for polygon/polyline)",
                "closed": "bool? (default true for polygon, false for polyline)",
                "svgPath": "string? (SVG path data up to 65536 bytes M/L/H/V/C/S/Q/T/A/Z; required for kind='path')",
                "fillRule": "'nonzero'|'evenodd' (default 'nonzero')",
                "rotation": "number? (degrees clockwise, -3600..3600)",
                "pivotX": "number? (rotation pivot X, supply with pivotY)",
                "pivotY": "number? (rotation pivot Y, supply with pivotX)",
                "fillHex": "'#rrggbb' (default '#5ea3ff')",
                "fillOpacity": "number? (0.0..1.0, default 1.0)",
                "fillEnabled": "bool? (default true except line/arrow/polyline)",
                "fillGradient": "{ type: 'linear'|'radial', angle?: number, x1?, y1?, x2?, y2?, cx?, cy?, r?, fx?, fy?, units?: 'objectBoundingBox'|'userSpaceOnUse', stops: [{ offset: 0..1, color: '#rrggbb', opacity?: 0..1 }] }?",
                "fillPattern": "{ kind: 'hatch'|'crosshatch'|'dots'|'grid', color?: '#rrggbb', backgroundHex?: '#rrggbb', spacing?: 10, lineWidth?: 1.5, angle?: 45, opacity?: 1.0 }?",
                "strokeHex": "'#rrggbb' (default '#ffffff')",
                "strokeOpacity": "number? (0.0..1.0, default 1.0)",
                "strokeEnabled": "bool? (default true for line/arrow/polyline, false otherwise)",
                "strokeWidth": "number? (0.25..200, default 4)",
                "dashArray": "number[]? (up to 32 entries in 0..2000, e.g. [12, 6, 3, 6])",
                "dashOffset": "number?",
                "lineCap": "'butt'|'round'|'square' (default 'round' for open shapes, 'butt' otherwise)",
                "lineJoin": "'miter'|'round'|'bevel' (default 'round')",
                "miterLimit": "number? (1..100, default 10)",
                "cornerRadius": "number? (0..2000, default 18 for rounded-rect)",
                "name": "string?",
                "parentId": "string? (parent group ID or name)",
                "position": "int? (stack position)"
            }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({
                "kind": "path",
                "name": "Cam Lobe",
                "svgPath": "M 200 120 C 260 120 300 200 280 280 C 260 340 140 340 120 280 C 100 200 140 120 200 120 Z",
                "rotation": 21,
                "fillGradient": { "type": "linear", "angle": 135, "stops": [{ "offset": 0, "color": "#cbd5e1" }, { "offset": 1, "color": "#475569" }] },
                "strokeEnabled": true, "strokeHex": "#0f172a", "strokeWidth": 2.5
            }),
        ),
        cmd_entry(
            "shape.update", "shape", true, true, true,
            "Update geometry, fill or stroke properties on an existing parametric shape layer.",
            json!({
                "layerId": "string (required — existing shape layer ID or name)",
                "kind": "'rect'|'rounded-rect'|'ellipse'|'line'|'arrow'|'polygon'|'polyline'|'path'?",
                "x": "number?", "y": "number?", "width": "number?", "height": "number?",
                "x1": "number?", "y1": "number?", "x2": "number?", "y2": "number?",
                "points": "array?", "closed": "bool?", "svgPath": "string?", "fillRule": "'nonzero'|'evenodd'?",
                "rotation": "number?", "pivotX": "number?", "pivotY": "number?",
                "fillHex": "string?", "fillOpacity": "number?", "fillEnabled": "bool?",
                "fillGradient": "object|null?", "fillPattern": "object|null?",
                "strokeHex": "string?", "strokeOpacity": "number?", "strokeEnabled": "bool?", "strokeWidth": "number?",
                "dashArray": "number[]|null?", "lineCap": "string?", "lineJoin": "string?", "cornerRadius": "number?"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "Cam Lobe", "rotation": -15, "strokeWidth": 3.0 }),
        ),

        // ================= VECTOR PATHS (4) =================
        cmd_entry(
            "path.create", "path", true, true, true,
            "Create a native GIMP cubic Bezier vector path (`GimpPath`) with optional in/out control handles.",
            json!({
                "name": "string? (default 'Path')",
                "closed": "bool? (default false)",
                "points": "array (required, 2..500 items) of { x: number, y: number, handleInX?: number, handleInY?: number, handleOutX?: number, handleOutY?: number }"
            }),
            "{ pathId, dirtyRegions, snapshot }",
            json!({
                "name": "Intake Runner",
                "closed": false,
                "points": [
                    { "x": 100, "y": 200, "handleOutX": 180, "handleOutY": 140 },
                    { "x": 320, "y": 260, "handleInX": 240, "handleInY": 260 }
                ]
            }),
        ),
        cmd_entry(
            "path.delete", "path", true, true, true,
            "Delete a native vector path by pathId.",
            json!({ "pathId": "string (e.g. 'path-1' or '$lastPath')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "pathId": "$lastPath" }),
        ),
        cmd_entry(
            "path.toSelection", "path", true, true, true,
            "Convert a native path into a selection. Follow with layer.fill to fill the selected area.",
            json!({
                "pathId": "string (e.g. 'path-1' or '$lastPath')",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "pathId": "$lastPath", "mode": "replace" }),
        ),
        cmd_entry(
            "path.stroke", "path", true, true, true,
            "Stroke a native vector path directly onto a raster layer with color and line width.",
            json!({
                "pathId": "string (e.g. 'path-1' or '$lastPath')",
                "layerId": "string (target raster layer ID or name)",
                "colorHex": "'#rrggbb' (default '#ffffff')",
                "lineWidth": "number? (0.5..200, default 2.0)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "pathId": "$lastPath", "layerId": "$activeLayer", "colorHex": "#38bdf8", "lineWidth": 3.0 }),
        ),

        // ================= TEXT / TYPOGRAPHY (3) =================
        cmd_entry(
            "text.listFonts", "text", false, false, true,
            "List all font families installed and available to Pango/GIMP on this machine.",
            json!({}),
            "{ fonts: string[] }",
            json!({}),
        ),
        cmd_entry(
            "text.create", "text", true, true, true,
            "Create a live editable GIMP text layer with full typography controls (font, size, letterSpacing, lineSpacing, boxWidth wrapping, anchor alignment, rotation, and parent group).",
            json!({
                 "styleRuns":"up to 256 ordered ranges, Unicode scalar start..end, optional font, fontSize, colorHex, bold, italic, underline, strike",
                "content": "string (1..8192 UTF-8 bytes)",
                "name": "string?",
                "font": "string? (use text.listFonts to discover exact installed family names)",
                "fontSize": "number? (4..1000, default 48)",
                "colorHex": "'#rrggbb' (default '#ffffff')",
                "x": "int? (anchor X coordinate)",
                "y": "int? (anchor Y coordinate)",
                "anchorX": "'left'|'center'|'right' (default 'left' — aligns text layer relative to x)",
                "anchorY": "'top'|'middle'|'bottom'|'baseline' (default 'top' — aligns text layer relative to y)",
                "justify": "'left'|'center'|'right'|'fill' (default 'left')",
                "letterSpacing": "number? (-200..500 px)",
                "lineSpacing": "number? (-500..500 px)",
                "boxMode": "'dynamic'|'fixed' (auto-set to 'fixed' when boxWidth > 0)",
                "boxWidth": "number? (fixed wrapping width in px)",
                "boxHeight": "number? (fixed box height in px)",
                "rotation": "number? (degrees clockwise -360..360, e.g. -90 for vertical axis labels)",
                "parentId": "string? (parent group ID or name)",
                "position": "int? (stack position)"
            }),
            "{ layerId, dirtyRegions, snapshot }",
            json!({
                "content": "TDC · 0°",
                "x": 800, "y": 90,
                "anchorX": "center", "anchorY": "middle",
                "font": "Helvetica Neue Bold", "fontSize": 28, "letterSpacing": 2.0, "colorHex": "#f8fafc"
            }),
        ),
        cmd_entry(
            "text.update", "text", true, true, true,
            "Edit text content, font, size, color, tracking, leading, alignment, or box size of an existing live text layer.",
            json!({
                "layerId": "string (required)",
                 "styleRuns":"up to 256 ordered ranges, Unicode scalar start..end, optional font, fontSize, colorHex, bold, italic, underline, strike",
                "content": "string? (1..8192 UTF-8 bytes)", "font": "string?", "fontSize": "number? (4..1000)", "colorHex": "'#rrggbb'?",
                "justify": "'left'|'center'|'right'|'fill'?", "letterSpacing": "number? (-200..500 px)", "lineSpacing": "number? (-500..500 px)",
                "boxMode": "'dynamic'|'fixed'?", "boxWidth": "number?", "boxHeight": "number?", "clearMarkup": "bool? (default true). Set false to keep inline formatting as text changes. Explicit styleRuns take precedence and may be supplied without content."
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "content": "Updated Callout", "colorHex": "#38bdf8" }),
        ),

        // ================= SELECTIONS (14) =================
        cmd_entry(
            "select.all", "selection", true, true, true,
            "Select the entire canvas.",
            json!({}),
            "{ dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "select.clear", "selection", true, true, true,
            "Deselect / clear the active selection.",
            json!({}),
            "{ dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "select.invert", "selection", true, true, true,
            "Invert the active selection.",
            json!({}),
            "{ dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "select.rect", "selection", true, true, true,
            "Create or combine a rectangular selection with optional feather radius.",
            json!({
                "x": "int", "y": "int", "width": "positive int", "height": "positive int",
                "feather": "number? (0..500, default 0)",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "x": 100, "y": 100, "width": 500, "height": 300, "feather": 4, "mode": "replace" }),
        ),
        cmd_entry(
            "select.ellipse", "selection", true, true, true,
            "Create or combine an elliptical selection with optional feather radius.",
            json!({
                "x": "int", "y": "int", "width": "positive int", "height": "positive int",
                "feather": "number? (0..500, default 0)",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "x": 200, "y": 150, "width": 400, "height": 400, "mode": "replace" }),
        ),
        cmd_entry(
            "select.edge", "selection", true, true, true,
            "Grow a brush stroke, pick an object by click or box, refine edges locally, or refine hair around the selection.",
            json!({"kind":"quick|object|refine|hair","points":"array of {x,y}, omit for hair, one or two points for object",
                "mode":"replace|add|subtract|intersect (quick/object)","size":"int 1..1000","tolerance":"int 0..120",
                "radius":"int 1..96","instance":"optional base64 coverage for object","mapWidth":"int 1..1536","mapHeight":"int 1..1536"}),
            "{ dirtyRegions, snapshot }", json!({"kind":"quick","size":32,"points":[{"x":4,"y":7}]}),
        ),
        cmd_entry(
            "select.lasso", "selection", true, true, true,
            "Create a polygonal/freehand lasso selection from an array of canvas points.",
            json!({
                "points": "array (3..4096 items) of { x: number, y: number }",
                "feather": "number? (0..500, default 0)",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "points": [{ "x": 120, "y": 100 }, { "x": 360, "y": 140 }, { "x": 280, "y": 320 }], "feather": 2 }),
        ),
        cmd_entry(
            "select.fromLayerAlpha", "selection", true, true, true,
            "Load a layer's non-transparent alpha silhouette (or its layer mask when fromMask=true) directly as the canvas selection (Photoshop Cmd+Click layer or mask thumbnail).",
            json!({
                "layerId": "string (required)",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')",
                "fromMask": "bool? (default false — when true, loads the layer's mask channel instead of alpha)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "mode": "replace" }),
        ),
        cmd_entry(
            "select.contiguous", "selection", true, true, true,
            "Magic Wand selection by color at the seed pixel (x, y).",
            json!({
                "global":"bool? (match disconnected regions, default false)",
                "x": "number (required)", "y": "number (required)",
                "threshold": "number? (0..255, default 15)",
                "sampleMerged": "bool? (default false)",
                "antialias": "bool? (default true)",
                "layerId": "string? (when sampleMerged=false)",
                "mode": "'replace'|'add'|'subtract'|'intersect' (default 'replace')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "x": 50, "y": 50, "threshold": 24, "sampleMerged": true }),
        ),
        cmd_entry(
            "select.byRange", "selection", true, true, true,
            "Generate a selection or layer mask from a tonal or color range.",
            json!({
                "mode": "'highlights'|'shadows'|'midtones'|'luminosity'|'skin'|'sky'|'hue' (default 'highlights')",
                "target": "'selection'|'mask' (default 'selection')",
                "layerId": "string? (required for mask, selection samples the merged canvas)",
                "min": "number? (luminosity or hue, default 0.5)",
                "max": "number? (luminosity or hue, default 1.0)",
                "feather": "number? (0..0.5, default 0.12)",
                "invert": "bool? (default false)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "mode": "luminosity", "min": 0.7, "max": 1.0, "feather": 0.1 }),
        ),
        cmd_entry(
            "select.refine", "selection", true, true, true,
            "Modify the selection mask without editing layer pixels.",
            json!({
                "mode": "'feather'|'grow'|'shrink'|'border'|'smooth'|'transform'",
                "radius": "number (1..200 px except transform)",
                "width":"int (transform)", "height":"int (transform)", "angle":"number? (degrees clockwise)",
                "offsetX":"int?", "offsetY":"int?"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "mode": "feather", "radius": 8 }),
        ),
        cmd_entry(
            "select.clearPixels", "selection", true, true, true,
            "Clear selected pixels on the target raster layer, or hide the selected region on its mask.",
            json!({ "layerId": "string", "component": "'layer'|'mask' (default 'layer')" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "select.moveContent", "selection", true, true, true,
            "Move either the selected pixels (detach/float & anchor) or just the selection outline by (dx, dy).",
            json!({
                "dx": "int (-32768..32768)", "dy": "int (-32768..32768)",
                "layerId": "string (required to move pixels)",
                "detach": "bool? (create a new layer and return its layerId)",
                "translateOutlineOnly": "bool? (move the selection outline without moving pixels)"
            }),
            "{ layerId?, dirtyRegions, snapshot }",
            json!({ "dx": 24, "dy": 0, "translateOutlineOnly": true }),
        ),
        cmd_entry(
            "select.stroke", "selection", true, true, true,
            "Stroke the active selection outline directly onto a raster layer.",
            json!({
                "layerId": "string (target raster layer)",
                "colorHex": "'#rrggbb' (default '#ffffff')",
                "lineWidth": "number? (0.5..200, default 3.0)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "colorHex": "#facc15", "lineWidth": 3.0 }),
        ),
        cmd_entry(
            "select.maskBackground", "selection", true, true, true,
            "Hide the selected background with an inverted selection mask and clear the selection. Requires a layer without a mask.",
            json!({ "layerId": "string" }),
            "{ maskId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),

        // ================= MASKS (6) =================
        cmd_entry(
            "mask.add", "mask", true, true, true,
            "Add a layer mask initialized to white, black, alpha, current selection, or inverted selection (optionally replacing an existing mask).",
            json!({
                "layerId": "string (required)",
                "init": "'white'|'black'|'alpha'|'selection'|'selection-inverted' (default 'white')",
                "replace": "bool? (default false, set true only when replacing an existing mask)"
            }),
            "{ maskId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "init": "selection" }),
        ),
        cmd_entry(
            "mask.delete", "mask", true, true, true,
            "Delete a layer's mask, optionally applying (baking) it permanently into the layer's alpha channel.",
            json!({ "layerId": "string", "apply": "bool? (default false)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "apply": false }),
        ),
        cmd_entry(
            "mask.setShow", "mask", false, false, true,
            "Toggle solo visualization of a layer's grayscale mask channel in the viewport.",
            json!({ "layerId": "string", "show": "bool" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "show": true }),
        ),
        cmd_entry(
            "mask.setDisabled", "mask", true, true, true,
            "Temporarily disable or re-enable a layer mask without deleting it (Shift+Click mask).",
            json!({ "layerId": "string", "disabled": "bool" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "disabled": false }),
        ),
        cmd_entry(
            "mask.invert", "mask", true, true, true,
            "Invert a layer's mask values (black <-> white).",
            json!({ "layerId": "string" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "channel.fromPng", "selection", true, true, false,
            "Import a full-size grayscale PNG as a hidden named alpha channel.",
            json!({"name":"string","path":"absolute path to PNG","spotColor":"#rrggbb?","solidity":"0..100?", "processMode":"cmyk|lab?", "plateSet":"UUID?", "plateIndex":"0..4?"}),
            "{ channelId, dirtyRegions, snapshot }", json!({"name":"Sky","path":"/tmp/sky.png"}),
        ),
        cmd_entry(
            "mask.fromPng", "mask", true, true, false,
            "Load a layer mask. Document-sized images are cropped at the layer offset by default.",
            json!({ "layerId": "string", "path": "string", "invert": "bool?", "cropToLayer": "bool?" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "path": "/tmp/matte.png", "invert": false }),
        ),

        // ================= OPACITY (4) =================
        cmd_entry(
            "opacity.begin", "opacity", false, false, true,
            "Start an interactive live opacity drag gesture on one or more layers.",
            json!({ "layerId": "string?", "layerIds": "string[]? (multi-layer single undo)" }),
            "{ gestureId, baseline, dirtyRegions }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "opacity.update", "opacity", false, false, true,
            "Preview a new opacity value (0.0..1.0) during an active opacity gesture.",
            json!({ "gestureId": "string", "opacity": "number (0.0..1.0)" }),
            "{ gestureId, opacity, dirtyRegions }",
            json!({ "gestureId": "gesture-1", "opacity": 0.65 }),
        ),
        cmd_entry(
            "opacity.cancel", "opacity", false, false, true,
            "Cancel an active opacity gesture and restore the baseline opacity.",
            json!({ "gestureId": "string" }),
            "{ gestureId, canceled: true, dirtyRegions, snapshot }",
            json!({ "gestureId": "gesture-1" }),
        ),
        cmd_entry(
            "opacity.commit", "opacity", true, true, true,
            "Commit layer opacity. In neuralchroma_batch_execute, pass { layerId, opacity } directly for one-step atomic opacity update (or { gestureId } to finish a live gesture).",
            json!({ "layerId": "string? (single-step mode)", "layerIds": "string[]? (single-step multi-layer)", "opacity": "number? (0.0..1.0, single-step mode)", "gestureId": "string? (gesture mode)" }),
            "{ gestureId, committed: bool, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "opacity": 0.75 }),
        ),

        // ================= PAINT / GRADIENTS / BUCKET FILL (6) =================
        cmd_entry(
            "paint.gradient", "paint", true, true, true,
            "Render a two-color or multi-stop gradient on a raster layer or its mask.",
            json!({
                "layerId": "string (required — raster layer ID or name)",
                "startX": "number (required)", "startY": "number (required)",
                "endX": "number (required)", "endY": "number (required)",
                "shape": "'linear'|'radial'|'bilinear'|'conical' (default 'linear')",
                "mode": "'fg-bg'|'fg-transparent' (default 'fg-bg'; ignored when stops[] is supplied)",
                "fgHex": "'#rrggbb' (default '#000000')",
                "bgHex": "'#rrggbb' (default '#ffffff')",
                "stops": "array? of { offset: 0.0..1.0, color: '#rrggbb', opacity?: 0.0..1.0 } (2..64 stops)",
                "target": "'layer'|'mask' (default 'layer'; 'mask' paints directly onto the layer mask, creating a white mask automatically if absent)",
                "opacity": "number? (0.0..1.0, default 1.0)",
                "reverse": "bool? (default false)",
                "component": "'layer'|'mask' (alias used when target is omitted)"
            }),
            "{ dirtyRegions, snapshot }",
            json!({
                "layerId": "$activeLayer",
                "startX": 100, "startY": 0, "endX": 100, "endY": 600,
                "shape": "linear",
                "stops": [
                    { "offset": 0.0, "color": "#f8fafc", "opacity": 1.0 },
                    { "offset": 0.5, "color": "#94a3b8", "opacity": 1.0 },
                    { "offset": 1.0, "color": "#1e293b", "opacity": 1.0 }
                ]
            }),
        ),
        cmd_entry(
            "paint.bucketFill", "paint", true, true, true,
            "Flood-fill a contiguous region (or transparent area) on a raster layer starting at (x, y).",
            json!({
                "layerId": "string (required)",
                "x": "number (required)", "y": "number (required)",
                "colorHex": "'#rrggbb' (default '#000000')",
                "threshold": "number? (0..255, default 24)",
                "opacity": "number? (0.0..1.0, default 1.0)",
                "sampleMerged": "bool? (default false)",
                "fillTransparent": "bool? (default true)",
                "gap": "integer? (0..32, close narrow gaps in line art)",
                "grow": "integer? (0..32, grow the fill under outlines)",
                "component": "'layer'|'mask' (default 'layer')"
            }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "x": 200, "y": 200, "colorHex": "#3b82f6", "threshold": 20 }),
        ),
        cmd_entry(
            "paint.begin", "paint", false, false, true,
            "Begin a freehand brush/eraser/pencil/clone/heal/smudge/dodge/burn stroke on a raster layer or its mask.",
            json!({
                "layerId": "string (required)",
                "tool": "'brush'|'pencil'|'eraser'|'clone'|'heal'|'smudge'|'dodge'|'burn' (default 'brush')",
                "component": "'layer'|'mask' (required)",
                "colorHex": "'#rrggbb' (default '#ff00ff')",
                "brushSize": "number (1..10000, required)",
                "hardness": "number (0..1, required)",
                "opacity": "number? (0.0..1.0, default 1.0)",
                "pressureToOpacity": "bool (required)",
                "brushPreset": "optional {sampled:bool, width?:1..1024, height?:1..1024, mask?:base64 Y8 coverage, texture?:{width,height,mask,fixed,repeat,depth,motion}, spacing:0.02..4, angle:-360..360, roundness:5..100, scatter:0..1000, sizeJitter:0..100, opacityJitter:0..100, pressureSize:bool, transfer?:{sizeMin,sizeMid,opacityMin,opacityMid:0..100,tiltAngle,tiltSize:bool}}",
                "sourceX": "number? (required for clone/heal)", "sourceY": "number? (required for clone/heal)",
                "sourceLayerId": "string?", "aligned": "bool?", "sampleMerged": "bool?",
                "coords": "{ x: number, y: number, pressure: 0..1, xtilt?: -1..1, ytilt?: -1..1 }",
                "dodgeRange": "'shadows'|'midtones'|'highlights'?",
                "exposure": "number? (1..100)",
                "rate": "number? (0..100)", "flow": "number? (0..100 foreground mixing for smudge)",
                "loadLength":"number? (0..32767 px, 0 for continuous pigment)",
                "rgbChannel":"'red'|'green'|'blue'? (brush or pencil on RGB pixels, leaves alpha unchanged)"
            }),
            "{ strokeId, dirtyRegions }",
            json!({
                "layerId": "$activeLayer", "component": "layer", "tool": "brush", "colorHex": "#f43f5e",
                "brushSize": 18, "hardness": 0.5, "pressureToOpacity": true,
                "coords": { "x": 100, "y": 100, "pressure": 1.0 }
            }),
        ),
        cmd_entry(
            "paint.append", "paint", false, false, true,
            "Append additional dab coordinates to an active paint stroke started by paint.begin.",
            json!({
                "strokeId": "string (required)",
                "points": "array of { x: number, y: number, pressure: 0..1, timeMs: uint32, xtilt?: -1..1, ytilt?: -1..1 }"
            }),
            "{ strokeId, dirtyRegions }",
            json!({ "strokeId": "stroke-1", "points": [{ "x": 160, "y": 130, "pressure": 1.0, "timeMs": 8 }] }),
        ),
        cmd_entry(
            "paint.cancel", "paint", false, false, true,
            "Cancel an active paint stroke and discard preview dabs.",
            json!({ "strokeId": "string (required)" }),
            "{ strokeId, canceled: true, dirtyRegions, snapshot }",
            json!({ "strokeId": "stroke-1" }),
        ),
        cmd_entry(
            "paint.commit", "paint", true, true, true,
            "Commit an active paint stroke onto the layer/mask as a single undo entry.",
            json!({ "strokeId": "string (required)", "replicas": "array? of symmetry strokes, each an array of paint.append points" }),
            "{ strokeId, committed: true, dirtyRegions, snapshot }",
            json!({ "strokeId": "stroke-1" }),
        ),

        // ================= LIVE FILTERS (7) =================
        cmd_entry(
            "filter.previewBegin", "filter", false, false, true,
            "Begin a live GEGL/GIMP filter preview on a layer (non-destructive) or layer mask (merged into mask on commit).",
            json!({
                "layerId": "string (required)",
                "component": "'layer'|'mask'? (default 'layer')",
                "operation": "string (required, see session.inventory.liveFilters for availability, e.g. gegl:gaussian-blur, gegl:exposure, gimp:levels, gegl:shadows-highlights, gimp:curves, gimp:color-balance)",
                "name": "string?",
                "properties": "operation-specific parameters. gimp:levels accepts inLow, inHigh, outLow, outHigh (0..1), gamma (0.1..10) and levelChannels with optional red, green and blue settings"
            }),
            "{ previewId, dirtyRegions }",
            json!({ "layerId": "$activeLayer", "operation": "gegl:gaussian-blur", "properties": { "stdDevX": 8.0, "stdDevY": 8.0 } }),
        ),
        cmd_entry(
            "filter.previewUpdate", "filter", false, false, true,
            "Update parameters of an active filter preview.",
            json!({ "previewId": "string (required)", "properties": "object (required)" }),
            "{ previewId, dirtyRegions }",
            json!({ "previewId": "preview-1", "properties": { "stdDevX": 12.0, "stdDevY": 12.0 } }),
        ),
        cmd_entry(
            "filter.previewAbort", "filter", false, false, true,
            "Abort and discard an active filter preview.",
            json!({ "previewId": "string (required)" }),
            "{ previewId, aborted: true, dirtyRegions, snapshot }",
            json!({ "previewId": "preview-1" }),
        ),
        cmd_entry(
            "filter.commitLive", "filter", true, true, true,
            "Attach and commit a GEGL/GIMP filter on a layer (live NDE) or layer mask (merged into mask). In neuralchroma_batch_execute, pass { layerId, operation, component?, name?, properties? } directly for single-step attachment (or { previewId } to commit an active preview).",
            json!({
                "layerId": "string? (single-step mode)",
                "component": "'layer'|'mask'? (default 'layer')",
                "operation": "string? (single-step mode)",
                "name": "string?",
                "properties": "object?",
                "previewId": "string? (preview commit mode)"
            }),
            "{ previewId, filterId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "operation": "gegl:exposure", "name": "Exposure Lift", "properties": { "exposure": 0.45, "blackLevel": 0.0 } }),
        ),
        cmd_entry(
            "filter.revise", "filter", true, true, true,
            "Edit parameters of an already-attached non-destructive live filter on a layer (including Adjustment Layers).",
            json!({ "layerId": "string (required)", "filterId": "string (required, e.g. 'filter-3')", "properties": "object?", "opacity":"number? (0..1)", "blendMode":"string?", "direction":"up|down?" }),
            "{ filterId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "filterId": "filter-1", "properties": { "exposure": 0.7 } }),
        ),
        cmd_entry(
            "filter.setVisible", "filter", true, false, true,
            "Toggle visibility (bypass/enable) of a live filter attached to a layer.",
            json!({ "layerId": "string (required)", "filterId": "string (required)", "visible": "bool (required)" }),
            "{ filterId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "filterId": "filter-1", "visible": false }),
        ),
        cmd_entry(
            "filter.remove", "filter", true, true, true,
            "Remove a non-destructive live filter from a layer (undoable).",
            json!({ "layerId": "string (required)", "filterId": "string (required)" }),
            "{ filterId, dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "filterId": "filter-1" }),
        ),

        // ================= HISTORY (4) =================
        cmd_entry(
            "history.undo", "history", true, false, true,
            "Undo the most recent undoable operation on the active document.",
            json!({}),
            "{ dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "history.redo", "history", true, false, true,
            "Redo the most recently undone operation on the active document.",
            json!({}),
            "{ dirtyRegions, snapshot }",
            json!({}),
        ),
        cmd_entry(
            "history.list", "history", false, false, true,
            "List up to 64 entries per stack. Pass an entry’s steps and the stack direction to history.jump.",
            json!({}),
            "{ undo: [{ steps, label }], redo: [{ steps, label }] }",
            json!({}),
        ),
        cmd_entry(
            "history.jump", "history", true, false, true,
            "Jump multiple steps backward or forward in the undo/redo history stack.",
            json!({ "direction": "'undo'|'redo' (required)", "steps": "int (1..128, required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "direction": "undo", "steps": 3 }),
        ),

        // ================= LOCAL VISION HOST SHORTCUTS (4) =================
        cmd_entry(
            "vision.liftSubject", "vision", true, true, true,
            "Use the macOS Vision helper to create a subject mask on the layer via mask.fromPng.",
            json!({ "layerId": "string (required)", "invertMask": "bool? (invert the mask, default false)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "invertMask": false }),
        ),
        cmd_entry(
            "vision.selectSky", "vision", true, true, true,
            "Use the macOS Vision helper to create a sky mask on the layer via mask.fromPng.",
            json!({ "layerId": "string (required)", "invertMask": "bool? (invert the mask, default false)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "vision.autoEnhance", "vision", true, true, true,
            "Enhance the layer with the macOS helper and update its pixels via layer.replacePixels.",
            json!({ "layerId": "string (required)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer" }),
        ),
        cmd_entry(
            "vision.superRes", "vision", true, true, true,
            "Upscale the layer with the macOS helper and update its pixels via layer.replacePixels.",
            json!({ "layerId": "string (required)", "scale": "number? (default 2.0)" }),
            "{ dirtyRegions, snapshot }",
            json!({ "layerId": "$activeLayer", "scale": 2.0 }),
        ),
    ]
}

pub fn describe_protocol_commands(query: Option<&str>) -> Value {
    describe_filtered(query, false)
}

pub(crate) fn describe_filtered(query: Option<&str>, batch_only: bool) -> Value {
    let mut catalog = all_protocol_command_schemas();
    for entry in &mut catalog {
        let command = entry["command"].as_str().unwrap_or_default();
        let access = crate::mcp_catalog::access(command);
        let aliases = crate::mcp_catalog::aliases(command);
        entry["mcp"] = access;
        if !aliases.is_empty() {
            entry["keywords"] = json!(aliases);
        }
    }
    let total_documented = catalog.len();
    if batch_only {
        catalog.retain(|entry| entry["mcp"]["batchAllowed"] == true);
    }
    let q_raw = query.map(str::trim).unwrap_or("");
    let tokens: Vec<String> = q_raw
        .to_ascii_lowercase()
        .split_whitespace()
        .map(String::from)
        .collect();

    let matches: Vec<Value> = if tokens.is_empty() {
        catalog
    } else {
        catalog
            .into_iter()
            .filter(|entry| {
                let hay = format!(
                    "{} {} {} {} {} {}",
                    entry["keywords"].as_str().unwrap_or(""),
                    entry.get("command").and_then(Value::as_str).unwrap_or(""),
                    entry.get("category").and_then(Value::as_str).unwrap_or(""),
                    entry.get("summary").and_then(Value::as_str).unwrap_or(""),
                    entry.get("returns").and_then(Value::as_str).unwrap_or(""),
                    entry
                        .get("arguments")
                        .map(|a| a.to_string())
                        .unwrap_or_default()
                )
                .to_ascii_lowercase();
                tokens.iter().all(|tok| hay.contains(tok.as_str()))
            })
            .collect()
    };

    json!({
        "query": q_raw,
        "totalDocumented": total_documented,
        "batchOnly": batch_only,
        "limits": crate::mcp_catalog::LIMITS,
        "matchCount": matches.len(),
        "tip": "Returns describe successful data before batch trimming. In neuralchroma_batch_execute, step data omits snapshot and dirtyRegions. Use layer names, active, $activeLayer, top or bottom as layer references. $lastLayer and $lastPath refer to the most recently created layer and path in this batch.",
        "commands": matches
    })
}
