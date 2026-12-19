import React, { useEffect, useRef, useState } from "react";
import { FilmStrip, FolderOpen, Selection, Sliders, X } from "@phosphor-icons/react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";

export type LutPresetId =
  | "teal-orange"
  | "kodak-portra"
  | "fuji-velvia"
  | "matte-film"
  | "noir-bw"
  | "bleach-bypass";

export type RangeMaskMode =
  | "highlights"
  | "midtones"
  | "shadows"
  | "luminosity"
  | "skin"
  | "sky"
  | "hue";

interface LutAndRangeDialogProps {
  open: boolean;
  initialTab?: "lut" | "range";
  busy: boolean;
  hasActiveLayer: boolean;
  activeLayerIsGroup?: boolean;
  targetComponent?: "layer" | "mask";
  onClose: () => void;
  onApplyLut: (opts: {
    preset?: LutPresetId;
    cubePath?: string;
    strength: number;
    asNewLayer: boolean;
  }) => Promise<void>;
  onApplyRangeMask: (opts: {
    mode: RangeMaskMode;
    min: number;
    max: number;
    feather: number;
    invert: boolean;
    target: "selection" | "mask";
  }) => Promise<void>;
}

const LUT_PRESETS: Array<{ id: LutPresetId; label: string; desc: string; grad: string }> = [
  { id: "teal-orange", label: "Teal & Orange", desc: "Cinema blockbuster split tone", grad: "linear-gradient(135deg,#0f766e,#f97316)" },
  { id: "kodak-portra", label: "Kodak Portra 400", desc: "Warm golden skin & pastel rolloff", grad: "linear-gradient(135deg,#f59e0b,#fde68a)" },
  { id: "fuji-velvia", label: "Fuji Velvia 50", desc: "Deep lush landscape saturation", grad: "linear-gradient(135deg,#059669,#2563eb)" },
  { id: "matte-film", label: "Matte Film", desc: "Lifted editorial blacks & soft tone", grad: "linear-gradient(135deg,#475569,#cbd5e1)" },
  { id: "noir-bw", label: "Monochrome Noir", desc: "Silver-gelatin high contrast B&W", grad: "linear-gradient(135deg,#09090b,#e4e4e7)" },
  { id: "bleach-bypass", label: "Bleach Bypass", desc: "Gritty silver-retention contrast", grad: "linear-gradient(135deg,#334155,#94a3b8)" },
];

export const LutAndRangeDialog: React.FC<LutAndRangeDialogProps> = ({
  open,
  initialTab = "lut",
  busy,
  hasActiveLayer,
  activeLayerIsGroup = false,
  targetComponent = "layer",
  onClose,
  onApplyLut,
  onApplyRangeMask,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<"lut" | "range">(initialTab);
  const [selectedLut, setSelectedLut] = useState<LutPresetId>("teal-orange");
  const [cubePath, setCubePath] = useState<string>("");
  const [strength, setStrength] = useState(0.85);
  const [asNewLayer, setAsNewLayer] = useState(true);

  const [rangeMode, setRangeMode] = useState<RangeMaskMode>("highlights");
  const [minVal, setMinVal] = useState(0.45);
  const [maxVal, setMaxVal] = useState(1.0);
  const [feather, setFeather] = useState(0.14);
  const [invert, setInvert] = useState(false);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setTab(initialTab);
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open, initialTab]);

  if (!open) return null;

  const pickCube = async () => {
    const picked = await openFileDialog({
      multiple: false,
      title: "Select Adobe 3D LUT (.cube)",
      filters: [{ name: "3D LUT (.cube)", extensions: ["cube"] }],
    });
    if (typeof picked === "string" && picked) {
      setCubePath(picked);
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 540, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="lut-range-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="lut-range-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          {tab === "lut" ? <FilmStrip size={17} weight="duotone" aria-hidden="true" /> : <Sliders size={17} weight="duotone" aria-hidden="true" />}
          {tab === "lut" ? "3D LUT Color Grading (.cube)" : "Luminosity & Hue Range Masks"}
          {tab === "lut" && targetComponent === "mask" && !asNewLayer && !activeLayerIsGroup && (
            <span
              style={{
                fontSize: 10.5,
                fontWeight: 650,
                padding: "2px 7px",
                borderRadius: 999,
                background: "rgba(245, 158, 11, 0.16)",
                border: "1px solid rgba(245, 158, 11, 0.45)",
                color: "#fbbf24",
              }}
            >
              Editing Mask
            </span>
          )}
        </h2>
        <button type="button" className="icon-btn" aria-label="Close LUT & Range dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <div className="segmented-mini" style={{ alignSelf: "flex-start" }}>
          <button type="button" className={tab === "lut" ? "is-active" : ""} onClick={() => setTab("lut")}>
            3D LUTs &amp; Film Looks
          </button>
          <button type="button" className={tab === "range" ? "is-active" : ""} onClick={() => setTab("range")}>
            Luminosity / Hue Range Mask
          </button>
        </div>

        {tab === "lut" ? (
          <>
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 8 }}>
              {LUT_PRESETS.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  className={`lut-preset-card ${!cubePath && selectedLut === p.id ? "is-selected" : ""}`}
                  onClick={() => {
                    setCubePath("");
                    setSelectedLut(p.id);
                  }}
                >
                  <span className="lut-swatch" style={{ background: p.grad }} aria-hidden="true" />
                  <span className="lut-meta">
                    <strong>{p.label}</strong>
                    <small>{p.desc}</small>
                  </span>
                </button>
              ))}
            </div>

            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <button type="button" className="btn btn-secondary btn-xs" onClick={() => void pickCube()}>
                <FolderOpen size={13} aria-hidden="true" /> Load Custom .cube File…
              </button>
              {cubePath && (
                <span className="truncate" style={{ fontSize: 11.5, color: "var(--accent-focus)", flex: 1 }}>
                  {cubePath.split("/").pop()}
                </span>
              )}
            </div>

            <div className="slider-field">
              <label>
                <span>Intensity / Opacity</span>
                <span className="tabular">{Math.round(strength * 100)}%</span>
              </label>
              <input type="range" min={0.05} max={1} step={0.01} value={strength} onChange={(e) => setStrength(Number(e.target.value))} />
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12, opacity: activeLayerIsGroup ? 0.75 : 1 }}>
              <input
                type="checkbox"
                checked={activeLayerIsGroup ? true : asNewLayer}
                disabled={activeLayerIsGroup}
                onChange={(e) => setAsNewLayer(e.target.checked)}
              />
              {activeLayerIsGroup
                ? "Apply as new non-destructive LUT layer (required for layer groups)"
                : "Apply as new non-destructive LUT layer with mask (recommended)"}
            </label>
          </>
        ) : (
          <>
            <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {(
                [
                  ["highlights", "Highlights"],
                  ["midtones", "Midtones"],
                  ["shadows", "Shadows"],
                  ["skin", "Skin Tones"],
                  ["sky", "Sky Blues"],
                  ["luminosity", "Custom Luma"],
                  ["hue", "Custom Hue"],
                ] as Array<[RangeMaskMode, string]>
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  className={`btn btn-xs ${rangeMode === m ? "btn-primary" : "btn-secondary"}`}
                  onClick={() => setRangeMode(m)}
                >
                  {label}
                </button>
              ))}
            </div>

            {(rangeMode === "luminosity" || rangeMode === "hue") && (
              <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: 10 }}>
                <div className="slider-field">
                  <label>
                    <span>{rangeMode === "hue" ? "Hue Min" : "Luma Min"}</span>
                    <span className="tabular">{rangeMode === "hue" ? `${Math.round(minVal * 360)}°` : `${Math.round(minVal * 100)}%`}</span>
                  </label>
                  <input type="range" min={0} max={1} step={0.01} value={minVal} onChange={(e) => setMinVal(Number(e.target.value))} />
                </div>
                <div className="slider-field">
                  <label>
                    <span>{rangeMode === "hue" ? "Hue Max" : "Luma Max"}</span>
                    <span className="tabular">{rangeMode === "hue" ? `${Math.round(maxVal * 360)}°` : `${Math.round(maxVal * 100)}%`}</span>
                  </label>
                  <input type="range" min={0} max={1} step={0.01} value={maxVal} onChange={(e) => setMaxVal(Number(e.target.value))} />
                </div>
              </div>
            )}

            <div className="slider-field">
              <label>
                <span>Transition Feather</span>
                <span className="tabular">{Math.round(feather * 100)}%</span>
              </label>
              <input type="range" min={0} max={0.45} step={0.01} value={feather} onChange={(e) => setFeather(Number(e.target.value))} />
            </div>

            <label style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }}>
              <input type="checkbox" checked={invert} onChange={(e) => setInvert(e.target.checked)} />
              Invert matte range
            </label>
          </>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
        {tab === "lut" ? (
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || !hasActiveLayer}
            onClick={async () => {
              await onApplyLut({
                preset: cubePath ? undefined : selectedLut,
                cubePath: cubePath || undefined,
                strength,
                asNewLayer: activeLayerIsGroup ? true : asNewLayer,
              });
              onClose();
            }}
          >
            {busy ? "Applying…" : "Apply 3D LUT"}
          </button>
        ) : (
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              className="btn btn-secondary"
              disabled={busy}
              onClick={async () => {
                await onApplyRangeMask({ mode: rangeMode, min: minVal, max: maxVal, feather, invert, target: "selection" });
                onClose();
              }}
            >
              <Selection size={14} aria-hidden="true" /> Load Selection
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || !hasActiveLayer}
              onClick={async () => {
                await onApplyRangeMask({ mode: rangeMode, min: minVal, max: maxVal, feather, invert, target: "mask" });
                onClose();
              }}
            >
              Apply as Layer Mask
            </button>
          </div>
        )}
      </div>
    </dialog>
  );
};
