import React, { useEffect, useRef } from "react";
import { FolderOpen, PaintBrush, Sparkle } from "@phosphor-icons/react";
import type { LibraryBrush } from "../utils/brushLibrary";
import { ActiveTool } from "../canvas/TileCanvasController";

export type SymmetryMode =
  | "off"
  | "vertical"
  | "horizontal"
  | "quad"
  | "radial-6"
  | "radial-8"
  | "radial-12";

export type PressureCurveMode = "soft" | "linear" | "firm";

export interface BrushPresetSlot {
  id: string;
  label: string;
  tool: ActiveTool;
  size: number;
  hardness: number;
  opacity: number;
  abrTip?: LibraryBrush;
}

interface RadialPaletteHudProps {
  pos: { x: number; y: number } | null;
  brushColor: string;
  brushSize: number;
  brushOpacity: number;
  stabilizer: number;
  symmetry: SymmetryMode;
  wrapAround: boolean;
  pressureCurve: PressureCurveMode;
  activePresetId: string;
  abrTips: LibraryBrush[];
  onClose: () => void;
  onChangeColor: (hex: string) => void;
  onSelectPreset: (slot: BrushPresetSlot) => void;
  onChangeSize: (sz: number) => void;
  onChangeOpacity: (op: number) => void;
  onChangeStabilizer: (s: number) => void;
  onChangeSymmetry: (m: SymmetryMode) => void;
  onToggleWrapAround: () => void;
  onChangePressureCurve: (c: PressureCurveMode) => void;
  onLibrary: () => void;
}

export const BUILTIN_BRUSH_SLOTS: BrushPresetSlot[] = [
  { id: "soft-round", label: "Soft", tool: "brush", size: 36, hardness: 0.25, opacity: 0.85 },
  { id: "hard-ink", label: "Ink", tool: "brush", size: 12, hardness: 0.96, opacity: 1.0 },
  { id: "airbrush", label: "Air", tool: "brush", size: 72, hardness: 0.08, opacity: 0.35 },
  { id: "pencil", label: "Pencil", tool: "pencil", size: 6, hardness: 1.0, opacity: 0.95 },
  { id: "smudge", label: "Blend", tool: "smudge", size: 42, hardness: 0.4, opacity: 0.7 },
  { id: "eraser", label: "Erase", tool: "eraser", size: 32, hardness: 0.65, opacity: 1.0 },
  { id: "dodge", label: "Light", tool: "dodge", size: 48, hardness: 0.25, opacity: 0.5 },
  { id: "burn", label: "Shade", tool: "burn", size: 48, hardness: 0.25, opacity: 0.5 },
];

const QUICK_HUES = [
  "#FFFFFF", "#E2E8F0", "#64748B", "#0F172A",
  "#EF4444", "#F97316", "#FACC15", "#22C55E",
  "#06B6D4", "#3B82F6", "#8B5CF6", "#EC4899",
];

export const RadialPaletteHud: React.FC<RadialPaletteHudProps> = ({
  pos,
  brushColor,
  brushSize,
  brushOpacity,
  stabilizer,
  symmetry,
  wrapAround,
  pressureCurve,
  activePresetId,
  abrTips,
  onClose,
  onChangeColor,
  onSelectPreset,
  onChangeSize,
  onChangeOpacity,
  onChangeStabilizer,
  onChangeSymmetry,
  onToggleWrapAround,
  onChangePressureCurve,
  onLibrary,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!pos) return;
    const onPointerDownCapture = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDownCapture, true);
    window.addEventListener("keydown", onKeyCapture, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDownCapture, true);
      window.removeEventListener("keydown", onKeyCapture, true);
    };
  }, [pos, onClose]);

  if (!pos) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const W = 310;
  const H = 376;
  const left = Math.max(12, Math.min(pos.x - W * 0.5, vw - W - 12));
  const top = Math.max(12, Math.min(pos.y - H * 0.42, vh - H - 12));

  const currentTip = abrTips.find((tip) => tip.id === activePresetId);
  const quickTips = currentTip ? [currentTip, ...abrTips.filter((tip) => tip !== currentTip)] : abrTips;
  const ringSlots: BrushPresetSlot[] = [
    ...BUILTIN_BRUSH_SLOTS.slice(0, Math.max(4, 8 - Math.min(4, abrTips.length))),
    ...quickTips.slice(0, 4).map((tip) => ({
      id: tip.id,
      label: tip.name.slice(0, 6),
      tool: "brush" as ActiveTool,
      size: tip.diameter,
      hardness: tip.sampled ? 1 : tip.hardness / 100,
      opacity: tip.opacity,
      abrTip: tip,
    })),
  ];

  return (
    <div
      ref={ref}
      className="radial-palette-hud glass-island"
      style={{ left, top, width: W }}
      role="dialog"
      aria-label="Krita Radial Brush & Painting Palette"
    >
      {/* Circular Brush + Color Wheel Ring */}
      <div className="radial-ring-stage">
        {ringSlots.map((slot, idx) => {
          const ang = (idx / ringSlots.length) * Math.PI * 2 - Math.PI / 2;
          const rx = 98;
          const ry = 92;
          const x = 142 + Math.cos(ang) * rx;
          const y = 112 + Math.sin(ang) * ry;
          const isAct = activePresetId === slot.id;
          return (
            <button
              key={slot.id}
              type="button"
              className={`radial-brush-node ${isAct ? "is-active" : ""}`}
              style={{ left: x, top: y }}
              title={`${slot.label} (${slot.size}px)`}
              onClick={() => onSelectPreset(slot)}
            >
              {slot.abrTip ? (
                <img src={slot.abrTip.dataUrl} alt="" style={{ width: 20, height: 20, objectFit: "contain" }} />
              ) : (
                <PaintBrush size={13} aria-hidden="true" />
              )}
              <span>{slot.label}</span>
            </button>
          );
        })}

        {/* Center Color Core */}
        <div className="radial-center-core">
          <input
            type="color"
            value={brushColor}
            aria-label="Pick radial palette brush color"
            onChange={(e) => onChangeColor(e.target.value)}
            className="radial-color-well"
          />
          <div className="radial-swatch-grid">
            {QUICK_HUES.map((hex) => (
              <button
                key={hex}
                type="button"
                className="radial-mini-swatch"
                style={{ background: hex }}
                aria-label={`Select color ${hex}`}
                onClick={() => onChangeColor(hex)}
              />
            ))}
          </div>
        </div>
      </div>

      {/* Pro Painting Engine Controls: Stabilizer, Symmetry, Wrap-Around, Curve, .ABR */}
      <div className="radial-controls">
        <div className="radial-sliders-row">
          <label>
            <span>Size {brushSize}px</span>
            <input type="range" min={1} max={1000} value={brushSize} onChange={(e) => onChangeSize(Number(e.target.value))} />
          </label>
          <label>
            <span>Flow {Math.round(brushOpacity * 100)}%</span>
            <input type="range" min={0.05} max={1} step={0.05} value={brushOpacity} onChange={(e) => onChangeOpacity(Number(e.target.value))} />
          </label>
        </div>

        <div className="radial-sliders-row">
          <label>
            <span>Stabilizer {Math.round(stabilizer * 100)}%</span>
            <input type="range" min={0} max={0.9} step={0.05} value={stabilizer} onChange={(e) => onChangeStabilizer(Number(e.target.value))} />
          </label>
          <label>
            <span>Pen Curve</span>
            <select
              className="select-input"
              style={{ height: 24, fontSize: 11 }}
              value={pressureCurve}
              onChange={(e) => onChangePressureCurve(e.target.value as PressureCurveMode)}
            >
              <option value="soft">Soft</option>
              <option value="linear">Linear</option>
              <option value="firm">Firm</option>
            </select>
          </label>
        </div>

        <div style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}>
          <select
            className="select-input"
            aria-label="Symmetry Painting Mode"
            style={{ height: 26, fontSize: 11, flex: 1 }}
            value={symmetry}
            onChange={(e) => onChangeSymmetry(e.target.value as SymmetryMode)}
          >
            <option value="off">Symmetry: Off</option>
            <option value="vertical">Vertical Mirror (|)</option>
            <option value="horizontal">Horizontal Mirror (—)</option>
            <option value="quad">Quad 4-Way (+)</option>
            <option value="radial-6">Mandala 6-Axis</option>
            <option value="radial-8">Mandala 8-Axis</option>
            <option value="radial-12">Kaleidoscope 12-Axis</option>
          </select>
          <button
            type="button"
            className={`btn btn-xs ${wrapAround ? "btn-primary" : "btn-secondary"}`}
            title="Seamless 3×3 Wrap-Around Texture Tiling"
            onClick={onToggleWrapAround}
          >
            <Sparkle size={12} aria-hidden="true" /> Wrap 3×3
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            title="Browse and import Photoshop brushes"
            onClick={onLibrary}
          >
            <FolderOpen size={12} aria-hidden="true" /> Library
          </button>
        </div>
      </div>
    </div>
  );
};
