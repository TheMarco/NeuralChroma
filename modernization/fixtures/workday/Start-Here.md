# NeuralChroma Workday for Apple silicon

Launch **NeuralChroma Workday.app** on macOS 15 or later. This local test build uses separate preferences, plug-ins, recovery files and Local Versions. It never installs public releases. To update, open a newer Workday build in its own folder. Open copies of the examples if you want to keep the originals.

Press **F1** and choose **What’s new in 1.7** for 30 everyday workflows. Try **Save As** on a copy of the Solstice artwork, then select layers to export as individual PNGs. The **What’s new in 1.6** chapter walks through the original sample projects. Search for **clipboard**, **indexed color**, **ABR** or **MP4** to jump to a task. Open **Photoshop compatibility** to look up all 37 workflows, including what remains editable and where you need another application.

## Try the sample projects

### Start with Local Versions

Open **Solstice Edit.xcf**, a copy of the gold illustration with two live filters. Choose **File → Local Versions**, name it “First look” and click **Save version**. Change the artwork and open that version. **Open copy** creates a separate unsaved tab, so you can compare the two. Each named version occupies disk space until you remove its folder. Expand **Storage location** to find it.

### Try editable adjustments and masks

1. On the illustration layer, choose **Filter → Describe an Edit**. Try “Black and white, more contrast 15%”. Click **Review steps**, change the contrast and apply. Undo and redo the stack. This tool recognizes the listed phrases locally.
2. Make a selection, open **Select and Mask** from the selection toolbar and adjust the boundary. Compare the preview against black and white. Choose **Create masked layer** and hide the original below it to see the cutout.
3. Open **Interchange/Mixed title.psd** and select the text layer. Use Typography to favorite a font, try a preset or replace a missing face explicitly. In **View → Brush Library**, star a tip and draw on the scratchpad.

### Personalize the editor

In the workspace menu, expand **My workspaces** and name the current layout. Open **? → Quick Commands**, choose a number, search for Local Versions and click **Bind**. Close the dialog and press Control+Shift with that number. Use the number row on Mac.

### Collect linked artwork

Choose **File → Asset Library & Project Package**. Add **Solstice - Blue.png** and click **Place linked**. Reopen the dialog, check the file and package the project into a destination folder. The package collects the XCF, selected originals and a list of required fonts. The XCF keeps existing paths. Use **Relink** to choose the packaged files under Links after moving to a different computer.

## Other tools in this build

1. Open **Solstice Print.xcf** and choose **Image → Color Separations & Spot Channels**. In the CMYK set choose **Proof spot inks** to preview the copper sun. Undo, lower the coverage limit and try **Show excess ink**. Undo again. Choose **Export plates PSD** in either the CMYK or Lab set to write a flat process file. These plates are saved snapshots. Make a new separation if you change the underlying design.
2. Open **Interchange/Mixed title returned by Photoshop.psd**. Select its text layer, then highlight “across” in the Typography inspector and change just its color. Open **Compound cutout returned by Photoshop.psd** to try editing the two contours in Paths. Choose **Add group mask** to add a mask around a layer that already has one.
3. Import **NeuralChroma Inks.abr** from File. Open **View → Brush Library** and expand **Pen tilt and pressure response**. Enable pressure for size, increase its midpoint and choose **Save and use**. A pressure-sensitive pen is needed to feel the change.
4. Select an unlocked photo layer. Search the command palette for **Camera RAW & Develop Studio** to add a radial or linear mask and save a preset. In **Filter → Vanishing Point**, mark four corners, choose **Clone**, Option-click the source and drag. For a graphic, choose **Decal**, paste an image or use **Choose image**, then place it and choose **Add paint layer**.
5. Search for **Pro Creative FX**. Open **Plugin SDK 2.0 → Review pack** and choose **Split Ink.ncpack.json** from this folder. Review it before installing. Apply Split Ink to a pixel layer and adjust Strength to blend in the original color. **Create pack** lets you share selected local tools.
6. In **Filter → Filter Stacks**, choose a layer with filters under **Copy from another layer**. If available, include its mask. On a linked Smart Object, **Embed cached contents for all instances** keeps the last saved artwork even if the original file is offline.

## Files and handoff

1. Open **Solstice Web.xcf**. Under **File → Web Slices**, select Hero, Square or Sun. Choose **Compare** for PNG, JPEG and WebP previews and file sizes. Drag a crop, set its quality, save the layout and save the XCF. **Export all** writes each asset to a folder you choose.
2. Open **Interchange/Editable title and shared objects.psd**. Change the title and inspect both Smart Objects. Compare with **Title edited in Photoshop.psd**, saved by Photoshop on this Mac. The other files exercise 16-bit PSB, 32-bit HDR, vector masks, spot ink, gradients, artboards, adjustments and Smart Filters.
3. With Photoshop installed, choose **File → Photoshop Handoff**. Choose the channel depth and a new folder, edit the copy in Photoshop and save it there. In Handoff, choose **Open saved copy** or **Choose returned file** for a Save As. Both open a separate document. Plug-ins, Libraries and review services run in Photoshop.
4. For **File → Video Timeline**, first save your XCF. Add local video or audio, move the playhead and split or duplicate a clip. Set trims, fades and levels, then preview up to 30 seconds. Use **Cancel render** to stop a preview or export. Export to a new MP4. **Save and close** remembers the timeline locally for this document path. Keep the media in place. FFmpeg and ffprobe are installed separately on this Mac.
5. Use **File → Import Photoshop Brushes** to load **NeuralChroma Inks.abr**. In **View → Define Brush & Export ABR**, try a second tip or canvas texture. Save it in the library to keep dynamic settings. The ABR export contains one sampled stamp.

## Explore the Solstice project

1. In **Comps**, switch between Golden hour and Blue hour. Use **Export…** to write the variants to a new folder and compare them with the supplied PNGs.
2. In **Paths**, edit **Solar disc**. Drag an anchor to reshape the sun, apply and undo. Edit **Title arc** to change the curve of the lettering.
3. Select either caption and change its size. Open **Layer → Character & Paragraph Styles** and redefine **Folio**. Both captions follow the style.
4. Select a dark silhouette. Choose **View → Define Brush & Export ABR**. Adjust grain or combine it with an existing sampled tip. Save to the Brush Library or export a new ABR file.
5. Open **Image → Color Separations & Spot Channels**. Separate RGB and choose one channel to paint in grayscale. Click **Done**, reopen the dialog and recompose to create a new layer.

## More tools

- **Filter** includes Filter Stacks, Puppet Warp, Vanishing Point and Face-Aware Liquify. Use an unlocked pixel layer for transforms. Face detection runs locally on portrait layers.
- **Layer** includes Auto-Align Layers, Type on Path and New Artboard Group. **New Adjustment Layer** includes Channel Mixer and Selective Color.
- **Layer → Smart Objects** includes perspective and linked file controls. Refresh links manually. XCF stores a single cached copy up to 128 MiB for each distinct Smart Object source. Use this Workday build to reopen edited Smart Objects. Older builds may show only their rendered pixels.
- Select **Brush** or **Pencil** on an RGB pixel layer. In the bottom toolbar change **RGB** to **Red**, **Green** or **Blue**. Use white to raise that component or black to lower it on existing pixels. Select **RGB** for regular painting.
- **View → Mixer Brush** uses Wet for pickup and Paint mix for foreground color.

## Keep an editable master

When you crop, trim or scale an image, the slices move with it. Saving the visible layout preserves off-canvas slices. Expand the canvas or undo the crop to reveal them.

Use XCF for the original artwork, warp sources and pins, styles, path lettering, comps and slices. Inspect the PSD compatibility report before delivering a copy. Complex text, patterns and unsupported effects may use saved pixels. Check rendering in the receiving app. RGB and grayscale pixel data support floating point. Masks and previews use lower precision.

Normal layer blending and layered PSD export remain RGB. Use the plate export for CMYK or Lab. Spot ink previews approximate ink color and solidity. Verify overprint and final separations in calibrated prepress software. Brush settings, Adobe actions and PSD effects transfer only where both editors support the same data.

[See the 37-workflow guide](../../photoshop-workflow-coverage.md)
