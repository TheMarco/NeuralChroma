# Everyday workflows in NeuralChroma

This guide covers 30 editing workflows in NeuralChroma 1.7.0. Use **⌘K** to search for commands.

## Files and delivery

| # | Where to find it | What to expect |
| --- | --- | --- |
| 1 | File → Save As · ⇧⌘S | Continue editing the new XCF. **Save Copy** moved to ⌥⇧⌘S and keeps the current tab on its original file. Protected projects retain their conversion safeguards. |
| 2 | File → Open Recent | Open a recent file in another tab or focus an existing tab. Remove individual paths, clear the list or locate an unavailable file. |
| 11 | File → Export Again | Review the last successful export for this tab. Confirm replacement or choose another destination. Open source files are protected from repeat export. |
| 18 | Select rows, then right-click → Export Selected Layers | Preview the PNG names and choose layer or canvas bounds. Each run creates a fresh Layers folder with a number if needed. A selected group includes its children once. |
| 21 | File → New Document → My presets | Save, update or delete named configurations with units, dimensions, resolution, precision, color space and background. |
| 22 | File → Close All or right-click a tab | Review modified tabs first. Choose Save, Discard or Keep open. Close All saves nested Smart Object contents before their parent projects. Canceling a save leaves all tabs open. |

## Paint and retouch

| # | Where to find it | What to expect |
| --- | --- | --- |
| 3 | Crop → ratio menu | Pick Original, a preset or Custom. Swap width and height with ⇄. The values set proportions. Use Image Size separately to resample. |
| 4 | Clone or Heal → New Retouch Layer | Start a transparent layer and sample All Visible. This includes visible grading layers. Switch to Current Layer to limit the source. |
| 6 | Eyedropper → sample area | Pick a single pixel or average a 3 × 3, 5 × 5 or 11 × 11 patch. |
| 23 | Crop → Straighten | Trace a horizon or vertical edge and fine-tune the angle. The operation keeps the canvas size and clips rotated edges. Use unlocked raster artwork. Text, linked and other unsupported layers can prevent rotation. |
| 24 | Bucket → Close Gap and Grow | On a separate color layer, sample merged line art. Click inside a region, away from the edge. Increase Close Gap for small breaks or Grow for coverage under edges. Zero restores standard fill. |
| 25 | Hold E | Release to return to the prior tool after the stroke. Tap E to stay on the eraser. |
| 26 | Shift-click with the Eyedropper | Pin up to eight points. View → Color Samplers shows initial and current composite sRGB plus current document RGBA. |
| 27 | View → Reference Image | Load and zoom a reference, then click to sample a color. The displayed reference is limited to 4096 px on its longest side. Closing the panel releases it. |

## Layers and type

| # | Where to find it | What to expect |
| --- | --- | --- |
| 7 | Layer controls → Alpha and Position | Protect transparency while painting or lock the layer in place. Alpha requires a layer with transparency. |
| 9 | Layers → drag a selected row | Move the selection together. Stack order determines the result, including when you selected rows in reverse. Clear filters to reorder. |
| 13 | Layer controls → color label | Assign tags to selected layers or groups. Use the Layers filter to show a tag and its parents. XCF stores the tags. |
| 14 | Layer → Copy Layer Mask and Paste Layer Mask | Choose a source mask and paste onto another layer in the same document. Drag the thumbnail to move, or Option-drag to copy. The source is read at paste time. |
| 15 | Right-click on the canvas with Move or press ⇧F10 | Expand Layers Here to choose among visible hits by thumbnail and group path. The keyboard command uses the pointer or the canvas center. |
| 29 | Edit → Find and Replace Text | Search case-sensitive text, step through hits, preview replacements and replace editable matches in one undo step. Locked and unsupported rows are flagged. Check fixed text boxes for overflow. |
| 30 | Layer → Mask Density and Feather | Adjust a pixel mask or reset to 100% density and zero feather. The unmodified source is saved in XCF for masks up to 64 MiB. Direct painting on an adjusted mask makes the painted result the next starting point. Reset first if you need to edit the original. |

## Selection, navigation and keys

| # | Where to find it | What to expect |
| --- | --- | --- |
| 5 | View → Show / Hide Selection Edges · ⇧⌘H | Hide the outline while retaining the selection. Click the hidden-edges indicator to restore it. |
| 8 | Magic Wand → Contiguous | Switch to All Matching to select disconnected regions of similar color. Sample Merged controls which pixels are compared. |
| 10 | Press ? → Customize | Search by command or key. Click the binding and press a letter with optional modifiers. Review any conflicting assignment before swapping it. System, text-editing and special keys stay reserved. |
| 12 | View → Zoom to Selection or Layer | Fit the selection or fall back to the active layer. Use Previous Zoom to return. Right-click a layer to fit that layer directly. |
| 16 | View → Grid, Guides & Snapping | Set guide positions in pixels or percentages, or add rows and columns with margins and gutters. Choose Move tool snap targets independently. Save guides into the document. XCF stores the positions. |
| 17 | View → Pixel Grid | Show pixel boundaries at 500% or higher. Grid lines and sample markers stay out of exports. |
| 19 | View → Navigator | Click or drag in the overview to recenter the canvas. The outline tracks the viewport during zoom, rotation and mirroring. |
| 20 | Rectangle or Elliptical Marquee → constraint | Choose Free, Fixed Ratio or Fixed Size. Click to place an exact size. Shift and Option still combine selections. |
| 28 | View → Second View | Pan and zoom the independent preview while editing in the main canvas. It reads the same document at full resolution at 100% and refreshes after commits and undo. |

The Navigator, second view, reference and samplers share one panel. Grid display, snapping and pinned points belong to the open tab. Personal presets and keyboard assignments are saved on this device.
