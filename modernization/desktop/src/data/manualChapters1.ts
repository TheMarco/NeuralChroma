import { ManualChapter } from "./manualTypes";

export const MANUAL_CHAPTERS_PART_1: ManualChapter[] = [
  {
    id: "welcome-and-architecture",
    number: 1,
    title: "Welcome to NeuralChroma & Architecture",
    subtitle: "Origin story, zero-GTK core engineering, file lifecycle, drag-and-drop, and crash recovery",
    badge: "Start Here",
    sections: [
      {
        id: "about-neuralchroma-origin",
        title: "What Is NeuralChroma? (Origin Story & License)",
        summary: "An AI-first, agent-native, zero-GTK modern desktop fork of GNU GIMP 3.2.8 licensed under GPL-3.0-or-later.",
        menuPath: "Help → About NeuralChroma (GNU GPLv3)",
        keywords: ["neuralchroma", "origin", "marco", "license", "gpl", "gimp", "fork", "about", "history"],
        paragraphs: [
          "Start with chapter 20 for 30 everyday workflows in NeuralChroma 1.7. Chapter 18 walks through the Solstice project and chapter 19 covers Photoshop compatibility. Some screenshots show earlier versions.",
          "NeuralChroma pairs decades of proven GNU GIMP 3.2.8, GEGL, and Babl color-managed pixel engineering with a completely reimagined, hardware-accelerated WebGL2 + Tauri 2 + React/TypeScript + Rust studio interface.",
          "Created by Marco van Hylckama Vlieg (@AIandDesign · https://x.com/aianddesign · https://ai-created.com) in direct response to GIMP commit 75be47e8, NeuralChroma was built to rival Photoshop, Lightroom, Affinity Photo, Pixelmator Pro, Krita, and Acorn while being unapologetically AI-first and agent-native from the ground up. Original icon artwork by Synthetic Beef (https://xp9.com/).",
          "NeuralChroma is free and open-source software licensed under GNU GPL-3.0-or-later in full compliance with upstream GNU GIMP 3.2.8. Every release bundle ships COPYING, LICENSE, THIRD_PARTY_NOTICES.md, and RECOVERY_AND_COMPATIBILITY_GUIDE.md inside the application resources. Hit an issue? Open Help → Report a Bug… (or click Report… on any error banner) to generate a pre-filled, privacy-redacted GitHub bug report."
        ],
        figure: {
          image: "17-about-origin-story",
          caption: "About NeuralChroma — Creator credits, origin story, GPL-3.0-or-later license, and quick links to Engine Diagnostics and Keyboard Shortcuts.",
          alt: "NeuralChroma About dialog showing custom editorial hero artwork, Marco van Hylckama Vlieg credits, and GPLv3 licensing."
        },
        callout: {
          kind: "tip",
          title: "Zero-GTK Worker Guarantee",
          body: "Upstream GIMP's GTK/GDK3 UI toolkit is completely absent from NeuralChroma's persistent C engine (gimp-next-worker). Every release build verifies zero GTK/GDK3 dynamic library linkage via otool before signing."
        }
      },
      {
        id: "welcome-and-opening-files",
        title: "Welcome Studio, Opening Files & OS File Associations",
        summary: "Create calibrated projects, open native XCF/PSD/PSB/HDR/HEIC/RAW files, or double-click directly from Finder.",
        menuPath: "File → New Document… (⌘N) · File → Open Project or Image… (⌘O)",
        shortcut: "⌘N / ⌘O",
        keywords: ["welcome", "new document", "clipboard size", "open", "recent", "templates", "finder", "open with", "xcf", "psd", "psb", "heic", "hdr"],
        paragraphs: [
          "Press `⌘C` to copy selected pixels from the active layer or `⇧⌘C` to copy the visible layers together. With no selection, Copy uses the entire active layer and Copy Merged uses the whole canvas. Paste the image into another app using its Paste command.",
          "Edit → Paste Special puts an image back at its original coordinates with Paste in Place. Copies from other apps start at the top left. Paste Into Selection and Paste Outside Selection create an editable layer mask.",
          "Image → Duplicate opens a separate, unsaved copy with layers. Image → Trim cuts away transparent edges or edges that match a corner. File → Revert to Saved reloads the file on disk after confirmation and clears this tab’s undo history.",
          "Copy an image or screenshot and press `⌘N` to start a blank document at its exact pixel size. Choose Clipboard to restore those dimensions after editing them, or Last size to use your previous dimensions. To open the copied pixels directly, press `⌥⌘V`.",
          "When no document is open, NeuralChroma greets you with the Welcome Studio: one-click recent projects, curated canvas templates (HD 1920×1080, 4K UHD, Square Social, Print 300 PPI, Wide-Gamut Display P3, and 32-bit Float HDR), and quick access to AI & MCP Studio, Agent Hub, and this Manual.",
          "NeuralChroma registers native OS file associations (CFBundleDocumentTypes on macOS) for .xcf, .psd, .psb, .hdr, .png, .jpg, .jpeg, .webp, .heic, .heif, .tif, .tiff, .svg, and .pdf. Double-clicking any associated file in Finder or passing a file path on the command line launches NeuralChroma and opens the document automatically.",
          "When opening a PSD or PSB, review import notes for layers that use saved previews. Basic horizontal text can stay editable. Check font substitutions and spacing. Embedded PSD, PSB, JPEG and PNG sources up to 32 MiB can open in a contents tab. Check placement before editing rotated or warped artwork. External files are never fetched from a PSD.",
          "Multi-layer Photoshop .psd and 64-bit Large Document .psb files preserve discrete layers, nested layer groups (including Pass Through and group masks), layer masks (including real user masks), clipping masks, extended blend modes, opacity, offsets, visibility, Unicode layer names, DPI, EXIF, XMP, ICC profiles, PackBits RLE & ZIP/ZIP-Predicted channels, 8/16/32-bit depth (including Adobe Lr16/Lr32 global layer blocks), and RGB/Grayscale/CMYK color modes — with bounded flat-composite fallback for damaged channels and honest warnings for non-pixel Photoshop features. Standard JPEG (including Motion Photos with trailing data), PNG, TIFF, and WebP files preserve EXIF, XMP (UTF-8/16/32), DPI, and ICC profiles end-to-end. Native .xcf files open with full non-destructive GEGL filter stacks, vector paths, text layers, and exact compatibility checks."
        ],
        figure: {
          image: "01-welcome-studio",
          caption: "Welcome Studio — Recent projects, quick canvas presets, and instant access to studio workflows.",
          alt: "NeuralChroma Welcome Studio home screen showing recent files and new document presets."
        }
      },
      {
        id: "ask-neuralchroma",
        title: "Ask NeuralChroma",
        summary: "Follow an offline lesson beside the controls in the 1.8.0 development build.",
        menuPath: "Ask on the top bar",
        keywords: ["guide", "lesson", "show me", "ask neuralchroma", "local ai", "lfm3", "help", "beginner"],
        paragraphs: [
          "Click Ask in the editor. Use Guides to browse 20 lessons or ask a question in your own words. Ask searches the manual and walkthroughs offline. Try “How do I rotate an image?” or “How do I paint a gradient?” Ask also finds instructions for tools such as the Magic Wand. The portable edition also keeps this reference manual on F1. Closing Help or switching documents clears your conversation.",
          "Try asking how to hide a background or turn a photo black and white. Choose Show me to follow the guide. To jump to one step, click Show beside it on Mac or Show step with its number in the portable editor. Choose Stuck? for a check you can try, or Ask about this to say “That didn’t work” without losing your place.",
          "Local AI is optional. If enabled for NeuralChroma, Neural Hub uses LFM3-1.7B on this computer to highlight one step. It receives your question and matching instructions. Leave private information out of questions. It can choose the wrong step, so the full lesson stays available.",
          "Review the separate terms and install the shared model in Hub, then enable Local AI in this editor. Allow about 1.1 GB for the model, plus memory and power while in use. The guide works without it."
        ],
        steps: [
          "Open a photo, click Ask and type “My photo looks too yellow”. Choose Show me. In Layers select the picture thumbnail.",
          "On Mac, move White balance in Adjustments a little. In the portable edition choose Color & Effects, Color and Temp. Adjust Temperature, then click Preview White Balance. Choose Apply or Cancel.",
          "Check an object that should look gray or white. If the color cast gets stronger, try the other direction. Click Why? for an explanation, Ask about this for a follow-up, or Done to stop."
        ]
      },
      {
        id: "drag-and-drop-and-recovery",
        title: "Drag-and-Drop Workflows, Protected Open & Crash Recovery",
        summary: "Drop images as Smart Linked Layers or New Tabs, protect legacy files, and survive crashes without data loss.",
        menuPath: "File → Place Linked Asset… · File → Save Copy… (⌥⇧⌘S)",
        shortcut: "⌥⇧⌘S",
        keywords: ["save as", "save copy", "open recent", "export again", "drag and drop", "place", "linked layer", "crash", "recovery", "checkpoint", "safe mode", "protected open"],
        paragraphs: [
          "Choose File → Open Recent to return to a project. Choose Save As (⇧⌘S) to keep working in a new XCF. Save Copy (⌥⇧⌘S) writes a separate file and keeps your current document active. Export Again reuses the last successful export for this tab and asks before replacing a file.",
          "Use My presets in New Document to save a named size, resolution, precision, color space and background. To finish a session, choose File → Close All or right-click a tab to keep it open and review the others.",
          "Dragging an image or layered project (.xcf, .psd, .psb) onto an empty NeuralChroma window opens it immediately as a new document tab. Dragging one or more images onto an already-open canvas triggers the Drop Choice Overlay, letting you pick between Place as New Layer (retaining full resolution as a smart linked layer) or Open as New Tab (preserving full layer hierarchy for .xcf, .psd, and .psb files).",
          "NeuralChroma continuously writes atomic SHA-256 recovery checkpoints in the background under a single-instance manifest lock (with live-PID and CAS ownership guards so multiple windows never clobber each other's checkpoints) without modifying your original source file on disk. Long host inference, studio, and worker operations can be canceled cleanly without restarting a healthy engine; if you ever need Restart Engine, recovery checkpoints are preserved and native quit guards protect unsaved or uncertain edits across Cmd+Q, Dock Quit, and Window Close.",
          "If a legacy .xcf file references an unavailable third-party GEGL operation, NeuralChroma opens it in Protected Mode with a clear Compatibility Report so you can inspect the artwork safely and save a Converted Copy (⌥⇧⌘S) without ever overwriting the original."
        ],
        callout: {
          kind: "warning",
          title: "Safe Mode Protection",
          body: "After repeated unclean startups, NeuralChroma automatically engages Safe Mode (disabling optional background bridges and resetting workspace chrome cleanly) until startup completes healthy."
        }
      }
    ]
  },
  {
    id: "interface-and-workspaces",
    number: 2,
    title: "Interface, Workspaces & Command Palette",
    subtitle: "Floating glass chrome, WebGL2 GPU viewport, curated workspaces, canvas navigation, and ⌘K search + CLI bar",
    badge: "Workspace",
    sections: [
      {
        id: "studio-ui-anatomy",
        title: "Anatomy of the Studio Workspace",
        summary: "Five calm, high-contrast zones built around an unobstructed 60fps WebGL2 canvas.",
        menuPath: "View → Reset Workspace & Panels · View → Toggle Focus Mode",
        shortcut: "Tab / ⌘0 / ⌘1",
        keywords: ["interface", "ui", "workspace", "toolbar", "inspector", "panels", "focus mode", "compact", "webgl2"],
        paragraphs: [
          "NeuralChroma replaces cluttered multi-window floating palettes with five cohesive dark-glass surfaces: (1) Top Floating Tab & Action Bar (open documents, Undo/Redo, Histogram, Save, Export, AI/MCP status, Agent Hub, Voice Studio, Workspace Switcher, Search ⌘K, and Help), (2) Left Vertical Tool Rail with single-letter shortcuts, (3) Center Hardware-Accelerated WebGL2 Tile Viewport, (4) Right Unified Properties + Layers/Paths/History Inspector, and (5) Bottom Contextual Bar & Zoom/Document Telemetry Pill.",
          "Press Tab to enter Focus Mode (hiding side chrome so your image commands 100% of the display). Switch between Comfortable and Compact Pro density from View → Toggle Compact Pro Mode, choose a curated Workspace Preset (Essentials, Photography, Graphic Design, Illustration, Retouching) from the top bar, or enable GPU Safe Mode (Solid Panels) in the Workspace popover if you want opaque non-blur panels on sensitive Windows 10/11 & NVIDIA RTX drivers.",
          "Need a fresh start? Choose View → Reset Workspace & Panels to restore every panel width, split ratio, and dock immediately — never lose a tool panel again."
        ],
        figure: {
          image: "02-main-workspace",
          caption: "Full Studio Workspace — Floating tab bar, left tool rail, 60fps WebGL2 canvas, unified Properties & Color/Effects quick-launchers, and hierarchical Layer Stack with thumbnails and live filter pills.",
          alt: "NeuralChroma main studio workspace showing an Icelandic twilight architectural photograph with layers, blend modes, and floating toolbars."
        }
      },
      {
        id: "command-palette-and-cli",
        title: "⌘K Command Palette & > CLI Script Bar",
        summary: "Find any tool, filter, color mode, or studio in milliseconds using plain English — or prefix with > to script directly.",
        menuPath: "Edit → Command Palette…",
        shortcut: "⌘K",
        keywords: ["command palette", "search", "cli", "script", "natural language", "synonyms", "discoverability"],
        paragraphs: [
          "Press ⌘K (or click Search ⌘K in the top bar) to open NeuralChroma's central nervous system. Unlike rigid menu searches, the Command Palette understands natural-language synonyms: type 'magic wand', 'fuzzy', 'remove background', 'lightroom', 'cmyk', 'ink limit', 'arc text', 'merge', or 'patchmatch' and the exact tool rises to the top with its shortcut badge.",
          "At the top of the palette, NeuralChroma displays Context-Sensitive Suggested Next Actions based on your current state (for example, lifting or masking when a selection is active, or expanding a cropped layer to canvas size).",
          "Power users and AI agents can type a leading '>' character inside ⌘K to switch into the deterministic CLI Script Bar — executing direct worker commands such as `> blur 6`, `> opacity 75`, `> mode multiply`, or raw JSON protocol envelopes with instant feedback."
        ],
        figure: {
          image: "04-command-palette",
          caption: "⌘K Command Palette — Natural-language fuzzy search, Suggested Next Actions, shortcut hints, and the > CLI Script Bar.",
          alt: "NeuralChroma Command Palette open over the workspace listing categorized actions and shortcuts."
        },
        codeBlock: {
          title: "Example ⌘K > CLI Script Bar Commands",
          lang: "text",
          code: "> zoom fit\n> tool brush\n> opacity 80\n> mode screen\n> filter gegl:gaussian-blur stdDevX=8 stdDevY=8\n> export png"
        }
      },
      {
        id: "canvas-navigation-and-view-modes",
        title: "Viewport Navigation, Rotation, Split Compare & Inspection Backdrops",
        summary: "Fluid zoom/pan, non-destructive canvas rotation, mirror preview, 3×3 wrap tiling, rulers, guides, and split compare.",
        menuPath: "View → Rotate Canvas / Mirror / Split-Screen Before-After / Rulers",
        shortcut: "Space+Drag · ⌘0 · ⌘1 · ⌘R · ⌥[ / ⌥]",
        keywords: ["zoom", "pan", "rotate canvas", "mirror", "split compare", "before after", "rulers", "guides", "backdrop", "wrap around"],
        paragraphs: [
          "Hold Space and drag anywhere to pan fluidly at 60fps. Mouse wheel zoom (`Ctrl+Wheel` / `Option+Scroll`), `⌘+`/`⌘−`, and HUD zoom buttons step cleanly through canonical Photoshop/GIMP stops (`100% → 125% → 150% → 200% → 300% → 400%`), while trackpad pinch and Scrubby Zoom (`Z` + drag) remain silky smooth around the cursor. Press ⌘0 for Zoom to Fit and ⌘1 for Actual Pixels (100%). At 200%+ zoom, the WebGL2 renderer automatically switches to nearest-neighbor sampling so individual pixel boundaries remain razor sharp. Holding `Option` or `Shift` updates tool cursors live (Zoom `+`/`−`, Selection `+`/`−`/`×`, Clone/Heal bullseye reticle).",
          "Illustrators and retouchers can rotate the viewport non-destructively in 15° steps with ⌥[ and ⌥] (reset with ⌥0), horizontally mirror the view to check drawing proportions (View → Mirror Canvas View), or enable Seamless 3×3 Wrap-Around Tiling for game textures and repeating surface patterns.",
          "Toggle Rulers (⌘R) and drag from any ruler edge to place horizontal or vertical Guides. Use View → Split-Screen Before / After Wipe to drag a live GPU scissor curtain comparing your edits against the captured snapshot, and cycle Inspection Backdrops (Checkerboard, Pure White, Pure Black, or Garment Swatch) to verify alpha edges."
        ],
        table: {
          headers: ["View Control", "Shortcut / Menu", "Purpose"],
          rows: [
            ["Zoom to Fit / 100%", "⌘0 / ⌘1", "Frame full canvas or inspect crisp 1:1 pixels"],
            ["Pan Canvas", "Space + Drag (or H)", "Smooth 60fps viewport panning from any tool"],
            ["Rotate Viewport ±15°", "⌥[ / ⌥] (Reset: ⌥0)", "Non-destructive GPU rotation for natural pen angles"],
            ["Mirror Horizontally", "View → Mirror Canvas", "Flip preview instantly to check anatomical symmetry"],
            ["Split Before / After", "View → Split-Screen Wipe", "Interactive GPU scissor comparison curtain"],
            ["3×3 Wrap-Around", "View → Wrap-Around Tiling", "Paint seamless repeating textures across tile seams"],
            ["Rulers & Guides", "⌘R", "Toggle pixel rulers; drag guides from top/left rulers"]
          ]
        }
      }
    ]
  },
  {
    id: "selection-and-direct-transform",
    number: 3,
    title: "Selection, Marching Ants & Direct Transform",
    subtitle: "Figma-grade direct manipulation, live Smart Guides, animated marching ants, click-to-deselect, and neural masking",
    badge: "Core UX",
    sections: [
      {
        id: "universal-move-and-smart-guides",
        title: "Universal Move, Direct Transform & Live Smart Guides",
        summary: "Hover outlines, resize/rotate handles, explicit Move Target modes, and Figma-style magenta Smart Guides with pixel gap badges.",
        menuPath: "Tools → Move & Transform (V) · Edit → Free Transform",
        shortcut: "V",
        keywords: ["move", "transform", "resize", "rotate", "handles", "bounding box", "smart guides", "snap", "alignment", "figma"],
        paragraphs: [
          "GIMP's #1 historical usability pain point was unpredictable dragging and hidden transform modes. NeuralChroma's Move & Transform tool (V) makes manipulation completely transparent: hovering any visible layer displays a crisp blue outline and name tag; selecting a layer reveals 8 transform handles plus corner rotation zones outside each corner.",
          "Choose the Move tool’s snap targets in View → Grid, Guides & Snapping. When enabled, Smart Guides snap edges and centers to the canvas boundaries, canvas midpoints, user guides, and every visible sibling layer. Active snap axes glow in crisp magenta hairlines, accompanied by live magenta distance pills showing the exact pixel gap to neighboring layers. Hold Alt while dragging to temporarily bypass snapping, or hold Shift to constrain movement horizontally/vertically.",
          "The bottom contextual pill exposes explicit Move Target Modes: Auto (clicks directly pick the top opaque layer under your cursor — never accidentally dragging a background photo through transparent pixels of a text layer!), Active Layer, Selection Pixels (lifts and moves selected pixels cleanly), and Selection Outline (repositions the marquee without cutting pixels)."
        ],
        callout: {
          kind: "photoshop",
          title: "Multi-Layer Selection & Alignment",
          body: "Shift-click or ⌘-click multiple layers in the Layer Tree (or on canvas) to move, align (Left / Center / Right / Top / Middle / Bottom), distribute, group (⌘G), or merge (⌘E) them simultaneously."
        }
      },
      {
        id: "marquees-marching-ants-and-deselect",
        title: "Selection Tools, Animated Marching Ants & Click-to-Deselect",
        summary: "Rectangular, Elliptical, Freehand & Polygonal Lasso, Magic Wand, animated marching ants, and Photoshop click-to-deselect.",
        menuPath: "Select → All (⌘A) · Deselect (⌘D) · Reselect (⇧⌘D) · Invert (⇧⌘I) · Lift to Layer",
        shortcut: "M · L · W · ⇧W · Q · ⌘D · ⇧⌘D · ⇧⌘I",
        keywords: ["selection", "quick selection", "object selection", "magnetic lasso", "refine hair", "refine edge brush", "quick mask", "alpha channels", "save selection", "load selection", "reselect", "marquee", "marching ants", "lasso", "polygonal lasso", "magic wand", "fuzzy select", "deselect", "reselect", "transform selection", "feather", "grow", "shrink", "border", "smooth"],
        paragraphs: [
          "After Deselect, press ⇧⌘D to recall the selection. It follows image flips, rotations and resizes. A crop keeps only the part inside the new canvas. Use Save Selection to keep a selection in your XCF after closing the document.",
          "NeuralChroma includes Rectangular Marquee (M), Elliptical Marquee, Freehand Lasso (L), Polygonal Lasso (click vertices, Backspace pops the last vertex, Enter or double-click closes), and Magic Wand (W, with Contiguous or All Matching, Tolerance and Sample Merged).",
          "Every active selection renders with classic dual-contrast animated Marching Ants that smoothly march along exact rectangular, elliptical, or polygonal contours. Just like Photoshop, clicking once inside or outside an active selection without dragging immediately deselects it (you can also press ⌘D or Esc).",
          "Press W for the Magic Wand. Shift+W cycles through Quick Selection, Object Selection and the wand. Brush across visible details with Quick Selection. A higher tolerance accepts more color variation. Hold Shift to add or Option to subtract when a selection exists.",
          "For Object Selection, hover to preview detected subjects on supported Macs. Click a subject or drag a box around it. If the Mac finds no subject, the editor looks for contrast with the background. Include a little background in the box. Both tools use the visible composite.",
          "Choose Select → Magnetic Lasso Tool or cycle the lasso with L. Trace the boundary and release to close the loop. Width sets how far the lasso searches for contrast. Use a narrower width near closely spaced edges.",
          "Start with a rough selection, then choose Select → Refine Edge Brush. Brush across the red boundary to recover fine detail. [ and ] change brush diameter. Radius controls the distance sampled on either side. Refine Hair uses that radius around the full selection. It works best with a distinct foreground and background. Choose Done to leave the overlay.",
          "Press Q to enter Quick Mask. Red covers unselected areas. Starting with an empty selection makes the whole canvas red. Use a brush or pencil to paint white to select and black to hide. X switches between them. The eraser removes coverage. Adjust overlay opacity or enable Grayscale to inspect soft edges. Press Q again or choose Done to return to the artwork. Undo reverses individual strokes.",
          "Use Select → Save Selection to store a named alpha channel. Select → Load Selection restores it, with optional inversion. Choose Replace, Add, Subtract or Intersect when loading or saving into an existing channel. XCF and layered PSD and PSB exports retain saved channels. The temporary Quick Mask display is excluded from exports.",
          "Choose Select → Alpha Channels to create, duplicate, rename, invert or delete a mask. Edit on Canvas opens its grayscale view. An active selection limits painting on a named channel, so press ⌘D to work across the whole channel.",
          "Press ⇧⌘D to restore the last deselected area in the current tab. Select → Modify lets you enter pixel amounts for Expand, Contract, Smooth, Feather and Border. Transform Selection scales and rotates the mask around its center, then moves it by the offsets you enter. Layer pixels stay in place.",
          "Hold Shift while drawing to Add to selection, Option/Alt to Subtract, and Shift+Option/Alt to Intersect — with true multi-contour marching ants (disjoint islands and inner holes), live `+`/`−`/`×` cursor badges, and cached selection contours so complex masks never stall subsequent edits. Whenever a selection is active, the floating Selection Action Bar stacks cleanly above your active Tool Options HUD with one-click Generative Fill (⌘/), Mask Background, Feather, Grow, Shrink, Invert, Lift Selected Pixels to Layer, Outline Selection, and Deselect."
        ],
        figure: {
          image: "03-selection-marching-ants",
          caption: "Active Selection with Animated Marching Ants — Contextual Selection Bar offering one-click Generative Fill, Mask Background, Feather, Grow, Shrink, and Deselect.",
          alt: "NeuralChroma canvas with an active marching-ants selection around the cobalt coupe and the floating Selection Action Bar beneath."
        }
      },
      {
        id: "neural-select-and-refine-edge",
        title: "Select Subject, Select Sky, Range Masks & Select and Mask (Refine Edge)",
        summary: "One-click local neural cutouts, luminosity/hue range masks, and hair-grade edge refinement with color decontamination.",
        menuPath: "Select → Select Subject · Select Sky · Select & Mask / Refine Edge… (⌥⌘R) · Luminosity / Hue Range Mask…",
        shortcut: "⌥⌘R",
        keywords: ["select subject", "remove background", "select sky", "refine edge", "select and mask", "decontaminate", "luminosity mask", "hue mask"],
        paragraphs: [
          "Isolate foreground subjects or skies in a single click via Select → Select Subject / Remove Background or Select → Select Sky. Both create non-destructive layer masks so you can refine or invert them anytime.",
          "Open Select & Mask / Refine Edge (⌥⌘R) to polish hair, fur, glass, and tricky silhouettes with live Smooth, Feather, Edge Contrast, Shift Edge (contract/expand matte), and Color Decontamination sliders that strip background halo fringes cleanly.",
          "For precision tonal grading, open Select → Luminosity / Hue Range Mask to target Highlights, Midtones, Shadows, Skin Tones, Sky Blues, or Foliage automatically with feathered falloff."
        ]
      }
    ]
  },
  {
    id: "layers-masks-and-nondestructive-stack",
    number: 4,
    title: "Layers, Masks, Styles & Non-Destructive Stacks",
    subtitle: "Full Photoshop-grade layer management, clipping masks, adjustment layers, fx styles, live GEGL filters, and history",
    badge: "Compositing",
    sections: [
      {
        id: "layer-comps-and-fills",
        title: "Layer Comps and editable fills",
        summary: "Keep several arrangements and change a fill independently of its mask.",
        menuPath: "Layer → Layer Comps · Layer → New Fill Layer",
        keywords: ["comps", "variants", "fill layer", "gradient", "solid color", "pattern", "tile", "stops"],
        paragraphs: [
          "Open Comps next to Layers. Name the first comp, choose which properties to remember and click Create. Use New comp for each additional version. Apply recalls the saved properties. Choose a name and click Update to replace its settings with the current ones.",
          "Visibility records which layers are shown. Position records layer offsets. Cropping, resizing, flipping or rotating the canvas updates saved positions in every comp. Appearance records opacity, blend and compositing settings, clipping and whether a mask is enabled. Comps share the same pixels, masks and effect parameters. Added layers keep their current settings and deleted layers are skipped.",
          "Choose Layer → New Fill Layer to create a solid color, linear or radial gradient, or repeating pattern. An active selection can become the layer mask. Use Customize stops for gradients with up to 32 colors. For pattern tiles choose a built-in design or a PNG or JPEG. The editor fits large images within 512 × 512 pixels.",
          "Click Fill beside the layer name to reopen its settings. To paint directly on the pixels, choose Layer → Rasterize Fill Layer. Save as XCF to preserve editable fills and layer comps. PSD and PSB exports contain the current arrangement and rendered fill pixels."
        ]
      },
      {
        id: "channel-blending",
        title: "Apply Image and Calculations",
        summary: "Use color components, masks and saved alpha channels to blend artwork or build a selection.",
        menuPath: "Image → Apply Image · Image → Calculations",
        keywords: ["channel", "apply image", "calculations", "luminosity", "blend", "multiply"],
        paragraphs: [
          "Apply Image combines a source with an unlocked pixel layer, a layer mask or a saved channel. An active selection limits the edit. Choose a same-size open document, then a layer or the merged image and a channel. Preserve transparency keeps the target layer’s alpha unchanged.",
          "Calculations combines two single-channel sources. For a luminosity mask, choose Gray for both sources and Multiply, then save the result as a new channel. Use Select → Alpha Channels to inspect it or load it as a selection. Choose Selection to use the result immediately.",
          "Invert flips a source before blending. Add and Subtract divide the sum or difference by Scale and then add Offset, expressed on a 0–255 scale. Opacity blends that result with the base channel."
        ]
      },
      {
        id: "layer-types-and-photoshop-operations",
        title: "Layer Types & Photoshop-Familiar Operations",
        summary: "Raster, Text, Vector Shape, Linked Smart Asset, Adjustment, and Group layers with full merge/copy/stamp shortcuts.",
        menuPath: "Layer → New Layer (⇧⌘N) · Merge Down (⌘E) · Merge Visible (⇧⌘E) · Stamp Visible (⌥⇧⌘E)",
        shortcut: "⇧⌘N · ⌘J · ⌘E · ⇧⌘E · ⌥⇧⌘E · ⌘G",
        keywords: ["layers", "smart objects", "edit contents", "replace contents", "merge", "flatten", "stamp visible", "duplicate", "layer via copy", "layer via cut", "group", "ungroup", "rasterize", "expand to canvas"],
        paragraphs: [
          "Select one layer or adjacent layers in the same group and choose Layer → Smart Objects → Convert to Smart Object. Click the SO badge or choose Edit Contents. Edit the layers in the new tab and press ⌘S to update every shared instance in the parent document. Save the parent as XCF to write those changes to disk.",
          "Duplicate Shared Instance keeps a common source. New Smart Object via Copy makes an independent source. In Properties, use Replace Contents to embed a copy of another open document. Apply Scale sizes the instance from its native source. Imported objects use their preview until you save their contents. Rasterize turns only the selected instance into pixels.",
          "The right-hand Layers panel supports Raster Layers, Live Editable Text Layers, Editable Vector Shape Layers, Retained Linked Smart Assets, Live Adjustment Layers, and nested Layer Groups. Filter pills at the top of the panel (All, Type, FX, Mask, Lock) plus instant name search let you tame 100-layer compositions effortlessly.",
          "Every core Photoshop muscle-memory action works natively: ⌘J duplicates the active layer (or lifts the active selection as Layer via Copy), ⇧⌘J performs Layer via Cut, ⌘G groups selected layers, ⌘E merges down or merges all multi-selected layers, ⇧⌘E merges all visible layers, and ⌥⇧⌘E stamps a merged composite onto a brand-new top layer while keeping all source layers intact.",
          "Merge Group and Rasterize Layer keep the layers outside a group separate. Some Pass Through groups use the layers below to calculate their colors. If the command stops, switch the group to Normal and check the result. To keep the original blend and all your layers, use Stamp Visible instead.",
          "To eliminate GIMP's infamous cropped-layer boundary confusion, NeuralChroma enables Automatic Layer Expansion by default and offers one-click Expand Layer to Canvas and Enable Transparency (Add Alpha Channel) right inside the Properties panel and Layer menu."
        ],
        table: {
          headers: ["Action", "Shortcut", "Behavior"],
          rows: [
            ["New Layer", "⇧⌘N", "Creates a transparent raster layer above the active target"],
            ["Layer via Copy / Duplicate", "⌘J", "Duplicates layer, or copies active selection onto a new layer"],
            ["Layer via Cut", "⇧⌘J", "Cuts active selection pixels onto a new layer"],
            ["Merge Down / Selected", "⌘E", "Merges multi-selected layers together, or merges down into layer below"],
            ["Merge Visible", "⇧⌘E", "Merges all visible layers into one"],
            ["Stamp Visible", "⌥⇧⌘E", "Creates a new merged composite layer at top without destroying originals"],
            ["Group / Ungroup", "⌘G / ⇧⌘G", "Organizes selected layers into a collapsible folder"],
            ["Solo Layer Visibility", "⌥Click Eye", "Toggles solo visibility on a single layer; ⌥Click again restores"]
          ]
        }
      },
      {
        id: "masks-clipping-and-blend-modes",
        title: "Layer Masks, Clipping Masks & Blend Modes",
        summary: "Non-destructive transparency masks, ⌥Click clipping masks, and full Porter-Duff & photographic blend modes.",
        menuPath: "Layer → Add Layer Mask · Create / Release Clipping Mask",
        shortcut: "⌥Click Layer Border",
        keywords: ["mask", "layer mask", "clipping mask", "blend mode", "multiply", "screen", "overlay", "soft light", "opacity"],
        paragraphs: [
          "Click the Mask icon at the bottom of the Layers panel (or Layer → Add Layer Mask) to attach a non-destructive grayscale mask. White reveals pixels; black hides them; gray creates smooth translucency. The Properties breadcrumb always shows whether you are editing `Layer / Pixels` or `Layer / Mask · White reveals` so you never paint on the wrong target accidentally.",
          "Attach a Clipping Mask (Layer → Create / Release Clipping Mask, or right-click a layer) to constrain a layer's visibility strictly to the opaque silhouette of the base layer directly beneath it — ideal for shading, colorizing logos, or placing textures inside text.",
          "Change Blend Mode (Normal, Multiply, Screen, Overlay, Soft Light, Hard Light, Color Dodge, Color Burn, Darken, Lighten, Difference, Exclusion, Hue, Saturation, Color, Luminosity, and Pass-Through for groups) and scrub Opacity with live real-time GPU feedback."
        ]
      },
      {
        id: "adjustment-layers-styles-and-live-filters",
        title: "Adjustment Layers, Layer Styles (fx) & Non-Destructive GEGL Filters",
        summary: "Stack editable Curves, Levels, Hue/Sat, B&W, Drop Shadow, Stroke, Glow, Bevel, and live GEGL filters.",
        menuPath: "Layer → New Adjustment Layer · Layer Styles (fx)… · Filter → …",
        keywords: ["adjustment layer", "layer styles", "fx", "drop shadow", "stroke", "glow", "bevel", "gradient overlay", "gegl", "live filter", "history", "smart filters", "filter mask", "blend if", "RGB levels", "gamma", "minimum", "maximum", "mosaic", "gradient map", "posterize", "threshold"],
        paragraphs: [
          "Choose Layer → New Adjustment Layer to change the visible artwork below. Paint the adjustment’s white mask with black to hide the correction locally. Gradient Map lets you pick shadow and highlight colors, reverse them and apply the new colors. Posterize and Threshold have editable controls in Properties.",
          "To paint directly on an adjustment or apply its mask permanently, choose Layer → Rasterize Layer first. This captures the correction as pixels. Later changes to the layers below no longer update it. Undo restores the live adjustment.",
          "Select a filter under its layer. In Properties, adjust its blend mode and opacity, then choose Apply. Use the arrows to move a filter up or down. Paint Filter Mask opens a separate tab for the entire stack. Paint black to hide, white to reveal or gray to soften. Press ⌘S, then save the parent project. From Selection replaces the filter mask with the current selection.",
          "Rasterize Layer bakes visible filters through their shared filter mask. It keeps the layer mask and clipping separate, so releasing clipping can still reveal hidden pixels. If you keep disabled filters, the shared filter mask stays with them.",
          "Open Levels with ⌘L or choose Layer → New Adjustment Layer → Levels. Set the black and white points from 0 to 255. Gamma changes the midtones. Choose Red, Green or Blue to adjust a single channel. Reset changes only the selected channel. Existing projects using the older Levels filter keep their original controls.",
          "In Layer Styles, Blend If can use Gray, Red, Green and Blue together. Drag the split handles or enter values for This Layer and Underlying Layer. The inner handles bound the fully visible range. The outer handles set where the layer disappears. Reset clears the current channel. Reset all clears all four. Save Current as Preset stores the settings locally.",
          "Use Minimum to expand dark areas, Maximum to expand light areas or Median to reduce speckling. The three share the Radius control. A custom percentile exports as Median in a layered Photoshop file.",
          "PSD and PSB can carry Gaussian Blur, Motion Blur, Unsharp Mask, Median, High Pass, Invert, Levels, Curves, Brightness/Contrast, Mosaic, Minimum and Maximum as Smart Filters. A filtered pixel layer becomes an embedded image. White Balance stays editable in XCF. Check the export notes for other limits and keep your XCF master.",
          "Layer → Copy Layers to Document transfers selected layers to another open tab with masks, live effects and editable text. Use Copy Layer Style and Paste Layer Style to transfer just the effects. Press ⌘F to repeat your last live filter on the active target.",
          "Open Layer Styles (fx) to stack live Stroke (Inside/Center/Outside), Drop Shadow, Inner Shadow, Outer Glow, Inner Glow, Bevel & Emboss, Color Overlay, and Gradient Overlay on any text, shape, or raster layer.",
          "Every GEGL filter applied from the Filter menu or Properties Quick-Effects grid (Exposure, Curves, Levels, Gaussian Blur, Motion Blur, Unsharp Mask, High Pass, Denoise, Film Grain, Pixelate, Drop Shadow) is stored as an editable non-destructive filter pill underneath its layer — toggle its eye icon, click to re-edit parameters anytime, or delete it cleanly. Switch to the History tab in the right inspector to jump back to any revision."
        ]
      }
    ]
  },
  {
    id: "painting-and-retouching",
    number: 5,
    title: "Painting, Retouching & Brush Engine",
    subtitle: "Krita-grade painting dynamics, stroke stabilizer, mandala symmetry, .abr Photoshop brushes, and retouching",
    badge: "Illustration",
    sections: [
      {
        id: "brush-retouch-and-vector-tools",
        title: "Complete Painting, Retouching & Shape Toolkit",
        summary: "Brush, Pencil, Eraser, Clone Stamp, Healing, Dodge/Burn, Smudge, Bucket, Gradient, Shapes, Eyedropper, and Pen.",
        menuPath: "Left Tool Rail · View → Krita Radial Brush Palette (⇧Q)",
        shortcut: "B · E · S · J · O · G · U · P · I · [ / ] · X · D",
        keywords: ["brush", "eraser", "pencil", "clone", "heal", "dodge", "burn", "smudge", "bucket", "gradient", "eyedropper", "shape", "pen", "path"],
        paragraphs: [
          "NeuralChroma ships a full raster & vector toolkit with standard single-letter shortcuts: Brush (B), Eraser (E), Pencil, Clone Stamp (S — Option-click anywhere to set the clone source reticle), Healing Brush (J), Dodge/Burn (O), Smudge, Paint Bucket (G, with Tolerance & Sample Merged), Gradient (Linear, Radial, Bilinear, Conical), First-Class Editable Shapes (U — Rectangle, Rounded Rectangle, Ellipse, Line, Arrow, Star/Polygon with live fill/stroke/corner radius), Pen/Vector Path (P — convert paths to selections or stroke them cleanly), and Eyedropper (I).",
          "Use the Vector Shape controls to change colors, outlines, and geometry. Painting, cutting, or moving pixels directly on a shape converts it to a raster layer. Undo that edit to restore the shape controls. Paint on a separate layer or edit the mask to keep the shape editable.",
          "Press [ and ] to shrink or grow brush diameter instantly, X to swap Foreground/Background colors, and D to reset colors to pure Black & White. Click the foreground color swatch to open the Studio Color Picker with interactive HSV/HSL wheel, Hex/RGB/CMYK readouts, harmony swatches, and recent color history."
        ]
      },
      {
        id: "krita-engine-symmetry-and-abr",
        title: "Stroke Stabilizer, Pressure Curves, Radial Symmetry & Photoshop .ABR Brushes",
        summary: "Silky ink smoothing, tablet pressure curves, 12-axis mandala symmetry, Shift+Q radial palette, and .abr import.",
        menuPath: "View → Krita Radial Brush Palette (⇧Q) · Symmetry Modes",
        shortcut: "⇧Q",
        keywords: ["stabilizer", "smoothing", "pressure", "symmetry", "mandala", "radial palette", "krita", "abr", "photoshop brushes", "frequency separation"],
        paragraphs: [
          "Press Shift+Q anywhere on the canvas to summon the Krita-style Radial Brush Palette right beneath your cursor — switch brush presets, adjust diameter/opacity, pick colors, or toggle symmetry without breaking flow.",
          "Dial in Stroke Stabilizer (0%–92%) for ultra-clean vector-smooth inking with a mouse or stylus, choose Soft / Linear / Firm stylus pressure curves, and enable live Symmetry Guides (Vertical Mirror, Horizontal, 4-Way Quad, or 6/8/12-Axis Radial Mandala) so every brushstroke mirrors in real time.",
          "Choose File → Import Photoshop Brushes (.abr)… or View → Brush Library. Search the full library by name, filter by pack, and select a tip. Save and use stores its settings and mask locally. It keeps Eraser active if selected, otherwise it activates Brush. Removing a preset leaves the original file untouched. The Q palette gives quick access to four tips and the library.",
          "Spacing sets the distance between stamps as a percentage of brush size. Scatter varies placement. Size and opacity jitter vary each stamp. You can assign pressure to size, opacity or both. Sampled tips use the original edge softness. For a generated brush, adjust hardness. Choose Round brush to leave the imported preset.",
          "For magazine-grade portrait skin retouching, run Filter → Frequency Separation to split High-Frequency texture (Linear Light) from Low-Frequency color/tone in one click."
        ]
      }
    ]
  },
  {
    id: "color-modes-cmyk-and-hdr",
    number: 6,
    title: "Color Modes, Wide-Gamut ICC, CMYK Print & 32-Bit HDR",
    subtitle: "RGB, live ICC CMYK Soft-Proofing, Grayscale, Indexed Color, 16/32-bit Linear HDR, EV scrubber, and GPU gamut warnings",
    badge: "Color Science",
    sections: [
      {
        id: "color-modes-bit-depths-and-profiles",
        title: "Color Modes, Bit Depths & Studio ICC Profiles",
        summary: "Choose a color mode, reduce an image to a palette, or change per-channel precision.",
        menuPath: "Image → Color Mode, HDR & CMYK Profiles…",
        keywords: ["color mode", "rgb", "cmyk", "soft proof", "grayscale", "indexed", "palette", "dithering", "8 bit", "16 bit", "32 bit", "hdr", "float", "icc", "display p3", "adobe rgb", "acescg", "prophoto", "rec2020"],
        paragraphs: [
          "Open Image → Color Mode, HDR & CMYK Profiles… (or click the bit-depth badge in the bottom status strip) to control your document's complete color pipeline.",
          "Color Modes include RGB Color (full color editing), CMYK Print (Live ICC Soft-Proofing powered by libgimpcolor's LittleCMS2 gimp_color_transform_new_proofing so your screen accurately previews Coated FOGRA39 / US Web Coated SWOP v2 press ink response while preserving full filter compatibility), Grayscale, and Indexed Color.",
          "Choose Indexed Color… from the Image menu to preview a limited palette on the visible image. Choose Adaptive for a maximum of 2–256 colors, a grayscale ramp, black and white, web-safe colors, or a set of swatches. Load an ACO, ASE or GPL file, or choose Custom and paste hex colors. Use as custom copies the preview swatches into an editable table.",
          "Choose None for crisp pixel art, Floyd–Steinberg for smooth gradients, reduced bleed to limit color fringes, or Pattern for a regular texture. Transparency dithering simulates partial coverage. Dithering text rasterizes it. Convert applies the settings to all layers in one undo step.",
          "Indexed Color requires 8-bit non-linear precision and ungrouped layers. Choosing 8-bit per channel alone keeps the current color mode. You can reopen Indexed Color to change the palette, but a larger palette cannot recover discarded colors.",
          "Image → Color Table updates every pixel that uses the chosen palette entry. Export Image defaults to PNG-8 for indexed documents. File → Save for Web compares an 8-bit RGBA PNG with an indexed PNG and reports encoded sizes. Transparency uses one slot and can be dithered. Choose Adaptive to rebuild the palette. PNG-8 supports up to 64 megapixels and omits EXIF and XMP.",
          "Quick Export reuses this session’s last successful export settings and asks where to save. Without a previous export it uses PNG-8 for indexed documents and PNG for other images.",
          "Bit Depths span 8-bit/ch (web & lightweight graphics), 16-bit Integer/ch (banding-free photography & print), 16-bit Half-Float Linear (HDR / EXR), and 32-bit Float Linear (unclamped VFX & cinema HDR). Assign or convert across 9 studio ICC profiles: sRGB, Display P3, DCI-P3 Cinema, Adobe RGB (1998), ProPhoto RGB, Rec.2020 HDR, ACEScg Linear, Coated FOGRA39 CMYK, and US Web Coated SWOP v2 CMYK."
        ],
        figure: {
          image: "05-color-modes-hdr",
          caption: "Color Mode, HDR & CMYK Profiles Studio — Switch color modes, bit depths up to 32-bit Float Linear, wide-gamut ICC spaces, and live CMYK press soft-proofing.",
          alt: "NeuralChroma Color Profile, HDR, and CMYK Soft-Proofing dialog open over a 32-bit HDR document."
        },
        table: {
          headers: ["Bit Depth / Mode", "Precision Key", "Best Used For"],
          rows: [
            ["8-bit sRGB", "u8-non-linear", "Web UI, social assets, lightweight graphics"],
            ["16-bit Perceptual", "u16-non-linear", "High-bit photography, smooth gradients, CMYK print prep"],
            ["16-bit Half-Float HDR", "half-linear", "HDR compositing, EXR exchange, cinema stills"],
            ["32-bit Float Linear", "float-linear", "Unclamped HDR lighting, VFX plates, Radiance .hdr export"],
            ["CMYK Live ICC Proof", "Soft-Proofing", "Offset/magazine print color accuracy before CMYK TIFF/JPEG export"]
          ]
        }
      },
      {
        id: "hdr-ev-scrubber-and-gamut-warning",
        title: "WebGL2 HDR Display EV Scrubber, CMYK Gamut Warning & Scopes",
        summary: "Inspect highlight headroom from -4.0 EV to +4.0 EV on GPU and spot unprintable CMYK neon pixels live at 60fps.",
        menuPath: "View → Toggle HDR Display EV Exposure Preview · Show CMYK Out-of-Gamut Neon Warning · Live RGB Histogram",
        shortcut: "⇧J (Clipping)",
        keywords: ["hdr ev", "exposure preview", "gamut warning", "cmyk gamut", "clipping", "zebra", "histogram", "scopes"],
        paragraphs: [
          "Whenever you edit a 16-bit Half-Float or 32-bit Float Linear HDR document (or toggle View → Toggle HDR Display EV Exposure Preview), a floating HDR EV HUD appears above the bottom bar. Drag the EV slider from -4.0 EV to +4.0 EV to inspect deep shadow detail or overbright specular highlights purely in the WebGL2 fragment shader without modifying a single pixel of your image.",
          "Click CMYK Gamut in the HUD (or View → Show CMYK Out-of-Gamut Neon Warning) to activate NeuralChroma's real-time GPU gamut detector: luminous greens, electric blues, cyans, and hyper-saturated magentas that exceed physical CMYK press ink gamut flash in a clear magenta-gray zebra overlay.",
          "Press ⇧J (View → Show Shadow / Highlight Clipping Warnings) to paint blown highlights red and crushed shadows blue, and open View → Live RGB Histogram & Scopes to monitor real-time RGB + Luminance distributions as you grade."
        ]
      }
    ]
  },
  {
    id: "develop-studio-and-color-grading",
    number: 7,
    title: "Camera RAW & Develop Studio",
    subtitle: "Lightroom-caliber Basic + Dehaze + Clarity, 8-Channel HSL Color Mixer, Split Toning, Gradient Maps, HDR Tone Mapping & 3D LUTs",
    badge: "Photography",
    sections: [
      {
        id: "develop-studio-panels",
        title: "Basic, Dehaze, Clarity, 8-Channel HSL, Split Toning & HDR Tone Mapping",
        summary: "Grade any photo or HDR layer non-destructively with instant before/after comparison and full-resolution commit.",
        menuPath: "Filter → Camera RAW & Develop Studio (HSL, Dehaze, HDR)…",
        keywords: ["develop", "camera raw", "lightroom", "dehaze", "clarity", "vibrance", "temperature", "tint", "hsl", "color mixer", "split toning", "gradient map", "tone mapping", "aces", "reinhard", "drago"],
        paragraphs: [
          "Open Filter → Camera RAW & Develop Studio for a unified Lightroom-style photographic grading suite organized into four crisp tabs:",
          "1. Basic: Exposure (EV), Contrast, Atmospheric Dehaze (cuts fog/haze and deepens distant skies), Midtone Clarity (edge-aware local punch), Vibrance (protects skin tones while lifting muted colors), and White Balance Temperature & Tint.",
          "2. 8-Ch HSL: Independently sculpt Hue, Saturation, and Luminance across 8 precision color bands — Red, Orange (skin tones), Yellow, Green (foliage), Aqua, Blue (skies/water), Purple, and Magenta.",
          "3. Split / Grad: Apply cinematic Split Toning (separate shadow and highlight tints) or Editorial Gradient Maps (Cyanotype, Cyber Neon, Warm Archive, Silver Chrome, Editorial Coral, or custom 3-stop ramps).",
          "4. HDR Tone: Compress wide dynamic range into lush cinema highlights with ACES Filmic, Reinhard Photographic, or Drago Logarithmic tone mapping. Hold Compare Original at any time, then click Commit as New Layer (100% non-destructive) or Apply to Layer."
        ],
        figure: {
          image: "06-develop-studio",
          caption: "Camera RAW & Develop Studio — Live preview over the Iceland Pavilion photo with Basic/Dehaze, 8-Channel HSL, Split Toning & Gradient Maps, and ACES/Reinhard/Drago HDR Tone Mapping.",
          alt: "NeuralChroma Camera RAW and Develop Studio dialog displaying Exposure, Contrast, Dehaze, Clarity, Vibrance, Temperature, and Tint controls alongside a live preview."
        }
      },
      {
        id: "luts-color-wheels-and-color-match",
        title: "3D LUTs (.cube), 3-Way Color Grading Wheels, Visual Presets & Color Match",
        summary: "Load cinema .cube LUTs, grade Lift/Gamma/Gain wheels, browse live look thumbnails, or match any reference photo.",
        menuPath: "Filter → 3D LUT Color Grade (.cube)… · 3-Way Color Grading Wheels… · Visual Look Presets Strip… · Super Resolution & Match Color…",
        keywords: ["lut", "cube", "3d lut", "color wheels", "lift gamma gain", "presets", "match color", "reinhard", "film"],
        paragraphs: [
          "Choose Filter → 3D LUT Color Grade (.cube)… to load a 3D .cube file or try a preset. Adjust the strength and use a new layer to keep the original pixels. The reader honors DOMAIN_MIN and DOMAIN_MAX or LUT_3D_INPUT_RANGE. Each table needs exactly one RGB row per grid point.",
          "Colorists coming from DaVinci Resolve will feel right at home in Filter → 3-Way Color Grading Wheels (Lift/Shadows, Gamma/Midtones, Gain/Highlights) and the Visual Look Presets Strip showing live mini-previews of your active layer.",
          "Want to steal the exact color palette and mood of a movie still or reference photograph? Open Filter → Super Resolution & Match Color, pick any reference image, and dial in the Reinhard LAB Color Transfer strength slider."
        ]
      }
    ]
  }
];
