import React, { useEffect, useRef, useState } from "react";

export interface FillConfig {
  kind: "solid" | "gradient" | "pattern"; color: string; color2: string;
  style: "linear" | "radial"; angle: number; scale: number;
  pattern: "checker" | "stripes" | "dots" | "image";
  stops?: { position: number; hex: string }[];
  tile?: { name: string; width: number; height: number; rgba?: string };
}

interface FillLayerDialogProps {
  initial: FillConfig; editing: boolean; hasSelection: boolean; busy: boolean;
  onClose: () => void; onApply: (config: FillConfig, useSelection: boolean) => Promise<void>;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;
const ERR = { color: "var(--ink-error)", fontSize: 12 } as const;

export function bytesToB64(data: Uint8ClampedArray | Uint8Array): string {
  let bin = "";
  for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode.apply(null, Array.from(data.subarray(i, i + 0x8000)) as number[]);
  return btoa(bin);
}

export function FillLayerDialog({ initial, editing, hasSelection, busy, onClose, onApply }: FillLayerDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const tileCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const [kind, setKind] = useState(initial.kind);
  const [color, setColor] = useState(initial.color);
  const [color2, setColor2] = useState(initial.color2);
  const [style, setStyle] = useState(initial.style);
  const [angleDraft, setAngleDraft] = useState(String(initial.angle));
  const [scaleDraft, setScaleDraft] = useState(String(initial.scale));
  const [pattern, setPattern] = useState(initial.pattern);
  const [stops, setStops] = useState<{ position: number; hex: string }[] | null>(initial.stops ? initial.stops.map((s) => ({ ...s })) : null);
  const [tile, setTile] = useState<NonNullable<FillConfig["tile"]> | undefined>(initial.tile ? { ...initial.tile } : undefined);
  const [useMask, setUseMask] = useState(true);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [loadingTile, setLoadingTile] = useState(false);
  const [tileError, setTileError] = useState<string | null>(null);

  useEffect(() => {
    const d = dialogRef.current;
    if (!d || d.open) return;
    d.showModal();
    return () => { if (d.open) d.close(); };
  }, []);

  const effStops = stops ? [...stops].sort((a, b) => a.position - b.position) : null;
  const previewScale = Math.min(1000, Math.max(1, Number(scaleDraft) || 100));
  const gradList = (effStops ?? [{hex:color,position:0}, {hex:color2,position:1}])
    .map(s => s.hex + " " + ((style === "linear" ? 50 : 0) * (1 - previewScale / 100) + s.position * previewScale) + "%")
    .join(", ");
  let previewStyle: React.CSSProperties = { background: color };
  if (kind === "gradient" && HEX_RE.test(color) && HEX_RE.test(color2)) {
    const g = gradList;
    const a = Number(angleDraft);
    previewStyle = { background: style === "linear" && Number.isFinite(a) ? `linear-gradient(${a+90}deg, ${g})` : `radial-gradient(circle, ${g})` };
  } else if (kind === "pattern" && pattern !== "image" && HEX_RE.test(color) && HEX_RE.test(color2)) {
    const s = Math.max(1, 16 * previewScale / 100);
    if (pattern === "checker") previewStyle = { background: `repeating-conic-gradient(${color} 0 25%, ${color2} 0 50%) 0 0 / ${s * 2}px ${s * 2}px` };
    else if (pattern === "stripes") previewStyle = { background: `repeating-linear-gradient(45deg, ${color} 0 ${s}px, ${color2} ${s}px ${s * 2}px)` };
    else previewStyle = { backgroundColor: color2, backgroundImage: `radial-gradient(circle, ${color} 32%, transparent 36%)`, backgroundSize: `${s}px ${s}px` };
  } else if (kind === "pattern" && pattern === "image") previewStyle = { background: "#808080" };

  useEffect(() => {
    if (kind !== "pattern" || pattern !== "image") return;
    const c = tileCanvasRef.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    ctx.clearRect(0, 0, c.width, c.height);
    if (!tile?.rgba || !tile.width || !tile.height) return;
    try {
      const bin = atob(tile.rgba);
      const bytes = new Uint8ClampedArray(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      const off = document.createElement("canvas");
      off.width = tile.width; off.height = tile.height;
      const octx = off.getContext("2d");
      if (!octx) return;
      octx.putImageData(new ImageData(bytes, tile.width, tile.height), 0, 0);
      const pat = ctx.createPattern(off, "repeat");
      if (!pat) return;
      const factor = Math.max(0.01, Number(scaleDraft) / 100 || 1);
      pat.setTransform(new DOMMatrix().scale(factor));
      ctx.fillStyle = pat;
      ctx.fillRect(0, 0, c.width, c.height);
    } catch { /* cleared canvas + label below covers it */ }
  }, [kind, pattern, tile, scaleDraft]);

  async function importTile(file: File) {
    setTileError(null);
    if (file.type !== "image/png" && file.type !== "image/jpeg") { setTileError("Only PNG or JPEG tiles are supported."); return; }
    setLoadingTile(true);
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      await new Promise<void>((resolve, reject) => { img.onload = () => resolve(); img.onerror = () => reject(new Error("decode")); img.src = url; });
      const fit = Math.min(1, 512 / Math.max(img.naturalWidth, img.naturalHeight));
      const w = Math.max(1, Math.round(img.naturalWidth * fit));
      const h = Math.max(1, Math.round(img.naturalHeight * fit));
      const cv = document.createElement("canvas");
      cv.width = w; cv.height = h;
      const ctx = cv.getContext("2d");
      if (!ctx) throw new Error("canvas");
      ctx.drawImage(img, 0, 0, w, h);
      setTile({ name: file.name, width: w, height: h, rgba: bytesToB64(ctx.getImageData(0, 0, w, h).data) });
    } catch { setTileError("Could not decode that image file."); }
    finally { URL.revokeObjectURL(url); setLoadingTile(false); }
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (busy || loadingTile) return;
    const next: Record<string, string> = {};
    if (!HEX_RE.test(color)) next.color = "Use #rrggbb.";
    if (kind !== "solid") {
      if (!HEX_RE.test(color2)) next.color2 = "Use #rrggbb.";
      const sc = Number(scaleDraft);
      if (!Number.isFinite(sc) || sc < 1 || sc > 1000) next.scale = "Scale must be 1–1000%.";
      if (kind === "gradient") {
        const a = Number(angleDraft);
        if (style === "linear" && (!Number.isFinite(a) || a < -180 || a > 180)) next.angle = "Angle must be -180–180°.";
        if (stops && (stops.length < 2 || stops.length > 32)) next.stops = "Keep 2–32 stops.";
        else if (stops && stops.some((s) => !HEX_RE.test(s.hex) || !Number.isFinite(s.position) || s.position < 0 || s.position > 1)) next.stops = "Each stop needs #rrggbb and offset 0–1.";
      } else if (pattern === "image" && !tile?.rgba) next.tile = "Import a PNG or JPEG tile, or pick a built-in pattern.";
    }
    setErrors(next);
    if (Object.keys(next).length > 0) return;
    const config: FillConfig = { kind, color, color2, style, angle: kind === "gradient" && style === "linear" ? Number(angleDraft) : initial.angle, scale: kind === "solid" ? initial.scale : Number(scaleDraft), pattern };
    if (kind === "gradient" && effStops) config.stops = effStops;
    if (kind === "pattern" && pattern === "image" && tile) config.tile = { ...tile };
    setSubmitError(null);
    try { await onApply(config, !editing && hasSelection ? useMask : false); }
    catch (err) { setSubmitError(err instanceof Error ? err.message : "Apply failed."); }
  }

  return (
    <dialog ref={dialogRef} className="native-dialog" aria-labelledby="fill-layer-title" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={handleSubmit}>
        <div className="dialog-header"><h2 id="fill-layer-title" className="dialog-title">{editing ? "Edit Fill Layer" : "New Fill Layer"}</h2></div>
        <div className="dialog-body" style={{maxHeight:"65vh",overflowY:"auto"}}>
          {!(kind === "pattern" && pattern === "image") && <div role="img" aria-label="Fill preview" style={{ height: 56, borderRadius: 6, border: "1px solid var(--border, #444)", marginBottom: 8, ...previewStyle }} />}
          {kind === "pattern" && pattern === "image" && tile && !tile.rgba && <p style={{ margin: "0 0 8px", fontSize: 12 }}>Embedded tile “{tile.name}” ({tile.width}×{tile.height}) is unavailable. Import a replacement.</p>}
          {kind === "pattern" && pattern === "image" && <canvas ref={tileCanvasRef} width={232} height={40} style={{ width: "100%", height: 40, borderRadius: 6, marginBottom: 8 }} />}
          <div className="form-grid">
            <label htmlFor="fill-kind" className="field-label">Type</label>
            <select id="fill-kind" className="text-input" disabled={busy} value={kind} onChange={(e) => setKind(e.target.value as FillConfig["kind"])}><option value="solid">Solid</option><option value="gradient">Gradient</option><option value="pattern">Pattern</option></select>
            {!(kind === "gradient" && stops) && !(kind === "pattern" && pattern === "image") && <>
            <label htmlFor="fill-color" className="field-label">Color</label>
            <input id="fill-color" className="text-input" type="color" disabled={busy} value={HEX_RE.test(color) ? color : "#000000"} onChange={(e) => setColor(e.target.value)} />
            {errors.color && <span role="alert" style={ERR}>{errors.color}</span>}
            {kind !== "solid" && (<><label htmlFor="fill-color2" className="field-label">{kind === "gradient" ? "End color" : "Second color"}</label><input id="fill-color2" className="text-input" type="color" disabled={busy} value={HEX_RE.test(color2) ? color2 : "#ffffff"} onChange={(e) => setColor2(e.target.value)} />{errors.color2 && <span role="alert" style={ERR}>{errors.color2}</span>}</>)}
            </>}
            {kind === "gradient" && (<>
              <label htmlFor="fill-style" className="field-label">Shape</label>
              <select id="fill-style" className="text-input" disabled={busy} value={style} onChange={(e) => setStyle(e.target.value as FillConfig["style"])}><option value="linear">Linear</option><option value="radial">Radial</option></select>
              {style === "linear" && (<><label htmlFor="fill-angle" className="field-label">Angle (°)</label><input id="fill-angle" className="text-input" type="number" min={-180} max={180} step="any" disabled={busy} value={angleDraft} onChange={(e) => setAngleDraft(e.target.value)} />{errors.angle && <span role="alert" style={ERR}>{errors.angle}</span>}</>)}
              <label htmlFor="fill-scale" className="field-label">Scale (%)</label>
              <input id="fill-scale" className="text-input" type="number" min={1} max={1000} step={1} disabled={busy} value={scaleDraft} onChange={(e) => setScaleDraft(e.target.value)} />
              {errors.scale && <span role="alert" style={ERR}>{errors.scale}</span>}
              {stops ? (<><span className="field-label">Stops ({stops.length})</span><div style={{ display: "grid", gap: 4 }}>
                {stops.map((s, i) => (
                  <div key={i} style={{ display: "flex", gap: 4, alignItems: "center" }}>
                    <input className="text-input" type="color" aria-label={`Stop ${i + 1} color`} disabled={busy} value={HEX_RE.test(s.hex) ? s.hex : "#000000"} onChange={(e) => setStops((p) => p!.map((q, j) => (j === i ? { ...q, hex: e.target.value } : q)))} />
                    <input className="text-input" type="number" aria-label={`Stop ${i + 1} offset`} min={0} max={1} step={0.01} disabled={busy} value={String(s.position)} style={{ width: 72 }} onChange={(e) => setStops((p) => p!.map((q, j) => (j === i ? { ...q, position: Number(e.target.value) } : q)))} />
                    <button type="button" className="btn btn-secondary" disabled={busy || stops.length <= 2} onClick={() => setStops((p) => p!.filter((_, j) => j !== i))} aria-label={`Remove stop ${i + 1}`}>−</button>
                  </div>))}
                <div style={{ display: "flex", gap: 4 }}><button type="button" className="btn btn-secondary" disabled={busy || stops.length >= 32} onClick={() => setStops((p) => (p && p.length < 32 ? [...p, { position: 1, hex: color2 }] : p))}>Add stop</button><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => { if (effStops?.length) { setColor(effStops[0].hex); setColor2(effStops[effStops.length-1].hex); } setStops(null); }}>Two colors</button></div>
              </div>{errors.stops && <span role="alert" style={ERR}>{errors.stops}</span>}</>) : (<><span className="field-label">Stops</span><button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setStops([{ position: 0, hex: color }, { position: 1, hex: color2 }])}>Customize stops</button></>)}
            </>)}
            {kind === "pattern" && (<>
              <label htmlFor="fill-pattern" className="field-label">Pattern</label>
              <select id="fill-pattern" className="text-input" disabled={busy} value={pattern} onChange={(e) => setPattern(e.target.value as FillConfig["pattern"])}><option value="checker">Checker</option><option value="stripes">Stripes</option><option value="dots">Dots</option><option value="image">Image tile</option></select>
              <label htmlFor="fill-pscale" className="field-label">Scale (%)</label>
              <input id="fill-pscale" className="text-input" type="number" min={1} max={1000} step={1} disabled={busy} value={scaleDraft} onChange={(e) => setScaleDraft(e.target.value)} />
              {errors.scale && <span role="alert" style={ERR}>{errors.scale}</span>}
              {pattern === "image" && (<><label htmlFor="fill-tile" className="field-label">Tile file (up to 512 px)</label><input id="fill-tile" className="text-input" type="file" accept="image/png,image/jpeg" disabled={busy || loadingTile} onChange={(e) => { const f = e.target.files?.[0]; if (f) void importTile(f); }} />{tile && <span style={{ fontSize: 12 }}>{tile.name} · {tile.width}×{tile.height}{tile.rgba ? "" : " · bytes unavailable"}</span>}{(errors.tile || tileError) && <span role="alert" style={ERR}>{errors.tile ?? tileError}</span>}</>)}
            </>)}
            {!editing && hasSelection && (<><span className="field-label">Mask</span><label htmlFor="fill-mask" style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}><input id="fill-mask" type="checkbox" disabled={busy} checked={useMask} onChange={(e) => setUseMask(e.target.checked)} />Use selection as layer mask</label></>)}
          </div>
          {submitError && <p role="alert" style={ERR}>{submitError}</p>}
        </div>
        <div className="dialog-footer"><button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button><button type="submit" className="btn btn-primary" disabled={busy || loadingTile}>{busy ? "Applying…" : editing ? "Apply" : "Create"}</button></div>
      </form>
    </dialog>
  );
}
