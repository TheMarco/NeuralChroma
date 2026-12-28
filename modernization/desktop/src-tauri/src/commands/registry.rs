// SPDX-License-Identifier: GPL-3.0-or-later
use serde_json::Value;
use std::sync::OnceLock;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum PluginCapability {
    ReadOnly,
    Filter,
    LayerWrite,
    DocumentWrite,
    VisionAndLayerWrite,
    Denied,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AtomicPolicy {
    Allowed,
    Denied,
    Conditional,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum AliasEffect {
    None,
    SetsLastLayer,
    SetsLastLayerIfNewLayer,
    SetsLastPath,
}

pub(crate) struct CommandMeta {
    pub name: &'static str,
    pub json_allowed: bool,
    pub external_file_blocked: bool,
    pub vision_llm_allowed: bool,
    pub plugin_capability: PluginCapability,
    pub atomic_policy: AtomicPolicy,
    pub alias_effect: AliasEffect,
    pub svg_geometry: bool,
    pub vision_action: Option<&'static str>,
}

impl CommandMeta {
    pub fn sets_last_layer(&self, args: &Value) -> bool {
        match self.alias_effect {
            AliasEffect::SetsLastLayer => true,
            AliasEffect::SetsLastLayerIfNewLayer => args["asNewLayer"].as_bool().unwrap_or(true),
            _ => false,
        }
    }

    pub fn allows_atomic(&self, args: &Value) -> bool {
        match self.atomic_policy {
            AtomicPolicy::Allowed => true,
            AtomicPolicy::Denied => false,
            AtomicPolicy::Conditional => match self.name {
                "image.colorProfile" => args["action"] != "softProof",
                // This mode also changes simulation settings without pushing undo.
                "image.convertMode" => args["mode"] != "cmyk-proof",
                "filter.commitLive" => args.get("previewId").is_none(),
                "layer.setMode" => {
                    args["preview"].as_bool() != Some(true) && args.get("baselineMode").is_none()
                }
                "opacity.commit" => {
                    args.get("gestureId").is_none()
                        && args
                            .get("layerId")
                            .or_else(|| args.get("layer"))
                            .or_else(|| args.get("layerIds"))
                            .is_some()
                        && args["opacity"].as_f64().is_some()
                }
                _ => false,
            },
        }
    }
}

// Each row declares the plugin grant, rollback policy and implicit alias effect.
// Flags are opt-in. Binary routes and virtual actions never opt into JSON dispatch.
macro_rules! commands {
    ($($name:literal $(($action:literal))? => $plugin:ident, $atomic:ident, $alias:ident $(, $flag:ident)*;)*) => {
        pub(crate) static COMMANDS: &[CommandMeta] = &[
            $(CommandMeta {
                name: $name,
                $(vision_action: Some($action),)?
                plugin_capability: PluginCapability::$plugin,
                atomic_policy: AtomicPolicy::$atomic,
                alias_effect: AliasEffect::$alias,
                $($flag: true,)*
                ..DEFAULTS
            },)*
        ];
    };
}

const DEFAULTS: CommandMeta = CommandMeta {
    name: "",
    json_allowed: false,
    external_file_blocked: false,
    vision_llm_allowed: false,
    plugin_capability: PluginCapability::Denied,
    atomic_policy: AtomicPolicy::Denied,
    alias_effect: AliasEffect::None,
    svg_geometry: false,
    vision_action: None,
};

commands! {
    "session.ping" => ReadOnly, Allowed, None, json_allowed;
    "session.inventory" => ReadOnly, Allowed, None, json_allowed;
    "session.commands" => ReadOnly, Allowed, None, json_allowed;
    "session.documents" => ReadOnly, Allowed, None, json_allowed;

    "batch.resizeExport" => Denied, Allowed, None, json_allowed, external_file_blocked;

    "document.openFilterMask" => Denied, Denied, None, json_allowed;
    "filter.mask" => Denied, Denied, None, json_allowed, external_file_blocked;
    "filter.maskBytes" => Denied, Denied, None;
    "layer.gradientMap" => Denied, Denied, None, json_allowed;
    "smart.convert" => Denied, Denied, SetsLastLayer, json_allowed;
    "document.openSmart" => Denied, Denied, None, json_allowed;
    "smart.apply" => Denied, Denied, None, json_allowed;
    "smart.copy" => Denied, Denied, SetsLastLayer, json_allowed;
    "smart.rasterize" => Denied, Denied, None, json_allowed;
    "smart.resize" => Denied, Denied, None, json_allowed;
    "smart.attach" => Denied, Denied, None, json_allowed, external_file_blocked;
    "smart.bytes" => Denied, Denied, None;
    "path.geometry" => Denied, Denied, None, json_allowed;
    "path.edit" => LayerWrite, Allowed, None, json_allowed;
    "path.vectorMask" => LayerWrite, Allowed, None, json_allowed;
    "text.style" => LayerWrite, Allowed, None, json_allowed;
    "filter.applyStack" => LayerWrite, Allowed, None, json_allowed;
    "document.exportComp" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "paint.captureTip" => Denied, Denied, None, json_allowed;
    "paint.exportAbr" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "text.onPath" => LayerWrite, Allowed, None, json_allowed;
    "layer.artboard" => LayerWrite, Allowed, None, json_allowed;
    "image.plates" => LayerWrite, Allowed, None, json_allowed;
    "layer.reviseMix" => LayerWrite, Allowed, None, json_allowed;
    "smart.link" => Denied, Denied, None, json_allowed, external_file_blocked;
    "document.exportRegion" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.slices" => LayerWrite, Allowed, None, json_allowed;
    "document.layerComp" => DocumentWrite, Allowed, None, json_allowed;
    "image.applyImage" => Denied, Denied, None, json_allowed;
    "image.calculations" => Denied, Denied, None, json_allowed;
    "layer.fillSource" => LayerWrite, Allowed, SetsLastLayer, json_allowed;
    "layer.fillTile" => Denied, Denied, None, json_allowed;
    "document.historySnapshot" => Denied, Denied, None, json_allowed;
    "layer.retouch" => LayerWrite, Allowed, None, json_allowed;
    "layer.applyRetarget" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.duplicate" => Denied, Denied, None, json_allowed;
    "layer.copyFromDocument" => Denied, Denied, SetsLastLayer, json_allowed;
    "image.setColorTable" => DocumentWrite, Allowed, None, json_allowed;
    "image.trim" => DocumentWrite, Allowed, None, json_allowed;
    "select.save" => LayerWrite, Allowed, None, json_allowed;
    "select.load" => LayerWrite, Allowed, None, json_allowed;
    "channel.manage" => LayerWrite, Allowed, None, json_allowed;
    "select.reselect" => LayerWrite, Allowed, None, json_allowed;
    "document.create" => Denied, Denied, None, json_allowed;
    "document.open" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.importImage" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.exportImage" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.finalizeImport" => Denied, Denied, None, json_allowed, external_file_blocked;
    "document.state" => ReadOnly, Allowed, None, json_allowed;
    "document.snapshot" => ReadOnly, Allowed, None, json_allowed;
    "document.save" => Denied, Denied, None, json_allowed, external_file_blocked;
    "document.saveCopy" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "document.close" => Denied, Denied, None, json_allowed;

    "image.setResolution" => DocumentWrite, Allowed, None, json_allowed;
    "image.convertMode" => DocumentWrite, Conditional, None, json_allowed;
    "image.convertPrecision" => DocumentWrite, Allowed, None, json_allowed;
    "image.colorProfile" => DocumentWrite, Conditional, None, json_allowed;
    "image.resizeCanvas" => DocumentWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "image.scale" => DocumentWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "image.flip" => DocumentWrite, Allowed, None, json_allowed;
    "image.rotate90" => DocumentWrite, Allowed, None, json_allowed;
    "image.flatten" => DocumentWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "image.crop" => DocumentWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "image.histogram" => ReadOnly, Allowed, None, json_allowed;
    "image.previewIndexed" => ReadOnly, Allowed, None, json_allowed;

    "edit.copyToPng" => Denied, Allowed, None, json_allowed, external_file_blocked;

    "export.recipeRun" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "export.estimateSize" => Denied, Allowed, None, json_allowed;

    "color.sample" => ReadOnly, Allowed, None, json_allowed;

    "layer.create" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "layer.duplicate" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "layer.viaCopy" => LayerWrite, Allowed, SetsLastLayer, json_allowed;
    "layer.delete" => LayerWrite, Allowed, None, json_allowed;
    "layer.mergeDown" => LayerWrite, Allowed, SetsLastLayer, json_allowed;
    "layer.mergeSelected" => LayerWrite, Allowed, SetsLastLayer, json_allowed;
    "layer.mergeVisible" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "layer.stampVisible" => LayerWrite, Allowed, SetsLastLayer, json_allowed;
    "layer.ungroup" => LayerWrite, Allowed, None, json_allowed;
    "layer.rasterize" => LayerWrite, Allowed, None, json_allowed;
    "layer.flip" => LayerWrite, Allowed, None, json_allowed;
    "layer.rotate90" => LayerWrite, Allowed, None, json_allowed;
    "layer.fill" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.pastePng" => Denied, Allowed, SetsLastLayer, json_allowed, external_file_blocked;
    "layer.exportPng" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "layer.setClipping" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.addAdjustment" => Filter, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "layer.applyLut" => Filter, Allowed, SetsLastLayerIfNewLayer, json_allowed, vision_llm_allowed;
    "layer.applyStyle" => Filter, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.replacePixels" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "layer.setAiRecipe" => LayerWrite, Allowed, None, json_allowed;

    "image.frequencySeparation" => DocumentWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "select.byRange" => LayerWrite, Allowed, None, json_allowed;

    "channel.fromPng" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "mask.fromPng" => Denied, Allowed, None, json_allowed, external_file_blocked;

    "layer.properties" => Denied, Denied, None, json_allowed;
    "mask.transfer" => Denied, Denied, None, json_allowed;
    "mask.properties" => Denied, Denied, None, json_allowed;
    "image.guides" => Denied, Denied, None, json_allowed;
    "image.straighten" => Denied, Denied, None, json_allowed;
    "text.replace" => Denied, Denied, None, json_allowed;
    "layer.rename" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.reorder" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.setMode" => LayerWrite, Conditional, None, json_allowed, vision_llm_allowed;
    "layer.translate" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.alignCenter" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.align" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.resizeToImage" => LayerWrite, Allowed, None, json_allowed;
    "layer.rotate" => LayerWrite, Allowed, None, json_allowed;
    "layer.pickAt" => ReadOnly, Allowed, None, json_allowed;
    "layer.groupSelected" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "layer.addAlpha" => LayerWrite, Allowed, None, json_allowed;
    "layer.placeLinked" => Denied, Allowed, SetsLastLayer, json_allowed, external_file_blocked;
    "layer.setTransform" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.repairLink" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "layer.setVisibility" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "layer.setLockContent" => LayerWrite, Denied, None, json_allowed;

    "shape.create" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed, svg_geometry;
    "shape.update" => LayerWrite, Allowed, None, json_allowed, svg_geometry;

    "path.create" => LayerWrite, Allowed, SetsLastPath, json_allowed, vision_llm_allowed;
    "path.delete" => LayerWrite, Allowed, None, json_allowed;
    "path.toSelection" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "path.stroke" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "assist.capturePatch" => Denied, Allowed, None, json_allowed, external_file_blocked;
    "assist.insertCandidate" => Denied, Allowed, SetsLastLayer, json_allowed, external_file_blocked;

    "text.listFonts" => ReadOnly, Allowed, None, json_allowed;
    "text.create" => LayerWrite, Allowed, SetsLastLayer, json_allowed, vision_llm_allowed;
    "text.update" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "select.rect" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.ellipse" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.fromLayerAlpha" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.clearPixels" => LayerWrite, Allowed, None, json_allowed;
    "select.contiguous" => LayerWrite, Allowed, None, json_allowed;
    "select.edge" => LayerWrite, Allowed, None, json_allowed;
    "select.lasso" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.refine" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.all" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.clear" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.invert" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.moveContent" => LayerWrite, Allowed, None, json_allowed;
    "select.stroke" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "select.maskBackground" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "mask.add" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "mask.delete" => LayerWrite, Allowed, None, json_allowed;
    "mask.setShow" => LayerWrite, Denied, None, json_allowed;
    "mask.setDisabled" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "mask.invert" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "opacity.begin" => LayerWrite, Denied, None, json_allowed;
    "opacity.update" => LayerWrite, Denied, None, json_allowed;
    "opacity.cancel" => LayerWrite, Denied, None, json_allowed;
    "opacity.commit" => LayerWrite, Conditional, None, json_allowed, vision_llm_allowed;

    "paint.begin" => LayerWrite, Denied, None, json_allowed;
    "paint.append" => LayerWrite, Denied, None, json_allowed;
    "paint.cancel" => LayerWrite, Denied, None, json_allowed;
    "paint.commit" => LayerWrite, Denied, None, json_allowed;
    "paint.bucketFill" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;
    "paint.gradient" => LayerWrite, Allowed, None, json_allowed, vision_llm_allowed;

    "filter.previewBegin" => Filter, Denied, None, json_allowed;
    "filter.previewUpdate" => Filter, Denied, None, json_allowed;
    "filter.previewAbort" => Filter, Denied, None, json_allowed;
    "filter.commitLive" => Filter, Conditional, None, json_allowed, vision_llm_allowed;
    "filter.revise" => Filter, Allowed, None, json_allowed, vision_llm_allowed;
    "filter.setVisible" => Filter, Denied, None, json_allowed, vision_llm_allowed;
    "filter.remove" => Filter, Allowed, None, json_allowed, vision_llm_allowed;

    "history.undo" => LayerWrite, Denied, None, json_allowed;
    "history.redo" => LayerWrite, Denied, None, json_allowed;
    "history.list" => ReadOnly, Allowed, None, json_allowed;
    "history.jump" => LayerWrite, Denied, None, json_allowed;

    "projection.readRect" => Denied, Denied, None;
    "layer.thumbnail" => LayerWrite, Denied, None;

    "vision.liftSubject" ("lift-subject") => VisionAndLayerWrite, Denied, None, vision_llm_allowed;
    "vision.selectSky" ("select-sky") => VisionAndLayerWrite, Denied, None, vision_llm_allowed;
    "vision.autoEnhance" ("auto-enhance") => VisionAndLayerWrite, Denied, None, vision_llm_allowed;
    "vision.superRes" ("super-res") => VisionAndLayerWrite, Denied, None;
}

pub(crate) fn lookup(name: &str) -> Option<&'static CommandMeta> {
    COMMANDS.iter().find(|meta| meta.name == name)
}

pub(crate) fn allowed_json_commands() -> &'static [&'static str] {
    static NAMES: OnceLock<Vec<&str>> = OnceLock::new();
    NAMES.get_or_init(|| {
        COMMANDS
            .iter()
            .filter(|meta| meta.json_allowed)
            .map(|meta| meta.name)
            .collect()
    })
}
