# Photoshop workflows in NeuralChroma

**Mac desktop • NeuralChroma 1.7 · 37 workflows**

The most consequential gap is **what stays editable after a PSD comes back from a collaborator**. A design can look right when opened and still have lost its type, adjustments or source artwork. For a job that needs an editable Photoshop handoff, keep the original PSD, save your NeuralChroma master as XCF, and inspect an exported copy before delivery.

This guide covers the NeuralChroma desktop editor. **Available** means the named workflow can be completed here, subject to the limits in the row. **Partial** identifies a specific missing step or transfer limitation. **External** requires another application. **Out of scope** identifies Adobe-hosted services excluded from the standalone editor. Adobe links describe the corresponding Photoshop tools.

## Everyday edits in 1.7

See [What’s new in 1.7](../docs/manual/MANUAL.md#everyday) for all 30 workflows. Use **Lock Transparency** to protect a silhouette, **All Matching** to select disconnected regions with the Magic Wand and **New Retouch Layer** to clone or heal from visible artwork. Copy a pixel mask between layers or change its density and feather. Keep an XCF master for editable mask settings and check the exported copy before handoff.

## Changes in 1.6

NeuralChroma 1.6 uses the standard application identity and profile. When moving from the optional Workday preview, save any named versions you need as XCF files before opening them in NeuralChroma.

Project packages preserve source names with numbered prefixes. The manifest records the source ID and referencing layers, including group names. Use the supplied map to relink same-named files. Crop, Trim, canvas offsets, scaling, flips and quarter turns move slices with the image. Content-Aware Scale uses the bounding box of surviving pixels when it resizes the canvas. The Web Slices dialog displays only visible portions. Saving names, quality or formats preserves the original bounds and off-canvas slices. Drawing a new rectangle replaces its bounds. Undo or extend the canvas to see hidden slices again. The limit of 64 includes hidden slices.

Movie previews and MP4 exports show progress and can be canceled. Media inspection times out after 30 seconds per file. Rendering has a three-minute limit for previews and one hour for exports. Export keeps existing files intact.


### Protect the document

**File → Local Versions** saves a named XCF copy of the current revision without changing the active file. Each version takes additional disk space and persists across sessions. Browse all projects or filter by the current path. **Open copy** creates a dirty tab with no save path. Choose a destination when saving it. Keep independent backups for disk loss.

Crash recovery also checks for dirty tabs when the window loses focus or goes into the background. It retains the periodic check and skips active strokes and interactive previews. A completed checkpoint at the current revision shows **Backed up**. Opening or saving a named version is independent of crash recovery.

PSD and PSB import now reads the source once for the layer and composite decoders. Uncompressed 8- and 16-bit composite planes can be read directly from that buffer. The merged preview decoder now supports ZIP with prediction. Very large files still need enough memory for the original file and decoded data.

### Edit a layer

- Choose **Filter → Describe an Edit** on a color layer. Enter “Lift shadows 20%, reduce highlights 15%, then sharpen 45%”. Review, reorder and adjust the steps. They apply as editable filters in one undo group. This offline command recognizes a limited list of phrases and rejects unrecognized steps. Use Filter Stacks to reuse the result.
- Make a selection and choose **Select and Mask** from the selection toolbar. Choose the selection or local subject detection as the starting mask. Preview the cutout on red, black, white or a checkerboard. The default output is a duplicate with its own mask. Hide the original underneath to inspect transparency. The alternate output replaces the layer’s pixel mask. Edge color cleanup changes pixels and is available for 8-bit layers.
- In **View → Brush Library**, star a tip, filter favorites and try pressure on the scratchpad. The demo simulates pressure. The drawing engine applies scatter, jitter and texture on the canvas.
- In **Typography**, favorite typefaces, choose a substitute for a reported missing face and try paragraph or headline presets. Check the actual text and line breaks before delivery.

### Arrange the editor

Open the workspace menu and expand **My workspaces** to save a layout. Up to 20 named layouts can remember the tool, panel visibility, inspector width, split, interface density and selected panel. Press **? → Customize** to remap eligible shortcuts. Use **? → Quick Commands** to assign nine commands to Ctrl+Shift and the number row. A binding follows command availability and leaves text entry alone.

### Collect and move artwork

**File → Asset Library & Project Package** remembers up to 256 local image paths for use across documents. Place artwork as linked layers. Check broken references and relink a layer or shared Smart Object. Choose which original files to collect before packaging. The new folder contains Artwork.xcf, project.json, Read me.txt and any selected files under Links. Font names are listed for installation separately. The XCF retains the original paths. After moving the folder, relink from Links as needed. Review paths and contents before sharing a project.

### Verification scope

The native recovery rehearsal terminated the worker and confirmed that its recovery file survived without modifying the original. A generated 3840 × 2160 XCF retained 101 layers and an identical 512 × 512 sample after reopening. A six-filter edit passed undo, redo and detached XCF reopen. Separate tests checked negative layer offsets, ZIP prediction, PSD/PSB metadata, package contents and stale revision handling. In an isolated WebKit profile the production interface bound Ctrl+Shift+1 and opened New Document. These checks do not cover every document, a physical tablet or an extended editing session.

## Try the six earlier batches

Open **Solstice Web.xcf** from the sample projects folder. Choose File → Web Slices to compare three file formats or export the saved crops. In Paths, edit **Solar disc** to reshape the vector mask or **Title arc** to move the lettering. The two captions share the **Folio** character style. Change the size of one, then choose **Layer → Character & Paragraph Styles** and redefine Folio to update the other. Switch between Golden hour and Blue hour in Comps. **File → Export Layer Comps** writes each selection into a new file without changing the current view.

| Batch | Where to start | What to keep in mind |
| --- | --- | --- |
| Design | Paths panel, Layer → Character & Paragraph Styles, Filter → Filter Stacks, File → Export Layer Comps | Presets stay on this Mac. XCF keeps links and comp definitions. |
| Painting | View → Define Brush & Export ABR or Brush Library → Define / export, View → Mixer Brush | The combined tip can be saved to the library or exported as one ABR v2 stamp. |
| Transformations | Filter → Puppet Warp, Vanishing Point or Face-Aware Liquify, Layer → Auto-Align Layers | Start with an unlocked pixel layer. Perspective paint creates its own layer. Duplicate a layer first to keep an independent copy of its original pixels. |
| Typography | Layer → Type on Path and New Artboard Group | Select generated lettering and run Type on Path again to edit it. Drag art into the clipped artboard group. |
| Color and print | Image → Color Separations & Spot Channels, Layer → New Adjustment Layer | Click a plate to paint it. Choose Done, reopen the dialog and recompose the set. Select an existing color adjustment to change its settings with the same command. |
| Compatibility | Layer → Smart Objects → Linked Smart Object or Smart Object Perspective | Refresh a linked file explicitly. Editing and saving the cached contents embeds a copy. PSD embeds the latest cached source. |

## What survived a Photoshop save

Photoshop 28.1 opened and resaved four process-color examples on this Mac. It recognized CMYK and Lab at both 8 and 16 bits per channel, including a Copper spot channel. NeuralChroma recovered the plate names and spot metadata. On these uniform swatches the sampled process values differed by at most three units on a scale of 65,535.

A separate title came back with editable red bold text on “across” and italic underlined text on “sea”. A mask with a rectangular cutout came back with both contours and its subtraction operation. These checks cover the data structures and sample values. Confirm the rendered appearance, fonts and separations for the actual job.

On this Mac, Photoshop 28.1 opened the generated 8-bit PSD and 16-bit PSB as a text layer, two Smart Objects and a pixel layer. Photoshop changed the title to **Edited in Photoshop** and saved each document as PSD. NeuralChroma read back the new text and both objects from each copy.

Other returned PSDs retained a gradient in an artboard, a solid fill with a vector contour and a named spot channel, and 32-bit layers in an HDR document. In the effects example, the reader found 14 adjustments, 14 Smart Filters and style data on the object. The test checks editable structures. For color-critical or type-heavy work, compare the actual rendering in both applications. These are small generated documents. Customer files, commercial brush libraries and production-scale PSBs still need separate testing.

## Where an external step is needed

- Use **File → Photoshop Handoff** on macOS if a job requires a plug-in installed in Photoshop. Save the file in Photoshop, then open the returned copy in NeuralChroma. The two documents do not sync.
- Use **Export plates PSD** for a flat CMYK or Lab file. The working layer stack still blends in RGB. Use calibrated prepress software for final overprint and press checks.
- Keep an XCF master for editable warp pins, path lettering, character styles, comps and live brushes. Check compatibility notes in Export for items rendered to pixels.
- **File → Video Timeline** needs local FFmpeg and ffprobe. Keep source clips and audio in their original locations. Timeline settings stay on this Mac.

## Files, compositing and handoff

| Workflow | Status | What works today and where the workflow breaks |
| --- | --- | --- |
| Layered PSD and PSB | Partial | Exchange groups, masks, clipping, common blend data, horizontal type with supported inline formats, embedded Smart Objects, solid and gradient fills, compound vector contours and supported artboards. Complex type, other shapes and unknown effects may use cached pixels or be omitted. Some files open as a composite. [File formats](https://helpx.adobe.com/photoshop/desktop/save-and-export/export-files-to-different-formats/image-file-formats-supported-in-photoshop.html) |
| High-bit-depth interchange | Partial | Read and write layered 8-, 16- and 32-bit files. Floating-point RGB and grayscale pixel layers can keep negative and above-white samples. Masks and previews have lower precision. Confirm the document profile and check HDR effects separately. [Photoshop color modes](https://helpx.adobe.com/photoshop/desktop/adjust-color/choose-colors/color-modes-in-photoshop.html) |
| Embedded and shared Smart Objects | Partial | Convert layers, make shared or independent copies, replace contents and manually refresh a linked XCF, PNG, JPEG, WebP or TIFF. Native Smart Objects can store up to 128 MiB per cached XCF source, including linked files. Identical sources share one document cache until their contents diverge. Workday reads older layer-based caches. Use the current build to reopen newly saved Smart Object contents. Embed cached contents converts every shared instance even when the linked file is offline. Native instances support rotation and four-corner perspective within their bounds. PSD/PSB supports embedded PSD, PSB, PNG and JPEG up to 32 MiB per source. Arbitrary meshes and external Photoshop file links do not round-trip. [Smart Objects](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/smart-objects/smart-objects-overview-and-benefits.html) |
| Smart Filters | Partial | Save local stacks of up to 32 filters and add them in one undo step. Copy a stack from another layer and optionally scale its filter mask to the destination. Mask, reorder, blend or hide filters. PSD/PSB support includes Gaussian Blur, Motion Blur, Unsharp Mask, Median, High Pass, Invert, Minimum, Maximum, Mosaic, Levels, Curves, Brightness/Contrast, Posterize and single-cutoff Threshold. Custom percentiles become Median. Mosaic cells become square. [Smart Filters](https://helpx.adobe.com/photoshop/desktop/effects-filters/smart-filters/apply-and-manage-smart-filters.html) |
| Adjustment layers | Partial | Fifteen types use the live composite below and a mask. Channel Mixer has three output rows and constants. Selective Color has nine ranges and relative or absolute corrections. Both read and write PSD adjustment blocks. Their rendering can differ from Photoshop. White Balance is XCF-only. Gradient Map uses two colors. [Adjustment options](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/adjustment-layers-options.html) |
| Fill layers | Available | Layer → New Fill Layer provides editable solid colors, linear and radial gradients, and patterns. XCF saves the recipe. PSD/PSB can preserve solid and supported gradient fills. Pattern fills use rendered pixels. [Fill layers](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/color-adjustment-fill-layers/create-fill-layers.html) |
| Styles and Blend If | Partial | Eight effects support copy and paste, local presets and editable PSD settings. Blend If stores independent split endpoints for Gray, Red, Green and Blue on This Layer and Underlying Layer. Repeated instances of an effect are unsupported. [Blending](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/apply-layer-effects/use-advanced-blending-options.html) · [Layer styles](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/apply-layer-effects/layer-style-effects-and-options-overview.html) |
| Layer Comps | Available | Capture named combinations of visibility, offsets, opacity, blend settings and mask enablement. Export selected comps as PNG, JPEG, WebP or TIFF into unused numbered files. Export stops at a name collision. XCF stores the comps. PSD/PSB carries only the current arrangement. [Layer Comps](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/create-layer-compositions/create-and-manage-layer-comps.html) |

## Selections, masks and channels

| Workflow | Status | What works today and where the workflow breaks |
| --- | --- | --- |
| Save and Load Selection | Available | Save a selection in a named alpha channel and combine it with another using Replace, Add, Subtract or Intersect. Load can invert the source. XCF and PSD/PSB retain named masks. [Saved selections](https://helpx.adobe.com/photoshop/desktop/create-masks/layer-masks/save-and-load-selections.html) |
| Quick Mask | Available | Q toggles a red overlay or grayscale view. Paint with the brush, pencil or eraser. X swaps black and white. Shift+Q opens the radial palette. [Quick Mask](https://helpx.adobe.com/photoshop/desktop/create-masks/layer-masks/create-a-temporary-quick-mask.html) |
| Object Selection and Quick Selection | Available | Shift+W cycles the wand tools. Brush over visible pixels to grow a region. Hover to preview Apple Vision instances, then click or box a subject. Without an instance, the tool estimates the foreground from contrast with the border. [Object Selection](https://helpx.adobe.com/photoshop/using/tool-techniques/object-selection-tool.html) · [Selection tools](https://helpx.adobe.com/photoshop/desktop/make-selections/get-started-selections/selection-tools-overview.html) |
| Magnetic Lasso | Available | Trace a freehand boundary with adjustable snap width. Release to close the selection. The tool uses a preview up to 2048 pixels on the longest edge. [Magnetic Lasso](https://helpx.adobe.com/photoshop/desktop/make-selections/freehand-selections/snap-to-image-edges-using-magnetic-lasso-tool.html) |
| Hair and fur refinement | Available | Refine Edge Brush estimates fractional coverage inside a stroke. Refine Hair processes the entire selection boundary. Both use local foreground and background colors and work best with a contrasting background. [Hair selections](https://helpx.adobe.com/photoshop/desktop/make-selections/automatic-color-based-selections/make-improved-hair-selections.html) |
| Live vector masks | Partial | Combine up to 16 linked closed contours by adding, subtracting or intersecting in Paths. Add group mask keeps the layer’s own mask intact. XCF retains path links. Supported PSD contours retain geometry and operations. Check nested masks and edge rendering on return. [Vector masks](https://helpx.adobe.com/photoshop/desktop/create-masks/layer-masks/mask-layers-with-vector-masks.html) |
| Channel editing and Calculations | Available | Apply Image blends onto pixels, masks or alpha channels. Calculations combines two single-channel sources into a selection or saved alpha channel. Both support other open documents of the same dimensions. For direct component edits, select Brush or Pencil on an RGB pixel layer, choose Red, Green or Blue in the options bar, and paint with white or black. The other channels and transparency stay fixed. Choose RGB to resume normal painting. [Channels](https://helpx.adobe.com/photoshop/desktop/adjust-color/hdr-and-channel-manipulation/channels-in-photoshop.html) · [Calculations](https://helpx.adobe.com/photoshop/desktop/adjust-color/hdr-and-channel-manipulation/blend-channels-using-calculations.html) |

## Painting, retouching and transforms

| Workflow | Status | What works today and where the workflow breaks |
| --- | --- | --- |
| Photoshop brush packs | Partial | Import sampled and supported computed tips. Adjust spacing, angle, roundness, scatter, jitter, texture and a moving second tip. Save independent size and opacity pressure responses, plus tilt for angle and size. Commercial presets, bristles and arbitrary Adobe dynamics may differ. ABR export contains a sampled stamp. [Texture and dual tips](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/textured-and-dual-brush-settings.html) |
| Create and share brushes | Partial | Define a tip from the canvas or selection. Combine it with grain or another tip. Save dynamic settings in the local library. ABR v2 exports a single combined sampled tip with spacing and name. [Create a brush from an image](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/brushes-presets/create-brush-tip-image.html) |
| Mixer Brush | Partial | Wet controls pickup and Paint mix adds foreground color. The load distance controls how fast paint runs out along a stroke. Set it to zero for continuous paint. A multi-color reservoir carried between strokes remains unsupported. [Mixer Brush](https://helpx.adobe.com/photoshop/desktop/apply-painting-techniques/create-fill-with-patterns/paint-with-mixer-brush.html) |
| History Brush and snapshots | Available | Save named, layered snapshots in History. Brush from the matching layer or merged image with Y, restore the active layer’s pixels or open the snapshot as a new document. Snapshots last until the document closes. [History panel](https://helpx.adobe.com/photoshop/desktop/get-started/set-up-toolbars-panels/history-panel-overview.html) · [History Brush](https://helpx.adobe.com/photoshop/desktop/get-started/set-up-toolbars-panels/paint-image-states.html) |
| Patch and Content-Aware Move | Available | Use Edit or the Healing Brush options. Drag a selected defect onto clean texture and adjust tone matching, or move the selected subject and let offline repair fill its former position. Both work on one pixel layer. [Patch](https://helpx.adobe.com/photoshop/using/tool-techniques/patch-tool.html) · [Content-Aware Move](https://helpx.adobe.com/photoshop/desktop/repair-retouch/remove-objects-fill-space/use-the-content-aware-move-tool.html) |
| Content-Aware Scale | Available | Resize a pixel layer and its mask using seam carving. Protect an active selection or saved alpha channel. A full-canvas layer can resize the canvas too. Protection is a preference when the requested size leaves too little background. [Protected scaling](https://helpx.adobe.com/uk/photoshop/desktop/crop-resize-transform/resize-adjust-resolution/specify-content-to-protect-when-scaling.html) |
| Puppet Warp | Partial | Place and rotate pins on a triangular mesh and adjust stiffness. Reopen a warped copy in XCF to change its pins. Keep its original source layer. Bounds remain fixed and there is no pin-depth ordering. [Puppet Warp](https://helpx.adobe.com/ca/photoshop/desktop/effects-filters/artistic-stylize-filters/distort-specific-image-areas-with-puppet-warp.html) |
| Vanishing Point | Partial | Define up to 12 connected four-corner planes. Paint, Option-click a clone source or place a decal from a file or image clipboard. Commit to a new pixel layer. The result does not carry Photoshop’s editable perspective grid. [Vanishing Point](https://helpx.adobe.com/photoshop/desktop/effects-filters/artistic-stylize-filters/vanishing-point-in-photoshop.html) |
| Face-Aware Liquify | Partial | Apple Vision locates faces locally on Mac. Select a face to adjust the eyes independently, nose, lips, smile, forehead and jaw. Detection depends on the pose. Check the preview before applying. [Face-Aware Liquify](https://helpx.adobe.com/ro/photoshop/how-to/face-aware-liquify-sensei.html) |

## Photography, print and design

| Workflow | Status | What works today and where the workflow breaks |
| --- | --- | --- |
| Camera Raw and Lightroom handoff | Partial | Develop Studio combines global tone, HSL, gradient and color controls with up to eight local radial or linear masks. Save mask presets locally. Mapped XMP fields are supported. Adobe process versions, profiles and AI masks do not transfer exactly. [Camera Raw masking](https://helpx.adobe.com/camera-raw/desktop/edit-and-enhance-images/masking-and-local-adjustments/masking.html) |
| Auto-Align Layers | Partial | Register the active layer against a reference by translation, rotation and scale, or perspective. Check the preview and keep the original when applying the aligned copy. Low-detail photos can lack reliable matches. Lens correction and stack-wide registration remain open. [Auto-Align Layers](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/create-layer-compositions/align-image-layers.html) |
| CMYK and Lab documents | Partial | Separate the visible artwork or open a compatible process PSD to edit channel plates. Recompose an RGB preview or export a flat 8- or 16-bit CMYK or Lab PSD directly from the plates. Ordinary layered exports and layer blending remain RGB. Use an appropriate CMYK proof profile for separation. [Color modes](https://helpx.adobe.com/photoshop/desktop/adjust-color/choose-colors/color-modes-in-photoshop.html) |
| Spot inks | Partial | Create named ink plates from a selection or start blank. Proof spot inks makes a tint preview using solidity. Show excess ink flags total CMYK coverage above the chosen limit. Both create undoable layers. Check actual overprinting and press limits in calibrated prepress software. [Spot channels](https://helpx.adobe.com/photoshop/desktop/adjust-color/color-effects-techniques/work-with-spot-color-channels.html) |
| Character and paragraph styles | Partial | Select words in Typography to change font, size, color, bold, italic, underline or strikeout. Up to 256 ranges can remain editable in XCF. Basic mixed character formatting transfers through PSD. Named styles link to whole layers in XCF. Applying a whole-layer style may replace local formatting. [Paragraph styles](https://helpx.adobe.com/photoshop/desktop/text-typography/characters-glyphs/create-and-manage-paragraph-styles.html) |
| Live type on paths | Partial | Use one path with an editable text recipe for font, size, tracking, kerning, ligatures, color and baseline. Moving its anchors updates the lettering. Rasterize to paint directly. PSD exports rendered pixels. [Type layers](https://helpx.adobe.com/photoshop/desktop/text-typography/type-layers-creation/type-layers-in-photoshop.html) |
| Artboards | Partial | Layer → New Artboard Group creates a clipped group. Export a top-level artboard separately to exclude overlays from adjacent groups. Loose frames use the visible composite. PSD/PSB can preserve supported artboard bounds and group contents. [Artboards](https://helpx.adobe.com/photoshop/desktop/create-manage-layers/get-started-layers/use-artboards-to-lay-out-designs.html) |
| Save for Web and slices | Partial | File → Web Slices stores up to 64 named rectangular regions in XCF. Compare encoded PNG, JPEG and WebP sizes for a slice up to 4 MP. Set quality and format per slice, then export one or all. Indexed PNG and GIF use their separate export tools. [Slices](https://helpx.adobe.com/photoshop/desktop/save-and-export/save-files/slices-overview.html) |

## Automation, collaboration and motion

| Workflow | Status | What works today and where the workflow breaks |
| --- | --- | --- |
| Photoshop Actions | Partial | Import supported ATN steps with a report of omissions. Includes common filters, selection expansion, contraction, feather, border, smooth, select all, deselect, reselect and pixel crops. Review arguments before batching. Interactive dialogs, unknown descriptors and third-party steps can be skipped. [Actions panel](https://helpx.adobe.com/photoshop/desktop/automate-tasks/automation-settings-and-presets/use-the-actions-panel.html) |
| Photoshop plug-ins | External | Run UXP, JSX and 8BF tools in Photoshop using File → Photoshop Handoff on Mac. NeuralChroma’s own Creative FX tools can review, select, install and share up to 64 local pixel kernels or action pipelines per .ncpack.json file. Existing plug-ins are protected from replacement. [Photoshop plug-ins](https://helpx.adobe.com/photoshop/desktop/app-integrations/supported-plugins-and-extensions.html) |
| Creative Cloud Libraries and review | Out of scope | Local brand kits, linked assets and saved copies work independently. Adobe sign-in, Libraries sync, cloud co-editing and hosted review stay outside this project. [Library assets](https://helpx.adobe.com/photoshop/desktop/create-open-import-images/import-files/use-library-linked-assets-in-photoshop.html) · [Review and editing](https://helpx.adobe.com/sk/photoshop/desktop/share-and-collaborate/collaborate-and-edit/share-files-for-review-and-editing.html) |
| Generative editing | Partial | Inline Generative Fill, expansion and local repair are available through the editor's own workflows and configured providers. Photoshop generative layer metadata, prompts and variant history are not preserved as an editable Adobe session. [Generative editing](https://helpx.adobe.com/photoshop/desktop/create-open-import-images/create-images/edit-images-with-prompt-to-edit.html) |
| Video timeline | Partial | File → Video Timeline supports a playhead, splitting and duplicating audio and video, trims, crossfades, timed audio, levels, fades and undo/redo. Up to 24 clips and ten minutes, with a 30-second preview and MP4 output. Timeline data stays on this Mac. Photoshop timeline interchange is unsupported. [Video and audio timeline](https://helpx.adobe.com/photoshop/desktop/add-video-and-animation/organize-and-manage-video-groups/edit-video-clips-and-audio-in-the-timeline.html) |

## What is already covered

The current Mac build includes configurable indexed color and dithering, an editable palette, PNG-8 previews, image data on the system clipboard, Paste Special, Duplicate, Trim, Revert, cross-document layer copying, style copy and paste, Repeat Last Filter, Quick Export, Reselect and Transform Selection. These are existing capabilities. The gaps above concern the specific additional behaviors described in each row.

## Brush compatibility and test scope

Use **File → Import Photoshop Brushes (.abr)…** to add a pack, then **View → Brush Library** to search, edit or switch tips. Select **Save and use** to remember the tip, settings and active preset on this Mac. Shift+Q opens the radial palette. Try the eight original tips in [NeuralChroma Inks](fixtures/NeuralChroma%20Inks.abr).

The reader handles legacy v1/v2 samples and computed brushes, plus compatible modern sample and descriptor blocks. Existing limits include 128 MiB per file, 1,024 presets per import, source dimensions up to 4,096 pixels per side and a 96 MiB decode budget. Large packs can import only a subset. The paint mask is stored up to 1,024 pixels on its long side. The library size control goes up to 1,000 px. Pressure and jitter use the native paint engine, so strokes may differ from Photoshop. [ABR descriptor field reference](https://github.com/Agamnentzar/ag-psd/blob/master/src/abr.ts)

Verification used generated ABR fixtures, a native import-to-pixel and undo test, brush and eraser pixel checks, simulated pressure and tilt, and separate-process Mac WebKit persistence checks. Commercial packs and a physical tablet remain unverified. The Studio build also passed sampled ABR export and reimport through its own reader, native path and type edits, undo and XCF reopen, channel recomposition and layered PSD/PSB checks. Real Photoshop file checks are listed above. Live portrait deformation and physical stylus behavior have not been verified.

## File-format references and checks

The PSD additions use the [Adobe file format specification](https://www.adobe.com/devnet-apps/photoshop/fileformatashtml/) and were cross-checked against the [ag-psd adjustment handlers](https://github.com/Agamnentzar/ag-psd/blob/master/src/additionalInfo.ts). The tests verify NeuralChroma’s own interchange. Compare a delivery copy in the recipient’s editor before relying on exact rendering.

- [Native regression cases](tests/test_v121_regressions.py) · [Transform and brush tests](desktop/src/__tests__/productionTools.test.tsx)
- [Path and style links](adapter/gimp_next_design.inc) · [Editable lettering and boards](adapter/gimp_next_layout.inc) · [Plate editing](adapter/gimp_next_print.inc) · [Color adjustments](adapter/gimp_next_color_mix.inc)
- [PSD adjustments](desktop/src-tauri/src/psd_adjust.rs) · [Placed files](desktop/src-tauri/src/psd_placed.rs) · [Smart Filters](desktop/src-tauri/src/psd_effects.rs)

The [Photoshop return fixtures](fixtures/photoshop-returned/README.md) document how to repeat the saved-file checks. They run during the native integration tests without the Photoshop application.

## Evidence in this checkout

- [Local versions and project packaging](desktop/src-tauri/src/project.rs) · [Asset library](desktop/src/components/ProjectTools.tsx) · [Local edit vocabulary](desktop/src/utils/localEdits.ts) · [Workday interface checks](desktop/src/__tests__/workdayTools.test.tsx)
- [Select and Mask](desktop/src/components/SelectAndMaskDialog.tsx) · [Brush scratchpad](desktop/src/utils/tipPreview.ts) · [Typography](desktop/src/utils/typePresets.ts) · [Layouts](desktop/src/components/SavedLayouts.tsx) · [Shortcuts](desktop/src/utils/quickKeys.ts)

- [Process PSD export](desktop/src-tauri/src/press.rs) · [Print previews](adapter/gimp_next_print.inc) · [Mixed text](adapter/gimp_next_inline.inc) · [PSD paths](desktop/src-tauri/src/psd_paths.rs)
- [Pen controls](desktop/src/components/BrushLibraryDialog.tsx) · [Local Develop masks](desktop/src/utils/developMasks.ts) · [Perspective stamps](desktop/src/utils/perspectiveStamp.ts) · [Timeline edits](desktop/src/utils/timelineCuts.ts) · [Plug-in packs](desktop/src-tauri/src/plugin_pack.rs)

- [Slice and board export](adapter/gimp_next_regions.inc) · [Mac handoff](desktop/src-tauri/src/delivery.rs) · [Video and audio rendering](desktop/src-tauri/src/movie.rs)
- [Registration](desktop/src/utils/registerLayers.ts) · [Transforms](desktop/src/utils/layerTransforms.ts) · [Vector interchange](desktop/src-tauri/src/psd_paths.rs) · [Text interchange](desktop/src-tauri/src/psd_type.rs)

- [Desktop menus](desktop/src-tauri/src/studio_menu.rs) · [File writer](desktop/src-tauri/src/lib.rs) · [PSD and PSB decoder](desktop/src-tauri/src/formats.rs) · [Adobe asset import](desktop/src-tauri/src/adobe_assets.rs)
- [Editor actions](desktop/src/App.tsx) · [Worker commands](adapter/gimp_next_worker.c) · [Native paint engine](adapter/gimp_next_session.c) · [Brush Library](desktop/src/components/BrushLibraryDialog.tsx)
- [Channel and Blend If controls](desktop/src/components/ChannelsStudioDialog.tsx) · [Select and Mask](desktop/src/components/SelectAndMaskDialog.tsx) · [Layer styles](desktop/src/components/LayerStylesDialog.tsx) · [Develop Studio](desktop/src/components/DevelopStudioDialog.tsx)
- [Artboards](desktop/src/components/ArtboardsDialog.tsx) · [Animation](desktop/src/components/AnimationStudioDialog.tsx) · [Adobe imports and actions](desktop/src/components/AdobeEcosystemDialog.tsx) · [Editor manual index](desktop/src/data/manualIndex.ts)
