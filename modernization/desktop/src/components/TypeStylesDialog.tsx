import React, { useEffect, useRef, useState } from "react";

export interface TypeStyle {
  id: string;
  name: string;
  kind: "character" | "paragraph";
  font: string;
  fontSize: number;
  colorHex: string;
  letterSpacing: number;
  lineSpacing?: number;
  justify?: string;
  linkedCount: number;
}

interface TypeStylesDialogProps {
  styles: TypeStyle[];
  active?: {
    name: string;
    id: string;
    styleId?: string;
    font: string;
    fontSize: number;
    colorHex: string;
    hasMarkup?: boolean;
  };
  busy: boolean;
  onClose: () => void;
  onRun: (args: Record<string, unknown>) => Promise<void>;
}

export const TypeStylesDialog: React.FC<TypeStylesDialogProps> = ({
  styles,
  active,
  busy,
  onClose,
  onRun,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<"character" | "paragraph">("character");
  const [selectedId, setSelectedId] = useState(active?.styleId ?? styles[0]?.id ?? "");
  const [confirm, setConfirm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (!el.open) el.showModal();
    return () => {
      if (el.open) el.close();
    };
  }, []);

  const selected = styles.find((s) => s.id === selectedId) ?? styles[0] ?? null;
  const linked = active?.styleId ? styles.find((s) => s.id === active.styleId) : undefined;
  const canUseLayer = Boolean(active);

  const run = async (args: Record<string, unknown>) => {
    setError(null);
    setConfirm(null);
    try {
      await onRun(args);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 460, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="type-styles-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="type-styles-title" className="dialog-title">Text Styles</h2>
        <button type="button" className="icon-btn" aria-label="Close" onClick={onClose} disabled={busy}>X</button>
      </div>
      <div className="dialog-body">
        {!canUseLayer && <p className="meta-dim">Select a text layer to link a style</p>}
        {active && (
          <p className="meta-dim">
            Current layer is {active.name} in {active.font} at {active.fontSize} px
            {linked ? ` using ${linked.name}` : " with no style linked"}
          </p>
        )}
        {active?.hasMarkup && (
          <p role="note">This layer has mixed formatting and a style will replace it across the whole layer</p>
        )}
        <div className="form-grid">
          <label htmlFor="ts-name" className="field-label">Style name</label>
          <input
            id="ts-name"
            className="text-input"
            value={name}
            placeholder="Style name"
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          <label htmlFor="ts-kind" className="field-label">Kind</label>
          <select id="ts-kind" className="text-input" value={kind} disabled={busy} onChange={(e) => setKind(e.target.value as "character" | "paragraph")}>
            <option value="character">Character</option>
            <option value="paragraph">Paragraph</option>
          </select>
        </div>
        <div>
          <button type="button" className="btn btn-primary" disabled={busy || !canUseLayer || name.trim() === ""} onClick={() => void run({ action: "create", kind, name: name.trim(), layerId: active?.id })}>Create and link</button>
        </div>
        {styles.length === 0 ? (
          <p className="meta-dim">No styles yet so create the first one from the current layer</p>
        ) : (
          <ul>
            {styles.map((s) => (
              <li key={s.id}>
                <button type="button" className="btn btn-secondary" aria-pressed={selected?.id === s.id} disabled={busy} onClick={() => { setSelectedId(s.id); setConfirm(null); }}>
                  <span style={{ display: "inline-block", width: 12, height: 12, borderRadius: 3, background: s.colorHex }} />
                  {s.name} {s.kind === "character" ? "Character" : "Paragraph"} linked to {s.linkedCount}
                  {active?.styleId === s.id ? " Current" : ""}
                </button>
              </li>
            ))}
          </ul>
        )}
        {selected && (
          <div>
            <p className="meta-dim">
              {selected.font} at {selected.fontSize} px with tracking {selected.letterSpacing}
              {selected.kind === "paragraph" ? ` leading ${selected.lineSpacing ?? "auto"} aligned ${selected.justify ?? "left"}` : ""}
            </p>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
              <button type="button" className="btn btn-secondary" disabled={busy || !canUseLayer} onClick={() => void run({ action: "apply", styleId: selected.id, layerId: active?.id })}>Apply</button>
              {confirm === `update-${selected.id}` ? (
                <>
                  <span>Redefining affects every linked layer</span>
                  <button type="button" className="btn btn-secondary" disabled={busy || !canUseLayer} onClick={() => void run({ action: "update", styleId: selected.id, layerId: active?.id })}>Confirm redefine</button>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(null)}>Keep</button>
                </>
              ) : (
                <button type="button" className="btn btn-secondary" disabled={busy || !canUseLayer} onClick={() => setConfirm(`update-${selected.id}`)}>Redefine</button>
              )}
              <button type="button" className="btn btn-secondary" disabled={busy || name.trim() === ""} onClick={() => void run({ action: "rename", styleId: selected.id, name: name.trim() })}>Rename</button>
              {confirm === `delete-${selected.id}` ? (
                <>
                  <span>Deleting keeps text looks but removes the style</span>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => void run({ action: "delete", styleId: selected.id })}>Confirm delete</button>
                  <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(null)}>Keep</button>
                </>
              ) : (
                <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => setConfirm(`delete-${selected.id}`)}>Delete</button>
              )}
              <button type="button" className="btn btn-secondary" disabled={busy || !canUseLayer} onClick={() => void run({ action: "detach", layerId: active?.id })}>Unlink</button>
            </div>
            <p className="meta-dim">One style per text layer and unlinking keeps the current looks</p>
          </div>
        )}
        {error && <p role="alert">{error}</p>}
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" onClick={onClose} disabled={busy}>Close</button>
      </div>
    </dialog>
  );
};
