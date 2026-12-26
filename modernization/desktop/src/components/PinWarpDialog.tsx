import {pinMap,remap} from "../utils/layerTransforms";
import React, { useCallback, useEffect, useRef, useState } from "react";
export interface WarpPin { x: number; y: number; toX: number; toY: number; angle?:number; }
export interface WarpRig {sourceId:string;stiffness:number;pins:WarpPin[]}
interface PinWarpDialogProps { initial?:WarpRig; width: number; height: number; preview: string; busy: boolean; onClose: () => void; onApply: (pins: WarpPin[], stiffness: number) => Promise<void>; }
const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));
export function PinWarpDialog({ initial, width, height, preview, busy, onClose, onApply }: PinWarpDialogProps): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const srcRef = useRef<{ data: Uint8ClampedArray; w: number; h: number } | null>(null);
  const dragIdx = useRef<number | null>(null);
  const [pins, setPins] = useState<WarpPin[]>(initial?.pins??[]);
  const [sel, setSel] = useState(0);
  const [stiffness, setStiffness] = useState(initial?.stiffness??1);
  const [error, setError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);
  const [toXDraft, setToXDraft] = useState("");
  const [toYDraft, setToYDraft] = useState("");
  const scale = Math.min(1, 900 / Math.max(1, Math.max(width, height)));
  const pw = Math.max(1, Math.round(width * scale));
  const ph = Math.max(1, Math.round(height * scale));
  useEffect(() => { const el = dialogRef.current; if (el && !el.open) el.showModal(); }, []);
  const renderPreview = useCallback((full: boolean) => {
    const canvas = canvasRef.current; const src = srcRef.current;
    if (!canvas || !src) return;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    const rw = full ? pw : Math.max(1, Math.round(pw / 2));
    const rh = full ? ph : Math.max(1, Math.round(ph / 2));
    const out = ctx.createImageData(rw, rh);
    const map=pinMap(pins,stiffness,width,height);
    const preview=remap(src.data,src.w,src.h,(x,y)=>map(x*src.w/rw,y*src.h/rh),width/src.w,height/src.h,rw,rh);
    out.data.set(preview);
    const tmp = document.createElement("canvas"); tmp.width = rw; tmp.height = rh;
    tmp.getContext("2d")?.putImageData(out, 0, 0);
    canvas.width = pw; canvas.height = ph;
    ctx.imageSmoothingEnabled = true; ctx.clearRect(0, 0, pw, ph); ctx.drawImage(tmp, 0, 0, pw, ph);
  }, [pins, stiffness, pw, ph, width, height]);
  useEffect(() => {
    const img = new Image();
    img.onload = () => {
      const c = document.createElement("canvas"); c.width = pw; c.height = ph;
      const cctx = c.getContext("2d"); if (!cctx) return;
      cctx.drawImage(img, 0, 0, pw, ph);
      const d = cctx.getImageData(0, 0, pw, ph);
      srcRef.current = { data: d.data, w: pw, h: ph }; renderPreview(true);
    };
    img.src = preview;
  }, [preview, pw, ph, renderPreview]);
  useEffect(() => { if (srcRef.current) renderPreview(!dragging); }, [renderPreview, dragging]);
  useEffect(() => {
    const p = pins[clamp(sel, 0, Math.max(0, pins.length - 1))];
    setToXDraft(p ? String(Math.round(p.toX)) : ""); setToYDraft(p ? String(Math.round(p.toY)) : "");
  }, [pins, sel]);
  const toImage = (clientX: number, clientY: number): { x: number; y: number } => {
    const rect = canvasRef.current?.getBoundingClientRect();
    const cx = rect ? (clientX - rect.left) / rect.width : 0; const cy = rect ? (clientY - rect.top) / rect.height : 0;
    return { x: clamp(cx * width, 0, width), y: clamp(cy * height, 0, height) };
  };
  const hitPin = (x: number, y: number): number => {
    const tol = Math.max(width, height) * 0.03;
    for (let i = pins.length - 1; i >= 0; i--) {
      const p = pins[i];
      if (Math.hypot(p.toX - x, p.toY - y) < tol || Math.hypot(p.x - x, p.y - y) < tol) return i;
    }
    return -1;
  };
  const onStageClick = (e: React.MouseEvent): void => {
    if (busy) return;
    const pt = toImage(e.clientX, e.clientY); const hit = hitPin(pt.x, pt.y);
    if (e.shiftKey) {
      if (hit < 0) return;
      setPins((prev) => prev.filter((_, i) => i !== hit));
      setSel((s) => Math.max(0, Math.min(s, pins.length - 2))); setError(null); return;
    }
    if (hit >= 0) { setSel(hit); return; }
    if (pins.length >= 32) { setError("Pin limit reached at 32 pins"); return; }
    setPins((prev) => [...prev, { x: pt.x, y: pt.y, toX: pt.x, toY: pt.y }]);
    setSel(pins.length); setError(null);
  };
  const moveSelected = (dx: number, dy: number): void => {
    if (busy || pins.length === 0) return;
    const i = clamp(sel, 0, pins.length - 1);
    setPins((prev) => prev.map((p, k) => (k === i ? { ...p, toX: clamp(p.toX + dx, 0, width), toY: clamp(p.toY + dy, 0, height) } : p)));
  };
  const removeAt = (i: number): void => { if (!busy) setPins((prev) => prev.filter((_, k) => k !== i)); };
  const apply = async (): Promise<void> => {
    if (busy) return;
    if (pins.length < 2) { setError("Add at least 2 pins with one pin moved"); return; }
    if (pins.length > 32) { setError("Pin limit reached at 32 pins"); return; }
    if (!pins.some((p) => p.angle || Math.hypot(p.x - p.toX, p.y - p.toY) > 0.5)) { setError("Move at least one pin away from its start"); return; }
    setError(null); try { await onApply(pins, stiffness); } catch(e) {setError(String(e));}
  };
  const commitDraft = (axis: "x" | "y", raw: string): void => {
    if (axis === "x") setToXDraft(raw); else setToYDraft(raw);
    const v = Number(raw); if (!Number.isFinite(v) || pins.length === 0) return;
    const i = clamp(sel, 0, pins.length - 1);
    setPins((prev) => prev.map((q, k) => (k === i ? (axis === "x" ? { ...q, toX: clamp(v, 0, width) } : { ...q, toY: clamp(v, 0, height) }) : q)));
  };
  const active = pins[clamp(sel, 0, Math.max(0, pins.length - 1))];
  const dot = Math.max(width, height);
  return (
    <dialog ref={dialogRef} className="native-dialog" style={{ width: 980, maxWidth: "calc(100vw - 32px)" }} aria-labelledby="pin-warp-title" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <div className="dialog-header"><h2 id="pin-warp-title" className="dialog-title">Puppet Warp</h2></div>
      <div className="dialog-body">
        <p className="meta-dim">Click to add pins. Drag a filled pin to bend nearby pixels. Shift-click a pin to remove it. Reopen Puppet Warp on the copy to revise the pins using the original layer.</p>
        <div style={{ display: "grid", gridTemplateColumns: "1fr 240px", gap: 14, alignItems: "start" }}>
          <div style={{ position: "relative", border: "1px solid var(--border-subtle)", borderRadius: 10, overflow: "hidden", maxWidth: 900, background: "repeating-conic-gradient(#1f222b 0% 25%, #2a2e39 0% 50%) 50% / 16px 16px" }}>
            <canvas ref={canvasRef} width={pw} height={ph} style={{ width: "100%", height: "auto", display: "block", touchAction: "none" }} onClick={onStageClick} />
            <svg viewBox={`0 0 ${width} ${height}`} style={{ position: "absolute", inset: 0, width: "100%", height: "100%", pointerEvents: "none" }} aria-hidden="true">
              {pins.map((p, i) => (
                <g key={i}>
                  <line x1={p.x} y1={p.y} x2={p.toX} y2={p.toY} stroke="var(--accent-focus)" strokeWidth={dot * 0.004} />
                  <circle cx={p.x} cy={p.y} r={dot * 0.008} fill="none" stroke="var(--ink-primary)" strokeWidth={2} />
                  <circle cx={p.toX} cy={p.toY} r={dot * 0.01} fill="var(--accent-focus)" stroke="var(--ink-primary)" strokeWidth={2} />
                </g>
              ))}
            </svg>
            {pins.map((p, i) => (
              <button key={i} type="button" aria-label={i === sel ? `Selected pin ${i + 1}` : `Select pin ${i + 1}`}
                onPointerDown={(e) => { if (busy) return; if(e.shiftKey){removeAt(i);return} dragIdx.current = i; setSel(i); setDragging(true); (e.target as HTMLElement).setPointerCapture?.(e.pointerId); }}
                onPointerMove={(e) => {
                  if (dragIdx.current !== i) return;
                  const pt = toImage(e.clientX, e.clientY);
                  setPins((prev) => prev.map((q, k) => (k === i ? { ...q, toX: pt.x, toY: pt.y } : q)));
                }}
                onPointerUp={() => { if (dragIdx.current === i) { dragIdx.current = null; setDragging(false); renderPreview(true); } }}
                onKeyDown={(e) => {
                  if (e.key === "ArrowLeft") moveSelected(e.shiftKey ? -10 : -1, 0);
                  else if (e.key === "ArrowRight") moveSelected(e.shiftKey ? 10 : 1, 0);
                  else if (e.key === "ArrowUp") moveSelected(0, e.shiftKey ? -10 : -1);
                  else if (e.key === "ArrowDown") moveSelected(0, e.shiftKey ? 10 : 1);
                  else if (e.key === "Delete" || e.key === "Backspace") removeAt(i);
                  else return;
                  e.preventDefault();
                }}
                style={{ position: "absolute", left: `${(p.toX / width) * 100}%`, top: `${(p.toY / height) * 100}%`, width: 18, height: 18, transform: "translate(-50%, -50%)", borderRadius: "50%", border: "2px solid var(--ink-primary)", background: "var(--accent-focus)", cursor: busy ? "not-allowed" : "grab", opacity: 0.01 }} />
            ))}
          </div>
          <div className="form-grid">
            <span className="field-label">Pin rotation</span>
            <input type="range" min={-180} max={180} step={1} disabled={busy||!active} value={active?.angle??0} aria-label="Pin rotation"
              onChange={e=>{const angle=+e.target.value;setPins(old=>old.map(p=>p===active?{...p,angle}:p))}}/>
            <span className="meta-dim tabular">{active?.angle??0}°</span>
            <span className="field-label">Stiffness</span>
            <input type="range" min={0.3} max={3} step={0.1} value={stiffness} disabled={busy} aria-label="Warp stiffness" onChange={(e) => setStiffness(Number(e.target.value))} />
            <span className="meta-dim tabular">{stiffness.toFixed(1)}</span>
            <span className="field-label">Pins</span>
            <div role="listbox" aria-label="Warp pins" style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
              {pins.length === 0 && <span className="meta-dim">No pins yet. Click the preview to add pins</span>}
              {pins.map((_, i) => (<button key={i} type="button" role="option" aria-selected={i === sel} className={i === sel ? "btn btn-primary" : "btn btn-secondary"} disabled={busy} onClick={() => setSel(i)}>{i + 1}</button>))}
            </div>
            <label className="field-label" htmlFor="pinwarp-tox">Moved X</label>
            <input id="pinwarp-tox" className="text-input tabular" type="number" min={0} max={Math.round(width)} disabled={busy || !active} value={toXDraft} onChange={(e) => commitDraft("x", e.target.value)} />
            <label className="field-label" htmlFor="pinwarp-toy">Moved Y</label>
            <input id="pinwarp-toy" className="text-input tabular" type="number" min={0} max={Math.round(height)} disabled={busy || !active} value={toYDraft} onChange={(e) => commitDraft("y", e.target.value)} />
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary" disabled={busy || !active} onClick={() => { const i = clamp(sel, 0, pins.length - 1); setPins((prev) => prev.map((q, k) => (k === i ? { ...q, toX: q.x, toY: q.y } : q))); }}>Reset one</button>
              <button type="button" className="btn btn-secondary" disabled={busy || pins.length === 0} onClick={() => setPins([])}>Reset all</button>
            </div>
            {error && (<p className="meta-dim" role="alert" style={{ color: "var(--accent-focus)" }}>{error}</p>)}
          </div>
        </div>
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={apply}>{busy ? "Working" : "Create warped copy"}</button>
      </div>
    </dialog>
  );
}
