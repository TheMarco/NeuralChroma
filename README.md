# NeuralChroma — The AI-Age Image Studio

**NeuralChroma Mac 1.8.0 build 1.8.5 · Suite 0.2.7** · Open an image and choose **Agent → Connect Agent…**. Copy the client setup, choose **Start Local MCP Server**, then ask your agent what layers it sees. Approve the request above the canvas. [Mac setup and permissions](https://themarco.github.io/NeuralCreativeSuite/guides/image/manual/#reference-mac-start-the-local-mcp-server)

**Mac suite 0.2.7** · Connect an agent to the editor and look for `hub_list_providers`. Use `hub_list_tools` and `hub_get_tool_schema` to inspect available workflows. Recognized lookups on trusted servers run automatically. Check the tool’s approval reason and review possible charges or changes in Hub. The agent can propose a plan with `hub_prepare_plan`, check `hub_list_jobs` and withdraw an item with `hub_cancel_job`. Review the PNG and open it in a new tab. Enable sharing again to work in that tab.

**Provider tools since Neural Creative Suite 0.2.5** · Use **Create in Neural Hub…** from the Mac color dock or **Adobe Assets Hub → Swatches** on Windows and Linux. Review the image and open it as a new document. Your original stays open. Choose the provider account and review the inputs before you approve **Run once**. Each run may cost credits. If no file arrives, check the provider’s history before trying again.


## Neural Creative Suite · 1.8.0

[Download for Apple silicon](https://github.com/TheMarco/NeuralCreativeSuite/releases/download/v0.2.6/Install-NeuralChroma-Mac-1.8.0-macOS-arm64.zip) · [Install with Neural Hub](https://themarco.github.io/NeuralCreativeSuite/#downloads)

The Mac version includes [Neural Hub](https://github.com/TheMarco/NeuralCreativeSuite). Choose **NeuralChroma → Manage Hub Connections…** to see providers or add an MCP server. In the color dock, choose **Create in Neural Hub…** to review a swatch or open a color card in a new tab. Installation requires a compatible Hub. The installer includes one and reuses a verified copy already on your Mac.

Try “How do I rotate an image?” or “How do I paint a gradient?” Ask also finds instructions for tools such as the Magic Wand. Ask searches the manual and walkthroughs offline. Choose **Show me** to follow a walkthrough. A manual answer shows the relevant passage directly.

The [shared guide system](guides/README.md) adds 20 offline guides. Click **Ask** and try “Why is my photo too yellow?” Choose **Show me** to find the white balance control in your edition. Neural Hub can optionally highlight a step with its local model. Choose **Stuck?** for a check you can try at the current step.

The standalone 1.7.3 downloads below keep their current setup. Existing generation accounts stay in their editor. Keep a backup of your project when opening it in this version.

[Release notes, Mac setup and rollback](NEURAL-HUB.md)

**The AI-first, agent-native, zero-GTK modern desktop fork of GNU GIMP 3.2.8.**

Created by **Marco van Hylckama Vlieg** ([@AIandDesign](https://x.com/aianddesign) · [ai-created.com](https://ai-created.com)) · Original icon by **Synthetic Beef** ([xp9.com](https://xp9.com/)) · Licensed under **GNU GPL-3.0-or-later**.

> [!WARNING]
> **Super Experimental — Work in Progress:** NeuralChroma is still **very early and super experimental**. There will almost certainly be rough edges and bugs — keep backups of important files, report issues you hit (via **Help → Report a Bug…**), and expect frequent updates as I keep actively working on and refining it.

> **Website and help**
> - **Live Website:** [https://themarco.github.io/NeuralChroma/](https://themarco.github.io/NeuralChroma/) (source in [`website/`](website/), auto-deployed via [`.github/workflows/deploy-website.yml`](.github/workflows/deploy-website.yml))
> - **Live Web Manual:** [https://themarco.github.io/NeuralChroma/manual/](https://themarco.github.io/NeuralChroma/manual/)
> - **In-App Interactive Manual:** Press **`F1`** or open **`Help → NeuralChroma Complete Manual…`** inside NeuralChroma
> - [Illustrated manual for this branch](docs/manual/MANUAL.md) · [Offline reader](docs/manual/index.html)

## What’s new in NeuralChroma 1.7

**1.7.3** fixes dialogs that could stay open after a document update. Agent Hub now reports port conflicts when the local MCP server starts, offers a retry, and remembers the last port that worked. If another copy of NeuralChroma is using the port, quit that copy before retrying.

**1.7.2** keeps redo history intact when an edit changes nothing, improves mask and Smart Object alignment after transforms, and prevents accidental overwrites when exporting selected layers. It also fixes text replacement for styled text and emoji.

Press **F1** and choose **What’s new in 1.7** to open the new task guide. The [offline manual](docs/manual/index.html) and [illustrated text version](docs/manual/MANUAL.md#everyday) include the same instructions.

[Explore 30 everyday editing workflows](https://themarco.github.io/NeuralChroma/manual/#everyday) in [NeuralChroma 1.7.3](https://github.com/TheMarco/NeuralChroma/releases/tag/v1.7.3). Retouch a photo on a blank layer, straighten the horizon, compare a second view and export just the layers you select. Find and Replace Text updates editable type layers in one undo step.

**Save As** switches to the new XCF. **Save Copy** keeps you in the current file. Close All saves Smart Object contents before their parent projects.

On Mac, Control-click an image in Finder and choose **Open With → NeuralChroma**. NeuralChroma opens XCF projects, layered PSD and PSB documents, supported image formats and PDF files this way, including when the app is starting up. See [GitHub Releases](https://github.com/TheMarco/NeuralChroma/releases) for published installers. The optional [Workday test build](modernization/packaging/WORKDAY.md) keeps its own preferences and Local Versions.

Press **F1** in the app or open the [project walkthrough](docs/manual/MANUAL.md#workday). The [Solstice examples](modernization/fixtures/workday/Start-Here.md) walk through the tools.

- [Edit a shared Smart Object](docs/manual/MANUAL.md#shared-smart-objects), [package linked sources](docs/manual/MANUAL.md#package-project) and [check a Photoshop handoff](docs/manual/MANUAL.md#psd-handoff).
- [Transfer brush tips](docs/manual/MANUAL.md#brush-exchange), [describe a live filter](docs/manual/MANUAL.md#filter-recipes) and [paste pixels into another app](docs/manual/MANUAL.md#clipboard-and-paste).
- [Choose indexed colors and dithering](docs/manual/MANUAL.md#indexed-color-and-png), [export slices and layouts](docs/manual/MANUAL.md#slices-and-layouts) and [render MP4 with audio](docs/manual/MANUAL.md#movie-export).
- Check [37 Photoshop workflows](docs/manual/MANUAL.md#photoshop-compatibility) for editable features, conversion limits, external tools and Adobe services.

---

## Why NeuralChroma Exists

Two things sparked NeuralChroma:

1. **I canceled my Adobe plan** and wanted a genuinely modern, fast, AI-capable image editor I actually enjoy using every day without a monthly subscription.
2. **Reading [this remarkably arrogant GIMP commit message (`75be47e8`)](https://gitlab.gnome.org/GNOME/gimp/-/commit/75be47e81dd7bf146ec0ad77b9b01b9671e2c3b7):**

> *"For anyone reading this though: there is zero tolerance for actual code/text/image/other contributed to GIMP codebase. We don't want your crap in our work, so don't even try."*

My answer was a giant **"Whatever, chuds!"** — taking decades of rock-solid GEGL / Babl / libgimp image-processing engineering, ripping out GTK completely from the worker, wrapping it in a hardware-accelerated WebGL2 + Tauri 2 + React/TypeScript + Rust studio interface, and pushing it to rival Photoshop, Lightroom, Affinity Photo, Pixelmator Pro, Krita, and Acorn while being unapologetically **AI-first and agent-native** from day one. It's still early and experimental, and I plan to keep building on it.

---

## Highlights & Feature Tour

### 1. Redesigned Modern UX (Fixing GIMP's Top 12 Pain Points)
- **Universal Select & Direct Transform**: Visible bounding boxes, rotation & resize handles, live Figma/Photoshop **Smart Guides** with magenta alignment hairlines and sibling spacing distance pills, animated Photoshop-style **marching ants**, and single-click deselect.
- **Zero Silent Failures ("Never Get Stuck")**: Actionable canvas banners explain *why* an action couldn't run (locked layer, active selection, missing alpha, mask mode) with 1-click fixes (`Unlock`, `Deselect`, `Enable Transparency`).
- **Photoshop-Familiar Workflows**: `⌘E` Merge Down/Selected, `⇧⌘E` Merge Visible, `⌥⇧⌘E` Stamp Visible, `⌘J` 16/32-bit Layer via Copy, `⇧⌘J` Layer via Cut, Shift/Option marquee Add/Subtract/Intersect with multi-contour marching ants & cached contours (zero edit stalls), live Shift/Option modifier cursors, canonical zoom stops (`100→125→150→200→300→400%`), queued brush strokes, pixel-accurate Move picking, international `e.code` shortcuts, full 28-mode Blend Picker, monotone cubic Curves & live Levels histograms, mask-aware filters/studios & enforced Lock Pixels, single-undo multi-layer ops, eyeball drag-scrub visibility, 9-point Canvas Size anchor grid, Clipping Masks, Live Adjustment Layers, Layer Styles (`fx`), History Timeline, `⌘K` Natural-Language Command Palette, and Drag-and-Drop ("Place as New Layer" vs "Open as New Tab").
- **Curated Pro Workspaces, GPU Safe Mode & Bug Reporting**: Essentials, Photography, Graphic Design, Illustration, Retouching, Compact Pro Mode, Focus Mode, a persisted **GPU Safe Mode (Solid Panels)** toggle and hardened WebGL2 swapchain (`desynchronized: false`, `preserveDrawingBuffer: true`, context-loss recovery) for Windows 10/11 & NVIDIA RTX drivers, cancellable long operations with recovery-preserving Restart Engine, single-instance recovery checkpoints, and **1-Click In-App Bug Reporting (`Help → Report a Bug…`)** with auto-sanitized diagnostics.

### 2. AI-First & Agent-Native Architecture
- **Universal External MCP Studio 2.0**:
  - **Curated Provider Marketplace & Hardened MCP Transport**: Filter by capability & pricing tier across fal.ai, Scenario, Magnific, Replicate, Hedra, Higgsfield, Hugging Face Spaces, Black Forest Labs, and **stateful stdio local ComfyUI** (plus opt-in Scan Local AI Apps import with explicit connect confirmation), backed by OAuth 2.1 + PKCE, a **DNS-rebinding-safe SSRF resolver** with per-server **Allow Private Network (LAN/Tailscale/Docker)** opt-in, and a **Stale-Work AI Conflict Banner** (`Place as New Layer` / `Re-run on Latest` / `Discard`) if you edit the canvas mid-job.
  - **Context-Aware AI Suggestions**: Automatically recommends relevant AI actions based on your active selection, layer dimensions, text layer, or mask state.
  - **Unified Studio Controls, Cost Transparency & Cancellation**: Consistent prompt/seed controls, upfront estimated/provider-stated cost badges + session spend readout, live progress bars, and 1-click local cancellation (plus remote cancellation on async job providers such as Scenario; synchronous remote requests without a provider cancel API may still finish or bill remotely).
  - **Multi-Provider Workflow Chaining**: Combine multiple cloud MCP providers and free local AI steps into reusable `.neuralchroma-chain.json` pipelines with automatic step-to-step image handoff.
  - **Non-Destructive Editable AI Layers (`✦ AI`)**: Every generated or inline-filled layer stores its reproducible recipe (provider, tool, prompt, seed, parameters, cost) so you can edit prompts, re-roll seeds, flip between reversible takes (`v1`/`v2`/`v3`), or copy the JSON recipe right from the Layer Inspector.
- **Built-In Local MCP Server — Full Native Vector, Photoshop & SVG Authoring (`--mcp-stdio` + `http://127.0.0.1:47321/mcp`)**:
  - **Zero-Config 1-Click Client Setup & `neuralchroma` CLI Alias**: Install into **Claude Desktop, Cursor, Windsurf, or Antigravity** with 1 click (or copy `claude mcp add` / `codex mcp add` commands). NeuralChroma's native `--mcp-stdio` bridge (`/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma --mcp-stdio`, linked onto PATH by Homebrew) automatically discovers your active port and OS Keychain bearer token so configs never break across restarts or token rotations!
  - **Command discovery** covers 174 native commands and four Vision shortcuts. Set `batchOnly` to true on `neuralchroma_list_commands` or `neuralchroma_describe_command` to limit results to document edits and queries available to agents. Check `mcp.atomic` before requesting rollback. File paths, clipboard access and interactive exports stay under user control.
  - **29 Native Semantic & Power Tools + One-Shot SVG-to-Layers Importer**:
    - **Illustrator/CAD-Grade Vector Shapes (`neuralchroma_add_shape`)**: Polygons, polylines, full SVG 1.1 cubic-Bezier/arc `path`, arbitrary rotation & pivot, multi-stop linear/radial `fillGradient`, CAD hatch/crosshatch/dots/grid `fillPattern`, dashed strokes, `lineCap`/`lineJoin`, independent `fillOpacity`/`strokeOpacity`, and explicit `(x1, y1, x2, y2)` line/arrow endpoints.
    - **Native SVG-to-Layers (`neuralchroma_import_svg_as_layers`)**: Pure-Rust SVG compiler turning `<g>` → Layer Groups, `<defs>` gradients + `<path>/<rect>/<circle>/<polygon>` → native vector shapes, and `<text>`/`<tspan>` → live editable GIMP text layers in a single atomic call.
    - **Photoshop Non-Destructive Workflows**: `neuralchroma_fill_gradient` (multi-stop onto layers, clipped shading layers, or directly onto layer masks), `neuralchroma_apply_layer_style` (bevel/emboss, shadows, glows, stroke, overlays), `neuralchroma_add_adjustment_layer` (clippable Curves/Levels/Exposure/Hue-Sat/Color Balance with live properties), `neuralchroma_draw_path` (Bezier or SVG path → stroke/fill/selection/mask), `neuralchroma_mask_from_selection`, `neuralchroma_group_layers`, plus `parentGroup` nesting and `layer.align` (`relativeTo` canvas or another layer).
    - **Typography & Multi-Document Control**: `neuralchroma_list_fonts`, `neuralchroma_add_text` (`letterSpacing`, `lineSpacing`, `boxWidth`, `anchorX`/`anchorY`, `rotation`), `neuralchroma_list_documents`, and `neuralchroma_activate_document` (with automatic fallback if a temporary document is closed) — plus 4 live MCP Resources and 5 Prompts, while strictly sandboxing host filesystem paths.
- **Set-of-Mark Computer-Use Mode (`⇧⌘A`)**: High-contrast numbered bounding boxes over every canvas layer + `⌘K >` CLI Script Bar for deterministic agentic operation.
- **Vision-LLM Art Director & Copilot (`⇧⌘P`)**: Supports OpenAI, Anthropic, Google Gemini, and local Ollama — sees your canvas, critiques lighting/composition, executes non-destructive GEGL plans, verifies pixel diffs, auto-names layers, and reverse-engineers color looks from reference photos.
- **Local AI Superpowers (with Cross-Platform Graceful Degradation)**:
  - **Offline Content-Aware Fill (`⇧⌫`)**: Pure-Rust multi-scale harmonic / border-diffusion infill — works offline on macOS, Linux, and Windows (connect any external MCP model or local ComfyUI for textured generative synthesis).
  - **OCR De-Rasterize Text → Live Editable Text Layers**: Apple Vision (`VNRecognizeTextRequest`) on macOS, automatically degrading to `tesseract` CLI or your configured Vision-LLM on Linux/Windows, with background inpainting!
  - **1-Click "Explode Flat Image into Layers"**: Separates Clean Inpainted BG + Sky + Subject + Editable OCR Text Layers.
  - **Smart Portrait & Face Landmarks Studio**: Edge-preserving skin smoothing, eye catchlight brightening, and natural lip vibrance on a non-destructive layer (`VNDetectFaceLandmarksRequest` on macOS, pure-Rust / Vision-LLM fallback on Linux/Windows).
  - **Local Neural Masking & Super-Resolution**: Lift Subject, Select Sky, ML Auto-Enhance, 2×/4× Super-Resolution, Depth Map Bokeh/Fog/Relighting, and Color Match — accelerated via native Apple Vision/Metal (`neuralchroma-macos-helper`) on Apple Silicon with automatic pure-Rust fallbacks everywhere else.
- **Macro Skill Recorder, AI Batch Folder Studio, Push-to-Talk Voice Studio (`⇧⌘V`), A/B Variant Contact Sheet, and Local JSON Edit & AI Provenance Ledger**.

### 3. Pro Photo, Print Prepress, Wide-Gamut & 32-Bit HDR
- **Color Modes**: RGB, live ICC **CMYK Print Soft-Proofing** (`gimp_color_transform_new_proofing`), Grayscale, and Indexed 256-Color.
- **Full Bit Depth & True End-to-End 16/32-Bit Float HDR**: 8-bit, 16-bit Integer, **16-bit Half-Float Linear (HDR/EXR)**, and **32-bit Float Linear (HDR/VFX)** with 9 studio ICC profiles (sRGB, Display P3, DCI-P3, Adobe RGB, ProPhoto RGB, Rec.2020, ACEScg). All **8 creative studios** (Develop, Liquify, Mesh Warp, Channels, Relight, Depth, Color Wheels, Creative FX) plus `Cmd+J`, 3D LUTs, Frequency Separation, Adjustments, and Layer Styles preserve native 16/32-bit float precision end-to-end with automatic **CPU Float32 fallbacks** on WebGL errors and binary IPC pixel transfers.
- **WebGL2 HDR Viewport EV Scrubber (`-4.0 EV` to `+4.0 EV`)** + **Real-Time GPU CMYK Out-of-Gamut Neon Warning**.
- **Camera RAW & Develop Studio**: Linear-light Float32 exposure, unclipped HDR previews, 8-Channel HSL Color Mixer, Dehaze, Clarity, Split Toning, Gradient Map, Lightroom `.xmp` preset R/W, and HDR Tone Mapping (ACES Filmic, Reinhard, Drago).
- **Channels, CMYK Prepress & Photoshop Blend-If Studio**: Inspect R/G/B/A & C/M/Y/K ink plates, live **Total Area Coverage (TAC %)** ink-limit heatmap, and split-handle luminosity Blend-If sliders.
- **Layered Project, Full Metadata & Safe Pro Exports**: Full read & write for native **`.xcf`**, multi-layer **8/16/32-bit `.psd`** (`8BIMLr16`/`Lr32`), and **`.psb`** (64-bit Photoshop Large Document up to `300,000 × 300,000 px`) preserving nested layer groups (including Pass Through & group masks), layer masks, clipping masks, extended blend modes, opacity, visibility, Unicode layer names, and **EXIF, XMP (UTF-8/16/32), DPI, and ICC color profiles** across JPEG (including Motion Photos), PNG, TIFF, WebP, PSD, and PSB — plus working **Overwrite Source**, **ExFAT & FAT32 safe numbered exports** (zero recopies on collisions), genuine 4-channel **CMYK TIFF** & **CMYK JPEG**, **32-bit Float HDR TIFF**, **Radiance `.hdr`**, HEIC, and PDF.

#### Layered Format Read & Write Matrix
| Format | Read (Layered) | Write (Layered) |
|---|---|---|
| **`.xcf`** (GIMP 3.2.8 native) | Full native read (layers, groups, masks, channels, paths, vectors, text, 8/16/32-bit, live GEGL filters) | Full native write via `gimp-next-worker` (verified bi-directional round-trip with stock GNU GIMP 3.2.8) |
| **`.psd`** (Photoshop) | 8 / 16 / 32-bit (depth-preserved with linear float alpha), RGB / Grayscale / CMYK, nested groups & Pass Through, group & user masks (`-2`/`-3`), clipping masks, Unicode names, EXIF/XMP/DPI/ICC (`1005`/`1039`/`1058`/`1060`), PackBits RLE & ZIP/ZIP-Predicted, bounded composite fallback for damaged channels | **8-, 16- and 32-bit RGB in 1.6** with supported editable layers and pixel fallbacks, nested groups (`lsct`), layer masks, clipping masks, extended blend modes, opacity, visibility, Unicode names (`luni`), DPI (`1005`), ICC (`1039`), EXIF (`1058`), XMP (`1060`), and merged composite |
| **`.psb`** (Photoshop Large Document) | Full layered reader with 64-bit section/layer/channel lengths, `u32` RLE scanline tables & full EXIF/XMP/DPI/ICC metadata | **8-, 16- and 32-bit RGB in 1.6** with 64-bit section lengths, `u32` RLE scanline tables & full metadata (up to `300,000 × 300,000 px`) |

### 4. Creative, Painting & Procedural Tools
- **WebGL2 Liquify Persona (`⇧⌘X`)** and **Perspective / Bézier Mesh Warp**.
- **Organic Mesh Gradient & Halftone / Risograph Print Studio** (draggable aura orbs, CMYK rosette dots, 2-ink Risograph duotone, pop-art dots, print scanlines).
- **Text Warp & Curved Path Type Studio** (Arc, Arch, Circular Emblem, Flag, Wave, Bulge, Rise).
- **Krita-Grade Painting Engine**: Stroke stabilizer, pressure curves, vertical/quad/radial mandala symmetry, seamless 3×3 wrap-around tiling, Photoshop `.abr` brush import, and Q-key Radial Brush Palette.
- **Creative & Next-Gen GPU Studios**:
  - **Crop-Tool Generative Expand (`C`)**: Drag handles beyond canvas bounds for instant pure-Rust offline outpainting or MCP AI prompt expansion.
  - **Real-Time 3D WebGL2 Relighting Rig**: Multi-scale surface normal maps + 3 draggable colored 3D lights at 60fps.
  - **Visual Node-Graph Compositor**: Drag & wire GEGL filters + Local AI nodes with Bézier noodles and save `.neuralchroma-graph.json` pipelines.
  - **Autonomous "Auto-Polish" Agent Loop**: Multi-round Plan → Execute → Diff → Vision-LLM Self-Critique → Refine loop.
  - **Bézier Vector Boolean Pathfinder (`Union / Subtract / Intersect / Exclude`) & True `.svg` Export**.
  - **Live Smart-Object Perspective & Packaging Mockup Studio** + **Brand Kit & AI Style-Lock Drawer**.
  - **Animation & Motion Timeline** (Onion Skinning + Keyframe Motion → pure-Rust looping **GIF89a**).
  - **Photo Merge Studio** (32-Bit HDR Exposure Bracket Fusion, Macro Focus Stacking, Auto Panorama Stitch) + **New from Clipboard (`⌥⌘V`)** + **Live Tether Watch Folder**.
  - **Adobe Creative Assets & Migration Hub (Pure Rust)**:
  - **Swatches (`.aco`, `.ase`, `.gpl` — Read & Write)**: Import/export Photoshop, Adobe Swatch Exchange, and GIMP palettes (RGB, HSB, CMYK, CIE Lab, Grayscale) directly in the Color Picker and Migration Hub.
  - **Lightroom / Camera Raw Presets (`.xmp` — Read & Write)**: Import single `.xmp` presets or entire preset folders (Exposure, Tone, Clarity, Dehaze, Vibrance, Temp/Tint, 24-slider HSL, Split Toning, Tone Curve) right inside Develop Studio, or export your grade as `.xmp`.
  - [Supported `.abr` sampled and computed brushes and single-tip export](docs/manual/MANUAL.md#brush-exchange), **`.grd` Gradients**, **`.pat` Seamless Patterns**, **`.asl` Layer Styles**, and **`.atn` Photoshop Actions → Macro Skills Compiler** (with step-by-step mapped/unsupported compatibility report).
- **Pro Creative FX Suite (10 Effects) & Modern Sandboxed Plugin SDK 2.0 (`.ncplugin.json`)**:
  - 10 built-in optical, retro, 3D, and artistic effects plus modern zero-compile, CSP-safe plugins (no unsafe 1990s `.8bf` native DLLs): multi-parameter **Pixel Kernel** AST shaders (`slider`/`toggle`/`color`/`select` → `params.<id>`) and declarative **Action Pipeline** automation plugins with 3 starter templates and `.ncplugin.json` import/export.
  - **Automatic updates** download and verify signed releases in the background on Apple silicon Macs, Linux x86_64 AppImage and Windows x64 NSIS/MSI installations. Quit normally and the next launch uses the new version. Manual downloads, Homebrew and Linux `.deb` packages remain available.
- **Multi-Artboards & Layered Window Capture** (macOS ScreenCaptureKit on Apple Silicon; clean notice on other platforms).

---

## Cross-Platform Graceful Degradation

NeuralChroma provides prebuilt binaries for **macOS Apple Silicon (`arm64`, macOS 15+ Sequoia)**, **Linux `x86_64` (Ubuntu 24.04+ / glibc 2.39+)**, and **Windows `x86_64`** (other architectures such as Intel macOS can build from source):

| Capability | macOS (Apple Silicon, macOS 15+) | Linux (`x86_64`) & Windows (`x86_64`) |
|---|---|---|
| Core GEGL / Babl / WebGL2 Editor | Native Zero-GTK Worker | Native Zero-GTK Worker |
| Content-Aware Fill (`⇧⌫`) | Pure-Rust Multi-Scale Diffusion | Pure-Rust Multi-Scale Diffusion |
| OCR De-Rasterize Text | Apple Vision (`VNRecognizeTextRequest`) | `tesseract` CLI → Vision-LLM fallback |
| Subject / Sky / Enhance / 2× Super-Res / Depth | Apple Vision & CoreImage (`neuralchroma-macos-helper`) | Pure-Rust image processing fallbacks |
| 4-Channel CMYK TIFF Export | ColorSync ICC (`sips`) + Rust fallback | Pure-Rust 4-Channel CMYK TIFF encoder |
| Vision-LLM Copilot, Local & External MCPs | Full Support | Full Support |
| Develop Studio, Channels/TAC, Mesh Gradient, Text Warp, Liquify | Full WebGL2 / Canvas | Full WebGL2 / Canvas |

---

## Architecture

```
┌──────────────────────────────────────────────────────────────┐
│  React 19 + TypeScript + WebGL2 Tile Viewport (60fps GPU)    │
│  HDR EV / Gamut Shaders · Smart Guides · Studio Dialogs      │
└───────────────────────────┬──────────────────────────────────┘
                            │ Tauri 2 IPC + Binary Tile Frames
┌───────────────────────────▼──────────────────────────────────┐
│  Thin Rust Host (src-tauri)                                  │
│  Local MCP Server · External MCP + OAuth 2.1 · Vision-LLM    │
│  Border-Diffusion Fill · PSD/PSB/CMYK/HDR I/O · AI Batch     │
├───────────────────────────┬──────────────────────────────────┤
│  Zero-GTK Persistent C    │  Optional macOS Native Helper    │
│  Worker (gimp-next-worker)│  (neuralchroma-macos-helper, Swift)      │
│  libgimp + GEGL + Babl    │  Apple Vision / CoreImage / Metal│
└───────────────────────────┴──────────────────────────────────┘
```

NeuralChroma changes four files in the GIMP 3.2.8 paint engine, `app/paint/gimpbrushcore.{c,h}` and `app/paint/gimppaintcore.{c,h}`. CI and release packaging verify that `gimp-next-worker` has **zero GTK / GDK3 linkage**.

---

## Building from Source (macOS)

```bash
# 1. Build zero-GTK C worker via Meson / Ninja
ninja -C _build-ref modernization/adapter/gimp-next-worker

# 2. Run Rust & modernization test suites
(cd modernization/desktop/src-tauri && cargo test)
meson test -C _build-ref --suite modernization

# 3. Package signed NeuralChroma.app + drag-to-Applications .dmg installer
bash modernization/packaging/build_macos_release.sh _build-ref
```

Release artifacts (`NeuralChroma-1.7.3-macos-arm64.dmg`, `NeuralChroma-1.7.3-macos-arm64.tar.gz`, `SHA256SUMS.txt`, and `RELEASE_BOM.json`) are generated in `_build-ref/release/`.

Under **Help → Check for Updates…**, you can turn off background installation, disable checks entirely or skip a release. By default NeuralChroma checks GitHub Releases three seconds after launch and every six hours while open. It sends no telemetry or unique identifiers. When a signed update is available, the app downloads the signature and package over HTTPS. Your OS may request permission. See [release signing and distribution](modernization/packaging/AUTOMATIC_UPDATES.md) for maintainer setup.

---

## License

NeuralChroma is free software: you can redistribute it and/or modify it under the terms of the **GNU General Public License v3.0 or later** (`GPL-3.0-or-later`), in full compliance with upstream GNU GIMP 3.2.8. See [COPYING](COPYING) and [LICENSE](LICENSE).
