import React from "react";
import { ActiveTool } from "../canvas/TileCanvasController";

export interface ToolGuideMeta {
  name: string;
  shortcut: string;
  summary: string;
  hint: string;
  groupAccent: "select" | "shape" | "paint" | "vector" | "view";
}

export const TOOL_GUIDES: Record<ActiveTool, ToolGuideMeta> = {
  move: {
    name: "Select & Transform",
    shortcut: "V",
    summary: "Click to select layers, drag to move with smart guides, or pull handles to resize.",
    hint: "⌥+Drag duplicates layer · ⌥-Hover measures · ⇧ constrains axis",
    groupAccent: "select",
  },
  shape: {
    name: "Shapes & Arrows",
    shortcut: "U",
    summary: "Draw crisp rectangles, rounded boxes, ellipses, lines, and arrows in one drag.",
    hint: "⇧ constrains square, circle, or 45° angle",
    groupAccent: "shape",
  },
  crop: {
    name: "Crop Canvas",
    shortcut: "C",
    summary: "Drag corner L-brackets to frame your shot non-destructively or trim pixels.",
    hint: "Enter commits · Esc cancels",
    groupAccent: "select",
  },
  "rect-select": {
    name: "Rectangle Marquee",
    shortcut: "M",
    summary: "Select a rectangular area. Drag inside to nudge outline (⌘+Drag moves pixels).",
    hint: "⇧ Add (or Square) · ⌥ Subtract (or Center) · Space repositions · ⇧M cycles",
    groupAccent: "select",
  },
  "ellipse-select": {
    name: "Elliptical Marquee",
    shortcut: "⇧M",
    summary: "Select an oval or circle with smooth anti-aliased edges. Drag inside to move outline.",
    hint: "⇧ Add (or Circle) · ⌥ Subtract (or Center) · Space repositions · ⌘D deselects",
    groupAccent: "select",
  },
  lasso: {
    name: "Freehand Lasso",
    shortcut: "L",
    summary: "Trace organic freehand selections directly around subjects and silhouettes.",
    hint: "⇧ Add · ⌥ Subtract · ⇧L cycles Polygonal Lasso",
    groupAccent: "select",
  },
  "poly-lasso": {
    name: "Polygonal Lasso",
    shortcut: "⇧L",
    summary: "Click straight-edged vertices around architectural or crisp subjects.",
    hint: "Double-click, click start node, or Enter to close · ⌫ removes point",
    groupAccent: "select",
  },
  "magnetic-lasso": {
    name: "Magnetic Lasso", shortcut: "⇧L",
    summary: "Drag around an object to snap the selection to nearby edges.",
    hint: "Adjust the search width in the tool options", groupAccent: "select",
  },
  patch: {
    name: "Patch Tool", shortcut: "",
    summary: "Drag a selected defect over clean texture to repair it.",
    hint: "Trace an area first if nothing is selected", groupAccent: "paint",
  },
  "content-move": {
    name: "Content-Aware Move", shortcut: "",
    summary: "Move the selected subject and repair the hole.",
    hint: "Keep the subject inside the layer", groupAccent: "paint",
  },
  "history-brush": {
    name: "History Brush", shortcut: "Y",
    summary: "Paint from a named snapshot onto the active layer.",
    hint: "[ ] Brush size · Choose a source in History", groupAccent: "paint",
  },
  "quick-select": {
    name: "Quick Selection", shortcut: "⇧W",
    summary: "Brush over a region to grow a selection along its edges.",
    hint: "⇧ Add · ⌥ Subtract · [ ] Brush size", groupAccent: "select",
  },
  "object-select": {
    name: "Object Selection", shortcut: "⇧W",
    summary: "Click a detected object or drag a box around a subject.",
    hint: "⇧ Add · ⌥ Subtract · Drag for a tighter search", groupAccent: "select",
  },
  "refine-edge": {
    name: "Refine Edge Brush", shortcut: "",
    summary: "Brush across a selection edge to recover fine details.",
    hint: "[ ] Brush size · Adjust the sampling radius in tool options", groupAccent: "select",
  },
  wand: {
    name: "Magic Wand",
    shortcut: "W",
    summary: "Click a color region to select similar connected pixels automatically.",
    hint: "⇧ Add · ⌥ Subtract · Adjust Tolerance in bottom HUD",
    groupAccent: "select",
  },
  bucket: {
    name: "Paint Bucket",
    shortcut: "G",
    summary: "Fill connected pixels of similar color with your foreground swatch.",
    hint: "Hold ⌥ for Quick Eyedropper · ⇧G switches to Gradient",
    groupAccent: "paint",
  },
  gradient: {
    name: "Gradient Fill",
    shortcut: "⇧G",
    summary: "Drag across canvas or selection for smooth Linear, Radial, or Conical blends.",
    hint: "Hold ⇧ for 45° snap · Hold ⌥ for Quick Eyedropper",
    groupAccent: "paint",
  },
  dodge: {
    name: "Dodge (Lighten)",
    shortcut: "O",
    summary: "Selectively brighten shadows, midtones, or highlights with a soft brush.",
    hint: "Hold ⌥ for Burn · ⇧O cycles Burn · [ / ] resize",
    groupAccent: "paint",
  },
  burn: {
    name: "Burn (Darken)",
    shortcut: "⇧O",
    summary: "Selectively deepen shadows, midtones, or highlights like darkroom printing.",
    hint: "Hold ⌥ for Dodge · ⇧O cycles Dodge · [ / ] resize",
    groupAccent: "paint",
  },
  smudge: {
    name: "Smudge Brush",
    shortcut: "R",
    summary: "Blend and push wet paint smoothly across edges and gradients.",
    hint: "[ / ] resize · Adjust Rate & Hardness in bottom HUD",
    groupAccent: "paint",
  },
  brush: {
    name: "Paintbrush",
    shortcut: "B",
    summary: "Smooth pressure-sensitive strokes with soft or crisp edges.",
    hint: "[ / ] resize · Hold ⌥ for Quick Eyedropper",
    groupAccent: "paint",
  },
  eraser: {
    name: "Eraser",
    shortcut: "E",
    summary: "Erase pixels cleanly to transparency (auto-prompts if layer is opaque).",
    hint: "[ / ] resize · X swaps FG/BG",
    groupAccent: "paint",
  },
  pencil: {
    name: "Pencil",
    shortcut: "P",
    summary: "Hard pixel-aligned drawing with zero anti-aliasing blur.",
    hint: "Hold ⌥ for Quick Eyedropper · Crisp pixel edges & masks",
    groupAccent: "paint",
  },
  clone: {
    name: "Clone Stamp",
    shortcut: "S",
    summary: "Copy exact pixel texture from another area of the layer.",
    hint: "⌥+Click sets source point first",
    groupAccent: "paint",
  },
  heal: {
    name: "Healing Brush",
    shortcut: "J",
    summary: "Blend sampled texture seamlessly to remove blemishes and dust.",
    hint: "⌥+Click sets source point first",
    groupAccent: "paint",
  },
  pen: {
    name: "Vector Pen",
    shortcut: "N",
    summary: "Click for sharp corners or click-drag to pull smooth cubic Bezier curve handles.",
    hint: "Click start node or Enter closes · ⌥ breaks handles · ⌫ removes last point",
    groupAccent: "vector",
  },
  text: {
    name: "Live Typography",
    shortcut: "T",
    summary: "Click canvas to place editable type, or click existing text to edit directly on canvas.",
    hint: "⌘Enter applies · Esc cancels · Double-click text with V or T",
    groupAccent: "vector",
  },
  eyedropper: {
    name: "Color Sampler",
    shortcut: "I",
    summary: "Sample exact color-managed pixels from the merged image or active layer.",
    hint: "Excludes backdrops and canvas guides",
    groupAccent: "vector",
  },
  hand: {
    name: "Pan Canvas",
    shortcut: "H",
    summary: "Drag to glide smoothly across large high-DPI artwork.",
    hint: "Hold Space from any tool to pan · Double-click Hand to Fit",
    groupAccent: "view",
  },
  zoom: {
    name: "Zoom View",
    shortcut: "Z",
    summary: "Click to zoom in, ⌥+Click to zoom out, or drag left/right for Scrubby Zoom.",
    hint: "⌘+ / ⌘− · ⌥+Scroll · Double-click Zoom for 100%",
    groupAccent: "view",
  },
};

function renderMiniDemo(tool: ActiveTool): React.ReactNode {
  switch (tool) {
    case "move":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="14" y="8" width="46" height="22" rx="3" fill="rgba(94,163,255,0.18)" stroke="#5EA3FF" strokeWidth="1.2" />
          {[
            [14, 8], [60, 8], [14, 30], [60, 30],
            [37, 8], [37, 30], [14, 19], [60, 19],
          ].map(([cx, cy], i) => (
            <rect key={i} x={cx - 2.2} y={cy - 2.2} width="4.4" height="4.4" rx="1" fill="currentColor" stroke="#2E7CF6" strokeWidth="1" />
          ))}
          <line x1="68" y1="19" x2="80" y2="19" stroke="#5EA3FF" strokeWidth="1.3" strokeDasharray="2 2" />
          <polygon points="81,19 76,16 76,22" fill="#5EA3FF" />
        </svg>
      );
    case "shape":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="8" y="8" width="24" height="22" rx="6" fill="rgba(94,163,255,0.35)" stroke="#5EA3FF" strokeWidth="1.3" />
          <circle cx="48" cy="19" r="10" fill="rgba(240,100,73,0.3)" stroke="#F06449" strokeWidth="1.3" />
          <line x1="64" y1="28" x2="80" y2="10" stroke="#22C55E" strokeWidth="2" strokeLinecap="round" />
          <polygon points="81,9 74,11 78,16" fill="#22C55E" />
        </svg>
      );
    case "crop":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="18" y="6" width="52" height="26" fill="rgba(94,163,255,0.08)" stroke="currentColor" strokeOpacity="0.28" strokeWidth="1" />
          <line x1="35" y1="6" x2="35" y2="32" stroke="currentColor" strokeOpacity="0.22" />
          <line x1="53" y1="6" x2="53" y2="32" stroke="currentColor" strokeOpacity="0.22" />
          <path d="M18 13 V6 H25 M63 6 H70 V13 M18 25 V32 H25 M63 32 H70 V25" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="square" />
        </svg>
      );
    case "rect-select":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="16" y="7" width="38" height="24" fill="rgba(94,163,255,0.16)" stroke="currentColor" strokeWidth="1.3" strokeDasharray="3 3" />
          <path d="M58 19 H74 M70 15 L75 19 L70 23" fill="none" stroke="#22C55E" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      );
    case "ellipse-select":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <ellipse cx="44" cy="19" rx="24" ry="12" fill="rgba(94,163,255,0.18)" stroke="currentColor" strokeWidth="1.3" strokeDasharray="3.2 2.5" />
          <circle cx="44" cy="19" r="2" fill="#5EA3FF" />
        </svg>
      );
    case "magnetic-lasso":
    case "lasso":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <path
            d="M22 25 C 12 12, 34 5, 50 11 C 68 17, 72 28, 52 31 C 36 33, 28 31, 22 25 Z"
            fill="rgba(94,163,255,0.18)"
            stroke="currentColor"
            strokeWidth="1.3"
            strokeDasharray="3.5 2.5"
          />
          <circle cx="22" cy="25" r="2.6" fill="#5EA3FF" stroke="currentColor" strokeWidth="1" />
        </svg>
      );
    case "poly-lasso":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <polygon points="18,28 30,8 58,10 70,26 42,31" fill="rgba(94,163,255,0.16)" stroke="currentColor" strokeWidth="1.3" strokeDasharray="3 2.5" />
          {[[18, 28], [30, 8], [58, 10], [70, 26], [42, 31]].map(([cx, cy], i) => (
            <circle key={i} cx={cx} cy={cy} r="2.2" fill={i === 0 ? "#22C55E" : "#5EA3FF"} stroke="currentColor" strokeWidth="0.9" />
          ))}
        </svg>
      );
    case "quick-select":
    case "object-select":
    case "refine-edge":
    case "wand":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <path d="M14 26 C 20 8, 42 8, 48 22 C 52 30, 32 34, 14 26 Z" fill="rgba(94,163,255,0.24)" stroke="#5EA3FF" strokeWidth="1.2" strokeDasharray="3 2" />
          <line x1="56" y1="28" x2="72" y2="12" stroke="#F59E0B" strokeWidth="2.2" strokeLinecap="round" />
          <circle cx="72" cy="12" r="2.5" fill="currentColor" />
        </svg>
      );
    case "bucket":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="14" y="7" width="44" height="24" rx="4" fill="rgba(94,163,255,0.34)" stroke="#5EA3FF" strokeWidth="1.3" />
          <path d="M64 10 L74 20 L66 28 L56 18 Z" fill="currentColor" fillOpacity="0.8" />
          <path d="M54 22 C 51 26, 51 30, 54 30 C 57 30, 57 26, 54 22 Z" fill="#5EA3FF" />
        </svg>
      );
    case "gradient":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <defs>
            <linearGradient id="tipGradDemo" x1="0" y1="0" x2="1" y2="0">
              <stop offset="0%" stopColor="#3B82F6" />
              <stop offset="100%" stopColor="#EC4899" stopOpacity="0.25" />
            </linearGradient>
          </defs>
          <rect x="12" y="7" width="64" height="24" rx="4" fill="url(#tipGradDemo)" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1" />
          <line x1="20" y1="19" x2="68" y2="19" stroke="currentColor" strokeWidth="1.4" />
          <circle cx="20" cy="19" r="3" fill="#3B82F6" stroke="currentColor" strokeWidth="1.2" />
          <circle cx="68" cy="19" r="3" fill="#EC4899" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case "dodge":
    case "burn":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="14" y="8" width="60" height="22" rx="4" fill="currentColor" fillOpacity="0.14" stroke="currentColor" strokeOpacity="0.24" />
          <circle cx="44" cy="19" r="9" fill={tool === "dodge" ? "rgba(255,255,255,0.55)" : "rgba(15,23,42,0.72)"} stroke={tool === "dodge" ? "#FACC15" : "#F97316"} strokeWidth="1.4" />
          <path d={tool === "dodge" ? "M44 15v8M40 19h8" : "M40 19h8"} stroke={tool === "dodge" ? "#0B0F17" : "#FFF"} strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "smudge":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <path d="M16 24 C 30 12, 46 28, 70 15" fill="none" stroke="#8B5CF6" strokeWidth="7" strokeLinecap="round" strokeOpacity="0.38" />
          <path d="M16 24 C 30 12, 46 28, 70 15" fill="none" stroke="#38BDF8" strokeWidth="2.5" strokeLinecap="round" strokeDasharray="4 2" />
          <circle cx="70" cy="15" r="4" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case "clone":
    case "patch":
    case "content-move":
    case "heal":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <circle cx="24" cy="19" r="7" fill="none" stroke="#F59E0B" strokeWidth="1.4" />
          <path d="M24 14v10M19 19h10" stroke="#F59E0B" strokeWidth="1.2" />
          <path d="M35 19 H53" stroke="currentColor" strokeOpacity="0.55" strokeWidth="1.2" strokeDasharray="2.5 2.5" />
          <circle cx="64" cy="19" r="7" fill={tool === "heal" ? "rgba(34,197,94,0.22)" : "rgba(94,163,255,0.22)"} stroke={tool === "heal" ? "#22C55E" : "#5EA3FF"} strokeWidth="1.4" />
        </svg>
      );
    case "pen":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <path d="M14 28 C 28 6, 56 6, 74 26" fill="none" stroke="#5EA3FF" strokeWidth="1.8" />
          <line x1="22" y1="10" x2="64" y2="10" stroke="#F59E0B" strokeWidth="1.1" />
          <circle cx="22" cy="10" r="2" fill="#F59E0B" />
          <circle cx="64" cy="10" r="2" fill="#F59E0B" />
          <rect x="41" y="7.5" width="5" height="5" fill="#FFF" stroke="#2E7CF6" strokeWidth="1.2" />
          <circle cx="14" cy="28" r="2.2" fill="#5EA3FF" />
          <circle cx="74" cy="26" r="2.2" fill="#5EA3FF" />
        </svg>
      );
    case "eyedropper":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <circle cx="44" cy="19" r="12" fill="none" stroke="currentColor" strokeWidth="2.4" strokeOpacity="0.8" />
          <path d="M34 19 A 10 10 0 0 1 54 19 Z" fill="#3B82F6" />
          <path d="M54 19 A 10 10 0 0 1 34 19 Z" fill="#EC4899" />
          <circle cx="44" cy="19" r="2.2" fill="#FFF" stroke="#000" strokeWidth="0.9" />
        </svg>
      );
    case "hand":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="26" y="8" width="36" height="22" rx="3" fill="rgba(94,163,255,0.16)" stroke="#5EA3FF" strokeWidth="1.2" />
          <path d="M44 12v14M37 19h14M44 11l-2.5 3h5zM44 27l-2.5-3h5zM36 19l3-2.5v5zM52 19l-3-2.5v5z" fill="currentColor" stroke="currentColor" strokeWidth="1" />
        </svg>
      );
    case "zoom":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <circle cx="40" cy="17" r="9" fill="rgba(94,163,255,0.16)" stroke="currentColor" strokeWidth="1.8" />
          <line x1="47" y1="24" x2="56" y2="32" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
          <path d="M40 13.5v7M36.5 17h7" stroke="#5EA3FF" strokeWidth="1.6" strokeLinecap="round" />
        </svg>
      );
    case "history-brush":
    case "brush":
    case "pencil":
    case "eraser":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <path
            d="M12 27 C 28 8, 52 30, 74 12"
            fill="none"
            stroke={tool === "eraser" ? "#F87171" : "#5EA3FF"}
            strokeWidth={tool === "pencil" ? "2.4" : "5.5"}
            strokeLinecap="round"
            strokeOpacity={tool === "eraser" ? "0.7" : "0.9"}
          />
          <circle cx="74" cy="12" r="5" fill="none" stroke="currentColor" strokeWidth="1.2" />
        </svg>
      );
    case "text":
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <rect x="12" y="7" width="64" height="24" rx="3" fill="none" stroke="rgba(94,163,255,0.5)" strokeDasharray="3 2" />
          <text x="44" y="25" textAnchor="middle" fill="currentColor" fontSize="16" fontWeight="600" fontFamily="-apple-system, sans-serif">
            Aa
          </text>
        </svg>
      );
    default:
      return (
        <svg viewBox="0 0 88 38" className="tool-tip-svg" aria-hidden="true">
          <circle cx="44" cy="19" r="11" fill="rgba(94,163,255,0.18)" stroke="#5EA3FF" strokeWidth="1.3" />
          <circle cx="44" cy="19" r="2.5" fill="currentColor" />
        </svg>
      );
  }
}

interface ToolDockTooltipProps {
  tool: ActiveTool | null;
  overrides?:Record<string,string>;
  topPx: number;
}

export const ToolDockTooltip: React.FC<ToolDockTooltipProps> = ({ tool, topPx, overrides }) => {
  if (!tool) return null;
  const meta = TOOL_GUIDES[tool];
  const id="tool."+tool.replace(/-([a-z])/g,(_,letter:string)=>letter.toUpperCase());
  const shortcut=overrides?.[id]??meta.shortcut;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  return (
    <div
      className="tool-rich-tooltip"
      role="tooltip"
      style={{ top: Math.max(66, Math.min(vh - 210, topPx)) }}
    >
      <div className="tool-tip-head">
        <span className="tool-tip-name">{meta.name}</span>
        {shortcut&&<kbd className="kbd-chip">{shortcut}</kbd>}
      </div>
      <div className="tool-tip-demo">{renderMiniDemo(tool)}</div>
      <p className="tool-tip-summary">{meta.summary}</p>
      <div className="tool-tip-hint">{meta.hint}</div>
    </div>
  );
};
