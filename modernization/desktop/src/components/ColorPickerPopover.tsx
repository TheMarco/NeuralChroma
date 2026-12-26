import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowsLeftRight,
  Check,
  Copy,
  Eyedropper,
  Plus,
  Sparkle,
  Trash,
  X,
} from "@phosphor-icons/react";
import { open as openDialog, save as saveDialog } from "@tauri-apps/plugin-dialog";
import { PALETTE_LIBRARIES, SAVED_STORAGE_KEY, loadSavedSwatches, type PaletteKey } from "../utils/colorPalettes";
import { StudioSlider } from "./StudioSlider";
import { exportAdobeSwatches, importAdobeSwatches } from "../protocol";
import {
  HarmonyMode,
  clamp,
  cmykToRgb,
  computeHarmonies,
  contrastRatio,
  hexToRgb,
  hslToRgb,
  hsvToRgb,
  oklchToRgb,
  rgbToCmyk,
  rgbToHex,
  rgbToHsl,
  rgbToHsv,
  rgbToOklch,
} from "../utils/colorMath";

interface ColorPickerPopoverProps {
  open: boolean;
  color: string;
  secondaryColor: string;
  isMaskTarget: boolean;
  recentColors: string[];
  triggerRef?: React.RefObject<HTMLElement | null>;
  onPreview?: (hex: string) => void;
  onChange: (hex: string) => void;
  onSwap: () => void;
  onResetBW: () => void;
  onActivateEyedropper: () => void;
  onClose: () => void;
}

type PickerTab = "wheel" | "box" | "sliders";
type SliderSpace = "hsb" | "rgb" | "hsl" | "oklch" | "cmyk";

export const ColorPickerPopover: React.FC<ColorPickerPopoverProps> = ({
  open,
  color,
  secondaryColor,
  isMaskTarget,
  recentColors,
  triggerRef,
  onPreview,
  onChange,
  onSwap,
  onResetBW,
  onActivateEyedropper,
  onClose,
}) => {
  const [tab, setTab] = useState<PickerTab>("wheel");
  const [sliderSpace, setSliderSpace] = useState<SliderSpace>("oklch");
  const [harmonyMode, setHarmonyMode] = useState<HarmonyMode>("analogous");
  const [paletteKey, setPaletteKey] = useState<PaletteKey>("cinema");
  const [savedSwatches, setSavedSwatches] = useState<string[]>(loadSavedSwatches);
  const [swatchNote, setSwatchNote] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setSavedSwatches(loadSavedSwatches());
    }
  }, [open]);

  const handleImportSwatchFile = async () => {
    try {
      const picked = await openDialog({
        multiple: false,
        filters: [{ name: "Adobe / GIMP Swatches (.aco, .ase, .gpl)", extensions: ["aco", "ase", "gpl"] }],
      });
      if (!picked || Array.isArray(picked)) return;
      const pal = await importAdobeSwatches(picked);
      const merged = Array.from(
        new Set([...pal.swatches.map((s) => s.hex.toLowerCase()), ...savedSwatches])
      ).slice(0, 64);
      setSavedSwatches(merged);
      try {
        localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(merged));
      } catch {
        // ignore storage quota
      }
      setPaletteKey("saved");
      setSwatchNote(`Imported ${pal.swatches.length} (${pal.format.toUpperCase()})`);
    } catch (e) {
      setSwatchNote(String(e));
    }
  };

  const handleExportSwatchFile = async () => {
    try {
      const dest = await saveDialog({
        defaultPath: "NeuralChroma-Swatches.ase",
        filters: [
          { name: "Adobe Swatch Exchange (.ase)", extensions: ["ase"] },
          { name: "Photoshop Swatches (.aco)", extensions: ["aco"] },
          { name: "GIMP Palette (.gpl)", extensions: ["gpl"] },
        ],
      });
      if (!dest) return;
      const ext = dest.split(".").pop()?.toLowerCase();
      const format = ext === "aco" ? "aco" : ext === "gpl" ? "gpl" : "ase";
      const colors = paletteKey === "saved" ? savedSwatches : PALETTE_LIBRARIES[paletteKey].colors;
      await exportAdobeSwatches({
        destPath: dest,
        name: `NeuralChroma ${paletteKey}`,
        format,
        swatches: colors.map((hex, i) => ({
          name: `Swatch ${i + 1} (${hex.toUpperCase()})`,
          hex,
          space: "RGB",
        })),
      });
      setSwatchNote(`Exported .${format}`);
    } catch (e) {
      setSwatchNote(String(e));
    }
  };
  const [originalColor, setOriginalColor] = useState(color);
  const [copiedHex, setCopiedHex] = useState(false);

  const [rgb, setRgb] = useState<[number, number, number]>(() => hexToRgb(color));
  const [hsv, setHsv] = useState<[number, number, number]>(() =>
    rgbToHsv(...hexToRgb(color))
  );
  const [hexDraft, setHexDraft] = useState(color);
  const hexFocusedRef = useRef(false);
  const lastHexRef = useRef(color);
  const oklchMemoRef = useRef<[number, number, number]>(rgbToOklch(...hexToRgb(color)));
  const hslHueMemoRef = useRef<number>(rgbToHsl(...hexToRgb(color))[0]);
  const cmykMemoRef = useRef<[number, number, number, number]>(rgbToCmyk(...hexToRgb(color)));
  const draggingChromaRef = useRef<number | null>(null);

  const panelRef = useRef<HTMLDivElement | null>(null);
  const svRef = useRef<HTMLDivElement | null>(null);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const draggingSv = useRef(false);
  const draggingWheel = useRef(false);

  const sanitizeForTarget = useCallback(
    (r: number, g: number, b: number): [number, number, number] => {
      if (!isMaskTarget) {
        return [
          clamp(Math.round(r), 0, 255),
          clamp(Math.round(g), 0, 255),
          clamp(Math.round(b), 0, 255),
        ];
      }
      const luma = clamp(Math.round(0.299 * r + 0.587 * g + 0.114 * b), 0, 255);
      return [luma, luma, luma];
    },
    [isMaskTarget]
  );

  const emitColor = useCallback(
    (hex: string, commit: boolean) => {
      const clean = isMaskTarget
        ? rgbToHex(...sanitizeForTarget(...hexToRgb(hex)))
        : hex.toLowerCase();
      lastHexRef.current = clean;
      if (commit || !onPreview) {
        onChange(clean);
      } else {
        onPreview(clean);
      }
    },
    [isMaskTarget, onChange, onPreview, sanitizeForTarget]
  );

  useEffect(() => {
    if (open) {
      setOriginalColor(color);
      setCopiedHex(false);
    }
    // Capture initial color only when opening the popover
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  useEffect(() => {
    const nextRgb = hexToRgb(color);
    setRgb(nextRgb);
    lastHexRef.current = color.toLowerCase();
    if (!hexFocusedRef.current) {
      setHexDraft(color.toLowerCase());
    }
    setHsv((prev) => {
      const [h, s, v] = rgbToHsv(nextRgb[0], nextRgb[1], nextRgb[2]);
      return [s < 0.005 || v < 0.005 ? prev[0] : h, s, v];
    });
    const nextOk = rgbToOklch(nextRgb[0], nextRgb[1], nextRgb[2]);
    oklchMemoRef.current = [
      nextOk[0],
      nextOk[1] < 0.002 && (nextOk[0] < 0.02 || nextOk[0] > 0.98)
        ? oklchMemoRef.current[1]
        : nextOk[1],
      nextOk[1] < 0.004 ? oklchMemoRef.current[2] : nextOk[2],
    ];
    const nextHsl = rgbToHsl(nextRgb[0], nextRgb[1], nextRgb[2]);
    if (nextHsl[1] >= 0.005) hslHueMemoRef.current = nextHsl[0];
    const nextCmyk = rgbToCmyk(nextRgb[0], nextRgb[1], nextRgb[2]);
    if (nextCmyk[3] < 99) {
      cmykMemoRef.current = nextCmyk;
    } else {
      cmykMemoRef.current = [
        cmykMemoRef.current[0],
        cmykMemoRef.current[1],
        cmykMemoRef.current[2],
        nextCmyk[3],
      ];
    }
  }, [color]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onOutside = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (panelRef.current?.contains(target)) return;
      if (triggerRef?.current?.contains(target)) return;
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    window.addEventListener("pointerdown", onOutside, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      window.removeEventListener("pointerdown", onOutside, true);
    };
  }, [open, onClose, triggerRef]);

  const applyHsv = useCallback(
    (h: number, s: number, v: number, commit = false) => {
      const nh = ((h % 360) + 360) % 360;
      const ns = isMaskTarget ? 0 : clamp(s, 0, 1);
      const nv = clamp(v, 0, 1);
      setHsv([nh, ns, nv]);
      const nextRgb = sanitizeForTarget(...hsvToRgb(nh, ns, nv));
      setRgb(nextRgb);
      const hex = rgbToHex(...nextRgb);
      if (!hexFocusedRef.current) setHexDraft(hex);
      emitColor(hex, commit);
    },
    [emitColor, isMaskTarget, sanitizeForTarget]
  );

  const applyRgb = useCallback(
    (r: number, g: number, b: number, commit = false) => {
      const nextRgb = sanitizeForTarget(r, g, b);
      setRgb(nextRgb);
      const hex = rgbToHex(...nextRgb);
      if (!hexFocusedRef.current) setHexDraft(hex);
      emitColor(hex, commit);
    },
    [emitColor, sanitizeForTarget]
  );

  const updateSvFromPointer = useCallback(
    (clientX: number, clientY: number, commit = false) => {
      const rect = svRef.current?.getBoundingClientRect();
      if (!rect || rect.width <= 0 || rect.height <= 0) return;
      const s = clamp((clientX - rect.left) / rect.width, 0, 1);
      const v = clamp(1 - (clientY - rect.top) / rect.height, 0, 1);
      applyHsv(hsv[0], s, v, commit);
    },
    [applyHsv, hsv]
  );

  const updateWheelFromPointer = useCallback(
    (clientX: number, clientY: number, commit = false) => {
      const rect = wheelRef.current?.getBoundingClientRect();
      if (!rect) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      // 0° at top (12 o'clock) matching CSS conic-gradient(from 0deg, red, yellow, ...)
      const rad = Math.atan2(clientY - cy, clientX - cx);
      let deg = (rad * 180) / Math.PI + 90;
      if (deg < 0) deg += 360;
      applyHsv(deg, hsv[1], hsv[2], commit);
    },
    [applyHsv, hsv]
  );

  const saveCurrentSwatch = useCallback(() => {
    const clean = color.toLowerCase();
    setSavedSwatches((prev) => {
      const next = [clean, ...prev.filter((c) => c !== clean)].slice(0, 64);
      try {
        localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore storage quota errors
      }
      return next;
    });
    setPaletteKey("saved");
  }, [color]);

  const removeSavedSwatch = useCallback((hex: string) => {
    setSavedSwatches((prev) => {
      const next = prev.filter((c) => c !== hex);
      try {
        localStorage.setItem(SAVED_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
  }, []);

  const hsl = useMemo(() => {
    const raw = rgbToHsl(rgb[0], rgb[1], rgb[2]);
    return [raw[1] < 0.005 ? hslHueMemoRef.current : raw[0], raw[1], raw[2]] as [
      number,
      number,
      number,
    ];
  }, [rgb]);
  const oklch = useMemo(() => {
    const raw = rgbToOklch(rgb[0], rgb[1], rgb[2]);
    return [
      raw[0],
      draggingChromaRef.current !== null
        ? draggingChromaRef.current
        : raw[1] < 0.002 && (raw[0] < 0.02 || raw[0] > 0.98)
        ? oklchMemoRef.current[1]
        : raw[1],
      raw[1] < 0.004 ? oklchMemoRef.current[2] : raw[2],
    ] as [number, number, number];
  }, [rgb]);
  const cmyk = useMemo(() => {
    const raw = rgbToCmyk(rgb[0], rgb[1], rgb[2]);
    return raw[3] >= 99
      ? ([cmykMemoRef.current[0], cmykMemoRef.current[1], cmykMemoRef.current[2], raw[3]] as [
          number,
          number,
          number,
          number,
        ])
      : raw;
  }, [rgb]);
  const gradOkH = useMemo(() => {
    const stops: string[] = [];
    for (let deg = 0; deg <= 360; deg += 30) {
      const hex = rgbToHex(...oklchToRgb(0.68, 0.16, deg).rgb);
      stops.push(`${hex} ${Math.round((deg / 360) * 100)}%`);
    }
    return `linear-gradient(90deg, ${stops.join(", ")})`;
  }, []);
  const wcagRatio = useMemo(
    () => contrastRatio(color, secondaryColor),
    [color, secondaryColor]
  );
  const wcagGrade =
    wcagRatio >= 7 ? "AAA" : wcagRatio >= 4.5 ? "AA" : wcagRatio >= 3 ? "AA+" : "Low";
  const harmonies = useMemo(
    () => computeHarmonies(hsv[0], hsv[1], hsv[2], harmonyMode),
    [hsv, harmonyMode]
  );

  if (!open) return null;

  const pureHueHex = rgbToHex(...hsvToRgb(hsv[0], 1, 1));
  const wheelAngleRad = ((hsv[0] - 90) * Math.PI) / 180;
  const wheelRadiusPct = 44.5; // center of the 11% thick outer hue ring
  const wheelThumbLeft = 50 + Math.cos(wheelAngleRad) * wheelRadiusPct;
  const wheelThumbTop = 50 + Math.sin(wheelAngleRad) * wheelRadiusPct;

  const activePaletteColors =
    paletteKey === "saved" ? savedSwatches : PALETTE_LIBRARIES[paletteKey].colors;

  // Dynamic slider gradients
  const gradR = `linear-gradient(90deg, ${rgbToHex(0, rgb[1], rgb[2])}, ${rgbToHex(255, rgb[1], rgb[2])})`;
  const gradG = `linear-gradient(90deg, ${rgbToHex(rgb[0], 0, rgb[2])}, ${rgbToHex(rgb[0], 255, rgb[2])})`;
  const gradB = `linear-gradient(90deg, ${rgbToHex(rgb[0], rgb[1], 0)}, ${rgbToHex(rgb[0], rgb[1], 255)})`;
  const gradHue =
    "linear-gradient(90deg, #ff0000 0%, #ffff00 17%, #00ff00 33%, #00ffff 50%, #0000ff 67%, #ff00ff 83%, #ff0000 100%)";
  const gradSatHsv = `linear-gradient(90deg, ${rgbToHex(...hsvToRgb(hsv[0], 0, hsv[2]))}, ${rgbToHex(...hsvToRgb(hsv[0], 1, hsv[2]))})`;
  const gradValHsv = `linear-gradient(90deg, #000000, ${rgbToHex(...hsvToRgb(hsv[0], hsv[1], 1))})`;
  const gradSatHsl = `linear-gradient(90deg, ${rgbToHex(...hslToRgb(hsl[0], 0, hsl[2]))}, ${rgbToHex(...hslToRgb(hsl[0], 1, hsl[2]))})`;
  const gradLightHsl = `linear-gradient(90deg, #000000, ${rgbToHex(...hslToRgb(hsl[0], hsl[1], 0.5))}, #ffffff)`;
  const gradOkL = `linear-gradient(90deg, #000000, ${rgbToHex(...oklchToRgb(0.55, oklch[1], oklch[2]).rgb)}, #ffffff)`;
  const gradOkC = `linear-gradient(90deg, ${rgbToHex(...oklchToRgb(oklch[0], 0, oklch[2]).rgb)}, ${rgbToHex(...oklchToRgb(oklch[0], 0.32, oklch[2]).rgb)})`;

  return (
    <div
      ref={panelRef}
      className="color-popover color-studio-pro"
      role="dialog"
      aria-label="NeuralChroma Pro Color Studio"
    >
      {/* Header + Mode Switch */}
      <div className="color-popover-head">
        <span className="color-popover-title">
          {isMaskTarget ? "Mask Ink" : "Color Studio"}
        </span>

        <div className="segmented-mini color-mode-tabs" role="tablist" aria-label="Color picker view">
          {(
            [
              ["wheel", "Wheel"],
              ["box", "Box"],
              ["sliders", "Sliders"],
            ] as Array<[PickerTab, string]>
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={tab === id ? "is-active" : ""}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </div>

        <div className="color-popover-actions">
          <button
            type="button"
            className="icon-btn"
            aria-label="Sample color from canvas (I)"
            title="Eyedropper (I)"
            onClick={() => {
              onActivateEyedropper();
              onClose();
            }}
          >
            <Eyedropper size={14} weight="regular" />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Swap foreground and background colors (X)"
            title="Swap FG / BG (X)"
            onClick={onSwap}
          >
            <ArrowsLeftRight size={14} weight="regular" />
          </button>
          <button
            type="button"
            className="icon-btn"
            aria-label="Close color studio"
            onClick={onClose}
          >
            <X size={14} weight="regular" />
          </button>
        </div>
      </div>

      {isMaskTarget && (
        <div className="mask-quick-row">
          <button
            type="button"
            className="mask-tone-btn"
            onClick={() => onChange("#ffffff")}
          >
            <span className="tone-chip" style={{ background: "#ffffff" }} />
            Reveal
          </button>
          <button
            type="button"
            className="mask-tone-btn"
            onClick={() => onChange("#808080")}
          >
            <span className="tone-chip" style={{ background: "#808080" }} />
            50%
          </button>
          <button
            type="button"
            className="mask-tone-btn"
            onClick={() => onChange("#000000")}
          >
            <span className="tone-chip" style={{ background: "#000000" }} />
            Conceal
          </button>
        </div>
      )}

      {/* VIEW 1: Artistic 360° Hue Wheel + Inscribed SV Square + Live Harmony Pins */}
      {tab === "wheel" && (
        <div className="color-wheel-stage">
          <div
            ref={wheelRef}
            className="color-hue-wheel"
            onPointerDown={(e) => {
              if (svRef.current?.contains(e.target as Node)) return;
              // Radial hit-test so clicks in the inner gap near the SV box don't jump hue
              const rect = wheelRef.current?.getBoundingClientRect();
              if (rect) {
                const r = Math.hypot(
                  e.clientX - (rect.left + rect.width * 0.5),
                  e.clientY - (rect.top + rect.height * 0.5)
                );
                if (r < rect.width * 0.34) return;
              }
              draggingWheel.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              updateWheelFromPointer(e.clientX, e.clientY, false);
            }}
            onPointerMove={(e) => {
              if (draggingWheel.current) updateWheelFromPointer(e.clientX, e.clientY, false);
            }}
            onPointerUp={(e) => {
              if (draggingWheel.current) {
                draggingWheel.current = false;
                updateWheelFromPointer(e.clientX, e.clientY, true);
              }
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              draggingWheel.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
          >
            <div className="color-wheel-ring" />
            <div className="color-wheel-hole" />

            {/* Live Secondary Harmony Pins on Hue Ring */}
            {harmonies.wheelAngles.slice(1).map((ang, i) => {
              const r = ((ang - 90) * Math.PI) / 180;
              const px = 50 + Math.cos(r) * wheelRadiusPct;
              const py = 50 + Math.sin(r) * wheelRadiusPct;
              return (
                <button
                  key={`${ang}-${i}`}
                  type="button"
                  className="color-wheel-harmony-pin"
                  style={{
                    left: `${px}%`,
                    top: `${py}%`,
                    backgroundColor: harmonies.swatches[i + 1] ?? "#ffffff",
                  }}
                  title={`Jump to harmony color ${harmonies.swatches[i + 1]}`}
                  aria-label={`Select harmony color ${harmonies.swatches[i + 1]}`}
                  onPointerDown={(ev) => ev.stopPropagation()}
                  onClick={() => {
                    const target = harmonies.swatches[i + 1];
                    if (target) onChange(target);
                  }}
                />
              );
            })}

            {/* Primary Active Hue Puck */}
            <div
              className="color-wheel-thumb"
              style={{
                left: `${wheelThumbLeft}%`,
                top: `${wheelThumbTop}%`,
                backgroundColor: pureHueHex,
              }}
            />

            {/* Inscribed Precision Saturation / Value Plane */}
            <div
              ref={svRef}
              className="color-sv-plane is-in-wheel"
              onPointerDown={(e) => {
                e.stopPropagation();
                draggingSv.current = true;
                e.currentTarget.setPointerCapture(e.pointerId);
                updateSvFromPointer(e.clientX, e.clientY, false);
              }}
              onPointerMove={(e) => {
                if (draggingSv.current) {
                  e.stopPropagation();
                  updateSvFromPointer(e.clientX, e.clientY, false);
                }
              }}
              onPointerUp={(e) => {
                if (draggingSv.current) {
                  draggingSv.current = false;
                  updateSvFromPointer(e.clientX, e.clientY, true);
                }
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
              onPointerCancel={(e) => {
                draggingSv.current = false;
                if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                  e.currentTarget.releasePointerCapture(e.pointerId);
                }
              }}
            >
              <div className="color-sv-gradient" style={{ backgroundColor: pureHueHex }}>
                <div className="color-sv-white" />
                <div className="color-sv-black" />
              </div>
              <div
                className="color-sv-thumb"
                style={{
                  left: `${hsv[1] * 100}%`,
                  top: `${(1 - hsv[2]) * 100}%`,
                  backgroundColor: color,
                }}
              />
            </div>
          </div>
        </div>
      )}

      {/* VIEW 2: Wide 2D Spectrum Box + Hue Rail */}
      {tab === "box" && (
        <>
          <div
            ref={svRef}
            className="color-sv-plane"
            onPointerDown={(e) => {
              draggingSv.current = true;
              e.currentTarget.setPointerCapture(e.pointerId);
              updateSvFromPointer(e.clientX, e.clientY, false);
            }}
            onPointerMove={(e) => {
              if (draggingSv.current) updateSvFromPointer(e.clientX, e.clientY, false);
            }}
            onPointerUp={(e) => {
              if (draggingSv.current) {
                draggingSv.current = false;
                updateSvFromPointer(e.clientX, e.clientY, true);
              }
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
            onPointerCancel={(e) => {
              draggingSv.current = false;
              if (e.currentTarget.hasPointerCapture(e.pointerId)) {
                e.currentTarget.releasePointerCapture(e.pointerId);
              }
            }}
          >
            <div className="color-sv-gradient" style={{ backgroundColor: pureHueHex }}>
              <div className="color-sv-white" />
              <div className="color-sv-black" />
            </div>
            <div
              className="color-sv-thumb"
              style={{
                left: `${hsv[1] * 100}%`,
                top: `${(1 - hsv[2]) * 100}%`,
                backgroundColor: color,
              }}
            />
          </div>
          <input
            type="range"
            className="color-hue-rail"
            min={0}
            max={359}
            step={1}
            aria-label="Hue angle"
            value={Math.round(hsv[0])}
            onChange={(e) => applyHsv(parseFloat(e.target.value), hsv[1], hsv[2], false)}
            onPointerUp={(e) =>
              applyHsv(parseFloat((e.target as HTMLInputElement).value), hsv[1], hsv[2], true)
            }
          />
        </>
      )}

      {/* VIEW 3: Precision Multi-Space Gradient Sliders (HSB / RGB / HSL / OKLCH / CMYK) */}
      {tab === "sliders" && (
        <div className="color-sliders-panel">
          <div className="segmented-mini color-space-tabs" role="tablist" aria-label="Color space">
            {(
              [
                ["oklch", "OKLCH"],
                ["hsb", "HSB"],
                ["rgb", "RGB"],
                ["hsl", "HSL"],
                ["cmyk", "CMYK"],
              ] as Array<[SliderSpace, string]>
            ).map(([sp, lbl]) => (
              <button
                key={sp}
                type="button"
                role="tab"
                aria-selected={sliderSpace === sp}
                className={sliderSpace === sp ? "is-active" : ""}
                onClick={() => setSliderSpace(sp)}
              >
                {lbl}
              </button>
            ))}
          </div>

          {sliderSpace === "oklch" && (
            <div className="slider-stack">
              <StudioSlider
                label="Lightness (L)"
                min={0}
                max={100}
                step={0.5}
                unit="%"
                compact
                trackGradient={gradOkL}
                value={Number((oklch[0] * 100).toFixed(1))}
                onChange={(v) => {
                  const res = oklchToRgb(v / 100, oklch[1], oklch[2]);
                  applyRgb(...res.rgb, false);
                }}
                onEnd={(v) => {
                  const res = oklchToRgb(v / 100, oklch[1], oklch[2]);
                  applyRgb(...res.rgb, true);
                }}
              />
              <StudioSlider
                label="Chroma (C)"
                min={0}
                max={0.37}
                step={0.005}
                compact
                trackGradient={gradOkC}
                value={Number(oklch[1].toFixed(3))}
                formatValue={(v) => v.toFixed(3)}
                onChange={(v) => {
                  draggingChromaRef.current = v;
                  oklchMemoRef.current = [oklch[0], v, oklch[2]];
                  const res = oklchToRgb(oklch[0], v, oklch[2]);
                  applyRgb(...res.rgb, false);
                }}
                onEnd={(v) => {
                  draggingChromaRef.current = null;
                  const res = oklchToRgb(oklch[0], v, oklch[2]);
                  applyRgb(...res.rgb, true);
                }}
              />
              <StudioSlider
                label="Hue (H)"
                min={0}
                max={360}
                step={1}
                unit="°"
                compact
                trackGradient={gradOkH}
                value={Math.round(oklch[2])}
                onChange={(v) => {
                  oklchMemoRef.current = [oklch[0], oklch[1], v];
                  const res = oklchToRgb(oklch[0], oklch[1], v);
                  applyRgb(...res.rgb, false);
                }}
                onEnd={(v) => {
                  const res = oklchToRgb(oklch[0], oklch[1], v);
                  applyRgb(...res.rgb, true);
                }}
              />
            </div>
          )}

          {sliderSpace === "hsb" && (
            <div className="slider-stack">
              <StudioSlider
                label="Hue"
                min={0}
                max={359}
                step={1}
                unit="°"
                compact
                trackGradient={gradHue}
                value={Math.round(hsv[0])}
                onChange={(v) => applyHsv(v, hsv[1], hsv[2])}
              />
              <StudioSlider
                label="Saturation"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient={gradSatHsv}
                value={Math.round(hsv[1] * 100)}
                onChange={(v) => applyHsv(hsv[0], v / 100, hsv[2])}
              />
              <StudioSlider
                label="Brightness"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient={gradValHsv}
                value={Math.round(hsv[2] * 100)}
                onChange={(v) => applyHsv(hsv[0], hsv[1], v / 100)}
              />
            </div>
          )}

          {sliderSpace === "rgb" && (
            <div className="slider-stack">
              <StudioSlider
                label="Red"
                min={0}
                max={255}
                step={1}
                compact
                trackGradient={gradR}
                value={rgb[0]}
                onChange={(v) => applyRgb(v, rgb[1], rgb[2])}
              />
              <StudioSlider
                label="Green"
                min={0}
                max={255}
                step={1}
                compact
                trackGradient={gradG}
                value={rgb[1]}
                onChange={(v) => applyRgb(rgb[0], v, rgb[2])}
              />
              <StudioSlider
                label="Blue"
                min={0}
                max={255}
                step={1}
                compact
                trackGradient={gradB}
                value={rgb[2]}
                onChange={(v) => applyRgb(rgb[0], rgb[1], v)}
              />
            </div>
          )}

          {sliderSpace === "hsl" && (
            <div className="slider-stack">
              <StudioSlider
                label="Hue"
                min={0}
                max={359}
                step={1}
                unit="°"
                compact
                trackGradient={gradHue}
                value={Math.round(hsl[0])}
                onChange={(v) => applyRgb(...hslToRgb(v, hsl[1], hsl[2]))}
              />
              <StudioSlider
                label="Saturation"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient={gradSatHsl}
                value={Math.round(hsl[1] * 100)}
                onChange={(v) => applyRgb(...hslToRgb(hsl[0], v / 100, hsl[2]))}
              />
              <StudioSlider
                label="Lightness"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient={gradLightHsl}
                value={Math.round(hsl[2] * 100)}
                onChange={(v) => applyRgb(...hslToRgb(hsl[0], hsl[1], v / 100))}
              />
            </div>
          )}

          {sliderSpace === "cmyk" && (
            <div className="slider-stack">
              <StudioSlider
                label="Cyan"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient="linear-gradient(90deg, #e5e7eb, #06b6d4)"
                value={cmyk[0]}
                onChange={(v) => applyRgb(...cmykToRgb(v, cmyk[1], cmyk[2], cmyk[3]))}
              />
              <StudioSlider
                label="Magenta"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient="linear-gradient(90deg, #e5e7eb, #ec4899)"
                value={cmyk[1]}
                onChange={(v) => applyRgb(...cmykToRgb(cmyk[0], v, cmyk[2], cmyk[3]))}
              />
              <StudioSlider
                label="Yellow"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient="linear-gradient(90deg, #e5e7eb, #facc15)"
                value={cmyk[2]}
                onChange={(v) => applyRgb(...cmykToRgb(cmyk[0], cmyk[1], v, cmyk[3]))}
              />
              <StudioSlider
                label="Key (Black)"
                min={0}
                max={100}
                step={1}
                unit="%"
                compact
                trackGradient="linear-gradient(90deg, #e5e7eb, #090b0f)"
                value={cmyk[3]}
                onChange={(v) => applyRgb(...cmykToRgb(cmyk[0], cmyk[1], cmyk[2], v))}
              />
            </div>
          )}
        </div>
      )}

      {/* Photoshop-style Split Comparison + HEX + Copy + WCAG Contrast Badge */}
      <div className="color-inspector-bar">
        <div className="color-compare-well" title="Top: Current · Bottom: Click to revert to Original">
          <span className="cc-cur" style={{ backgroundColor: color }} />
          <button
            type="button"
            className="cc-orig"
            style={{ backgroundColor: originalColor }}
            aria-label={`Revert to original color ${originalColor}`}
            onClick={() => onChange(originalColor)}
          />
        </div>

        <button
          type="button"
          className="color-pair-preview"
          onClick={onResetBW}
          title="Reset White / Black (D)"
          aria-label="Reset foreground white and background black"
        >
          <span className="cp-bg" style={{ background: secondaryColor }} />
          <span className="cp-fg" style={{ background: color }} />
        </button>

        <div className="color-hex-copy-wrap">
          <input
            type="text"
            className="color-hex-inline tabular"
            style={{ textTransform: "uppercase" }}
            value={hexDraft}
            aria-label="Hex color"
            onFocus={(e) => {
              hexFocusedRef.current = true;
              e.currentTarget.select();
            }}
            onChange={(e) => {
              const raw = e.target.value;
              setHexDraft(raw);
              const cleaned = raw.trim().replace(/^#/, "");
              if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
                emitColor(`#${cleaned.toLowerCase()}`, false);
              }
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                const cleaned = hexDraft.trim().replace(/^#/, "");
                if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
                  const full = cleaned
                    .split("")
                    .map((c) => c + c)
                    .join("")
                    .toLowerCase();
                  emitColor(`#${full}`, true);
                  setHexDraft(`#${full}`);
                } else if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
                  emitColor(`#${cleaned.toLowerCase()}`, true);
                  setHexDraft(`#${cleaned.toLowerCase()}`);
                } else {
                  setHexDraft(color.toLowerCase());
                }
                e.currentTarget.blur();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setHexDraft(color.toLowerCase());
                e.currentTarget.blur();
              }
            }}
            onBlur={() => {
              hexFocusedRef.current = false;
              const cleaned = hexDraft.trim().replace(/^#/, "");
              if (/^[0-9a-fA-F]{3}$/.test(cleaned)) {
                const full = cleaned
                  .split("")
                  .map((c) => c + c)
                  .join("")
                  .toLowerCase();
                emitColor(`#${full}`, true);
                setHexDraft(`#${full}`);
              } else if (/^[0-9a-fA-F]{6}$/.test(cleaned)) {
                emitColor(`#${cleaned.toLowerCase()}`, true);
                setHexDraft(`#${cleaned.toLowerCase()}`);
              } else {
                setHexDraft(lastHexRef.current);
              }
            }}
          />
          <button
            type="button"
            className="icon-btn mini-btn"
            title="Copy HEX to clipboard"
            aria-label="Copy HEX"
            onClick={() => {
              void navigator.clipboard?.writeText(color.toUpperCase()).then(() => {
                setCopiedHex(true);
                window.setTimeout(() => setCopiedHex(false), 1200);
              });
            }}
          >
            {copiedHex ? <Check size={11} weight="bold" /> : <Copy size={11} />}
          </button>
        </div>

        <span
          className={`color-wcag-pill tabular ${
            wcagRatio >= 7
              ? "is-aaa"
              : wcagRatio >= 4.5
              ? "is-aa"
              : "is-low"
          }`}
          title={`WCAG contrast ratio vs background (${secondaryColor.toUpperCase()})`}
        >
          {wcagRatio.toFixed(1)}:1 {wcagGrade}
        </span>
      </div>

      {/* Perceptual OKLCH Live Readout */}
      <div className="color-science-readout tabular">
        <span>
          OKLCH {Math.round(oklch[0] * 100)}% · {oklch[1].toFixed(2)} · {Math.round(oklch[2])}°
        </span>
        <span>
          RGB {rgb[0]}, {rgb[1]}, {rgb[2]}
        </span>
      </div>

      {/* Live Harmony & Tonal Ramp Engine */}
      <div className="color-harmony-block">
        <div className="color-harmony-head">
          <span className="color-sub-label">
            <Sparkle size={11} weight="fill" aria-hidden="true" />
            Harmony
          </span>
          <div className="color-harmony-chips" role="group" aria-label="Harmony rule">
            {(
              [
                ["analogous", "Analog"],
                ["complementary", "Comp"],
                ["triadic", "Triad"],
                ["split", "Split"],
                ["tetradic", "Quad"],
                ["tints", "Tints"],
              ] as Array<[HarmonyMode, string]>
            ).map(([m, lbl]) => (
              <button
                key={m}
                type="button"
                className={`color-mini-chip ${harmonyMode === m ? "is-active" : ""}`}
                onClick={() => setHarmonyMode(m)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
        <div className="color-harmony-strip">
          {harmonies.swatches.map((hex, idx) => (
            <button
              key={`${hex}-${idx}`}
              type="button"
              className={`color-harmony-tile ${color.toLowerCase() === hex ? "is-active" : ""}`}
              style={{ backgroundColor: hex }}
              title={`${hex.toUpperCase()} — click to apply`}
              aria-label={`Apply harmony color ${hex}`}
              onClick={() => onChange(hex)}
            />
          ))}
        </div>
      </div>

      {/* Curated Studio Palettes + Saved Swatches */}
      <div className="color-palette-block">
        <div className="color-palette-toolbar">
          <div className="color-harmony-chips" role="tablist" aria-label="Swatch libraries">
            {(
              [
                ["cinema", "Cinema"],
                ["studio", "Studio"],
                ["portrait", "Skin"],
                ["ui", "UI Pro"],
                ["saved", `Saved (${savedSwatches.length})`],
              ] as Array<[PaletteKey, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                role="tab"
                aria-selected={paletteKey === k}
                className={`color-mini-chip ${paletteKey === k ? "is-active" : ""}`}
                onClick={() => setPaletteKey(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
          <div className="color-palette-io-row">
            <button
              type="button"
              className="color-save-swatch-btn"
              title="Import Adobe .aco, .ase, or GIMP .gpl swatches"
              onClick={() => void handleImportSwatchFile()}
            >
              Import .aco/.ase
            </button>
            <button
              type="button"
              className="color-save-swatch-btn"
              title="Export active palette as .ase, .aco, or .gpl"
              onClick={() => void handleExportSwatchFile()}
            >
              Export
            </button>
            <button
              type="button"
              className="color-save-swatch-btn"
              title="Save current color to Saved Swatches"
              onClick={saveCurrentSwatch}
            >
              <Plus size={11} weight="bold" aria-hidden="true" />
              Save
            </button>
          </div>
        </div>
        {swatchNote && (
          <div style={{ fontSize: 10.5, color: "var(--ink-secondary)", marginBottom: 4 }}>
            {swatchNote}
          </div>
        )}

        <div className="color-swatch-grid" role="group" aria-label="Color palette">
          {activePaletteColors.map((sw) => (
            <div key={sw} className="color-tile-wrap">
              <button
                type="button"
                className={`color-tile ${color.toLowerCase() === sw.toLowerCase() ? "is-active" : ""}`}
                style={{ backgroundColor: sw }}
                aria-label={`Select color ${sw}`}
                title={
                  paletteKey === "saved"
                    ? `${sw.toUpperCase()} · Right-click to remove`
                    : sw.toUpperCase()
                }
                onClick={() => onChange(sw)}
                onContextMenu={(ev) => {
                  if (paletteKey === "saved") {
                    ev.preventDefault();
                    removeSavedSwatch(sw);
                  }
                }}
              />
              {paletteKey === "saved" && (
                <button
                  type="button"
                  className="color-tile-del"
                  aria-label={`Remove saved swatch ${sw}`}
                  onClick={() => removeSavedSwatch(sw)}
                >
                  <Trash size={8} weight="bold" />
                </button>
              )}
            </div>
          ))}
        </div>
      </div>

      {/* Recent Colors */}
      {recentColors.length > 0 && (
        <div className="color-recents">
          <span className="color-recents-label">Recent</span>
          <div className="color-recents-strip">
            {recentColors.slice(0, 8).map((rc) => (
              <button
                key={rc}
                type="button"
                className="color-tile"
                style={{ backgroundColor: rc }}
                aria-label={`Recent color ${rc}`}
                title={rc.toUpperCase()}
                onClick={() => onChange(rc)}
              />
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
