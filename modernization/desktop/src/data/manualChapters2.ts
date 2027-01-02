import { ManualChapter } from "./manualTypes";

export const MANUAL_CHAPTERS_PART_2: ManualChapter[] = [
  {
    id: "channels-prepress-and-blend-if",
    number: 8,
    title: "Channels, CMYK Prepress & Blend-If Studio",
    subtitle: "Inspect RGB & CMYK separation plates, Total Area Coverage (TAC %) ink-limit heatmaps, and Photoshop Blend-If sliders",
    badge: "Prepress & Pro",
    sections: [
      {
        id: "cmyk-plates-and-tac-heatmap",
        title: "RGB / CMYK Channel Inspector & Total Area Coverage (TAC %) Heatmap",
        summary: "Inspect individual C/M/Y/K and R/G/B/A plates, detect ink oversaturation over 280%–340%, and extract any plate as a layer.",
        menuPath: "Filter → Channels, CMYK Prepress & Blend-If Studio…",
        keywords: ["channels", "cmyk", "prepress", "tac", "total area coverage", "ink limit", "cyan", "magenta", "yellow", "black", "alpha", "separation", "plates", "gamut"],
        paragraphs: [
          "Commercial offset presses reject artwork where combined Cyan + Magenta + Yellow + Black ink coverage (Total Area Coverage, or TAC) exceeds paper limits (typically 280% for uncoated stock, 300% for coated magazine FOGRA39, or 320% for sheet-fed luxury print).",
          "Open Filter → Channels, CMYK Prepress & Blend-If Studio… to inspect every individual RGB channel (R, G, B, Alpha), every separated CMYK print plate (C, M, Y, K), the live CMYK Gamut overlay, and the interactive Ink TAC % Heatmap.",
          "Slide the Press Total Ink Limit Alert threshold (220%–360%) to flag over-inked shadows in vivid red and read exact Peak Ink Coverage (%), Pixels Over Limit (%), and Out-of-CMYK-Gamut (%) telemetry. Click Extract Plate as Layer to turn any channel or TAC plate into a grayscale mask or layer."
        ],
        figure: {
          image: "07-channels-cmyk-prepress",
          caption: "Channels, CMYK Prepress & Blend-If Studio — Inspecting the Ink TAC % coverage plate alongside live Peak TAC and Out-of-Gamut metrics.",
          alt: "NeuralChroma Channels and CMYK Prepress dialog displaying a grayscale TAC ink coverage preview and C/M/Y/K/R/G/B/A plate buttons."
        }
      },
      {
        id: "photoshop-blend-if-sliders",
        title: "Photoshop-Style Blend-If Luminosity Sliders (Split Feather Handles)",
        summary: "Knock out pure shadows or blown highlights cleanly with smooth feathered transitions — ideal for clouds, flares, and textures.",
        menuPath: "Filter → Channels, CMYK Prepress & Blend-If Studio… → Blend-If Sliders",
        keywords: ["blend if", "blending options", "luminosity", "knockout", "feather", "shadows", "highlights", "photoshop"],
        paragraphs: [
          "Switch to the Blend-If Sliders tab inside the Channels Studio to access Photoshop's beloved luminosity knockout controls.",
          "Set Black Cutoff (Hide Below) and Black Feather (Full Above) to fade out dark backgrounds smoothly (for instance, dropping black behind lightning bolts, fire sparks, or lens flares without harsh edges). Set White Feather (Full Below) and White Cutoff (Hide Above) to drop bright skies or paper grain seamlessly.",
          "Click Apply Blend-If to Layer (or Commit as New Layer) to bake the feathered alpha luminosity mask cleanly at full document resolution."
        ],
        callout: {
          kind: "photoshop",
          title: "Why Pros Love Blend-If",
          body: "Unlike hard Magic Wand cutouts, split-handle Blend-If transitions preserve soft smoke, glow halos, and delicate edge anti-aliasing in seconds."
        }
      }
    ]
  },
  {
    id: "creative-procedural-and-warp-studios",
    number: 9,
    title: "Creative Studios: Liquify, Mesh Warp, Depth, Gradients, Halftone & Text Warp",
    subtitle: "WebGL2 sculptural distortion, 3D depth relighting, organic mesh gradients, CMYK/Risograph halftones, and curved path typography",
    badge: "Design & FX",
    sections: [
      {
        id: "liquify-mesh-warp-and-depth-studio",
        title: "WebGL2 Liquify Persona, Perspective Mesh Warp & 3D Depth Studio",
        summary: "Sculpt pixels smoothly on GPU, map graphics onto 3D surfaces with Bézier meshes, and add optical bokeh, fog, and 3D relighting.",
        menuPath: "Filter → Liquify Persona (⇧⌘X) · Perspective & Bézier Mesh Warp… · 3D Depth Studio…",
        shortcut: "⇧⌘X",
        keywords: ["liquify", "warp", "mesh warp", "perspective", "bezier", "depth", "bokeh", "fog", "relight", "3d"],
        paragraphs: [
          "Press ⇧⌘X to enter NeuralChroma's hardware-accelerated WebGL2 Liquify Persona: Push Forward, Bloat, Pinch, Twirl Clockwise/Counter-Clockwise, and Reconstruct brushes deform high-resolution imagery smoothly at 60fps before committing full-resolution pixels back to your layer.",
          "Use Filter → Perspective & Bézier Mesh Warp… to drag 4-corner perspective pins (great for placing posters on billboards or screens on laptops) or multi-node Bézier curvature grids for wrapping labels around bottles and fabrics.",
          "Open Filter → 3D Depth Studio… to generate a neural depth map of any photograph and dial in true Depth-of-Field Optical Bokeh (with adjustable focal plane & aperture blades), Atmospheric Depth Fog, and 3D Directional Relighting."
        ]
      },
      {
        id: "mesh-gradient-and-halftone-studio",
        title: "Organic Mesh Gradient & Halftone / Risograph Print Screen Studio",
        summary: "Sculpt draggable multi-orb aura gradients with anti-banding film grain, or convert layers into CMYK Rosette and 2-Ink Risograph prints.",
        menuPath: "Filter → Mesh Gradient & Halftone / Risograph Print Studio…",
        keywords: ["mesh gradient", "aura", "gradient", "grain", "halftone", "risograph", "cmyk rosette", "pop art", "scanlines", "print screen"],
        paragraphs: [
          "Tab 1 — Organic Mesh Gradient: Drag glowing color orbs directly across the canvas to sculpt luminous Apple-grade mesh backgrounds. Choose from curated Studio Palettes (Apple Pro Aura, Editorial Sunset, Nordic Glacier, Editorial Cream), add up to 8 color orbs, tune each orb's Spread Radius, and dial in Anti-Banding Film Grain so gradients print and compress with zero banding.",
          "Tab 2 — Halftone & Risograph Print Screen: Transform your active layer into authentic tactile print screens: CMYK Rosette (classic angled 4-plate offset dot matrix at 15°/75°/0°/45°), 2-Ink Risograph Duotone (customizable Paper + Ink A + Ink B multiply overprint), Pop-Art Mono Dots, or Print Scanlines — complete with live Screen Pitch, Angle, and Ink Density sliders."
        ],
        figure: {
          image: "08-mesh-gradient",
          caption: "Organic Mesh Gradient Studio — Drag glowing aura orbs interactively with curated palettes and anti-banding film grain.",
          alt: "NeuralChroma Organic Mesh Gradient dialog with four draggable color orbs over a smooth purple-magenta-cyan gradient."
        }
      },
      {
        id: "halftone-risograph-preview",
        title: "Tactile Print Effects: CMYK Rosette & 2-Ink Risograph",
        summary: "Live print-screen preview over your active layer rendered at full document resolution onto a non-destructive layer.",
        menuPath: "Filter → Mesh Gradient & Halftone / Risograph Print Studio… → Halftone & Risograph",
        keywords: ["risograph", "halftone", "dots", "offset", "duotone", "comic", "retro print"],
        paragraphs: [
          "Switching to the Halftone & Risograph tab samples your active layer immediately and computes real multiply-overprinted angled halftone dots over textured paper tones.",
          "Because every output commits as a brand-new non-destructive layer, you can blend a CMYK Rosette or Risograph print layer back over your original photograph using Soft Light, Multiply, or Overlay at 35% opacity for ultra-tactile editorial posters."
        ],
        figure: {
          image: "09-halftone-risograph",
          caption: "Halftone & Risograph Print Screen — CMYK Rosette angled screen preview computed live from the Iceland Pavilion layer.",
          alt: "NeuralChroma Halftone and Risograph tab rendering CMYK rosette dots of the Iceland Pavilion photo."
        }
      },
      {
        id: "typography-and-text-warp",
        title: "Unified Typography Inspector & Text Warp / Curved Path Type Studio",
        summary: "Persistent editable text layers plus Arc, Arch, Circular Emblem, Flag, Wave, Bulge, and Rise curved path typography.",
        menuPath: "Tools → Text (T) · Filter → Text Warp & Curved Path Type Studio…",
        shortcut: "T",
        keywords: ["text", "typography", "font", "tracking", "line height", "text warp", "curved text", "arc", "circle emblem", "path text", "logo"],
        paragraphs: [
          "Press T and click anywhere on canvas to create a persistent, non-destructive editable Text Layer. Unlike classic GIMP's fragmented floating text toolbar and Tool Options conflicts, NeuralChroma provides one Unified Typography Inspector in the right panel: Font Search & Picker, Size, Weight, Line Height, Letter Tracking, Alignment, Color, and direct canvas editing (double-click any text layer anytime to edit).",
          "For curved headlines, streetwear graphics, badges, and circular stamps, open Filter → Text Warp & Curved Path Type Studio…. Choose Arc, Arch, Circle Emblem, Flag, Wave, Bulge, or Rise, customize Bend/Curve (-100% to +100%), Font Size, Weight, Tracking, Outline Stroke, Drop Shadow, and Fill/Stroke colors, and place it onto your canvas as a razor-sharp transparent RGBA layer."
        ],
        figure: {
          image: "10-text-warp-studio",
          caption: "Text Warp & Curved Path Type Studio — Real-time curved typography preview with Arc, Arch, Circle Emblem, Flag, Wave, Bulge, and Rise styles.",
          alt: "NeuralChroma Text Warp dialog displaying curved white NeuralChroma STUDIO text over a dark checkerboard with bend and stroke sliders."
        }
      }
    ]
  },
  {
    id: "local-ai-superpowers",
    number: 10,
    title: "Local AI Superpowers & Cross-Platform Fallbacks",
    subtitle: "Offline Content-Aware Fill (⇧⌫), OCR De-Rasterize Text, 1-Click Explode Image into Layers, Smart Portrait Studio, and Linux/Windows degradation",
    badge: "Local AI",
    sections: [
      {
        id: "history-and-retouch",
        title: "Snapshots, History Brush and content-aware tools",
        summary: "Save a layered state, restore details with a brush or repair a selection on a pixel layer.",
        menuPath: "Edit → New History Snapshot…",
        keywords: ["history brush", "snapshot", "patch tool", "content-aware move", "content-aware scale", "protect", "seam carving"],
        paragraphs: [
          "Before editing, open History next to Layers, enter a name and choose Save. Snapshots belong to this document session. To keep a layered version, use Open copy and save the new document before closing the original.",
          "Press Y and choose a snapshot. Paint back pixels from the matching layer or turn on Merged to sample the visible image. The brush respects a selection. Restore layer replaces all pixels on the matching layer, including pixels outside the selection. Use Open copy if the layer size changed.",
          "Choose Patch Tool or Content-Aware Move from Edit or the Healing Brush options. Trace the area if you have no selection. With Patch, drag the defect onto clean texture and release. Set Match tone to zero to sample the original colors. With Move, drag the subject to its new position. The app repairs the gap offline using the surrounding pixels.",
          "For Content-Aware Scale, enter the new dimensions and choose a selection or saved alpha channel to protect. The tool removes or duplicates paths through less detailed areas. It scales the layer and its mask together. Large changes can distort the subject when little background remains.",
          "Use an unlocked RGB or grayscale pixel layer. Move and Scale accept up to 32 megapixels and 32,768 pixels per side. The repair uses an 8-bit sample of the layer. Scale uses native color samples. Each edit takes one Undo step."
        ],
      },
      {
        id: "content-aware-fill-offline",
        title: "Offline Content-Aware Fill (⇧⌫)",
        summary: "Erase unwanted objects, tourists, wires, or blemishes 100% offline using pure-Rust multi-scale PatchMatch inpainting.",
        menuPath: "Edit → Content-Aware Fill (Offline Inpaint)",
        shortcut: "⇧⌫ (Shift+Backspace)",
        keywords: ["content aware fill", "inpaint", "patchmatch", "remove object", "erase", "blemish", "offline", "heal"],
        paragraphs: [
          "Select any unwanted object, logo, sensor dust spot, or bystander using the Marquee (M) or Lasso (L) tool, then press ⇧⌫ (Shift+Backspace) or choose Edit → Content-Aware Fill.",
          "NeuralChroma runs a native pure-Rust multi-scale harmonic diffusion + PatchMatch texture synthesis engine directly inside the host process — requiring zero internet connection, zero cloud credits, and zero API keys. It works identically across macOS, Linux, and Windows and commits as a single clean undo step."
        ],
        steps: [
          "Select the target layer in the Layers panel.",
          "Draw a selection slightly larger than the object you want to remove (M or L).",
          "Press ⇧⌫ (Shift+Backspace). NeuralChroma synthesizes matching surrounding texture seamlessly into the region.",
          "Press ⌘D to deselect (or ⌘Z anytime to undo)."
        ]
      },
      {
        id: "ocr-derasterize-and-explode-layers",
        title: "OCR De-Rasterize Text & 1-Click Explode Flat Image into Layers",
        summary: "Turn flat PNGs, screenshots, or AI generations into live editable text layers and separated BG / Sky / Subject / Text stacks.",
        menuPath: "Filter → OCR De-Rasterize Text → Editable Layers · Explode Flat Image into Layers",
        keywords: ["ocr", "derasterize", "extract text", "editable text", "explode layers", "separate layers", "decompose", "flat image", "tesseract"],
        paragraphs: [
          "Ever receive a flat PNG screenshot, slide, or AI-generated poster with a typo baked into the pixels? Run Filter → OCR De-Rasterize Text → Editable Layers. NeuralChroma detects every line of text, samples its foreground hex color and font size, inpaints the clean background behind the letters using PatchMatch, and spawns genuine editable NeuralChroma Text Layers positioned at the exact pixel coordinates!",
          "Want to dissect an entire flat image into editable parts? Run Filter → Explode Flat Image into Layers. In one click, NeuralChroma separates the image into: (1) Clean Inpainted Background, (2) Sky Layer (masked), (3) Foreground Subject Layer (masked), and (4) Editable OCR Text Layers."
        ],
        callout: {
          kind: "platform",
          title: "Graceful Cross-Platform OCR Fallback",
          body: "On macOS, OCR runs locally on Apple Silicon via VNRecognizeTextRequest (neuralchroma-macos-helper). On Linux and Windows, NeuralChroma automatically uses local `tesseract` CLI if installed, or seamlessly falls back to your configured Vision-LLM provider!"
        }
      },
      {
        id: "portrait-retouch-and-cross-platform-matrix",
        title: "Smart Portrait & Face Landmarks Studio + Cross-Platform Matrix",
        summary: "Automatic face/eye/lip detection for edge-preserving skin smoothing & eye catchlights, plus complete OS compatibility table.",
        menuPath: "Filter → Smart Portrait & Face Landmarks Retouch… · ML Auto-Enhance · Super Resolution (2×/4×)",
        keywords: ["portrait", "face", "landmarks", "skin smoothing", "eyes", "lips", "auto enhance", "super resolution", "upscale", "linux", "windows", "macos", "cross platform"],
        paragraphs: [
          "Open Filter → Smart Portrait & Face Landmarks Retouch… to refine portraits non-destructively on a new layer: edge-preserving bilateral Skin Smoothing softens blemishes while keeping hair, eyebrows, and eyes razor sharp; Eye Catchlight & Brighten lifts irises naturally; and Natural Lip Vibrance adds subtle editorial polish.",
          "Every local AI feature in NeuralChroma is engineered with clean cross-platform graceful degradation so Linux and Windows users never hit dead ends:"
        ],
        table: {
          headers: ["Feature", "macOS (Apple Silicon)", "Linux & Windows Fallback"],
          rows: [
            ["Content-Aware Fill (⇧⌫)", "Pure-Rust PatchMatch (Offline)", "Pure-Rust PatchMatch (Offline)"],
            ["OCR De-Rasterize Text", "Apple Vision (VNRecognizeTextRequest)", "tesseract CLI → Vision-LLM fallback"],
            ["Smart Portrait Landmarks", "Apple Vision (VNDetectFaceLandmarks)", "Vision-LLM / Centered Portrait Rust engine"],
            ["Lift Subject / Select Sky", "Apple Vision Neural Matting", "Pure-Rust Saliency & Sky Gradient engine"],
            ["ML Auto-Enhance / 2× Super-Res", "CoreImage Metal Filters", "Pure-Rust Auto-Levels & Bicubic-Sharpen"],
            ["4-Channel CMYK TIFF Export", "macOS ColorSync ICC + Rust fallback", "Pure-Rust 4-Channel CMYK Baseline TIFF"],
            ["Layered Window Capture", "macOS ScreenCaptureKit", "Graceful capability notice (use clipboard paste)"]
          ]
        }
      }
    ]
  },
  {
    id: "external-mcp-and-inline-ai",
    number: 11,
    title: "External AI & MCP Studio + Inline Generative Fill",
    subtitle: "Connect Scenario, Hedra, Magnific, Higgsfield, Replicate, fal.ai, or ANY MCP server — and generate inline inside selections",
    badge: "Generative AI",
    sections: [
      {
        id: "neural-hub",
        title: "Set up Neural Hub",
        summary: "Open the shared provider list or bring a color into the current project.",
        menuPath: "NeuralChroma → Manage Hub Connections…",
        keywords: ["neural hub", "creative suite", "shared connections", "palette", "color card", "mcp"],
        paragraphs: [
          "On Windows and Linux, extract the suite kit, run Install Neural Hub, open Apps and launch NeuralChroma. Open Adobe Assets Hub → Swatches → Manage Hub Connections… to check access. Get updates through Hub. The color dock steps below apply to Mac.",
          "The NeuralChroma 1.8.0 installer for Mac includes Neural Hub. If setup cannot verify an existing compatible copy, it installs one before NeuralChroma. Canceling setup cancels both. The published 1.7.3 build uses its existing installer.",
          "To set up a service, open Manage Hub Connections from the app menu. Choose Connect beside a provider, or Add MCP Server for a custom address or local program. Review network access. Hub can remember supported remote sign-ins and reconnect when it opens online. Existing accounts and generation workflows stay in the editor.",
          "Use Create in Neural Hub… from the Mac color dock or Adobe Assets Hub → Swatches on Windows and Linux. Review the image and open it as a new document. Your original stays open. Choose the provider account and review the inputs before you approve Run once. Each run may cost credits. If no file arrives, check the provider’s history before trying again.",
          "A color card opens separately from your image. You can also send a reviewed card to OVP Studio from Hub Activity. Opening the provider list grants no agent permission."
        ],
        steps: [
          "Open a project and look below the foreground and background colors in the Mac color dock.",
          "Click Create in Neural Hub… and choose a compatible palette or color card.",
          "Click Create for Review. Back in NeuralChroma, select a swatch or choose Open in New Tab."
        ]
      },
      {
        id: "connecting-any-mcp-server",
        title: "AI & MCP Studio: Curated Marketplace, Context-Aware Tools, Chains, Cost & Non-Destructive AI",
        summary: "Discover compatible MCP studios, get canvas-aware tool suggestions, chain multiple providers, inspect estimated costs, and edit/re-roll AI layers non-destructively.",
        menuPath: "Filter → AI & MCP Studio… (Top Bar: AI / MCP button)",
        keywords: ["mcp", "marketplace", "workflow chains", "cost", "non-destructive ai", "seed", "variations", "scenario", "hedra", "magnific", "higgsfield", "replicate", "fal", "bfl", "huggingface", "oauth", "pkce", "stdio", "http", "sse", "import", "claude desktop", "cursor"],
        paragraphs: [
          "NeuralChroma is built natively around the Model Context Protocol (MCP) with a curated Provider Marketplace featuring category filters, capability badges, and transparent pricing tiers across fal.ai, Scenario, Magnific, Replicate, Hedra, Higgsfield, Hugging Face Spaces, Black Forest Labs, and free local ComfyUI — plus opt-in Scan Local AI Apps import from Claude Desktop, Cursor, Windsurf, or Antigravity (with explicit Connect confirmation before executing any command). Local stdio MCP servers maintain stateful sessions across submit, poll, and download so in-memory ComfyUI wrappers work seamlessly, while remote HTTP servers are protected by a DNS-rebinding-safe SSRF resolver with an explicit per-server Allow Private Network (LAN / Tailscale / Docker) opt-in.",
          "Context-Aware AI Recommendations automatically inspect your active document, layer size, text layers, mask state, and marching-ants selection to surface the most relevant AI operation (Generative Fill inside a selection, 4× Creative Upscale on low-res layers, 3D typography stylization, or subject cutout) with one-click parameter binding and aspect-preserving upscale/downscale placement that respects Active Layer offsets.",
          "Every provider shares a unified studio experience with normalized prompt/seed controls, upfront cost transparency badges (provider-stated or clearly labeled estimates + session spend meter), live progress bars, 1-click job cancellation, and a Stale-Work Conflict Banner if you edit the canvas while an async AI job finishes (Place as New Layer, Re-run on Latest, or Discard). Switch to the Workflows tab to chain multiple providers together (for example, fal.ai Flux Generate → Free Local Subject Cutout → Magnific 4× Upscale) and save reusable `.neuralchroma-chain.json` pipelines.",
          "Non-Destructive AI Layers: every generated or edited AI layer receives a glowing ✦ AI badge in the Layers panel and opens a dedicated Non-Destructive AI Layer Inspector where you can edit the prompt, tweak or lock the seed, regenerate in-place while preserving masks/blend modes, flip between reversible take variations (v1/v2/v3), or copy the reproducible JSON recipe."
        ],
        figure: {
          image: "11-mcp-studio",
          caption: "AI & MCP Studio — Connected Scenario, Magnific, and Hedra servers with automatic schema forms and the Canvas Source Binder (Full Canvas, Active Layer, Selection Crop, Selection Mask).",
          alt: "NeuralChroma AI and MCP Studio dialog showing connected Scenario and Magnific MCP servers with model_run prompt form and Canvas Source Binder pills."
        }
      },
      {
        id: "inline-generative-fill-and-live-sketch",
        title: "Inline Generative Fill (⌘/), Live AI Sketch & Local ComfyUI Repair",
        summary: "Prompt directly inside any selection on canvas, preview live progress, Keep or discard in one click, or run 100% offline ComfyUI.",
        menuPath: "Filter → Inline Generative Fill… (⌘/) · Live AI Sketch · Local ComfyUI Repair…",
        shortcut: "⌘/",
        keywords: ["generative fill", "inline ai", "inpaint", "selection fill", "live sketch", "controlnet", "comfyui", "local"],
        paragraphs: [
          "Draw a selection around anything you want to change (eyes, jacket, sky, signage) and press ⌘/ (or click Generative Fill on the Selection Action Bar). Type a plain-English edit (e.g. 'turn the sky into golden northern lights' or 'matte emerald racing paint'), pick any connected MCP tool/model, and click Fill.",
          "NeuralChroma automatically exports the cropped context + exact alpha mask, runs the MCP job asynchronously with live step-by-step progress (so you can keep editing or switch tabs), fits the output to the exact selection pixel dimensions, and inserts it live as a masked non-destructive layer with one-click Keep, Open as New Doc, Retry, or Discard buttons.",
          "Prefer 100% local open-weight diffusion? Enable Filter → Local ComfyUI Repair… (strict loopback `127.0.0.1` trust boundary — disabled and offline by default!) or toggle Filter → Live AI Sketch to iterate interactively from rough brush strokes."
        ]
      }
    ]
  },
  {
    id: "agent-native-copilot-and-voice",
    number: 12,
    title: "Agent-Native Mode, Local MCP Server, Vision-LLM Copilot & Voice",
    subtitle: "Let Claude, Codex, or Cursor drive NeuralChroma over HTTP MCP, Set-of-Mark computer-use mode, Vision-LLM Art Director, Macro Skills, Voice & C2PA",
    badge: "Agent-Native",
    sections: [
      {
        id: "set-of-mark-computer-use",
        title: "Set-of-Mark (SoM) Computer-Use Mode (⇧⌘A)",
        summary: "High-contrast numbered tool badges (T1–T19) and color-coded layer bounding boxes engineered for zero-ambiguity AI agent operation.",
        menuPath: "View → Agent Computer-Use & Set-of-Mark Mode",
        shortcut: "⇧⌘A",
        keywords: ["set of mark", "som", "agent mode", "computer use", "automation", "bounding box", "labels", "autonomous"],
        paragraphs: [
          "Press ⇧⌘A (or click the Agent icon in the top bar) to toggle Set-of-Mark Computer-Use Mode. Every tool on the left rail receives a crisp high-contrast yellow badge (T1–T19), every canvas layer renders a numbered color-coded bounding box (`[#1 NORDIC TWILIGHT]`, `[#2 Aurora Rim Glow]`, etc.), animated marching ants pause for flicker-free screenshots, and full deterministic JSON scene-graph data is exposed to external agents.",
          "Whether an AI agent operates NeuralChroma visually via screenshots or programmatically via HTTP JSON-RPC, Set-of-Mark mode eliminates misclicks and ambiguity."
        ],
        figure: {
          image: "12-set-of-mark-agent",
          caption: "Set-of-Mark Computer-Use Mode (⇧⌘A) — Numbered tool badges (T1–T19) and color-coded layer bounding boxes over the live canvas.",
          alt: "NeuralChroma workspace in Set-of-Mark Agent Mode showing yellow T1-T19 tool tags and numbered dashed bounding boxes around every layer."
        }
      },
      {
        id: "built-in-local-mcp-server",
        title: "Local MCP server, 174 native commands, Macro Skills and C2PA provenance",
        summary: "Zero-config 1-click setup for Claude Desktop, Claude Code, Cursor, Windsurf, Codex & Antigravity via native --mcp-stdio, with session-bound document isolation, 29 Photoshop/vector/SVG/multi-doc tools, 100% command schema coverage, live Resources, and Prompts.",
        menuPath: "Filter → Agent Hub, Local MCP Server & Skills… · C2PA Edit & AI Provenance Ledger…",
        keywords: ["local mcp", "mcp server", "port in use", "auto-start", "retry start", "agent dx", "mcp-stdio", "agent hub", "json-rpc", "claude", "claude code", "codex", "cursor", "windsurf", "antigravity", "resources", "prompts", "atomic", "svg import", "vector", "gradient", "layer style", "adjustment", "path", "macro", "skill recorder", "c2pa", "provenance", "audit", "session binding"],
        paragraphs: [
          "Open Filter → Agent Hub, Local MCP Server & Skills… and select Local MCP Server. Click Start Live MCP Server or enable Auto-start to start it whenever NeuralChroma launches. Check for LISTENING in the copy you want agents to control. The default address is `http://127.0.0.1:47321/mcp`.",
          "If you see PORT IN USE, another process has the port. Check for another copy of NeuralChroma, including older builds. Save any work there, quit that copy, then click Retry Start in this copy. You can also enter a free port from 1024 to 65535 and click Start Live MCP Server. Auto-start remembers the last port that worked. Update direct HTTP clients if you change the port.",
          "Use Close, the X or Escape to dismiss Agent Hub. Closing the dialog leaves the server running. Click Stop Server to stop it for this session. Clear Auto-start to keep it off on the next launch.",
          "The server uses a persistent bearer token. Use Rotate Token to replace it. If you use direct HTTP, update the token in your clients after rotating it.",
          "Zero-Token `--mcp-stdio` Bridge, Session Isolation & 1-Click Setup: Click Install Claude Desktop, Install Cursor, Install Windsurf, or Install Antigravity — or copy the one-line `claude mcp add` / `codex mcp add` CLI command. NeuralChroma's native `--mcp-stdio` flag (exposed cleanly via `/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma --mcp-stdio` and on PATH via Homebrew) automatically discovers your active port and OS Keychain token without pasting secrets into config files. Every external MCP session stays bound to its target document and live worker session (so clicking another tab never misroutes agent edits, and agents cannot undo your own manual edits).",
          "Call `neuralchroma_describe_command` with a query such as shared smart object or web slices. Set `batchOnly` to true to get commands available to your session in a document batch. The same filter works on `neuralchroma_list_commands`. Check `mcp.atomic` before asking for rollback. Conditional commands depend on the provided arguments.",
          "Use `neuralchroma_scene_graph` to inspect Smart Object IDs, artboards, saved selections, layer comps, history snapshots, indexed colors and visible web slices. Use `layer.duplicate` for shared instances or `smart.copy` for independent contents. For a palette, start with `image.previewIndexed` and apply the options with `image.convertMode`.",
          "The agent cannot set the system clipboard, pick files or send host filesystem paths. Use the editor for linked files, ABR export, packaging and video. For pixels, use `neuralchroma_add_image_layer` and `neuralchroma_export_preview`.",
          "Use `neuralchroma_describe_command` to inspect the 174 native commands and four host-side Vision shortcuts. Set `batchOnly` to true to find commands available in a batch. `neuralchroma_batch_execute` returns each step’s data. Use `$lastLayer` or `$lastPath` for earlier results. An atomic batch rolls back the group on failure.",
          "External MCP agents can edit the open document with `layer.properties`, `mask.transfer`, `mask.properties`, `image.guides`, `image.straighten` and `text.replace`. These edits support undo. File access, plug-ins, Vision and atomic batches have separate restrictions.",
          "Switch to Macro Skills to record any manual workflow (`REC Skill`) and publish it automatically as `skill_<name>` on the Local MCP Server, or inspect C2PA Provenance to export an immutable edit & AI audit manifest."
        ],
        figure: {
          image: "13-agent-hub-mcp-server",
          caption: "Agent Hub in an earlier release. Use the local MCP server to connect an editor, inspect commands and review the active session.",
          alt: "NeuralChroma Agent Hub dialog displaying Local MCP Server status, 1-click client setup, --mcp-stdio config, and built-in MCP tools."
        },
        codeBlock: {
          title: "Zero-Token Native --mcp-stdio Config (Auto-Installed via 1-Click Setup)",
          lang: "json",
          code: "{\n  \"mcpServers\": {\n    \"neuralchroma\": {\n      \"command\": \"/Applications/NeuralChroma.app/Contents/MacOS/neuralchroma\",\n      \"args\": [\"--mcp-stdio\"]\n    }\n  }\n}"
        }
      },
      {
        id: "vision-llm-copilot-variants-and-voice",
        title: "Vision-LLM Art Director (⇧⌘P), A/B Variant Sheet & Voice Studio (⇧⌘V)",
        summary: "Multimodal AI art direction with OpenAI, Anthropic, Gemini, or local Ollama — plus visual A/B grading sheets and hands-free voice commands.",
        menuPath: "Filter → NeuralChroma Vision-LLM Art Director & Copilot… (⇧⌘P) · A/B Visual Variant Contact Sheet… · Push-to-Talk Voice Studio (⇧⌘V)",
        shortcut: "⇧⌘P · ⇧⌘V",
        keywords: ["copilot", "art director", "vision llm", "openai", "anthropic", "claude", "gemini", "ollama", "voice", "variants", "contact sheet", "auto name layers", "reverse engineer look"],
        paragraphs: [
          "Press ⇧⌘P to open the NeuralChroma Vision-LLM Art Director & Copilot. Configure your preferred provider — OpenAI (GPT-4o / GPT-4.1), Anthropic (Claude), Google Gemini (Gemini 2.5 Pro/Flash), or 100% private local Ollama — and let the Copilot inspect your rendered canvas directly.",
          "Ask for lighting critiques, execute multi-step non-destructive GEGL plans with automatic Execute & Verify pixel-diff self-checking, run Semantic Select ('select the cobalt coupe'), Auto-Name messy layers (`Layer 1`, `Copy 4` → descriptive names), or Reverse-Engineer Look from any reference photograph.",
          "Explore color directions visually with Filter → A/B Visual Variant Contact Sheet (side-by-side live look thumbnails; click any variant to promote it cleanly), or press ⇧⌘V for Push-to-Talk Voice Studio ('brush size 60', 'remove background', 'zoom fit', 'export png')."
        ],
        figure: {
          image: "14-vision-llm-copilot",
          caption: "Vision-LLM Art Director & Copilot (⇧⌘P) — Connects to Gemini, OpenAI, Anthropic, or local Ollama to critique your live canvas, execute non-destructive plans, and verify results.",
          alt: "NeuralChroma Vision-LLM Art Director and Copilot dialog configured with Gemini 2.5 Pro showing prompt box and one-click art direction tasks."
        }
      }
    ]
  },
  {
    id: "export-batch-artboards-and-print",
    number: 13,
    title: "Export Studio, Multi-Artboards, AI Batch Folder & Print",
    subtitle: "Clear Save vs Export workflows, layered XCF / 8/16/32-bit PSD & PSB / CMYK TIFF / 32-bit HDR exports, multi-scale recipes, artboards, and bulk AI folder processing",
    badge: "Delivery",
    sections: [
      {
        id: "save-vs-export-and-pro-formats",
        title: "Save Project vs Export Image & Complete Format Support",
        summary: "Zero adversarial close warnings, real-time byte-size estimation, layered XCF, 8/16/32-bit PSD & PSB (groups, masks, clipping), genuine 4-channel CMYK TIFF/JPEG, and 32-bit HDR.",
        menuPath: "File → Save Project (⌘S) · File → Export Image… (⌥⇧⌘W) · File → Print… (⌘P)",
        shortcut: "⌘S · ⌥⇧⌘W · ⌘P",
        keywords: ["save", "export", "psd", "psb", "16-bit", "32-bit", "web slices", "video timeline", "photoshop handoff", "cmyk tiff", "cmyk jpeg", "hdr", "radiance", "webp", "heic", "png", "jpeg", "pdf", "print", "xcf"],
        paragraphs: [
          "NeuralChroma preserves the crucial distinction between an editable multi-layer project (⌘S → .xcf) and a deliverable image (⌥⇧⌘W → Export Studio) while replacing GIMP's confusing close warnings with explicit, friendly choices when you've already exported your flattened image. Opened raster files (JPEG, PNG, WebP, TIFF) also offer **Overwrite Source** right inside Export Studio (blocked on internal staging/clipboard paths so temporary files are never overwritten).",
          "For HDR, select 32-bit float in PSD or PSB export. RGB and grayscale pixel layers can retain values above white. Check the masks, merged preview and editable effects separately.",
          "File → Web Slices lets you draw regions, compare encoded PNG, JPEG and WebP files and export individual assets. Save your XCF to keep the slice layout.",
          "File → Video Timeline trims local clips, adds transitions and mixes audio for MP4 export. Install FFmpeg and ffprobe locally for video processing. Keep the original media in place.",
          "File → Photoshop Handoff saves a separate layered copy for the installed Mac version of Photoshop. Save your edits there, then open the returned copy as a new document.",
          "Choose PSD or PSB to see compatibility notes for individual layers. Native Smart Objects export as embedded layered PSDs. Shared instances keep a common source. Save an XCF master before handing off a copy. Verify type, transforms and effects in the receiving editor.",
          "The Export Studio (⌥⇧⌘W) validates file extensions against encoders, displays live estimated file sizes, preserves **EXIF, XMP (UTF-8/16/32), DPI, and ICC color profiles** across JPEG, PNG, TIFF, WebP, PSD, and PSB, and uses safe atomic / ExFAT- & FAT32-compatible publishing for single and numbered batch/artboard exports. Supported formats: PNG (8/16-bit lossless), JPEG, WebP, HEIC, Multi-Layer Photoshop .PSD & Large Document .PSB (8-bit and 16-bit Lr16, preserving layers, nested groups, Pass Through, layer masks, clipping masks, Unicode names, DPI, EXIF, XMP, ICC, blend modes, and opacity), Genuine 4-Channel CMYK TIFF & CMYK JPEG (ColorSync ICC on macOS + pure-Rust CMYK TIFF fallback on Linux/Windows), 32-Bit Float HDR TIFF, Radiance .HDR, and Print PDF.",
          "End-to-End 16-Bit & 32-Bit Float Precision: All 8 creative studios (Develop, Liquify, Mesh Warp, Channels, Relight, Depth, Color Wheels, Creative FX) plus Cmd+J (Layer via Copy/Cut), 3D LUTs, Frequency Separation, Adjustments, and Layer Styles process and commit native 16-bit / Float32 buffers with automatic CPU Float32 fallbacks if GPU WebGL shaders or texture uploads fail — eliminating silent 8-bit banding."
        ],
        figure: {
          image: "15-export-studio",
          caption: "Export Studio (⌥⇧⌘W) — Export WebP, PNG, JPEG, Multi-Layer 8/16/32-bit PSD & PSB, 4-Channel CMYK TIFF/JPEG, 32-bit Float HDR TIFF, Radiance .HDR, HEIC, or PDF with live size estimation.",
          alt: "NeuralChroma Export Image dialog showing format options, quality slider, bit depth, and live size readout."
        },
        table: {
          headers: ["Format", "Channels / Depth", "Notes"],
          rows: [
            ["NeuralChroma / GIMP Project (.xcf)", "8 / 16 / 32-bit lossless layers + live GEGL", "Full native read & write — 100% round-trip verified with GNU GIMP 3.2.8"],
            ["Photoshop (.psd)", "8/16-bit and 32-bit float layers", "Read & write discrete layers, nested groups (lsct), layer masks, clipping masks, Unicode names, DPI & modes"],
            ["Photoshop Large Doc (.psb)", "8/16/32-bit layers, 64-bit lengths", "Uses the large document format. Available memory and the import size limits still apply."],
            ["CMYK Press TIFF (.tif)", "4-Channel CMYK (8-bit)", "ColorSync ICC on macOS; pure-Rust CMYK TIFF on Linux/Windows"],
            ["CMYK Press JPEG (.jpg)", "4-Channel CMYK", "Ready for magazine & commercial offset workflows"],
            ["32-bit HDR TIFF / .HDR", "32-bit Float Linear", "Preserves unclamped HDR lighting for VFX & 3D IBL"],
            ["PNG / WebP / JPEG / HEIC / PDF", "8/16-bit sRGB / Display P3", "Real-time compressed byte estimate before writing"]
          ]
        }
      },
      {
        id: "recipes-artboards-window-capture-and-ai-batch",
        title: "Export Recipes, Multi-Artboards, Layered Window Capture & AI Batch Folder Studio",
        summary: "Export @1x/@2x/@3x assets, manage multi-artboard frames, capture layered macOS desktops, or batch-process 200 images with AI.",
        menuPath: "File → Export Recipes… · Multi-Artboards… · Capture Layered macOS Windows… · AI Batch Folder Studio…",
        keywords: ["export recipes", "artboards", "batch", "ai batch", "folder", "bulk", "capture windows", "screenshot", "acorn", "automation"],
        paragraphs: [
          "Export Recipes (File → Export Recipes…) let UI and game designers bind a document, group, or layer to multi-scale outputs (`@1x`, `@2x`, `@3x`) with custom resampling (Nearest for pixel art, Cubic for photos) and export them all in one click.",
          "File → Multi-Artboards & Batch Export… exports a separate file for each frame. Presets add frames to the right of your layout. These temporary frames stay at fixed canvas coordinates and disappear when the document closes. Use Layer → New Artboard Group for a frame that scales with your artwork and stays in the XCF. Group exports pad cropped areas with transparency, or white for JPEG. On macOS, File → Capture Layered macOS Windows… captures every open desktop window onto its own separate movable NeuralChroma layer (Acorn-style).",
          "Need to auto-enhance, remove backgrounds, 2× upscale, convert to 4-channel CMYK TIFF, or replay a recorded Macro Skill across an entire folder of up to 200 photos? Open File → AI Batch Folder Studio…, pick an Input Folder and Output Folder, select a built-in AI Preset or Saved Macro Skill, choose your output format, and watch the per-file completion report stream cleanly."
        ],
        figure: {
          image: "16-ai-batch-folder",
          caption: "AI Batch Folder Studio — Process up to 200 images per folder using cross-platform AI presets or saved Macro Skills into PNG, WebP, JPEG, or 4-Channel CMYK TIFF.",
          alt: "NeuralChroma AI Batch Folder Studio dialog showing input/output folder pickers, Built-in AI Preset vs Saved Macro Skill selector, and output format controls."
        }
      }
    ]
  },
  {
    id: "reference-shortcuts-migration-and-troubleshooting",
    number: 21,
    title: "Reference: Shortcuts, Migration Tables & Never-Get-Stuck Guide",
    subtitle: "Complete keyboard shortcut map, Photoshop & GIMP Rosetta Stones, troubleshooting matrix, and building from source",
    badge: "Reference",
    sections: [
      {
        id: "complete-keyboard-shortcuts",
        title: "Master Keyboard Shortcuts Reference",
        summary: "Press ? for keyboard help or F1 for this manual. The table lists default shortcuts.",
        menuPath: "Help → Keyboard Shortcuts & Accessibility",
        shortcut: "? · F1",
        keywords: ["shortcuts", "hotkeys", "keyboard", "cheatsheet", "accessibility", "keybindings"],
        paragraphs: [
          "On Windows and Linux, use Ctrl for ⌘ and Alt for ⌥. The ⇧ symbol means Shift. Press ? outside a text field and open Customize to check or change your bindings. Quick Commands assigns numbered slots separately."
        ],
        figure: {
          image: "18-keyboard-shortcuts",
          caption: "Keyboard Shortcuts & Accessibility Quick Card — Full reference accessible anytime from Help or ⌘K.",
          alt: "NeuralChroma Keyboard Shortcuts and Accessibility dialog showing grouped shortcuts for tools, canvas, layers, and AI studios."
        },
        table: {
          headers: ["Category", "Shortcut", "Action"],
          rows: [
            ["Files", "⌘S · ⇧⌘S · ⌥⇧⌘S · ⌥⇧⌘W", "Save Project · Save As · Save Copy · Export Image"],
            ["View and picking", "⇧⌘H · Shift+F10 · Shift-click with Eyedropper", "Toggle selection edges · Layers Here · Pin a color sampler"],
            ["Eraser and masks", "Hold E · Option-drag mask thumbnail", "Erase until release · Copy a mask to another layer"],
            ["Tools", "V · M · L · W · C · U · T", "Move · Marquee · Lasso · Magic Wand · Crop · Shape · Text"],
            ["Painting", "B · E · S · Y · J · O · R · P", "Brush · Eraser · Clone · History Brush · Heal · Dodge/Burn · Smudge · Pencil"],
            ["Tools", "N · I · G · H · Z", "Pen · Eyedropper · Bucket or Gradient · Hand · Zoom"],
            ["Masks and selection", "Q · ⇧Q · ⇧W · ⇧⌘D", "Quick Mask · Radial Palette · Cycle wand tools · Reselect"],
            ["Clipboard", "⌘C · ⇧⌘C · ⌘X · ⌘V · ⌥⌘V", "Copy · Copy Merged · Cut · Paste · New Document from Clipboard"],
            ["Workflow", "⌘F · Ctrl+Shift+1–9 · Ctrl+Tab · F6", "Repeat Last Filter · Run Quick Command · Cycle documents · Cycle regions"],
            ["Brush Size / Color", "[ / ] · X · D", "Decrease/Increase Size · Swap FG/BG · Reset Black/White"],
            ["Selection", "⌘A · ⌘D · ⇧⌘I · ⌥⌘R", "Select All · Deselect · Invert Selection · Refine Edge"],
            ["Edit & AI Inpaint", "⌘Z · ⇧⌘Z · ⇧⌫ · ⌘/", "Undo · Redo · Offline Content-Aware Fill · Inline Generative Fill"],
            ["Layers", "⇧⌘N · ⌘J · ⇧⌘J · ⌘E · ⇧⌘E · ⌥⇧⌘E · ⌘G", "New · Via Copy · Via Cut · Merge Down · Merge Visible · Stamp Visible · Group"],
            ["Studios & Agents", "⌘K · ⇧⌘P · ⇧⌘A · ⇧⌘V · ⇧⌘X · F1", "Command Palette · Vision Copilot · Agent SoM Mode · Voice · Liquify · Complete Manual"],
            ["View & Export", "⌘0 · ⌘1 · ⌘R · ⌥[ / ⌥] · ⇧J · Tab · ⌥⇧⌘W · ⌥⌘V", "Fit · 100% · Rulers · Rotate ±15° · Clipping · Focus · Export · New from Clipboard"]
          ]
        }
      },
      {
        id: "photoshop-and-gimp-rosetta-stone",
        title: "Photoshop & Classic GIMP → NeuralChroma Terminology Rosetta Stone",
        summary: "Instant translation from classic GIMP internals and Adobe Photoshop menus to NeuralChroma's plain-English UI.",
        keywords: ["photoshop", "gimp", "migration", "rosetta", "terminology", "drawable", "gegl", "fuzzy select", "floating selection", "blend if", "camera raw"],
        paragraphs: [
          "NeuralChroma deliberately replaces opaque internal GIMP engineering jargon (like 'Drawable', 'Anchor Floating Selection', or 'GEGL Operation') with clear creative language while keeping 100% of GIMP's underlying precision intact."
        ],
        table: {
          headers: ["Classic GIMP Term", "Photoshop Term", "NeuralChroma Name & Location"],
          rows: [
            ["Drawable", "Layer / Mask Target", "Layer / Pixels or Layer / Mask (Breadcrumb in Properties)"],
            ["Fuzzy Select", "Magic Wand", "Magic Wand (W)"],
            ["Layer to Image Size", "Expand Canvas Bounds", "Expand Layer to Canvas (Properties + Auto-Expand default)"],
            ["Add Alpha Channel", "Unlock Background Transparency", "Enable Transparency (Layer Menu + 1-click Unstuck fix)"],
            ["GEGL Operation", "Smart Filter / Adjustment", "Live Non-Destructive Effect (Filter Menu & Properties Grid)"],
            ["Anchor Floating Selection", "Commit / New Layer", "Pasting creates a real Layer automatically — no floating traps"],
            ["Stroke Selection", "Edit → Stroke", "Outline Selection (Select Menu & Selection Bar)"],
            ["—", "Camera Raw Filter", "Camera RAW & Develop Studio (Filter Menu)"],
            ["—", "Content-Aware Fill (⇧⌫)", "Content-Aware Fill — Offline Rust PatchMatch (⇧⌫)"],
            ["—", "Blending Options → Blend If", "Channels, CMYK Prepress & Blend-If Studio (Filter Menu)"],
            ["—", "Generative Fill", "Inline Generative Fill via ANY MCP Server (⌘/)"]
          ]
        }
      },
      {
        id: "never-get-stuck-troubleshooting",
        title: "Never Get Stuck: Instant Troubleshooting Matrix",
        summary: "Why an action was blocked and how NeuralChroma's actionable canvas banners resolve it in a single click.",
        menuPath: "Help → Diagnostics & Engine Inventory…",
        keywords: ["troubleshooting", "stuck", "cannot paint", "locked", "selection", "alpha", "mask", "error", "diagnostics", "help"],
        paragraphs: [
          "Classic GIMP infamously needed an entire manual chapter called 'What to do if you are stuck' because operations failed silently. In NeuralChroma, every blocked edit surfaces an immediate glass Unstuck Banner directly on the canvas explaining the exact cause alongside a one-click fix button."
        ],
        table: {
          headers: ["Symptom / Situation", "Root Cause", "Instant Fix in NeuralChroma"],
          rows: [
            ["Brush strokes don't appear where you paint", "Active selection is elsewhere on canvas", "Click 'Deselect' on the canvas Unstuck Banner (or press ⌘D / click once)"],
            ["Cannot paint, move, or filter a layer", "Layer Content Lock or Group target active", "Click 'Unlock Layer' on the Unstuck Banner or select a child raster layer"],
            ["Eraser paints background color instead of transparency", "Layer lacks an alpha channel", "Click 'Enable Transparency' on the Unstuck Banner (Layer → Enable Transparency)"],
            ["Painting hides pixels instead of applying color", "Editing Layer Mask instead of Pixels", "Check Properties breadcrumb (`Mask · White reveals`); click layer thumbnail to switch back to Pixels"],
            ["Colors look duller than expected on screen", "CMYK Print Soft-Proofing is active", "Check Image → Color Mode & CMYK Profiles (or toggle Soft-Proofing off)"],
            ["A selection still limits painting but has no outline", "Selection edges are hidden", "Use View → Show / Hide Selection Edges (⇧⌘H) or click the indicator. Deselect to remove the selection."],
            ["Layers will not reorder", "The Layers list is filtered or a layer is locked", "Clear the filter and check the Position lock before dragging the selected rows."],
            ["A mask adjustment reopened at 100% and zero feather", "Direct painting changed the mask", "Undo the paint to recover the earlier controls or continue from the painted result."],
            ["A menu in the manual is missing", "An older build may be open", "Check the version in F1 Help. Chapter 20 covers the 1.7 tools. Use ⌘K to find a command by name."],
            ["A web slice disappeared after a crop", "The rectangle is outside the canvas", "Undo the crop or expand the canvas with the correct offset. Saving other slices retains hidden regions."],
            ["A Smart Object link is offline", "The source moved", "Relink from the package’s Links folder or embed the cached version for all instances."],
            ["MP4 export cannot start", "Missing local media or tools", "Check source paths, FFmpeg, ffprobe and the destination name. A previous export is never overwritten."],
            ["Exported JPEG didn't save layers", "JPEG is a flat raster format", "Use ⌘S (Save Project .xcf) or Export as Multi-Layer .PSD / .PSB (8/16/32-bit) to preserve layers, groups & masks"],
            ["External MCP server asks for authentication", "OAuth token expired or API key missing", "Open AI & MCP Studio → click Sign In (OAuth 2.1) or paste API key (enable Allow Private Network for LAN/Tailscale/Docker hosts)"],
            ["Viewport blinks black on Windows 10/11 + NVIDIA RTX", "GPU driver blur compositor conflict", "Open the Workspace popover (top bar) and enable GPU Safe Mode (Solid Panels)"],
            ["A long filter, AI job, or batch is taking too long", "Active host or worker operation in flight", "Click Cancel on the progress pill (host-only cancellations leave the engine running; Restart Engine preserves recovery checkpoints)"],
            ["Canvas edited while an async AI job was running", "Stale-work revision protection", "Choose Place as New Layer, Re-run on Latest, or Discard on the non-blocking AI Conflict Banner"],
            ["Want to report a bug or share GPU diagnostics", "In-App Bug Report Composer", "Open Help → Report a Bug… (or click Report… on any error toast) to open a pre-filled, privacy-redacted GitHub Issue"]
          ]
        }
      }
    ]
  }
];
