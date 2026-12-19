import React, { useEffect, useRef, useState } from "react";
import { NewDocumentDefaults } from "../protocol";

export type NewDocColorSpace =
  | "srgb"
  | "display-p3"
  | "cmyk-proof"
  | "adobe-rgb"
  | "rec2020"
  | "acescg"
  | "grayscale";

export interface CreateDocumentRequest {
  name: string;
  width: number;
  height: number;
  resolutionX: number;
  resolutionY: number;
  precision: string;
  background: "transparent" | "white" | "black";
  unit: "px" | "in" | "mm" | "cm";
  colorSpace?: NewDocColorSpace;
}

interface NewDocumentDialogProps {
  open: boolean;
  defaults: NewDocumentDefaults;
  onClose: () => void;
  onCreate: (req: CreateDocumentRequest) => void;
}

const PRESETS: Array<{
  label: string;
  width: number;
  height: number;
  resolution: number;
  precision: string;
  background: "transparent" | "white" | "black";
  colorSpace: NewDocColorSpace;
}> = [
  {
    label: "HD sRGB (1920 × 1080)",
    width: 1920,
    height: 1080,
    resolution: 300,
    precision: "u8-non-linear",
    background: "white",
    colorSpace: "srgb",
  },
  {
    label: "CMYK Print A4 · 16-bit (300 ppi)",
    width: 2480,
    height: 3508,
    resolution: 300,
    precision: "u16-non-linear",
    background: "white",
    colorSpace: "cmyk-proof",
  },
  {
    label: "4K HDR 32-bit Float (ACEScg)",
    width: 3840,
    height: 2160,
    resolution: 300,
    precision: "float-linear",
    background: "black",
    colorSpace: "acescg",
  },
  {
    label: "16-bit HDR Half-Float (2048 × 2048)",
    width: 2048,
    height: 2048,
    resolution: 300,
    precision: "half-linear",
    background: "transparent",
    colorSpace: "rec2020",
  },
];

function pxToUnit(px: number, unit: "px" | "in" | "mm" | "cm", ppi: number): number {
  if (unit === "px") return px;
  const inches = px / ppi;
  if (unit === "in") return Math.round(inches * 1000) / 1000;
  if (unit === "cm") return Math.round(inches * 2.54 * 100) / 100;
  return Math.round(inches * 25.4 * 10) / 10;
}

function unitToPx(val: number, unit: "px" | "in" | "mm" | "cm", ppi: number): number {
  if (unit === "px") return Math.round(val);
  if (unit === "in") return Math.round(val * ppi);
  if (unit === "cm") return Math.round((val / 2.54) * ppi);
  return Math.round((val / 25.4) * ppi);
}

export const NewDocumentDialog: React.FC<NewDocumentDialogProps> = ({
  open,
  defaults,
  onClose,
  onCreate,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const lockedAspectRef = useRef<number>(defaults.width / Math.max(1, defaults.height));
  const [name, setName] = useState("Untitled.xcf");
  const [unit, setUnit] = useState<"px" | "in" | "mm" | "cm">(defaults.unit);
  const [resDraft, setResDraft] = useState(String(defaults.resolution));
  const [widthDraft, setWidthDraft] = useState(
    String(pxToUnit(defaults.width, defaults.unit, defaults.resolution))
  );
  const [heightDraft, setHeightDraft] = useState(
    String(pxToUnit(defaults.height, defaults.unit, defaults.resolution))
  );
  const [linkAspect, setLinkAspect] = useState(false);
  const [precision, setPrecision] = useState(defaults.precision);
  const [colorSpace, setColorSpace] = useState<NewDocColorSpace>("srgb");
  const [background, setBackground] = useState<"transparent" | "white" | "black">(
    defaults.background
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      const w = pxToUnit(defaults.width, defaults.unit, defaults.resolution);
      const h = pxToUnit(defaults.height, defaults.unit, defaults.resolution);
      setName("Untitled.xcf");
      setUnit(defaults.unit);
      setResDraft(String(defaults.resolution));
      setWidthDraft(String(w));
      setHeightDraft(String(h));
      setLinkAspect(false);
      lockedAspectRef.current = w / Math.max(0.0001, h);
      setPrecision(defaults.precision);
      setColorSpace("srgb");
      setBackground(defaults.background);
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [defaults, open]);

  const widthVal = parseFloat(widthDraft);
  const heightVal = parseFloat(heightDraft);
  const resolution = parseFloat(resDraft);
  const resolvedPxW =
    Number.isFinite(widthVal) && Number.isFinite(resolution) && resolution > 0
      ? unitToPx(widthVal, unit, resolution)
      : NaN;
  const resolvedPxH =
    Number.isFinite(heightVal) && Number.isFinite(resolution) && resolution > 0
      ? unitToPx(heightVal, unit, resolution)
      : NaN;
  const validDims =
    Number.isFinite(resolvedPxW) &&
    Number.isFinite(resolvedPxH) &&
    resolvedPxW >= 1 &&
    resolvedPxW <= 32768 &&
    resolvedPxH >= 1 &&
    resolvedPxH <= 32768;
  const validRes =
    Number.isFinite(resolution) && resolution >= 1 && resolution <= 2400;
  // Memory budget guard: block single-layer buffers exceeding 2 GiB (e.g. 32768² @ 32-bit float = 16 GiB)
  const bytesPerPixel =
    precision.startsWith("float") ? 16 : precision.startsWith("u16") || precision.startsWith("half") ? 8 : 4;
  const estLayerBytes = validDims ? resolvedPxW * resolvedPxH * bytesPerPixel : 0;
  const MAX_NEW_DOC_LAYER_BYTES = 2 * 1024 * 1024 * 1024;
  const withinMemoryBudget = !validDims || estLayerBytes <= MAX_NEW_DOC_LAYER_BYTES;
  const estMb = estLayerBytes / (1024 * 1024);

  const handleUnitChange = (nextUnit: "px" | "in" | "mm" | "cm") => {
    const safeRes = validRes ? resolution : 300;
    const curW = Number.isFinite(resolvedPxW) && resolvedPxW > 0 ? resolvedPxW : defaults.width;
    const curH = Number.isFinite(resolvedPxH) && resolvedPxH > 0 ? resolvedPxH : defaults.height;
    setUnit(nextUnit);
    setWidthDraft(String(pxToUnit(curW, nextUnit, safeRes)));
    setHeightDraft(String(pxToUnit(curH, nextUnit, safeRes)));
  };

  const handleWidthInput = (rawText: string) => {
    setWidthDraft(rawText);
    const raw = parseFloat(rawText);
    if (linkAspect && Number.isFinite(raw) && raw > 0 && lockedAspectRef.current > 0) {
      const nextH =
        unit === "px"
          ? Math.max(1, Math.round(raw / lockedAspectRef.current))
          : Math.round((raw / lockedAspectRef.current) * 100) / 100;
      setHeightDraft(String(nextH));
    }
  };

  const handleHeightInput = (rawText: string) => {
    setHeightDraft(rawText);
    const raw = parseFloat(rawText);
    if (linkAspect && Number.isFinite(raw) && raw > 0 && lockedAspectRef.current > 0) {
      const nextW =
        unit === "px"
          ? Math.max(1, Math.round(raw * lockedAspectRef.current))
          : Math.round(raw * lockedAspectRef.current * 100) / 100;
      setWidthDraft(String(nextW));
    }
  };

  const applyPreset = (p: (typeof PRESETS)[number]) => {
    const w = pxToUnit(p.width, unit, p.resolution);
    const h = pxToUnit(p.height, unit, p.resolution);
    setResDraft(String(p.resolution));
    setWidthDraft(String(w));
    setHeightDraft(String(h));
    lockedAspectRef.current = p.width / Math.max(1, p.height);
    setPrecision(p.precision);
    setColorSpace(p.colorSpace);
    setBackground(p.background);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!validDims || !validRes || !withinMemoryBudget) return;
    onCreate({
      name: name.trim() || "Untitled.xcf",
      width: resolvedPxW,
      height: resolvedPxH,
      resolutionX: resolution,
      resolutionY: resolution,
      precision,
      background,
      unit,
      colorSpace,
    });
    onClose();
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      aria-labelledby="new-doc-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <form onSubmit={handleSubmit}>
        <div className="dialog-header">
          <h2 id="new-doc-title" className="dialog-title">
            New Document
          </h2>
        </div>

        <div className="dialog-body new-doc-body">
          <div className="preset-row" role="group" aria-label="Document presets">
            {PRESETS.map((p) => (
              <button
                key={p.label}
                type="button"
                className="btn btn-secondary"
                onClick={() => applyPreset(p)}
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="form-grid">
            <label htmlFor="nd-name" className="field-label">
              Name
            </label>
            <input
              id="nd-name"
              type="text"
              className="text-input"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />

            <label htmlFor="nd-width" className="field-label">
              Width ({unit})
            </label>
            <input
              id="nd-width"
              type="number"
              className="text-input tabular"
              step={unit === "px" ? 1 : "any"}
              min={unit === "px" ? 1 : 0.01}
              value={widthDraft}
              onChange={(e) => handleWidthInput(e.target.value)}
            />

            <label htmlFor="nd-height" className="field-label">
              Height ({unit})
            </label>
            <input
              id="nd-height"
              type="number"
              className="text-input tabular"
              step={unit === "px" ? 1 : "any"}
              min={unit === "px" ? 1 : 0.01}
              value={heightDraft}
              onChange={(e) => handleHeightInput(e.target.value)}
            />

            <label htmlFor="nd-unit" className="field-label">
              Units
            </label>
            <div className="inline-pair">
              <select
                id="nd-unit"
                className="select-input"
                value={unit}
                onChange={(e) =>
                  handleUnitChange(e.target.value as "px" | "in" | "mm" | "cm")
                }
              >
                <option value="px">Pixels (px)</option>
                <option value="in">Inches (in)</option>
                <option value="mm">Millimeters (mm)</option>
                <option value="cm">Centimeters (cm)</option>
              </select>
              <label className="checkbox-label">
                <input
                  type="checkbox"
                  checked={linkAspect}
                  onChange={(e) => {
                    const next = e.target.checked;
                    if (next && Number.isFinite(widthVal) && Number.isFinite(heightVal) && widthVal > 0 && heightVal > 0) {
                      lockedAspectRef.current = widthVal / heightVal;
                    }
                    setLinkAspect(next);
                  }}
                />
                Link aspect
              </label>
            </div>

            <label htmlFor="nd-res" className="field-label">
              Resolution
            </label>
            <div className="inline-pair">
              <input
                id="nd-res"
                type="number"
                className="text-input tabular"
                min={1}
                max={2400}
                value={resDraft}
                onChange={(e) => setResDraft(e.target.value)}
              />
              <span className="meta-dim">ppi (1–2400)</span>
            </div>

            <label htmlFor="nd-prec" className="field-label">
              Precision / HDR
            </label>
            <select
              id="nd-prec"
              className="select-input"
              value={precision}
              onChange={(e) => setPrecision(e.target.value)}
            >
              <option value="u8-non-linear">8-bit Integer (Standard sRGB)</option>
              <option value="u16-non-linear">16-bit Integer (Pro Photo)</option>
              <option value="u16-linear">16-bit Integer Linear</option>
              <option value="half-linear">16-bit Half-Float Linear (HDR / EXR)</option>
              <option value="float-linear">32-bit Float Linear (Full Scene HDR / VFX)</option>
            </select>

            <label htmlFor="nd-colorspace" className="field-label">
              Color Space
            </label>
            <select
              id="nd-colorspace"
              className="select-input"
              value={colorSpace}
              onChange={(e) => setColorSpace(e.target.value as NewDocColorSpace)}
            >
              <option value="srgb">RGB · sRGB (Web / Standard)</option>
              <option value="display-p3">RGB · Apple Display P3 (Wide Gamut)</option>
              <option value="cmyk-proof">CMYK Print Mode (Live ICC Press Proof)</option>
              <option value="adobe-rgb">RGB · Adobe RGB (1998 Print)</option>
              <option value="rec2020">HDR · ITU-R BT.2020 (Ultra-Wide)</option>
              <option value="acescg">HDR · ACEScg Linear (Cinema / VFX)</option>
              <option value="grayscale">Grayscale (Monochrome)</option>
            </select>

            <label htmlFor="nd-bg" className="field-label">
              Background
            </label>
            <select
              id="nd-bg"
              className="select-input"
              value={background}
              onChange={(e) =>
                setBackground(
                  e.target.value as "transparent" | "white" | "black"
                )
              }
            >
              <option value="white">White</option>
              <option value="transparent">Transparent</option>
              <option value="black">Black</option>
            </select>
          </div>

          <p className={`resolved-note tabular ${validDims && validRes && withinMemoryBudget ? "" : "is-error"}`}>
            {!validDims || !validRes
              ? "Dimensions must resolve between 1 and 32,768 px; resolution between 1 and 2,400 ppi."
              : !withinMemoryBudget
              ? `Estimated layer buffer (${(estMb / 1024).toFixed(2)} GiB) exceeds the 2.0 GiB safe memory limit. Lower dimensions or bit depth.`
              : `Resolves to ${resolvedPxW.toLocaleString()} × ${resolvedPxH.toLocaleString()} px at ${resolution} ppi (${precision} · ~${estMb >= 1024 ? `${(estMb / 1024).toFixed(2)} GiB` : `${estMb.toFixed(1)} MiB`}/layer)`}
          </p>
        </div>

        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="btn btn-primary"
            disabled={!validDims || !validRes || !withinMemoryBudget}
          >
            Create Document
          </button>
        </div>
      </form>
    </dialog>
  );
};
