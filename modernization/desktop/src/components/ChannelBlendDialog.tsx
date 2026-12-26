import React, { useEffect, useRef, useState } from "react";

interface BlendLayer { id: string; name: string; hasMask: boolean; }

interface BlendDoc {
  document: string;
  incarnation: number;
  revision: number;
  name: string;
  layers: BlendLayer[];
  alphaChannels?: { id: string; name: string; locked: boolean }[];
}

interface ChannelBlendDialogProps {
  mode: "apply" | "calculate";
  documents: BlendDoc[];
  activeId: string;
  layerId?: string;
  canPaint: boolean;
  targetMask: boolean;
  busy: boolean;
  onClose: () => void;
  onApply: (args: Record<string, unknown>) => Promise<void>;
}

interface SourceState {
  doc: string;
  layer: string;
  channel: string;
  invert: boolean;
}

const BLENDS = ["normal", "multiply", "screen", "overlay", "darken", "lighten", "difference",
  "exclusion", "soft-light", "hard-light", "add", "subtract"];

const CH_LABEL: Record<string, string> = {
  rgb: "RGB composite",
  gray: "Gray",
  red: "Red",
  green: "Green",
  blue: "Blue",
  alpha: "Alpha",
  mask: "Layer mask",
  selection: "Selection",
};

const blendLabel = (b: string): string =>
  b
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(" ");

type ChanOpt = { value: string; label: string };
function channelsFor(doc: BlendDoc | undefined, layerId: string, mode: "apply" | "calculate"): ChanOpt[] {
  const opts: ChanOpt[] = [];
  if (mode === "apply") opts.push({ value: "rgb", label: CH_LABEL.rgb });
  for (const c of ["gray", "red", "green", "blue", "alpha"]) {
    opts.push({ value: c, label: CH_LABEL[c] });
  }
  if ((doc?.layers ?? []).some((l) => l.id === layerId && l.hasMask)) {
    opts.push({ value: "mask", label: CH_LABEL.mask });
  }
  opts.push({ value: "selection", label: CH_LABEL.selection });
  for (const ch of doc?.alphaChannels ?? []) {
    opts.push({ value: ch.id, label: `Saved channel: ${ch.name}${ch.locked ? " (locked)" : ""}` });
  }
  return opts;
}

export function ChannelBlendDialog(props: ChannelBlendDialogProps): React.JSX.Element {
  const { mode, documents, activeId, layerId, canPaint, targetMask, busy, onClose, onApply } = props;
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const activeDoc = documents.find((d) => d.document === activeId) ?? documents[0];
  const activeLayer = activeDoc?.layers.find((l) => l.id === layerId);
  const maskAvail = activeLayer?.hasMask === true;
  const unlocked = (activeDoc?.alphaChannels ?? []).filter((c) => !c.locked);
  const fixChannel = (docId: string, layer: string, ch: string): string =>
    channelsFor(
      documents.find((d) => d.document === docId),
      layer,
      mode,
    ).some((o) => o.value === ch)
      ? ch
      : "gray";
  const [s1, setS1] = useState<SourceState>({
    doc: activeDoc?.document ?? "",
    layer: "merged",
    channel: mode === "calculate" ? "red" : "rgb",
    invert: false,
  });
  const [s2, setS2] = useState<SourceState>({
    doc: activeDoc?.document ?? "",
    layer: "merged",
    channel: "green",
    invert: false,
  });
  const [blend, setBlend] = useState(mode === "calculate" ? "multiply" : "normal");
  const [opacity, setOpacity] = useState(100);
  const [scale, setScale] = useState(1);
  const [offset, setOffset] = useState(0);
  const [target, setTarget] = useState(
    mode === "calculate" ? "new" : targetMask && maskAvail ? "mask" : canPaint ? "layer" : (unlocked[0]?.id ?? "mask"),
  );
  const [name, setName] = useState(() => {
    const names = new Set((activeDoc?.alphaChannels ?? []).map((c) => c.name));
    let i = (activeDoc?.alphaChannels ?? []).length + 1;
    while (names.has(`Channel ${i}`)) i += 1;
    return `Channel ${i}`;
  });
  const [preserve, setPreserve] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  const useScale = blend === "add" || blend === "subtract";
  const validTarget =
    mode === "calculate"
      ? target === "selection" || (target === "new" && name.trim().length > 0)
      : target === "layer"
        ? canPaint
        : target === "mask"
          ? maskAvail
          : unlocked.some((c) => c.id === target);
  const valid = documents.length > 0 && validTarget && Number.isFinite(opacity);

  const toSource = (s: SourceState): Record<string, unknown> => {
    const doc = documents.find((d) => d.document === s.doc) ?? documents[0];
    return { document: doc.document, incarnation: doc.incarnation, revision: doc.revision, layerId: s.layer, channel: s.channel, invert: s.invert };
  };

  const renderSource = (s: SourceState, set: (v: SourceState) => void, idp: string): React.JSX.Element => {
    const doc = documents.find((d) => d.document === s.doc) ?? documents[0];
    return (
      <>
        <strong style={{gridColumn:"1 / -1"}}>{mode === "apply" ? "Source" : idp === "cb-s1" ? "Source 1 · Base" : "Source 2 · Blend"}</strong>
        <label htmlFor={`${idp}-doc`} className="field-label">Document</label>
        <select id={`${idp}-doc`} className="text-input" value={s.doc} disabled={busy} onChange={(e) => set({ ...s, doc: e.target.value, layer: "merged", channel: fixChannel(e.target.value, "merged", s.channel) })}>
          {documents.map((d) => (<option key={d.document} value={d.document}>{d.name}</option>))}
        </select>
        <label htmlFor={`${idp}-layer`} className="field-label">Layer</label>
        <select id={`${idp}-layer`} className="text-input" value={s.layer} disabled={busy} onChange={(e) => set({ ...s, layer: e.target.value, channel: fixChannel(s.doc, e.target.value, s.channel) })}>
          <option value="merged">Merged composite</option>
          {(doc?.layers ?? []).map((l) => (<option key={l.id} value={l.id}>{l.name}</option>))}
        </select>
        <label htmlFor={`${idp}-channel`} className="field-label">Channel</label>
        <select id={`${idp}-channel`} className="text-input" value={s.channel} disabled={busy} onChange={(e) => set({ ...s, channel: e.target.value })}>
          {channelsFor(doc, s.layer, mode).map((o) => (<option key={o.value} value={o.value}>{o.label}</option>))}
        </select>
        <span className="field-label">Invert</span>
        <label className="field-label" style={{ fontWeight: "normal" }}>
          <input type="checkbox" checked={s.invert} disabled={busy} onChange={(e) => set({ ...s, invert: e.target.checked })} /> Invert source
        </label>
      </>
    );
  };

  const submit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || !valid) return;
    setError(null);
    try {
      const base: Record<string, unknown> = {
        source: toSource(s1),
        blend,
        opacity: Math.min(1, Math.max(0, opacity / 100)),
        scale: useScale ? Math.min(2, Math.max(1, scale)) : 1,
        offset: useScale ? Math.min(255, Math.max(-255, Math.round(offset))) : 0,
        target,
      };
      if (mode === "calculate") {
        await onApply({ ...base, second: toSource(s2), ...(target === "new" ? { name: name.trim() } : {}) });
      } else {
        await onApply({ ...base, layerId: layerId ?? null, preserveTransparency: preserve });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  return (
    <dialog ref={dialogRef} className="native-dialog" aria-labelledby="cb-title" onCancel={(e) => { e.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={submit}>
        <div className="dialog-header">
          <h2 id="cb-title" className="dialog-title">{mode === "apply" ? `Apply Image — ${activeDoc?.name ?? ""}` : `Calculations — ${activeDoc?.name ?? ""}`}</h2>
        </div>
        <div className="dialog-body" style={{ maxHeight: "62vh", overflowY: "auto" }}>
          <div className="form-grid">
            {renderSource(s1, setS1, "cb-s1")}
            {mode === "calculate" && renderSource(s2, setS2, "cb-s2")}
            <label htmlFor="cb-blend" className="field-label">Blend mode</label>
            <select id="cb-blend" className="text-input" value={blend} disabled={busy} onChange={(e) => setBlend(e.target.value)}>
              {BLENDS.map((b) => (<option key={b} value={b}>{blendLabel(b)}</option>))}
            </select>
            <label htmlFor="cb-opacity" className="field-label">Opacity ({Math.round(opacity)}%)</label>
            <input id="cb-opacity" type="range" className="text-input" min={0} max={100} step={1} value={opacity} disabled={busy} onChange={(e) => setOpacity(Number(e.target.value))} />
            <label htmlFor="cb-scale" className="field-label">Scale (1–2)</label>
            <input id="cb-scale" type="number" className="text-input tabular" min={1} max={2} step={0.01} value={scale} disabled={busy || !useScale} onChange={(e) => setScale(Number(e.target.value))} />
            <label htmlFor="cb-offset" className="field-label">Offset (−255–255)</label>
            <input id="cb-offset" type="number" className="text-input tabular" min={-255} max={255} step={1} value={offset} disabled={busy || !useScale} onChange={(e) => setOffset(Number(e.target.value))} />
            {!useScale && (<><span className="field-label">Note</span><span className="meta-dim">Scale and offset apply to Add and Subtract only.</span></>)}
            <label htmlFor="cb-target" className="field-label">Target</label>
            <select id="cb-target" className="text-input" value={target} disabled={busy} onChange={(e) => setTarget(e.target.value)}>
              {mode === "calculate" ? (<><option value="new">New saved channel</option><option value="selection">Selection</option></>)
              : (<><option value="layer" disabled={!canPaint}>Active layer{canPaint ? "" : " (unavailable)"}</option><option value="mask" disabled={!maskAvail}>Layer mask{maskAvail ? "" : " (unavailable)"}</option>{(activeDoc?.alphaChannels ?? []).map((c) => (<option key={c.id} value={c.id} disabled={c.locked}>Saved channel: {c.name}{c.locked ? " (locked)" : ""}</option>))}</>)}
            </select>
            {mode === "calculate" && target === "new" && (<><label htmlFor="cb-name" className="field-label">Channel name</label><input id="cb-name" type="text" className="text-input" value={name} disabled={busy} required onChange={(e) => setName(e.target.value)} /></>)}
            {mode === "apply" && (<><span className="field-label">Transparency</span><label className="field-label" style={{ fontWeight: "normal" }}><input type="checkbox" checked={preserve} disabled={busy} onChange={(e) => setPreserve(e.target.checked)} /> Preserve transparency</label></>)}
          </div>
          {mode === "apply" && (<p className="resolved-note">An active selection limits Apply Image to the selected area.</p>)}
          {error && (<p className="resolved-note is-error">{error}</p>)}
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy || !valid}>{busy ? "Working…" : mode === "apply" ? "Apply" : "OK"}</button>
        </div>
      </form>
    </dialog>
  );
}
