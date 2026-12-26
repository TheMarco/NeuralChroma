// Shared by the live worker listing and the searchable MCP command reference.
// File operations remain visible for discovery, never as executable examples.
use crate::commands::registry::{self, AtomicPolicy};
use serde_json::{json, Value};

pub(crate) fn access(command: &str) -> Value {
    let Some(meta) = registry::lookup(command) else {
        return json!({"batchAllowed":false, "access":"unavailable", "atomic":"unsupported"});
    };
    let (allowed, route) = if meta.external_file_blocked {
        (false, "interactiveFileOperation")
    } else if command == "document.create" {
        (false, "neuralchroma_create_document")
    } else if meta.vision_action.is_some() {
        (true, "vision")
    } else if !meta.json_allowed {
        (false, "internalBinary")
    } else if matches!(command, "image.colorProfile" | "layer.applyLut") {
        (true, "builtInPresetsOnly")
    } else {
        (true, "batch")
    };
    let atomic = match (allowed, meta.atomic_policy) {
        (true, AtomicPolicy::Allowed) => "supported",
        (true, AtomicPolicy::Conditional) => "conditional",
        _ => "unsupported",
    };
    let mut policy = json!({"batchAllowed":allowed, "access":route, "atomic":atomic});
    if atomic == "conditional" {
        policy["condition"] = json!(match command {
            "image.colorProfile" => "Exclude softProof",
            "image.convertMode" => "Exclude cmyk-proof",
            "filter.commitLive" => "Omit previewId",
            "layer.setMode" => "No transient previews or baselineMode",
            "opacity.commit" => "Specify a layer and numeric opacity without a gestureId",
            _ => "Use a non-atomic batch",
        });
    }
    policy
}

pub(crate) fn annotate_list(data: &mut Value, batch_only: bool) {
    if let Some(commands) = data.get_mut("commands").and_then(Value::as_array_mut) {
        for command in commands.iter_mut() {
            command["mcp"] = access(command["id"].as_str().unwrap_or_default());
        }
        if batch_only {
            commands.retain(|command| command["mcp"]["batchAllowed"] == true);
        }
        let count = commands.len();
        data["count"] = json!(count);
    }
}

// Use the same terms as the editor's menus. The aliases only aid discovery.
// They never introduce executable routes or rewrite caller-supplied arguments.
pub(crate) fn aliases(command: &str) -> &'static str {
    match command {
        "smart.convert" => "convert embedded smart object",
        "layer.duplicate" => "duplicate shared smart object instance",
        "smart.copy" => "new independent smart object via copy",
        "smart.resize" => "perspective transform smart object",
        "document.openSmart" => "edit smart object contents",
        "smart.apply" => "save replace smart object contents",
        "smart.link" => "relink linked smart object asset library",
        "image.convertMode" | "image.previewIndexed" => {
            "indexed color 8-bit quantization palette dithering png-8"
        }
        "image.setColorTable" => "indexed color table palette",
        "document.slices" => "save for web slices",
        "document.layerComp" => "layer comps variations",
        "image.plates" => "CMYK plates spot color ink separations",
        "filter.applyStack" => {
            "smart filters stack copy live filters repeat last filter describe an edit"
        }
        "paint.captureTip" | "paint.begin" => "define brush ABR sampled tip pen tablet dynamics",
        "paint.exportAbr" => "export Photoshop brush tip ABR",
        "layer.fillSource" => "solid gradient pattern fill layers",
        "document.historySnapshot" | "layer.retouch" => {
            "history brush patch tool history snapshots"
        }
        "path.vectorMask" => "vector mask combine contours",
        "text.onPath" => "type on a path curved text",
        "image.applyImage" | "image.calculations" => "apply image channels calculations",
        "layer.reviseMix" => "color mixer selective color adjustments",
        "layer.artboard" => "artboards design variations",
        "select.save" | "select.load" | "channel.manage" => "saved selections alpha channels",
        _ => "",
    }
}

pub(crate) const LIMITS: &str = "Use mcp.batchAllowed and mcp.atomic for neuralchroma_batch_execute. Source files, destinations, clipboard access, Local Versions, project packaging, Photoshop handoff, plug-in installation and video timelines remain interactive. For pixel transfer use neuralchroma_add_image_layer and neuralchroma_export_preview. Never pass a host path.";
