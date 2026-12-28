import React, { useCallback, useEffect, useRef, useState } from "react";
import { Clipboard } from "@phosphor-icons/react";
import type { ClipboardImageSize, NewDocumentDefaults } from "../protocol";

export type NewDocColorSpace =
  | "srgb"
  | "display-p3"
  | "cmyk-proof"
  | "adobe-rgb"
  | "rec2020"
  | "acescg"
  | "grayscale";

type PersonalPreset = Required<Pick<CreateDocumentRequest,"precision"|"colorSpace"|"background"|"unit">> & {
  label:string; widthDraft:string; heightDraft:string; resDraft:string;
};
const presetKey="nc.document.presets.v1";
function readPresets():PersonalPreset[]{
  try{
    const presets=JSON.parse(localStorage.getItem(presetKey)??"[]");
    return Array.isArray(presets)?presets.filter(p=>p && typeof p.label==="string" &&
      [p.widthDraft,p.heightDraft,p.resDraft].every(x=>typeof x==="string"&&Number.isFinite(+x)&&+x>0) &&
      ["px","in","cm","mm"].includes(p.unit)&&
      ["transparent","white","black"].includes(p.background)&&
      ["srgb","adobe-rgb","display-p3","rec2020","acescg","cmyk-proof","grayscale"].includes(p.colorSpace)&&
      ["u8-non-linear","u16-non-linear","u16-linear","half-linear","float-linear"].includes(p.precision)):[];
  }catch{return []}
}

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
  readClipboardSize: () => Promise<ClipboardImageSize | null>;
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
  readClipboardSize,
  onClose,
  onCreate,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const nameRef = useRef<HTMLInputElement | null>(null);
  const [clipboardSize, setClipboardSize] = useState<ClipboardImageSize | null>(null);
  const [checkingSize, setCheckingSize] = useState(false);
  const sizeEdited = useRef(false);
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
      nameRef.current?.focus();
      nameRef.current?.select();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [defaults, open]);

  const applyPixelSize = useCallback(({ width, height }: ClipboardImageSize) => {
    // Physical units can round by a pixel or more at print resolutions.
    setUnit("px");
    setWidthDraft(String(width));
    setHeightDraft(String(height));
    lockedAspectRef.current = width / height;
  }, []);

  const editSize = () => {
    sizeEdited.current = true;
    setCheckingSize(false);
  };

  useEffect(() => {
    if (!open) return;
    let active = true;
    sizeEdited.current = false;
    setClipboardSize(null);
    setCheckingSize(true);
    // A slow clipboard provider must never hold up manual document creation.
    const timer = window.setTimeout(() => setCheckingSize(false), 1000);
    void readClipboardSize().then((size) => {
      if (!active || !size || !Number.isInteger(size.width) || !Number.isInteger(size.height)
          || size.width < 1 || size.height < 1) return;
      setClipboardSize(size);
      if (!sizeEdited.current) applyPixelSize(size);
    }).catch(() => {
      // Clipboard access is optional. Keep the user's last document settings.
    }).finally(() => {
      window.clearTimeout(timer);
      if (active) setCheckingSize(false);
    });
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [open, readClipboardSize, applyPixelSize]);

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
    editSize();
    const safeRes = validRes ? resolution : 300;
    const curW = Number.isFinite(resolvedPxW) && resolvedPxW > 0 ? resolvedPxW : defaults.width;
    const curH = Number.isFinite(resolvedPxH) && resolvedPxH > 0 ? resolvedPxH : defaults.height;
    setUnit(nextUnit);
    setWidthDraft(String(pxToUnit(curW, nextUnit, safeRes)));
    setHeightDraft(String(pxToUnit(curH, nextUnit, safeRes)));
  };

  const handleWidthInput = (rawText: string) => {
    editSize();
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
    editSize();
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
    editSize();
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

  const canCreate = !checkingSize && validDims && validRes && withinMemoryBudget;
  const [presets,setPresets]=useState(readPresets);
  const [presetName,setPresetName]=useState("");
  const [presetError,setPresetError]=useState("");
  const label=presetName.trim();
  const existing=presets.find(p=>p.label===label);
  function storePresets(next:PersonalPreset[]){
    try{localStorage.setItem(presetKey,JSON.stringify(next));setPresetError("");setPresets(next)}
    catch{setPresetError("Could not save document presets on this device.")}
  }
  function loadPreset(p:PersonalPreset){
    editSize();
    setUnit(p.unit); setResDraft(p.resDraft);
    setWidthDraft(p.widthDraft); setHeightDraft(p.heightDraft);
    lockedAspectRef.current=Number(p.widthDraft)/Number(p.heightDraft);
    setPrecision(p.precision);setBackground(p.background);setColorSpace(p.colorSpace);
    setPresetName(p.label);
  }
  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) return;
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
            {clipboardSize && (
              <>
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-pressed={resolvedPxW === clipboardSize.width && resolvedPxH === clipboardSize.height}
                  title="Use the clipboard image dimensions for a blank document"
                  onClick={() => applyPixelSize(clipboardSize)}
                >
                  <Clipboard size={14} aria-hidden="true" />
                  Clipboard ({clipboardSize.width} × {clipboardSize.height} px)
                </button>
                {(defaults.width !== clipboardSize.width || defaults.height !== clipboardSize.height) && (
                  <button type="button" className="btn btn-secondary" onClick={() => applyPixelSize(defaults)}>
                    Last size ({defaults.width} × {defaults.height} px)
                  </button>
                )}
              </>
            )}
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

          <details>
            <summary>My presets ({presets.length})</summary>
            <div className="preset-row">
              {presets.map(p=><button className="btn btn-secondary" key={p.label} type="button"
                onClick={()=>loadPreset(p)}>{p.label}</button>)}
            </div>
            <div className="preset-row">
              <input className="text-input" aria-label="Preset name" placeholder="Preset name"
                value={presetName} maxLength={64} onChange={e=>setPresetName(e.target.value)}
                onKeyDown={e=>{if(e.key==="Enter")e.preventDefault()}}/>
              <button type="button" className="btn btn-secondary" disabled={!canCreate||!label}
                onClick={()=>storePresets([...presets.filter(p=>p!==existing),{label,unit,resDraft,widthDraft,heightDraft,precision,background,colorSpace}])}>
                {existing?"Update preset":"Save preset"}</button>
              {existing&&<button type="button" className="btn btn-ghost"
                onClick={()=>{storePresets(presets.filter(p=>p!==existing));setPresetName("")}}>Delete preset</button>}
            </div>
            {presetError&&<p role="alert">{presetError}</p>}
          </details>
          <div className="form-grid">
            <label htmlFor="nd-name" className="field-label">
              Name
            </label>
            <input
              id="nd-name"
              ref={nameRef}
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
            disabled={!canCreate}
          >
            {checkingSize ? "Checking clipboard…" : "Create Document"}
          </button>
        </div>
      </form>
    </dialog>
  );
};
