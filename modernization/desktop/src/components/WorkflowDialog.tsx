import { useEffect, useRef, useState } from "react";

export type WorkflowAction = "trim" | "copyLayers" | "revert";

interface Props {
  action: WorkflowAction;
  documentName: string;
  destinations: { id: string; name: string }[];
  busy: boolean;
  onClose: () => void;
  onApply: (value: string) => Promise<void>;
}

export function WorkflowDialog({ action, documentName, destinations, busy, onClose, onApply }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const trim = action === "trim";
  const revert = action === "revert";
  const [value, setValue] = useState(trim ? "transparent" : destinations[0]?.id ?? "");
  const [error, setError] = useState("");
  useEffect(() => { if (!ref.current?.open) ref.current?.showModal(); }, []);
  const title = trim ? "Trim" : revert ? "Revert to Saved" : "Copy Layers to Document";
  return (
    <dialog ref={ref} className="native-dialog" aria-labelledby="workflow-title"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}>
      <form onSubmit={(event) => {
        event.preventDefault();
        if (busy) return;
        setError("");
        void onApply(value).catch((reason) => setError(reason instanceof Error ? reason.message : String(reason)));
      }}>
        <div className="dialog-header">
          <h2 className="dialog-title" id="workflow-title">{title}</h2>
        </div>
        <div className="dialog-body">
          {revert ? (
            <p className="dialog-lead">Reopen “{documentName}” from disk? You will lose unsaved changes and this tab’s undo history.</p>
          ) : (
            <div className="form-grid">
              <label className="field-label" htmlFor="workflow-choice">{trim ? "Trim based on" : "Destination"}</label>
              <select className="text-input" id="workflow-choice" value={value} disabled={busy}
                onChange={(event) => setValue(event.target.value)}>
                {trim ? <>
                  <option value="transparent">Transparent pixels</option>
                  <option value="top-left">Top-left pixel color</option>
                  <option value="bottom-right">Bottom-right pixel color</option>
                </> : destinations.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
              </select>
            </div>
          )}
          {error && <p role="alert" className="resolved-note is-error">{error}</p>}
        </div>
        <div className="dialog-footer">
          <button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>Cancel</button>
          <button type="submit" className="btn btn-primary" disabled={busy || (!revert && !value)}>
            {trim ? "Trim" : revert ? "Revert" : "Copy Layers"}
          </button>
        </div>
      </form>
    </dialog>
  );
}
