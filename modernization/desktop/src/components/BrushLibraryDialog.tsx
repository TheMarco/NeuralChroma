import React, { useEffect, useMemo, useRef, useState } from "react";
import type { AbrBrushTip } from "../protocol";
import type { LibraryBrush } from "../utils/brushLibrary";
import {
  dabOpacity,
  dabSize,
  decodeMaskToCanvas,
  drawDemoStroke,
  paintPaper,
  scaleDiameterToPad,
  spacingStepPx,
  stampDab,
  SCRATCH_MAX_WALK,
  type ScratchSettings,
} from "../utils/tipPreview";
import "./BrushLibraryDialog.css";

interface BrushLibraryDialogProps {
  brushes: LibraryBrush[];
  notice?: string;
  onDefine?: () => void;
  onRound: () => void;
  activeId: string | null;
  busy: boolean;
  onClose: () => void;
  onImport: () => Promise<void>;
  onSelect: (brush: LibraryBrush) => Promise<void>;
  onRemove: (id: string) => Promise<void>;
}

const PAGE_SIZE = 48;

const FAV_KEY = "nc-brush-favorites-v1";

function loadFavoriteIds(): Set<string> {
  try {
    if (typeof localStorage === "undefined") return new Set();
    const raw = localStorage.getItem(FAV_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    return new Set(Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : []);
  } catch {
    return new Set();
  }
}

const clamp = (v: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Number.isFinite(v) ? v : lo));

interface Draft {
  name: string;
  diameter: number;
  spacingPct: number;
  opacityPct: number;
  angle: number;
  roundness: number;
  hardness: number;
  scatterPct: number;
  sizeJitter: number;
  opacityJitter: number;
  pressureSize: boolean;
  pressureOpacity: boolean;
  transfer: import("../utils/brushLibrary").BrushTransfer;
}

function toDraft(b: LibraryBrush): Draft {
  const tip: AbrBrushTip = b;
  const rawDiameter = tip.diameter ?? tip.width ?? 32;
  const rawSpacing = tip.spacing ?? 0.25;
  return {
    name: tip.name ?? "",
    diameter: clamp(Math.round(rawDiameter), 1, 1000),
    spacingPct: clamp(Math.round(rawSpacing * 100), 2, 400),
    opacityPct: clamp(Math.round((b.opacity ?? 1) * 100), 1, 100),
    angle: clamp(Math.round(tip.angle ?? 0), -360, 360),
    roundness: clamp(Math.round(tip.roundness ?? 100), 5, 100),
    hardness: clamp(Math.round(tip.hardness ?? 75), 0, 100),
    scatterPct: clamp(Math.round(tip.scatter ?? 0), 0, 1000),
    sizeJitter: clamp(Math.round(tip.sizeJitter ?? 0), 0, 100),
    opacityJitter: clamp(Math.round(tip.opacityJitter ?? 0), 0, 100),
    pressureSize: b.pressureSize ?? true,
    pressureOpacity: b.pressureOpacity ?? false,
    transfer: b.transfer ?? {sizeMin:0, sizeMid:50, opacityMin:0, opacityMid:50, tiltAngle:false, tiltSize:false},
  };
}

function applyDraft(b: LibraryBrush, d: Draft): LibraryBrush {
  return {
    ...b,
    name: d.name.trim() || b.name,
    diameter: clamp(Math.round(d.diameter), 1, 1000),
    spacing: clamp(d.spacingPct, 2, 400) / 100,
    opacity: clamp(d.opacityPct, 1, 100) / 100,
    angle: clamp(Math.round(d.angle), -360, 360),
    roundness: clamp(Math.round(d.roundness), 5, 100),
    hardness: clamp(d.hardness, 0, 100),
    scatter: clamp(d.scatterPct, 0, 1000),
    sizeJitter: clamp(d.sizeJitter, 0, 100),
    opacityJitter: clamp(d.opacityJitter, 0, 100),
    pressureSize: d.pressureSize,
    pressureOpacity: d.pressureOpacity,
    transfer: d.transfer,
  };
}

function toScratch(d: Draft): ScratchSettings {
  return {
    diameter: d.diameter,
    spacing: d.spacingPct / 100,
    opacity: d.opacityPct / 100,
    angle: d.angle,
    roundness: d.roundness,
    pressureSize: d.pressureSize,
    pressureOpacity: d.pressureOpacity,
    sizeMin: d.transfer.sizeMin,
    sizeMid: d.transfer.sizeMid,
    opacityMin: d.transfer.opacityMin,
    opacityMid: d.transfer.opacityMid,
  };
}

export const BrushLibraryDialog: React.FC<BrushLibraryDialogProps> = ({
  brushes,
  notice,
  onRound, onDefine,
  activeId,
  busy,
  onClose,
  onImport,
  onSelect,
  onRemove,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [query, setQuery] = useState("");
  const [pack, setPack] = useState<string>("all");
  const [page, setPage] = useState(() => Math.max(0, Math.floor(brushes.findIndex((b) => b.id === activeId) / PAGE_SIZE)));
  const [selectedId, setSelectedId] = useState<string | null>(
    brushes.find((b) => b.id === activeId)?.id ?? brushes[0]?.id ?? null,
  );
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(() => {
    const first = brushes.find((b) => b.id === activeId) ?? brushes[0];
    return first ? toDraft(first) : null;
  });
  const [favs, setFavs] = useState<Set<string>>(loadFavoriteIds);
  const [favOnly, setFavOnly] = useState(false);
  const [padStatus, setPadStatus] = useState("");
  const padRef = useRef<HTMLCanvasElement | null>(null);
  const tipCache = useRef<{ id: string; canvas: HTMLCanvasElement | null } | null>(null);
  const lastPoint = useRef<{ x: number; y: number; carry: number } | null>(null);
  const mountedRef = useRef(true);

  // Mounted only while open: show modal on mount, Esc cancels.
  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  useEffect(() => { mountedRef.current = true; return () => { mountedRef.current = false; }; }, []);

  // A new tip gets a fresh pad so a stale tip can never paint here.
  useEffect(() => {
    lastPoint.current = null;
    tipCache.current = null;
    try {
      const canvas = padRef.current;
      const ctx = typeof CanvasRenderingContext2D === "undefined" ? null : canvas?.getContext("2d");
      if (canvas && ctx) paintPaper(ctx, canvas.width, canvas.height);
    } catch {
      // Canvas unavailable (e.g. headless test env): pad stays blank.
    }
    setPadStatus("");
  }, [selectedId]);

  const packs = useMemo(() => {
    const set = new Set<string>();
    for (const b of brushes) if (b.pack) set.add(b.pack);
    return [...set].sort((a, b2) => a.localeCompare(b2));
  }, [brushes]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return brushes.filter((b) => {
      if (pack !== "all" && b.pack !== pack) return false;
      if (favOnly && !favs.has(b.id)) return false;
      if (q && !(b.name ?? "").toLowerCase().includes(q)) return false;
      return true;
    });
  }, [brushes, pack, query, favOnly, favs]);

  const pageCount = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, pageCount - 1);
  const pageItems = filtered.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE);

  const previous = useRef(brushes);
  useEffect(() => {
    if (brushes.length > previous.current.length) {
      setQuery("");
      setPack("all");
      setPage(0);
      setSelectedId(brushes[0].id);
      setDraft(toDraft(brushes[0]));
      setConfirmRemoveId(null);
      setError("");
    }
    previous.current = brushes;
  }, [brushes]);

  const selected: LibraryBrush | null =
    brushes.find((b) => b.id === selectedId) ?? null;

  const toggleFav = (id: string) => {
    const next = new Set(favs);
    if (next.has(id)) next.delete(id);
    else next.add(id);
    try {
      localStorage.setItem(FAV_KEY, JSON.stringify([...next]));
    } catch {
      // Private mode etc: favorites just don't persist.
    }
    setFavs(next);
  };

  const getTipCanvas = () => {
    if (!selected || !selected.sampled) return null;
    if (tipCache.current?.id !== selected.id) {
      tipCache.current = {
        id: selected.id,
        canvas: decodeMaskToCanvas(selected.mask ?? null, selected.width, selected.height),
      };
    }
    return tipCache.current.canvas;
  };

  const paintAt = (x: number, y: number, pressure: number, tip: HTMLCanvasElement | null) => {
    const canvas = padRef.current;
    if (!canvas || !draft) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const s = toScratch(draft);
    const display = scaleDiameterToPad(draft.diameter, canvas.width);
    stampDab(ctx, tip, x, y, dabSize(display, s, pressure), dabOpacity(s, pressure), {
      angleDeg: draft.angle,
      roundnessPct: draft.roundness,
    });
  };

  const padPoint = (e: React.PointerEvent) => {
    const canvas = padRef.current;
    if (!canvas) return null;
    const rect = canvas.getBoundingClientRect();
    const sx = canvas.width / Math.max(1, rect.width || canvas.width);
    const sy = canvas.height / Math.max(1, rect.height || canvas.height);
    return { x: (e.clientX - rect.left) * sx, y: (e.clientY - rect.top) * sy };
  };

  const penPressure = (e: React.PointerEvent) => (e.pressure > 0 ? e.pressure : 0.5);

  const onPadDown = (e: React.PointerEvent) => {
    if (disabled || !selected || !draft) return;
    (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
    const p = padPoint(e);
    if (!p) return;
    lastPoint.current = { ...p, carry: 0 };
    paintAt(p.x, p.y, penPressure(e), getTipCanvas());
    if (mountedRef.current) setPadStatus("Pen preview \u00b7 live pointer pressure.");
  };

  const onPadMove = (e: React.PointerEvent) => {
    if (e.buttons === 0 || !lastPoint.current || disabled || !draft) return;
    const canvas = padRef.current;
    const p = padPoint(e);
    if (!canvas || !p) return;
    const display = scaleDiameterToPad(draft.diameter, canvas.width);
    const step = spacingStepPx(display, draft.spacingPct / 100);
    const from = lastPoint.current;
    const dx = p.x - from.x;
    const dy = p.y - from.y;
    const dist = Math.hypot(dx, dy);
    const tip = getTipCanvas();
    const pressure = penPressure(e);
    let d = step - from.carry;
    let n = 0;
    let last = 0;
    const ux = dist > 0 ? dx / dist : 0;
    const uy = dist > 0 ? dy / dist : 0;
    while (d <= dist && n < SCRATCH_MAX_WALK) {
      paintAt(from.x + ux * d, from.y + uy * d, pressure, tip);
      last = d;
      d += step;
      n++;
    }
    lastPoint.current = { x: p.x, y: p.y, carry: (n > 0 ? dist - last : from.carry + dist) % step };
  };

  const onPadUp = () => { lastPoint.current = null; };

  const runDemo = () => {
    const canvas = padRef.current;
    if (!canvas || !selected || !draft) return;
    const display = scaleDiameterToPad(draft.diameter, canvas.width);
    const n = drawDemoStroke(canvas, getTipCanvas(), toScratch(draft), display);
    if (!mountedRef.current) return;
    setPadStatus(n > 0 ? `Demo stroke \u00b7 ${n} dabs (simulated pressure ramp)` : "Scratchpad preview is unavailable in this view.");
  };

  const clearPad = () => {
    const canvas = padRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (ctx) paintPaper(ctx, canvas.width, canvas.height);
    lastPoint.current = null;
    if (mountedRef.current) setPadStatus("Scratchpad cleared.");
  };

  const pick = (b: LibraryBrush) => {
    setError("");
    setSelectedId(b.id);
    setDraft(toDraft(b));
    setConfirmRemoveId(null);
  };

  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((d) => (d ? { ...d, [key]: value } : d));

  const onGridKeys = (e: React.KeyboardEvent) => {
    const keys = ["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"];
    if (!keys.includes(e.key)) return;
    const grid = gridRef.current;
    if (!grid) return;
    const buttons = [...grid.querySelectorAll<HTMLButtonElement>("button[data-brush-id]")];
    const idx = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (idx < 0) return;
    e.preventDefault();
    const cols = getComputedStyle(grid).gridTemplateColumns.split(" ").length;
    let next = idx;
    if (e.key === "ArrowRight") next = idx + 1;
    if (e.key === "ArrowLeft") next = idx - 1;
    if (e.key === "ArrowDown") next = idx + cols;
    if (e.key === "ArrowUp") next = idx - cols;
    buttons[clamp(next, 0, buttons.length - 1)]?.focus();
  };

  const handleSaveUse = async (tip = selected, settings = draft) => {
    if (!tip || !settings || busy || saving) return;
    setSaving(true);
    try {
      await onSelect(applyDraft(tip, settings));
    } catch (err) {
      setError("Could not save brush. " + String(err));
    } finally {
      setSaving(false);
    }
  };

  const handleRemove = async (id: string) => {
    if (confirmRemoveId !== id) {
      setConfirmRemoveId(id);
      return;
    }
    setSaving(true);
    try {
      await onRemove(id);
      setConfirmRemoveId((cur) => (cur === id ? null : cur));
      if (selectedId === id) {
        const next = brushes.find((b) => b.id !== id) ?? null;
        setSelectedId(next?.id ?? null);
        setDraft(next ? toDraft(next) : null);
      }
    } catch (err) {
      setError("Could not remove brush. " + String(err));
    } finally {
      setSaving(false);
    }
  };

  const disabled = busy || saving;
  const generatedTip = selected && selected.sampled === false;

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog brush-lib-dialog"
      aria-labelledby="brush-lib-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) onClose();
      }}
    >
      <div className="dialog-header brush-lib-header">
        <h2 id="brush-lib-title" className="dialog-title">
          Brush Library
        </h2>
        <button type="button" className="icon-btn" aria-label="Close brush library" onClick={onClose} disabled={disabled}>
          ✕
        </button>
      </div>

      <div className="dialog-body brush-lib-body">
        <div className="brush-lib-toolbar">
          <input
            type="search"
            className="text-input brush-lib-search"
            placeholder="Search tips…"
            aria-label="Search brush tips"
            value={query}
            onChange={(e) => { setQuery(e.target.value); setPage(0); }}
          />
          <select
            className="text-input"
            aria-label="Filter by pack"
            value={pack}
            onChange={(e) => { setPack(e.target.value); setPage(0); }}
          >
            <option value="all">All packs ({brushes.length})</option>
            {packs.map((p) => (
              <option key={p} value={p}>
                {p} ({brushes.filter((b) => b.pack === p).length})
              </option>
            ))}
          </select>
          <label className="brush-lib-fav-filter">
            <input
              type="checkbox"
              aria-label="Show favorites only"
              checked={favOnly}
              disabled={disabled}
              onChange={(e) => { setFavOnly(e.target.checked); setPage(0); }}
            />
            ★ Favorites
          </label>
          {onDefine && <button type="button" className="btn btn-secondary btn-xs" disabled={disabled} onClick={onDefine}>Define / export…</button>}
          <button type="button" className="btn btn-secondary btn-xs" onClick={onRound} disabled={disabled}>Round brush</button>
          <button type="button" className="btn btn-secondary btn-xs" onClick={() => void onImport()} disabled={disabled}>
            Import .abr…
          </button>
        </div>

        {(error || notice) && <div className="brush-lib-status" role="status">{error || notice}</div>}
        <div className="brush-lib-columns">
        <div className="brush-lib-browser">
        {filtered.length === 0 ? (
          <div className="brush-lib-empty">
            <p>{brushes.length ? "No tips match this search." : "Import a Photoshop .abr pack to start your brush library."}</p>
            <button type="button" className="btn btn-primary btn-xs" onClick={() => void onImport()} disabled={disabled}>
              Import a brush pack
            </button>
          </div>
        ) : (
          <>
            <div ref={gridRef} className="brush-lib-grid" role="listbox" aria-label="Brush tips" onKeyDown={onGridKeys}>
              {pageItems.map((b) => {
                const isActive = b.id === activeId;
                const isSel = b.id === selectedId;
                const isFav = favs.has(b.id);
                return (
                  <div key={b.id} className="brush-lib-cell">
                    <button
                      type="button"
                      data-brush-id={b.id}
                      role="option"
                      disabled={disabled}
                      aria-label={b.name}
                      aria-selected={isSel}
                      title={`${b.name} — ${b.pack}`}
                      className={`brush-lib-thumb ${isSel ? "is-selected" : ""} ${isActive ? "is-active" : ""}`}
                      onClick={() => { if (!isSel) pick(b); }}
                      onDoubleClick={() => void handleSaveUse(b, isSel ? draft : toDraft(b))}
                    >
                      <img src={b.dataUrl} alt="" draggable={false} />
                    </button>
                    <span className="brush-lib-cell-name" title={b.name}>
                      {b.name}
                    </span>
                    <button
                      type="button"
                      className={`brush-lib-star${isFav ? " is-fav" : ""}`}
                      aria-pressed={isFav}
                      aria-label={isFav ? `Unstar ${b.name}` : `Star ${b.name}`}
                      title={isFav ? "Remove from favorites" : "Add to favorites"}
                      onClick={(e) => { e.stopPropagation(); toggleFav(b.id); }}
                      disabled={disabled}
                    >
                      {isFav ? "★" : "☆"}
                    </button>
                    <button
                      type="button"
                      className="brush-lib-remove"
                      aria-label={confirmRemoveId === b.id ? `Confirm remove ${b.name}` : `Remove ${b.name}`}
                      title={confirmRemoveId === b.id ? "Click again to confirm" : "Remove brush"}
                      onClick={() => void handleRemove(b.id)}
                      disabled={disabled}
                    >
                      {confirmRemoveId === b.id ? "Confirm?" : "✕"}
                    </button>
                  </div>
                );
              })}
            </div>
            <div className="brush-lib-pager">
              <button type="button" className="btn btn-secondary btn-xs" disabled={safePage === 0} onClick={() => setPage(safePage - 1)}>
                ← Prev
              </button>
              <span className="meta-dim tabular" aria-live="polite">
                Page {safePage + 1} / {pageCount} · {filtered.length} tips
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={safePage >= pageCount - 1}
                onClick={() => setPage(safePage + 1)}
              >
                Next →
              </button>
            </div>
          </>
        )}

        </div>
        {selected && draft ? (
          <section className="brush-lib-editor" aria-label="Selected tip preset">
            <div className="brush-lib-preview-row">
              <div className="brush-lib-preview" aria-label="Tip preview on neutral dark ground">
                {generatedTip ? (
                  <span className="brush-lib-generated" style={{
                    background: "radial-gradient(closest-side, white " + draft.hardness + "%, transparent 100%)",
                    transform: "rotate(" + -draft.angle + "deg) scaleY(" + draft.roundness / 100 + ")",
                  }} />
                ) : (
                  <img src={selected.dataUrl} alt={selected.name + " preview"} draggable={false}
                    style={{ transform: "rotate(" + -draft.angle + "deg) scaleY(" + draft.roundness / 100 + ")" }} />
                )}
              </div>
              <div className="brush-lib-id">
                <label htmlFor="brush-lib-name">Preset name</label>
                <input
                  id="brush-lib-name"
                  type="text"
                  className="text-input"
                  value={draft.name}
                  maxLength={80}
                  onChange={(e) => set("name", e.target.value)}
                  disabled={disabled}
                />
                <span className="meta-dim">{selected.pack} · {generatedTip ? "Generated" : selected.width + " × " + selected.height + " mask"}</span>
              </div>
            </div>

            <div className="brush-lib-fields">
              <NumField id="bl-size" label={`Size ${draft.diameter} px`} min={1} max={1000} step={1} value={draft.diameter} disabled={disabled} onChange={(v) => set("diameter", clamp(Math.round(v), 1, 1000))} />
              <NumField id="bl-spacing" label={`Spacing ${draft.spacingPct}%`} min={2} max={400} step={1} value={draft.spacingPct} disabled={disabled} onChange={(v) => set("spacingPct", clamp(Math.round(v), 2, 400))} />
              <NumField id="bl-opacity" label={`Opacity ${draft.opacityPct}%`} min={1} max={100} step={1} value={draft.opacityPct} disabled={disabled} onChange={(v) => set("opacityPct", clamp(Math.round(v), 1, 100))} />
              <NumField id="bl-angle" label={`Angle ${draft.angle}°`} min={-360} max={360} step={1} value={draft.angle} disabled={disabled} onChange={(v) => set("angle", clamp(Math.round(v), -360, 360))} />
              <NumField id="bl-round" label={`Roundness ${draft.roundness}%`} min={5} max={100} step={1} value={draft.roundness} disabled={disabled} onChange={(v) => set("roundness", clamp(Math.round(v), 5, 100))} />
              {generatedTip ? (
                <NumField id="bl-hard" label={`Hardness ${draft.hardness}%`} min={0} max={100} step={1} value={draft.hardness} disabled={disabled} onChange={(v) => set("hardness", clamp(Math.round(v), 0, 100))} />
              ) : (
                <p className="meta-dim brush-lib-note">The sampled tip controls edge softness.</p>
              )}
              <NumField id="bl-scatter" label={`Scatter ${draft.scatterPct}%`} min={0} max={1000} step={5} value={draft.scatterPct} disabled={disabled} onChange={(v) => set("scatterPct", clamp(Math.round(v), 0, 1000))} />
              <NumField id="bl-sj" label={`Size jitter ${draft.sizeJitter}%`} min={0} max={100} step={1} value={draft.sizeJitter} disabled={disabled} onChange={(v) => set("sizeJitter", clamp(Math.round(v), 0, 100))} />
              <NumField id="bl-oj" label={`Opacity jitter ${draft.opacityJitter}%`} min={0} max={100} step={1} value={draft.opacityJitter} disabled={disabled} onChange={(v) => set("opacityJitter", clamp(Math.round(v), 0, 100))} />
            </div>

            <div className="brush-lib-checks">
              <label>
                <input type="checkbox" checked={draft.pressureSize} disabled={disabled} onChange={(e) => set("pressureSize", e.target.checked)} />
                Pressure → size
              </label>
              <label>
                <input type="checkbox" checked={draft.pressureOpacity} disabled={disabled} onChange={(e) => set("pressureOpacity", e.target.checked)} />
                Pressure → opacity
              </label>
            </div>
            <details>
              <summary>Pen tilt and pressure response</summary>
              <div className="brush-lib-checks">
                <label><input type="checkbox" checked={draft.transfer.tiltAngle} disabled={disabled}
                  onChange={e=>set("transfer",{...draft.transfer,tiltAngle:e.target.checked})}/>Tilt → angle</label>
                <label><input type="checkbox" checked={draft.transfer.tiltSize} disabled={disabled}
                  onChange={e=>set("transfer",{...draft.transfer,tiltSize:e.target.checked})}/>Tilt → size</label>
              </div>
              {(["sizeMin","sizeMid","opacityMin","opacityMid"] as const).map((key,i)=>
                <NumField key={key} id={"bl-"+key} min={0} max={100} step={1}
                  label={["Minimum size","Size response at half pressure","Minimum opacity","Opacity response at half pressure"][i]+" · "+draft.transfer[key]+"%"}
                  value={draft.transfer[key]} disabled={disabled || (i<2?!draft.pressureSize:!draft.pressureOpacity)}
                  onChange={v=>set("transfer",{...draft.transfer,[key]:clamp(v,0,100)})}/>)}
              <p className="meta-dim">Enable pressure for each control above. The response is measured between its minimum and maximum. A midpoint of 50% gives linear response.</p>
            </details>
            <div className="brush-lib-scratch">
              <span className="meta-dim" id="bl-scratch-label">Scratchpad · Nothing here touches your document</span>
              <canvas
                ref={padRef}
                className="brush-lib-pad"
                width={320}
                height={120}
                role="img"
                aria-label={selected ? `Scratchpad preview for ${selected.name}` : "Scratchpad preview"}
                onPointerDown={onPadDown}
                onPointerMove={onPadMove}
                onPointerUp={onPadUp}
                onPointerCancel={onPadUp}
                onLostPointerCapture={onPadUp}
                onPointerLeave={onPadUp}
              />
              <div className="brush-lib-scratch-row">
                <button type="button" className="btn btn-secondary btn-xs brush-lib-demo" onClick={runDemo} disabled={disabled}>
                  Try pressure-ramp stroke
                </button>
                <button type="button" className="btn btn-secondary btn-xs brush-lib-clear" onClick={clearPad} disabled={disabled}>
                  Clear
                </button>
                <span className="meta-dim brush-lib-pad-status" role="status">{padStatus}</span>
              </div>
              <p className="meta-dim brush-lib-note">The pad previews the tip, angle, roundness, size, spacing and opacity. The demo simulates pressure. Scatter, jitter and texture appear on the canvas.</p>
            </div>
          </section>
        ) : (
          <p className="brush-lib-empty meta-dim">Select a tip to adjust its shape, spacing, scatter and pen pressure.</p>
        )}
        </div>
      </div>

      <div className="dialog-footer brush-lib-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={disabled}>
          Cancel
        </button>
        <button type="button" className="btn btn-primary" onClick={() => void handleSaveUse()} disabled={!selected || !draft || disabled}>
          {disabled ? "Working…" : "Save and use"}
        </button>
      </div>
    </dialog>
  );
};

function NumField(props: {
  id: string;
  label: string;
  min: number;
  max: number;
  step: number;
  value: number;
  disabled?: boolean;
  onChange: (v: number) => void;
}) {
  return (
    <label htmlFor={props.id} className="brush-lib-field">
      <span>{props.label}</span>
      <input
        id={props.id}
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        disabled={props.disabled}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </label>
  );
}
