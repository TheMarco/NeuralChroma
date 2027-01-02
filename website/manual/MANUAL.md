# NeuralChroma — The Complete Manual

**The AI-Age Image Studio** · Created by **Marco van Hylckama Vlieg** ([@AIandDesign](https://x.com/aianddesign) · [ai-created.com](https://ai-created.com)) · Licensed under **GNU GPL-3.0-or-later**.

> **Version 1.8.0 · 21 Chapters · 27 Real High-Resolution Screenshots · 284 A–Z Master Index Entries**
>
> Open the [searchable manual](index.html) offline or press **F1** inside NeuralChroma. Explore [what’s new in 1.7](#everyday), [1.6 projects](#workday) and [37 Photoshop workflows](#photoshop-compatibility).

## Table of Contents

1. **[Welcome to NeuralChroma & Architecture](#welcome-and-architecture)** — *Origin story, zero-GTK core engineering, file lifecycle, drag-and-drop, and crash recovery*
   - [What Is NeuralChroma? (Origin Story & License)](#about-neuralchroma-origin)
   - [Welcome Studio, Opening Files & OS File Associations](#welcome-and-opening-files) (`⌘N / ⌘O`)
   - [Ask NeuralChroma](#ask-neuralchroma)
   - [Drag-and-Drop Workflows, Protected Open & Crash Recovery](#drag-and-drop-and-recovery) (`⌥⇧⌘S`)
   - [Save As and Save Copy](#save-as-and-save-copy) (`⇧⌘S · ⌥⇧⌘S`)
   - [Open Recent](#open-recent)
   - [New Document presets](#new-document-presets) (`⌘N`)
   - [Close All and Close Other Tabs](#close-all-tabs)
2. **[Interface, Workspaces & Command Palette](#interface-and-workspaces)** — *Floating glass chrome, WebGL2 GPU viewport, curated workspaces, canvas navigation, and ⌘K search + CLI bar*
   - [Anatomy of the Studio Workspace](#studio-ui-anatomy) (`Tab / ⌘0 / ⌘1`)
   - [⌘K Command Palette & > CLI Script Bar](#command-palette-and-cli) (`⌘K`)
   - [Viewport Navigation, Rotation, Split Compare & Inspection Backdrops](#canvas-navigation-and-view-modes) (`Space+Drag · ⌘0 · ⌘1 · ⌘R · ⌥[ / ⌥]`)
   - [Color Samplers](#color-samplers) (`Eyedropper · Shift-click`)
   - [Reference Image](#reference-image)
   - [Zoom to Selection or Layer](#zoom-to-selection)
   - [Grid, Guides & Snapping](#grid-guides-snapping)
   - [Pixel Grid](#pixel-grid)
   - [Navigator](#navigator)
   - [Second View](#second-view)
3. **[Selection, Marching Ants & Direct Transform](#selection-and-direct-transform)** — *Figma-grade direct manipulation, live Smart Guides, animated marching ants, click-to-deselect, and neural masking*
   - [Universal Move, Direct Transform & Live Smart Guides](#universal-move-and-smart-guides) (`V`)
   - [Selection Tools, Animated Marching Ants & Click-to-Deselect](#marquees-marching-ants-and-deselect) (`M · L · W · ⇧W · Q · ⌘D · ⇧⌘D · ⇧⌘I`)
   - [Select Subject, Select Sky, Range Masks & Select and Mask (Refine Edge)](#neural-select-and-refine-edge) (`⌥⌘R`)
   - [Crop ratios and portrait swap](#crop-ratios) (`C`)
   - [Straighten a horizon](#straighten)
   - [Hide selection edges](#hide-selection-edges) (`⇧⌘H`)
   - [Magic Wand and All Matching](#wand-all-matching) (`W`)
   - [Fixed Size and Fixed Ratio marquees](#fixed-marquee) (`M`)
4. **[Layers, Masks, Styles & Non-Destructive Stacks](#layers-masks-and-nondestructive-stack)** — *Full Photoshop-grade layer management, clipping masks, adjustment layers, fx styles, live GEGL filters, and history*
   - [Layer Comps and editable fills](#layer-comps-and-fills)
   - [Apply Image and Calculations](#channel-blending)
   - [Layer Types & Photoshop-Familiar Operations](#layer-types-and-photoshop-operations) (`⇧⌘N · ⌘J · ⌘E · ⇧⌘E · ⌥⇧⌘E · ⌘G`)
   - [Layer Masks, Clipping Masks & Blend Modes](#masks-clipping-and-blend-modes) (`⌥Click Layer Border`)
   - [Adjustment Layers, Layer Styles (fx) & Non-Destructive GEGL Filters](#adjustment-layers-styles-and-live-filters)
   - [Lock Transparency and Lock Position](#layer-alpha-position-locks)
   - [Reorder selected layers together](#reorder-selected-layers)
   - [Color labels and layer filters](#layer-color-labels)
   - [Copy or move a layer mask](#copy-move-layer-mask)
   - [Layers Here](#layers-here) (`Shift+F10`)
   - [Mask Density and Feather](#mask-density-feather)
5. **[Painting, Retouching & Brush Engine](#painting-and-retouching)** — *Krita-grade painting dynamics, stroke stabilizer, mandala symmetry, .abr Photoshop brushes, and retouching*
   - [Complete Painting, Retouching & Shape Toolkit](#brush-retouch-and-vector-tools) (`B · E · S · J · O · G · U · P · I · [ / ] · X · D`)
   - [Stroke Stabilizer, Pressure Curves, Radial Symmetry & Photoshop .ABR Brushes](#krita-engine-symmetry-and-abr) (`⇧Q`)
   - [Clone and Heal on a new retouch layer](#new-retouch-layer) (`S · J`)
   - [Eyedropper sample area](#average-eyedropper) (`I`)
   - [Bucket fill with Close Gap and Grow](#bucket-close-gap) (`G`)
   - [Temporary Eraser](#temporary-eraser) (`Hold E`)
6. **[Color Modes, Wide-Gamut ICC, CMYK Print & 32-Bit HDR](#color-modes-cmyk-and-hdr)** — *RGB, live ICC CMYK Soft-Proofing, Grayscale, Indexed Color, 16/32-bit Linear HDR, EV scrubber, and GPU gamut warnings*
   - [Color Modes, Bit Depths & Studio ICC Profiles](#color-modes-bit-depths-and-profiles)
   - [WebGL2 HDR Display EV Scrubber, CMYK Gamut Warning & Scopes](#hdr-ev-scrubber-and-gamut-warning) (`⇧J (Clipping)`)
7. **[Camera RAW & Develop Studio](#develop-studio-and-color-grading)** — *Lightroom-caliber Basic + Dehaze + Clarity, 8-Channel HSL Color Mixer, Split Toning, Gradient Maps, HDR Tone Mapping & 3D LUTs*
   - [Basic, Dehaze, Clarity, 8-Channel HSL, Split Toning & HDR Tone Mapping](#develop-studio-panels)
   - [3D LUTs (.cube), 3-Way Color Grading Wheels, Visual Presets & Color Match](#luts-color-wheels-and-color-match)
8. **[Channels, CMYK Prepress & Blend-If Studio](#channels-prepress-and-blend-if)** — *Inspect RGB & CMYK separation plates, Total Area Coverage (TAC %) ink-limit heatmaps, and Photoshop Blend-If sliders*
   - [RGB / CMYK Channel Inspector & Total Area Coverage (TAC %) Heatmap](#cmyk-plates-and-tac-heatmap)
   - [Photoshop-Style Blend-If Luminosity Sliders (Split Feather Handles)](#photoshop-blend-if-sliders)
9. **[Creative Studios: Liquify, Mesh Warp, Depth, Gradients, Halftone & Text Warp](#creative-procedural-and-warp-studios)** — *WebGL2 sculptural distortion, 3D depth relighting, organic mesh gradients, CMYK/Risograph halftones, and curved path typography*
   - [WebGL2 Liquify Persona, Perspective Mesh Warp & 3D Depth Studio](#liquify-mesh-warp-and-depth-studio) (`⇧⌘X`)
   - [Organic Mesh Gradient & Halftone / Risograph Print Screen Studio](#mesh-gradient-and-halftone-studio)
   - [Tactile Print Effects: CMYK Rosette & 2-Ink Risograph](#halftone-risograph-preview)
   - [Unified Typography Inspector & Text Warp / Curved Path Type Studio](#typography-and-text-warp) (`T`)
   - [Find and Replace Text](#find-replace-text)
10. **[Local AI Superpowers & Cross-Platform Fallbacks](#local-ai-superpowers)** — *Offline Content-Aware Fill (⇧⌫), OCR De-Rasterize Text, 1-Click Explode Image into Layers, Smart Portrait Studio, and Linux/Windows degradation*
   - [Snapshots, History Brush and content-aware tools](#history-and-retouch)
   - [Offline Content-Aware Fill (⇧⌫)](#content-aware-fill-offline) (`⇧⌫ (Shift+Backspace)`)
   - [OCR De-Rasterize Text & 1-Click Explode Flat Image into Layers](#ocr-derasterize-and-explode-layers)
   - [Smart Portrait & Face Landmarks Studio + Cross-Platform Matrix](#portrait-retouch-and-cross-platform-matrix)
11. **[External AI & MCP Studio + Inline Generative Fill](#external-mcp-and-inline-ai)** — *Connect Scenario, Hedra, Magnific, Higgsfield, Replicate, fal.ai, or ANY MCP server — and generate inline inside selections*
   - [Set up Neural Hub](#neural-hub)
   - [AI & MCP Studio: Curated Marketplace, Context-Aware Tools, Chains, Cost & Non-Destructive AI](#connecting-any-mcp-server)
   - [Inline Generative Fill (⌘/), Live AI Sketch & Local ComfyUI Repair](#inline-generative-fill-and-live-sketch) (`⌘/`)
12. **[Agent-Native Mode, Local MCP Server, Vision-LLM Copilot & Voice](#agent-native-copilot-and-voice)** — *Let Claude, Codex, or Cursor drive NeuralChroma over HTTP MCP, Set-of-Mark computer-use mode, Vision-LLM Art Director, Macro Skills, Voice & C2PA*
   - [Set-of-Mark (SoM) Computer-Use Mode (⇧⌘A)](#set-of-mark-computer-use) (`⇧⌘A`)
   - [Local MCP server, 174 native commands, Macro Skills and C2PA provenance](#built-in-local-mcp-server)
   - [Vision-LLM Art Director (⇧⌘P), A/B Variant Sheet & Voice Studio (⇧⌘V)](#vision-llm-copilot-variants-and-voice) (`⇧⌘P · ⇧⌘V`)
13. **[Export Studio, Multi-Artboards, AI Batch Folder & Print](#export-batch-artboards-and-print)** — *Clear Save vs Export workflows, layered XCF / 8/16/32-bit PSD & PSB / CMYK TIFF / 32-bit HDR exports, multi-scale recipes, artboards, and bulk AI folder processing*
   - [Save Project vs Export Image & Complete Format Support](#save-vs-export-and-pro-formats) (`⌘S · ⌥⇧⌘W · ⌘P`)
   - [Export Recipes, Multi-Artboards, Layered Window Capture & AI Batch Folder Studio](#recipes-artboards-window-capture-and-ai-batch)
   - [Export Again](#export-again)
   - [Export Selected Layers](#export-selected-layers)
14. **[Generative Expand, 3D Relighting Rig, Node Graph & Auto-Polish](#next-gen-ai-and-3d-gpu)** — *Crop-tool outpainting, 60fps WebGL2 normal-map multi-light rigs, visual DAG node compositing, and autonomous Vision-LLM polish loops*
   - [Generative Expand / Outpainting Directly on the Crop Tool (C)](#crop-generative-expand) (`C`)
   - [Real-Time 3D WebGL2 Relighting Rig & Normal Map Studio](#realtime-3d-relighting-rig)
   - [Visual Node-Graph Compositor & Reusable AI Pipelines](#visual-node-graph-compositor)
   - [Autonomous Iterative “Auto-Polish” Vision-LLM Agent Loop](#autonomous-auto-polish-loop)
15. **[Vector Boolean Pathfinder, True SVG, Smart Mockups & Brand Kits](#vector-mockups-and-brand-kits)** — *Geometric boolean vector logo crafting, standalone .svg export, live 4-corner perspective packaging mockups, and Brand AI Style Locks*
   - [Bézier Vector Boolean Pathfinder & True SVG Export Studio](#bezier-vector-pathfinder-svg)
   - [Live Smart-Object Perspective & Packaging Mockup Studio](#live-smart-object-mockups)
   - [Brand Kit, Design Tokens & AI Style-Lock Drawer](#brand-kit-and-ai-style-lock)
16. **[Animation Timeline (GIF89a), Photo Merge, Clipboard & Live Tether](#animation-photo-merge-and-tether)** — *Onion-skinning & keyframe motion GIF export, 32-bit HDR bracket fusion, macro focus stacking, auto panoramas, and studio camera tethering*
   - [Animation & Motion Timeline Studio (Onion Skinning + Pure-Rust GIF89a)](#animation-and-motion-timeline)
   - [Photo Merge Studio: 32-Bit HDR Bracket, Focus Stack & Auto Panorama](#photo-merge-hdr-focus-panorama)
   - [Instant New Document from Clipboard (⌥⌘V) & Tethered Camera Watch Folder](#clipboard-new-doc-and-tether) (`⌥⌘V`)
17. **[Adobe Asset Migration, Plugin SDK 2.0, Creative FX & Releases](#plugins-creative-fx-and-ci)** — *Pure-Rust Photoshop/Lightroom asset migration (.aco/.ase/.xmp/.abr/.grd/.pat/.asl/.atn), modern sandboxed Plugin SDK 2.0, 10 Pro FX, and multi-OS releases*
   - [Adobe Creative Assets & Migration Hub (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)](#adobe-creative-assets-migration-hub)
   - [Pro Creative FX Suite (10 Effects) & Modern Sandboxed Plugin SDK 2.0](#pro-creative-fx-and-plugin-sandbox)
   - [Choose an installer and check for updates](#cross-platform-ci-and-homebrew)
18. **[What’s new in 1.6](#workday)** — *Keep a master, edit shared artwork and prepare copies for print, the web or Photoshop.*
   - [Start a project in NeuralChroma 1.6](#workday-start)
   - [Save a milestone and return to it later](#versions-and-recovery)
   - [Copy an image into another app](#clipboard-and-paste) (`⌘C · ⇧⌘C · ⌘X · ⌘V`)
   - [Choose the palette, color count and dithering](#indexed-color-and-png)
   - [Reuse a logo across several layouts](#shared-smart-objects)
   - [Pack linked files for another computer](#package-project)
   - [Send a layered file to Photoshop and check the return](#psd-handoff)
   - [Describe, repeat and copy live filters](#filter-recipes)
   - [Import Photoshop brushes and share a tip](#brush-exchange)
   - [Export web slices and layout variations](#slices-and-layouts)
   - [Trim video and mix audio for MP4](#movie-export)
   - [Save a workspace, bind commands and review plug-in packs](#workspace-and-packs)
19. **[Photoshop compatibility](#photoshop-compatibility)** — *37 workflows in NeuralChroma 1.7. Keep an XCF master and inspect a copy before delivery.*
   - [Files, compositing and handoff](#compatibility-files)
   - [Selections, masks and channels](#compatibility-selections)
   - [Painting, retouching and transforms](#compatibility-painting)
   - [Photography, print and design](#compatibility-design)
   - [Automation, collaboration and motion](#compatibility-automation)
20. **[What’s new in 1.7](#everyday)** — *Try 30 everyday editing workflows. Choose a task below to open its instructions in this manual.*
   - [Make a variant and deliver the right files](#everyday-files)
   - [Straighten, crop and retouch a photograph](#everyday-retouch)
   - [Revise a layered design](#everyday-layers)
   - [Work close up and check the whole image](#everyday-view)
21. **[Reference: Shortcuts, Migration Tables & Never-Get-Stuck Guide](#reference-shortcuts-migration-and-troubleshooting)** — *Complete keyboard shortcut map, Photoshop & GIMP Rosetta Stones, troubleshooting matrix, and building from source*
   - [Master Keyboard Shortcuts Reference](#complete-keyboard-shortcuts) (`? · F1`)
   - [Photoshop & Classic GIMP → NeuralChroma Terminology Rosetta Stone](#photoshop-and-gimp-rosetta-stone)
   - [Never Get Stuck: Instant Troubleshooting Matrix](#never-get-stuck-troubleshooting)
   - [Customize keyboard shortcuts](#customize-shortcuts) (`?`)
22. **[A–Z Master Index (284 Entries)](#a-z-master-index)**

---

<a id="welcome-and-architecture"></a>
## Chapter 1: Welcome to NeuralChroma & Architecture

*Origin story, zero-GTK core engineering, file lifecycle, drag-and-drop, and crash recovery*

<a id="about-neuralchroma-origin"></a>
### What Is NeuralChroma? (Origin Story & License)

**Menu:** `Help → About NeuralChroma (GNU GPLv3)`

**An AI-first, agent-native, zero-GTK modern desktop fork of GNU GIMP 3.2.8 licensed under GPL-3.0-or-later.**

Start with chapter 20 for 30 everyday workflows in NeuralChroma 1.7. Chapter 18 walks through the Solstice project and chapter 19 covers Photoshop compatibility. Some screenshots show earlier versions.

NeuralChroma pairs decades of proven GNU GIMP 3.2.8, GEGL, and Babl color-managed pixel engineering with a completely reimagined, hardware-accelerated WebGL2 + Tauri 2 + React/TypeScript + Rust studio interface.

Created by Marco van Hylckama Vlieg (@AIandDesign · https://x.com/aianddesign · https://ai-created.com) in direct response to GIMP commit 75be47e8, NeuralChroma was built to rival Photoshop, Lightroom, Affinity Photo, Pixelmator Pro, Krita, and Acorn while being unapologetically AI-first and agent-native from the ground up. Original icon artwork by Synthetic Beef (https://xp9.com/).

NeuralChroma is free and open-source software licensed under GNU GPL-3.0-or-later in full compliance with upstream GNU GIMP 3.2.8. Every release bundle ships COPYING, LICENSE, THIRD_PARTY_NOTICES.md, and RECOVERY_AND_COMPATIBILITY_GUIDE.md inside the application resources. Hit an issue? Open Help → Report a Bug… (or click Report… on any error banner) to generate a pre-filled, privacy-redacted GitHub bug report.

![NeuralChroma About dialog showing custom editorial hero artwork, Marco van Hylckama Vlieg credits, and GPLv3 licensing.](images/17-about-origin-story.jpg)
*About NeuralChroma — Creator credits, origin story, GPL-3.0-or-later license, and quick links to Engine Diagnostics and Keyboard Shortcuts.*

> [!TIP]
> **Zero-GTK Worker Guarantee:** Upstream GIMP's GTK/GDK3 UI toolkit is completely absent from NeuralChroma's persistent C engine (gimp-next-worker). Every release build verifies zero GTK/GDK3 dynamic library linkage via otool before signing.

<a id="welcome-and-opening-files"></a>
### Welcome Studio, Opening Files & OS File Associations · `⌘N / ⌘O`

**Menu:** `File → New Document… (⌘N) · File → Open Project or Image… (⌘O)`

**Create calibrated projects, open native XCF/PSD/PSB/HDR/HEIC/RAW files, or double-click directly from Finder.**

Press `⌘C` to copy selected pixels from the active layer or `⇧⌘C` to copy the visible layers together. With no selection, Copy uses the entire active layer and Copy Merged uses the whole canvas. Paste the image into another app using its Paste command.

Edit → Paste Special puts an image back at its original coordinates with Paste in Place. Copies from other apps start at the top left. Paste Into Selection and Paste Outside Selection create an editable layer mask.

Image → Duplicate opens a separate, unsaved copy with layers. Image → Trim cuts away transparent edges or edges that match a corner. File → Revert to Saved reloads the file on disk after confirmation and clears this tab’s undo history.

Copy an image or screenshot and press `⌘N` to start a blank document at its exact pixel size. Choose Clipboard to restore those dimensions after editing them, or Last size to use your previous dimensions. To open the copied pixels directly, press `⌥⌘V`.

When no document is open, NeuralChroma greets you with the Welcome Studio: one-click recent projects, curated canvas templates (HD 1920×1080, 4K UHD, Square Social, Print 300 PPI, Wide-Gamut Display P3, and 32-bit Float HDR), and quick access to AI & MCP Studio, Agent Hub, and this Manual.

NeuralChroma registers native OS file associations (CFBundleDocumentTypes on macOS) for .xcf, .psd, .psb, .hdr, .png, .jpg, .jpeg, .webp, .heic, .heif, .tif, .tiff, .svg, and .pdf. Double-clicking any associated file in Finder or passing a file path on the command line launches NeuralChroma and opens the document automatically.

When opening a PSD or PSB, review import notes for layers that use saved previews. Basic horizontal text can stay editable. Check font substitutions and spacing. Embedded PSD, PSB, JPEG and PNG sources up to 32 MiB can open in a contents tab. Check placement before editing rotated or warped artwork. External files are never fetched from a PSD.

Multi-layer Photoshop .psd and 64-bit Large Document .psb files preserve discrete layers, nested layer groups (including Pass Through and group masks), layer masks (including real user masks), clipping masks, extended blend modes, opacity, offsets, visibility, Unicode layer names, DPI, EXIF, XMP, ICC profiles, PackBits RLE & ZIP/ZIP-Predicted channels, 8/16/32-bit depth (including Adobe Lr16/Lr32 global layer blocks), and RGB/Grayscale/CMYK color modes — with bounded flat-composite fallback for damaged channels and honest warnings for non-pixel Photoshop features. Standard JPEG (including Motion Photos with trailing data), PNG, TIFF, and WebP files preserve EXIF, XMP (UTF-8/16/32), DPI, and ICC profiles end-to-end. Native .xcf files open with full non-destructive GEGL filter stacks, vector paths, text layers, and exact compatibility checks.

![NeuralChroma Welcome Studio home screen showing recent files and new document presets.](images/01-welcome-studio.jpg)
*Welcome Studio — Recent projects, quick canvas presets, and instant access to studio workflows.*

<a id="ask-neuralchroma"></a>
### Ask NeuralChroma

**Menu:** `Ask on the top bar`

**Follow an offline lesson beside the controls in the 1.8.0 development build.**

Click Ask in the editor. Use Guides to browse 18 lessons or ask a question in your own words. The portable edition also keeps this reference manual on F1. Closing Help or switching documents clears your conversation.

Try asking how to hide a background or turn a photo black and white. Choose Show me to follow the guide. To jump to one step, click Show beside it on Mac or Show step with its number in the portable editor. Choose Stuck? for a check you can try, or Ask about this to say “That didn’t work” without losing your place.

Local AI is optional. If enabled for NeuralChroma, Neural Hub uses LFM3-1.7B on this computer to highlight one step. It receives your question and matching instructions. Leave private information out of questions. It can choose the wrong step, so the full lesson stays available.

Review the separate terms and install the shared model in Hub, then enable Local AI in this editor. Allow about 1.1 GB for the model, plus memory and power while in use. The guide works without it.

1. Open a photo, click Ask and type “My photo looks too yellow”. Choose Show me. In Layers select the picture thumbnail.
2. On Mac, move White balance in Adjustments a little. In the portable edition choose Color & Effects, Color and Temp. Adjust Temperature, then click Preview White Balance. Choose Apply or Cancel.
3. Check an object that should look gray or white. If the color cast gets stronger, try the other direction. Click Why? for an explanation, Ask about this for a follow-up, or Done to stop.

<a id="drag-and-drop-and-recovery"></a>
### Drag-and-Drop Workflows, Protected Open & Crash Recovery · `⌥⇧⌘S`

**Menu:** `File → Place Linked Asset… · File → Save Copy… (⌥⇧⌘S)`

**Drop images as Smart Linked Layers or New Tabs, protect legacy files, and survive crashes without data loss.**

Choose File → Open Recent to return to a project. Choose Save As (⇧⌘S) to keep working in a new XCF. Save Copy (⌥⇧⌘S) writes a separate file and keeps your current document active. Export Again reuses the last successful export for this tab and asks before replacing a file.

Use My presets in New Document to save a named size, resolution, precision, color space and background. To finish a session, choose File → Close All or right-click a tab to keep it open and review the others.

Dragging an image or layered project (.xcf, .psd, .psb) onto an empty NeuralChroma window opens it immediately as a new document tab. Dragging one or more images onto an already-open canvas triggers the Drop Choice Overlay, letting you pick between Place as New Layer (retaining full resolution as a smart linked layer) or Open as New Tab (preserving full layer hierarchy for .xcf, .psd, and .psb files).

NeuralChroma continuously writes atomic SHA-256 recovery checkpoints in the background under a single-instance manifest lock (with live-PID and CAS ownership guards so multiple windows never clobber each other's checkpoints) without modifying your original source file on disk. Long host inference, studio, and worker operations can be canceled cleanly without restarting a healthy engine; if you ever need Restart Engine, recovery checkpoints are preserved and native quit guards protect unsaved or uncertain edits across Cmd+Q, Dock Quit, and Window Close.

If a legacy .xcf file references an unavailable third-party GEGL operation, NeuralChroma opens it in Protected Mode with a clear Compatibility Report so you can inspect the artwork safely and save a Converted Copy (⌥⇧⌘S) without ever overwriting the original.

> [!IMPORTANT]
> **Safe Mode Protection:** After repeated unclean startups, NeuralChroma automatically engages Safe Mode (disabling optional background bridges and resetting workspace chrome cleanly) until startup completes healthy.

<a id="save-as-and-save-copy"></a>
### Save As and Save Copy · `⇧⌘S · ⌥⇧⌘S`

**Menu:** `File → Save As… · File → Save Copy…`

**Save As switches the active project to a new XCF. Save Copy leaves you editing the original.**

To make a client variant, choose Save As, enter a different name and check the tab before continuing. The next Save writes to the variant. Choose Save Copy instead to make a backup while you work on the master.

On Windows and Linux, use Ctrl+Shift+S for Save As and Ctrl+Alt+Shift+S for Save Copy. A protected project keeps its conversion safeguards. Save embedded Smart Object contents back to their parent before making a separate version of the project.

<a id="open-recent"></a>
### Open Recent

**Menu:** `File → Open Recent…`

**Reopen a file while keeping the current project open, or jump to its tab if it is already open.**

Choose a name from the list or search for it in the command palette. If the file moved, locate it at its new path. Remove a single entry or use Clear Recent to clear the list. Both actions leave the files on disk.

On a Mac you can also Control-click an image in Finder and choose Open With → NeuralChroma. Reopening the file uses the same import route, including for JP2, ICO and TGA images.

<a id="new-document-presets"></a>
### New Document presets · `⌘N`

**Menu:** `File → New Document → My presets`

**Save the starting settings for a recurring job, such as a product image or print layout.**

Set the units, width, height, resolution, precision, color space and background. Expand My presets, enter a name and save it. Choose the name the next time you create a document.

Select a saved preset to update or delete it. Presets stay on this device and store document settings only. To reuse artwork, open a master XCF and choose Save As.

<a id="close-all-tabs"></a>
### Close All and Close Other Tabs

**Menu:** `File → Close All… · File → Close Other Tabs…`

**Review several projects at once and choose which to save, discard or keep open.**

Right-click a tab and choose Close Other Tabs to keep it and any parent projects it needs. In the review, check each modified document before choosing Continue. Discard changes removes that tab’s recovery copy.

Close All saves nested Smart Object contents first, then saves the parent projects they changed. Save or keep a parent if you save its contents. Canceling a save keeps all tabs open. Earlier saves still stand. If another edit arrives during review, check the remaining tabs again.

---

<a id="interface-and-workspaces"></a>
## Chapter 2: Interface, Workspaces & Command Palette

*Floating glass chrome, WebGL2 GPU viewport, curated workspaces, canvas navigation, and ⌘K search + CLI bar*

<a id="studio-ui-anatomy"></a>
### Anatomy of the Studio Workspace · `Tab / ⌘0 / ⌘1`

**Menu:** `View → Reset Workspace & Panels · View → Toggle Focus Mode`

**Five calm, high-contrast zones built around an unobstructed 60fps WebGL2 canvas.**

NeuralChroma replaces cluttered multi-window floating palettes with five cohesive dark-glass surfaces: (1) Top Floating Tab & Action Bar (open documents, Undo/Redo, Histogram, Save, Export, AI/MCP status, Agent Hub, Voice Studio, Workspace Switcher, Search ⌘K, and Help), (2) Left Vertical Tool Rail with single-letter shortcuts, (3) Center Hardware-Accelerated WebGL2 Tile Viewport, (4) Right Unified Properties + Layers/Paths/History Inspector, and (5) Bottom Contextual Bar & Zoom/Document Telemetry Pill.

Press Tab to enter Focus Mode (hiding side chrome so your image commands 100% of the display). Switch between Comfortable and Compact Pro density from View → Toggle Compact Pro Mode, choose a curated Workspace Preset (Essentials, Photography, Graphic Design, Illustration, Retouching) from the top bar, or enable GPU Safe Mode (Solid Panels) in the Workspace popover if you want opaque non-blur panels on sensitive Windows 10/11 & NVIDIA RTX drivers.

Need a fresh start? Choose View → Reset Workspace & Panels to restore every panel width, split ratio, and dock immediately — never lose a tool panel again.

![NeuralChroma main studio workspace showing an Icelandic twilight architectural photograph with layers, blend modes, and floating toolbars.](images/02-main-workspace.jpg)
*Full Studio Workspace — Floating tab bar, left tool rail, 60fps WebGL2 canvas, unified Properties & Color/Effects quick-launchers, and hierarchical Layer Stack with thumbnails and live filter pills.*

<a id="command-palette-and-cli"></a>
### ⌘K Command Palette & > CLI Script Bar · `⌘K`

**Menu:** `Edit → Command Palette…`

**Find any tool, filter, color mode, or studio in milliseconds using plain English — or prefix with > to script directly.**

Press ⌘K (or click Search ⌘K in the top bar) to open NeuralChroma's central nervous system. Unlike rigid menu searches, the Command Palette understands natural-language synonyms: type 'magic wand', 'fuzzy', 'remove background', 'lightroom', 'cmyk', 'ink limit', 'arc text', 'merge', or 'patchmatch' and the exact tool rises to the top with its shortcut badge.

At the top of the palette, NeuralChroma displays Context-Sensitive Suggested Next Actions based on your current state (for example, lifting or masking when a selection is active, or expanding a cropped layer to canvas size).

Power users and AI agents can type a leading '>' character inside ⌘K to switch into the deterministic CLI Script Bar — executing direct worker commands such as `> blur 6`, `> opacity 75`, `> mode multiply`, or raw JSON protocol envelopes with instant feedback.

![NeuralChroma Command Palette open over the workspace listing categorized actions and shortcuts.](images/04-command-palette.jpg)
*⌘K Command Palette — Natural-language fuzzy search, Suggested Next Actions, shortcut hints, and the > CLI Script Bar.*

**Example ⌘K > CLI Script Bar Commands**
```text
> zoom fit
> tool brush
> opacity 80
> mode screen
> filter gegl:gaussian-blur stdDevX=8 stdDevY=8
> export png
```

<a id="canvas-navigation-and-view-modes"></a>
### Viewport Navigation, Rotation, Split Compare & Inspection Backdrops · `Space+Drag · ⌘0 · ⌘1 · ⌘R · ⌥[ / ⌥]`

**Menu:** `View → Rotate Canvas / Mirror / Split-Screen Before-After / Rulers`

**Fluid zoom/pan, non-destructive canvas rotation, mirror preview, 3×3 wrap tiling, rulers, guides, and split compare.**

Hold Space and drag anywhere to pan fluidly at 60fps. Mouse wheel zoom (`Ctrl+Wheel` / `Option+Scroll`), `⌘+`/`⌘−`, and HUD zoom buttons step cleanly through canonical Photoshop/GIMP stops (`100% → 125% → 150% → 200% → 300% → 400%`), while trackpad pinch and Scrubby Zoom (`Z` + drag) remain silky smooth around the cursor. Press ⌘0 for Zoom to Fit and ⌘1 for Actual Pixels (100%). At 200%+ zoom, the WebGL2 renderer automatically switches to nearest-neighbor sampling so individual pixel boundaries remain razor sharp. Holding `Option` or `Shift` updates tool cursors live (Zoom `+`/`−`, Selection `+`/`−`/`×`, Clone/Heal bullseye reticle).

Illustrators and retouchers can rotate the viewport non-destructively in 15° steps with ⌥[ and ⌥] (reset with ⌥0), horizontally mirror the view to check drawing proportions (View → Mirror Canvas View), or enable Seamless 3×3 Wrap-Around Tiling for game textures and repeating surface patterns.

Toggle Rulers (⌘R) and drag from any ruler edge to place horizontal or vertical Guides. Use View → Split-Screen Before / After Wipe to drag a live GPU scissor curtain comparing your edits against the captured snapshot, and cycle Inspection Backdrops (Checkerboard, Pure White, Pure Black, or Garment Swatch) to verify alpha edges.

| View Control | Shortcut / Menu | Purpose |
| --- | --- | --- |
| Zoom to Fit / 100% | ⌘0 / ⌘1 | Frame full canvas or inspect crisp 1:1 pixels |
| Pan Canvas | Space + Drag (or H) | Smooth 60fps viewport panning from any tool |
| Rotate Viewport ±15° | ⌥[ / ⌥] (Reset: ⌥0) | Non-destructive GPU rotation for natural pen angles |
| Mirror Horizontally | View → Mirror Canvas | Flip preview instantly to check anatomical symmetry |
| Split Before / After | View → Split-Screen Wipe | Interactive GPU scissor comparison curtain |
| 3×3 Wrap-Around | View → Wrap-Around Tiling | Paint seamless repeating textures across tile seams |
| Rulers & Guides | ⌘R | Toggle pixel rulers; drag guides from top/left rulers |

<a id="color-samplers"></a>
### Color Samplers · `Eyedropper · Shift-click`

**Menu:** `View → Color Samplers`

**Pin up to eight readings and compare them before and after a color correction.**

With the Eyedropper active, Shift-click a highlight, a midtone and a shadow. Open Color Samplers to compare each point’s initial and current composite sRGB values and see the current document RGBA values.

Remove individual points or choose Clear points. Points belong to the open tab and stay out of exported images.

<a id="reference-image"></a>
### Reference Image

**Menu:** `View → Reference Image`

**Keep a second image beside the canvas and sample colors from it.**

Load a reference, zoom to the area you need and click a color to sample it. The reference stays separate from your layers. Its displayed size is limited to 4096 pixels on the longest side.

The reference shares a panel with Navigator, Second View and Color Samplers. Closing it releases the loaded reference.

<a id="zoom-to-selection"></a>
### Zoom to Selection or Layer

**Menu:** `View → Zoom to Selection or Layer · Previous Zoom`

**Fit the active selection in the window, then return to the previous framing.**

Make a selection and choose Zoom to Selection or Layer. With no selection, the command fits the active layer. To fit a specific row directly, right-click it in Layers and choose Zoom to Layer.

Choose Previous Zoom to return to the earlier zoom and pan position. These view changes leave the image dimensions alone.

<a id="grid-guides-snapping"></a>
### Grid, Guides & Snapping

**Menu:** `View → Grid, Guides & Snapping…`

**Place guides precisely or lay out columns and rows with margins and gutters.**

Enter a guide position in pixels or use a percentage such as 50% to mark the center. For a layout, enter the row and column counts, margins and gutters. Check the positions and apply the guides.

Choose the Move tool’s snap targets independently. Use View to lock or hide guides. Save the XCF to retain guide positions. Grid display and snapping settings belong to the open tab.

<a id="pixel-grid"></a>
### Pixel Grid

**Menu:** `View → Pixel Grid`

**Check individual pixel boundaries when drawing icons, repairing edges or editing pixel art.**

Enable Pixel Grid and zoom to 500% or higher. Zoom out below the threshold to hide the lines temporarily. The grid is a viewing aid and does not appear in the export.

<a id="navigator"></a>
### Navigator

**Menu:** `View → Navigator`

**Move around a large canvas while keeping the main view zoomed in.**

Click a destination in the overview to center the main canvas there. Drag across the overview to pan. The outline tracks the current viewport as you zoom, rotate or mirror the view.

Use Navigator to move the main canvas. Choose Second View to inspect a different framing independently.

<a id="second-view"></a>
### Second View

**Menu:** `View → Second View`

**Check the whole composition while working on a detail, or inspect the detail at 100%.**

Open Second View and pan or zoom its preview independently. Keep the main canvas at the scale you need for editing. At 100% the preview reads full-resolution pixels from the same document.

The preview refreshes when you commit an edit or undo it. To bring in an unrelated image for comparison, choose Reference Image.

---

<a id="selection-and-direct-transform"></a>
## Chapter 3: Selection, Marching Ants & Direct Transform

*Figma-grade direct manipulation, live Smart Guides, animated marching ants, click-to-deselect, and neural masking*

<a id="universal-move-and-smart-guides"></a>
### Universal Move, Direct Transform & Live Smart Guides · `V`

**Menu:** `Tools → Move & Transform (V) · Edit → Free Transform`

**Hover outlines, resize/rotate handles, explicit Move Target modes, and Figma-style magenta Smart Guides with pixel gap badges.**

GIMP's #1 historical usability pain point was unpredictable dragging and hidden transform modes. NeuralChroma's Move & Transform tool (V) makes manipulation completely transparent: hovering any visible layer displays a crisp blue outline and name tag; selecting a layer reveals 8 transform handles plus corner rotation zones outside each corner.

Choose the Move tool’s snap targets in View → Grid, Guides & Snapping. When enabled, Smart Guides snap edges and centers to the canvas boundaries, canvas midpoints, user guides, and every visible sibling layer. Active snap axes glow in crisp magenta hairlines, accompanied by live magenta distance pills showing the exact pixel gap to neighboring layers. Hold Alt while dragging to temporarily bypass snapping, or hold Shift to constrain movement horizontally/vertically.

The bottom contextual pill exposes explicit Move Target Modes: Auto (clicks directly pick the top opaque layer under your cursor — never accidentally dragging a background photo through transparent pixels of a text layer!), Active Layer, Selection Pixels (lifts and moves selected pixels cleanly), and Selection Outline (repositions the marquee without cutting pixels).

> [!TIP]
> **Multi-Layer Selection & Alignment:** Shift-click or ⌘-click multiple layers in the Layer Tree (or on canvas) to move, align (Left / Center / Right / Top / Middle / Bottom), distribute, group (⌘G), or merge (⌘E) them simultaneously.

<a id="marquees-marching-ants-and-deselect"></a>
### Selection Tools, Animated Marching Ants & Click-to-Deselect · `M · L · W · ⇧W · Q · ⌘D · ⇧⌘D · ⇧⌘I`

**Menu:** `Select → All (⌘A) · Deselect (⌘D) · Reselect (⇧⌘D) · Invert (⇧⌘I) · Lift to Layer`

**Rectangular, Elliptical, Freehand & Polygonal Lasso, Magic Wand, animated marching ants, and Photoshop click-to-deselect.**

After Deselect, press ⇧⌘D to recall the selection. It follows image flips, rotations and resizes. A crop keeps only the part inside the new canvas. Use Save Selection to keep a selection in your XCF after closing the document.

NeuralChroma includes Rectangular Marquee (M), Elliptical Marquee, Freehand Lasso (L), Polygonal Lasso (click vertices, Backspace pops the last vertex, Enter or double-click closes), and Magic Wand (W, with Contiguous or All Matching, Tolerance and Sample Merged).

Every active selection renders with classic dual-contrast animated Marching Ants that smoothly march along exact rectangular, elliptical, or polygonal contours. Just like Photoshop, clicking once inside or outside an active selection without dragging immediately deselects it (you can also press ⌘D or Esc).

Press W for the Magic Wand. Shift+W cycles through Quick Selection, Object Selection and the wand. Brush across visible details with Quick Selection. A higher tolerance accepts more color variation. Hold Shift to add or Option to subtract when a selection exists.

For Object Selection, hover to preview detected subjects on supported Macs. Click a subject or drag a box around it. If the Mac finds no subject, the editor looks for contrast with the background. Include a little background in the box. Both tools use the visible composite.

Choose Select → Magnetic Lasso Tool or cycle the lasso with L. Trace the boundary and release to close the loop. Width sets how far the lasso searches for contrast. Use a narrower width near closely spaced edges.

Start with a rough selection, then choose Select → Refine Edge Brush. Brush across the red boundary to recover fine detail. [ and ] change brush diameter. Radius controls the distance sampled on either side. Refine Hair uses that radius around the full selection. It works best with a distinct foreground and background. Choose Done to leave the overlay.

Press Q to enter Quick Mask. Red covers unselected areas. Starting with an empty selection makes the whole canvas red. Use a brush or pencil to paint white to select and black to hide. X switches between them. The eraser removes coverage. Adjust overlay opacity or enable Grayscale to inspect soft edges. Press Q again or choose Done to return to the artwork. Undo reverses individual strokes.

Use Select → Save Selection to store a named alpha channel. Select → Load Selection restores it, with optional inversion. Choose Replace, Add, Subtract or Intersect when loading or saving into an existing channel. XCF and layered PSD and PSB exports retain saved channels. The temporary Quick Mask display is excluded from exports.

Choose Select → Alpha Channels to create, duplicate, rename, invert or delete a mask. Edit on Canvas opens its grayscale view. An active selection limits painting on a named channel, so press ⌘D to work across the whole channel.

Press ⇧⌘D to restore the last deselected area in the current tab. Select → Modify lets you enter pixel amounts for Expand, Contract, Smooth, Feather and Border. Transform Selection scales and rotates the mask around its center, then moves it by the offsets you enter. Layer pixels stay in place.

Hold Shift while drawing to Add to selection, Option/Alt to Subtract, and Shift+Option/Alt to Intersect — with true multi-contour marching ants (disjoint islands and inner holes), live `+`/`−`/`×` cursor badges, and cached selection contours so complex masks never stall subsequent edits. Whenever a selection is active, the floating Selection Action Bar stacks cleanly above your active Tool Options HUD with one-click Generative Fill (⌘/), Mask Background, Feather, Grow, Shrink, Invert, Lift Selected Pixels to Layer, Outline Selection, and Deselect.

![NeuralChroma canvas with an active marching-ants selection around the cobalt coupe and the floating Selection Action Bar beneath.](images/03-selection-marching-ants.jpg)
*Active Selection with Animated Marching Ants — Contextual Selection Bar offering one-click Generative Fill, Mask Background, Feather, Grow, Shrink, and Deselect.*

<a id="neural-select-and-refine-edge"></a>
### Select Subject, Select Sky, Range Masks & Select and Mask (Refine Edge) · `⌥⌘R`

**Menu:** `Select → Select Subject · Select Sky · Select & Mask / Refine Edge… (⌥⌘R) · Luminosity / Hue Range Mask…`

**One-click local neural cutouts, luminosity/hue range masks, and hair-grade edge refinement with color decontamination.**

Isolate foreground subjects or skies in a single click via Select → Select Subject / Remove Background or Select → Select Sky. Both create non-destructive layer masks so you can refine or invert them anytime.

Open Select & Mask / Refine Edge (⌥⌘R) to polish hair, fur, glass, and tricky silhouettes with live Smooth, Feather, Edge Contrast, Shift Edge (contract/expand matte), and Color Decontamination sliders that strip background halo fringes cleanly.

For precision tonal grading, open Select → Luminosity / Hue Range Mask to target Highlights, Midtones, Shadows, Skin Tones, Sky Blues, or Foliage automatically with feathered falloff.

<a id="crop-ratios"></a>
### Crop ratios and portrait swap · `C`

**Menu:** `Crop → Aspect ratio`

**Constrain a crop to the original proportions, a preset or a custom width and height ratio.**

Choose Original to keep the photograph’s proportions or Custom to enter a pair of values. For a portrait, enter 4 and 5. Use ⇄ to switch to 5 by 4 without retyping. Drag the crop to frame the subject, then apply it.

The ratio controls shape. Use Image Size after cropping if the finished file also needs exact pixel dimensions.

Image Size warns when a layer would shrink to zero pixels or a growing layer would need more than 128 MiB, including pixels outside the canvas. Choose a different size or check Resize anyway to continue. Save a copy first if you need to keep tiny layers.

<a id="straighten"></a>
### Straighten a horizon

**Menu:** `Image → Straighten… · Crop → Straighten`

**Use a horizontal or vertical edge in the photograph to measure the rotation.**

Drag a line along a horizon, door frame or other edge that should be level or upright. Fine-tune the angle and choose Straighten. The canvas keeps its dimensions and clips rotated edges. Inspect the corners before cropping.

Use unlocked raster artwork. If text, linked artwork or other editable layers prevent rotation, keep your master and work on a flattened copy.

<a id="hide-selection-edges"></a>
### Hide selection edges · `⇧⌘H`

**Menu:** `View → Show / Hide Selection Edges`

**Hide the marching ants while you inspect a boundary. The selection still limits your edits.**

Press Shift+Command+H on Mac or Ctrl+Shift+H on Windows and Linux. Repeat the shortcut or click the hidden-edges indicator to bring the outline back. To remove the selection itself, choose Deselect.

<a id="wand-all-matching"></a>
### Magic Wand and All Matching · `W`

**Menu:** `Magic Wand → Contiguous / All Matching`

**Select every patch of a similar color, including areas separated by other pixels.**

Click Contiguous to switch to All Matching. Click a color and check all matching regions, such as the disconnected areas inside several letters. Adjust tolerance and try again if the selection includes too much.

Use Sample Merged to compare the visible composite. Switch back to Contiguous when the selection should stop at a break in the color.

<a id="fixed-marquee"></a>
### Fixed Size and Fixed Ratio marquees · `M`

**Menu:** `Rectangle or Elliptical Marquee → Constraint`

**Place a selection with exact dimensions or keep its proportions while dragging.**

Choose Fixed Size, enter width and height in pixels and click to place the selection. Choose Fixed Ratio to control the shape while dragging. Equal values with Elliptical Marquee give you a circle.

Hold Shift to add to an existing selection or Option (Alt) to subtract. Choose Free to draw without a size or ratio constraint.

---

<a id="layers-masks-and-nondestructive-stack"></a>
## Chapter 4: Layers, Masks, Styles & Non-Destructive Stacks

*Full Photoshop-grade layer management, clipping masks, adjustment layers, fx styles, live GEGL filters, and history*

<a id="layer-comps-and-fills"></a>
### Layer Comps and editable fills

**Menu:** `Layer → Layer Comps · Layer → New Fill Layer`

**Keep several arrangements and change a fill independently of its mask.**

Open Comps next to Layers. Name the first comp, choose which properties to remember and click Create. Use New comp for each additional version. Apply recalls the saved properties. Choose a name and click Update to replace its settings with the current ones.

Visibility records which layers are shown. Position records layer offsets. Cropping, resizing, flipping or rotating the canvas updates saved positions in every comp. Appearance records opacity, blend and compositing settings, clipping and whether a mask is enabled. Comps share the same pixels, masks and effect parameters. Added layers keep their current settings and deleted layers are skipped.

Choose Layer → New Fill Layer to create a solid color, linear or radial gradient, or repeating pattern. An active selection can become the layer mask. Use Customize stops for gradients with up to 32 colors. For pattern tiles choose a built-in design or a PNG or JPEG. The editor fits large images within 512 × 512 pixels.

Click Fill beside the layer name to reopen its settings. To paint directly on the pixels, choose Layer → Rasterize Fill Layer. Save as XCF to preserve editable fills and layer comps. PSD and PSB exports contain the current arrangement and rendered fill pixels.

<a id="channel-blending"></a>
### Apply Image and Calculations

**Menu:** `Image → Apply Image · Image → Calculations`

**Use color components, masks and saved alpha channels to blend artwork or build a selection.**

Apply Image combines a source with an unlocked pixel layer, a layer mask or a saved channel. An active selection limits the edit. Choose a same-size open document, then a layer or the merged image and a channel. Preserve transparency keeps the target layer’s alpha unchanged.

Calculations combines two single-channel sources. For a luminosity mask, choose Gray for both sources and Multiply, then save the result as a new channel. Use Select → Alpha Channels to inspect it or load it as a selection. Choose Selection to use the result immediately.

Invert flips a source before blending. Add and Subtract divide the sum or difference by Scale and then add Offset, expressed on a 0–255 scale. Opacity blends that result with the base channel.

<a id="layer-types-and-photoshop-operations"></a>
### Layer Types & Photoshop-Familiar Operations · `⇧⌘N · ⌘J · ⌘E · ⇧⌘E · ⌥⇧⌘E · ⌘G`

**Menu:** `Layer → New Layer (⇧⌘N) · Merge Down (⌘E) · Merge Visible (⇧⌘E) · Stamp Visible (⌥⇧⌘E)`

**Raster, Text, Vector Shape, Linked Smart Asset, Adjustment, and Group layers with full merge/copy/stamp shortcuts.**

Select one layer or adjacent layers in the same group and choose Layer → Smart Objects → Convert to Smart Object. Click the SO badge or choose Edit Contents. Edit the layers in the new tab and press ⌘S to update every shared instance in the parent document. Save the parent as XCF to write those changes to disk.

Duplicate Shared Instance keeps a common source. New Smart Object via Copy makes an independent source. In Properties, use Replace Contents to embed a copy of another open document. Apply Scale sizes the instance from its native source. Imported objects use their preview until you save their contents. Rasterize turns only the selected instance into pixels.

The right-hand Layers panel supports Raster Layers, Live Editable Text Layers, Editable Vector Shape Layers, Retained Linked Smart Assets, Live Adjustment Layers, and nested Layer Groups. Filter pills at the top of the panel (All, Type, FX, Mask, Lock) plus instant name search let you tame 100-layer compositions effortlessly.

Every core Photoshop muscle-memory action works natively: ⌘J duplicates the active layer (or lifts the active selection as Layer via Copy), ⇧⌘J performs Layer via Cut, ⌘G groups selected layers, ⌘E merges down or merges all multi-selected layers, ⇧⌘E merges all visible layers, and ⌥⇧⌘E stamps a merged composite onto a brand-new top layer while keeping all source layers intact.

Merge Group and Rasterize Layer keep the layers outside a group separate. Some Pass Through groups use the layers below to calculate their colors. If the command stops, switch the group to Normal and check the result. To keep the original blend and all your layers, use Stamp Visible instead.

To eliminate GIMP's infamous cropped-layer boundary confusion, NeuralChroma enables Automatic Layer Expansion by default and offers one-click Expand Layer to Canvas and Enable Transparency (Add Alpha Channel) right inside the Properties panel and Layer menu.

| Action | Shortcut | Behavior |
| --- | --- | --- |
| New Layer | ⇧⌘N | Creates a transparent raster layer above the active target |
| Layer via Copy / Duplicate | ⌘J | Duplicates layer, or copies active selection onto a new layer |
| Layer via Cut | ⇧⌘J | Cuts active selection pixels onto a new layer |
| Merge Down / Selected | ⌘E | Merges multi-selected layers together, or merges down into layer below |
| Merge Visible | ⇧⌘E | Merges all visible layers into one |
| Stamp Visible | ⌥⇧⌘E | Creates a new merged composite layer at top without destroying originals |
| Group / Ungroup | ⌘G / ⇧⌘G | Organizes selected layers into a collapsible folder |
| Solo Layer Visibility | ⌥Click Eye | Toggles solo visibility on a single layer; ⌥Click again restores |

<a id="masks-clipping-and-blend-modes"></a>
### Layer Masks, Clipping Masks & Blend Modes · `⌥Click Layer Border`

**Menu:** `Layer → Add Layer Mask · Create / Release Clipping Mask`

**Non-destructive transparency masks, ⌥Click clipping masks, and full Porter-Duff & photographic blend modes.**

Click the Mask icon at the bottom of the Layers panel (or Layer → Add Layer Mask) to attach a non-destructive grayscale mask. White reveals pixels; black hides them; gray creates smooth translucency. The Properties breadcrumb always shows whether you are editing `Layer / Pixels` or `Layer / Mask · White reveals` so you never paint on the wrong target accidentally.

Attach a Clipping Mask (Layer → Create / Release Clipping Mask, or right-click a layer) to constrain a layer's visibility strictly to the opaque silhouette of the base layer directly beneath it — ideal for shading, colorizing logos, or placing textures inside text.

Change Blend Mode (Normal, Multiply, Screen, Overlay, Soft Light, Hard Light, Color Dodge, Color Burn, Darken, Lighten, Difference, Exclusion, Hue, Saturation, Color, Luminosity, and Pass-Through for groups) and scrub Opacity with live real-time GPU feedback.

<a id="adjustment-layers-styles-and-live-filters"></a>
### Adjustment Layers, Layer Styles (fx) & Non-Destructive GEGL Filters

**Menu:** `Layer → New Adjustment Layer · Layer Styles (fx)… · Filter → …`

**Stack editable Curves, Levels, Hue/Sat, B&W, Drop Shadow, Stroke, Glow, Bevel, and live GEGL filters.**

Choose Layer → New Adjustment Layer to change the visible artwork below. Paint the adjustment’s white mask with black to hide the correction locally. Gradient Map lets you pick shadow and highlight colors, reverse them and apply the new colors. Posterize and Threshold have editable controls in Properties.

To paint directly on an adjustment or apply its mask permanently, choose Layer → Rasterize Layer first. This captures the correction as pixels. Later changes to the layers below no longer update it. Undo restores the live adjustment.

Select a filter under its layer. In Properties, adjust its blend mode and opacity, then choose Apply. Use the arrows to move a filter up or down. Paint Filter Mask opens a separate tab for the entire stack. Paint black to hide, white to reveal or gray to soften. Press ⌘S, then save the parent project. From Selection replaces the filter mask with the current selection.

Rasterize Layer bakes visible filters through their shared filter mask. It keeps the layer mask and clipping separate, so releasing clipping can still reveal hidden pixels. If you keep disabled filters, the shared filter mask stays with them.

Open Levels with ⌘L or choose Layer → New Adjustment Layer → Levels. Set the black and white points from 0 to 255. Gamma changes the midtones. Choose Red, Green or Blue to adjust a single channel. Reset changes only the selected channel. Existing projects using the older Levels filter keep their original controls.

In Layer Styles, Blend If can use Gray, Red, Green and Blue together. Drag the split handles or enter values for This Layer and Underlying Layer. The inner handles bound the fully visible range. The outer handles set where the layer disappears. Reset clears the current channel. Reset all clears all four. Save Current as Preset stores the settings locally.

Use Minimum to expand dark areas, Maximum to expand light areas or Median to reduce speckling. The three share the Radius control. A custom percentile exports as Median in a layered Photoshop file.

PSD and PSB can carry Gaussian Blur, Motion Blur, Unsharp Mask, Median, High Pass, Invert, Levels, Curves, Brightness/Contrast, Mosaic, Minimum and Maximum as Smart Filters. A filtered pixel layer becomes an embedded image. White Balance stays editable in XCF. Check the export notes for other limits and keep your XCF master.

Layer → Copy Layers to Document transfers selected layers to another open tab with masks, live effects and editable text. Use Copy Layer Style and Paste Layer Style to transfer just the effects. Press ⌘F to repeat your last live filter on the active target.

Open Layer Styles (fx) to stack live Stroke (Inside/Center/Outside), Drop Shadow, Inner Shadow, Outer Glow, Inner Glow, Bevel & Emboss, Color Overlay, and Gradient Overlay on any text, shape, or raster layer.

Every GEGL filter applied from the Filter menu or Properties Quick-Effects grid (Exposure, Curves, Levels, Gaussian Blur, Motion Blur, Unsharp Mask, High Pass, Denoise, Film Grain, Pixelate, Drop Shadow) is stored as an editable non-destructive filter pill underneath its layer — toggle its eye icon, click to re-edit parameters anytime, or delete it cleanly. Switch to the History tab in the right inspector to jump back to any revision.

<a id="layer-alpha-position-locks"></a>
### Lock Transparency and Lock Position

**Menu:** `Layers → Alpha · Position`

**Protect a silhouette while recoloring it, or pin artwork in place while editing its pixels.**

Select one or more layers. Enable Alpha to preserve transparency as you paint. If it is unavailable, check that the selected layers have an alpha channel. Try a broad stroke across an edge to see the effect. Turn Alpha off before erasing, clearing, cutting, or moving selected pixels. You can still copy pixels or edit an unlocked layer mask.

Enable Position to prevent movement. The locks work independently. Turn Position off before moving the layer again.

<a id="reorder-selected-layers"></a>
### Reorder selected layers together

**Menu:** `Layers → Drag selected rows`

**Move several rows in the layer stack without changing their relative order.**

Clear any layer filters, select the rows, then drag a selected row to the new insertion point. The stack order determines the order after the drop, even if you selected the rows from bottom to top.

A selected group moves with its children. Drop the rows back in their original position to leave the stack and redo history unchanged.

<a id="layer-color-labels"></a>
### Color labels and layer filters

**Menu:** `Layers → Color label`

**Tag related layers and groups, then narrow the Layers panel to the rows you need.**

Select the layers that need review and assign a color label. Choose that color in the Layers filter. Parent groups stay visible so you can see where each match belongs.

Clear the filter to see the full stack or reorder layers. XCF saves the labels. They do not change the colors of the artwork.

<a id="copy-move-layer-mask"></a>
### Copy or move a layer mask

**Menu:** `Layer → Copy Layer Mask · Paste Layer Mask`

**Reuse a pixel mask on another layer in the same document.**

Select the source layer and choose Copy Layer Mask. Select the destination and choose Paste Layer Mask. The app reads the source at paste time, so edits you make before pasting are included.

You can also drag a mask thumbnail to move it. Option-drag on Mac or Alt-drag on Windows and Linux to copy it. Check the destination before confirming replacement of an existing mask.

Masks stay aligned to the canvas. A disabled mask stays disabled. Layers with the same size and position keep editable Density and Feather settings. When the bounds differ, the visible mask pixels are clipped or padded with black and become the new starting point.

<a id="layers-here"></a>
### Layers Here · `Shift+F10`

**Menu:** `Move → Right-click canvas → Layers Here`

**Choose a layer underneath overlapping artwork without hiding the layers above it.**

Right-click the part of the design you want to edit with Move active. Open Layers Here and use the thumbnails and group paths to distinguish visible layers at that point.

For keyboard access, press Shift+F10. The menu uses the pointer position or the center of the canvas if no pointer position is available.

<a id="mask-density-feather"></a>
### Mask Density and Feather

**Menu:** `Layer → Mask Density and Feather…`

**Reduce how much a pixel mask hides or soften its edge without repainting it.**

Select a layer with a pixel mask. Lower Density to reveal some of the hidden artwork. Increase Feather to soften the transition in pixels. Apply the settings, then reopen the dialog to fine-tune them.

On a Smart Object or fill layer, edit the mask without unlocking the artwork. Each Smart Object instance can have its own mask. To apply a mask permanently to generated pixels, rasterize the layer first.

XCF retains the unmodified source for editable masks up to 64 MiB. To paint on that original, reset to 100% density and zero feather and apply first. Painting directly on an adjusted mask makes the painted result the new starting point. The controls reopen at 100% and zero so the adjustment is not applied twice.

---

<a id="painting-and-retouching"></a>
## Chapter 5: Painting, Retouching & Brush Engine

*Krita-grade painting dynamics, stroke stabilizer, mandala symmetry, .abr Photoshop brushes, and retouching*

<a id="brush-retouch-and-vector-tools"></a>
### Complete Painting, Retouching & Shape Toolkit · `B · E · S · J · O · G · U · P · I · [ / ] · X · D`

**Menu:** `Left Tool Rail · View → Krita Radial Brush Palette (⇧Q)`

**Brush, Pencil, Eraser, Clone Stamp, Healing, Dodge/Burn, Smudge, Bucket, Gradient, Shapes, Eyedropper, and Pen.**

NeuralChroma ships a full raster & vector toolkit with standard single-letter shortcuts: Brush (B), Eraser (E), Pencil, Clone Stamp (S — Option-click anywhere to set the clone source reticle), Healing Brush (J), Dodge/Burn (O), Smudge, Paint Bucket (G, with Tolerance & Sample Merged), Gradient (Linear, Radial, Bilinear, Conical), First-Class Editable Shapes (U — Rectangle, Rounded Rectangle, Ellipse, Line, Arrow, Star/Polygon with live fill/stroke/corner radius), Pen/Vector Path (P — convert paths to selections or stroke them cleanly), and Eyedropper (I).

Use the Vector Shape controls to change colors, outlines, and geometry. Painting, cutting, or moving pixels directly on a shape converts it to a raster layer. Undo that edit to restore the shape controls. Paint on a separate layer or edit the mask to keep the shape editable.

Press [ and ] to shrink or grow brush diameter instantly, X to swap Foreground/Background colors, and D to reset colors to pure Black & White. Click the foreground color swatch to open the Studio Color Picker with interactive HSV/HSL wheel, Hex/RGB/CMYK readouts, harmony swatches, and recent color history.

<a id="krita-engine-symmetry-and-abr"></a>
### Stroke Stabilizer, Pressure Curves, Radial Symmetry & Photoshop .ABR Brushes · `⇧Q`

**Menu:** `View → Krita Radial Brush Palette (⇧Q) · Symmetry Modes`

**Silky ink smoothing, tablet pressure curves, 12-axis mandala symmetry, Shift+Q radial palette, and .abr import.**

Press Shift+Q anywhere on the canvas to summon the Krita-style Radial Brush Palette right beneath your cursor — switch brush presets, adjust diameter/opacity, pick colors, or toggle symmetry without breaking flow.

Dial in Stroke Stabilizer (0%–92%) for ultra-clean vector-smooth inking with a mouse or stylus, choose Soft / Linear / Firm stylus pressure curves, and enable live Symmetry Guides (Vertical Mirror, Horizontal, 4-Way Quad, or 6/8/12-Axis Radial Mandala) so every brushstroke mirrors in real time.

Choose File → Import Photoshop Brushes (.abr)… or View → Brush Library. Search the full library by name, filter by pack, and select a tip. Save and use stores its settings and mask locally. It keeps Eraser active if selected, otherwise it activates Brush. Removing a preset leaves the original file untouched. The Q palette gives quick access to four tips and the library.

Spacing sets the distance between stamps as a percentage of brush size. Scatter varies placement. Size and opacity jitter vary each stamp. You can assign pressure to size, opacity or both. Sampled tips use the original edge softness. For a generated brush, adjust hardness. Choose Round brush to leave the imported preset.

For magazine-grade portrait skin retouching, run Filter → Frequency Separation to split High-Frequency texture (Linear Light) from Low-Frequency color/tone in one click.

<a id="new-retouch-layer"></a>
### Clone and Heal on a new retouch layer · `S · J`

**Menu:** `Clone or Heal → New Retouch Layer`

**Sample visible artwork and put the repair on a separate transparent layer.**

Choose Clone (S) or Heal (J) and click New Retouch Layer. This creates a blank layer and selects All Visible. Option-click a clean source area (Alt-click on Windows or Linux), then paint over the distraction. Toggle the retouch layer’s eye to compare.

All Visible includes visible color adjustments. Hide a grade first if you want to sample ungraded pixels. Choose Current Layer to restrict the source to the active layer.

<a id="average-eyedropper"></a>
### Eyedropper sample area · `I`

**Menu:** `Eyedropper → Sample area`

**Average a patch of color to avoid picking a single grain or compression artifact.**

Choose a single pixel for pixel art or an exact swatch. Try 3 × 3, 5 × 5 or 11 × 11 on a noisy photograph, then click to sample. Keep the patch inside one material so the average does not pull in a neighboring color.

<a id="bucket-close-gap"></a>
### Bucket fill with Close Gap and Grow · `G`

**Menu:** `Bucket → Close Gap · Grow`

**Fill enclosed line art even when small breaks interrupt the outline.**

Put a color layer under the ink and sample the merged image. Click well inside the intended region. If color escapes through a narrow break, undo, raise Close Gap a little and fill again.

Increase Grow to tuck the fill under the ink and remove a pale fringe. Check tight corners at high zoom. Set both values to zero for ordinary bucket filling.

<a id="temporary-eraser"></a>
### Temporary Eraser · `Hold E`

**Hold E for a quick correction, or tap it to keep the Eraser active.**

While painting, hold E, erase the stray mark and release E to return to the previous tool. If you release the key during a stroke, the tool switches back when the stroke ends.

---

<a id="color-modes-cmyk-and-hdr"></a>
## Chapter 6: Color Modes, Wide-Gamut ICC, CMYK Print & 32-Bit HDR

*RGB, live ICC CMYK Soft-Proofing, Grayscale, Indexed Color, 16/32-bit Linear HDR, EV scrubber, and GPU gamut warnings*

<a id="color-modes-bit-depths-and-profiles"></a>
### Color Modes, Bit Depths & Studio ICC Profiles

**Menu:** `Image → Color Mode, HDR & CMYK Profiles…`

**Choose a color mode, reduce an image to a palette, or change per-channel precision.**

Open Image → Color Mode, HDR & CMYK Profiles… (or click the bit-depth badge in the bottom status strip) to control your document's complete color pipeline.

Color Modes include RGB Color (full color editing), CMYK Print (Live ICC Soft-Proofing powered by libgimpcolor's LittleCMS2 gimp_color_transform_new_proofing so your screen accurately previews Coated FOGRA39 / US Web Coated SWOP v2 press ink response while preserving full filter compatibility), Grayscale, and Indexed Color.

Choose Indexed Color… from the Image menu to preview a limited palette on the visible image. Choose Adaptive for a maximum of 2–256 colors, a grayscale ramp, black and white, web-safe colors, or a set of swatches. Load an ACO, ASE or GPL file, or choose Custom and paste hex colors. Use as custom copies the preview swatches into an editable table.

Choose None for crisp pixel art, Floyd–Steinberg for smooth gradients, reduced bleed to limit color fringes, or Pattern for a regular texture. Transparency dithering simulates partial coverage. Dithering text rasterizes it. Convert applies the settings to all layers in one undo step.

Indexed Color requires 8-bit non-linear precision and ungrouped layers. Choosing 8-bit per channel alone keeps the current color mode. You can reopen Indexed Color to change the palette, but a larger palette cannot recover discarded colors.

Image → Color Table updates every pixel that uses the chosen palette entry. Export Image defaults to PNG-8 for indexed documents. File → Save for Web compares an 8-bit RGBA PNG with an indexed PNG and reports encoded sizes. Transparency uses one slot and can be dithered. Choose Adaptive to rebuild the palette. PNG-8 supports up to 64 megapixels and omits EXIF and XMP.

Quick Export reuses this session’s last successful export settings and asks where to save. Without a previous export it uses PNG-8 for indexed documents and PNG for other images.

Bit Depths span 8-bit/ch (web & lightweight graphics), 16-bit Integer/ch (banding-free photography & print), 16-bit Half-Float Linear (HDR / EXR), and 32-bit Float Linear (unclamped VFX & cinema HDR). Assign or convert across 9 studio ICC profiles: sRGB, Display P3, DCI-P3 Cinema, Adobe RGB (1998), ProPhoto RGB, Rec.2020 HDR, ACEScg Linear, Coated FOGRA39 CMYK, and US Web Coated SWOP v2 CMYK.

![NeuralChroma Color Profile, HDR, and CMYK Soft-Proofing dialog open over a 32-bit HDR document.](images/05-color-modes-hdr.jpg)
*Color Mode, HDR & CMYK Profiles Studio — Switch color modes, bit depths up to 32-bit Float Linear, wide-gamut ICC spaces, and live CMYK press soft-proofing.*

| Bit Depth / Mode | Precision Key | Best Used For |
| --- | --- | --- |
| 8-bit sRGB | u8-non-linear | Web UI, social assets, lightweight graphics |
| 16-bit Perceptual | u16-non-linear | High-bit photography, smooth gradients, CMYK print prep |
| 16-bit Half-Float HDR | half-linear | HDR compositing, EXR exchange, cinema stills |
| 32-bit Float Linear | float-linear | Unclamped HDR lighting, VFX plates, Radiance .hdr export |
| CMYK Live ICC Proof | Soft-Proofing | Offset/magazine print color accuracy before CMYK TIFF/JPEG export |

<a id="hdr-ev-scrubber-and-gamut-warning"></a>
### WebGL2 HDR Display EV Scrubber, CMYK Gamut Warning & Scopes · `⇧J (Clipping)`

**Menu:** `View → Toggle HDR Display EV Exposure Preview · Show CMYK Out-of-Gamut Neon Warning · Live RGB Histogram`

**Inspect highlight headroom from -4.0 EV to +4.0 EV on GPU and spot unprintable CMYK neon pixels live at 60fps.**

Whenever you edit a 16-bit Half-Float or 32-bit Float Linear HDR document (or toggle View → Toggle HDR Display EV Exposure Preview), a floating HDR EV HUD appears above the bottom bar. Drag the EV slider from -4.0 EV to +4.0 EV to inspect deep shadow detail or overbright specular highlights purely in the WebGL2 fragment shader without modifying a single pixel of your image.

Click CMYK Gamut in the HUD (or View → Show CMYK Out-of-Gamut Neon Warning) to activate NeuralChroma's real-time GPU gamut detector: luminous greens, electric blues, cyans, and hyper-saturated magentas that exceed physical CMYK press ink gamut flash in a clear magenta-gray zebra overlay.

Press ⇧J (View → Show Shadow / Highlight Clipping Warnings) to paint blown highlights red and crushed shadows blue, and open View → Live RGB Histogram & Scopes to monitor real-time RGB + Luminance distributions as you grade.

---

<a id="develop-studio-and-color-grading"></a>
## Chapter 7: Camera RAW & Develop Studio

*Lightroom-caliber Basic + Dehaze + Clarity, 8-Channel HSL Color Mixer, Split Toning, Gradient Maps, HDR Tone Mapping & 3D LUTs*

<a id="develop-studio-panels"></a>
### Basic, Dehaze, Clarity, 8-Channel HSL, Split Toning & HDR Tone Mapping

**Menu:** `Filter → Camera RAW & Develop Studio (HSL, Dehaze, HDR)…`

**Grade any photo or HDR layer non-destructively with instant before/after comparison and full-resolution commit.**

Open Filter → Camera RAW & Develop Studio for a unified Lightroom-style photographic grading suite organized into four crisp tabs:

1. Basic: Exposure (EV), Contrast, Atmospheric Dehaze (cuts fog/haze and deepens distant skies), Midtone Clarity (edge-aware local punch), Vibrance (protects skin tones while lifting muted colors), and White Balance Temperature & Tint.

2. 8-Ch HSL: Independently sculpt Hue, Saturation, and Luminance across 8 precision color bands — Red, Orange (skin tones), Yellow, Green (foliage), Aqua, Blue (skies/water), Purple, and Magenta.

3. Split / Grad: Apply cinematic Split Toning (separate shadow and highlight tints) or Editorial Gradient Maps (Cyanotype, Cyber Neon, Warm Archive, Silver Chrome, Editorial Coral, or custom 3-stop ramps).

4. HDR Tone: Compress wide dynamic range into lush cinema highlights with ACES Filmic, Reinhard Photographic, or Drago Logarithmic tone mapping. Hold Compare Original at any time, then click Commit as New Layer (100% non-destructive) or Apply to Layer.

![NeuralChroma Camera RAW and Develop Studio dialog displaying Exposure, Contrast, Dehaze, Clarity, Vibrance, Temperature, and Tint controls alongside a live preview.](images/06-develop-studio.jpg)
*Camera RAW & Develop Studio — Live preview over the Iceland Pavilion photo with Basic/Dehaze, 8-Channel HSL, Split Toning & Gradient Maps, and ACES/Reinhard/Drago HDR Tone Mapping.*

<a id="luts-color-wheels-and-color-match"></a>
### 3D LUTs (.cube), 3-Way Color Grading Wheels, Visual Presets & Color Match

**Menu:** `Filter → 3D LUT Color Grade (.cube)… · 3-Way Color Grading Wheels… · Visual Look Presets Strip… · Super Resolution & Match Color…`

**Load cinema .cube LUTs, grade Lift/Gamma/Gain wheels, browse live look thumbnails, or match any reference photo.**

Choose Filter → 3D LUT Color Grade (.cube)… to load a 3D .cube file or try a preset. Adjust the strength and use a new layer to keep the original pixels. The reader honors DOMAIN_MIN and DOMAIN_MAX or LUT_3D_INPUT_RANGE. Each table needs exactly one RGB row per grid point.

Colorists coming from DaVinci Resolve will feel right at home in Filter → 3-Way Color Grading Wheels (Lift/Shadows, Gamma/Midtones, Gain/Highlights) and the Visual Look Presets Strip showing live mini-previews of your active layer.

Want to steal the exact color palette and mood of a movie still or reference photograph? Open Filter → Super Resolution & Match Color, pick any reference image, and dial in the Reinhard LAB Color Transfer strength slider.

---

<a id="channels-prepress-and-blend-if"></a>
## Chapter 8: Channels, CMYK Prepress & Blend-If Studio

*Inspect RGB & CMYK separation plates, Total Area Coverage (TAC %) ink-limit heatmaps, and Photoshop Blend-If sliders*

<a id="cmyk-plates-and-tac-heatmap"></a>
### RGB / CMYK Channel Inspector & Total Area Coverage (TAC %) Heatmap

**Menu:** `Filter → Channels, CMYK Prepress & Blend-If Studio…`

**Inspect individual C/M/Y/K and R/G/B/A plates, detect ink oversaturation over 280%–340%, and extract any plate as a layer.**

Commercial offset presses reject artwork where combined Cyan + Magenta + Yellow + Black ink coverage (Total Area Coverage, or TAC) exceeds paper limits (typically 280% for uncoated stock, 300% for coated magazine FOGRA39, or 320% for sheet-fed luxury print).

Open Filter → Channels, CMYK Prepress & Blend-If Studio… to inspect every individual RGB channel (R, G, B, Alpha), every separated CMYK print plate (C, M, Y, K), the live CMYK Gamut overlay, and the interactive Ink TAC % Heatmap.

Slide the Press Total Ink Limit Alert threshold (220%–360%) to flag over-inked shadows in vivid red and read exact Peak Ink Coverage (%), Pixels Over Limit (%), and Out-of-CMYK-Gamut (%) telemetry. Click Extract Plate as Layer to turn any channel or TAC plate into a grayscale mask or layer.

![NeuralChroma Channels and CMYK Prepress dialog displaying a grayscale TAC ink coverage preview and C/M/Y/K/R/G/B/A plate buttons.](images/07-channels-cmyk-prepress.jpg)
*Channels, CMYK Prepress & Blend-If Studio — Inspecting the Ink TAC % coverage plate alongside live Peak TAC and Out-of-Gamut metrics.*

<a id="photoshop-blend-if-sliders"></a>
### Photoshop-Style Blend-If Luminosity Sliders (Split Feather Handles)

**Menu:** `Filter → Channels, CMYK Prepress & Blend-If Studio… → Blend-If Sliders`

**Knock out pure shadows or blown highlights cleanly with smooth feathered transitions — ideal for clouds, flares, and textures.**

Switch to the Blend-If Sliders tab inside the Channels Studio to access Photoshop's beloved luminosity knockout controls.

Set Black Cutoff (Hide Below) and Black Feather (Full Above) to fade out dark backgrounds smoothly (for instance, dropping black behind lightning bolts, fire sparks, or lens flares without harsh edges). Set White Feather (Full Below) and White Cutoff (Hide Above) to drop bright skies or paper grain seamlessly.

Click Apply Blend-If to Layer (or Commit as New Layer) to bake the feathered alpha luminosity mask cleanly at full document resolution.

> [!TIP]
> **Why Pros Love Blend-If:** Unlike hard Magic Wand cutouts, split-handle Blend-If transitions preserve soft smoke, glow halos, and delicate edge anti-aliasing in seconds.

---

<a id="creative-procedural-and-warp-studios"></a>
## Chapter 9: Creative Studios: Liquify, Mesh Warp, Depth, Gradients, Halftone & Text Warp

*WebGL2 sculptural distortion, 3D depth relighting, organic mesh gradients, CMYK/Risograph halftones, and curved path typography*

<a id="liquify-mesh-warp-and-depth-studio"></a>
### WebGL2 Liquify Persona, Perspective Mesh Warp & 3D Depth Studio · `⇧⌘X`

**Menu:** `Filter → Liquify Persona (⇧⌘X) · Perspective & Bézier Mesh Warp… · 3D Depth Studio…`

**Sculpt pixels smoothly on GPU, map graphics onto 3D surfaces with Bézier meshes, and add optical bokeh, fog, and 3D relighting.**

Press ⇧⌘X to enter NeuralChroma's hardware-accelerated WebGL2 Liquify Persona: Push Forward, Bloat, Pinch, Twirl Clockwise/Counter-Clockwise, and Reconstruct brushes deform high-resolution imagery smoothly at 60fps before committing full-resolution pixels back to your layer.

Use Filter → Perspective & Bézier Mesh Warp… to drag 4-corner perspective pins (great for placing posters on billboards or screens on laptops) or multi-node Bézier curvature grids for wrapping labels around bottles and fabrics.

Open Filter → 3D Depth Studio… to generate a neural depth map of any photograph and dial in true Depth-of-Field Optical Bokeh (with adjustable focal plane & aperture blades), Atmospheric Depth Fog, and 3D Directional Relighting.

<a id="mesh-gradient-and-halftone-studio"></a>
### Organic Mesh Gradient & Halftone / Risograph Print Screen Studio

**Menu:** `Filter → Mesh Gradient & Halftone / Risograph Print Studio…`

**Sculpt draggable multi-orb aura gradients with anti-banding film grain, or convert layers into CMYK Rosette and 2-Ink Risograph prints.**

Tab 1 — Organic Mesh Gradient: Drag glowing color orbs directly across the canvas to sculpt luminous Apple-grade mesh backgrounds. Choose from curated Studio Palettes (Apple Pro Aura, Editorial Sunset, Nordic Glacier, Editorial Cream), add up to 8 color orbs, tune each orb's Spread Radius, and dial in Anti-Banding Film Grain so gradients print and compress with zero banding.

Tab 2 — Halftone & Risograph Print Screen: Transform your active layer into authentic tactile print screens: CMYK Rosette (classic angled 4-plate offset dot matrix at 15°/75°/0°/45°), 2-Ink Risograph Duotone (customizable Paper + Ink A + Ink B multiply overprint), Pop-Art Mono Dots, or Print Scanlines — complete with live Screen Pitch, Angle, and Ink Density sliders.

![NeuralChroma Organic Mesh Gradient dialog with four draggable color orbs over a smooth purple-magenta-cyan gradient.](images/08-mesh-gradient.jpg)
*Organic Mesh Gradient Studio — Drag glowing aura orbs interactively with curated palettes and anti-banding film grain.*

<a id="halftone-risograph-preview"></a>
### Tactile Print Effects: CMYK Rosette & 2-Ink Risograph

**Menu:** `Filter → Mesh Gradient & Halftone / Risograph Print Studio… → Halftone & Risograph`

**Live print-screen preview over your active layer rendered at full document resolution onto a non-destructive layer.**

Switching to the Halftone & Risograph tab samples your active layer immediately and computes real multiply-overprinted angled halftone dots over textured paper tones.

Because every output commits as a brand-new non-destructive layer, you can blend a CMYK Rosette or Risograph print layer back over your original photograph using Soft Light, Multiply, or Overlay at 35% opacity for ultra-tactile editorial posters.

![NeuralChroma Halftone and Risograph tab rendering CMYK rosette dots of the Iceland Pavilion photo.](images/09-halftone-risograph.jpg)
*Halftone & Risograph Print Screen — CMYK Rosette angled screen preview computed live from the Iceland Pavilion layer.*

<a id="typography-and-text-warp"></a>
### Unified Typography Inspector & Text Warp / Curved Path Type Studio · `T`

**Menu:** `Tools → Text (T) · Filter → Text Warp & Curved Path Type Studio…`

**Persistent editable text layers plus Arc, Arch, Circular Emblem, Flag, Wave, Bulge, and Rise curved path typography.**

Press T and click anywhere on canvas to create a persistent, non-destructive editable Text Layer. Unlike classic GIMP's fragmented floating text toolbar and Tool Options conflicts, NeuralChroma provides one Unified Typography Inspector in the right panel: Font Search & Picker, Size, Weight, Line Height, Letter Tracking, Alignment, Color, and direct canvas editing (double-click any text layer anytime to edit).

For curved headlines, streetwear graphics, badges, and circular stamps, open Filter → Text Warp & Curved Path Type Studio…. Choose Arc, Arch, Circle Emblem, Flag, Wave, Bulge, or Rise, customize Bend/Curve (-100% to +100%), Font Size, Weight, Tracking, Outline Stroke, Drop Shadow, and Fill/Stroke colors, and place it onto your canvas as a razor-sharp transparent RGBA layer.

![NeuralChroma Text Warp dialog displaying curved white NeuralChroma STUDIO text over a dark checkerboard with bend and stroke sliders.](images/10-text-warp-studio.jpg)
*Text Warp & Curved Path Type Studio — Real-time curved typography preview with Arc, Arch, Circle Emblem, Flag, Wave, Bulge, and Rise styles.*

<a id="find-replace-text"></a>
### Find and Replace Text

**Menu:** `Edit → Find and Replace Text…`

**Update a repeated name or date across editable type layers in a single undo step.**

Enter the exact text, including capitalization, and a replacement. Step through the matches and review the preview. Locked layers and unsupported formatting are flagged so you can inspect them separately.

Choose Replace All to apply the eligible changes. Check fixed text boxes for overflow, especially when the replacement is longer. Undo once to revert the batch.

---

<a id="local-ai-superpowers"></a>
## Chapter 10: Local AI Superpowers & Cross-Platform Fallbacks

*Offline Content-Aware Fill (⇧⌫), OCR De-Rasterize Text, 1-Click Explode Image into Layers, Smart Portrait Studio, and Linux/Windows degradation*

<a id="history-and-retouch"></a>
### Snapshots, History Brush and content-aware tools

**Menu:** `Edit → New History Snapshot…`

**Save a layered state, restore details with a brush or repair a selection on a pixel layer.**

Before editing, open History next to Layers, enter a name and choose Save. Snapshots belong to this document session. To keep a layered version, use Open copy and save the new document before closing the original.

Press Y and choose a snapshot. Paint back pixels from the matching layer or turn on Merged to sample the visible image. The brush respects a selection. Restore layer replaces all pixels on the matching layer, including pixels outside the selection. Use Open copy if the layer size changed.

Choose Patch Tool or Content-Aware Move from Edit or the Healing Brush options. Trace the area if you have no selection. With Patch, drag the defect onto clean texture and release. Set Match tone to zero to sample the original colors. With Move, drag the subject to its new position. The app repairs the gap offline using the surrounding pixels.

For Content-Aware Scale, enter the new dimensions and choose a selection or saved alpha channel to protect. The tool removes or duplicates paths through less detailed areas. It scales the layer and its mask together. Large changes can distort the subject when little background remains.

Use an unlocked RGB or grayscale pixel layer. Move and Scale accept up to 32 megapixels and 32,768 pixels per side. The repair uses an 8-bit sample of the layer. Scale uses native color samples. Each edit takes one Undo step.

<a id="content-aware-fill-offline"></a>
### Offline Content-Aware Fill (⇧⌫) · `⇧⌫ (Shift+Backspace)`

**Menu:** `Edit → Content-Aware Fill (Offline Inpaint)`

**Erase unwanted objects, tourists, wires, or blemishes 100% offline using pure-Rust multi-scale PatchMatch inpainting.**

Select any unwanted object, logo, sensor dust spot, or bystander using the Marquee (M) or Lasso (L) tool, then press ⇧⌫ (Shift+Backspace) or choose Edit → Content-Aware Fill.

NeuralChroma runs a native pure-Rust multi-scale harmonic diffusion + PatchMatch texture synthesis engine directly inside the host process — requiring zero internet connection, zero cloud credits, and zero API keys. It works identically across macOS, Linux, and Windows and commits as a single clean undo step.

1. Select the target layer in the Layers panel.
2. Draw a selection slightly larger than the object you want to remove (M or L).
3. Press ⇧⌫ (Shift+Backspace). NeuralChroma synthesizes matching surrounding texture seamlessly into the region.
4. Press ⌘D to deselect (or ⌘Z anytime to undo).

<a id="ocr-derasterize-and-explode-layers"></a>
### OCR De-Rasterize Text & 1-Click Explode Flat Image into Layers

**Menu:** `Filter → OCR De-Rasterize Text → Editable Layers · Explode Flat Image into Layers`

**Turn flat PNGs, screenshots, or AI generations into live editable text layers and separated BG / Sky / Subject / Text stacks.**

Ever receive a flat PNG screenshot, slide, or AI-generated poster with a typo baked into the pixels? Run Filter → OCR De-Rasterize Text → Editable Layers. NeuralChroma detects every line of text, samples its foreground hex color and font size, inpaints the clean background behind the letters using PatchMatch, and spawns genuine editable NeuralChroma Text Layers positioned at the exact pixel coordinates!

Want to dissect an entire flat image into editable parts? Run Filter → Explode Flat Image into Layers. In one click, NeuralChroma separates the image into: (1) Clean Inpainted Background, (2) Sky Layer (masked), (3) Foreground Subject Layer (masked), and (4) Editable OCR Text Layers.

> [!NOTE]
> **Graceful Cross-Platform OCR Fallback:** On macOS, OCR runs locally on Apple Silicon via VNRecognizeTextRequest (neuralchroma-macos-helper). On Linux and Windows, NeuralChroma automatically uses local `tesseract` CLI if installed, or seamlessly falls back to your configured Vision-LLM provider!

<a id="portrait-retouch-and-cross-platform-matrix"></a>
### Smart Portrait & Face Landmarks Studio + Cross-Platform Matrix

**Menu:** `Filter → Smart Portrait & Face Landmarks Retouch… · ML Auto-Enhance · Super Resolution (2×/4×)`

**Automatic face/eye/lip detection for edge-preserving skin smoothing & eye catchlights, plus complete OS compatibility table.**

Open Filter → Smart Portrait & Face Landmarks Retouch… to refine portraits non-destructively on a new layer: edge-preserving bilateral Skin Smoothing softens blemishes while keeping hair, eyebrows, and eyes razor sharp; Eye Catchlight & Brighten lifts irises naturally; and Natural Lip Vibrance adds subtle editorial polish.

Every local AI feature in NeuralChroma is engineered with clean cross-platform graceful degradation so Linux and Windows users never hit dead ends:

| Feature | macOS (Apple Silicon) | Linux & Windows Fallback |
| --- | --- | --- |
| Content-Aware Fill (⇧⌫) | Pure-Rust PatchMatch (Offline) | Pure-Rust PatchMatch (Offline) |
| OCR De-Rasterize Text | Apple Vision (VNRecognizeTextRequest) | tesseract CLI → Vision-LLM fallback |
| Smart Portrait Landmarks | Apple Vision (VNDetectFaceLandmarks) | Vision-LLM / Centered Portrait Rust engine |
| Lift Subject / Select Sky | Apple Vision Neural Matting | Pure-Rust Saliency & Sky Gradient engine |
| ML Auto-Enhance / 2× Super-Res | CoreImage Metal Filters | Pure-Rust Auto-Levels & Bicubic-Sharpen |
| 4-Channel CMYK TIFF Export | macOS ColorSync ICC + Rust fallback | Pure-Rust 4-Channel CMYK Baseline TIFF |
| Layered Window Capture | macOS ScreenCaptureKit | Graceful capability notice (use clipboard paste) |

---

<a id="external-mcp-and-inline-ai"></a>
## Chapter 11: External AI & MCP Studio + Inline Generative Fill

*Connect Scenario, Hedra, Magnific, Higgsfield, Replicate, fal.ai, or ANY MCP server — and generate inline inside selections*

<a id="neural-hub"></a>
### Set up Neural Hub

**Menu:** `NeuralChroma → Manage Hub Connections…`

**Open the shared provider list or bring a color into the current project.**

On Windows and Linux, extract the suite kit, run Install Neural Hub, open Apps and launch NeuralChroma. Open Adobe Assets Hub → Swatches → Manage Hub Connections… to check access. Get updates through Hub. The color dock steps below apply to Mac.

The NeuralChroma 1.8.0 installer for Mac includes Neural Hub. If setup cannot verify an existing compatible copy, it installs one before NeuralChroma. Canceling setup cancels both. The published 1.7.3 build uses its existing installer.

To set up a service, open Manage Hub Connections from the app menu. Choose Connect beside a provider, or Add MCP Server for a custom address or local program. Review network access. Hub can remember supported remote sign-ins and reconnect when it opens online. Existing accounts and generation workflows stay in the editor.

Use Create in Neural Hub… from the Mac color dock or Adobe Assets Hub → Swatches on Windows and Linux. Review the image and open it as a new document. Your original stays open. Choose the provider account and review the inputs before you approve Run once. Each run may cost credits. If no file arrives, check the provider’s history before trying again.

A color card opens separately from your image. You can also send a reviewed card to OVP Studio from Hub Activity. Opening the provider list grants no agent permission.

1. Open a project and look below the foreground and background colors in the Mac color dock.
2. Click Create in Neural Hub… and choose a compatible palette or color card.
3. Click Create for Review. Back in NeuralChroma, select a swatch or choose Open in New Tab.

<a id="connecting-any-mcp-server"></a>
### AI & MCP Studio: Curated Marketplace, Context-Aware Tools, Chains, Cost & Non-Destructive AI

**Menu:** `Filter → AI & MCP Studio… (Top Bar: AI / MCP button)`

**Discover compatible MCP studios, get canvas-aware tool suggestions, chain multiple providers, inspect estimated costs, and edit/re-roll AI layers non-destructively.**

NeuralChroma is built natively around the Model Context Protocol (MCP) with a curated Provider Marketplace featuring category filters, capability badges, and transparent pricing tiers across fal.ai, Scenario, Magnific, Replicate, Hedra, Higgsfield, Hugging Face Spaces, Black Forest Labs, and free local ComfyUI — plus opt-in Scan Local AI Apps import from Claude Desktop, Cursor, Windsurf, or Antigravity (with explicit Connect confirmation before executing any command). Local stdio MCP servers maintain stateful sessions across submit, poll, and download so in-memory ComfyUI wrappers work seamlessly, while remote HTTP servers are protected by a DNS-rebinding-safe SSRF resolver with an explicit per-server Allow Private Network (LAN / Tailscale / Docker) opt-in.

Context-Aware AI Recommendations automatically inspect your active document, layer size, text layers, mask state, and marching-ants selection to surface the most relevant AI operation (Generative Fill inside a selection, 4× Creative Upscale on low-res layers, 3D typography stylization, or subject cutout) with one-click parameter binding and aspect-preserving upscale/downscale placement that respects Active Layer offsets.

Every provider shares a unified studio experience with normalized prompt/seed controls, upfront cost transparency badges (provider-stated or clearly labeled estimates + session spend meter), live progress bars, 1-click job cancellation, and a Stale-Work Conflict Banner if you edit the canvas while an async AI job finishes (Place as New Layer, Re-run on Latest, or Discard). Switch to the Workflows tab to chain multiple providers together (for example, fal.ai Flux Generate → Free Local Subject Cutout → Magnific 4× Upscale) and save reusable `.neuralchroma-chain.json` pipelines.

Non-Destructive AI Layers: every generated or edited AI layer receives a glowing ✦ AI badge in the Layers panel and opens a dedicated Non-Destructive AI Layer Inspector where you can edit the prompt, tweak or lock the seed, regenerate in-place while preserving masks/blend modes, flip between reversible take variations (v1/v2/v3), or copy the reproducible JSON recipe.

![NeuralChroma AI and MCP Studio dialog showing connected Scenario and Magnific MCP servers with model_run prompt form and Canvas Source Binder pills.](images/11-mcp-studio.jpg)
*AI & MCP Studio — Connected Scenario, Magnific, and Hedra servers with automatic schema forms and the Canvas Source Binder (Full Canvas, Active Layer, Selection Crop, Selection Mask).*

<a id="inline-generative-fill-and-live-sketch"></a>
### Inline Generative Fill (⌘/), Live AI Sketch & Local ComfyUI Repair · `⌘/`

**Menu:** `Filter → Inline Generative Fill… (⌘/) · Live AI Sketch · Local ComfyUI Repair…`

**Prompt directly inside any selection on canvas, preview live progress, Keep or discard in one click, or run 100% offline ComfyUI.**

Draw a selection around anything you want to change (eyes, jacket, sky, signage) and press ⌘/ (or click Generative Fill on the Selection Action Bar). Type a plain-English edit (e.g. 'turn the sky into golden northern lights' or 'matte emerald racing paint'), pick any connected MCP tool/model, and click Fill.

NeuralChroma automatically exports the cropped context + exact alpha mask, runs the MCP job asynchronously with live step-by-step progress (so you can keep editing or switch tabs), fits the output to the exact selection pixel dimensions, and inserts it live as a masked non-destructive layer with one-click Keep, Open as New Doc, Retry, or Discard buttons.

Prefer 100% local open-weight diffusion? Enable Filter → Local ComfyUI Repair… (strict loopback `127.0.0.1` trust boundary — disabled and offline by default!) or toggle Filter → Live AI Sketch to iterate interactively from rough brush strokes.

---

<a id="agent-native-copilot-and-voice"></a>
## Chapter 12: Agent-Native Mode, Local MCP Server, Vision-LLM Copilot & Voice

*Let Claude, Codex, or Cursor drive NeuralChroma over HTTP MCP, Set-of-Mark computer-use mode, Vision-LLM Art Director, Macro Skills, Voice & C2PA*

<a id="set-of-mark-computer-use"></a>
### Set-of-Mark (SoM) Computer-Use Mode (⇧⌘A) · `⇧⌘A`

**Menu:** `View → Agent Computer-Use & Set-of-Mark Mode`

**High-contrast numbered tool badges (T1–T19) and color-coded layer bounding boxes engineered for zero-ambiguity AI agent operation.**

Press ⇧⌘A (or click the Agent icon in the top bar) to toggle Set-of-Mark Computer-Use Mode. Every tool on the left rail receives a crisp high-contrast yellow badge (T1–T19), every canvas layer renders a numbered color-coded bounding box (`[#1 NORDIC TWILIGHT]`, `[#2 Aurora Rim Glow]`, etc.), animated marching ants pause for flicker-free screenshots, and full deterministic JSON scene-graph data is exposed to external agents.

Whether an AI agent operates NeuralChroma visually via screenshots or programmatically via HTTP JSON-RPC, Set-of-Mark mode eliminates misclicks and ambiguity.

![NeuralChroma workspace in Set-of-Mark Agent Mode showing yellow T1-T19 tool tags and numbered dashed bounding boxes around every layer.](images/12-set-of-mark-agent.jpg)
*Set-of-Mark Computer-Use Mode (⇧⌘A) — Numbered tool badges (T1–T19) and color-coded layer bounding boxes over the live canvas.*

<a id="built-in-local-mcp-server"></a>
### Local MCP server, 174 native commands, Macro Skills and C2PA provenance

**Menu:** `Filter → Agent Hub, Local MCP Server & Skills… · C2PA Edit & AI Provenance Ledger…`

**Zero-config 1-click setup for Claude Desktop, Claude Code, Cursor, Windsurf, Codex & Antigravity via native --mcp-stdio, with session-bound document isolation, 29 Photoshop/vector/SVG/multi-doc tools, 100% command schema coverage, live Resources, and Prompts.**

Open Filter → Agent Hub, Local MCP Server & Skills… and select Local MCP Server. Click Start Live MCP Server or enable Auto-start to start it whenever NeuralChroma launches. Check for LISTENING in the copy you want agents to control. The default address is `http://127.0.0.1:47321/mcp`.

If you see PORT IN USE, another process has the port. Check for another copy of NeuralChroma, including older builds. Save any work there, quit that copy, then click Retry Start in this copy. You can also enter a free port from 1024 to 65535 and click Start Live MCP Server. Auto-start remembers the last port that worked. Update direct HTTP clients if you change the port.

Use Close, the X or Escape to dismiss Agent Hub. Closing the dialog leaves the server running. Click Stop Server to stop it for this session. Clear Auto-start to keep it off on the next launch.

The server uses a persistent bearer token. Use Rotate Token to replace it. If you use direct HTTP, update the token in your clients after rotating it.

Zero-Token `--mcp-stdio` Bridge, Session Isolation & 1-Click Setup: Click Install Claude Desktop, Install Cursor, Install Windsurf, or Install Antigravity — or copy the one-line `claude mcp add` / `codex mcp add` CLI command. NeuralChroma's native `--mcp-stdio` flag (exposed cleanly via `/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma --mcp-stdio` and on PATH via Homebrew) automatically discovers your active port and OS Keychain token without pasting secrets into config files. Every external MCP session stays bound to its target document and live worker session (so clicking another tab never misroutes agent edits, and agents cannot undo your own manual edits).

Call `neuralchroma_describe_command` with a query such as shared smart object or web slices. Set `batchOnly` to true to get commands available to your session in a document batch. The same filter works on `neuralchroma_list_commands`. Check `mcp.atomic` before asking for rollback. Conditional commands depend on the provided arguments.

Use `neuralchroma_scene_graph` to inspect Smart Object IDs, artboards, saved selections, layer comps, history snapshots, indexed colors and visible web slices. Use `layer.duplicate` for shared instances or `smart.copy` for independent contents. For a palette, start with `image.previewIndexed` and apply the options with `image.convertMode`.

The agent cannot set the system clipboard, pick files or send host filesystem paths. Use the editor for linked files, ABR export, packaging and video. For pixels, use `neuralchroma_add_image_layer` and `neuralchroma_export_preview`.

Use `neuralchroma_describe_command` to inspect the 174 native commands and four host-side Vision shortcuts. Set `batchOnly` to true to find commands available in a batch. `neuralchroma_batch_execute` returns each step’s data. Use `$lastLayer` or `$lastPath` for earlier results. An atomic batch rolls back the group on failure.

External MCP agents can edit the open document with `layer.properties`, `mask.transfer`, `mask.properties`, `image.guides`, `image.straighten` and `text.replace`. These edits support undo. File access, plug-ins, Vision and atomic batches have separate restrictions.

Switch to Macro Skills to record any manual workflow (`REC Skill`) and publish it automatically as `skill_<name>` on the Local MCP Server, or inspect C2PA Provenance to export an immutable edit & AI audit manifest.

![NeuralChroma Agent Hub dialog displaying Local MCP Server status, 1-click client setup, --mcp-stdio config, and built-in MCP tools.](images/13-agent-hub-mcp-server.jpg)
*Agent Hub in an earlier release. Use the local MCP server to connect an editor, inspect commands and review the active session.*

**Zero-Token Native --mcp-stdio Config (Auto-Installed via 1-Click Setup)**
```json
{
  "mcpServers": {
    "neuralchroma": {
      "command": "/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma",
      "args": ["--mcp-stdio"]
    }
  }
}
```

<a id="vision-llm-copilot-variants-and-voice"></a>
### Vision-LLM Art Director (⇧⌘P), A/B Variant Sheet & Voice Studio (⇧⌘V) · `⇧⌘P · ⇧⌘V`

**Menu:** `Filter → NeuralChroma Vision-LLM Art Director & Copilot… (⇧⌘P) · A/B Visual Variant Contact Sheet… · Push-to-Talk Voice Studio (⇧⌘V)`

**Multimodal AI art direction with OpenAI, Anthropic, Gemini, or local Ollama — plus visual A/B grading sheets and hands-free voice commands.**

Press ⇧⌘P to open the NeuralChroma Vision-LLM Art Director & Copilot. Configure your preferred provider — OpenAI (GPT-4o / GPT-4.1), Anthropic (Claude), Google Gemini (Gemini 2.5 Pro/Flash), or 100% private local Ollama — and let the Copilot inspect your rendered canvas directly.

Ask for lighting critiques, execute multi-step non-destructive GEGL plans with automatic Execute & Verify pixel-diff self-checking, run Semantic Select ('select the cobalt coupe'), Auto-Name messy layers (`Layer 1`, `Copy 4` → descriptive names), or Reverse-Engineer Look from any reference photograph.

Explore color directions visually with Filter → A/B Visual Variant Contact Sheet (side-by-side live look thumbnails; click any variant to promote it cleanly), or press ⇧⌘V for Push-to-Talk Voice Studio ('brush size 60', 'remove background', 'zoom fit', 'export png').

![NeuralChroma Vision-LLM Art Director and Copilot dialog configured with Gemini 2.5 Pro showing prompt box and one-click art direction tasks.](images/14-vision-llm-copilot.jpg)
*Vision-LLM Art Director & Copilot (⇧⌘P) — Connects to Gemini, OpenAI, Anthropic, or local Ollama to critique your live canvas, execute non-destructive plans, and verify results.*

---

<a id="export-batch-artboards-and-print"></a>
## Chapter 13: Export Studio, Multi-Artboards, AI Batch Folder & Print

*Clear Save vs Export workflows, layered XCF / 8/16/32-bit PSD & PSB / CMYK TIFF / 32-bit HDR exports, multi-scale recipes, artboards, and bulk AI folder processing*

<a id="save-vs-export-and-pro-formats"></a>
### Save Project vs Export Image & Complete Format Support · `⌘S · ⌥⇧⌘W · ⌘P`

**Menu:** `File → Save Project (⌘S) · File → Export Image… (⌥⇧⌘W) · File → Print… (⌘P)`

**Zero adversarial close warnings, real-time byte-size estimation, layered XCF, 8/16/32-bit PSD & PSB (groups, masks, clipping), genuine 4-channel CMYK TIFF/JPEG, and 32-bit HDR.**

NeuralChroma preserves the crucial distinction between an editable multi-layer project (⌘S → .xcf) and a deliverable image (⌥⇧⌘W → Export Studio) while replacing GIMP's confusing close warnings with explicit, friendly choices when you've already exported your flattened image. Opened raster files (JPEG, PNG, WebP, TIFF) also offer **Overwrite Source** right inside Export Studio (blocked on internal staging/clipboard paths so temporary files are never overwritten).

For HDR, select 32-bit float in PSD or PSB export. RGB and grayscale pixel layers can retain values above white. Check the masks, merged preview and editable effects separately.

File → Web Slices lets you draw regions, compare encoded PNG, JPEG and WebP files and export individual assets. Save your XCF to keep the slice layout.

File → Video Timeline trims local clips, adds transitions and mixes audio for MP4 export. Install FFmpeg and ffprobe locally for video processing. Keep the original media in place.

File → Photoshop Handoff saves a separate layered copy for the installed Mac version of Photoshop. Save your edits there, then open the returned copy as a new document.

Choose PSD or PSB to see compatibility notes for individual layers. Native Smart Objects export as embedded layered PSDs. Shared instances keep a common source. Save an XCF master before handing off a copy. Verify type, transforms and effects in the receiving editor.

The Export Studio (⌥⇧⌘W) validates file extensions against encoders, displays live estimated file sizes, preserves **EXIF, XMP (UTF-8/16/32), DPI, and ICC color profiles** across JPEG, PNG, TIFF, WebP, PSD, and PSB, and uses safe atomic / ExFAT- & FAT32-compatible publishing for single and numbered batch/artboard exports. Supported formats: PNG (8/16-bit lossless), JPEG, WebP, HEIC, Multi-Layer Photoshop .PSD & Large Document .PSB (8-bit and 16-bit Lr16, preserving layers, nested groups, Pass Through, layer masks, clipping masks, Unicode names, DPI, EXIF, XMP, ICC, blend modes, and opacity), Genuine 4-Channel CMYK TIFF & CMYK JPEG (ColorSync ICC on macOS + pure-Rust CMYK TIFF fallback on Linux/Windows), 32-Bit Float HDR TIFF, Radiance .HDR, and Print PDF.

End-to-End 16-Bit & 32-Bit Float Precision: All 8 creative studios (Develop, Liquify, Mesh Warp, Channels, Relight, Depth, Color Wheels, Creative FX) plus Cmd+J (Layer via Copy/Cut), 3D LUTs, Frequency Separation, Adjustments, and Layer Styles process and commit native 16-bit / Float32 buffers with automatic CPU Float32 fallbacks if GPU WebGL shaders or texture uploads fail — eliminating silent 8-bit banding.

![NeuralChroma Export Image dialog showing format options, quality slider, bit depth, and live size readout.](images/15-export-studio.jpg)
*Export Studio (⌥⇧⌘W) — Export WebP, PNG, JPEG, Multi-Layer 8/16/32-bit PSD & PSB, 4-Channel CMYK TIFF/JPEG, 32-bit Float HDR TIFF, Radiance .HDR, HEIC, or PDF with live size estimation.*

| Format | Channels / Depth | Notes |
| --- | --- | --- |
| NeuralChroma / GIMP Project (.xcf) | 8 / 16 / 32-bit lossless layers + live GEGL | Full native read & write — 100% round-trip verified with GNU GIMP 3.2.8 |
| Photoshop (.psd) | 8/16-bit and 32-bit float layers | Read & write discrete layers, nested groups (lsct), layer masks, clipping masks, Unicode names, DPI & modes |
| Photoshop Large Doc (.psb) | 8/16/32-bit layers, 64-bit lengths | Uses the large document format. Available memory and the import size limits still apply. |
| CMYK Press TIFF (.tif) | 4-Channel CMYK (8-bit) | ColorSync ICC on macOS; pure-Rust CMYK TIFF on Linux/Windows |
| CMYK Press JPEG (.jpg) | 4-Channel CMYK | Ready for magazine & commercial offset workflows |
| 32-bit HDR TIFF / .HDR | 32-bit Float Linear | Preserves unclamped HDR lighting for VFX & 3D IBL |
| PNG / WebP / JPEG / HEIC / PDF | 8/16-bit sRGB / Display P3 | Real-time compressed byte estimate before writing |

<a id="recipes-artboards-window-capture-and-ai-batch"></a>
### Export Recipes, Multi-Artboards, Layered Window Capture & AI Batch Folder Studio

**Menu:** `File → Export Recipes… · Multi-Artboards… · Capture Layered macOS Windows… · AI Batch Folder Studio…`

**Export @1x/@2x/@3x assets, manage multi-artboard frames, capture layered macOS desktops, or batch-process 200 images with AI.**

Export Recipes (File → Export Recipes…) let UI and game designers bind a document, group, or layer to multi-scale outputs (`@1x`, `@2x`, `@3x`) with custom resampling (Nearest for pixel art, Cubic for photos) and export them all in one click.

File → Multi-Artboards & Batch Export… exports a separate file for each frame. Presets add frames to the right of your layout. These temporary frames stay at fixed canvas coordinates and disappear when the document closes. Use Layer → New Artboard Group for a frame that scales with your artwork and stays in the XCF. Group exports pad cropped areas with transparency, or white for JPEG. On macOS, File → Capture Layered macOS Windows… captures every open desktop window onto its own separate movable NeuralChroma layer (Acorn-style).

Need to auto-enhance, remove backgrounds, 2× upscale, convert to 4-channel CMYK TIFF, or replay a recorded Macro Skill across an entire folder of up to 200 photos? Open File → AI Batch Folder Studio…, pick an Input Folder and Output Folder, select a built-in AI Preset or Saved Macro Skill, choose your output format, and watch the per-file completion report stream cleanly.

![NeuralChroma AI Batch Folder Studio dialog showing input/output folder pickers, Built-in AI Preset vs Saved Macro Skill selector, and output format controls.](images/16-ai-batch-folder.jpg)
*AI Batch Folder Studio — Process up to 200 images per folder using cross-platform AI presets or saved Macro Skills into PNG, WebP, JPEG, or 4-Channel CMYK TIFF.*

<a id="export-again"></a>
### Export Again

**Menu:** `File → Export Again…`

**Repeat the last successful export for the active tab after a revision.**

Export an image once to establish its format, settings and destination. After editing, choose Export Again and check the proposed path. Choose Replace file to update that deliverable, or Choose another file to keep both versions.

Each tab remembers its own export. If the destination is an open source file, choose a different path. Save your XCF separately to keep the editable layers.

<a id="export-selected-layers"></a>
### Export Selected Layers

**Menu:** `File → Export Selected Layers…`

**Write a transparent PNG for each selected layer or group in a new Layers folder.**

Select rows in Layers, right-click and choose Export Selected Layers. For PNG bounds, choose Layer to use each layer’s dimensions or Canvas to preserve each object’s position on an equally sized background.

Check the proposed names and choose a destination folder. The export uses 1× scale and creates a fresh subfolder for each run. A selected group includes its children, so selecting them too does not produce duplicate files.

---

<a id="next-gen-ai-and-3d-gpu"></a>
## Chapter 14: Generative Expand, 3D Relighting Rig, Node Graph & Auto-Polish

*Crop-tool outpainting, 60fps WebGL2 normal-map multi-light rigs, visual DAG node compositing, and autonomous Vision-LLM polish loops*

<a id="crop-generative-expand"></a>
### Generative Expand / Outpainting Directly on the Crop Tool (C) · `C`

**Menu:** `Tools → Crop (C) → Drag Handles Outside Canvas Bounds`

**Drag Crop handles outside the canvas to turn portraits into widescreen cinema — outpaint offline with pure Rust or prompt any MCP AI.**

Activate the Crop Tool (`C`) and drag any corner or edge handle beyond the existing document boundaries. The crop frame immediately transforms into a luminous violet `✦ EXPAND · W × H px` overlay highlighting the newly added border zone.

The bottom contextual Crop Bar presents two one-click expansion engines: (1) Expand Offline (Rust) — resizes the canvas and synthesizes matching texture seamlessly across every newly expanded edge using NeuralChroma's pure-Rust multi-scale PatchMatch engine (100% offline, instant, zero API fees across macOS, Linux, and Windows), or (2) Expand + MCP AI… — resizes the canvas, selects only the expanded border with subtle seam overlap, and opens Inline Generative Fill (`⌘/`) so any connected MCP model can paint creative new scenery.

1. Press C to select the Crop Tool and optionally pick an aspect preset (16:9, 4:3, 1:1).
2. Drag handles outside the image edges until the luminous violet ✦ EXPAND badge shows your target dimensions.
3. Click Expand Offline (Rust) for instant local texture continuation, or Expand + MCP AI… to prompt a cloud/local generative model.

<a id="realtime-3d-relighting-rig"></a>
### Real-Time 3D WebGL2 Relighting Rig & Normal Map Studio

**Menu:** `Filter → Real-Time 3D WebGL2 Relighting Rig…`

**Estimate 3D surface normals from any flat 2D photo and sculpt three interactive Key, Rim, and Fill lights live at 60fps.**

Open Filter → Real-Time 3D WebGL2 Relighting Rig… to turn any flat 2D photograph, illustration, or product render into a 2.5D physically-shaded scene.

NeuralChroma computes a multi-scale Sobel surface Normal Map and relief height estimate directly from your active layer, then shades it in real time via a WebGL2 Blinn-Phong + Rim PBR fragment shader with 3 independent draggable 3D point lights (`KEY`, `RIM`, `FILL`).

Drag the glowing light orbs straight across your photograph to sweep shadows and specular highlights across wet pavement, metal, faces, or fabric. Tune each light's Color, Intensity, 3D Elevation (`Z Height`), and Falloff Radius — or jump straight into presets like Golden Hour Rim, Cyberpunk Dual Neon, Rembrandt Studio, and Moonlit Silver. Toggle Inspect Normal Map anytime to verify surface relief depth before committing as a new layer.

![NeuralChroma 3D WebGL2 Relighting Studio showing glowing amber key light, cyan rim light, and warm bounce light over the Iceland Pavilion photo.](images/19-relight-3d-rig.jpg)
*Real-Time 3D WebGL2 Relighting Rig — Three draggable 3D colored point lights sculpting surface relief and specular reflections live at 60fps.*

<a id="visual-node-graph-compositor"></a>
### Visual Node-Graph Compositor & Reusable AI Pipelines

**Menu:** `Filter → Visual Node-Graph Compositor & AI Pipeline…`

**Wire non-destructive GEGL filters and Local AI nodes together with Bézier noodles, execute topologically, and save .neuralchroma-graph.json recipes.**

Open Filter → Visual Node-Graph Compositor & AI Pipeline… to step beyond linear layer stacks into a visual DAG pipeline editor inspired by Blender Compositor, Nuke, and ComfyUI.

Drag processing nodes (`ML Auto-Enhance`, `Neural Subject Cutout`, `Exposure Grade`, `Gaussian Blur`, `Micro-Sharpen`, `Studio Drop Shadow`, `Portrait Retouch AI`, `Cinema Vignette`), wire output ports to input ports with smooth Bézier noodles, tune per-node sliders in the right inspector, and click Run Graph Pipeline to execute every node in topological order with live green completion checkmarks.

Click Save `.neuralchroma-graph.json` to archive and share repeatable studio pipelines with teammates, or jumpstart from built-in templates (Cinema Editorial Grade, Product Cutout + Shadow, Portrait Studio Polish).

![NeuralChroma Visual Node-Graph Compositor showing five connected nodes from Active Layer Input through ML Auto-Enhance, Exposure Grade, and Micro-Sharpen to Live Canvas Output.](images/20-node-graph-compositor.jpg)
*Visual Node-Graph Compositor — Draggable processing & AI nodes wired with luminous Bézier noodles and saveable .neuralchroma-graph.json pipelines.*

<a id="autonomous-auto-polish-loop"></a>
### Autonomous Iterative “Auto-Polish” Vision-LLM Agent Loop

**Menu:** `Filter → Autonomous Iterative Auto-Polish Loop…`

**Hand NeuralChroma a creative brief and watch it Plan → Execute → Render Pixel Diff → Self-Critique → Refine automatically across multiple rounds.**

Open Filter → Autonomous Iterative Auto-Polish Loop… when you want NeuralChroma to act as a relentless art director iterating on your document until it hits quality targets.

Enter any creative brief (or click a starter preset), choose `1–4` maximum rounds, and click Start Auto-Polish Loop. In each round, NeuralChroma sends your rendered canvas to your configured Vision-LLM (Gemini, OpenAI, Anthropic, or Ollama), executes the proposed non-destructive GEGL steps, captures a pixel-difference heatmap, asks the Vision-LLM to score the result (`1–10`), and automatically executes refinement passes until the score reaches `9/10` or you click Stop After Round.

Every round is logged with its step count, pixel delta %, critique feedback, and diff thumbnail — and every change stays 100% undoable in your document history.

![NeuralChroma Autonomous Iterative Auto-Polish Agent Loop dialog with creative brief textarea, preset buttons, and max rounds selector.](images/21-auto-polish-loop.jpg)
*Autonomous Iterative Auto-Polish Loop — Configure a creative brief and round budget to run automated Plan → Execute → Verify → Refine cycles.*

---

<a id="vector-mockups-and-brand-kits"></a>
## Chapter 15: Vector Boolean Pathfinder, True SVG, Smart Mockups & Brand Kits

*Geometric boolean vector logo crafting, standalone .svg export, live 4-corner perspective packaging mockups, and Brand AI Style Locks*

<a id="bezier-vector-pathfinder-svg"></a>
### Bézier Vector Boolean Pathfinder & True SVG Export Studio

**Menu:** `Filter → Bézier Vector Boolean Pathfinder & SVG Studio…`

**Combine circles, rounded rectangles, stars, and cubic Bézier ribbons with Union, Subtract, Intersect, and Exclude — export crisp .svg.**

Open Filter → Bézier Vector Boolean Pathfinder & SVG Studio… to build clean geometric logos, badges, icons, and cutouts without switching to a separate vector app.

Drag handles `A` (Base Path) and `B` (Boolean Cutter) directly on the live preview canvas, pick primitives (`Circle`, `Rounded Rectangle`, `5-Point Star`, `Cubic Bézier Lens`), switch instantaneously between `Union`, `Subtract`, `Intersect`, and `Exclude`, and style Fill, Stroke Color, and Stroke Width.

Click Place Vector Layer to stamp a razor-sharp full-resolution transparent layer onto your canvas, or click Export True .SVG to download clean, resolution-independent SVG markup.

![NeuralChroma Vector Boolean Pathfinder dialog showing a circle subtracted by a star with interactive A and B handles and SVG export button.](images/22-vector-pathfinder.jpg)
*Bézier Vector Boolean Pathfinder — Live draggable A/B boolean geometry with Union, Subtract, Intersect, Exclude, and standalone .SVG export.*

<a id="live-smart-object-mockups"></a>
### Live Smart-Object Perspective & Packaging Mockup Studio

**Menu:** `Filter → Live Smart-Object Perspective Mockup Studio…`

**Pin flat designs onto billboards, laptop screens, glass facades, or curved bottles with realistic lighting blend and specular sheen.**

Open Filter → Live Smart-Object Perspective Mockup Studio… to wrap any flat artwork, poster, UI screenshot, or bottle label directly onto your active photograph.

Drag the four cyan perspective corner pins directly onto any screen, storefront window, book cover, or billboard. Use Cylinder / Bottle Curve (`-100%` to `+100%`) to bend graphics around curved cans or tumblers, select a realistic Surface Lighting Blend (`Hard Light`, `Multiply`, `Screen`, `Overlay`, or `Normal`), and add diagonal Glass Specular Sheen so reflections integrate naturally with the environment.

Click Replace Mockup Image… anytime to drop in a fresh flat graphic without re-aligning your perspective pins.

![NeuralChroma Smart Mockup Studio dialog projecting an NeuralChroma STUDIO card in perspective onto the Iceland Pavilion glass facade.](images/23-smart-mockup.jpg)
*Live Smart-Object Perspective Mockup Studio — Four draggable perspective pins projecting artwork onto glass architecture with Hard Light blending and specular sheen.*

<a id="brand-kit-and-ai-style-lock"></a>
### Brand Kit, Design Tokens & AI Style-Lock Drawer

**Menu:** `Filter → Brand Kit, Design Tokens & AI Style-Lock…`

**Persist multi-brand swatch palettes and lock an AI Style Prompt that automatically keeps Generative Fill & Copilot outputs on-brand.**

Open Filter → Brand Kit, Design Tokens & AI Style-Lock… to maintain multiple client or personal brand identities inside NeuralChroma.

Store named color tokens (click any swatch to load it immediately as your active brush/shape color) and author an AI Style Prompt Lock capturing your brand's exact lighting, camera aesthetic, color harmony, and art direction.

When Style Lock ON is toggled, a golden `🔒 Brand Style Lock ON` indicator stays visible on the studio canvas and NeuralChroma automatically appends your brand style guardrails to every Inline Generative Fill (`⌘/`) and Vision-LLM Art Director (`⇧⌘P`) prompt — guaranteeing cohesive visual campaigns.

![NeuralChroma Brand Kit dialog showing Nordic Studio Editorial swatches and the AI Style Prompt Lock textarea.](images/24-brand-kit-tokens.jpg)
*Brand Kit & AI Style-Lock Drawer — Manage brand color tokens and toggle active AI Style Prompt Locking across Generative Fill and Vision Copilot.*

---

<a id="animation-photo-merge-and-tether"></a>
## Chapter 16: Animation Timeline (GIF89a), Photo Merge, Clipboard & Live Tether

*Onion-skinning & keyframe motion GIF export, 32-bit HDR bracket fusion, macro focus stacking, auto panoramas, and studio camera tethering*

<a id="animation-and-motion-timeline"></a>
### Animation & Motion Timeline Studio (Onion Skinning + Pure-Rust GIF89a)

**Menu:** `File → Animation & Motion Timeline (GIF / Onion Skin)…`

**Turn layered illustrations into onion-skinned frame animations or add smooth Ken Burns / Parallax motion — export looping .gif offline.**

Open File → Animation & Motion Timeline Studio… to animate directly inside NeuralChroma in two distinct modes:

1. Keyframe Motion Mode: Transform any static photo or poster into a smooth looping animation using built-in ease-in-out motion curves — Ken Burns Slow Pan + Zoom, Horizontal Parallax Sweep, Cinematic Push-In Zoom, Subtle Orbital Tilt, or Luminous Breathing Fade (`8–36` frames, `2–24 FPS`).

2. Layer Frames + Onion Skinning Mode: Step sequentially through your document's visible layers as hand-drawn animation cels with adjustable Onion Skinning (ghosting the previous and next frames at subtle opacity).

Click Export Animated .GIF to encode a genuine looping GIF89a file via NeuralChroma's pure-Rust LZW encoder — requiring zero external binaries and running identically on macOS, Linux, and Windows.

![NeuralChroma Animation and Motion Timeline dialog showing playback preview, timeline scrubber, Ken Burns preset, and Export Animated GIF button.](images/25-animation-timeline.jpg)
*Animation & Motion Timeline Studio — Real-time playback scrubber, Keyframe Motion presets, Layer Frames Onion Skinning, and pure-Rust GIF89a export.*

<a id="photo-merge-hdr-focus-panorama"></a>
### Photo Merge Studio: 32-Bit HDR Bracket, Focus Stack & Auto Panorama

**Menu:** `File → Photo Merge Studio (HDR Bracket, Focus Stack, Panorama)…`

**Fuse bracketed exposures into 32-bit Float Linear HDR, stack sharpest macro slices, or auto-stitch wide panoramas 100% offline.**

Open File → Photo Merge Studio… and add 2 to 7 source photographs (PNG, JPEG, TIFF, WebP, or HEIC) to run three pure-Rust computational photography pipelines:

• 32-Bit HDR Bracket: Runs Mertens multi-exposure fusion weighting per-pixel local contrast, saturation, and Gaussian well-exposedness across dark, mid, and bright brackets — then opens the fused master directly as a 32-bit Float Linear HDR document in NeuralChroma.

• Macro Focus Stack: Computes smoothed Laplacian sharpness energy across every depth slice and blends the sharpest in-focus planes seamlessly from foreground to background.

• Auto Panorama Stitch: Aligns overlapping horizontal frames via strip SSD cross-correlation and cosine-feathers seams smoothly into a wide panoramic document.

![NeuralChroma Photo Merge Studio dialog showing the three computational photography merge modes and photo picker.](images/26-photo-merge-studio.jpg)
*Photo Merge Studio — Switch cleanly between 32-Bit HDR Exposure Bracket Fusion, Macro Focus Stacking, and Auto Panorama Stitching.*

<a id="clipboard-new-doc-and-tether"></a>
### Instant New Document from Clipboard (⌥⌘V) & Tethered Camera Watch Folder · `⌥⌘V`

**Menu:** `File → New Document from Clipboard (⌥⌘V) · File → Tethered Camera Watch Folder…`

**Turn any system clipboard screenshot into an auto-sized document in one shortcut, or stream live camera shoots straight onto your canvas.**

Copy any image from Safari, Preview, Figma, or take a macOS clipboard screenshot (`⌃⇧⌘4`), then press `⌥⌘V` (File → New Document from Clipboard). NeuralChroma automatically reads the PNG/TIFF pasteboard and opens a brand-new document sized to the exact pixel dimensions.

Shooting tethered in a studio or generating assets into a local ComfyUI/Midjourney output folder? Open File → Tethered Camera Watch Folder…, select any directory, choose Open Each Shot as New Tab or Place Into Active Canvas, and click Start Live Tether. NeuralChroma polls every 1.5 seconds in the background and streams newly arriving frames straight into your workspace even after you close the dialog.

---

<a id="plugins-creative-fx-and-ci"></a>
## Chapter 17: Adobe Asset Migration, Plugin SDK 2.0, Creative FX & Releases

*Pure-Rust Photoshop/Lightroom asset migration (.aco/.ase/.xmp/.abr/.grd/.pat/.asl/.atn), modern sandboxed Plugin SDK 2.0, 10 Pro FX, and multi-OS releases*

<a id="adobe-creative-assets-migration-hub"></a>
### Adobe Creative Assets & Migration Hub (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)

**Menu:** `File → Import Adobe Assets (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)…`

**Bring your existing Photoshop & Lightroom creative library straight into NeuralChroma via pure-Rust parsers — zero Creative Cloud required.**

Open File → Import Adobe Assets… (or search `Adobe` in `⌘K`) to open the 7-tab Adobe Creative Assets & Migration Hub powered by pure-Rust binary parsers with bounded depth and size limits:

• Swatches (`.aco` v1/v2, `.ase`, `.gpl` — Read & Write): Import palettes across RGB, HSB, CMYK, CIE Lab, and Grayscale straight into the Color Picker, or export your saved NeuralChroma swatches as `.ase`, `.aco`, or `.gpl` directly from the Color Picker popover.

• Lightroom / Camera Raw Presets (`.xmp` — Read & Write): Import individual `.xmp` presets or entire preset folders (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Clarity, Dehaze, Vibrance, Saturation, Temp/Tint, all 24 8-channel HSL sliders, Split Toning, and Tone Curve) directly inside Develop Studio — or export your current Develop Studio grade as a standard `.xmp` preset.

• Photoshop Brushes (.abr) — Import legacy sampled tips or supported modern sampled and round presets. Open View → Brush Library to choose a tip, edit spacing, shape, scatter, size or opacity jitter and pen pressure, then choose Save and use. The saved tip works with Brush and Eraser even if you move the .abr file. Separate textures, dual tips, tilt mapping and custom transfer curves are skipped.

• Gradients (`.grd`), Seamless Patterns (`.pat`), Layer Styles (`.asl`) & Actions (`.atn`): Import `.grd` stops directly into Gradient Fill or Develop Studio Gradient Map; stamp `.pat` seamless tiles onto canvas; map `.asl` Drop Shadow / Outer Glow / Stroke / Color Overlay into NeuralChroma's Layer Styles dialog; and compile `.atn` Photoshop Actions into replayable NeuralChroma Macro Skills with an honest step-by-step mapped vs. unsupported compatibility report.

<a id="pro-creative-fx-and-plugin-sandbox"></a>
### Pro Creative FX Suite (10 Effects) & Modern Sandboxed Plugin SDK 2.0

**Menu:** `Filter → Pro Creative FX Suite & Modern Plugin SDK 2.0…`

**10 built-in optical/retro/artistic effects plus a modern CSP-safe .ncplugin.json SDK with typed UI parameters and declarative Action Pipelines (no risky legacy .8bf DLLs).**

Open Filter → Pro Creative FX Suite & Modern Plugin SDK 2.0… for 10 production-ready artistic & optical effects with live interactive preview and non-destructive New Layer commit: Anamorphic Cinema Flare, Chromatic Aberration, VHS / Analog Glitch, Pixel-Art Bayer Dither, CRT Phosphor Tube, Isometric 3D Extrude, Watercolor Pigment Paper, Technical Blueprint, Optical Prism Kaleidoscope, and Infrared Aerochrome Film.

Instead of executing unsafe 1990s native `.8bf` DLLs inside your editor process, NeuralChroma ships Modern Sandboxed Plugin SDK 2.0 (`.ncplugin.json`) with two portable, zero-compile plugin kinds that run identically on macOS, Linux, and Windows:

1. Pixel Kernel Plugins (CSP-Safe Pure-Math AST): Author live pixel shaders with multiple auto-generated typed UI controls (`slider`, `toggle`, `color`, `select`) exposed as `params.<id>` (plus `_r/_g/_b/_luma` channels for color pickers) alongside `r, g, b, a, u, v, p` and safe math helpers (`clamp`, `clamp01`, `mix`, `lerp`, `smoothstep`) — evaluated without `eval` or `new Function`.

2. Action Pipeline Plugins (Declarative Protocol v1 Steps): Bundle reusable multi-step GEGL filter and layer automation pipelines with `{{paramId}}` live parameter bindings and `$activeLayer` targeting. Use Install `.ncplugin.json` / Export `.ncplugin.json` or start from the 3 built-in SDK 2.0 starter templates (Cinema Colorist, Duotone Print Lab, Editorial Glow Pipeline).

![NeuralChroma Pro Creative FX Suite dialog displaying all 10 built-in effects and Plugin SDK 2.0.](images/27-creative-fx-plugins.jpg)
*Pro Creative FX Suite & Modern Plugin SDK 2.0 — 10 built-in creative effects plus typed multi-parameter Pixel Kernel and Action Pipeline plugins (.ncplugin.json).*

**Example Modern Plugin SDK 2.0 Multi-Param Kernel (params.<id>)**
```javascript
// Two-ink Duotone Mapper (SDK 2.0 — CSP-safe pure-math AST, zero eval)
const lum = clamp01((0.299 * r + 0.587 * g + 0.114 * b) / 255);
const t = Math.pow(lum, 1 / Math.max(0.2, params.gamma));
const dr = mix(params.darkInk_r, params.lightInk_r, t);
const dg = mix(params.darkInk_g, params.lightInk_g, t);
const db = mix(params.darkInk_b, params.lightInk_b, t);
return [mix(r, dr, params.mixAmt), mix(g, dg, params.mixAmt), mix(b, db, params.mixAmt), a];
```

<a id="cross-platform-ci-and-homebrew"></a>
### Choose an installer and check for updates

**Choose an installer for your operating system and check the version in the Help menu.**

NeuralChroma offers a disk image for Apple silicon Macs running macOS 15 or later, AppImage and DEB packages for Linux, and EXE and MSI installers for Windows. Check the release page for available versions.

Open chapter 20 for the 1.7 workflows, chapter 18 for the Solstice project or chapter 19 for Photoshop compatibility. The optional Workday test build on Mac uses its own settings, recovery files, plug-ins and Local Versions and skips public updates.

---

<a id="workday"></a>
## Chapter 18: What’s new in 1.6

*Keep a master, edit shared artwork and prepare copies for print, the web or Photoshop.*

<a id="workday-start"></a>
### Start a project in NeuralChroma 1.6

**Use an XCF for your master, then export copies for print, the web or another editor.**

Check the version at the top of this manual inside the app. The instructions in this chapter use NeuralChroma 1.6. The Mac examples use Command for standard shortcuts.

Moving from the optional Workday preview? Reopen your projects in NeuralChroma. The preview has a separate profile, so save any Local Versions you need as ordinary XCF files before switching.

The sample projects live in modernization/fixtures/workday in the source repository. Open a copy of Solstice Edit.xcf for filters, Solstice Web.xcf for slices or Solstice Print.xcf for spot inks. The menu instructions also work with your own artwork.

> [!IMPORTANT]
> **Before switching builds:** Save your work to a normal XCF file and keep an independent backup. Older builds may show only the rendered pixels of Smart Objects saved by Workday.

<a id="versions-and-recovery"></a>
### Save a milestone and return to it later

**Menu:** `File → Local Versions`

**A named version is an XCF copy you can reopen after closing the editor.**

Use a History Snapshot when you need a source for the History Brush during this editing session. Use Local Versions when you want to keep a revision for later.

Crash recovery runs periodically and checks modified tabs when the window loses focus. Finish a stroke or preview first. Backed up means the recovery checkpoint matches the current revision. Named versions use additional disk space and stay on this Mac.

1. Open Solstice Edit.xcf. In Local Versions, enter First look and choose Save version. Keep editing the active file.
2. Return to Local Versions. Browse all projects or narrow the list to the current file.
3. Choose Open copy to compare the milestone in a new tab. Save it to a new destination if you want to keep that branch.

<a id="clipboard-and-paste"></a>
### Copy an image into another app · `⌘C · ⇧⌘C · ⌘X · ⌘V`

**Menu:** `Edit → Copy Merged · Edit → Paste Special`

**On Mac, Copy and Cut put pixels on the system clipboard. Copy Merged captures the visible result across layers.**

Select the canvas and make a selection to limit the area. Press ⌘C for the active layer or ⇧⌘C for the visible composite. Switch to an app that accepts images and paste. In Preview, choose File → New from Clipboard. Copying while editing text still copies text.

Use ⌥⌘V to make a document the size of a clipboard image. In the current document, Paste in Place can reuse the original position of matching pixels copied in NeuralChroma. Paste Into Selection and Paste Outside Selection use the selection as a mask.

If a clipboard write fails, the editor can keep an internal copy. Check the warning before switching apps. Copy again or export a PNG to share the pixels.

<a id="indexed-color-and-png"></a>
### Choose the palette, color count and dithering

**Menu:** `Image → Mode: Indexed Color… · Image → Color Table…`

**For a 16-color icon, choose Adaptive, set the maximum to 16 and try None for dithering.**

An 8-bit RGB document still has 8 bits per channel. Indexed Color maps pixels to one shared palette. If you only need a small delivery file, use indexed PNG export and keep your RGB master.

Conversion needs 8-bit non-linear precision and ungrouped layers. Work on a copy if you need to change the precision, remove groups or rasterize text.

1. Choose an adaptive maximum of 2–256 colors, a grayscale ramp, black and white, web-safe colors or swatches. A maximum of 16 can produce fewer entries if the image needs fewer colors.
2. For brand colors, load ACO, ASE or GPL swatches or paste hex colors into Custom. Use as custom turns the preview palette into an editable list.
3. Compare None for hard edges, Floyd–Steinberg for gradients, reduced bleed around fine edges and Pattern for a regular texture. Transparency dithering simulates partial coverage. Dithering text turns it into pixels.
4. Choose Convert. The document updates in one undo step. Use Color Table to change existing entries and inspect every region that uses them.

<a id="shared-smart-objects"></a>
### Reuse a logo across several layouts

**Menu:** `Layer → Smart Objects`

**Choose a shared instance when one edit should update every copy. Make an independent copy when the artwork should diverge.**

XCF keeps one cached payload for identical sources in the document. Each distinct native XCF source can occupy up to 128 MiB, including a linked photo. The cached size can exceed the compressed original. If it is too large, use a smaller source or flatten a copy.

Each instance keeps its own placement, including flips and quarter turns, when the source changes. If you edit a duplicate project and copy its changed artwork back, the two versions stay independent. Shared instances copied together still update together.

For external artwork, use File → Place Linked Asset or the Asset Library. For a Smart Object, use Linked Smart Object to choose or refresh its source manually. If the original is offline, Embed cached contents for all instances keeps the last stored version and removes the link.

1. Select a layer or adjacent layers in the same group and choose Convert to Smart Object.
2. Choose Duplicate Shared Instance. Move the duplicate and use Smart Object Perspective to fit its four corners to a surface.
3. Choose Edit Contents, change the source and save it back to the parent. Check the original and the duplicate.
4. Choose New Smart Object via Copy for a variation that should change independently. Use Rasterize Smart Object only when you are ready to give up the editable source on that layer.

<a id="package-project"></a>
### Pack linked files for another computer

**Menu:** `File → Asset Library & Project Package`

**Collect the artwork and selected originals, then use the manifest to relink files after moving the folder.**

Place Linked Asset keeps a connection to the source file. Flips, quarter turns and scaling keep the link. If the file goes missing, XCF shows the saved pixels. Choose Relink in Properties to restore the connection and keep your placement.

To edit the pixels directly, choose Rasterize Layer from the layer’s context menu. Later changes to the original file no longer affect that layer. Undo restores the link.

The library remembers up to 256 local image paths. Add Solstice - Blue.png, choose Place linked and check the link in the library. Resolve missing originals before packaging.

Choose the files to collect and a destination folder. The package contains Artwork.xcf, project.json, Read me.txt and the selected files under Links. Numbered prefixes keep matching file names apart. The manifest identifies each source and the layers and groups that use it.

The XCF keeps its original paths. On the destination Mac, install the listed fonts separately and relink from Links as needed. Review file paths and included originals before sharing.

<a id="psd-handoff"></a>
### Send a layered file to Photoshop and check the return

**Menu:** `File → Photoshop Handoff`

**Keep the original PSD, an editable XCF master and a separate exchange copy. A matching preview can hide lost editability.**

Layered RGB exchange supports 8-, 16- and 32-bit documents. Float RGB and grayscale pixel layers can retain values below black and above white. Previews and masks have lower precision. Check the profile and inspect actual layers after reopening.

PSD and PSB support embedded PSD, PSB, PNG and JPEG sources up to 32 MiB per source. External Photoshop file links do not round-trip. Keep XCF for warp pins, path lettering, named styles, layer comps and pattern recipes.

Photoshop-only plug-ins and scripts run in Photoshop. NeuralChroma does not connect to Creative Cloud Libraries, shared review or co-editing.

1. Save the XCF. Export a PSD or PSB and read the compatibility notes for each layer. Check which objects will be embedded and which effects will render to pixels.
2. On a Mac with Photoshop installed, use Photoshop Handoff to choose a depth and a new folder. Save the edited copy in Photoshop, then choose Open saved copy in Handoff. The two documents are independent.
3. Compare text ranges, masks, clipping, styles, artboard bounds and shared Smart Objects. Try changing one linked pair of instances. For practice, compare Editable title and shared objects.psd with Title edited in Photoshop.psd in Interchange.

<a id="filter-recipes"></a>
### Describe, repeat and copy live filters

**Menu:** `Filter → Describe an Edit · Filter → Filter Stacks`

**Turn a short instruction into editable filters and apply them as one undo step.**

Select a color layer. Try “Lift shadows 20%, reduce highlights 15%, then sharpen 45%”. Choose Review steps, reorder the filters and adjust the amounts before applying. This offline tool recognizes a limited vocabulary. If it rejects a phrase, try a single operation.

Use Repeat Last Filter for the last eligible effect. For a reusable sequence, save up to 32 filters in Filter Stacks. Copy from another layer can also bring over its filter mask, scaled to the destination.

Paint the filter mask to limit the effect. Hide or reorder individual filters to compare results. Keep the stack in XCF and check the compatibility report before sending a PSD.

<a id="brush-exchange"></a>
### Import Photoshop brushes and share a tip

**Menu:** `File → Import Photoshop Brushes (.abr)… · View → Brush Library`

**Keep pressure and texture settings in the local library. Export a sampled stamp for a collaborator.**

Import NeuralChroma Inks.abr, open Brush Library and star a tip. Try spacing, angle, roundness, scatter, jitter, texture and a moving second tip. Test the stamp in the scratchpad and the complete stroke on a spare layer.

Under Pen tilt and pressure response, adjust size and opacity separately. Tilt can affect angle and size. Save and use keeps the preset on this Mac. Supported sampled and computed tips transfer, but some commercial dynamics and bristle simulations differ.

To create a tip, select artwork and choose View → Define Brush & Export ABR. The ABR v2 file contains one combined sampled tip, its spacing and name. It does not carry the full local dynamics.

For blending existing paint, choose View → Mixer Brush. Wet controls pickup and Paint mix adds foreground color. Set load distance to zero for continuous paint.

<a id="slices-and-layouts"></a>
### Export web slices and layout variations

**Menu:** `File → Web Slices · File → Export Layer Comps`

**Use slices for regions of one image, layer comps for alternate designs, and artboard groups for separate canvases.**

Open Solstice Web.xcf. Select Hero, Square or Sun, or draw your own region. Choose Compare to inspect PNG, JPEG and WebP output sizes for a slice up to 4 MP. Pick a format and quality, save the layout and save the XCF. Export one slice or the whole set.

Crop, Trim, canvas offsets, scaling, flips and quarter turns move the slices with the artwork. Content-Aware Scale follows the bounds of surviving pixels when it resizes the canvas. Only visible portions appear in the dialog.

Changing a name, format or quality preserves the full rectangle. Editing its geometry replaces it. Off-canvas slices still count toward the 64-slice limit. Undo the crop or extend the canvas with the appropriate offset to reveal them again.

For design variants, capture visibility, position, opacity, blend settings and mask enablement in Layer → Layer Comps. Export selected comps to unused numbered files. For isolated layouts, use Layer → New Artboard Group and export the top-level group.

<a id="movie-export"></a>
### Trim video and mix audio for MP4

**Menu:** `File → Video Timeline`

**The video editor uses local clips and FFmpeg. Use Animation & Motion Timeline for animated GIFs.**

Install FFmpeg with ffprobe and H.264 encoding on this Mac. With Homebrew, run brew install ffmpeg. Save your XCF separately. Timeline settings stay on this Mac and refer to the original media paths.

Add up to 24 local clips for a timeline of up to ten minutes. Move the playhead, split or duplicate clips, trim the ends and set crossfades. Position the audio and adjust levels and fades.

Preview up to 30 seconds. Choose an unused MP4 name for the full render. Watch the progress indicator or cancel the job. Existing files are preserved. Media inspection has a 30-second limit per file, previews have three minutes and full exports have one hour.

<a id="workspace-and-packs"></a>
### Save a workspace, bind commands and review plug-in packs

**Menu:** `My workspaces · ? → Quick Commands`

**Keep a layout for each task and assign up to nine commands to number keys.**

Arrange the panels and open My workspaces in the workspace menu. Name the layout. Save a second layout for another task, then switch between them.

Open keyboard help with ?. Under Quick Commands choose a slot, find Local Versions and select Bind. Outside a text field, press Control+Shift and the assigned digit from 1 to 9. The command must be available for the active document.

For an action file, use File → Import Adobe Assets and review the skipped ATN steps before batch work. For a NeuralChroma pack, open Pro Creative FX → Plugin SDK 2.0 → Review pack, inspect Split Ink.ncpack.json and select the items to install. A pack can contain up to 64 local pixel kernels or pipelines.

---

<a id="photoshop-compatibility"></a>
## Chapter 19: Photoshop compatibility

*37 workflows in NeuralChroma 1.7. Keep an XCF master and inspect a copy before delivery.*

<a id="compatibility-files"></a>
### Files, compositing and handoff

**Check which layers, masks and source artwork will still be editable after a PSD exchange.**

Available means you can finish the named task within the listed limits. Partial means some steps or editable data do not transfer. External requires a separate application. Out of scope covers Adobe-hosted services.

See chapters 18 and 20 for step-by-step instructions. The Photoshop return checks cover selected examples, including mixed text, compound masks, artboards, spot inks and shared sources. They cannot predict every file.

| Workflow | Support | What you can do in NeuralChroma |
| --- | --- | --- |
| Layered PSD and PSB | Partial | Exchange groups, masks, clipping, common blend data, horizontal type with supported inline formats, embedded Smart Objects, solid and gradient fills, compound vector contours and supported artboards. Complex type, other shapes and unknown effects may use cached pixels or be omitted. Some files open as a composite. |
| High-bit-depth interchange | Partial | Read and write layered 8-, 16- and 32-bit files. Floating-point RGB and grayscale pixel layers can keep negative and above-white samples. Masks and previews have lower precision. Confirm the document profile and check HDR effects separately. |
| Embedded and shared Smart Objects | Partial | Convert layers, make shared or independent copies, replace contents and manually refresh a linked XCF, PNG, JPEG, WebP or TIFF. Native Smart Objects can store up to 128 MiB per cached XCF source, including linked files. Identical sources share one document cache until their contents diverge. Workday reads older layer-based caches. Use the current build to reopen newly saved Smart Object contents. Embed cached contents converts every shared instance even when the linked file is offline. Native instances support rotation and four-corner perspective within their bounds. PSD/PSB supports embedded PSD, PSB, PNG and JPEG up to 32 MiB per source. Arbitrary meshes and external Photoshop file links do not round-trip. |
| Smart Filters | Partial | Save local stacks of up to 32 filters and add them in one undo step. Copy a stack from another layer and optionally scale its filter mask to the destination. Mask, reorder, blend or hide filters. PSD/PSB support includes Gaussian Blur, Motion Blur, Unsharp Mask, Median, High Pass, Invert, Minimum, Maximum, Mosaic, Levels, Curves, Brightness/Contrast, Posterize and single-cutoff Threshold. Custom percentiles become Median. Mosaic cells become square. |
| Adjustment layers | Partial | Fifteen types use the live composite below and a mask. Channel Mixer has three output rows and constants. Selective Color has nine ranges and relative or absolute corrections. Both read and write PSD adjustment blocks. Their rendering can differ from Photoshop. White Balance is XCF-only. Gradient Map uses two colors. |
| Fill layers | Available | Layer → New Fill Layer provides editable solid colors, linear and radial gradients, and patterns. XCF saves the recipe. PSD/PSB can preserve solid and supported gradient fills. Pattern fills use rendered pixels. |
| Styles and Blend If | Partial | Eight effects support copy and paste, local presets and editable PSD settings. Blend If stores independent split endpoints for Gray, Red, Green and Blue on This Layer and Underlying Layer. Repeated instances of an effect are unsupported. |
| Layer Comps | Available | Capture named combinations of visibility, offsets, opacity, blend settings and mask enablement. Export selected comps as PNG, JPEG, WebP or TIFF into unused numbered files. Export stops at a name collision. XCF stores the comps. PSD/PSB carries only the current arrangement. |

<a id="compatibility-selections"></a>
### Selections, masks and channels

**Choose a selection tool and decide how to store or combine the resulting mask.**

| Workflow | Support | What you can do in NeuralChroma |
| --- | --- | --- |
| Save and Load Selection | Available | Save a selection in a named alpha channel and combine it with another using Replace, Add, Subtract or Intersect. Load can invert the source. XCF and PSD/PSB retain named masks. |
| Quick Mask | Available | Q toggles a red overlay or grayscale view. Paint with the brush, pencil or eraser. X swaps black and white. Shift+Q opens the radial palette. |
| Object Selection and Quick Selection | Available | Shift+W cycles the wand tools. Brush over visible pixels to grow a region. Hover to preview Apple Vision instances, then click or box a subject. Without an instance, the tool estimates the foreground from contrast with the border. |
| Magnetic Lasso | Available | Trace a freehand boundary with adjustable snap width. Release to close the selection. The tool uses a preview up to 2048 pixels on the longest edge. |
| Hair and fur refinement | Available | Refine Edge Brush estimates fractional coverage inside a stroke. Refine Hair processes the entire selection boundary. Both use local foreground and background colors and work best with a contrasting background. |
| Live vector masks | Partial | Combine up to 16 linked closed contours by adding, subtracting or intersecting in Paths. Add group mask keeps the layer’s own mask intact. XCF retains path links. Supported PSD contours retain geometry and operations. Check nested masks and edge rendering on return. |
| Channel editing and Calculations | Available | Apply Image blends onto pixels, masks or alpha channels. Calculations combines two single-channel sources into a selection or saved alpha channel. Both support other open documents of the same dimensions. For direct component edits, select Brush or Pencil on an RGB pixel layer, choose Red, Green or Blue in the options bar, and paint with white or black. The other channels and transparency stay fixed. Choose RGB to resume normal painting. |

<a id="compatibility-painting"></a>
### Painting, retouching and transforms

**Compare brush settings, local repairs and the limits of geometric edits.**

| Workflow | Support | What you can do in NeuralChroma |
| --- | --- | --- |
| Photoshop brush packs | Partial | Import sampled and supported computed tips. Adjust spacing, angle, roundness, scatter, jitter, texture and a moving second tip. Save independent size and opacity pressure responses, plus tilt for angle and size. Commercial presets, bristles and arbitrary Adobe dynamics may differ. ABR export contains a sampled stamp. |
| Create and share brushes | Partial | Define a tip from the canvas or selection. Combine it with grain or another tip. Save dynamic settings in the local library. ABR v2 exports a single combined sampled tip with spacing and name. |
| Mixer Brush | Partial | Wet controls pickup and Paint mix adds foreground color. The load distance controls how fast paint runs out along a stroke. Set it to zero for continuous paint. A multi-color reservoir carried between strokes remains unsupported. |
| History Brush and snapshots | Available | Save named, layered snapshots in History. Brush from the matching layer or merged image with Y, restore the active layer’s pixels or open the snapshot as a new document. Snapshots last until the document closes. |
| Patch and Content-Aware Move | Available | Use Edit or the Healing Brush options. Drag a selected defect onto clean texture and adjust tone matching, or move the selected subject and let offline repair fill its former position. Both work on one pixel layer. |
| Content-Aware Scale | Available | Resize a pixel layer and its mask using seam carving. Protect an active selection or saved alpha channel. A full-canvas layer can resize the canvas too. Protection is a preference when the requested size leaves too little background. |
| Puppet Warp | Partial | Place and rotate pins on a triangular mesh and adjust stiffness. Reopen a warped copy in XCF to change its pins. Keep its original source layer. Bounds remain fixed and there is no pin-depth ordering. |
| Vanishing Point | Partial | Define up to 12 connected four-corner planes. Paint, Option-click a clone source or place a decal from a file or image clipboard. Commit to a new pixel layer. The result does not carry Photoshop’s editable perspective grid. |
| Face-Aware Liquify | Partial | Apple Vision locates faces locally on Mac. Select a face to adjust the eyes independently, nose, lips, smile, forehead and jaw. Detection depends on the pose. Check the preview before applying. |

<a id="compatibility-design"></a>
### Photography, print and design

**Check RAW adjustments, color plates, lettering and layout exports before delivery.**

| Workflow | Support | What you can do in NeuralChroma |
| --- | --- | --- |
| Camera Raw and Lightroom handoff | Partial | Develop Studio combines global tone, HSL, gradient and color controls with up to eight local radial or linear masks. Save mask presets locally. Mapped XMP fields are supported. Adobe process versions, profiles and AI masks do not transfer exactly. |
| Auto-Align Layers | Partial | Register the active layer against a reference by translation, rotation and scale, or perspective. Check the preview and keep the original when applying the aligned copy. Low-detail photos can lack reliable matches. Lens correction and stack-wide registration remain open. |
| CMYK and Lab documents | Partial | Separate the visible artwork or open a compatible process PSD to edit channel plates. Recompose an RGB preview or export a flat 8- or 16-bit CMYK or Lab PSD directly from the plates. Ordinary layered exports and layer blending remain RGB. Use an appropriate CMYK proof profile for separation. |
| Spot inks | Partial | Create named ink plates from a selection or start blank. Proof spot inks makes a tint preview using solidity. Show excess ink flags total CMYK coverage above the chosen limit. Both create undoable layers. Check actual overprinting and press limits in calibrated prepress software. |
| Character and paragraph styles | Partial | Select words in Typography to change font, size, color, bold, italic, underline or strikeout. Up to 256 ranges can remain editable in XCF. Basic mixed character formatting transfers through PSD. Named styles link to whole layers in XCF. Applying a whole-layer style may replace local formatting. |
| Live type on paths | Partial | Use one path with an editable text recipe for font, size, tracking, kerning, ligatures, color and baseline. Moving its anchors updates the lettering. Rasterize to paint directly. PSD exports rendered pixels. |
| Artboards | Partial | Layer → New Artboard Group creates a clipped group. Export a top-level artboard separately to exclude overlays from adjacent groups. Loose frames use the visible composite. PSD/PSB can preserve supported artboard bounds and group contents. |
| Save for Web and slices | Partial | File → Web Slices stores up to 64 named rectangular regions in XCF. Compare encoded PNG, JPEG and WebP sizes for a slice up to 4 MP. Set quality and format per slice, then export one or all. Indexed PNG and GIF use their separate export tools. |

<a id="compatibility-automation"></a>
### Automation, collaboration and motion

**Find out which tasks run locally, which need another app and which require an Adobe service.**

| Workflow | Support | What you can do in NeuralChroma |
| --- | --- | --- |
| Photoshop Actions | Partial | Import supported ATN steps with a report of omissions. Includes common filters, selection expansion, contraction, feather, border, smooth, select all, deselect, reselect and pixel crops. Review arguments before batching. Interactive dialogs, unknown descriptors and third-party steps can be skipped. |
| Photoshop plug-ins | External | Run UXP, JSX and 8BF tools in Photoshop using File → Photoshop Handoff on Mac. NeuralChroma’s own Creative FX tools can review, select, install and share up to 64 local pixel kernels or action pipelines per .ncpack.json file. Existing plug-ins are protected from replacement. |
| Creative Cloud Libraries and review | Out of scope | Local brand kits, linked assets and saved copies work independently. Adobe sign-in, Libraries sync, cloud co-editing and hosted review stay outside this project. |
| Generative editing | Partial | Inline Generative Fill, expansion and local repair are available through the editor's own workflows and configured providers. Photoshop generative layer metadata, prompts and variant history are not preserved as an editable Adobe session. |
| Video timeline | Partial | File → Video Timeline supports a playhead, splitting and duplicating audio and video, trims, crossfades, timed audio, levels, fades and undo/redo. Up to 24 clips and ten minutes, with a 30-second preview and MP4 output. Timeline data stays on this Mac. Photoshop timeline interchange is unsupported. |

---

<a id="everyday"></a>
## Chapter 20: What’s new in 1.7

*Try 30 everyday editing workflows. Choose a task below to open its instructions in this manual.*

<a id="everyday-files"></a>
### Make a variant and deliver the right files

**Keep a master XCF, prepare a second version and export individual assets.**

Open a recent project and use Save As to work under a new name. Select the layers you need for delivery and export them to a fresh folder. If you also exported a composite, use Export Again after the next revision.

When you finish, review all modified tabs together. Save nested Smart Object contents before closing the parent project.

- [Save As and Save Copy](#save-as-and-save-copy)
- [Open Recent](#open-recent)
- [New Document presets](#new-document-presets)
- [Close All and Close Other Tabs](#close-all-tabs)
- [Export Again](#export-again)
- [Export Selected Layers](#export-selected-layers)

<a id="everyday-retouch"></a>
### Straighten, crop and retouch a photograph

**Make a portrait crop and remove a small distraction without painting on the source layer.**

Start on an unlocked raster copy. Trace a horizon with Straighten, then set a 4 by 5 crop. Choose Heal and create a retouch layer. Sample nearby texture and paint over the distraction. Toggle that layer to compare the repair.

Pin a color reading before adjusting the image. Switch to a reference image to sample a target color, then return to Color Samplers to check the result.

- [Crop ratios and portrait swap](#crop-ratios)
- [Straighten a horizon](#straighten)
- [Clone and Heal on a new retouch layer](#new-retouch-layer)
- [Eyedropper sample area](#average-eyedropper)
- [Bucket fill with Close Gap and Grow](#bucket-close-gap)
- [Temporary Eraser](#temporary-eraser)
- [Color Samplers](#color-samplers)
- [Reference Image](#reference-image)

<a id="everyday-layers"></a>
### Revise a layered design

**Find an object under the pointer, reuse a cutout and update repeated text.**

Use Layers Here to identify a product in a busy composition. Copy its mask to an alternate photo. Soften the edge with Feather, then lock the position of the approved artwork.

Use a color label to collect the rows you still need to review. Clear the filter before dragging the selected rows together. Check the proposed text replacements before applying them in one undo step.

- [Lock Transparency and Lock Position](#layer-alpha-position-locks)
- [Reorder selected layers together](#reorder-selected-layers)
- [Color labels and layer filters](#layer-color-labels)
- [Copy or move a layer mask](#copy-move-layer-mask)
- [Layers Here](#layers-here)
- [Find and Replace Text](#find-replace-text)
- [Mask Density and Feather](#mask-density-feather)

<a id="everyday-view"></a>
### Work close up and check the whole image

**Set up guides and a second view, then inspect a selection at pixel scale.**

Frame an area with a fixed-size marquee and zoom to the selection. Hide the selection edges while checking the boundary against the pixel grid. Restore the outline before you continue painting.

Keep Second View zoomed out while you work on details. Switch to Navigator when you need to move the main view. Press ? to customize a shortcut for a command you use often.

- [Hide selection edges](#hide-selection-edges)
- [Magic Wand and All Matching](#wand-all-matching)
- [Customize keyboard shortcuts](#customize-shortcuts)
- [Zoom to Selection or Layer](#zoom-to-selection)
- [Grid, Guides & Snapping](#grid-guides-snapping)
- [Pixel Grid](#pixel-grid)
- [Navigator](#navigator)
- [Fixed Size and Fixed Ratio marquees](#fixed-marquee)
- [Second View](#second-view)

---

<a id="reference-shortcuts-migration-and-troubleshooting"></a>
## Chapter 21: Reference: Shortcuts, Migration Tables & Never-Get-Stuck Guide

*Complete keyboard shortcut map, Photoshop & GIMP Rosetta Stones, troubleshooting matrix, and building from source*

<a id="complete-keyboard-shortcuts"></a>
### Master Keyboard Shortcuts Reference · `? · F1`

**Menu:** `Help → Keyboard Shortcuts & Accessibility`

**Press ? for keyboard help or F1 for this manual. The table lists default shortcuts.**

On Windows and Linux, use Ctrl for ⌘ and Alt for ⌥. The ⇧ symbol means Shift. Press ? outside a text field and open Customize to check or change your bindings. Quick Commands assigns numbered slots separately.

![NeuralChroma Keyboard Shortcuts and Accessibility dialog showing grouped shortcuts for tools, canvas, layers, and AI studios.](images/18-keyboard-shortcuts.jpg)
*Keyboard Shortcuts & Accessibility Quick Card — Full reference accessible anytime from Help or ⌘K.*

| Category | Shortcut | Action |
| --- | --- | --- |
| Files | ⌘S · ⇧⌘S · ⌥⇧⌘S · ⌥⇧⌘W | Save Project · Save As · Save Copy · Export Image |
| View and picking | ⇧⌘H · Shift+F10 · Shift-click with Eyedropper | Toggle selection edges · Layers Here · Pin a color sampler |
| Eraser and masks | Hold E · Option-drag mask thumbnail | Erase until release · Copy a mask to another layer |
| Tools | V · M · L · W · C · U · T | Move · Marquee · Lasso · Magic Wand · Crop · Shape · Text |
| Painting | B · E · S · Y · J · O · R · P | Brush · Eraser · Clone · History Brush · Heal · Dodge/Burn · Smudge · Pencil |
| Tools | N · I · G · H · Z | Pen · Eyedropper · Bucket or Gradient · Hand · Zoom |
| Masks and selection | Q · ⇧Q · ⇧W · ⇧⌘D | Quick Mask · Radial Palette · Cycle wand tools · Reselect |
| Clipboard | ⌘C · ⇧⌘C · ⌘X · ⌘V · ⌥⌘V | Copy · Copy Merged · Cut · Paste · New Document from Clipboard |
| Workflow | ⌘F · Ctrl+Shift+1–9 · Ctrl+Tab · F6 | Repeat Last Filter · Run Quick Command · Cycle documents · Cycle regions |
| Brush Size / Color | [ / ] · X · D | Decrease/Increase Size · Swap FG/BG · Reset Black/White |
| Selection | ⌘A · ⌘D · ⇧⌘I · ⌥⌘R | Select All · Deselect · Invert Selection · Refine Edge |
| Edit & AI Inpaint | ⌘Z · ⇧⌘Z · ⇧⌫ · ⌘/ | Undo · Redo · Offline Content-Aware Fill · Inline Generative Fill |
| Layers | ⇧⌘N · ⌘J · ⇧⌘J · ⌘E · ⇧⌘E · ⌥⇧⌘E · ⌘G | New · Via Copy · Via Cut · Merge Down · Merge Visible · Stamp Visible · Group |
| Studios & Agents | ⌘K · ⇧⌘P · ⇧⌘A · ⇧⌘V · ⇧⌘X · F1 | Command Palette · Vision Copilot · Agent SoM Mode · Voice · Liquify · Complete Manual |
| View & Export | ⌘0 · ⌘1 · ⌘R · ⌥[ / ⌥] · ⇧J · Tab · ⌥⇧⌘W · ⌥⌘V | Fit · 100% · Rulers · Rotate ±15° · Clipping · Focus · Export · New from Clipboard |

<a id="photoshop-and-gimp-rosetta-stone"></a>
### Photoshop & Classic GIMP → NeuralChroma Terminology Rosetta Stone

**Instant translation from classic GIMP internals and Adobe Photoshop menus to NeuralChroma's plain-English UI.**

NeuralChroma deliberately replaces opaque internal GIMP engineering jargon (like 'Drawable', 'Anchor Floating Selection', or 'GEGL Operation') with clear creative language while keeping 100% of GIMP's underlying precision intact.

| Classic GIMP Term | Photoshop Term | NeuralChroma Name & Location |
| --- | --- | --- |
| Drawable | Layer / Mask Target | Layer / Pixels or Layer / Mask (Breadcrumb in Properties) |
| Fuzzy Select | Magic Wand | Magic Wand (W) |
| Layer to Image Size | Expand Canvas Bounds | Expand Layer to Canvas (Properties + Auto-Expand default) |
| Add Alpha Channel | Unlock Background Transparency | Enable Transparency (Layer Menu + 1-click Unstuck fix) |
| GEGL Operation | Smart Filter / Adjustment | Live Non-Destructive Effect (Filter Menu & Properties Grid) |
| Anchor Floating Selection | Commit / New Layer | Pasting creates a real Layer automatically — no floating traps |
| Stroke Selection | Edit → Stroke | Outline Selection (Select Menu & Selection Bar) |
| — | Camera Raw Filter | Camera RAW & Develop Studio (Filter Menu) |
| — | Content-Aware Fill (⇧⌫) | Content-Aware Fill — Offline Rust PatchMatch (⇧⌫) |
| — | Blending Options → Blend If | Channels, CMYK Prepress & Blend-If Studio (Filter Menu) |
| — | Generative Fill | Inline Generative Fill via ANY MCP Server (⌘/) |

<a id="never-get-stuck-troubleshooting"></a>
### Never Get Stuck: Instant Troubleshooting Matrix

**Menu:** `Help → Diagnostics & Engine Inventory…`

**Why an action was blocked and how NeuralChroma's actionable canvas banners resolve it in a single click.**

Classic GIMP infamously needed an entire manual chapter called 'What to do if you are stuck' because operations failed silently. In NeuralChroma, every blocked edit surfaces an immediate glass Unstuck Banner directly on the canvas explaining the exact cause alongside a one-click fix button.

| Symptom / Situation | Root Cause | Instant Fix in NeuralChroma |
| --- | --- | --- |
| Brush strokes don't appear where you paint | Active selection is elsewhere on canvas | Click 'Deselect' on the canvas Unstuck Banner (or press ⌘D / click once) |
| Cannot paint, move, or filter a layer | Layer Content Lock or Group target active | Click 'Unlock Layer' on the Unstuck Banner or select a child raster layer |
| Eraser paints background color instead of transparency | Layer lacks an alpha channel | Click 'Enable Transparency' on the Unstuck Banner (Layer → Enable Transparency) |
| Painting hides pixels instead of applying color | Editing Layer Mask instead of Pixels | Check Properties breadcrumb (`Mask · White reveals`); click layer thumbnail to switch back to Pixels |
| Colors look duller than expected on screen | CMYK Print Soft-Proofing is active | Check Image → Color Mode & CMYK Profiles (or toggle Soft-Proofing off) |
| A selection still limits painting but has no outline | Selection edges are hidden | Use View → Show / Hide Selection Edges (⇧⌘H) or click the indicator. Deselect to remove the selection. |
| Layers will not reorder | The Layers list is filtered or a layer is locked | Clear the filter and check the Position lock before dragging the selected rows. |
| A mask adjustment reopened at 100% and zero feather | Direct painting changed the mask | Undo the paint to recover the earlier controls or continue from the painted result. |
| A menu in the manual is missing | An older build may be open | Check the version in F1 Help. Chapter 20 covers the 1.7 tools. Use ⌘K to find a command by name. |
| A web slice disappeared after a crop | The rectangle is outside the canvas | Undo the crop or expand the canvas with the correct offset. Saving other slices retains hidden regions. |
| A Smart Object link is offline | The source moved | Relink from the package’s Links folder or embed the cached version for all instances. |
| MP4 export cannot start | Missing local media or tools | Check source paths, FFmpeg, ffprobe and the destination name. A previous export is never overwritten. |
| Exported JPEG didn't save layers | JPEG is a flat raster format | Use ⌘S (Save Project .xcf) or Export as Multi-Layer .PSD / .PSB (8/16/32-bit) to preserve layers, groups & masks |
| External MCP server asks for authentication | OAuth token expired or API key missing | Open AI & MCP Studio → click Sign In (OAuth 2.1) or paste API key (enable Allow Private Network for LAN/Tailscale/Docker hosts) |
| Viewport blinks black on Windows 10/11 + NVIDIA RTX | GPU driver blur compositor conflict | Open the Workspace popover (top bar) and enable GPU Safe Mode (Solid Panels) |
| A long filter, AI job, or batch is taking too long | Active host or worker operation in flight | Click Cancel on the progress pill (host-only cancellations leave the engine running; Restart Engine preserves recovery checkpoints) |
| Canvas edited while an async AI job was running | Stale-work revision protection | Choose Place as New Layer, Re-run on Latest, or Discard on the non-blocking AI Conflict Banner |
| Want to report a bug or share GPU diagnostics | In-App Bug Report Composer | Open Help → Report a Bug… (or click Report… on any error toast) to open a pre-filled, privacy-redacted GitHub Issue |

<a id="customize-shortcuts"></a>
### Customize keyboard shortcuts · `?`

**Menu:** `Keyboard help → Customize`

**Find a command by name or key, change its shortcut and resolve conflicts.**

Outside a text field, press ? and choose Customize. Search for a command or key. Click its binding and press a letter with optional modifiers. Escape cancels capture.

Review a conflict before choosing Reassign. System, editing and special keys can be reserved. Changes stay on this device. Restore defaults clears your custom assignments. Use Quick Commands separately to assign a command to a numbered slot.

---

<a id="a-z-master-index"></a>
## A–Z Master Index (284 Entries)

### #

- **[16-Bit & 32-Bit Float HDR Studios (CPU Fallback)](#save-vs-export-and-pro-formats)** — All 8 creative studios + Cmd+J/LUTs/Freq-Sep preserve native 16/32-bit float precision with automatic CPU fallback
- **[16-bit Integer / Half-Float HDR](#color-modes-bit-depths-and-profiles)** — High-precision and half-float linear color pipelines
- **[3-Way Color Grading Wheels](#luts-color-wheels-and-color-match)** — DaVinci-style Lift, Gamma, and Gain color wheels
- **[32-bit Float Linear HDR](#color-modes-bit-depths-and-profiles)** — Unclamped VFX/cinema float precision & Radiance .hdr export
- **[3D Depth Studio (Bokeh, Fog, Relighting)](#liquify-mesh-warp-and-depth-studio)** — Optical depth-of-field bokeh, atmospheric fog, and 3D relighting
- **[3D LUT Color Grade (.cube)](#luts-color-wheels-and-color-match)** — Load .cube LUTs and built-in cinema film looks
- **[3D WebGL2 Relighting Rig](#realtime-3d-relighting-rig)** — Drag 3 colored 3D lights over live normal-mapped 2D photos at 60fps
- **[8-Channel HSL Color Mixer](#develop-studio-panels)** — Targeted Hue, Saturation, and Luminance across 8 color bands
### A

- **[A/B Visual Variant Contact Sheet](#vision-llm-copilot-variants-and-voice)** — Compare live grading variants side-by-side and promote winners
- **[About NeuralChroma & Origin Story](#about-neuralchroma-origin)** — Marco van Hylckama Vlieg credits, commit 75be47e8 story & GPLv3
- **[ACEScg / ACES Filmic Tone Mapping](#develop-studio-panels)** — Cinema wide-gamut ICC profile and HDR filmic compression
- **[Add Alpha Channel (Enable Transparency)](#layer-types-and-photoshop-operations)** — Enable transparency on opaque raster layers
- **[Adjustment Layers](#adjustment-layers-styles-and-live-filters)** — Non-destructive Curves, Levels, Hue/Sat, B&W, and Color Balance layers
- **[Adobe Creative Assets & Migration Hub](#adobe-creative-assets-migration-hub)** — Pure-Rust importer for .aco, .ase, .gpl, .xmp, .abr v6+, .grd, .pat, .asl & .atn
- **[Adobe RGB (1998) Profile](#color-modes-bit-depths-and-profiles)** — Wide-gamut print & photography working color space
- **[Aerochrome Infrared Film FX](#pro-creative-fx-and-plugin-sandbox)** — Infrared false-color crimson foliage & deep cobalt sky look
- **[Agent Hub (Local MCP Server & Skills)](#built-in-local-mcp-server)** — Start 127.0.0.1:47321/mcp, manage Macro Skills & C2PA Provenance
- **[AI & MCP Studio](#connecting-any-mcp-server)** — Connect Scenario, Magnific, Hedra, Higgsfield, Replicate, or any MCP
- **[AI Batch Folder Studio](#recipes-artboards-window-capture-and-ai-batch)** — Batch-process up to 200 images with AI presets or Macro Skills
- **[AI Style Prompt Lock (Brand Kit)](#brand-kit-and-ai-style-lock)** — Auto-inject brand guidelines into Generative Fill and Vision Copilot
- **[Alignment & Distribution](#universal-move-and-smart-guides)** — Align and distribute layers relative to canvas or multi-selection
- **[Anamorphic Cinema Lens Flare](#pro-creative-fx-and-plugin-sandbox)** — Horizontal optical highlight streak flare in Pro Creative FX Suite
- **[Animation & Motion Timeline (GIF89a)](#animation-and-motion-timeline)** — Keyframe motion curves, onion skinning, and pure-Rust looping GIF89a
- **[Anthropic Claude Vision Copilot](#vision-llm-copilot-variants-and-voice)** — Use Claude as an interactive multimodal art director
- **[AppImage / .deb / .msi / .dmg CI Releases](#cross-platform-ci-and-homebrew)** — Automated cross-platform GitHub Actions release matrix
- **[Apply Image](#channel-blending)** — Blend a source into pixels, a layer mask or a saved channel.
- **[Artboards (Multi-Artboard Export)](#recipes-artboards-window-capture-and-ai-batch)** — Multiple named export frames on one canvas
- **[Ask NeuralChroma](#ask-neuralchroma)** — Find an offline guide and follow the highlighted controls in the editor.
- **[Asset Library and Project Package](#package-project)** — Collect files and relink artwork using project.json
- **[Auto Panorama Stitch](#photo-merge-hdr-focus-panorama)** — Overlap-aligned multi-photo horizontal panorama blending
- **[Auto-Expand Layer Boundaries](#layer-types-and-photoshop-operations)** — Eliminates clipped layer painting boundaries automatically
- **[Auto-Name Layers (Vision-LLM)](#vision-llm-copilot-variants-and-voice)** — Automatically rename untitled layers based on visual content
- **[Auto-Polish Autonomous Agent Loop](#autonomous-auto-polish-loop)** — Iterative Plan → Execute → Diff → Vision-LLM Self-Critique loop
### B

- **[Backdrop (Inspection Modes)](#canvas-navigation-and-view-modes)** — Checkerboard, White, Black, and Garment swatch backdrops
- **[Bayer 4×4 Pixel-Art Ditherer](#pro-creative-fx-and-plugin-sandbox)** — Ordered retro palette quantization & pixel-art dithering
- **[Before / After Split-Screen Wipe](#canvas-navigation-and-view-modes)** — Interactive WebGL2 scissor comparison curtain
- **[Bevel & Emboss (Layer Styles fx)](#adjustment-layers-styles-and-live-filters)** — Dimensional bevel, stroke, glow, and shadow layer effects
- **[Bézier Vector Boolean Pathfinder](#bezier-vector-pathfinder-svg)** — Union, Subtract, Intersect, Exclude vector shapes + true SVG export
- **[Bit Depth (8 / 16 / F16 / 32-bit Float)](#color-modes-bit-depths-and-profiles)** — Switch document channel precision up to 32-bit Float Linear HDR
- **[Blend Modes](#masks-clipping-and-blend-modes)** — Multiply, Screen, Overlay, Soft Light, Color, Luminosity, Pass-Through
- **[Blend-If Luminosity Sliders](#photoshop-blend-if-sliders)** — Photoshop-style split-handle shadow/highlight knockout sliders
- **[Blueprint Technical Schematic FX](#pro-creative-fx-and-plugin-sandbox)** — Edge-detected cyanotype architectural blueprint grid filter
- **[Brand Kit & Design Tokens Drawer](#brand-kit-and-ai-style-lock)** — Multi-brand swatches, fonts, and AI Style Lock management
- **[Brush Library and Photoshop brushes (.abr)](#krita-engine-symmetry-and-abr)** — Import, browse and save brush tips. Edit spacing, scatter, size and opacity jitter, angle, roundness and pressure.
- **[Brush Tool & Dynamics](#brush-retouch-and-vector-tools)** (`B`) — Pressure-sensitive painting with [ / ] sizing and stabilizer
- **[Bucket fill with Close Gap and Grow](#bucket-close-gap)** (`G`) — Fill enclosed line art even when small breaks interrupt the outline.
- **[Bug Report Composer (In-App Sanitized Diagnostics)](#cross-platform-ci-and-homebrew)** — Help → Report a Bug… with redacted OS/GPU/error diagnostics and pre-filled GitHub Issue Forms
### C

- **[C2PA Edit & AI Provenance Ledger](#built-in-local-mcp-server)** — Auditable record of human, local AI, and MCP edits with JSON export
- **[Calculations](#channel-blending)** — Combine two sources into a selection or alpha channel.
- **[Camera RAW & Develop Studio](#develop-studio-panels)** — Lightroom-style Basic, Dehaze, Clarity, 8-Ch HSL, Split Toning & HDR
- **[Cancel & Recover (Long Operation Cancellation)](#drag-and-drop-and-recovery)** — Cancel host inference, studio, or worker operations cleanly without restarting a healthy engine
- **[Canonical Zoom Stops & Live Modifier Cursors](#canvas-navigation-and-view-modes)** — Crisp 100→125→150→200→300→400% wheel/keyboard zoom steps and live Shift/Option cursor glyphs
- **[Canvas Rotation & Mirror View](#canvas-navigation-and-view-modes)** (`⌥[ / ⌥]`) — Non-destructive GPU viewport rotation and horizontal flip
- **[Canvas Source Binder (MCP)](#connecting-any-mcp-server)** — Send Full Canvas, Active Layer, Selection Crop, or Mask to any MCP tool
- **[Capture Layered macOS Windows](#recipes-artboards-window-capture-and-ai-batch)** — Acorn-style desktop capture placing each window on its own layer
- **[Channels Inspector (R/G/B/A & C/M/Y/K)](#cmyk-plates-and-tac-heatmap)** — Inspect and extract individual color and print separation plates
- **[Check for Updates (Automatic Installation)](#cross-platform-ci-and-homebrew)** — Background downloads, installation on quit, Skip Version and manual updates
- **[Chromatic Aberration FX](#pro-creative-fx-and-plugin-sandbox)** — Radial optical RGB channel lens fringing
- **[Circle Emblem / Curved Path Text](#typography-and-text-warp)** — Bend typography along circular emblems, arcs, waves, and flags
- **[Clarity & Atmospheric Dehaze](#develop-studio-panels)** — Edge-aware midtone punch and atmospheric haze removal
- **[CLI Script Bar (⌘K >)](#command-palette-and-cli)** (`⌘K >`) — Type '>' in Command Palette to execute deterministic commands
- **[Click-to-Deselect (Photoshop Behavior)](#marquees-marching-ants-and-deselect)** (`Click / ⌘D`) — Single click clears active marching-ants selection cleanly
- **[Clipboard New Document](#clipboard-new-doc-and-tether)** (`⌥⌘V`) — Instantly create an auto-sized document from system clipboard
- **[Clipping Mask (Clip to Layer Below)](#masks-clipping-and-blend-modes)** — Constrain upper layer visibility to the opaque silhouette beneath
- **[Clipping Warnings (Shadow/Highlight Zebra)](#hdr-ev-scrubber-and-gamut-warning)** (`⇧J`) — Real-time red/blue GPU overlay flagging blown whites and crushed blacks
- **[Clone and Heal on a new retouch layer](#new-retouch-layer)** (`S · J`) — Sample visible artwork and put the repair on a separate transparent layer.
- **[Clone Stamp & Healing Brush](#brush-retouch-and-vector-tools)** (`S / J`) — Option-click source sampling for clean pixel retouching
- **[Close All and Close Other Tabs](#close-all-tabs)** — Review several projects at once and choose which to save, discard or keep open.
- **[CMYK 4-Channel TIFF & JPEG Export](#save-vs-export-and-pro-formats)** (`⌥⇧⌘W`) — Genuine 4-channel print-press CMYK files (macOS ColorSync + Rust TIFF)
- **[CMYK Out-of-Gamut Neon Warning](#hdr-ev-scrubber-and-gamut-warning)** — Real-time GPU zebra overlay marking unprintable neon RGB colors
- **[CMYK Print Soft-Proofing (FOGRA39 / SWOP)](#color-modes-bit-depths-and-profiles)** — Live ICC press ink preview via libgimpcolor proofing transform
- **[Color labels and layer filters](#layer-color-labels)** — Tag related layers and groups, then narrow the Layers panel to the rows you need.
- **[Color Match (Reinhard LAB Transfer)](#luts-color-wheels-and-color-match)** — Match the color mood of any reference image automatically
- **[Color Modes (RGB / CMYK / Grayscale / Indexed)](#color-modes-bit-depths-and-profiles)** — Complete document color model management
- **[Color Samplers](#color-samplers)** (`Eyedropper · Shift-click`) — Pin up to eight readings and compare them before and after a color correction.
- **[ComfyUI Local Offline Repair](#inline-generative-fill-and-live-sketch)** — Strict loopback 127.0.0.1 local diffusion inpainting workflow
- **[Command Palette (Natural-Language Search)](#command-palette-and-cli)** (`⌘K`) — Instant fuzzy search over all actions, synonyms, and CLI script bar
- **[Compact Pro Mode & Focus Mode](#studio-ui-anatomy)** (`Tab`) — High-density workspace mode and distraction-free full-canvas focus
- **[Compatibility Report & Protected Open](#drag-and-drop-and-recovery)** — Safe read-only protection when legacy XCF files reference missing ops
- **[Content-Aware Fill (Offline PatchMatch)](#content-aware-fill-offline)** (`⇧⌫`) — Pure-Rust offline texture-synthesizing object erasure on all OSes
- **[Content-Aware Move and Patch Tool](#history-and-retouch)** — Move a subject and repair the gap or drag a defect onto clean texture.
- **[Content-Aware Scale](#history-and-retouch)** — Protect a selection or saved channel when resizing a layer.
- **[Copy Merged](#clipboard-and-paste)** — Copy the visible composite to another Mac app
- **[Copy or move a layer mask](#copy-move-layer-mask)** — Reuse a pixel mask on another layer in the same document.
- **[Crash Recovery Checkpoints](#drag-and-drop-and-recovery)** — SHA-256 background checkpoints that never corrupt source files
- **[Crop ratios and portrait swap](#crop-ratios)** (`C`) — Constrain a crop to the original proportions, a preset or a custom width and height ratio.
- **[Crop Tool Generative Expand (Outpainting)](#crop-generative-expand)** (`C`) — Drag crop handles outside canvas to outpaint offline or with MCP AI
- **[Cross-Platform Graceful Degradation](#portrait-retouch-and-cross-platform-matrix)** — Exact Linux, Windows, and macOS engines for every AI & CMYK feature
- **[CRT Phosphor Tube & Scanlines FX](#pro-creative-fx-and-plugin-sandbox)** — Barrel curvature, RGB phosphor triads, and retro scanlines
- **[Curves, Levels & Exposure Filters](#adjustment-layers-styles-and-live-filters)** — Live editable non-destructive GEGL tonal adjustments
- **[Custom Plugin Sandbox (.neuralchroma-plugin.json)](#pro-creative-fx-and-plugin-sandbox)** — Write, live-preview, and save custom JS pixel-kernel plugins
- **[Customize keyboard shortcuts](#customize-shortcuts)** (`?`) — Find a command by name or key, change its shortcut and resolve conflicts.
### D

- **[De-Rasterize Text (OCR → Live Text)](#ocr-derasterize-and-explode-layers)** — Convert flat raster text back into editable text layers + clean BG
- **[Define Brush and Export ABR](#brush-exchange)** — Turn a selection into a reusable brush tip
- **[Dehaze (Atmospheric Clarity)](#develop-studio-panels)** — Cut atmospheric haze and restore deep sky contrast
- **[Describe an Edit](#filter-recipes)** — Turn an offline instruction into a stack of editable filters
- **[Deselect](#marquees-marching-ants-and-deselect)** (`⌘D`) — Clear active selection via ⌘D, Esc, or single canvas click
- **[Diagnostics & Engine Inventory](#never-get-stuck-troubleshooting)** — Verify zero-GTK worker status, GEGL op count, and runtime health
- **[Display P3 & DCI-P3 Profiles](#color-modes-bit-depths-and-profiles)** — Modern wide-gamut Apple & cinema RGB working profiles
- **[Dithering](#indexed-color-and-png)** — Compare diffusion, reduced bleed and pattern dithering
- **[Dodge, Burn & Smudge](#brush-retouch-and-vector-tools)** (`O`) — Localized luminance sculpting and painterly blending
- **[Drag-and-Drop (Place as Layer vs Open Tab)](#drag-and-drop-and-recovery)** — Interactive choice overlay when dropping images onto an open canvas
- **[Drago Logarithmic HDR Tone Mapping](#develop-studio-panels)** — Natural perceptual dynamic-range compression for HDR stills
- **[Drawable (GIMP Terminology Map)](#photoshop-and-gimp-rosetta-stone)** — Mapped cleanly to Layer / Pixels and Layer / Mask in NeuralChroma
- **[Drop Shadow & Layer Styles (fx)](#adjustment-layers-styles-and-live-filters)** — Live editable shadow, stroke, glow, bevel, and gradient overlay effects
### E

- **[Elliptical & Rectangular Marquee](#marquees-marching-ants-and-deselect)** (`M`) — Geometric selections with Shift/Alt boolean modifiers
- **[ExFAT & FAT32 Safe Numbered Exports](#save-vs-export-and-pro-formats)** — Zero-recopy exclusive publishing for batch, AI batch & artboard exports on ExFAT/FAT32/SMB volumes
- **[EXIF, XMP & ICC Metadata Preservation](#save-vs-export-and-pro-formats)** — Full EXIF, UTF-8/16/32 XMP, DPI & ICC round-trips across JPEG, PNG, TIFF, WebP, PSD & PSB
- **[Expand Layer to Canvas](#layer-types-and-photoshop-operations)** — Grow layer bounds to match full document dimensions
- **[Explode Flat Image into Layers](#ocr-derasterize-and-explode-layers)** — 1-click separation into Clean BG + Sky + Subject + OCR Text layers
- **[Export Again](#export-again)** — Repeat the last successful export for the active tab after a revision.
- **[Export Image Studio](#save-vs-export-and-pro-formats)** (`⌥⇧⌘W`) — Export PNG, JPEG, WebP, 8/16/32-bit PSD & PSB, CMYK TIFF/JPEG, HDR, HEIC, PDF
- **[Export Recipes (@1x/@2x/@3x)](#recipes-artboards-window-capture-and-ai-batch)** — Repeatable multi-scale asset delivery recipes
- **[Export Selected Layers](#export-selected-layers)** — Write a transparent PNG for each selected layer or group in a new Layers folder.
- **[Eyedropper Color Sampler](#brush-retouch-and-vector-tools)** (`I`) — Sample merged or active-layer color values with out-of-gamut readouts
- **[Eyedropper sample area](#average-eyedropper)** (`I`) — Average a patch of color to avoid picking a single grain or compression artifact.
### F

- **[Face Landmarks & Portrait Retouch](#portrait-retouch-and-cross-platform-matrix)** — Automated skin smoothing, eye brightening, and lip vibrance
- **[FFmpeg and ffprobe](#movie-export)** — Check requirements and time limits for movie export
- **[File Associations (macOS Open-With)](#welcome-and-opening-files)** — Double-click .xcf, .psd, .psb, .hdr, .heic, .png, .jpg directly from Finder
- **[Fill Layers](#layer-comps-and-fills)** — Edit solid colors, gradient stops and pattern tiles independently of the mask.
- **[Film Grain (Anti-Banding & Noise)](#mesh-gradient-and-halftone-studio)** — Procedural gradient dither grain and GEGL RGB film grain filter
- **[Filter Stacks and Smart Filters](#filter-recipes)** — Copy a stack and its mask from another layer
- **[Find and Replace Text](#find-replace-text)** — Update a repeated name or date across editable type layers in a single undo step.
- **[Fixed Size and Fixed Ratio marquees](#fixed-marquee)** (`M`) — Place a selection with exact dimensions or keep its proportions while dragging.
- **[Flatten Image](#layer-types-and-photoshop-operations)** — Composite all layers into a single opaque base layer
- **[Focus Stacking (Macro Photo Merge)](#photo-merge-hdr-focus-panorama)** — Laplacian sharpness energy fusion across macro depth slices
- **[FOGRA39 & SWOP v2 CMYK Profiles](#color-modes-bit-depths-and-profiles)** — European and North American offset press ICC profiles
- **[Free Transform (Resize & Rotate Handles)](#universal-move-and-smart-guides)** (`V`) — Direct on-canvas corner/edge scale and rotation handles
- **[Frequency Separation](#krita-engine-symmetry-and-abr)** — Split portrait texture and color into separate retouching layers
- **[Fuzzy Select → Magic Wand](#marquees-marching-ants-and-deselect)** (`W`) — Contiguous color tolerance selection tool
### G

- **[Gaussian Blur, Motion Blur & High Pass](#adjustment-layers-styles-and-live-filters)** — Live non-destructive optical blur and sharpening filters
- **[GEGL Non-Destructive Filter Stack](#adjustment-layers-styles-and-live-filters)** — Editable filter pills attached to every layer
- **[Gemini Vision-LLM Art Director](#vision-llm-copilot-variants-and-voice)** (`⇧⌘P`) — Google Gemini 2.5 Pro/Flash multimodal canvas critique and planning
- **[Generative Fill (Inline Selection AI)](#inline-generative-fill-and-live-sketch)** (`⌘/`) — Prompt any connected MCP model inline inside active selections
- **[GIF89a Pure-Rust Animated Export](#animation-and-motion-timeline)** — Zero-dependency LZW looping animated GIF encoder on all OSes
- **[GIMP 3.2.8 Core & GPL-3.0-or-later](#about-neuralchroma-origin)** — Full XCF fidelity and GPLv3 licensing compliance
- **[GPU Safe Mode (Solid Panels)](#studio-ui-anatomy)** — Persisted Workspace toggle disabling glass blur for rock-solid Windows 10/11 & NVIDIA RTX rendering
- **[Gradient Map & Split Toning](#develop-studio-panels)** — 3-stop tonal color remapping and shadow/highlight tinting
- **[Grayscale & Indexed Color Modes](#color-modes-bit-depths-and-profiles)** — Choose 2–256 colors, custom palettes and dithering
- **[Grid, Guides & Snapping](#grid-guides-snapping)** — Place guides precisely or lay out columns and rows with margins and gutters.
- **[Group & Ungroup Layers](#layer-types-and-photoshop-operations)** (`⌘G / ⇧⌘G`) — Organize layer hierarchies in pass-through folders
- **[Guides & Pixel Rulers](#canvas-navigation-and-view-modes)** (`⌘R`) — Drag alignment guides from top and left rulers
### H

- **[Halftone & Risograph Print Studio](#halftone-risograph-preview)** — CMYK Rosette, 2-Ink Risograph duotone, Pop-Art dots, and scanlines
- **[HDR Display EV Scrubber (-4 to +4 EV)](#hdr-ev-scrubber-and-gamut-warning)** — Real-time WebGL2 exposure stop preview for HDR documents
- **[HDR Exposure Bracket Merge (32-Bit)](#photo-merge-hdr-focus-panorama)** — Mertens multi-exposure fusion opened directly as 32-bit Float HDR
- **[HDR Tone Mapping (ACES / Reinhard / Drago)](#develop-studio-panels)** — Compress 16/32-bit float dynamic range for display and print
- **[Hedra & Higgsfield MCP Connectors](#connecting-any-mcp-server)** — Connect generative video/image MCP providers with OAuth
- **[HEIC / PSD / PSB / HDR / SVG / PDF Import](#welcome-and-opening-files)** — Broad cross-format file opening with 8/16/32-bit layered PSD & PSB fidelity
- **[Hide selection edges](#hide-selection-edges)** (`⇧⌘H`) — Hide the marching ants while you inspect a boundary. The selection still limits your edits.
- **[Histogram & Live RGB Scopes](#hdr-ev-scrubber-and-gamut-warning)** — Real-time Luminance, Red, Green, and Blue tonal distribution HUD
- **[History Brush and Snapshots](#history-and-retouch)** (`Y`) — Paint from a saved state, restore pixels or open a layered copy.
- **[History Timeline](#adjustment-layers-styles-and-live-filters)** — Jump directly to any past undo state from the right inspector
- **[Homebrew Cask (brew install --cask neuralchroma)](#cross-platform-ci-and-homebrew)** — macOS Homebrew Cask packaging recipe
### I

- **[Indexed Color and PNG-8](#indexed-color-and-png)** — Choose a palette, maximum color count and transparency
- **[Ink Limit Alert (TAC %)](#cmyk-plates-and-tac-heatmap)** — Highlight CMYK Total Area Coverage exceeding 280%–340% press limits
- **[Isometric 3D Extrude FX](#pro-creative-fx-and-plugin-sandbox)** — Stepped isometric depth shadow extrusion for icons and typography
### K

- **[Kaleidoscope Optical Prism FX](#pro-creative-fx-and-plugin-sandbox)** — Multi-segment mirrored optical kaleidoscopic reflection
- **[Ken Burns & Parallax Motion Presets](#animation-and-motion-timeline)** — Smooth ease-in-out looping motion curves for static artwork
- **[Keyboard Shortcuts Reference](#complete-keyboard-shortcuts)** (`F1`) — Complete categorized shortcut reference card
- **[Krita Radial Brush Palette](#krita-engine-symmetry-and-abr)** (`⇧Q`) — Cursor-anchored quick brush, size, color, and symmetry ring
### L

- **[Lasso & Polygonal Lasso](#marquees-marching-ants-and-deselect)** (`L`) — Freehand and precision polygon marching-ants selection
- **[Layer Comps](#layer-comps-and-fills)** — Recall named combinations of visibility, position and appearance.
- **[Layer Masks (White Reveals / Black Hides)](#masks-clipping-and-blend-modes)** — Non-destructive grayscale transparency masks
- **[Layer Styles (fx)](#adjustment-layers-styles-and-live-filters)** — Stroke, Drop Shadow, Glow, Bevel, Color & Gradient Overlay
- **[Layer via Copy / Cut](#layer-types-and-photoshop-operations)** (`⌘J / ⇧⌘J`) — Duplicate layer or lift active selection onto a new layer
- **[Layers Here](#layers-here)** (`Shift+F10`) — Choose a layer underneath overlapping artwork without hiding the layers above it.
- **[Lift Subject / Remove Background](#neural-select-and-refine-edge)** — One-click local neural foreground subject cutout mask
- **[Lightroom & Camera Raw .xmp Presets](#adobe-creative-assets-migration-hub)** — Import single .xmp or preset folders & export grades from Develop Studio
- **[Linked Smart Assets (Retained Transform)](#drag-and-drop-and-recovery)** — Place external files retaining non-destructive original resolution
- **[Linked Smart Objects](#shared-smart-objects)** — Manually refresh artwork or embed the last available source
- **[Linux & Windows Compatibility](#portrait-retouch-and-cross-platform-matrix)** — Pure-Rust, Tesseract, and Vision-LLM automatic fallbacks
- **[Liquify Persona (WebGL2)](#liquify-mesh-warp-and-depth-studio)** (`⇧⌘X`) — GPU Push, Bloat, Pinch, Twirl, and Reconstruct brushes
- **[Live AI Sketch / ControlNet Mode](#inline-generative-fill-and-live-sketch)** — Iteratively paint sketches with automatic MCP generation refresh
- **[Live Watch Folder (Tethered Camera)](#clipboard-new-doc-and-tether)** — Auto-import newly arriving DSLR, Continuity Camera, or AI outputs
- **[Local MCP Server — Native Vector, SVG & Photoshop Tools (--mcp-stdio)](#built-in-local-mcp-server)** — Zero-token stdio bridge, 1-click Claude/Cursor/Codex setup, session-bound isolation, 29 tools, 174 documented native commands, SVG-to-layers, Resources & Prompts
- **[Local MCP Server (127.0.0.1:47321/mcp)](#built-in-local-mcp-server)** — Authenticated HTTP JSON-RPC server so AI agents can drive NeuralChroma
- **[Local Versions](#versions-and-recovery)** — Save a named revision and open an independent copy
- **[Lock Transparency and Lock Position](#layer-alpha-position-locks)** — Protect a silhouette while recoloring it, or pin artwork in place while editing its pixels.
- **[Luminosity & Hue Range Mask](#neural-select-and-refine-edge)** — Select highlights, shadows, midtones, skin tones, or sky automatically
### M

- **[Macro Skill Recorder](#built-in-local-mcp-server)** — Record reusable multi-step editing recipes for 1-click & batch replay
- **[Magic Wand and All Matching](#wand-all-matching)** (`W`) — Select every patch of a similar color, including areas separated by other pixels.
- **[Magic Wand Selection](#marquees-marching-ants-and-deselect)** (`W`) — Select contiguous matching color regions with adjustable tolerance
- **[Magnetic Lasso](#marquees-marching-ants-and-deselect)** (`L`) — Snap a freehand trace to contrasting edges
- **[Magnific Creative Upscaler MCP](#connecting-any-mcp-server)** — Connect Magnific MCP for creative 4× detail upscaling
- **[Mandala & Quad Brush Symmetry](#krita-engine-symmetry-and-abr)** — Vertical, horizontal, 4-way quad, and 6/8/12-axis radial painting
- **[Marching Ants (Animated Selection Contour)](#marquees-marching-ants-and-deselect)** — Classic Photoshop-style dual-contrast animated selection outline
- **[Mask Density and Feather](#mask-density-feather)** — Reduce how much a pixel mask hides or soften its edge without repainting it.
- **[Merge Down / Merge Visible / Stamp Visible](#layer-types-and-photoshop-operations)** (`⌘E · ⇧⌘E · ⌥⇧⌘E`) — Photoshop-familiar layer merging and non-destructive stamping
- **[Mesh Gradient Studio (Organic Aura Orbs)](#mesh-gradient-and-halftone-studio)** — Interactive draggable color orbs with anti-banding film grain
- **[Mesh Warp & Perspective Transform](#liquify-mesh-warp-and-depth-studio)** — 4-corner perspective pinning and multi-node Bézier surface warping
- **[ML Auto-Enhance](#portrait-retouch-and-cross-platform-matrix)** — One-click tonal & white-balance enhancement (CoreImage / Rust)
- **[Modern Sandboxed Plugin SDK 2.0 (.ncplugin.json)](#pro-creative-fx-and-plugin-sandbox)** — Multi-parameter typed pixel kernels (CSP-safe AST) & declarative Action Pipelines
- **[Move & Direct Transform Tool](#universal-move-and-smart-guides)** (`V`) — Hover outlines, resize/rotate handles, and explicit targeting modes
- **[My workspaces](#workspace-and-packs)** — Save layouts and switch between tasks
### N

- **[Navigator](#navigator)** — Move around a large canvas while keeping the main view zoomed in.
- **[Neural Hub](#neural-hub)** — Connect services or review a palette in NeuralChroma for Mac.
- **[NeuralChroma plug-in packs](#workspace-and-packs)** — Review a local .ncpack.json file before installing it
- **[Never Get Stuck (Canvas Unstuck Banners)](#never-get-stuck-troubleshooting)** — Actionable on-canvas explanations and 1-click fixes for blocked edits
- **[New Document presets](#new-document-presets)** (`⌘N`) — Save the starting settings for a recurring job, such as a product image or print layout.
- **[Node-Graph Compositor (.neuralchroma-graph.json)](#visual-node-graph-compositor)** — Visual DAG editor wiring GEGL filters and Local AI nodes
- **[Normal Map Estimation & Inspection](#realtime-3d-relighting-rig)** — Multi-scale surface relief normal map generated from 2D photos
### O

- **[OAuth 2.1 + PKCE (MCP Sign-In)](#connecting-any-mcp-server)** — Zero-config browser sign-in for remote studio MCP servers
- **[Object Selection and Quick Selection](#marquees-marching-ants-and-deselect)** (`⇧W`) — Pick an object or grow a selection with a brush
- **[OCR De-Rasterize Text](#ocr-derasterize-and-explode-layers)** — Extract raster text into live editable text layers + inpaint background
- **[Ollama Local Vision-LLM](#vision-llm-copilot-variants-and-voice)** (`⇧⌘P`) — 100% private on-device multimodal Copilot via local Ollama
- **[Onion Skinning (Frame Animation)](#animation-and-motion-timeline)** — Ghost previous and next layers while previewing cel animations
- **[Open Recent](#open-recent)** — Reopen a file while keeping the current project open, or jump to its tab if it is already open.
- **[OpenAI Vision-LLM Copilot](#vision-llm-copilot-variants-and-voice)** (`⇧⌘P`) — GPT-4o / GPT-4.1 visual critique, planning, and verification
- **[Outpainting (Offline Rust / MCP AI)](#crop-generative-expand)** (`C`) — Seamlessly extend images beyond original borders from Crop Tool
- **[Overwrite Source (Save Back JPEG / PNG)](#save-vs-export-and-pro-formats)** — Save opened raster images back cleanly while protecting internal staging & clipboard files
### P

- **[Paste Special](#clipboard-and-paste)** — Paste in place or mask an image inside or outside a selection
- **[PatchMatch Offline Inpainting](#content-aware-fill-offline)** (`⇧⌫`) — Multi-scale pure-Rust texture synthesis for Content-Aware Fill
- **[Pen / Vector Path Tool](#brush-retouch-and-vector-tools)** (`P`) — Place anchor paths and convert paths cleanly into selections
- **[Persistent Keychain MCP Token & Live Rotation](#built-in-local-mcp-server)** — CSPRNG 256-bit token surviving app restarts with instant Rotate Token and Auto-Start toggle
- **[Photo Merge Studio](#photo-merge-hdr-focus-panorama)** — Unified HDR Bracket Fusion, Macro Focus Stack & Panorama Stitch
- **[Photoshop → NeuralChroma Migration Table](#photoshop-and-gimp-rosetta-stone)** — Exact mapping of Photoshop features and shortcuts inside NeuralChroma
- **[Photoshop Actions (.atn)](#adobe-creative-assets-migration-hub)** — Import supported steps and review omissions before running a batch
- **[Photoshop Brushes (.abr)](#brush-exchange)** — Import sampled and supported computed brushes, set pressure and tilt, or export a sampled stamp
- **[Photoshop compatibility · Automation, collaboration and motion](#compatibility-automation)** — Find out which tasks run locally, which need another app and which require an Adobe service.
- **[Photoshop compatibility · Files, compositing and handoff](#compatibility-files)** — Check which layers, masks and source artwork will still be editable after a PSD exchange.
- **[Photoshop compatibility · Painting, retouching and transforms](#compatibility-painting)** — Compare brush settings, local repairs and the limits of geometric edits.
- **[Photoshop compatibility · Photography, print and design](#compatibility-design)** — Check RAW adjustments, color plates, lettering and layout exports before delivery.
- **[Photoshop compatibility · Selections, masks and channels](#compatibility-selections)** — Choose a selection tool and decide how to store or combine the resulting mask.
- **[Photoshop Handoff](#psd-handoff)** — Send a layered copy to Photoshop and inspect the returned file
- **[Pixel Grid](#pixel-grid)** — Check individual pixel boundaries when drawing icons, repairing edges or editing pixel art.
- **[Portrait Retouch Studio](#portrait-retouch-and-cross-platform-matrix)** — Edge-preserving skin smoothing, eye catchlights, and lip vibrance
- **[Print & PDF Export](#save-vs-export-and-pro-formats)** (`⌘P`) — Native print sheet rendering and PDF output
- **[Private Network / LAN MCP Server Opt-In](#connecting-any-mcp-server)** — Per-server LAN/Tailscale/Docker opt-in paired with DNS-rebinding-safe SSRF protection and stateful stdio sessions
- **[Pro Creative FX Suite (10 Effects)](#pro-creative-fx-and-plugin-sandbox)** — 10 built-in optical, retro, 3D, and artistic creative effects
- **[ProPhoto RGB & Rec.2020 Profiles](#color-modes-bit-depths-and-profiles)** — Ultra-wide archival photography and HDR broadcast color spaces
- **[PSB (Photoshop Large Document 64-Bit)](#save-vs-export-and-pro-formats)** (`⌥⇧⌘W`) — 8/16/32-bit layered read & write with 64-bit headers up to 300,000 × 300,000 px
- **[PSD Multi-Layer 8/16/32-Bit Read & Write](#save-vs-export-and-pro-formats)** (`⌥⇧⌘W`) — Exchange layered RGB files and review per-layer compatibility before delivery
### Q

- **[Quick Commands](#workspace-and-packs)** — Bind commands to Control+Shift and a digit
- **[Quick Mask and Saved Selections](#marquees-marching-ants-and-deselect)** (`Q`) — Paint selection coverage, save and load named alpha channels
### R

- **[Radiance .HDR Export](#save-vs-export-and-pro-formats)** — 32-bit float RGBE high-dynamic-range export for 3D lighting/VFX
- **[Reference Image](#reference-image)** — Keep a second image beside the canvas and sample colors from it.
- **[Refine Edge (Select & Mask)](#neural-select-and-refine-edge)** (`⌥⌘R`) — Smooth, feather, shift edge, and decontaminate hair/fur halos
- **[Refine Edge Brush and Refine Hair](#marquees-marching-ants-and-deselect)** — Recover fine details locally or around a selection
- **[Reorder selected layers together](#reorder-selected-layers)** — Move several rows in the layer stack without changing their relative order.
- **[Repeat Last Filter](#filter-recipes)** — Apply the most recent eligible filter
- **[Reverse-Engineer Look (Vision-LLM)](#vision-llm-copilot-variants-and-voice)** — Analyze a reference photo and generate a matching GEGL filter plan
- **[Risograph 2-Ink Duotone Print Screen](#halftone-risograph-preview)** — Authentic two-ink multiply overprinted halftone screen effect
### S

- **[Safe Mode](#drag-and-drop-and-recovery)** — Automatic clean startup protection after repeated crashes
- **[Save As and Save Copy](#save-as-and-save-copy)** (`⇧⌘S · ⌥⇧⌘S`) — Save As switches the active project to a new XCF. Save Copy leaves you editing the original.
- **[Save Project (.xcf) vs Export Image](#save-vs-export-and-pro-formats)** (`⌘S / ⌥⇧⌘W`) — Clear distinction between editable project and deliverable image
- **[Scenario Studio MCP](#connecting-any-mcp-server)** — Built-in Scenario OAuth & multi-part upload asset support
- **[Second View](#second-view)** — Check the whole composition while working on a detail, or inspect the detail at 100%.
- **[Select Sky](#neural-select-and-refine-edge)** — One-click sky isolation mask for sky replacement and grading
- **[Semantic Select (Vision-LLM Grounding)](#vision-llm-copilot-variants-and-voice)** — Describe any object in plain English to create an accurate mask
- **[Set-of-Mark (SoM) Agent Mode](#set-of-mark-computer-use)** (`⇧⌘A`) — Numbered tool & layer bounding overlays for computer-use agents
- **[Shape Tool (Editable Vector Shapes)](#brush-retouch-and-vector-tools)** (`U`) — First-class Rectangle, Rounded Rect, Ellipse, Line, Arrow, Star
- **[Smart Guides (Live Magenta Snapping)](#universal-move-and-smart-guides)** — Figma/Photoshop alignment hairlines and pixel spacing gap badges
- **[Smart Mockup (Perspective & Cylinder)](#live-smart-object-mockups)** — 4-corner perspective and bottle-wrap mockups with specular sheen
- **[Smart Objects — Edit Contents, Replace Contents and Copies](#shared-smart-objects)** (`⌘S`) — Edit a shared source, create an independent copy or embed an offline cache
- **[Solo Layer Visibility](#layer-types-and-photoshop-operations)** (`⌥Click Eye`) — Isolate one layer instantly; Option-click again to restore all
- **[Stabilizer (Brush Ink Smoothing)](#krita-engine-symmetry-and-abr)** — 0%–92% weighted stroke smoothing for clean linework
- **[Stale-Work AI Conflict Banner](#connecting-any-mcp-server)** — Place as New Layer, Re-run on Latest, or Discard when canvas edits happen during an async AI job
- **[Straighten a horizon](#straighten)** — Use a horizontal or vertical edge in the photograph to measure the rotation.
- **[Super Resolution (2× / 4× Upscale)](#portrait-retouch-and-cross-platform-matrix)** — Local crisp upscaling via CoreImage Metal or pure-Rust bicubic-sharpen
- **[SVG True Vector Export](#bezier-vector-pathfinder-svg)** — Download clean standalone .svg vector paths from Boolean Pathfinder
- **[SVG-to-Layers Native Importer (MCP)](#built-in-local-mcp-server)** — Convert SVG <g>, <path>/<rect>/<circle>, gradients & <text> into native GIMP layer groups, vector shapes & live text
- **[Swatches (.aco / .ase / .gpl Read & Write)](#adobe-creative-assets-migration-hub)** — Import and export Photoshop/Adobe/GIMP color swatch palettes
### T

- **[TAC % (Total Area Coverage Heatmap)](#cmyk-plates-and-tac-heatmap)** — Prepress ink density checker preventing muddy offset prints
- **[Temporary Eraser](#temporary-eraser)** (`Hold E`) — Hold E for a quick correction, or tap it to keep the Eraser active.
- **[Tesseract CLI OCR Fallback](#ocr-derasterize-and-explode-layers)** — Automatic offline OCR engine on Linux and Windows
- **[Tethered Camera Watch Folder](#clipboard-new-doc-and-tether)** — 1.5-second live folder watcher streaming shots onto canvas
- **[Text Tool & Unified Typography Inspector](#typography-and-text-warp)** (`T`) — Persistent editable typography with single unified right inspector
- **[Text Warp & Curved Path Type Studio](#typography-and-text-warp)** — Arc, Arch, Circle Emblem, Flag, Wave, Bulge, and Rise warped text
- **[Troubleshooting & Unstuck Matrix](#never-get-stuck-troubleshooting)** — Instant fixes for locked layers, hidden selections, and missing alpha
### V

- **[VHS / Analog Glitch FX](#pro-creative-fx-and-plugin-sandbox)** — Tracking tear bands, chroma bleed, and analog tape grain
- **[Video Timeline](#movie-export)** — Split clips, mix audio, preview and export MP4
- **[Vision-LLM Art Director & Copilot](#vision-llm-copilot-variants-and-voice)** (`⇧⌘P`) — Multimodal critique, GEGL plan execution, and pixel-diff verification
- **[Voice Studio (Push-to-Talk)](#vision-llm-copilot-variants-and-voice)** (`⇧⌘V`) — Hands-free spoken studio commands and tool control
### W

- **[Watercolor Pigment Paper FX](#pro-creative-fx-and-plugin-sandbox)** — Quantized painterly washes over procedural watercolor grain
- **[Web Slices](#slices-and-layouts)** — Save named regions through cropping, trimming and resizing
- **[WebGL2 Tile Viewport](#studio-ui-anatomy)** — 60fps GPU tile rendering with HDR EV, clipping, and gamut shaders
- **[Welcome Studio](#welcome-and-opening-files)** — Recent documents, calibrated presets, and studio launchpad
- **[What’s new in NeuralChroma 1.6](#workday-start)** — Choose a build, find sample projects and keep profiles separate
- **[What’s new in NeuralChroma 1.7](#everyday-files)** — 30 everyday workflows for projects, retouching, layers and canvas views
- **[Workspaces (Essentials / Photo / Design / Pro)](#studio-ui-anatomy)** — Curated layouts plus one-click Reset Workspace & Panels
- **[Wrap-Around 3×3 Tiling](#canvas-navigation-and-view-modes)** — Seamless texture painting across repeating tile edges
### X

- **[XCF Native Compatibility](#save-vs-export-and-pro-formats)** (`⌘S`) — Full bi-directional project compatibility with GNU GIMP 3.2.8
### Z

- **[Zero-GTK Architecture Verification](#about-neuralchroma-origin)** — Verified zero libgtk/libgdk linkage in gimp-next-worker
- **[Zoom to Selection or Layer](#zoom-to-selection)** — Fit the active selection in the window, then return to the previous framing.
