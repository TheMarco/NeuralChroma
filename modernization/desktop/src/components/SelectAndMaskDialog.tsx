import React, { useEffect, useRef, useState } from "react";
import { CloudSun, MagicWand, Scissors, Sparkle, X } from "@phosphor-icons/react";
import { LayerNode, previewRefinedMask } from "../protocol";

interface SelectAndMaskDialogProps {
  open: boolean;
  workerSession: string;
  documentId: string | null;
  incarnation: number;
  docRevision: number;
  deep: boolean;
  layer: LayerNode | null;
  busy: boolean;
  onClose: () => void;
  onLiftSubject: (invert?: boolean) => Promise<void>;
  onSelectSky: () => Promise<void>;
  hasSelection?: boolean;
  onRefineEdge?: () => void;
  onRefineHair?: () => void;
  onApplyRefinedMask: (params: {
    selection: boolean;
    asCopy: boolean;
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
  docRevision, deep,
  layer,
  busy,
  onClose,
  onLiftSubject,
  onSelectSky,
  hasSelection, onRefineEdge, onRefineHair,
  onApplyRefinedMask,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [viewMode, setViewMode] = useState<OverlayViewMode>("ruby");
  const [smooth, setSmooth] = useState(1.5);
  const [feather, setFeather] = useState(1.0);
  const [contrast, setContrast] = useState(0.15);
  const [shiftEdge, setShiftEdge] = useState(0);
  const [decontaminate, setDecontaminate] = useState(0);
  const [asCopy, copy] = useState(true);
  const [useSubject, subject] = useState(false);
  const selection = !!hasSelection && !useSubject;
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const queue = useRef(Promise.resolve());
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
    if (!open) { subject(false); setPreviewUrl(null); setError(""); }
  }, [open]);

  const layerId = layer?.id;
  useEffect(() => {
    if (!open || !documentId || !layerId) return;
    let alive = true;
    setStatus("Updating preview…");
    setPreviewUrl(null);
    setError("");
    const timer = window.setTimeout(() => {
      // One refinement in flight, only the newest pending request may run.
      queue.current = queue.current.then(async () => {
        if (!alive) return;
        try {
          const {png} = await previewRefinedMask({
            document: documentId, incarnation, expectedSession:workerSession,
            expectedRevision:docRevision, layerId, selection, asCopy:false,
            smooth, feather, contrast, shiftEdge:shiftEdge/100, decontaminate:deep?0:decontaminate,
          });
          if (alive) setPreviewUrl("data:image/png;base64,"+png);
        } catch (reason) {
          if (alive) { setPreviewUrl(null); setError(String(reason)); }
        } finally {
          if (alive) setStatus("");
        }
      });
    }, 210);
    return () => { alive = false; window.clearTimeout(timer); };
  }, [open, documentId, incarnation, workerSession, docRevision, layerId, selection, smooth, feather, contrast, shiftEdge, decontaminate, deep]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!open || !canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const {width:w,height:h}=canvas;
    ctx.clearRect(0,0,w,h);
    if (!previewUrl) return;
    const img = new Image();
    img.onload = () => {
      const scale = Math.min(w / img.width,h / img.height);
      const dw = img.width*scale, dh = img.height*scale;
      ctx.save();
      ctx.translate((w-dw)/2,(h-dh)/2);
      ctx.beginPath();
      ctx.rect(0,0,dw,dh);
      ctx.clip();
      if (viewMode==="checker") {
        for (let y=0;y<dh;y+=20) for (let x=0;x<dw;x+=20) {
          ctx.fillStyle=((x+y)/20)%2===0?"#ccd0d5":"#93979e";
          ctx.fillRect(x,y,20,20);
        }
      } else {
        ctx.fillStyle=viewMode==="ruby"?"#b61d37":viewMode==="white"?"white":"black";
        ctx.fillRect(0,0,dw,dh);
      }
      ctx.drawImage(img,0,0,dw,dh);
      ctx.restore();
    };
    img.src=previewUrl;
    return () => {img.onload=null;};
  }, [previewUrl,viewMode,open]);

  if (!open || !layer) return null;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 740, maxWidth: "calc(100vw - 32px)", maxHeight:"90vh", overflowY:"auto" }}
      aria-labelledby="select-mask-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!busy) onClose();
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
            {onRefineEdge && <button type="button" className="btn btn-secondary btn-xs"
              disabled={!hasSelection || busy} onClick={onRefineEdge}
              title={hasSelection ? "Continue on the canvas" : "Make a selection first"}>Refine Edge Brush</button>}
            {onRefineHair && <button type="button" className="btn btn-secondary btn-xs"
              disabled={!hasSelection || busy} onClick={onRefineHair}
              title={hasSelection ? "Refine the active selection" : "Make a selection first"}>Refine Hair</button>}
          </div>

          <div className="segmented-mini" aria-label="Mask source">
            <button className={selection?"is-active":""} disabled={!hasSelection || busy} onClick={()=>subject(false)}>Current selection</button>
            <button className={!selection?"is-active":""} disabled={busy} onClick={()=>subject(true)}>Detect subject</button>
          </div>
          <canvas
            ref={canvasRef}
            width={680}
            height={500}
            style={{
              width: "100%",
              height: "auto", aspectRatio: "34/25",
              borderRadius: 10,
              border: "1px solid var(--border-subtle)",
              background: "#12151C",
            }}
          />

          <div className="segmented-mini" style={{ alignSelf: "flex-start" }}>
            {(
              [
                ["ruby", "On Red"],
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
            <label><span>Decontaminate Edge Colors</span><span className="tabular">{Math.round((deep?0:decontaminate) * 100)}%</span></label>
            <input type="range" min={0} max={1} step={0.05} disabled={deep} value={deep?0:decontaminate} onChange={(e) => setDecontaminate(Number(e.target.value))} />
          </div>
          <label><input type="checkbox" checked={asCopy} disabled={busy} onChange={e=>copy(e.target.checked)}/> Output to a duplicate layer</label>
          <div className="meta-dim">{asCopy?"The original stays visible underneath. Hide it to see the cutout.":"This replaces any existing pixel mask."}
            {deep?" Edge color cleanup requires an 8-bit layer.":decontaminate>0?" Color cleanup changes pixels on the output layer.":""}</div>
          <span role="status">{status}</span>
          {error && <span role="alert">{error}</span>}
        </div>
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>
          Close
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={busy || !!status || !previewUrl || !!layer.vectorMask}
          onClick={async () => {
            try {
              await onApplyRefinedMask({ selection, asCopy, smooth, feather, contrast,
                shiftEdge:shiftEdge/100, decontaminate:deep?0:decontaminate });
              onClose();
            } catch (e) { setError(String(e)); }
          }}
        >
          {layer.vectorMask?"Unlink vector mask first":busy?"Refining…":asCopy?"Create masked layer":"Apply mask"}
        </button>
      </div>
    </dialog>
  );
};
