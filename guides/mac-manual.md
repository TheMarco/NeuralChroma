# NeuralChroma on Mac

## Find tools and commands

Press ⌘K and type the name of a command. You can also open the ellipsis at the bottom of the toolbox to see the tools. Hover over a tool to learn its shortcut. The controls above the image change with the active tool.

## Start the local MCP server
<!-- Search: connect agent | agent hub | local mcp server | pair codex | claude code | mcp settings -->

In NeuralChroma Mac 1.8.0 build 1.8.4 or later, open or create an image. Choose Agent → Connect Agent… in the Mac menu bar. You can also press ⌘K and search for Connect Agent.

Set up the client once. Choose Copy Codex CLI or Copy Claude Code, paste the command into Terminal and press Return. For another client that supports stdio, choose Copy JSON and merge the neuralchroma entry into its MCP settings. Restart the client. There is no server URL to enter.

Click Start Local MCP Server. Ask your agent “What layers are in this image?” Return to the bar above the canvas within 45 seconds. Choose View Only to share layer names and a preview, Allow Editing to permit changes too, or Deny. Only approve requests you started. Your client may send image data to its AI service.

Try “Add a blue circle near the top left.” Use ⌘Z to undo. You choose when to save. Stop Server, switching tabs or closing the image ends access. Start again to change permissions. After moving the app, update the command in your client.

If the Agent menu is missing, check the build number in About and update NeuralChroma from Neural Hub → Apps. Create in Neural Hub sends a request to a provider. Connect Agent lets a client use this image.

## Make a selection
<!-- Search: deselect | clear selection | select everything | reverse selection -->

Drag with Rectangle Select (M) or Ellipse Select (O). For a freehand selection, press L for Lasso and draw around the area. Choose Add, Subtract or Intersect above the canvas to combine selections.

Press ⌘D to deselect. Use ⇧⌘D to reselect. To select everything outside the current selection, choose Select → Invert Selection (⇧⌘I).

## Magic Wand and tolerance

Press W for the Magic Wand and click an area of similar color. The wand selects connected pixels using the visible image. Raise Tolerance above the canvas to include a wider range of colors, or lower it for a tighter selection. Use Add or Subtract to refine the selection.

## Remove a background with a mask

Select the picture layer in Layers. Select the subject you want to keep using the Lasso (L) or the Magic Wand (W). If you selected the background instead, choose Select → Invert Selection. Choose Select → Mask Background.

To keep transparency when sharing the result, hide any solid layers underneath and export a PNG. Save an XCF as well to keep the editable mask.

## Paint on a layer mask

Select the layer, click Add white mask below Layers and click Edit mask. Press D for black and white, then B for Brush. Paint in black to hide part of the layer. Press X to switch to white and paint to reveal it again.

Click Edit layer to return to the actual pixels. Disable lets you compare the layer without the mask. Invert reverses the masked area. Remove Mask discards the mask, while Apply Mask makes its effect permanent on the layer.

## Eraser and transparent pixels

Select the picture layer. If it lacks transparency, choose Layer → Add Alpha Channel. Press E for Eraser. Adjust the size, hardness and opacity above the canvas and drag over the pixels to erase. If nothing changes, check Lock pixels, make sure you are editing the layer and press ⌘D to clear any selection.

To clear a selected area in one go, choose Select → Clear Selected Pixels. Hide any layers below it to check the transparent area.

## Choose or swap colors

Click either of the overlapping color wells near the bottom of the toolbox to choose a foreground or background color. Press X to swap the two colors. Press D to reset them to black and white.

To pick a color from the picture, press I for Eyedropper and click the image. The sampled color becomes the foreground. The color code appears above the canvas.

## Fill an area with color
<!-- Search: paint bucket | bucket tool | fill layer | flood fill | bucket fill -->

Choose a foreground color and select the layer to change. Press F for Bucket Fill and click inside the area. Adjust Tolerance above the image to control which connected colors the fill reaches. To cover the layer, clear any selection with ⌘D and choose Layer → Fill with Foreground.

## Brush size and hardness

Press B for Brush and use the left and right bracket keys to decrease or increase the brush size. The bar above the canvas also has Size, Hardness and Opacity. Lower hardness for a softer edge. Use N for Pencil.

## Move a layer

Press V for Move. Click the image to pick a layer or choose the layer in Layers. Drag on the canvas to move it. To change stacking order, select the layer and click the up or down arrow in Layers.

## Group and organize layers

Choose Layer → New Group. Select the group and click Add Layer Inside Group. Right-click a layer to rename it or move it up or down. Use the eye beside a layer to hide or show it.

## Merge layers and flatten the image

Select the upper layer and choose Layer → Merge Down (⌘E) to combine it with the one below. Image → Flatten Image combines the whole image. Save an editable XCF copy first if you need the original layers.

## Layer blend modes and opacity
<!-- Search: lock pixels | lock a layer | unlock a layer | layer locked | blend modes -->

Click the layer in Layers. Use the Blend menu above the list to change how its colors combine with the layers below. Drag Opacity to the left to make the layer more transparent. Release to commit the change. The padlock beside Blend locks or unlocks the layer pixels.

## Copy a selection to a new layer

Select the source layer and draw a selection. Choose Layer → Layer via Copy. The copied pixels appear on a new layer. To copy an entire layer instead, select it and press ⌘J.

## Add and edit text

Press T and click the canvas to start a text layer. To change existing lettering, select its text layer in Layers and click Edit Text above the image. A flattened picture contains pixels and has no editable text layer.

## Draw shapes and arrows
<!-- Search: draw a circle | circle | draw a box | draw an ellipse | draw a rectangle | draw an arrow | draw a square | shape tool -->

Press U and choose Rectangle, Rounded, Ellipse, Line or Arrow in the bar above the image. Choose the foreground color and drag on the canvas to draw. For a circle, choose Ellipse and drag a box of equal width and height. For a line or arrow, drag from its start to its end.

## Canvas size and transparent edges
<!-- Search: canvas size | change canvas size | resize canvas | trim transparency -->

Choose Image → Canvas Size to change the space around your artwork. To resize the picture itself, choose Image → Scale Image instead. Image → Trim Transparent Edges removes unused transparent borders.

## Zoom and pan the image

Press ⌘0 to fit the image in the window, or ⌘1 for actual size. Pinch or Option-scroll to zoom around the pointer. With Zoom (Z), click to zoom in, Option-click to zoom out or drag a box around the area to magnify.

Hold Space and drag to pan, then release Space to return to the previous tool. H selects Hand. Two-finger scrolling also pans the canvas. To use the mouse wheel for zoom, enable Zoom with mouse wheel in Settings.

## Restore missing panels
<!-- Search: panels | missing toolbar | show toolbar | reset workspace -->

Press ⌥⌘I to show or hide the panels. Click a panel title to expand it. Use the icon beside the title to move it across the canvas. Choose View → Panels → Reset Panel Layout to restore the default arrangement.

## Live effects and adjustments

Select the picture layer and drag a slider in Adjustments. Release it to apply the change. Expand the effect under its layer to adjust it again. Use the eye beside the effect to compare or the remove button to discard it. In History, click an earlier entry to return to that point.

## Compare with the original

Choose View → Compare with Original or press the backslash key. The left side shows the image when opened and the right side shows the current composite. Use the same command to return to normal editing.

## Recover unsaved work

After an interruption, choose Recover Interrupted Work on the welcome screen. Save the recovered image as a new XCF. The editor checks for changes every 30 seconds between operations, so the most recent changes may be missing.

## PSD, PSB and the cross-platform editor

For layered Photoshop files, use File → Open Cross-Platform Editor and open the PSD or PSB there. That edition also has AI Studio, Agent Hub, advanced color and print tools, automation, video and additional filters.

To continue a Mac document in the installed cross-platform editor, choose File → Save a Copy in Cross-Platform Editor. This creates a separate XCF. Open that copy again in NeuralChroma Mac to keep editing it here.

## Adjust saturation, hue and contrast
<!-- Search: adjust saturation | color intensity | increase saturation | boost colors | color saturation -->

In Layers, select the picture itself and leave mask editing. Under Adjustments, drag Saturation right for stronger colors or left for more muted colors. The middle position keeps the original saturation. Move Hue to shift the colors or Contrast to change the difference between light and dark areas. Release each slider to apply it.

## Blur, sharpen and drop shadow

Select the picture layer and open Adjustments. Click Blur to soften details or Sharpen to bring out edges. Drop shadow, Motion blur, Shadows and Vignette are also available. Expand the new effect under the layer to change it. Use the eye beside it to compare before and after.

## Clone Stamp, Healing, Curves and Levels
<!-- Search: clone tool | curves | clone | healing brush | levels -->

These tools are in the cross-platform editor. On Mac, choose File → Save a Copy in Cross-Platform Editor to send it an editable XCF. Open the copy in that edition to use Clone Stamp or Healing, or look under Filter for Curves and Levels. Changes to that copy are separate from the original.

## Straighten a photo

The Mac Image menu rotates in 90° steps. For a tilted horizon, choose File → Save a Copy in Cross-Platform Editor. In that edition, choose Image → Straighten and draw a line along an edge that should be level. Check the angle before applying the change.
