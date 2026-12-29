import type { EverydayTopic } from "./manualTypes";

// Each topic lives in its subject chapter. The 1.7 tour and A–Z index link to it.
export const EVERYDAY_TOPICS: EverydayTopic[] = [
  {
    id: "save-as-and-save-copy", chapterId: "welcome-and-architecture", group: "everyday-files",
    title: "Save As and Save Copy",
    summary: "Save As switches the active project to a new XCF. Save Copy leaves you editing the original.",
    menuPath: "File → Save As… · File → Save Copy…", shortcut: "⇧⌘S · ⌥⇧⌘S",
    keywords: ["save as", "save copy", "duplicate file", "variant", "save a copy", "Ctrl Shift S"],
    paragraphs: [
      "To make a client variant, choose Save As, enter a different name and check the tab before continuing. The next Save writes to the variant. Choose Save Copy instead to make a backup while you work on the master.",
      "On Windows and Linux, use Ctrl+Shift+S for Save As and Ctrl+Alt+Shift+S for Save Copy. A protected project keeps its conversion safeguards. Save embedded Smart Object contents back to their parent before making a separate version of the project."
    ]
  },

  {
    id: "open-recent", chapterId: "welcome-and-architecture", group: "everyday-files",
    title: "Open Recent",
    summary: "Reopen a file while keeping the current project open, or jump to its tab if it is already open.",
    menuPath: "File → Open Recent…",
    keywords: ["recents", "recent files", "missing file", "Finder", "JP2", "ICO", "TGA"],
    paragraphs: [
      "Choose a name from the list or search for it in the command palette. If the file moved, locate it at its new path. Remove a single entry or use Clear Recent to clear the list. Both actions leave the files on disk.",
      "On a Mac you can also Control-click an image in Finder and choose Open With → NeuralChroma. Reopening the file uses the same import route, including for JP2, ICO and TGA images."
    ]
  },
  {
    id: "new-document-presets", chapterId: "welcome-and-architecture", group: "everyday-files",
    title: "New Document presets",
    summary: "Save the starting settings for a recurring job, such as a product image or print layout.",
    menuPath: "File → New Document → My presets", shortcut: "⌘N",
    keywords: ["my presets", "template", "custom size", "resolution", "precision"],
    paragraphs: [
      "Set the units, width, height, resolution, precision, color space and background. Expand My presets, enter a name and save it. Choose the name the next time you create a document.",
      "Select a saved preset to update or delete it. Presets stay on this device and store document settings only. To reuse artwork, open a master XCF and choose Save As."
    ]
  },
  {
    id: "close-all-tabs", chapterId: "welcome-and-architecture", group: "everyday-files",
    title: "Close All and Close Other Tabs",
    summary: "Review several projects at once and choose which to save, discard or keep open.",
    menuPath: "File → Close All… · File → Close Other Tabs…",
    keywords: ["close documents", "discard changes", "Smart Object", "unsaved tabs", "recover"],
    paragraphs: [
      "Right-click a tab and choose Close Other Tabs to keep it and any parent projects it needs. In the review, check each modified document before choosing Continue. Discard changes removes that tab’s recovery copy.",
      "Close All saves nested Smart Object contents first, then saves the parent projects they changed. Save or keep a parent if you save its contents. Canceling a save keeps all tabs open. Earlier saves still stand. If another edit arrives during review, check the remaining tabs again."
    ]
  },
  {
    id: "export-again", chapterId: "export-batch-artboards-and-print", group: "everyday-files",
    title: "Export Again",
    summary: "Repeat the last successful export for the active tab after a revision.",
    menuPath: "File → Export Again…",
    keywords: ["repeat export", "overwrite", "re-export", "replace file"],
    paragraphs: [
      "Export an image once to establish its format, settings and destination. After editing, choose Export Again and check the proposed path. Choose Replace file to update that deliverable, or Choose another file to keep both versions.",
      "Each tab remembers its own export. If the destination is an open source file, choose a different path. Save your XCF separately to keep the editable layers."
    ]
  },
  {
    id: "export-selected-layers", chapterId: "export-batch-artboards-and-print", group: "everyday-files",
    title: "Export Selected Layers",
    summary: "Write a transparent PNG for each selected layer or group in a new Layers folder.",
    menuPath: "File → Export Selected Layers…",
    keywords: ["batch export", "PNG bounds", "sprites", "layer bounds", "canvas bounds", "assets"],
    paragraphs: [
      "Select rows in Layers, right-click and choose Export Selected Layers. For PNG bounds, choose Layer to use each layer’s dimensions or Canvas to preserve each object’s position on an equally sized background.",
      "Check the proposed names and choose a destination folder. The export uses 1× scale and creates a fresh subfolder for each run. A selected group includes its children, so selecting them too does not produce duplicate files."
    ]
  },
  {
    id: "crop-ratios", chapterId: "selection-and-direct-transform", group: "everyday-retouch",
    title: "Crop ratios and portrait swap",
    summary: "Constrain a crop to the original proportions, a preset or a custom width and height ratio.",
    menuPath: "Crop → Aspect ratio", shortcut: "C",
    keywords: ["aspect ratio", "portrait", "landscape", "4:5", "9:16", "custom crop", "swap", "Image Size", "resize warning"],
    paragraphs: [
      "Choose Original to keep the photograph’s proportions or Custom to enter a pair of values. For a portrait, enter 4 and 5. Use ⇄ to switch to 5 by 4 without retyping. Drag the crop to frame the subject, then apply it.",
      "The ratio controls shape. Use Image Size after cropping if the finished file also needs exact pixel dimensions.",
      "Image Size warns when a layer would shrink to zero pixels or a growing layer would need more than 128 MiB, including pixels outside the canvas. Choose a different size or check Resize anyway to continue. Save a copy first if you need to keep tiny layers."
    ]
  },
  {
    id: "straighten", chapterId: "selection-and-direct-transform", group: "everyday-retouch",
    title: "Straighten a horizon",
    summary: "Use a horizontal or vertical edge in the photograph to measure the rotation.",
    menuPath: "Image → Straighten… · Crop → Straighten",
    keywords: ["level", "tilt", "angle", "rotation", "horizon", "vertical"],
    paragraphs: [
      "Drag a line along a horizon, door frame or other edge that should be level or upright. Fine-tune the angle and choose Straighten. The canvas keeps its dimensions and clips rotated edges. Inspect the corners before cropping.",
      "Use unlocked raster artwork. If text, linked artwork or other editable layers prevent rotation, keep your master and work on a flattened copy."
    ]
  },
  {
    id: "new-retouch-layer", chapterId: "painting-and-retouching", group: "everyday-retouch",
    title: "Clone and Heal on a new retouch layer",
    summary: "Sample visible artwork and put the repair on a separate transparent layer.",
    menuPath: "Clone or Heal → New Retouch Layer", shortcut: "S · J",
    keywords: ["clone stamp", "healing", "sample merged", "sample all layers", "all visible", "blank layer", "current layer"],
    paragraphs: [
      "Choose Clone (S) or Heal (J) and click New Retouch Layer. This creates a blank layer and selects All Visible. Option-click a clean source area (Alt-click on Windows or Linux), then paint over the distraction. Toggle the retouch layer’s eye to compare.",
      "All Visible includes visible color adjustments. Hide a grade first if you want to sample ungraded pixels. Choose Current Layer to restrict the source to the active layer."
    ]
  },
  {
    id: "average-eyedropper", chapterId: "painting-and-retouching", group: "everyday-retouch",
    title: "Eyedropper sample area",
    summary: "Average a patch of color to avoid picking a single grain or compression artifact.",
    menuPath: "Eyedropper → Sample area", shortcut: "I",
    keywords: ["average color", "average sample", "point sample", "color picker", "3×3", "5×5", "11×11"],
    paragraphs: [
      "Choose a single pixel for pixel art or an exact swatch. Try 3 × 3, 5 × 5 or 11 × 11 on a noisy photograph, then click to sample. Keep the patch inside one material so the average does not pull in a neighboring color."
    ]
  },
  {
    id: "bucket-close-gap", chapterId: "painting-and-retouching", group: "everyday-retouch",
    title: "Bucket fill with Close Gap and Grow",
    summary: "Fill enclosed line art even when small breaks interrupt the outline.",
    menuPath: "Bucket → Close Gap · Grow", shortcut: "G",
    keywords: ["paint bucket", "gap closing", "line art", "fill leaks", "sample merged", "expand fill"],
    paragraphs: [
      "Put a color layer under the ink and sample the merged image. Click well inside the intended region. If color escapes through a narrow break, undo, raise Close Gap a little and fill again.",
      "Increase Grow to tuck the fill under the ink and remove a pale fringe. Check tight corners at high zoom. Set both values to zero for ordinary bucket filling."
    ]
  },
  {
    id: "temporary-eraser", chapterId: "painting-and-retouching", group: "everyday-retouch",
    title: "Temporary Eraser",
    summary: "Hold E for a quick correction, or tap it to keep the Eraser active.",
    shortcut: "Hold E", keywords: ["spring loaded", "temporary tool", "erase", "brush", "hold key"],
    paragraphs: [
      "While painting, hold E, erase the stray mark and release E to return to the previous tool. If you release the key during a stroke, the tool switches back when the stroke ends."
    ]
  },
  {
    id: "color-samplers", chapterId: "interface-and-workspaces", group: "everyday-retouch",
    title: "Color Samplers",
    summary: "Pin up to eight readings and compare them before and after a color correction.",
    menuPath: "View → Color Samplers", shortcut: "Eyedropper · Shift-click",
    keywords: ["color sampler", "pin points", "color readings", "sRGB", "RGBA", "info panel"],
    paragraphs: [
      "With the Eyedropper active, Shift-click a highlight, a midtone and a shadow. Open Color Samplers to compare each point’s initial and current composite sRGB values and see the current document RGBA values.",
      "Remove individual points or choose Clear points. Points belong to the open tab and stay out of exported images."
    ]
  },
  {
    id: "reference-image", chapterId: "interface-and-workspaces", group: "everyday-retouch",
    title: "Reference Image",
    summary: "Keep a second image beside the canvas and sample colors from it.",
    menuPath: "View → Reference Image", keywords: ["photo reference", "color reference", "swatch", "pick color"],
    paragraphs: [
      "Load a reference, zoom to the area you need and click a color to sample it. The reference stays separate from your layers. Its displayed size is limited to 4096 pixels on the longest side.",
      "The reference shares a panel with Navigator, Second View and Color Samplers. Closing it releases the loaded reference."
    ]
  },

  {
    id: "layer-alpha-position-locks", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Lock Transparency and Lock Position",
    summary: "Protect a silhouette while recoloring it, or pin artwork in place while editing its pixels.",
    menuPath: "Layers → Alpha · Position", keywords: ["alpha lock", "lock alpha", "preserve transparency", "position lock", "lock pixels"],
    paragraphs: [
      "Select one or more layers. Enable Alpha to preserve transparency as you paint. If it is unavailable, check that the selected layers have an alpha channel. Try a broad stroke across an edge to see the effect. Turn Alpha off before erasing, clearing, cutting, or moving selected pixels. You can still copy pixels or edit an unlocked layer mask.",
      "Enable Position to prevent movement. The locks work independently. Turn Position off before moving the layer again."
    ]
  },
  {
    id: "reorder-selected-layers", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Reorder selected layers together",
    summary: "Move several rows in the layer stack without changing their relative order.",
    menuPath: "Layers → Drag selected rows", keywords: ["multi-select", "drag and drop", "move multiple layers", "stack order", "groups"],
    paragraphs: [
      "Clear any layer filters, select the rows, then drag a selected row to the new insertion point. The stack order determines the order after the drop, even if you selected the rows from bottom to top.",
      "A selected group moves with its children. Drop the rows back in their original position to leave the stack and redo history unchanged."
    ]
  },
  {
    id: "layer-color-labels", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Color labels and layer filters",
    summary: "Tag related layers and groups, then narrow the Layers panel to the rows you need.",
    menuPath: "Layers → Color label", keywords: ["color tags", "colour labels", "filter layers", "organize", "label color"],
    paragraphs: [
      "Select the layers that need review and assign a color label. Choose that color in the Layers filter. Parent groups stay visible so you can see where each match belongs.",
      "Clear the filter to see the full stack or reorder layers. XCF saves the labels. They do not change the colors of the artwork."
    ]
  },
  {
    id: "copy-move-layer-mask", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Copy or move a layer mask",
    summary: "Reuse a pixel mask on another layer in the same document.",
    menuPath: "Layer → Copy Layer Mask · Paste Layer Mask",
    keywords: ["mask transfer", "copy layer mask", "paste layer mask", "duplicate mask", "move mask", "drag mask"],
    paragraphs: [
      "Select the source layer and choose Copy Layer Mask. Select the destination and choose Paste Layer Mask. The app reads the source at paste time, so edits you make before pasting are included.",
      "You can also drag a mask thumbnail to move it. Option-drag on Mac or Alt-drag on Windows and Linux to copy it. Check the destination before confirming replacement of an existing mask.",
      "Masks stay aligned to the canvas. A disabled mask stays disabled. Layers with the same size and position keep editable Density and Feather settings. When the bounds differ, the visible mask pixels are clipped or padded with black and become the new starting point."
    ]
  },
  {
    id: "layers-here", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Layers Here",
    summary: "Choose a layer underneath overlapping artwork without hiding the layers above it.",
    menuPath: "Move → Right-click canvas → Layers Here", shortcut: "Shift+F10",
    keywords: ["pick layer", "overlapping layers", "select underneath", "layer picker", "context menu"],
    paragraphs: [
      "Right-click the part of the design you want to edit with Move active. Open Layers Here and use the thumbnails and group paths to distinguish visible layers at that point.",
      "For keyboard access, press Shift+F10. The menu uses the pointer position or the center of the canvas if no pointer position is available."
    ]
  },
  {
    id: "find-replace-text", chapterId: "creative-procedural-and-warp-studios", group: "everyday-layers",
    title: "Find and Replace Text",
    summary: "Update a repeated name or date across editable type layers in a single undo step.",
    menuPath: "Edit → Find and Replace Text…", keywords: ["search and replace", "find text", "type layers", "replace all", "case sensitive"],
    paragraphs: [
      "Enter the exact text, including capitalization, and a replacement. Step through the matches and review the preview. Locked layers and unsupported formatting are flagged so you can inspect them separately.",
      "Choose Replace All to apply the eligible changes. Check fixed text boxes for overflow, especially when the replacement is longer. Undo once to revert the batch."
    ]
  },
  {
    id: "mask-density-feather", chapterId: "layers-masks-and-nondestructive-stack", group: "everyday-layers",
    title: "Mask Density and Feather",
    summary: "Reduce how much a pixel mask hides or soften its edge without repainting it.",
    menuPath: "Layer → Mask Density and Feather…",
    keywords: ["mask properties", "soft edge", "opacity", "mask feather", "density", "reset mask"],
    paragraphs: [
      "Select a layer with a pixel mask. Lower Density to reveal some of the hidden artwork. Increase Feather to soften the transition in pixels. Apply the settings, then reopen the dialog to fine-tune them.",
      "On a Smart Object or fill layer, edit the mask without unlocking the artwork. Each Smart Object instance can have its own mask. To apply a mask permanently to generated pixels, rasterize the layer first.",
      "XCF retains the unmodified source for editable masks up to 64 MiB. To paint on that original, reset to 100% density and zero feather and apply first. Painting directly on an adjusted mask makes the painted result the new starting point. The controls reopen at 100% and zero so the adjustment is not applied twice."
    ]
  },
  {
    id: "hide-selection-edges", chapterId: "selection-and-direct-transform", group: "everyday-view",
    title: "Hide selection edges",
    summary: "Hide the marching ants while you inspect a boundary. The selection still limits your edits.",
    menuPath: "View → Show / Hide Selection Edges", shortcut: "⇧⌘H",
    keywords: ["show selection edges", "marching ants", "hide outline", "Ctrl Shift H"],
    paragraphs: [
      "Press Shift+Command+H on Mac or Ctrl+Shift+H on Windows and Linux. Repeat the shortcut or click the hidden-edges indicator to bring the outline back. To remove the selection itself, choose Deselect."
    ]
  },
  {
    id: "wand-all-matching", chapterId: "selection-and-direct-transform", group: "everyday-view",
    title: "Magic Wand and All Matching",
    summary: "Select every patch of a similar color, including areas separated by other pixels.",
    menuPath: "Magic Wand → Contiguous / All Matching", shortcut: "W",
    keywords: ["select by color", "global color selection", "noncontiguous", "non-contiguous", "sample merged", "tolerance"],
    paragraphs: [
      "Click Contiguous to switch to All Matching. Click a color and check all matching regions, such as the disconnected areas inside several letters. Adjust tolerance and try again if the selection includes too much.",
      "Use Sample Merged to compare the visible composite. Switch back to Contiguous when the selection should stop at a break in the color."
    ]
  },
  {
    id: "customize-shortcuts", chapterId: "reference-shortcuts-migration-and-troubleshooting", group: "everyday-view",
    title: "Customize keyboard shortcuts",
    summary: "Find a command by name or key, change its shortcut and resolve conflicts.",
    menuPath: "Keyboard help → Customize", shortcut: "?",
    keywords: ["remap keys", "key bindings", "keybindings", "hotkeys", "reassign", "restore defaults", "keyboard shortcuts"],
    paragraphs: [
      "Outside a text field, press ? and choose Customize. Search for a command or key. Click its binding and press a letter with optional modifiers. Escape cancels capture.",
      "Review a conflict before choosing Reassign. System, editing and special keys can be reserved. Changes stay on this device. Restore defaults clears your custom assignments. Use Quick Commands separately to assign a command to a numbered slot."
    ]
  },
  {
    id: "zoom-to-selection", chapterId: "interface-and-workspaces", group: "everyday-view",
    title: "Zoom to Selection or Layer",
    summary: "Fit the active selection in the window, then return to the previous framing.",
    menuPath: "View → Zoom to Selection or Layer · Previous Zoom",
    keywords: ["zoom to layer", "fit selection", "previous zoom", "return to previous zoom", "zoom back"],
    paragraphs: [
      "Make a selection and choose Zoom to Selection or Layer. With no selection, the command fits the active layer. To fit a specific row directly, right-click it in Layers and choose Zoom to Layer.",
      "Choose Previous Zoom to return to the earlier zoom and pan position. These view changes leave the image dimensions alone."
    ]
  },
  {
    id: "grid-guides-snapping", chapterId: "interface-and-workspaces", group: "everyday-view",
    title: "Grid, Guides & Snapping",
    summary: "Place guides precisely or lay out columns and rows with margins and gutters.",
    menuPath: "View → Grid, Guides & Snapping…",
    keywords: ["layout grid", "snap to guides", "grid guides and snapping", "guide layout", "rulers", "columns", "lock guides"],
    paragraphs: [
      "Enter a guide position in pixels or use a percentage such as 50% to mark the center. For a layout, enter the row and column counts, margins and gutters. Check the positions and apply the guides.",
      "Choose the Move tool’s snap targets independently. Use View to lock or hide guides. Save the XCF to retain guide positions. Grid display and snapping settings belong to the open tab."
    ]
  },
  {
    id: "pixel-grid", chapterId: "interface-and-workspaces", group: "everyday-view",
    title: "Pixel Grid",
    summary: "Check individual pixel boundaries when drawing icons, repairing edges or editing pixel art.",
    menuPath: "View → Pixel Grid", keywords: ["pixel art", "500%", "pixel boundaries", "high zoom"],
    paragraphs: [
      "Enable Pixel Grid and zoom to 500% or higher. Zoom out below the threshold to hide the lines temporarily. The grid is a viewing aid and does not appear in the export."
    ]
  },
  {
    id: "navigator", chapterId: "interface-and-workspaces", group: "everyday-view",
    title: "Navigator",
    summary: "Move around a large canvas while keeping the main view zoomed in.",
    menuPath: "View → Navigator", keywords: ["overview", "pan", "minimap", "viewport", "recenter"],
    paragraphs: [
      "Click a destination in the overview to center the main canvas there. Drag across the overview to pan. The outline tracks the current viewport as you zoom, rotate or mirror the view.",
      "Use Navigator to move the main canvas. Choose Second View to inspect a different framing independently."
    ]
  },
  {
    id: "fixed-marquee", chapterId: "selection-and-direct-transform", group: "everyday-view",
    title: "Fixed Size and Fixed Ratio marquees",
    summary: "Place a selection with exact dimensions or keep its proportions while dragging.",
    menuPath: "Rectangle or Elliptical Marquee → Constraint", shortcut: "M",
    keywords: ["fixed size", "fixed ratio", "rectangle", "ellipse", "elliptical marquee", "exact selection", "circle"],
    paragraphs: [
      "Choose Fixed Size, enter width and height in pixels and click to place the selection. Choose Fixed Ratio to control the shape while dragging. Equal values with Elliptical Marquee give you a circle.",
      "Hold Shift to add to an existing selection or Option (Alt) to subtract. Choose Free to draw without a size or ratio constraint."
    ]
  },
  {
    id: "second-view", chapterId: "interface-and-workspaces", group: "everyday-view",
    title: "Second View",
    summary: "Check the whole composition while working on a detail, or inspect the detail at 100%.",
    menuPath: "View → Second View", keywords: ["second window", "independent zoom", "dual view", "preview", "same document"],
    paragraphs: [
      "Open Second View and pan or zoom its preview independently. Keep the main canvas at the scale you need for editing. At 100% the preview reads full-resolution pixels from the same document.",
      "The preview refreshes when you commit an edit or undo it. To bring in an unrelated image for comparison, choose Reference Image."
    ]
  },
];
