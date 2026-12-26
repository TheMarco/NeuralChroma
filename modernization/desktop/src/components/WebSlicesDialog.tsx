import React, { useEffect, useMemo, useRef, useState } from "react";

export interface WebSlice { id: string; name: string; x: number; y: number; width: number; height: number; format: "png" | "jpeg" | "webp"; quality: number; }
interface Shot { format: string; url: string; bytes: number; }
interface Props { width: number; height: number; preview: string; initial: WebSlice[]; busy: boolean; onClose: () => void; onSave: (s: WebSlice[]) => Promise<void>; onExport: (s: WebSlice[]) => Promise<string>; onCompare: (s: WebSlice) => Promise<Shot[]>; }
const ci = (v: number, lo: number, hi: number): number => { const r = Math.round(v); return Math.min(hi, Math.max(lo, Number.isFinite(r) ? r : lo)); };
const fb = (n: number): string => { if (!Number.isFinite(n) || n < 0) return "0 B"; if (n < 1024) return `${n} B`; if (n < 1048576) return `${(n / 1024).toFixed(1)} KB`; return `${(n / 1048576).toFixed(2)} MB`; };
let seq = 0;
const nid = (): string => { seq += 1; return `slice ${Date.now().toString(36)} ${seq}`; };

export const WebSlicesDialog: React.FC<Props> = ({ width, height, preview, initial, busy, onClose, onSave, onExport, onCompare }) => {
  const dRef = useRef<HTMLDialogElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [items, setItems] = useState<WebSlice[]>(initial);
  const [sel, setSel] = useState<string | null>(initial[0]?.id ?? null);
  const [draw, setDraw] = useState(initial.length === 0);
  const [draft, setDraft] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);
  const [move, setMove] = useState<{ id: string; dx: number; dy: number } | null>(null);
  const [resize, setResize] = useState<{ id: string } | null>(null);
  const [work, setWork] = useState<string | null>(null);
  const [status, setStatus] = useState(initial.length === 0 ? "Draw a slice over the preview" : "");
  const [error, setError] = useState("");
  const [shots, setShots] = useState<Shot[] | null>(null);
  const [shotKey, setShotKey] = useState("");
  const locked = busy || work !== null;
  const lockRef = useRef(locked);
  lockRef.current = locked;
  useEffect(() => { const d = dRef.current; if (d && !d.open) d.showModal(); }, []);
  const cur = useMemo(() => items.find((s) => s.id === sel) ?? null, [items, sel]);
  const handle=Math.max(1,Math.min((cur?.width??20)/2,(cur?.height??20)/2,Math.max(width,height)/45));
  const curKey = cur ? `${cur.id} ${cur.x} ${cur.y} ${cur.width} ${cur.height} ${cur.format} ${cur.quality}` : "";
  const fresh = shots !== null && shotKey === curKey ? shots : null;
  const toDoc = (e: React.PointerEvent): { x: number; y: number } | null => {
    const svg = svgRef.current; if (!svg) return null;
    const ctm = svg.getScreenCTM(); if (!ctm) return null;
    const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse());
    return { x: ci(p.x, 0, Math.max(1, width)), y: ci(p.y, 0, Math.max(1, height)) };
  };
  const patch = (id: string, p: Partial<WebSlice>): void => {
    setItems((prev) => prev.map((s) => {
      if (s.id !== id) return s;
      const nx = p.x !== undefined ? ci(p.x, 0, Math.max(0, width - 1)) : s.x;
      const ny = p.y !== undefined ? ci(p.y, 0, Math.max(0, height - 1)) : s.y;
      const nw = ci(p.width ?? s.width, 1, Math.max(1, width - nx));
      const nh = ci(p.height ?? s.height, 1, Math.max(1, height - ny));
      return { ...s, ...p, x: nx, y: ny, width: nw, height: nh, quality: ci(p.quality ?? s.quality, 1, 100) };
    }));
  };
  const mk = (x: number, y: number, w: number, h: number): WebSlice => ({
    id: nid(), name: `Slice ${items.length + 1}`, x: ci(x, 0, Math.max(0, width - 1)), y: ci(y, 0, Math.max(0, height - 1)),
    width: ci(w, 1, width), height: ci(h, 1, height), format: "png", quality: 90,
  });
  const run = async (label: string, fn: () => Promise<string | void>): Promise<void> => {
    if (lockRef.current) return;
    setWork(label); setError("");
    try { const m = await fn(); if (m) setStatus(m); }
    catch (e) { setStatus(""); setError(e instanceof Error ? e.message : String(e)); }
    finally { setWork(null); }
  };
  const del = (): void => {
    if (!cur || locked) return;
    const id = cur.id;
    const rest = items.filter((s) => s.id !== id);
    setItems(rest); setSel(rest[rest.length - 1]?.id ?? null); setStatus("Slice deleted");
  };
  const dr = draft ? { x: Math.min(draft.x0, draft.x1), y: Math.min(draft.y0, draft.y1), w: Math.abs(draft.x1 - draft.x0), h: Math.abs(draft.y1 - draft.y0) } : null;
  const num = (v: string): number => Number(v);
  const field = (label: string, id: string, el: React.ReactNode): React.ReactNode => (<><label htmlFor={id} className="meta-dim">{label}</label>{el}</>);
  return (
    <dialog ref={dRef} className="native-dialog" aria-labelledby="ws-title" style={{ width: 880, maxWidth: "94vw", maxHeight: "90vh" }}
      onCancel={(e) => { if (lockRef.current) e.preventDefault(); else onClose(); }} onClose={onClose}>
      <div className="dialog-header">
        <h2 id="ws-title" className="dialog-title">Web slices</h2>
        <span className="meta-dim tabular">{items.length} of 64 kept · {width} by {height} px</span>
      </div>
      <div className="dialog-body">
        <div style={{ display: "flex", gap: 12, flexWrap: "wrap" }}>
          <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} role="application" aria-label="Slice canvas"
            style={{ flex: "1 1 320px", minWidth: 0, maxHeight: 380, borderRadius: 8, background: "var(--surface-raised)", border: "1px solid var(--border-subtle)", touchAction: "none", cursor: draw ? "crosshair" : "default" }}
            onPointerDown={(e) => {
              if (locked || e.pointerType === "touch") return;
              const p = toDoc(e); if (!p) return;
              if (draw || items.length === 0) {
                if (items.length >= 64) { setError("Slice limit reached"); return; }
                (e.target as Element).setPointerCapture?.(e.pointerId);
                setDraft({ x0: p.x, y0: p.y, x1: p.x, y1: p.y });
              }
            }}
            onPointerMove={(e) => {
              if (locked) return; const p = toDoc(e); if (!p) return;
              if (draft) setDraft({ ...draft, x1: p.x, y1: p.y });
              else if (move && cur) patch(move.id, { x: Math.min(width-cur.width,p.x-move.dx), y: Math.min(height-cur.height,p.y-move.dy) });
              else if (resize && cur && resize.id === cur.id) patch(resize.id, { width: p.x - cur.x + 1, height: p.y - cur.y + 1 });
            }}
            onPointerCancel={()=>{setDraft(null);setMove(null);setResize(null)}}
            onPointerUp={() => {
              if (draft) {
                const r = { x: Math.min(draft.x0, draft.x1), y: Math.min(draft.y0, draft.y1), w: Math.abs(draft.x1 - draft.x0), h: Math.abs(draft.y1 - draft.y0) };
                setDraft(null);
                if (r.w >= 2 && r.h >= 2) { const s = mk(r.x, r.y, r.w, r.h); setItems((p) => [...p, s]); setSel(s.id); setDraw(false); setStatus("Slice drawn"); setError(""); }
                return;
              }
              setMove(null); setResize(null);
            }}>
            <image href={preview} x={0} y={0} width={width} height={height} preserveAspectRatio="xMidYMid meet" />
            {items.map((s) => { const a = s.id === sel; return (
              <g key={s.id} pointerEvents={draw?"none":"auto"}>
                <rect x={s.x} y={s.y} width={Math.max(1, s.width)} height={Math.max(1, s.height)}
                  fill={a ? "rgba(94,163,255,0.18)" : "transparent"} stroke={a ? "var(--accent-focus)" : "rgba(127,140,160,0.9)"}
                  strokeWidth={a ? 2 : 1.25} vectorEffect="non-scaling-stroke" style={{ cursor: "move" }}
                  onPointerDown={(e) => { if (locked || e.pointerType === "touch") return; const p = toDoc(e); if (!p) return;
                    e.stopPropagation(); setSel(s.id); (e.target as Element).setPointerCapture?.(e.pointerId); setMove({ id: s.id, dx: p.x - s.x, dy: p.y - s.y }); }}
                  onPointerUp={() => setMove(null)} />
                {a && <rect x={s.x+s.width-handle} y={s.y+s.height-handle} width={handle} height={handle} fill="var(--accent-focus)" style={{ cursor: "nwse-resize" }}
                  onPointerDown={(e) => { if (locked || e.pointerType === "touch") return; e.stopPropagation();
                    (e.target as Element).setPointerCapture?.(e.pointerId); setResize({ id: s.id }); }}
                  onPointerUp={() => setResize(null)} />}
              </g>); })}
            {dr && dr.w > 0 && dr.h > 0 && <rect x={dr.x} y={dr.y} width={dr.w} height={dr.h} fill="rgba(94,163,255,0.25)" stroke="var(--accent-focus)" strokeWidth={2} vectorEffect="non-scaling-stroke" />}
          </svg>
          <div style={{ flex: "0 1 240px", minWidth: 220, display: "flex", flexDirection: "column", gap: 8 }}>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary" aria-pressed={draw} disabled={locked} onClick={() => setDraw((v) => !v)}>{draw ? "Drawing on" : "Draw new slice"}</button>
              <button type="button" className="btn btn-secondary" disabled={locked || items.length >= 64}
                onClick={() => { const s = mk(0, 0, Math.max(1, width), Math.max(1, height)); setItems((p) => [...p, s]); setSel(s.id); setDraw(false); setStatus("Full canvas slice added"); setError(""); }}>Add full canvas slice</button>
            </div>
            <div role="listbox" aria-label="Slices" style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 150, overflowY: "auto" }}>
              {items.map((s) => (
                <button key={s.id} type="button" role="option" aria-selected={s.id === sel} disabled={locked}
                  className={`btn ${s.id === sel ? "btn-primary" : "btn-secondary"}`} onClick={() => setSel(s.id)}>
                  {s.name} · {s.width} by {s.height} at {s.x},{s.y}
                </button>))}
              {items.length === 0 && <span className="meta-dim">No slices yet</span>}
            </div>
            {cur && (<div style={{ display: "grid", gridTemplateColumns: "auto 1fr", gap: 6, alignItems: "center" }}>
              {field("Name", "ws-name", <input id="ws-name" className="text-input" value={cur.name} disabled={locked} onChange={(e) => patch(cur.id, { name: e.target.value.slice(0, 64) })} />)}
              {field("Left", "ws-x", <input id="ws-x" className="text-input tabular" type="number" min={0} max={width} value={cur.x} disabled={locked} onChange={(e) => patch(cur.id, { x: num(e.target.value) })} />)}
              {field("Top", "ws-y", <input id="ws-y" className="text-input tabular" type="number" min={0} max={height} value={cur.y} disabled={locked} onChange={(e) => patch(cur.id, { y: num(e.target.value) })} />)}
              {field("Width", "ws-w", <input id="ws-w" className="text-input tabular" type="number" min={1} max={width} value={cur.width} disabled={locked} onChange={(e) => patch(cur.id, { width: num(e.target.value) })} />)}
              {field("Height", "ws-h", <input id="ws-h" className="text-input tabular" type="number" min={1} max={height} value={cur.height} disabled={locked} onChange={(e) => patch(cur.id, { height: num(e.target.value) })} />)}
              {field("Format", "ws-fmt", <select id="ws-fmt" className="text-input" value={cur.format} disabled={locked} onChange={(e) => patch(cur.id, { format: e.target.value as WebSlice["format"] })}>
                <option value="png">PNG</option><option value="jpeg">JPEG</option><option value="webp">WebP</option></select>)}
              {field("Quality", "ws-q", <input id="ws-q" className="text-input tabular" type="number" min={1} max={100} value={cur.quality} disabled={locked} onChange={(e) => patch(cur.id, { quality: num(e.target.value) })} />)}
            </div>)}
            <div style={{ display: "flex", gap: 8 }}>
              <button type="button" className="btn btn-secondary" disabled={locked || !cur} onClick={del}>Delete</button>
              <button type="button" className="btn btn-secondary" disabled={locked || !cur}
                onClick={() => { if (!cur) return; const s = cur; void run("Comparing", async () => {
                  const r = await onCompare(s); setShots(r);
                  setShotKey(`${s.id} ${s.x} ${s.y} ${s.width} ${s.height} ${s.format} ${s.quality}`);
                  return `Compared ${r.length} formats`; }); }}>
                {work === "Comparing" ? "Comparing" : "Compare"}</button>
            </div>
          </div>
        </div>
        {fresh && (<div style={{ display: "flex", gap: 12, marginTop: 12, flexWrap: "wrap" }} aria-live="polite">
          {fresh.map((c) => (
            <figure key={c.format} style={{ margin: 0, textAlign: "center" }}>
              <img src={c.url} alt={`${c.format} preview`} width={120} height={120}
                style={{ width: 220, height: 155, objectFit: "contain", borderRadius: 6, border: "1px solid var(--border-subtle)" }} />
              <figcaption className="meta-dim tabular">{c.format} · {fb(c.bytes)}</figcaption>
            </figure>))}
        </div>)}
        {(status || error || work) && (
          <p className="meta-dim" role="status" style={error ? { color: "#e5484d" } : undefined}>{error ? `Error ${error}` : work ? `${work} please wait` : status}</p>)}
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={locked || items.length === 0}
          onClick={() => { const list = items; void run("Saving", async () => { await onSave(list); return "Slices saved to document"; }); }}>
          {work === "Saving" ? "Saving" : "Save slices to document"}</button>
        <button type="button" className="btn btn-secondary" disabled={locked || !cur}
          onClick={() => { if (!cur) return; const list = [cur]; void run("Exporting", async () => {
            const w = await onExport(list); return w ? `Exported ${w}` : "Export canceled"; }); }}>
          {work === "Exporting" ? "Exporting" : "Export selected"}</button>
        <button type="button" className="btn btn-secondary" disabled={locked || items.length === 0}
          onClick={() => { const list = items; void run("Exporting", async () => {
            const w = await onExport(list); return w ? `Exported ${w}` : "Export canceled"; }); }}>
          Export all</button>
        <button type="button" className="btn btn-primary" disabled={locked} onClick={onClose}>Close</button>
      </div>
    </dialog>
  );
};
