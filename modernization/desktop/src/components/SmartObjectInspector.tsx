import { useEffect, useState } from "react";
import type { LayerNode } from "../protocol";
import { StudioSlider } from "./StudioSlider";

interface Props {
  layer: LayerNode;
  busy: boolean;
  count: number;
  replacements: { key: string; name: string }[];
  onReplace: (key: string) => void;
  onEdit: () => void;
  onCopy: (independent: boolean) => void;
  onResize: (width: number, height: number) => void;
  onRasterize: () => void;
}

export function SmartObjectInspector({ layer, busy, count, replacements, onReplace, onEdit, onCopy, onResize, onRasterize }: Props) {
  const [selection, setSelection] = useState("");
  const source = layer.smartObject;
  const current = source ? Math.round(100 * layer.width / source.sourceWidth) : 100;
  const [scale, setScale] = useState(current);
  useEffect(() => setScale(current), [current, source?.version, layer.id]);
  if (!source) return null;
  const width = Math.max(1, Math.round(source.sourceWidth * scale / 100));
  const height = Math.max(1, Math.round(source.sourceHeight * scale / 100));
  const sizeUnchanged = width === layer.width && height === layer.height;
  return (
    <section className="inspector-section" aria-label="Embedded Smart Object">
      <strong>Smart Object</strong>
      <div className="meta-dim tabular" style={{ margin: "5px 0 8px" }}>
        {source.format.toUpperCase()} · {source.sourceWidth} × {source.sourceHeight} px · {count} {count === 1 ? "instance" : "shared instances"}
      </div>
      {source.linkedFile && <p className="meta-dim" style={{overflowWrap:"anywhere"}}>Linked to {source.linkedFile}. Use Layer → Smart Objects → Linked Smart Object to refresh. Saving edited contents embeds a copy.</p>}
      <button type="button" className="btn btn-primary" disabled={busy} onClick={onEdit}>Edit Contents</button>
      <div className="blur-actions" style={{ margin: "8px 0", flexWrap: "wrap" }}>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onCopy(false)}
          title="Edits to the source update both layers">Shared Copy</button>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => onCopy(true)}
          title="Give this copy its own editable source">Independent Copy</button>
      </div>
      <details className="studio-disclosure">
        <summary>Replace Contents</summary>
        <div className="studio-disclosure-body">
          <div className="meta-dim">
            {replacements.length === 0 ? "Open another image or project to use it as the new source."
              : "Embed a copy from another tab. This replaces the source for every shared instance."}
          </div>
          {!!replacements.length && (
            <div className="blur-actions" style={{ marginTop: 6 }}>
              <select aria-label="New source document" style={{ minWidth: 0, flex: 1 }}
                value={selection} onChange={(event) => setSelection(event.target.value)} disabled={busy}>
                <option value="">Choose document…</option>
                {replacements.map(({ key, name }) => <option key={key} value={key}>{name}</option>)}
              </select>
              <button type="button" className="btn btn-secondary"
                disabled={busy || !replacements.some(({ key }) => key === selection)}
                onClick={() => { onReplace(selection); setSelection(""); }}>Replace</button>
            </div>
          )}
        </div>
      </details>
      <StudioSlider id="smart-object-scale" label="Scale" min={1} max={Math.max(400, current)} step={1}
        unit="%" value={scale} defaultValue={100} disabled={busy} onChange={setScale} />
      {source.format !== "xcf" && (
        <div className="meta-dim">Scale uses the saved preview until you edit and save the embedded contents.</div>
      )}
      <div className="blur-actions" style={{ marginTop: 8, flexWrap: "wrap" }}>
        <button type="button" className="btn btn-secondary" disabled={busy || sizeUnchanged || width * height > 100000000}
          onClick={() => onResize(width, height)}>Apply {width} × {height}</button>
        <button type="button" className="btn btn-ghost" disabled={busy} onClick={onRasterize}
          title="Replace this instance with its rendered pixels">Rasterize</button>
      </div>
    </section>
  );
}
