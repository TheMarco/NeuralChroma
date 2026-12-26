import { useState } from "react";
import type { LayerComp } from "../protocol";

interface Props {
  comps: LayerComp[];
  busy: boolean;
  onExport?: () => void;
  onRun: (args: Record<string, unknown>) => Promise<void>;
}

const defaults = { visibility: true, position: true, appearance: true };
const options = [
  ["visibility", "Visibility", "Show or hide each layer"],
  ["position", "Position", "Layer offsets on the canvas"],
  ["appearance", "Appearance", "Opacity, blend mode, clipping and mask enablement"],
] as const;

export function LayerComps({ comps, busy, onRun, onExport }: Props) {
  const [selected, setSelected] = useState<string>();
  const [mode, setMode] = useState<"new" | "rename" | "update" | "delete" | null>(comps.length ? null : "new");
  const [draft, setDraft] = useState("");
  const [settings, setSettings] = useState(defaults);
  const [error, setError] = useState("");
  const current = comps.find(c => c.id === selected) ?? comps[0];
  const editing = !!mode && (mode === "new" || current);
  const next = () => {
    let n = comps.length + 1;
    while (comps.some(c => c.name === "Comp " + n)) n++;
    return "Comp " + n;
  };
  const begin = (task: typeof mode) => {
    setError("");
    setDraft(task === "rename" ? current?.name ?? "" : "");
    const source = task === "new" ? defaults : current ?? defaults;
    setSettings({visibility: source.visibility, position: source.position, appearance: source.appearance});
    setMode(task);
  };
  const run = async (args: Record<string, unknown>) => {
    if (busy) return;
    setError("");
    try {
      await onRun(args);
      if (args.action === "create" || args.action === "delete") setSelected(undefined);
      setMode(null);
    } catch (e) { setError(e instanceof Error ? e.message : String(e)); }
  };
  const save = () => {
    if (mode === "new") return run({action:"create", name:draft.trim() || next(), ...settings});
    if (!current) return;
    const compId = current.id;
    if (mode === "update") return run({action:"update", compId, ...settings});
    if (mode === "rename") return run({action:"rename", compId, name:draft.trim()});
    if (mode === "delete") return run({action:"delete", compId});
  };
  return (
    <section className="comp-panel" aria-label="Layer Comps">
      {!editing && <div className="btn-group">
        <button type="button" className="btn btn-primary" disabled={busy} onClick={() => begin("new")}>New comp</button>
        {onExport && comps.length > 0 && <button type="button" className="text-btn" disabled={busy} onClick={onExport}>Export…</button>}
        {current && <>
          <button type="button" className="text-btn" disabled={busy} onClick={() => begin("update")}>Update</button>
          <button type="button" className="text-btn" disabled={busy} onClick={() => begin("rename")}>Rename</button>
          <button type="button" className="text-btn" disabled={busy} onClick={() => begin("delete")}>Delete</button>
        </>}
      </div>}
      {editing && <form onSubmit={e => { e.preventDefault(); void save(); }}>
        <strong>{mode === "new" ? "New Layer Comp" : (mode === "update" ? "Update" : mode === "rename" ? "Rename" : "Delete") + " “" + current?.name + "”"}</strong>
        {(mode === "new" || mode === "rename") && <input className="text-input" type="text" aria-label="Comp name"
          placeholder={next()} value={draft} autoFocus disabled={busy} onChange={e => setDraft(e.target.value)} />}
        {(mode === "new" || mode === "update") && <>
          <div className="comp-options">
            {options.map(([key, label, hint]) => <label key={key} title={hint}>
              <input type="checkbox" checked={settings[key]} disabled={busy}
                onChange={e => setSettings({...settings,[key]:e.target.checked})} /> {label}
            </label>)}
          </div>
          <span className="meta-dim">{mode === "update" ? "Replace this comp with the current layer settings." :
            "Capture the current layer settings. Save as XCF to keep comps."}</span>
        </>}
        <div className="btn-group">
          <button className="btn btn-primary" type="submit" disabled={busy || (mode === "rename" ? !draft.trim() :
            mode !== "delete" && !Object.values(settings).some(Boolean))}>{mode === "new" ? "Create" : mode === "delete" ? "Delete comp" : "Save"}</button>
          <button className="btn btn-ghost" type="button" disabled={busy} onClick={() => begin(null)}>Cancel</button>
        </div>
      </form>}
      {error && <p role="alert" className="resolved-note is-error">{error}</p>}
      {comps.map(comp => <div key={comp.id} className="comp-row" data-selected={current?.id === comp.id}>
        <button type="button" aria-pressed={current?.id === comp.id} disabled={busy || !!editing}
          onClick={() => setSelected(comp.id)}>
          <strong>{comp.name}</strong>
          <span className="meta-dim">{options.filter(([key]) => comp[key]).map(([,label]) => label).join(" · ")}</span>
        </button>
        <button type="button" className="pill-toggle" disabled={busy || !!editing} aria-label={"Apply " + comp.name}
          onClick={() => {setSelected(comp.id); void run({action:"apply",compId:comp.id});}}>Apply</button>
      </div>)}
      {!editing && <span className="meta-dim">Select a name to manage it. Apply recalls the saved settings.</span>}
    </section>
  );
}
