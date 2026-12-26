import React, { useEffect, useMemo, useRef, useState } from "react";

export interface PathAnchor {
  x: number; y: number;
  handleInX: number; handleInY: number;
  handleOutX: number; handleOutY: number;
}

export interface PathEditorDialogProps {
  name: string; width: number; height: number;
  points: PathAnchor[]; closed: boolean; preview?: string; busy: boolean;
  onClose: () => void;
  onApply: (points: PathAnchor[], closed: boolean) => Promise<void>;
}

const LIMIT = 100000;
const MIN_OPEN = 2;
const MIN_CLOSED = 3;
const MAX_POINTS = 500;

const clampNum = (v: number): number =>
  Number.isFinite(v) ? Math.min(LIMIT, Math.max(-LIMIT, v)) : 0;
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

function splitCubic(p0: PathAnchor, p1: PathAnchor): { mid: PathAnchor; out0: { x: number; y: number }; in1: { x: number; y: number } } {
  const t = 0.5;
  const ax = lerp(p0.x, p0.handleOutX, t), ay = lerp(p0.y, p0.handleOutY, t);
  const bx = lerp(p0.handleOutX, p1.handleInX, t), by = lerp(p0.handleOutY, p1.handleInY, t);
  const cx = lerp(p1.handleInX, p1.x, t), cy = lerp(p1.handleInY, p1.y, t);
  const dx = lerp(ax, bx, t), dy = lerp(ay, by, t);
  const ex = lerp(bx, cx, t), ey = lerp(by, cy, t);
  return {
    mid: { x: lerp(dx, ex, t), y: lerp(dy, ey, t), handleInX: dx, handleInY: dy, handleOutX: ex, handleOutY: ey },
    out0: { x: ax, y: ay },
    in1: { x: cx, y: cy },
  };
}

export function PathEditorDialog({ name, width, height, points, closed, preview, busy, onClose, onApply }: PathEditorDialogProps): React.ReactElement {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [local, setLocal] = useState<PathAnchor[]>(points);
  const [isClosed, setIsClosed] = useState(closed);
  const [selected, setSelected] = useState(0);
  const [drag, setDrag] = useState<{ index: number; part: "p" | "in" | "out" } | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLocal(points); setIsClosed(closed); setSelected(0); setError(null);
  }, [points, closed]);
  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
  }, []);

  const r = Math.max(width, height) / 120;
  const hr = r * 0.7;

  const d = useMemo(() => {
    if (local.length === 0) return "";
    let s = `M ${local[0].x} ${local[0].y}`;
    for (let i = 1; i < local.length; i += 1) {
      const a = local[i - 1], b = local[i];
      s += ` C ${a.handleOutX} ${a.handleOutY}, ${b.handleInX} ${b.handleInY}, ${b.x} ${b.y}`;
    }
    if (isClosed && local.length > 1) {
      const a = local[local.length - 1], b = local[0];
      s += ` C ${a.handleOutX} ${a.handleOutY}, ${b.handleInX} ${b.handleInY}, ${b.x} ${b.y} Z`;
    }
    return s;
  }, [local, isClosed]);

  const toSvg = (clientX: number, clientY: number): { x: number; y: number } => {
    const ctm = svgRef.current?.getScreenCTM();
    if (!ctm) return { x: 0, y: 0 };
    const pt = new DOMPoint(clientX, clientY).matrixTransform(ctm.inverse());
    return { x: clampNum(pt.x), y: clampNum(pt.y) };
  };

  const patchPoint = (index: number, patch: Partial<PathAnchor>): void => {
    setLocal((prev) => prev.map((p, i) => (i === index ? { ...p, ...patch } : p)));
  };

  const onMove = (e: React.PointerEvent<SVGSVGElement>): void => {
    if (!drag || busy) return;
    const { x, y } = toSvg(e.clientX, e.clientY);
    const i = drag.index;
    const p=local[i];
    patchPoint(i, drag.part === "p" ? { x, y, handleInX:clampNum(p.handleInX+x-p.x),handleInY:clampNum(p.handleInY+y-p.y),
      handleOutX:clampNum(p.handleOutX+x-p.x),handleOutY:clampNum(p.handleOutY+y-p.y) } : drag.part === "in" ? { handleInX: x, handleInY: y } : { handleOutX: x, handleOutY: y });
  };

  const beginDrag = (index: number, part: "p" | "in" | "out") => (e: React.PointerEvent<SVGCircleElement>): void => {
    if (busy) return;
    setSelected(index); setDrag({ index, part });
    e.currentTarget.setPointerCapture(e.pointerId); e.stopPropagation();
  };

  const hasNext = local.length > 1 && (isClosed || selected < local.length - 1);

  const addMidpoint = (): void => {
    if (!hasNext || busy) return;
    if (local.length >= MAX_POINTS) { setError(`Maximum ${MAX_POINTS} points.`); return; }
    const j = isClosed ? (selected + 1) % local.length : selected + 1;
    const { mid, out0, in1 } = splitCubic(local[selected], local[j]);
    setLocal((prev) => {
      const next = prev.map((p) => ({ ...p }));
      next[selected] = { ...next[selected], handleOutX: out0.x, handleOutY: out0.y };
      next[j] = { ...next[j], handleInX: in1.x, handleInY: in1.y };
      next.splice(selected + 1, 0, mid);
      return next;
    });
    setSelected(selected + 1); setError(null);
  };

  const deletePoint = (): void => {
    if (busy || local.length === 0) return;
    const min = isClosed ? MIN_CLOSED : MIN_OPEN;
    if (local.length <= min) {
      setError(isClosed ? `Closed paths need at least ${MIN_CLOSED} points.` : `Paths need at least ${MIN_OPEN} points.`);
      return;
    }
    setLocal((prev) => prev.filter((_, i) => i !== selected));
    setSelected((s) => Math.max(0, Math.min(s, local.length - 2))); setError(null);
  };

  const resetHandles = (): void => {
    if (busy || local.length === 0) return;
    const p = local[selected];
    patchPoint(selected, { handleInX: p.x, handleInY: p.y, handleOutX: p.x, handleOutY: p.y });
  };

  const validate = (): string | null => {
    if (local.length < MIN_OPEN) return `Paths need at least ${MIN_OPEN} points.`;
    if (local.length > MAX_POINTS) return `Maximum ${MAX_POINTS} points.`;
    if (isClosed && local.length < MIN_CLOSED) return `Closed paths need at least ${MIN_CLOSED} points.`;
    for (const p of local) {
      for (const v of [p.x, p.y, p.handleInX, p.handleInY, p.handleOutX, p.handleOutY]) {
        if (!Number.isFinite(v) || Math.abs(v) > LIMIT) return `Coordinates must be within ±${LIMIT}.`;
      }
    }
    return null;
  };

  const handleApply = async (): Promise<void> => {
    const problem = validate();
    if (problem) { setError(problem); return; }
    setError(null);
    try {
      await onApply(local.map((p) => ({ ...p })), isClosed);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Apply failed.");
    }
  };

  const sel = local[selected];
  const numField = (id: string, label: string, value: number | undefined, set: (v: number) => void): React.ReactElement => (
    <div>
      <label className="field-label" htmlFor={id}>{label}</label>
      <input id={id} className="text-input" type="number" min={-LIMIT} max={LIMIT} step="any"
        disabled={busy || value === undefined} value={value ?? ""}
        onChange={(e) => {
          const v = Number(e.target.value);
          if (!Number.isFinite(v)) return;
          if (Math.abs(v) > LIMIT) { setError(`Coordinates must be within ±${LIMIT}.`); return; }
          setError(null); set(clampNum(v));
        }} />
    </div>
  );

  const seg = (p: PathAnchor, key: string, x2: number, y2: number): React.ReactElement => (
    <line key={key} x1={p.x} y1={p.y} x2={x2} y2={y2} stroke="var(--ink-primary)" strokeWidth={1} vectorEffect="non-scaling-stroke" opacity={0.6} />
  );
  const dot = (index: number, part: "p" | "in" | "out", cx: number, cy: number, rr: number, anchor: boolean): React.ReactElement => (
    <circle cx={cx} cy={cy} r={rr} fill={anchor ? (index === selected ? "var(--accent-focus)" : "var(--ink-primary)") : "none"}
      stroke={anchor ? "#fff" : "var(--ink-primary)"} strokeWidth={1.5} vectorEffect="non-scaling-stroke"
      style={{ cursor: busy ? "default" : anchor ? "grab" : "move" }} onPointerDown={beginDrag(index, part)}
      aria-label={`${anchor ? "Anchor" : part === "in" ? "Handle in" : "Handle out"} ${index + 1}`} />
  );

  return (
    <dialog ref={dialogRef} className="native-dialog" style={{width:780,maxWidth:"94vw",maxHeight:"90vh",overflow:"auto"}} aria-label={`Edit path ${name}`}
      onCancel={(e) => { if (busy) e.preventDefault(); else onClose(); }} onClose={onClose}>
      <div className="dialog-header"><h2 className="dialog-title">Edit path — {name}</h2></div>
      <div className="dialog-body">
        <svg ref={svgRef} viewBox={`0 0 ${width} ${height}`} role="application"
          aria-label="Vector path preview. Drag anchors and handles."
          style={{ width: "100%", height: "auto", maxHeight:"46vh", background: "var(--border-subtle)", border: "1px solid var(--border-subtle)", touchAction: "none" }}
          onPointerMove={onMove} onPointerUp={() => setDrag(null)}>
          <rect x={0} y={0} width={width} height={height} fill="var(--border-subtle)" opacity={0.25} />
          {preview ? <image href={preview} x={0} y={0} width={width} height={height} preserveAspectRatio="none" /> : null}
          {isClosed && d ? <path d={d} fill="var(--accent-focus)" opacity={0.18} stroke="none" /> : null}
          {d ? <path d={d} fill="none" stroke="var(--accent-focus)" strokeWidth={1.75} vectorEffect="non-scaling-stroke" /> : null}
          {local.map((p, i) => (
            <g key={i}>
              {seg(p, `a${i}`, p.handleInX, p.handleInY)}
              {seg(p, `b${i}`, p.handleOutX, p.handleOutY)}
              {dot(i, "in", p.handleInX, p.handleInY, hr, false)}
              {dot(i, "out", p.handleOutX, p.handleOutY, hr, false)}
              {dot(i, "p", p.x, p.y, r, true)}
            </g>
          ))}
        </svg>
        <p aria-live="polite">{local.length} / {MAX_POINTS} points{isClosed ? " · closed" : " · open"} · canvas {width}×{height}</p>
        {error ? <p role="alert" style={{ color: "var(--accent-focus)" }}>{error}</p> : null}
        <div className="form-grid">
          <div>
            <label className="field-label" htmlFor="path-closed">Closed mask</label>
            <input id="path-closed" type="checkbox" checked={isClosed} disabled={busy} onChange={(e) => setIsClosed(e.target.checked)} />
          </div>
          <div>
            <label className="field-label" htmlFor="path-selected">Selected anchor</label>
            <input id="path-selected" className="text-input" type="number" min={1} max={Math.max(local.length, 1)} step={1}
              disabled={busy || local.length === 0} value={local.length === 0 ? "" : selected + 1}
              onChange={(e) => {
                const v = Math.floor(Number(e.target.value)) - 1;
                if (Number.isFinite(v)) setSelected(Math.min(Math.max(v, 0), local.length - 1));
              }} />
          </div>
          {sel ? numField("path-x", "X", sel.x, (v) => patchPoint(selected, { x: v })) : null}
          {sel ? numField("path-y", "Y", sel.y, (v) => patchPoint(selected, { y: v })) : null}
          {sel ? numField("path-in-x", "In X", sel.handleInX, (v) => patchPoint(selected, { handleInX: v })) : null}
          {sel ? numField("path-in-y", "In Y", sel.handleInY, (v) => patchPoint(selected, { handleInY: v })) : null}
          {sel ? numField("path-out-x", "Out X", sel.handleOutX, (v) => patchPoint(selected, { handleOutX: v })) : null}
          {sel ? numField("path-out-y", "Out Y", sel.handleOutY, (v) => patchPoint(selected, { handleOutY: v })) : null}
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" disabled={busy || !hasNext} onClick={addMidpoint}>Add midpoint</button>
          <button type="button" className="btn btn-secondary" disabled={busy || !sel} onClick={resetHandles}>Corner handles</button>
          <button type="button" className="btn btn-secondary" disabled={busy || local.length === 0} onClick={deletePoint}>Delete point</button>
          <button type="button" className="btn btn-secondary" disabled={busy}
            onClick={() => { setLocal(points); setIsClosed(closed); setSelected(0); setError(null); }}>Reset</button>
        </div>
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
        <button type="button" className="btn btn-primary" disabled={busy} onClick={handleApply}>{busy ? "Applying…" : "Apply"}</button>
      </div>
    </dialog>
  );
}
