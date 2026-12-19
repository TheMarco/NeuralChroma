import React, { useEffect, useRef, useState } from "react";
import { CloudSun, MagicWand, Scissors, Sparkle, X } from "@phosphor-icons/react";
import { LayerNode, layerExportPngBytes } from "../protocol";

interface SelectAndMaskDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number;
  docRevision?: number;
  layer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onLiftSubject: (invert?: boolean) => Promise<void>;
  onSelectSky: () => Promise<void>;
  onApplyRefinedMask: (params: {
    smooth: number;
    feather: number;
    contrast: number;
    shiftEdge: number;
    decontaminate: number;
  }) => Promise<void>;
}

type OverlayViewMode = "ruby" | "black" | "white" | "checker";

export const SelectAndMaskDialog: React.FC<SelectAndMaskDialogProps> = ({
  open,
  workerSession,
  documentId,
  incarnation,
  docRevision = 0,
  layer,
  busy,
  onClose,
  onLiftSubject,
  onSelectSky,
  onApplyRefinedMask,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewMode, setViewMode] = useState<OverlayViewMode>("ruby");
  const [smooth, setSmooth] = useState(1.5);
  const [feather, setFeather] = useState(1.0);
  const [contrast, setContrast] = useState(0.15);
  const [shiftEdge, setShiftEdge] = useState(0);
  const [decontaminate, setDecontaminate] = useState(0.45);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  useEffect(() => {
    if (!open || !documentId || !layer) return;
    const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
    if (!isTauri) return;
    let alive = true;
    let url: string | null = null;
    void layerExportPngBytes(documentId, incarnation, workerSession, layer.id)
      .then(({ png }) => {
        if (!alive) return;
        const copy = new Uint8Array(png.byteLength);
        copy.set(png);
        url = URL.createObjectURL(new Blob([copy], { type: "image/png" }));
        setPreviewUrl(url);
      })
      .catch(() => {});
    return () => {
      alive = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [open, workerSession, documentId, incarnation, docRevision, layer?.id]);

  // Draw live overlay preview on small canvas
  useEffect(() => {
    const cv = canvasRef.current;
    if (!cv || !previewUrl) return;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    const img = new Image();
    img.onload = () => {
      const W = cv.width;
      const H = cv.height;
      ctx.clearRect(0, 0, W, H);
      if (viewMode === "black") {
        ctx.fillStyle = "#090B0E";
        ctx.fillRect(0, 0, W, H);
      } else if (viewMode === "white") {
        ctx.fillStyle = "#F8FAFC";
        ctx.fillRect(0, 0, W, H);
      } else if (viewMode === "checker") {
        for (let y = 0; y < H; y += 12) {
          for (let x = 0; x < W; x += 12) {
            ctx.fillStyle = ((x / 12 + y / 12) | 0) % 2 === 0 ? "#2A2E37" : "#393E4A";
            ctx.fillRect(x, y, 12, 12);
          }
        }
      } else {
        ctx.fillStyle = "rgba(220, 38, 38, 0.35)";
        ctx.fillRect(0, 0, W, H);
      }
      const scale = Math.min((W - 16) / Math.max(1, img.width), (H - 16) / Math.max(1, img.height));
      const dw = img.width * scale;
      const dh = img.height * scale;
      const dx = (W - dw) * 0.5;
      const dy = (H - dh) * 0.5;
      ctx.save();
      ctx.filter = feather > 0.2 ? `contrast(${100 + contrast * 20}%)` : "none";
      ctx.drawImage(img, dx, dy, dw, dh);
      ctx.restore();
      if (viewMode === "ruby") {
        ctx.strokeStyle = "rgba(248, 113, 113, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([5, 4]);
        ctx.strokeRect(dx + shiftEdge * 0.08, dy + shiftEdge * 0.08, dw - shiftEdge * 0.16, dh - shiftEdge * 0.16);
      }
    };
    img.src = previewUrl;
  }, [previewUrl, viewMode, feather, contrast, shiftEdge]);

  if (!open || !layer) return null;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 680, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="select-mask-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="select-mask-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Scissors size={17} weight="duotone" aria-hidden="true" />
          Select &amp; Mask · Local Refine Edge ({layer.name})
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Select and Mask workspace" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "grid", gridTemplateColumns: "1.1fr 1fr", gap: 16 }}>
        {/* Left Live Overlay Preview */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-primary btn-xs"
              disabled={busy}
              onClick={() => void onLiftSubject(false)}
            >
              <Sparkle size={13} weight="fill" aria-hidden="true" /> Lift Subject (Local Neural)
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy}
              onClick={() => void onLiftSubject(true)}
            >
              <MagicWand size={13} aria-hidden="true" /> Mask Subject
            </button>
            <button
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={busy}
              onClick={() => void onSelectSky()}
            >
              <CloudSun size={13} aria-hidden="true" /> Select Sky
            </button>
          </div>

          <canvas
            ref={canvasRef}
            width={340}
            height={250}
            style={{
              width: "100%",
              height: 250,
              borderRadius: 10,
              border: "1px solid var(--border-subtle)",
              background: "#12151C",
            }}
          />

          <div className="segmented-mini" style={{ alignSelf: "flex-start" }}>
            {(
              [
                ["ruby", "Ruby Overlay"],
                ["checker", "Cutout"],
                ["black", "On Black"],
                ["white", "On White"],
              ] as Array<[OverlayViewMode, string]>
            ).map(([m, label]) => (
              <button key={m} type="button" className={viewMode === m ? "is-active" : ""} onClick={() => setViewMode(m)}>
                {label}
              </button>
            ))}
          </div>
        </div>

        {/* Right Refine Edge Sliders */}
        <div style={{ display: "flex", flexDirection: "column", gap: 11 }}>
          <div style={{ fontSize: 11, fontWeight: 650, color: "var(--ink-secondary)", textTransform: "uppercase" }}>
            Global Edge Refinements &amp; Hair Matting
          </div>
          <div className="slider-field">
            <label><span>Smooth</span><span className="tabular">{smooth.toFixed(1)} px</span></label>
            <input type="range" min={0} max={12} step={0.5} value={smooth} onChange={(e) => setSmooth(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Feather</span><span className="tabular">{feather.toFixed(1)} px</span></label>
            <input type="range" min={0} max={24} step={0.5} value={feather} onChange={(e) => setFeather(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Edge Contrast</span><span className="tabular">{Math.round(contrast * 100)}%</span></label>
            <input type="range" min={0} max={1} step={0.02} value={contrast} onChange={(e) => setContrast(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Shift Edge (Contract / Expand)</span><span className="tabular">{shiftEdge > 0 ? `+${shiftEdge}%` : `${shiftEdge}%`}</span></label>
            <input type="range" min={-100} max={100} step={2} value={shiftEdge} onChange={(e) => setShiftEdge(Number(e.target.value))} />
          </div>
          <div className="slider-field">
            <label><span>Decontaminate Edge Colors</span><span className="tabular">{Math.round(decontaminate * 100)}%</span></label>
            <input type="range" min={0} max={1} step={0.05} value={decontaminate} onChange={(e) => setDecontaminate(Number(e.target.value))} />
          </div>
          <p style={{ fontSize: 11, color: "var(--ink-secondary)", margin: 0, lineHeight: 1.45 }}>
            Runs local foreground matting (Apple Vision on macOS, offline local estimator on Windows/Linux — zero cloud upload), refines hair/fur borders, and strips color-fringe halos.
          </p>
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy}
          onClick={async () => {
            await onApplyRefinedMask({
              smooth,
              feather,
              contrast,
              shiftEdge: shiftEdge / 100,
              decontaminate,
            });
            onClose();
          }}
        >
          {busy ? "Refining Matte…" : "Apply Refined Subject Mask"}
        </button>
      </div>
    </dialog>
  );
};
