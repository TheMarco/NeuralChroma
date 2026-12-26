import React, { useEffect, useMemo, useRef, useState } from "react";
import { effectiveDuration, effectiveFade, insertAfter, replaceWithPair, splitAudioAt, splitVideoAt, videoStartTimes } from "../utils/timelineCuts";

export interface MovieClip { id: string; path: string; name: string; kind: "video" | "audio"; duration: number; start: number; end: number; offset: number; volume: number; fade: number; }
export interface MovieProject { clips: MovieClip[]; width: number; height: number; fps: number; }
interface MovieTimelineDialogProps { initial: MovieProject; onChoose: (kind: "video" | "audio") => Promise<MovieClip[]>; onRender: (project: MovieProject, preview: boolean, report: (percent: number, cancel: () => Promise<void>) => void) => Promise<string>; onSave: (project: MovieProject) => Promise<void>; onClose: () => void; }

const PX = 24;
const MAX_CLIPS = 24;
const MAX_TOTAL = 600;
const FPS = [24, 25, 30, 60];

function cleanText(v: unknown): string { return String(v ?? "").replace(/[:;]/g, " "); }
function effDur(c: MovieClip): number { return effectiveDuration(c); }
function effFade(vs: MovieClip[], i: number): number { return effectiveFade(vs, i); }
function sanitize(c: MovieClip): MovieClip {
  const duration = Math.max(0.1, c.duration || 0.1);
  const start = Math.min(Math.max(0, c.start || 0), Math.max(0,duration-.1));
  return { ...c, duration, start, end: Math.min(Math.max(start + 0.1, c.end || duration), duration), offset: Math.min(600,Math.max(0, c.offset || 0)), volume: Math.min(2, Math.max(0, c.volume ?? 1)), fade: Math.min(3, Math.max(0, c.fade || 0)) };
}

export const MovieTimelineDialog: React.FC<MovieTimelineDialogProps> = ({ initial, onChoose, onRender, onSave, onClose }) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const idRef = useRef(0);
  const dragRef = useRef<{ id: string; x: number; off: number; moved?:boolean } | null>(null);
  const [clips, setClips] = useState<MovieClip[]>(() => initial.clips.map(sanitize));
  const [width, setWidth] = useState(initial.width);
  const [height, setHeight] = useState(initial.height);
  const [fps, setFps] = useState(initial.fps);
  const [selectedId, setSelectedId] = useState<string | null>(initial.clips[0]?.id ?? null);
  const [playhead, setPlayhead] = useState(0);
  const [past, setPast] = useState<MovieClip[][]>([]);
  const [future, setFuture] = useState<MovieClip[][]>([]);
  const rulerRef = useRef<HTMLDivElement | null>(null);
  const scrubRef = useRef(false);
  const [renderProgress, setRenderProgress] = useState<{percent: number; cancel: () => Promise<void>} | null>(null);
  const [canceling, setCanceling] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [status, setStatus] = useState("Timeline ready");
  const [error, setError] = useState("");
  const [previewUrl, setPreviewUrl] = useState("");
  const [outputPath, setOutputPath] = useState("");
  useEffect(() => { const d = dialogRef.current; if (d && !d.open) d.showModal(); }, []);

  const videos = useMemo(() => clips.filter((c) => c.kind === "video"), [clips]);
  const audios = useMemo(() => clips.filter((c) => c.kind === "audio"), [clips]);
  const selected = clips.find((c) => c.id === selectedId) ?? null;
  const total = useMemo(() => videos.reduce((s, v, i) => s + effDur(v) - effFade(videos, i), 0), [videos]);
  const project: MovieProject = { clips, width, height, fps };
  const working = busy !== null;
  useEffect(()=>{setPreviewUrl("");setOutputPath("")},[clips,width,height,fps]);
  const patch = (id: string, f: Partial<MovieClip>) => {
    if (working) return;
    const next=clips.map(c=>c.id===id ? sanitize({...c,...f}) : c);
    if (dragRef.current) {
      if(!dragRef.current.moved) {
        setPast(p=>[...p.slice(-49),clips]);
        setFuture([]);
        dragRef.current.moved=true;
      }
      setClips(next);
    } else commit(next,"Updated clip");
  };
  const starts = useMemo(() => videoStartTimes(videos), [videos]);
  const span = Math.max(total, ...audios.map((a) => a.offset + effDur(a)), 0);
  useEffect(()=>{setPlayhead(p=>Math.min(span,p))},[span]);
  function commit(next: MovieClip[] | null, label: string): void {
    if (!next || working) return;
    setError("");
    setPast((p) => [...p.slice(-49), clips]);
    setFuture([]);
    setClips(next);
    setStatus(label);
  }
  function undo(): void {
    if (past.length === 0 || working) return;
    setFuture((f) => [clips, ...f].slice(0, 50));
    const prev = past[past.length - 1];
    setPast(past.slice(0, -1));
    setClips(prev);
    if (selectedId && !prev.some((c) => c.id === selectedId)) setSelectedId(null);
    setStatus("Undo");
  }
  function redo(): void {
    if (future.length === 0 || working) return;
    setPast((p) => [...p.slice(-49), clips]);
    const [next, ...rest] = future;
    setFuture(rest);
    setClips(next);
    setStatus("Redo");
  }
  function splitSelected(): void {
    if (working || !selected) return;
    if (clips.length >= MAX_CLIPS) { setError("Remove a clip before splitting. The timeline holds 24 clips."); return; }
    const tag = crypto.randomUUID();
    if (selected.kind === "video") {
      const res = splitVideoAt(videos, selected.id, playhead, () => tag);
      if (!res) { setError("Playhead must sit inside the selected clip, clear of its edges and crossfades"); return; }
      setError("");
      commit(replaceWithPair(clips, selected.id, [res.first, res.second]), "Clip split");
      setSelectedId(res.second.id);
      return;
    }
    const res = splitAudioAt(selected, playhead, () => tag);
    if (!res) { setError("Playhead must sit inside the selected audio, clear of its edges"); return; }
    setError("");
    commit(replaceWithPair(clips, selected.id, [res.first, res.second]), "Audio split");
    setSelectedId(res.second.id);
  }
  function scrubTo(clientX: number): void {
    const el = rulerRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    setPlayhead(Math.max(0, Math.min(span, (clientX - r.left) / PX)));
  }
  const fail = (e: unknown, fb: string) => setError(cleanText(e instanceof Error ? e.message : String(e || fb)) || fb);
  const sizeOk = Number.isInteger(width) && width >= 32 && width <= 4096 && width % 2 === 0 && Number.isInteger(height) && height >= 32 && height <= 4096 && height % 2 === 0 && FPS.includes(fps);

  async function handleChoose(kind: "video" | "audio"): Promise<void> {
    if (working) return;
    setBusy("choose");
    setError("");
    try {
      const picked = await onChoose(kind);
      if (clips.length + picked.length > MAX_CLIPS) { setError(`Up to ${MAX_CLIPS} clips allowed`); return; }
      if (!picked.length) return;
      const fresh = picked.map((c) => { idRef.current += 1; return sanitize({ ...c, id: c.id || `${kind}-${Date.now()}-${idRef.current}` }); });
      setPast((p) => [...p.slice(-49), clips]);
      setFuture([]);
      setClips((p) => [...p, ...fresh]);
      if (fresh.length > 0) setSelectedId(fresh[0].id);
      setStatus(fresh.length === 0 ? "Nothing added" : `${fresh.length} added`);
    } catch (e) { fail(e, "Choice failed"); } finally { setBusy(null); }
  }

  function moveVideo(id: string, delta: -1 | 1): void {
    const order = videos.map((v) => v.id);
    const at = order.indexOf(id);
    const swap = at + delta;
    if (at < 0 || swap < 0 || swap >= order.length) return;
    setPast((p) => [...p.slice(-49), clips]);
    setFuture([]);
    setClips((p) => {
      const i = p.findIndex((c) => c.id === id);
      const j = p.findIndex((c) => c.id === order[swap]);
      if (i < 0 || j < 0) return p;
      const n = [...p];
      [n[i], n[j]] = [n[j], n[i]];
      return n;
    });
  }

  function duplicateClip(id: string): void {
    if (clips.length >= MAX_CLIPS) { setError(`Up to ${MAX_CLIPS} clips allowed`); return; }
    const src = clips.find((c) => c.id === id);
    if (!src) return;
    idRef.current += 1;
    const copy: MovieClip = { ...src, id: crypto.randomUUID(), name: `${src.name} copy` };
    commit(insertAfter(clips, id, copy) ?? [...clips, copy], "Clip duplicated");
    setSelectedId(copy.id);
  }

  function deleteClip(id: string): void {
    commit(clips.filter((c) => c.id !== id), "Clip deleted");
    if (selectedId === id) setSelectedId(null);
  }

  async function runRender(preview: boolean): Promise<string> {
    let active = true;
    try {
      return await onRender(project, preview, (percent, cancel) => {
        if (active) setRenderProgress({percent, cancel});
      });
    } catch (err) {
      if (String(err).includes("Movie canceled")) return "";
      throw err;
    } finally {
      active = false;
      setRenderProgress(null);
      setCanceling(false);
    }
  }

  async function handlePreview(): Promise<void> {
    if (working) return;
    if (!sizeOk) { setError("Width and height must be even numbers from 32 to 4096"); return; }
    setBusy("preview");
    setError("");
    try {
      const url = await runRender(true);
      if (!url) { setStatus("Preview canceled"); return; }
      setPreviewUrl(url);
      setStatus("Preview ready");
    } catch (e) { fail(e, "Preview failed"); } finally { setBusy(null); }
  }

  async function handleOutput(): Promise<void> {
    if (working) return;
    if (videos.length === 0) { setError("Add at least one video first"); return; }
    if (total > MAX_TOTAL) { setError(`Total length must stay under ${MAX_TOTAL} seconds`); return; }
    if (!sizeOk) { setError("Width and height must be even numbers from 32 to 4096"); return; }
    setBusy("output");
    setError("");
    try {
      const path=await runRender(false);
      if(path)setOutputPath(path);
      setStatus(path?"Output saved":"Export canceled");
    } catch (e) { fail(e, "Render failed"); } finally { setBusy(null); }
  }

  async function handleSave(): Promise<void> {
    if (working) return;
    setBusy("save");
    setError("");
    try { await onSave(project); onClose(); } catch (e) { fail(e, "Save failed"); setBusy(null); }
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || !dialogRef.current?.open) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === "INPUT" || t.tagName === "SELECT" || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && key === "z" && !e.shiftKey) { e.preventDefault(); undo(); return; }
      if (mod && (key === "y" || (key === "z" && e.shiftKey))) { e.preventDefault(); redo(); return; }
      if (mod || working) return;
      if (key === "s") { e.preventDefault(); splitSelected(); return; }
      if (e.key === "Delete" || e.key === "Backspace") { e.preventDefault(); if (selectedId) deleteClip(selectedId); }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });
  function num(label: string, val: number, min: number, max: number, step: number, set: (n: number) => void, hint: string): React.ReactNode {
    return (
      <label style={{ display: "flex", flexDirection: "column", gap: 2, minWidth: 84 }}>
        <span>{label}</span>
        <input type="number" className="text-input" aria-label={label} min={min} max={max} step={step} value={val} disabled={working} onChange={(e) => set(Number(e.target.value))} />
        <span className="meta-dim">{hint}</span>
      </label>
    );
  }

  return (
    <dialog ref={dialogRef} className="native-dialog" style={{width:900,maxWidth:"94vw",maxHeight:"90vh"}} aria-labelledby="movie-timeline-title" onCancel={(e) => { e.preventDefault(); if (!working) onClose(); }}>
      <div className="dialog-header">
        <h2 id="movie-timeline-title" className="dialog-title">Video Timeline</h2>
        <span className="meta-dim">{videos.length} videos and {audios.length} audio tracks</span>
      </div>
      <div className="dialog-body">
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 12 }}>
          <button type="button" className="btn btn-secondary" disabled={working} onClick={() => void handleChoose("video")}>Add video</button>
          <button type="button" className="btn btn-secondary" disabled={working} onClick={() => void handleChoose("audio")}>Add audio</button>
          <span className="meta-dim">{clips.length} of {MAX_CLIPS} clips and {total.toFixed(1)} of {MAX_TOTAL} seconds used</span>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "end", flexWrap: "wrap", marginBottom: 12 }}>
          {num("Playhead", playhead, 0, Math.max(0, span), 0.1, (n) => setPlayhead(Math.max(0, Math.min(span, n || 0))), "Seconds on the timeline")}
          <button type="button" className="btn btn-secondary" disabled={working || !selected} onClick={splitSelected} title="Split selected clip at playhead (S)">Split at playhead</button>
          <button type="button" className="btn btn-secondary" disabled={working || past.length === 0} onClick={undo} title="Undo (Ctrl+Z)">Undo</button>
          <button type="button" className="btn btn-secondary" disabled={working || future.length === 0} onClick={redo} title="Redo (Ctrl+Shift+Z)">Redo</button>
          <span className="meta-dim">S splits, Delete removes, arrows scrub the ruler</span>
        </div>
        <div role="region" aria-label="Timeline tracks" style={{ overflowX: "auto", border: "1px solid var(--border-subtle)", borderRadius: 8, background: "var(--surface-raised)", padding: 12, marginBottom: 12 }}>
          <div className="meta-dim" style={{ marginBottom: 4 }}>Playhead {playhead.toFixed(1)} of {total.toFixed(1)} seconds</div>
          <div ref={rulerRef} role="slider" tabIndex={0} aria-label="Playhead" aria-valuemin={0} aria-valuemax={Number(span.toFixed(2))} aria-valuenow={Number(playhead.toFixed(2))} aria-valuetext={`${playhead.toFixed(1)} seconds`}
            onPointerDown={(e) => { scrubRef.current = true; e.currentTarget.setPointerCapture(e.pointerId); scrubTo(e.clientX); }}
            onPointerMove={(e) => { if (scrubRef.current) scrubTo(e.clientX); }}
            onLostPointerCapture={() => { scrubRef.current = false; }}
            onKeyDown={(e) => { if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); const step = e.shiftKey ? 0.1 : 1; setPlayhead((p) => Math.max(0, Math.min(span, p + (e.key === "ArrowRight" ? step : -step)))); } if (e.key === "Home") { e.preventDefault(); setPlayhead(0); } if (e.key === "End") { e.preventDefault(); setPlayhead(span); } }}
            style={{ position: "relative", height: 22, width: `${Math.max(120, span * PX)}px`, minWidth: "max-content", cursor: "ew-resize", borderRadius: 4, background: "repeating-linear-gradient(to right, var(--border-subtle) 0 1px, transparent 1px 24px)", borderBottom: "1px solid var(--border-subtle)", touchAction: "none", marginBottom: 8 }}>
            <div style={{ position: "absolute", left: playhead * PX, top: 0, bottom: 0, width: 2, background: "var(--accent-focus)", pointerEvents: "none" }} />
          </div>
          <div className="meta-dim" style={{ marginBottom: 4 }}>Video story order</div>
          <div style={{ position: "relative", height: 58, width: `${Math.max(120, span * PX)}px`, minWidth: "max-content", marginBottom: 12 }}>
            {videos.length === 0 && <span className="meta-dim">No video yet</span>}
            {videos.map((v, i) => {
              const fade = effFade(videos, i);
              const on = v.id === selectedId;
              return (
                <button key={v.id} type="button" onClick={() => setSelectedId(v.id)} aria-pressed={on} aria-label={`${cleanText(v.name)} video ${i + 1}`}
                  style={{ position: "absolute", left: starts[i] * PX, top: 0, width: Math.max(56, effDur(v) * PX), height: 54, textAlign: "left", borderRadius: 6, padding: 6, cursor: "pointer", overflow: "hidden", zIndex: i + 1, color: "var(--ink-primary)", background: "var(--surface-raised)", border: `2px solid ${on ? "var(--accent-focus)" : "var(--border-subtle)"}` }}>
                  <div style={{ fontWeight: 600, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{i + 1} {cleanText(v.name)}</div>
                  <div className="meta-dim">{effDur(v).toFixed(1)} s{fade > 0 ? ` crossfade ${fade.toFixed(1)} s` : ""}</div>
                </button>
              );
            })}
            <div style={{ position: "absolute", left: playhead * PX, top: 0, bottom: 0, width: 2, background: "var(--accent-focus)", pointerEvents: "none", zIndex: videos.length + 1 }} />
          </div>
          <div className="meta-dim" style={{ marginBottom: 4 }}>Audio tracks in time</div>
          {audios.length === 0 && <div className="meta-dim">No audio yet</div>}
          {audios.map((a) => {
            const on = a.id === selectedId;
            return (
              <div key={a.id} role="row" aria-label={`${cleanText(a.name)} audio track`} style={{ position: "relative", height: 46, width: `${Math.max(120, span * PX)}px`, minWidth: "max-content", marginBottom: 6 }}>
                <div style={{ position: "absolute", left: playhead * PX, top: 0, bottom: 0, width: 2, background: "var(--accent-focus)", pointerEvents: "none" }} />
                <div role="button" tabIndex={0} aria-pressed={on} aria-label={`${cleanText(a.name)} starts at ${a.offset.toFixed(1)} seconds`} onClick={() => setSelectedId(a.id)}
                  onPointerDown={(e) => { dragRef.current = { id: a.id, x: e.clientX, off: a.offset }; e.currentTarget.setPointerCapture(e.pointerId); }}
                  onPointerMove={(e) => { const d = dragRef.current; if (d && d.id === a.id) patch(a.id, { offset: Math.max(0, d.off + (e.clientX - d.x) / PX) }); }}
                  onLostPointerCapture={() => { dragRef.current = null; }}
                  onKeyDown={(e) => { if (e.key === "Enter") setSelectedId(a.id); if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); patch(a.id, { offset: Math.max(0, a.offset + (e.key === "ArrowRight" ? 1 : -1)) }); } }}
                  style={{ position: "absolute", left: a.offset * PX, width: Math.max(56, effDur(a) * PX), borderRadius: 6, padding: 6, cursor: "grab", color: "var(--ink-primary)", background: "var(--surface-raised)", border: `2px solid ${on ? "var(--accent-focus)" : "var(--border-subtle)"}` }}>
                  <div style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{cleanText(a.name)}</div>
                  <div className="meta-dim">{a.offset.toFixed(1)} s in</div>
                </div>
              </div>
            );
          })}
        </div>
        {selected && (
          <fieldset style={{ border: "1px solid var(--border-subtle)", borderRadius: 8, marginBottom: 12 }}>
            <legend>Selected clip</legend>
            <div className="meta-dim" style={{ marginBottom: 6 }}>{cleanText(selected.name)} {selected.kind}</div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
              {num("Trim start", selected.start, 0, selected.duration, 0.1, (n) => patch(selected.id, { start: n }), "Seconds kept from here")}
              {num("Trim end", selected.end, 0, selected.duration, 0.1, (n) => patch(selected.id, { end: n }), "Seconds kept up to here")}
              {selected.kind === "audio" && num("Start offset", selected.offset, 0, MAX_TOTAL, 0.1, (n) => patch(selected.id, { offset: n }), "Seconds when sound starts")}
              {num("Volume", selected.volume, 0, 2, 0.1, (n) => patch(selected.id, { volume: n }), "From 0 silent to 2 loud")}
              {num("Fade", selected.fade, 0, 3, 0.1, (n) => patch(selected.id, { fade: n }), selected.kind === "video" ? "Seconds crossfade from previous" : "Seconds fade in and out")}
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              {selected.kind === "video" && <button type="button" className="btn btn-secondary" disabled={working} onClick={() => moveVideo(selected.id, -1)}>Move earlier</button>}
              {selected.kind === "video" && <button type="button" className="btn btn-secondary" disabled={working} onClick={() => moveVideo(selected.id, 1)}>Move later</button>}
              <button type="button" className="btn btn-secondary" disabled={working} onClick={() => duplicateClip(selected.id)}>Duplicate</button>
              <button type="button" className="btn btn-secondary" disabled={working} onClick={() => deleteClip(selected.id)}>Delete</button>
            </div>
          </fieldset>
        )}
        <fieldset style={{ border: "1px solid var(--border-subtle)", borderRadius: 8, marginBottom: 12 }}>
          <legend>Output</legend>
          <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "end" }}>
            {num("Width", width, 32, 4096, 2, (n) => setWidth(Math.round(n)), "Even pixels 32 to 4096")}
            {num("Height", height, 32, 4096, 2, (n) => setHeight(Math.round(n)), "Even pixels 32 to 4096")}
            <label style={{ display: "flex", flexDirection: "column", gap: 2 }}>
              <span>Frame rate</span>
              <select className="text-input" aria-label="Frame rate" value={fps} disabled={working} onChange={(e) => setFps(Number(e.target.value))}>
                {FPS.map((f) => <option key={f} value={f}>{f} frames per second</option>)}
              </select>
            </label>
          </div>
        </fieldset>
        <p className="meta-dim">Previews show the first 30 seconds. Save keeps the timeline on this Mac. Keep source files in place. Rendering requires FFmpeg.</p>
        {previewUrl && <video src={previewUrl} controls style={{ width: "100%", borderRadius: 8, marginBottom: 8 }} />}
        {outputPath && <input className="text-input" aria-label="Saved output path" readOnly value={outputPath} style={{ width: "100%", marginBottom: 8 }} />}
        {error && <div role="alert" style={{ marginBottom: 8 }}>{error}</div>}
        <div role="status" className="meta-dim">
          {canceling ? "Canceling…" : renderProgress ? `${busy === "preview" ? "Preview" : "Export"} · ${renderProgress.percent}%` : working ? `${busy} running` : status}
        </div>
        {renderProgress && <progress aria-label="Movie progress" max={100} value={renderProgress.percent} />}
      </div>
      <div className="dialog-footer">
        {renderProgress && <button type="button" className="btn btn-secondary" disabled={canceling || renderProgress.percent === 100} onClick={() => {
          setCanceling(true);
          void renderProgress.cancel().catch(err => { setCanceling(false); fail(err, "Cancel failed"); });
        }}>Cancel render</button>}
        <button type="button" className="btn btn-secondary" disabled={working} onClick={() => void handlePreview()}>Preview</button>
        <button type="button" className="btn btn-secondary" disabled={working} onClick={() => void handleOutput()}>Export MP4…</button>
        <button type="button" className="btn btn-primary" disabled={working} onClick={() => void handleSave()}>Save and close</button>
        <button type="button" className="btn btn-secondary" disabled={working} onClick={onClose}>Close</button>
      </div>
    </dialog>
  );
};
