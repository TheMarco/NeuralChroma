import { ManualChapter } from "./manualTypes";

export const MANUAL_CHAPTERS_PART_3: ManualChapter[] = [
  {
    id: "next-gen-ai-and-3d-gpu",
    number: 14,
    title: "Generative Expand, 3D Relighting Rig, Node Graph & Auto-Polish",
    subtitle: "Crop-tool outpainting, 60fps WebGL2 normal-map multi-light rigs, visual DAG node compositing, and autonomous Vision-LLM polish loops",
    badge: "Next-Gen GPU & AI",
    sections: [
      {
        id: "crop-generative-expand",
        title: "Generative Expand / Outpainting Directly on the Crop Tool (C)",
        summary: "Drag Crop handles outside the canvas to turn portraits into widescreen cinema — outpaint offline with pure Rust or prompt any MCP AI.",
        menuPath: "Tools → Crop (C) → Drag Handles Outside Canvas Bounds",
        shortcut: "C",
        keywords: ["generative expand", "outpaint", "crop expand", "uncrop", "aspect ratio", "patchmatch", "border fill"],
        paragraphs: [
          "Activate the Crop Tool (`C`) and drag any corner or edge handle beyond the existing document boundaries. The crop frame immediately transforms into a luminous violet `✦ EXPAND · W × H px` overlay highlighting the newly added border zone.",
          "The bottom contextual Crop Bar presents two one-click expansion engines: (1) Expand Offline (Rust) — resizes the canvas and synthesizes matching texture seamlessly across every newly expanded edge using NeuralChroma's pure-Rust multi-scale PatchMatch engine (100% offline, instant, zero API fees across macOS, Linux, and Windows), or (2) Expand + MCP AI… — resizes the canvas, selects only the expanded border with subtle seam overlap, and opens Inline Generative Fill (`⇧⌘G`) so any connected MCP model can paint creative new scenery."
        ],
        steps: [
          "Press C to select the Crop Tool and optionally pick an aspect preset (16:9, 4:3, 1:1).",
          "Drag handles outside the image edges until the luminous violet ✦ EXPAND badge shows your target dimensions.",
          "Click Expand Offline (Rust) for instant local texture continuation, or Expand + MCP AI… to prompt a cloud/local generative model."
        ]
      },
      {
        id: "realtime-3d-relighting-rig",
        title: "Real-Time 3D WebGL2 Relighting Rig & Normal Map Studio",
        summary: "Estimate 3D surface normals from any flat 2D photo and sculpt three interactive Key, Rim, and Fill lights live at 60fps.",
        menuPath: "Filter → Real-Time 3D WebGL2 Relighting Rig…",
        keywords: ["relight", "3d relighting", "normal map", "key light", "rim light", "specular", "pbr", "golden hour", "neon lighting", "webgl2"],
        paragraphs: [
          "Open Filter → Real-Time 3D WebGL2 Relighting Rig… to turn any flat 2D photograph, illustration, or product render into a 2.5D physically-shaded scene.",
          "NeuralChroma computes a multi-scale Sobel surface Normal Map and relief height estimate directly from your active layer, then shades it in real time via a WebGL2 Blinn-Phong + Rim PBR fragment shader with 3 independent draggable 3D point lights (`KEY`, `RIM`, `FILL`).",
          "Drag the glowing light orbs straight across your photograph to sweep shadows and specular highlights across wet pavement, metal, faces, or fabric. Tune each light's Color, Intensity, 3D Elevation (`Z Height`), and Falloff Radius — or jump straight into presets like Golden Hour Rim, Cyberpunk Dual Neon, Rembrandt Studio, and Moonlit Silver. Toggle Inspect Normal Map anytime to verify surface relief depth before committing as a new layer."
        ],
        figure: {
          image: "19-relight-3d-rig",
          caption: "Real-Time 3D WebGL2 Relighting Rig — Three draggable 3D colored point lights sculpting surface relief and specular reflections live at 60fps.",
          alt: "NeuralChroma 3D WebGL2 Relighting Studio showing glowing amber key light, cyan rim light, and warm bounce light over the Iceland Pavilion photo."
        }
      },
      {
        id: "visual-node-graph-compositor",
        title: "Visual Node-Graph Compositor & Reusable AI Pipelines",
        summary: "Wire non-destructive GEGL filters and Local AI nodes together with Bézier noodles, execute topologically, and save .neuralchroma-graph.json recipes.",
        menuPath: "Filter → Visual Node-Graph Compositor & AI Pipeline…",
        keywords: ["node graph", "nodes", "compositor", "pipeline", "dag", "comfyui", "blender", "neuralchroma-graph", "noodles", "procedural"],
        paragraphs: [
          "Open Filter → Visual Node-Graph Compositor & AI Pipeline… to step beyond linear layer stacks into a visual DAG pipeline editor inspired by Blender Compositor, Nuke, and ComfyUI.",
          "Drag processing nodes (`ML Auto-Enhance`, `Neural Subject Cutout`, `Exposure Grade`, `Gaussian Blur`, `Micro-Sharpen`, `Studio Drop Shadow`, `Portrait Retouch AI`, `Cinema Vignette`), wire output ports to input ports with smooth Bézier noodles, tune per-node sliders in the right inspector, and click Run Graph Pipeline to execute every node in topological order with live green completion checkmarks.",
          "Click Save `.neuralchroma-graph.json` to archive and share repeatable studio pipelines with teammates, or jumpstart from built-in templates (Cinema Editorial Grade, Product Cutout + Shadow, Portrait Studio Polish)."
        ],
        figure: {
          image: "20-node-graph-compositor",
          caption: "Visual Node-Graph Compositor — Draggable processing & AI nodes wired with luminous Bézier noodles and saveable .neuralchroma-graph.json pipelines.",
          alt: "NeuralChroma Visual Node-Graph Compositor showing five connected nodes from Active Layer Input through ML Auto-Enhance, Exposure Grade, and Micro-Sharpen to Live Canvas Output."
        }
      },
      {
        id: "autonomous-auto-polish-loop",
        title: "Autonomous Iterative “Auto-Polish” Vision-LLM Agent Loop",
        summary: "Hand NeuralChroma a creative brief and watch it Plan → Execute → Render Pixel Diff → Self-Critique → Refine automatically across multiple rounds.",
        menuPath: "Filter → Autonomous Iterative Auto-Polish Loop…",
        keywords: ["auto polish", "agent loop", "autonomous", "self critique", "iterative", "vision llm", "swarm", "verify", "diff"],
        paragraphs: [
          "Open Filter → Autonomous Iterative Auto-Polish Loop… when you want NeuralChroma to act as a relentless art director iterating on your document until it hits quality targets.",
          "Enter any creative brief (or click a starter preset), choose `1–4` maximum rounds, and click Start Auto-Polish Loop. In each round, NeuralChroma sends your rendered canvas to your configured Vision-LLM (Gemini, OpenAI, Anthropic, or Ollama), executes the proposed non-destructive GEGL steps, captures a pixel-difference heatmap, asks the Vision-LLM to score the result (`1–10`), and automatically executes refinement passes until the score reaches `9/10` or you click Stop After Round.",
          "Every round is logged with its step count, pixel delta %, critique feedback, and diff thumbnail — and every change stays 100% undoable in your document history."
        ],
        figure: {
          image: "21-auto-polish-loop",
          caption: "Autonomous Iterative Auto-Polish Loop — Configure a creative brief and round budget to run automated Plan → Execute → Verify → Refine cycles.",
          alt: "NeuralChroma Autonomous Iterative Auto-Polish Agent Loop dialog with creative brief textarea, preset buttons, and max rounds selector."
        }
      }
    ]
  },
  {
    id: "vector-mockups-and-brand-kits",
    number: 15,
    title: "Vector Boolean Pathfinder, True SVG, Smart Mockups & Brand Kits",
    subtitle: "Geometric boolean vector logo crafting, standalone .svg export, live 4-corner perspective packaging mockups, and Brand AI Style Locks",
    badge: "Design Systems",
    sections: [
      {
        id: "bezier-vector-pathfinder-svg",
        title: "Bézier Vector Boolean Pathfinder & True SVG Export Studio",
        summary: "Combine circles, rounded rectangles, stars, and cubic Bézier ribbons with Union, Subtract, Intersect, and Exclude — export crisp .svg.",
        menuPath: "Filter → Bézier Vector Boolean Pathfinder & SVG Studio…",
        keywords: ["vector", "bezier", "boolean", "pathfinder", "union", "subtract", "intersect", "exclude", "svg", "logo", "icon"],
        paragraphs: [
          "Open Filter → Bézier Vector Boolean Pathfinder & SVG Studio… to build clean geometric logos, badges, icons, and cutouts without switching to a separate vector app.",
          "Drag handles `A` (Base Path) and `B` (Boolean Cutter) directly on the live preview canvas, pick primitives (`Circle`, `Rounded Rectangle`, `5-Point Star`, `Cubic Bézier Lens`), switch instantaneously between `Union`, `Subtract`, `Intersect`, and `Exclude`, and style Fill, Stroke Color, and Stroke Width.",
          "Click Place Vector Layer to stamp a razor-sharp full-resolution transparent layer onto your canvas, or click Export True .SVG to download clean, resolution-independent SVG markup."
        ],
        figure: {
          image: "22-vector-pathfinder",
          caption: "Bézier Vector Boolean Pathfinder — Live draggable A/B boolean geometry with Union, Subtract, Intersect, Exclude, and standalone .SVG export.",
          alt: "NeuralChroma Vector Boolean Pathfinder dialog showing a circle subtracted by a star with interactive A and B handles and SVG export button."
        }
      },
      {
        id: "live-smart-object-mockups",
        title: "Live Smart-Object Perspective & Packaging Mockup Studio",
        summary: "Pin flat designs onto billboards, laptop screens, glass facades, or curved bottles with realistic lighting blend and specular sheen.",
        menuPath: "Filter → Live Smart-Object Perspective Mockup Studio…",
        keywords: ["smart mockup", "mockup", "smart object", "perspective", "packaging", "billboard", "cylinder", "sheen", "hard light"],
        paragraphs: [
          "Open Filter → Live Smart-Object Perspective Mockup Studio… to wrap any flat artwork, poster, UI screenshot, or bottle label directly onto your active photograph.",
          "Drag the four cyan perspective corner pins directly onto any screen, storefront window, book cover, or billboard. Use Cylinder / Bottle Curve (`-100%` to `+100%`) to bend graphics around curved cans or tumblers, select a realistic Surface Lighting Blend (`Hard Light`, `Multiply`, `Screen`, `Overlay`, or `Normal`), and add diagonal Glass Specular Sheen so reflections integrate naturally with the environment.",
          "Click Replace Mockup Image… anytime to drop in a fresh flat graphic without re-aligning your perspective pins."
        ],
        figure: {
          image: "23-smart-mockup",
          caption: "Live Smart-Object Perspective Mockup Studio — Four draggable perspective pins projecting artwork onto glass architecture with Hard Light blending and specular sheen.",
          alt: "NeuralChroma Smart Mockup Studio dialog projecting an NeuralChroma STUDIO card in perspective onto the Iceland Pavilion glass facade."
        }
      },
      {
        id: "brand-kit-and-ai-style-lock",
        title: "Brand Kit, Design Tokens & AI Style-Lock Drawer",
        summary: "Persist multi-brand swatch palettes and lock an AI Style Prompt that automatically keeps Generative Fill & Copilot outputs on-brand.",
        menuPath: "Filter → Brand Kit, Design Tokens & AI Style-Lock…",
        keywords: ["brand kit", "design tokens", "swatches", "palette", "style lock", "ai style", "brand guidelines", "consistency"],
        paragraphs: [
          "Open Filter → Brand Kit, Design Tokens & AI Style-Lock… to maintain multiple client or personal brand identities inside NeuralChroma.",
          "Store named color tokens (click any swatch to load it immediately as your active brush/shape color) and author an AI Style Prompt Lock capturing your brand's exact lighting, camera aesthetic, color harmony, and art direction.",
          "When Style Lock ON is toggled, a golden `🔒 Brand Style Lock ON` indicator stays visible on the studio canvas and NeuralChroma automatically appends your brand style guardrails to every Inline Generative Fill (`⇧⌘G`) and Vision-LLM Art Director (`⇧⌘P`) prompt — guaranteeing cohesive visual campaigns."
        ],
        figure: {
          image: "24-brand-kit-tokens",
          caption: "Brand Kit & AI Style-Lock Drawer — Manage brand color tokens and toggle active AI Style Prompt Locking across Generative Fill and Vision Copilot.",
          alt: "NeuralChroma Brand Kit dialog showing Nordic Studio Editorial swatches and the AI Style Prompt Lock textarea."
        }
      }
    ]
  },
  {
    id: "animation-photo-merge-and-tether",
    number: 16,
    title: "Animation Timeline (GIF89a), Photo Merge, Clipboard & Live Tether",
    subtitle: "Onion-skinning & keyframe motion GIF export, 32-bit HDR bracket fusion, macro focus stacking, auto panoramas, and studio camera tethering",
    badge: "Motion & Photo Pro",
    sections: [
      {
        id: "animation-and-motion-timeline",
        title: "Animation & Motion Timeline Studio (Onion Skinning + Pure-Rust GIF89a)",
        summary: "Turn layered illustrations into onion-skinned frame animations or add smooth Ken Burns / Parallax motion — export looping .gif offline.",
        menuPath: "File → Animation & Motion Timeline (GIF / Onion Skin)…",
        keywords: ["animation", "timeline", "gif", "gif89a", "onion skin", "ken burns", "parallax", "keyframes", "motion", "fps"],
        paragraphs: [
          "Open File → Animation & Motion Timeline Studio… to animate directly inside NeuralChroma in two distinct modes:",
          "1. Keyframe Motion Mode: Transform any static photo or poster into a smooth looping animation using built-in ease-in-out motion curves — Ken Burns Slow Pan + Zoom, Horizontal Parallax Sweep, Cinematic Push-In Zoom, Subtle Orbital Tilt, or Luminous Breathing Fade (`8–36` frames, `2–24 FPS`).",
          "2. Layer Frames + Onion Skinning Mode: Step sequentially through your document's visible layers as hand-drawn animation cels with adjustable Onion Skinning (ghosting the previous and next frames at subtle opacity).",
          "Click Export Animated .GIF to encode a genuine looping GIF89a file via NeuralChroma's pure-Rust LZW encoder — requiring zero external binaries and running identically on macOS, Linux, and Windows."
        ],
        figure: {
          image: "25-animation-timeline",
          caption: "Animation & Motion Timeline Studio — Real-time playback scrubber, Keyframe Motion presets, Layer Frames Onion Skinning, and pure-Rust GIF89a export.",
          alt: "NeuralChroma Animation and Motion Timeline dialog showing playback preview, timeline scrubber, Ken Burns preset, and Export Animated GIF button."
        }
      },
      {
        id: "photo-merge-hdr-focus-panorama",
        title: "Photo Merge Studio: 32-Bit HDR Bracket, Focus Stack & Auto Panorama",
        summary: "Fuse bracketed exposures into 32-bit Float Linear HDR, stack sharpest macro slices, or auto-stitch wide panoramas 100% offline.",
        menuPath: "File → Photo Merge Studio (HDR Bracket, Focus Stack, Panorama)…",
        keywords: ["photo merge", "hdr bracket", "exposure fusion", "mertens", "focus stack", "macro", "laplacian", "panorama", "stitch"],
        paragraphs: [
          "Open File → Photo Merge Studio… and add 2 to 7 source photographs (PNG, JPEG, TIFF, WebP, or HEIC) to run three pure-Rust computational photography pipelines:",
          "• 32-Bit HDR Bracket: Runs Mertens multi-exposure fusion weighting per-pixel local contrast, saturation, and Gaussian well-exposedness across dark, mid, and bright brackets — then opens the fused master directly as a 32-bit Float Linear HDR document in NeuralChroma.",
          "• Macro Focus Stack: Computes smoothed Laplacian sharpness energy across every depth slice and blends the sharpest in-focus planes seamlessly from foreground to background.",
          "• Auto Panorama Stitch: Aligns overlapping horizontal frames via strip SSD cross-correlation and cosine-feathers seams smoothly into a wide panoramic document."
        ],
        figure: {
          image: "26-photo-merge-studio",
          caption: "Photo Merge Studio — Switch cleanly between 32-Bit HDR Exposure Bracket Fusion, Macro Focus Stacking, and Auto Panorama Stitching.",
          alt: "NeuralChroma Photo Merge Studio dialog showing the three computational photography merge modes and photo picker."
        }
      },
      {
        id: "clipboard-new-doc-and-tether",
        title: "Instant New Document from Clipboard (⌥⌘V) & Tethered Camera Watch Folder",
        summary: "Turn any system clipboard screenshot into an auto-sized document in one shortcut, or stream live camera shoots straight onto your canvas.",
        menuPath: "File → New Document from Clipboard (⌥⌘V) · File → Tethered Camera Watch Folder…",
        shortcut: "⌥⌘V",
        keywords: ["clipboard", "new from clipboard", "screenshot", "tether", "camera", "watch folder", "continuity camera", "live shoot"],
        paragraphs: [
          "Copy any image from Safari, Preview, Figma, or take a macOS clipboard screenshot (`⌃⇧⌘4`), then press `⌥⌘V` (File → New Document from Clipboard). NeuralChroma automatically reads the PNG/TIFF pasteboard and opens a brand-new document sized to the exact pixel dimensions.",
          "Shooting tethered in a studio or generating assets into a local ComfyUI/Midjourney output folder? Open File → Tethered Camera Watch Folder…, select any directory, choose Open Each Shot as New Tab or Place Into Active Canvas, and click Start Live Tether. NeuralChroma polls every 1.5 seconds in the background and streams newly arriving frames straight into your workspace even after you close the dialog."
        ]
      }
    ]
  },
  {
    id: "plugins-creative-fx-and-ci",
    number: 17,
    title: "Adobe Asset Migration, Plugin SDK 2.0, Creative FX & Releases",
    subtitle: "Pure-Rust Photoshop/Lightroom asset migration (.aco/.ase/.xmp/.abr/.grd/.pat/.asl/.atn), modern sandboxed Plugin SDK 2.0, 10 Pro FX, and multi-OS releases",
    badge: "Ecosystem",
    sections: [
      {
        id: "adobe-creative-assets-migration-hub",
        title: "Adobe Creative Assets & Migration Hub (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)",
        summary: "Bring your existing Photoshop & Lightroom creative library straight into NeuralChroma via pure-Rust parsers — zero Creative Cloud required.",
        menuPath: "File → Import Adobe Assets (.aco, .ase, .xmp, .abr, .grd, .pat, .asl, .atn)…",
        keywords: ["adobe", "photoshop", "lightroom", "migration", "aco", "ase", "gpl", "swatches", "xmp", "presets", "abr", "brushes", "grd", "gradients", "pat", "patterns", "asl", "layer styles", "atn", "actions"],
        paragraphs: [
          "Open File → Import Adobe Assets… (or search `Adobe` in `⌘K`) to open the 7-tab Adobe Creative Assets & Migration Hub powered by pure-Rust binary parsers with bounded depth and size limits:",
          "• Swatches (`.aco` v1/v2, `.ase`, `.gpl` — Read & Write): Import palettes across RGB, HSB, CMYK, CIE Lab, and Grayscale straight into the Color Picker, or export your saved NeuralChroma swatches as `.ase`, `.aco`, or `.gpl` directly from the Color Picker popover.",
          "• Lightroom / Camera Raw Presets (`.xmp` — Read & Write): Import individual `.xmp` presets or entire preset folders (Exposure, Contrast, Highlights, Shadows, Whites, Blacks, Clarity, Dehaze, Vibrance, Saturation, Temp/Tint, all 24 8-channel HSL sliders, Split Toning, and Tone Curve) directly inside Develop Studio — or export your current Develop Studio grade as a standard `.xmp` preset.",
          "• Photoshop Brushes (.abr) — Import legacy sampled tips or supported modern sampled and round presets. Open View → Brush Library to choose a tip, edit spacing, shape, scatter, size or opacity jitter and pen pressure, then choose Save and use. The saved tip works with Brush and Eraser even if you move the .abr file. Separate textures, dual tips, tilt mapping and custom transfer curves are skipped.",
          "• Gradients (`.grd`), Seamless Patterns (`.pat`), Layer Styles (`.asl`) & Actions (`.atn`): Import `.grd` stops directly into Gradient Fill or Develop Studio Gradient Map; stamp `.pat` seamless tiles onto canvas; map `.asl` Drop Shadow / Outer Glow / Stroke / Color Overlay into NeuralChroma's Layer Styles dialog; and compile `.atn` Photoshop Actions into replayable NeuralChroma Macro Skills with an honest step-by-step mapped vs. unsupported compatibility report."
        ]
      },
      {
        id: "pro-creative-fx-and-plugin-sandbox",
        title: "Pro Creative FX Suite (10 Effects) & Modern Sandboxed Plugin SDK 2.0",
        summary: "10 built-in optical/retro/artistic effects plus a modern CSP-safe .ncplugin.json SDK with typed UI parameters and declarative Action Pipelines (no risky legacy .8bf DLLs).",
        menuPath: "Filter → Pro Creative FX Suite & Modern Plugin SDK 2.0…",
        keywords: ["creative fx", "plugins", "plugin sdk", "ncplugin", "plugin sandbox", "action pipeline", "pixel kernel", "anamorphic", "lens flare", "chromatic aberration", "vhs", "glitch", "pixel art", "bayer dither", "crt", "isometric", "watercolor", "blueprint", "kaleidoscope", "aerochrome"],
        paragraphs: [
          "Open Filter → Pro Creative FX Suite & Modern Plugin SDK 2.0… for 10 production-ready artistic & optical effects with live interactive preview and non-destructive New Layer commit: Anamorphic Cinema Flare, Chromatic Aberration, VHS / Analog Glitch, Pixel-Art Bayer Dither, CRT Phosphor Tube, Isometric 3D Extrude, Watercolor Pigment Paper, Technical Blueprint, Optical Prism Kaleidoscope, and Infrared Aerochrome Film.",
          "Instead of executing unsafe 1990s native `.8bf` DLLs inside your editor process, NeuralChroma ships Modern Sandboxed Plugin SDK 2.0 (`.ncplugin.json`) with two portable, zero-compile plugin kinds that run identically on macOS, Linux, and Windows:",
          "1. Pixel Kernel Plugins (CSP-Safe Pure-Math AST): Author live pixel shaders with multiple auto-generated typed UI controls (`slider`, `toggle`, `color`, `select`) exposed as `params.<id>` (plus `_r/_g/_b/_luma` channels for color pickers) alongside `r, g, b, a, u, v, p` and safe math helpers (`clamp`, `clamp01`, `mix`, `lerp`, `smoothstep`) — evaluated without `eval` or `new Function`.",
          "2. Action Pipeline Plugins (Declarative Protocol v1 Steps): Bundle reusable multi-step GEGL filter and layer automation pipelines with `{{paramId}}` live parameter bindings and `$activeLayer` targeting. Use Install `.ncplugin.json` / Export `.ncplugin.json` or start from the 3 built-in SDK 2.0 starter templates (Cinema Colorist, Duotone Print Lab, Editorial Glow Pipeline)."
        ],
        figure: {
          image: "27-creative-fx-plugins",
          caption: "Pro Creative FX Suite & Modern Plugin SDK 2.0 — 10 built-in creative effects plus typed multi-parameter Pixel Kernel and Action Pipeline plugins (.ncplugin.json).",
          alt: "NeuralChroma Pro Creative FX Suite dialog displaying all 10 built-in effects and Plugin SDK 2.0."
        },
        codeBlock: {
          title: "Example Modern Plugin SDK 2.0 Multi-Param Kernel (params.<id>)",
          lang: "javascript",
          code: "// Two-ink Duotone Mapper (SDK 2.0 — CSP-safe pure-math AST, zero eval)\nconst lum = clamp01((0.299 * r + 0.587 * g + 0.114 * b) / 255);\nconst t = Math.pow(lum, 1 / Math.max(0.2, params.gamma));\nconst dr = mix(params.darkInk_r, params.lightInk_r, t);\nconst dg = mix(params.darkInk_g, params.lightInk_g, t);\nconst db = mix(params.darkInk_b, params.lightInk_b, t);\nreturn [mix(r, dr, params.mixAmt), mix(g, dg, params.mixAmt), mix(b, db, params.mixAmt), a];"
        }
      },
      {
        id: "cross-platform-ci-and-homebrew",
        title: "Cross-Platform GitHub Releases (macOS, Linux, Windows) & Homebrew Cask",
        summary: "Automated multi-OS builds (.dmg, .AppImage, .deb, .msi, .exe) on every version tag plus ready-to-publish Homebrew Cask installation.",
        keywords: ["github actions", "ci", "release", "dmg", "appimage", "deb", "msi", "windows", "linux", "homebrew", "brew", "install"],
        paragraphs: [
          "NeuralChroma ships a complete cross-platform GitHub Actions release pipeline (`.github/workflows/release-cross-platform.yml`) that builds, verifies tests, and publishes native installers for macOS Apple Silicon (`.dmg` + `.tar.gz` + `SHA256SUMS.txt` + `RELEASE_BOM.json`), Linux x86_64 (`.AppImage` + `.deb`), and Windows x86_64 (`.msi` + `.exe`) automatically whenever a `v*` release tag is pushed.",
          "NeuralChroma checks GitHub Releases three seconds after launch and every six hours while open. Checks send no telemetry. On Apple silicon Macs, Linux x86_64 AppImages and Windows x64 NSIS/MSI installations, the app downloads and verifies signed updates in the background. Keep working as usual. The update installs when you quit normally and takes effect on the next launch. Your operating system may ask for permission.",
          "Open **Help → Check for Updates…** to see progress and release notes, skip a version, or turn off automatic installation or checks. Skipping a version cancels its pending installation. You can also install a single update on quit or use the manual download. Linux `.deb` users should update through their package manager. macOS users can copy the Homebrew upgrade command.",
          "Hit a bug? Open **Help → Report a Bug…** (or click **Report…** on any error banner, Welcome Studio, Workspace popover, or About dialog) to launch the In-App Bug Report Composer with auto-sanitized OS/GPU/document/error diagnostics (redacting usernames and secrets) pre-filled into GitHub Issue Forms.",
          "macOS users can also install or upgrade via the bundled Homebrew Tap & Cask definition (`Casks/neuralchroma.rb`)."
        ],
        codeBlock: {
          title: "Trigger a Full Cross-Platform Release & Install via Homebrew Tap",
          lang: "bash",
          code: "# Tag and push to build macOS .dmg, Linux .AppImage/.deb & Windows .msi/.exe\ngit tag v1.5.3 && git push origin v1.5.3\n\n# Install on macOS via Homebrew Tap & Cask (includes `neuralchroma` CLI on PATH)\nbrew tap themarco/neuralchroma https://github.com/TheMarco/NeuralChroma\nbrew install --cask themarco/neuralchroma/neuralchroma"
        }
      }
    ]
  }
];
