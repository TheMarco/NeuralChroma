import { useEffect, useRef, useState } from "react";
import type { DocumentSnapshot, LayerNode } from "../protocol";

interface Props {
  doc: DocumentSnapshot;
  layer: LayerNode;
  busy: boolean;
  onClose: () => void;
  onApply: (options: {width: number; height: number; protection: string; resizeCanvas: boolean}) => Promise<void>;
}

export function ContentScaleDialog({ doc, layer, busy, onClose, onApply }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const full = layer.offsetX === 0 && layer.offsetY === 0 && layer.width === doc.width && layer.height === doc.height;
  const hasSelection = doc.selection && !doc.selection.empty;
  const [width, setWidth] = useState(String(layer.width));
  const [height, setHeight] = useState(String(layer.height));
  const [protection, setProtection] = useState(hasSelection ? "selection" : "none");
  const [resizeCanvas, setResize] = useState(full && doc.layers.length === 1);
  const [error, setError] = useState("");
  const unchanged = +width === layer.width && +height === layer.height;
  const tooBig = Math.max(layer.width * layer.height, +width * +height) > 32 * 1024 * 1024 ||
    Math.max(layer.width, layer.height, +width, +height) > 32768;
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  return (
    <dialog className="native-dialog" ref={ref} aria-labelledby="scale-title"
      onCancel={e => { e.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={e => {
        e.preventDefault();
        if (busy || unchanged || tooBig) return;
        setError("");
        void onApply({width: +width, height: +height, protection, resizeCanvas: full && resizeCanvas})
          .catch(reason => setError(reason instanceof Error ? reason.message : String(reason)));
      }}>
        <div className="dialog-header"><h2 id="scale-title" className="dialog-title">Content-Aware Scale</h2></div>
        <div className="dialog-body">
          <p className="dialog-lead">Resize “{layer.name}” from {layer.width} × {layer.height} px.
            Protect the subject to concentrate changes in the surrounding area.</p>
          <div className="form-grid">
            <label className="field-label" htmlFor="scale-width">Width (px)</label>
            <input className="text-input" id="scale-width" type="number" min={1} max={32768} required
              autoFocus value={width} onChange={e => setWidth(e.target.value)} disabled={busy} />
            <label className="field-label" htmlFor="scale-height">Height (px)</label>
            <input className="text-input" id="scale-height" type="number" min={1} max={32768} required
              value={height} onChange={e => setHeight(e.target.value)} disabled={busy} />
            <label className="field-label" htmlFor="scale-protection">Protect</label>
            <select className="text-input" id="scale-protection" value={protection} disabled={busy}
              onChange={e => setProtection(e.target.value)}>
              <option value="none">None</option>
              {hasSelection && <option value="selection">Active selection</option>}
              {doc.alphaChannels?.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          </div>
          {full && <label><input type="checkbox" checked={resizeCanvas} disabled={busy}
            onChange={e => setResize(e.target.checked)} /> Resize canvas to match</label>}
          <p className="resolved-note">Only this layer and its mask scale. Other layers and saved channels keep their positions.</p>
          {tooBig && <p className="resolved-note is-error">Use up to 32 megapixels and 32,768 px per side.</p>}
          {error && <p className="resolved-note is-error" role="alert">{error}</p>}
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" type="submit" disabled={busy || tooBig || unchanged}>
            {busy ? "Scaling…" : "Scale"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
