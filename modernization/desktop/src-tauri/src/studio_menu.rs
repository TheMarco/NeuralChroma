// SPDX-License-Identifier: GPL-3.0-or-later
use tauri::menu::{MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::AppHandle;

pub(super) fn build_studio_menu(
    app: &AppHandle,
    overrides: &std::collections::HashMap<String, String>,
) -> tauri::Result<tauri::menu::Menu<tauri::Wry>> {
    let item = |id: &str,
                title: &str,
                accel: Option<&str>|
     -> tauri::Result<tauri::menu::MenuItem<tauri::Wry>> {
        // Custom chords run in the webview so typing and modal guards apply.
        // Remove the native accelerator to avoid a second dispatch.
        let command = match id {
            "select.refineEdge" => "vision.selectAndMask",
            "effect.liquify" => "fx.liquify",
            "effect.copilot" => "ai.copilot",
            "effect.voiceStudio" => "ai.voiceStudio",
            _ => id,
        };
        if let Some(chord) = overrides.get(command) {
            let label = if chord.is_empty() {
                title.to_owned()
            } else {
                format!("{title}    {chord}")
            };
            return MenuItemBuilder::with_id(id, label).build(app);
        }
        let mut b = MenuItemBuilder::with_id(id, title);
        if let Some(a) = accel {
            b = b.accelerator(a);
        }
        b.build(app)
    };

    let app_menu = SubmenuBuilder::new(
        app,
        if cfg!(feature = "workday") {
            "NeuralChroma Workday"
        } else {
            "NeuralChroma"
        },
    )
    .item(&item("help.about", "About NeuralChroma", None)?);
    #[cfg(not(feature = "workday"))]
    let app_menu = app_menu.item(&item("help.checkUpdates", "Check for Updates…", None)?);
    let app_menu = app_menu
        .item(&item(
            "help.diagnostics",
            "Engine Diagnostics & Inventory…",
            None,
        )?)
        .separator()
        .item(&PredefinedMenuItem::services(app, None)?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, None)?)
        .item(&PredefinedMenuItem::hide_others(app, None)?)
        .item(&PredefinedMenuItem::show_all(app, None)?)
        .separator()
        .item(&item("app.quit", "Quit NeuralChroma", Some("CmdOrCtrl+Q"))?)
        .build()?;

    let mut file_builder = SubmenuBuilder::new(app, "File")
        .item(&item("file.new", "New Document…", Some("CmdOrCtrl+N"))?)
        .item(&item(
            "file.newFromClipboard",
            "New Document from Clipboard",
            Some("CmdOrCtrl+Alt+V"),
        )?)
        .item(&item(
            "file.open",
            "Open Project or Image…",
            Some("CmdOrCtrl+O"),
        )?)
        .item(&item("file.recents", "Open Recent…", None)?)
        .item(&item("file.placeLinked", "Place Linked Asset…", None)?)
        .item(&item(
            "paint.importAbr",
            "Import Photoshop Brushes (.abr)…",
            None,
        )?)
        .item(&item(
            "file.adobeAssets",
            "Import Adobe Assets (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)…",
            None,
        )?)
        .separator()
        .item(&item(
            "file.photoMerge",
            "Photo Merge Studio (HDR Bracket, Focus Stack, Panorama)…",
            None,
        )?)
        .item(&item("file.tether", "Tethered Camera Watch Folder…", None)?)
        .item(&item(
            "file.animation",
            "Animation & Motion Timeline (GIF / Onion Skin)…",
            None,
        )?)
        .separator()
        .item(&item("file.save", "Save Project", Some("CmdOrCtrl+S"))?)
        .item(&item("file.saveAs", "Save As…", Some("CmdOrCtrl+Shift+S"))?)
        .item(&item(
            "file.saveCopy",
            "Save Copy…",
            Some("CmdOrCtrl+Alt+Shift+S"),
        )?)
        .item(&item("file.revert", "Revert to Saved…", None)?)
        .item(&item("file.quickExport", "Quick Export…", None)?)
        .item(&item("file.saveWeb", "Save for Web…", None)?)
        .item(&item(
            "file.export",
            "Export Image…",
            Some("CmdOrCtrl+Alt+Shift+W"),
        )?)
        .separator()
        .item(&item("file.recipes", "Export Recipes…", None)?)
        .item(&item("file.batch", "Batch Automation…", None)?)
        .item(&item("file.aiBatch", "AI Batch Folder Studio…", None)?)
        .item(&item("file.versions", "Local Versions…", None)?)
        .item(&item(
            "file.assets",
            "Asset Library & Project Package…",
            None,
        )?)
        .item(&item("file.webSlices", "Web Slices…", None)?)
        .item(&item("file.photoshop", "Photoshop Handoff…", None)?)
        .item(&item("file.movie", "Video Timeline…", None)?)
        .item(&item("file.exportComps", "Export Layer Comps…", None)?)
        .item(&item(
            "file.artboards",
            "Multi-Artboards & Batch Export…",
            None,
        )?);
    #[cfg(target_os = "macos")]
    {
        file_builder = file_builder.item(&item(
            "file.captureWindows",
            "Capture Layered macOS Windows…",
            None,
        )?);
    }
    let file_menu = file_builder
        .separator()
        .item(&item("file.print", "Print…", Some("CmdOrCtrl+P"))?)
        .separator()
        .item(&item("file.exportAgain", "Export Again…", None)?)
        .item(&item(
            "file.selectedLayers",
            "Export Selected Layers…",
            None,
        )?)
        .item(&item("file.closeOthers", "Close Other Tabs…", None)?)
        .item(&item("file.closeAll", "Close All…", None)?)
        .item(&item("file.close", "Close Document", Some("CmdOrCtrl+W"))?)
        .build()?;

    let paste_special = SubmenuBuilder::new(app, "Paste Special")
        .item(&item("edit.pasteInPlace", "Paste in Place", None)?)
        .item(&item("edit.pasteInside", "Paste Into Selection", None)?)
        .item(&item("edit.pasteOutside", "Paste Outside Selection", None)?)
        .build()?;
    let edit_menu = SubmenuBuilder::new(app, "Edit")
        .item(&item("edit.undo", "Undo", None)?)
        .item(&item("edit.redo", "Redo", None)?)
        .separator()
        .item(&item(
            "edit.cut",
            "Cut",
            cfg!(target_os = "macos").then_some("CmdOrCtrl+X"),
        )?)
        .item(&item("edit.findText", "Find and Replace Text…", None)?)
        .item(&item(
            "edit.copy",
            "Copy",
            cfg!(target_os = "macos").then_some("CmdOrCtrl+C"),
        )?)
        .item(&item(
            "edit.copyMerged",
            "Copy Merged",
            Some("CmdOrCtrl+Shift+C"),
        )?)
        .item(&PredefinedMenuItem::paste(app, None)?)
        .item(&paste_special)
        .item(&item("edit.clearPixels", "Clear Selected Pixels", None)?)
        .item(&item("tool.patch", "Patch Tool", None)?)
        .item(&item("tool.contentMove", "Content-Aware Move", None)?)
        .item(&item("edit.contentScale", "Content-Aware Scale…", None)?)
        .item(&item("history.capture", "New History Snapshot…", None)?)
        .item(&item("tool.historyBrush", "History Brush", None)?)
        .item(&item(
            "edit.contentAwareFill",
            "Content-Aware Fill (Offline Inpaint)",
            Some("Shift+Backspace"),
        )?)
        .separator()
        .item(&item("edit.fillFg", "Fill with Foreground Color", None)?)
        .item(&item("edit.fillBg", "Fill with Background Color", None)?)
        .item(&item("edit.freeTransform", "Free Transform", None)?)
        .separator()
        .item(&item(
            "edit.palette",
            "Command Palette…",
            Some("CmdOrCtrl+K"),
        )?)
        .build()?;

    let image_menu = SubmenuBuilder::new(app, "Image")
        .item(&item("image.duplicate", "Duplicate", None)?)
        .item(&item(
            "image.plates",
            "Color Separations & Spot Channels…",
            None,
        )?)
        .item(&item("image.applyImage", "Apply Image…", None)?)
        .item(&item("image.calculations", "Calculations…", None)?)
        .item(&item("image.trim", "Trim…", None)?)
        .item(&item("image.colorTable", "Color Table…", None)?)
        .separator()
        .item(&item("image.modeRgb", "Mode: RGB Color", None)?)
        .item(&item(
            "image.modeCmyk",
            "Mode: CMYK Print (Live ICC Proof)",
            None,
        )?)
        .item(&item("image.modeGray", "Mode: Grayscale", None)?)
        .item(&item("image.modeIndexed", "Mode: Indexed Color…", None)?)
        .separator()
        .item(&item("image.prec8", "Bit Depth: 8-bit/Channel", None)?)
        .item(&item("image.prec16", "Bit Depth: 16-bit/Channel", None)?)
        .item(&item(
            "image.precF16",
            "Bit Depth: 16-bit Half-Float (HDR / EXR)",
            None,
        )?)
        .item(&item(
            "image.prec32",
            "Bit Depth: 32-bit Float Linear (HDR / VFX)",
            None,
        )?)
        .separator()
        .item(&item(
            "image.colorProfile",
            "Color Mode, HDR & CMYK Profiles…",
            None,
        )?)
        .separator()
        .item(&item(
            "image.imageSize",
            "Image Size…",
            Some("CmdOrCtrl+Alt+I"),
        )?)
        .item(&item("image.straighten", "Straighten…", None)?)
        .item(&item(
            "image.canvasSize",
            "Canvas Size…",
            Some("CmdOrCtrl+Alt+C"),
        )?)
        .item(&item("image.cropTool", "Crop Canvas", None)?)
        .separator()
        .item(&item("image.rotateCW", "Rotate 90° Clockwise", None)?)
        .item(&item(
            "image.rotateCCW",
            "Rotate 90° Counter Clockwise",
            None,
        )?)
        .item(&item("image.rotate180", "Rotate 180°", None)?)
        .separator()
        .item(&item("image.flipH", "Flip Canvas Horizontal", None)?)
        .item(&item("image.flipV", "Flip Canvas Vertical", None)?)
        .separator()
        .item(&item("image.alignCenter", "Center Active Layer", None)?)
        .build()?;

    let smart_objects = SubmenuBuilder::new(app, "Smart Objects")
        .item(&item("smart.convert", "Convert to Smart Object", None)?)
        .item(&item("layer.placement", "Smart Object Perspective…", None)?)
        .item(&item("layer.smartLink", "Linked Smart Object…", None)?)
        .item(&item("smart.edit", "Edit Contents", None)?)
        .separator()
        .item(&item("smart.shared", "Duplicate Shared Instance", None)?)
        .item(&item("smart.copy", "New Smart Object via Copy", None)?)
        .separator()
        .item(&item("smart.rasterize", "Rasterize Smart Object", None)?)
        .build()?;
    let adjustments = SubmenuBuilder::new(app, "New Adjustment Layer")
        .item(&item("layer.adjCurves", "Curves", None)?)
        .item(&item("layer.mixer", "Channel Mixer…", None)?)
        .item(&item("layer.selective", "Selective Color…", None)?)
        .item(&item("layer.adjLevels", "Levels", None)?)
        .item(&item("layer.adjBrightness", "Brightness / Contrast", None)?)
        .item(&item("layer.adjExposure", "Exposure", None)?)
        .item(&item("layer.adjHueSat", "Hue / Saturation", None)?)
        .item(&item("layer.adjColorBalance", "Color Balance", None)?)
        .item(&item("layer.adjTemperature", "White Balance", None)?)
        .item(&item("layer.adjVibrance", "Vibrance / Saturation", None)?)
        .item(&item("layer.adjBw", "Black & White", None)?)
        .item(&item("layer.adjGradient", "Gradient Map", None)?)
        .item(&item("layer.adjPosterize", "Posterize", None)?)
        .item(&item("layer.adjThreshold", "Threshold", None)?)
        .item(&item("layer.adjInvert", "Invert", None)?)
        .build()?;
    let fill_layers = SubmenuBuilder::new(app, "New Fill Layer")
        .item(&item("fill.solid", "Solid Color…", None)?)
        .item(&item("fill.gradient", "Gradient…", None)?)
        .item(&item("fill.pattern", "Pattern…", None)?)
        .build()?;
    let layer_menu = SubmenuBuilder::new(app, "Layer")
        .item(&smart_objects)
        .item(&item("layer.new", "New Layer", Some("CmdOrCtrl+Shift+N"))?)
        .item(&fill_layers)
        .item(&item("fill.edit", "Edit Fill Layer…", None)?)
        .item(&item("fill.rasterize", "Rasterize Fill Layer", None)?)
        .item(&item(
            "layer.typeStyles",
            "Character & Paragraph Styles…",
            None,
        )?)
        .item(&item("layer.unlinkVector", "Unlink Vector Mask", None)?)
        .item(&item("layer.autoAlign", "Auto-Align Layers…", None)?)
        .item(&item("layer.pathType", "Type on Path…", None)?)
        .item(&item(
            "layer.rasterizePathType",
            "Rasterize Path Type",
            None,
        )?)
        .item(&item("layer.board", "New Artboard Group…", None)?)
        .item(&item("layer.comps", "Layer Comps…", None)?)
        .item(&adjustments)
        .item(&item("filter.editMask", "Paint Smart Filter Mask…", None)?)
        .item(&item(
            "filter.selectionMask",
            "Smart Filter Mask from Selection",
            None,
        )?)
        .separator()
        .item(&item(
            "layer.clippingMask",
            "Create / Release Clipping Mask",
            None,
        )?)
        .item(&item("layer.styles", "Layer Styles (fx)…", None)?)
        .separator()
        .item(&item("layer.copyStyle", "Copy Layer Style", None)?)
        .item(&item("layer.pasteStyle", "Paste Layer Style", None)?)
        .item(&item(
            "layer.copyToDocument",
            "Copy Layers to Document…",
            None,
        )?)
        .item(&item("layer.group", "Group Layers", None)?)
        .item(&item("layer.ungroup", "Ungroup Layers", None)?)
        .item(&item(
            "layer.duplicate",
            "Duplicate / Layer via Copy",
            None,
        )?)
        .item(&item("layer.viaCut", "Layer via Cut", None)?)
        .separator()
        .item(&item("layer.mergeDown", "Merge Down / Selected", None)?)
        .item(&item("layer.mergeVisible", "Merge Visible", None)?)
        .item(&item(
            "layer.stampVisible",
            "Stamp Visible to New Layer",
            None,
        )?)
        .item(&item("layer.flatten", "Flatten Image", None)?)
        .separator()
        .item(&item("layer.rasterize", "Rasterize Layer", None)?)
        .item(&item("layer.flipH", "Flip Layer Horizontal", None)?)
        .item(&item("layer.flipV", "Flip Layer Vertical", None)?)
        .item(&item("layer.rotateCW", "Rotate Layer 90° CW", None)?)
        .item(&item("layer.rotateCCW", "Rotate Layer 90° CCW", None)?)
        .separator()
        .item(&item(
            "layer.expandToCanvas",
            "Expand Layer to Canvas",
            None,
        )?)
        .item(&item(
            "layer.alphaLock",
            "Lock / Unlock Transparency",
            None,
        )?)
        .item(&item("layer.positionLock", "Lock / Unlock Position", None)?)
        .item(&item("mask.copy", "Copy Layer Mask", None)?)
        .item(&item("mask.paste", "Paste Layer Mask", None)?)
        .item(&item("mask.settings", "Mask Density and Feather…", None)?)
        .item(&item("layer.addMask", "Add Layer Mask", None)?)
        .item(&item("layer.applyMask", "Apply Layer Mask", None)?)
        .item(&item("layer.invertMask", "Invert Layer Mask", None)?)
        .item(&item("layer.addAlpha", "Enable Transparency", None)?)
        .separator()
        .item(&item("layer.delete", "Delete Layer", None)?)
        .build()?;

    let modify_selection = SubmenuBuilder::new(app, "Modify")
        .item(&item("select.grow", "Expand…", None)?)
        .item(&item("select.shrink", "Contract…", None)?)
        .item(&item("select.feather", "Feather…", None)?)
        .item(&item("select.smooth", "Smooth…", None)?)
        .item(&item("select.border", "Border…", None)?)
        .build()?;
    let select_menu = SubmenuBuilder::new(app, "Select")
        .item(&item("select.all", "Select All", None)?)
        .item(&item("select.clear", "Deselect", None)?)
        .item(&item("tool.quickSelection", "Quick Selection Tool", None)?)
        .item(&item(
            "tool.objectSelection",
            "Object Selection Tool",
            None,
        )?)
        .item(&item("tool.magneticLasso", "Magnetic Lasso Tool", None)?)
        .item(&item("tool.refineEdge", "Refine Edge Brush", None)?)
        .item(&item("select.refineHair", "Refine Hair", None)?)
        .item(&item("select.quickMask", "Quick Mask (Q)", None)?)
        .item(&item("select.save", "Save Selection…", None)?)
        .item(&item("select.load", "Load Selection…", None)?)
        .item(&item("channel.manage", "Alpha Channels…", None)?)
        .item(&item(
            "select.reselect",
            "Reselect",
            Some("CmdOrCtrl+Shift+D"),
        )?)
        .item(&modify_selection)
        .item(&item("select.transform", "Transform Selection…", None)?)
        .item(&item("select.invert", "Invert Selection", None)?)
        .item(&item(
            "select.fromAlpha",
            "Select Layer Transparency",
            None,
        )?)
        .separator()
        .item(&item(
            "select.liftToLayer",
            "Lift Selected Pixels to Layer",
            None,
        )?)
        .item(&item("select.outline", "Outline Selection", None)?)
        .item(&item("select.maskBackground", "Mask Background", None)?)
        .item(&item(
            "select.subject",
            "Select Subject / Remove Background (Local Neural)",
            None,
        )?)
        .item(&item("select.sky", "Select Sky", None)?)
        .item(&item(
            "select.refineEdge",
            "Select & Mask / Refine Edge…",
            Some("CmdOrCtrl+Alt+R"),
        )?)
        .item(&item(
            "select.rangeMask",
            "Luminosity / Hue Range Mask…",
            None,
        )?)
        .build()?;

    let effects_menu = SubmenuBuilder::new(app, "Filter")
        .item(&item("effect.describe", "Describe an Edit…", None)?)
        .item(&item("effect.stacks", "Filter Stacks…", None)?)
        .item(&item(
            "effect.repeat",
            "Repeat Last Filter",
            Some("CmdOrCtrl+F"),
        )?)
        .separator()
        .item(&item("effect.brightness", "Brightness & Contrast…", None)?)
        .item(&item("effect.exposure", "Exposure…", None)?)
        .item(&item("effect.levels", "Levels…", None)?)
        .item(&item("effect.curves", "Curves & Histogram…", None)?)
        .item(&item("effect.hueSat", "Hue & Saturation…", None)?)
        .item(&item("effect.bw", "Black & White…", None)?)
        .item(&item("effect.invert", "Invert Colors", None)?)
        .item(&item("effect.desaturate", "Desaturate", None)?)
        .separator()
        .item(&item("effect.blur", "Gaussian Blur…", None)?)
        .item(&item("effect.motionBlur", "Motion Blur…", None)?)
        .item(&item("effect.unsharp", "Unsharp Mask (Sharpen)…", None)?)
        .item(&item("effect.highPass", "High Pass…", None)?)
        .item(&item("effect.denoise", "Denoise / Median…", None)?)
        .item(&item("effect.minimum", "Minimum…", None)?)
        .item(&item("effect.maximum", "Maximum…", None)?)
        .separator()
        .item(&item("effect.dropshadow", "Drop Shadow…", None)?)
        .item(&item("effect.grain", "Film Grain / Noise…", None)?)
        .item(&item("effect.pixelate", "Pixelate / Mosaic…", None)?)
        .item(&item("effect.lut", "3D LUT Color Grade (.cube)…", None)?)
        .item(&item(
            "effect.visualPresets",
            "Visual Look Presets Strip…",
            None,
        )?)
        .item(&item(
            "effect.colorWheels",
            "3-Way Color Grading Wheels…",
            None,
        )?)
        .item(&item(
            "effect.developStudio",
            "Camera RAW & Develop Studio (HSL, Dehaze, HDR)…",
            None,
        )?)
        .item(&item(
            "effect.channelsStudio",
            "Channels, CMYK Prepress & Blend-If Studio…",
            None,
        )?)
        .item(&item(
            "effect.autoEnhance",
            "ML Auto-Enhance (Cross-Platform)",
            None,
        )?)
        .item(&item(
            "effect.superRes",
            "Super Resolution (2×/4×) & Match Color…",
            None,
        )?)
        .item(&item(
            "effect.portraitRetouch",
            "Smart Portrait & Face Landmarks Retouch…",
            None,
        )?)
        .item(&item(
            "effect.ocrText",
            "OCR De-Rasterize Text → Editable Layers",
            None,
        )?)
        .item(&item(
            "effect.explodeLayers",
            "Explode Flat Image into Layers (BG + Sky + Subject + Text)",
            None,
        )?)
        .item(&item(
            "effect.proceduralStudio",
            "Mesh Gradient & Halftone / Risograph Print Studio…",
            None,
        )?)
        .item(&item(
            "effect.textWarp",
            "Text Warp & Curved Path Type Studio…",
            None,
        )?)
        .item(&item(
            "effect.relight3d",
            "Real-Time 3D WebGL2 Relighting Rig…",
            None,
        )?)
        .item(&item(
            "effect.nodeGraph",
            "Visual Node-Graph Compositor & AI Pipeline…",
            None,
        )?)
        .item(&item(
            "effect.vectorPathfinder",
            "Bézier Vector Boolean Pathfinder & SVG Studio…",
            None,
        )?)
        .item(&item(
            "effect.smartMockup",
            "Live Smart-Object Perspective Mockup Studio…",
            None,
        )?)
        .item(&item(
            "effect.brandKit",
            "Brand Kit, Design Tokens & AI Style-Lock…",
            None,
        )?)
        .item(&item(
            "effect.creativeFx",
            "Pro Creative FX Suite & Custom Plugin Sandbox…",
            None,
        )?)
        .item(&item(
            "effect.freqSep",
            "Frequency Separation (Portrait Retouch)",
            None,
        )?)
        .item(&item("effect.face", "Face-Aware Liquify…", None)?)
        .item(&item(
            "effect.liquify",
            "Liquify Persona (WebGL2)…",
            Some("CmdOrCtrl+Shift+X"),
        )?)
        .item(&item("effect.pin", "Puppet Warp…", None)?)
        .item(&item("effect.plane", "Vanishing Point…", None)?)
        .item(&item(
            "effect.meshWarp",
            "Perspective & Bézier Mesh Warp…",
            None,
        )?)
        .item(&item(
            "effect.depthStudio",
            "3D Depth Studio (Optical Bokeh, Fog & Relighting)…",
            None,
        )?)
        .separator()
        .item(&item(
            "effect.copilot",
            "NeuralChroma Vision-LLM Art Director & Copilot…",
            Some("CmdOrCtrl+Shift+P"),
        )?)
        .item(&item(
            "effect.autoPolish",
            "Autonomous Iterative Auto-Polish Loop…",
            None,
        )?)
        .item(&item(
            "effect.variants",
            "A/B Visual Variant Contact Sheet…",
            None,
        )?)
        .item(&item(
            "effect.agentHub",
            "Agent Hub, Local MCP Server & Skills…",
            None,
        )?)
        .item(&item(
            "effect.voiceStudio",
            "Push-to-Talk Voice Studio",
            Some("CmdOrCtrl+Shift+V"),
        )?)
        .item(&item(
            "effect.provenance",
            "Edit & AI Provenance Ledger (JSON)…",
            None,
        )?)
        .separator()
        .item(&item(
            "effect.liveSketch",
            "Live AI Sketch / ControlNet Layer",
            None,
        )?)
        .item(&item("effect.inlineAi", "Inline Generative Fill…", None)?)
        .item(&item("effect.mcp", "AI & MCP Studio…", None)?)
        .item(&item("effect.assist", "Local ComfyUI Repair…", None)?)
        .build()?;

    let view_menu = SubmenuBuilder::new(app, "View")
        .item(&item("view.navigator", "Navigator", None)?)
        .item(&item("view.second", "Second View", None)?)
        .item(&item("view.reference", "Reference Image", None)?)
        .item(&item("view.samples", "Color Samplers", None)?)
        .item(&item("view.grid", "Grid, Guides & Snapping…", None)?)
        .item(&item("view.guideLock", "Lock / Unlock Guides", None)?)
        .item(&item("view.guideVisibility", "Show / Hide Guides", None)?)
        .item(&item("view.pixelGrid", "Pixel Grid", None)?)
        .item(&item(
            "view.zoomSelection",
            "Zoom to Selection or Layer",
            None,
        )?)
        .item(&item("view.lastZoom", "Previous Zoom", None)?)
        .item(&item("view.edges", "Show / Hide Selection Edges", None)?)
        .item(&item("view.fit", "Zoom to Fit", Some("CmdOrCtrl+0"))?)
        .item(&item(
            "view.actual",
            "Actual Size (100%)",
            Some("CmdOrCtrl+1"),
        )?)
        .separator()
        .item(&item(
            "view.rulers",
            "Show / Hide Rulers",
            Some("CmdOrCtrl+R"),
        )?)
        .item(&item("view.clearGuides", "Clear All Guides", None)?)
        .separator()
        .item(&item(
            "view.histogram",
            "Live RGB Histogram & Scopes",
            None,
        )?)
        .item(&item(
            "view.clipping",
            "Show Shadow / Highlight Clipping Warnings",
            None,
        )?)
        .item(&item(
            "view.gamutWarn",
            "Show CMYK Out-of-Gamut Neon Warning",
            None,
        )?)
        .item(&item("view.layerBoundary", "Show Layer Boundary", None)?)
        .item(&item(
            "view.hdrHud",
            "Toggle HDR Display EV Exposure Preview",
            None,
        )?)
        .item(&item(
            "view.splitCompare",
            "Split-Screen Before / After Wipe",
            None,
        )?)
        .item(&item(
            "view.rotateCW",
            "Rotate Canvas View +15° (⌥])",
            None,
        )?)
        .item(&item(
            "view.rotateCCW",
            "Rotate Canvas View -15° (⌥[)",
            None,
        )?)
        .item(&item(
            "view.mirror",
            "Mirror Canvas View Horizontally",
            None,
        )?)
        .item(&item(
            "view.wrapAround",
            "Seamless 3×3 Wrap-Around Tiling",
            None,
        )?)
        .item(&item("paint.define", "Define Brush & Export ABR…", None)?)
        .item(&item("paint.mixer", "Mixer Brush", None)?)
        .item(&item("paint.brushLibrary", "Brush Library…", None)?)
        .item(&item(
            "paint.radialPalette",
            "Krita Radial Brush Palette (Shift+Q)",
            None,
        )?)
        .item(&item(
            "paint.symmetryVertical",
            "Symmetry: Vertical Mirror",
            None,
        )?)
        .item(&item("paint.symmetryQuad", "Symmetry: 4-Way Quad", None)?)
        .item(&item(
            "paint.symmetryRadial8",
            "Symmetry: 8-Axis Mandala",
            None,
        )?)
        .item(&item("paint.symmetryOff", "Symmetry: Off", None)?)
        .item(&item(
            "view.resetRotation",
            "Reset View Rotation & Mirror (⌥0)",
            None,
        )?)
        .separator()
        .item(&item(
            "view.resetWorkspace",
            "Reset Workspace & Panels",
            None,
        )?)
        .item(&item(
            "view.agentMode",
            "Agent Computer-Use & Set-of-Mark Mode",
            Some("CmdOrCtrl+Shift+A"),
        )?)
        .item(&item(
            "view.toggleDensity",
            "Toggle Compact Pro Mode",
            None,
        )?)
        .item(&item("view.focus", "Toggle Focus Mode", None)?)
        .item(&item("view.backdrop", "Cycle Inspection Backdrop", None)?)
        .item(&item("view.theme", "Cycle Appearance Theme", None)?)
        .item(&item("view.locale", "Cycle Language", None)?)
        .item(&item("view.metrics", "Toggle Live Telemetry", None)?)
        .build()?;

    let help_menu = SubmenuBuilder::new(app, "Help")
        .item(&item(
            "help.manual",
            "NeuralChroma Complete Manual…",
            Some("F1"),
        )?)
        .separator()
        .item(&item(
            "help.reportBug",
            "Report a Bug / Send Feedback…",
            None,
        )?);
    #[cfg(not(feature = "workday"))]
    let help_menu = help_menu.item(&item("help.checkUpdates", "Check for Updates…", None)?);
    let help_menu = help_menu
        .item(&item("help.about", "About NeuralChroma (GNU GPLv3)", None)?)
        .item(&item(
            "help.shortcuts",
            "Keyboard Shortcuts & Accessibility",
            None,
        )?)
        .item(&item(
            "help.diagnostics",
            "Diagnostics & Engine Inventory",
            None,
        )?)
        .build()?;

    MenuBuilder::new(app)
        .items(&[
            &app_menu,
            &file_menu,
            &edit_menu,
            &image_menu,
            &layer_menu,
            &select_menu,
            &effects_menu,
            &view_menu,
            &help_menu,
        ])
        .build()
}
