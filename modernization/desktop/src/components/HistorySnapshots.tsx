import React, { useMemo, useState } from "react";

export interface HistorySnapshot {
  id: string;
  name: string;
  revision: number;
}

interface HistorySnapshotsProps {
  snapshots: HistorySnapshot[];
  sourceId: string | null;
  busy: boolean;
  canPaint: boolean;
  onChoose: (id: string) => void;
  onManage: (
    action: "create" | "rename" | "delete",
    id?: string,
    name?: string,
  ) => Promise<void>;
  onBrush: () => void;
  onRestore: () => void;
  onOpenCopy: () => void;
}

function uniqueDefaultName(snapshots: HistorySnapshot[]): string {
  const taken = new Set(snapshots.map((s) => s.name.trim().toLowerCase()));
  let n = snapshots.length + 1;
  while (taken.has(`snapshot ${n}`)) n += 1;
  return `Snapshot ${n}`;
}

export const HistorySnapshots: React.FC<HistorySnapshotsProps> = ({
  snapshots,
  sourceId,
  busy,
  canPaint,
  onChoose,
  onManage,
  onBrush,
  onRestore,
  onOpenCopy,
}) => {
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editingName, setEditingName] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const placeholder = useMemo(() => uniqueDefaultName(snapshots), [snapshots]);
  const selected = snapshots.find((s) => s.id === sourceId) ?? null;
  const controlsDisabled = busy || pending;

  async function run(action: "create" | "rename" | "delete", id?: string, name?: string) {
    setPending(true);
    setError(null);
    try {
      await onManage(action, id, name);
      return true;
    } catch (e) {
      setError(e instanceof Error ? e.message : "Snapshot action failed.");
      return false;
    } finally {
      setPending(false);
    }
  }

  function nameTaken(name: string, exceptId?: string): boolean {
    const needle = name.trim().toLowerCase();
    return snapshots.some(
      (s) => s.id !== exceptId && s.name.trim().toLowerCase() === needle,
    );
  }

  async function handleCreate() {
    const name = (draft.trim() || placeholder).trim();
    if (!name) {
      setError("Enter a snapshot name.");
      return;
    }
    if (nameTaken(name)) {
      setError(`A snapshot named "${name}" already exists.`);
      return;
    }
    if (await run("create", undefined, name)) setDraft("");
  }

  async function handleRename(id: string) {
    const name = editingName.trim();
    if (!name) {
      setError("Snapshot name cannot be empty.");
      return;
    }
    if (nameTaken(name, id)) {
      setError(`A snapshot named "${name}" already exists.`);
      return;
    }
    if (!await run("rename", id, name)) return;
    setEditingId(null);
    setEditingName("");
  }

  async function handleDelete(id: string) {
    await run("delete", id);
    if (confirmId === id) setConfirmId(null);
  }

  return (
    <section
      aria-label="History snapshots"
      style={{ padding: "8px 8px 4px", borderBottom: "1px solid var(--border-subtle)" }}
    >
      <div
        style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}
      >
        <span className="inline-label" id="snapshots-heading">
          Snapshots
        </span>
        <span className="inline-label tabular" aria-live="polite">
          {snapshots.length === 0 ? "none" : `${snapshots.length}`}
        </span>
      </div>

      <div style={{ display: "flex", gap: 6, marginTop: 6 }} aria-labelledby="snapshots-heading">
        <label htmlFor="snapshot-name" className="visually-hidden">
          New snapshot name
        </label>
        <input
          id="snapshot-name"
          type="text"
          value={draft}
          placeholder={placeholder}
          disabled={controlsDisabled}
          onChange={(e) => {
            setDraft(e.target.value);
            if (error) setError(null);
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleCreate();
            }
          }}
          style={{
            flex: "1 1 auto",
            minWidth: 0,
            height: 26,
            padding: "0 8px",
            borderRadius: "var(--radius-control)",
            border: "1px solid var(--border-subtle)",
            background: "var(--surface-raised)",
            color: "var(--ink-primary)",
            font: "inherit",
            fontSize: 12,
          }}
        />
        <button
          type="button"
          className="btn btn-primary"
          disabled={controlsDisabled}
          onClick={() => void handleCreate()}
          title="Save a snapshot of the current state"
        >
          Save
        </button>
      </div>

      {snapshots.length === 0 ? (
        <p className="empty-hint" style={{ padding: "8px 2px 4px" }}>
          No snapshots yet. Save one to paint from it or restore it later.
        </p>
      ) : (
        <div style={{ display: "flex", gap: 6, marginTop: 6 }}>
          <label htmlFor="snapshot-source" className="visually-hidden">
            Snapshot source
          </label>
          <select
            id="snapshot-source"
            value={sourceId ?? ""}
            disabled={controlsDisabled}
            onChange={(e) => onChoose(e.target.value)}
            style={{
              flex: "1 1 auto",
              minWidth: 0,
              height: 26,
              borderRadius: "var(--radius-control)",
              border: "1px solid var(--border-subtle)",
              background: "var(--surface-raised)",
              color: "var(--ink-primary)",
              font: "inherit",
              fontSize: 12,
            }}
          >
            {snapshots.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · r{s.revision}
              </option>
            ))}
          </select>
        </div>
      )}

      {snapshots.length > 0 && selected && (
        <div style={{ marginTop: 4 }}>
          {editingId === selected.id ? (
            <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <label htmlFor="snapshot-rename" className="visually-hidden">
                Rename snapshot
              </label>
              <input
                id="snapshot-rename"
                type="text"
                value={editingName}
                autoFocus
                disabled={controlsDisabled}
                onChange={(e) => setEditingName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    void handleRename(selected.id);
                  } else if (e.key === "Escape") {
                    setEditingId(null);
                    setEditingName("");
                  }
                }}
                style={{
                  flex: "1 1 auto",
                  minWidth: 0,
                  height: 24,
                  padding: "0 6px",
                  borderRadius: "var(--radius-control)",
                  border: "1px solid var(--accent-focus)",
                  background: "var(--surface-raised)",
                  color: "var(--ink-primary)",
                  font: "inherit",
                  fontSize: 12,
                }}
              />
              <button
                type="button"
                className="btn"
                disabled={controlsDisabled}
                onClick={() => void handleRename(selected.id)}
                style={{ height: 24, padding: "0 8px" }}
              >
                Done
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={controlsDisabled}
                onClick={() => {
                  setEditingId(null);
                  setEditingName("");
                }}
                style={{ height: 24, padding: "0 8px" }}
              >
                Cancel
              </button>
            </div>
          ) : confirmId === selected.id ? (
            <div
              style={{ display: "flex", gap: 6, alignItems: "center", flexWrap: "wrap" }}
              role="group"
              aria-label={`Delete ${selected.name}?`}
            >
              <span className="inline-label">Delete “{selected.name}”?</span>
              <button
                type="button"
                className="btn"
                disabled={controlsDisabled}
                onClick={() => void handleDelete(selected.id)}
                style={{ height: 24, padding: "0 8px" }}
              >
                Yes, delete
              </button>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={controlsDisabled}
                onClick={() => setConfirmId(null)}
                style={{ height: 24, padding: "0 8px" }}
              >
                Keep
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 2, alignItems: "center" }}>
              <span className="inline-label tabular" style={{ flex: "1 1 auto", minWidth: 0 }}>
                r{selected.revision}
              </span>
              <button
                type="button"
                className="text-btn"
                disabled={controlsDisabled}
                onClick={() => {
                  setConfirmId(null);
                  setEditingId(selected.id);
                  setEditingName(selected.name);
                }}
              >
                Rename
              </button>
              <button
                type="button"
                className="text-btn"
                disabled={controlsDisabled}
                onClick={() => {
                  setEditingId(null);
                  setConfirmId(selected.id);
                }}
              >
                Delete
              </button>
            </div>
          )}
        </div>
      )}

      <div
        className="btn-group"
        style={{ marginTop: 6, flexWrap: "wrap" }}
        role="group"
        aria-label="Snapshot actions"
      >
        <button
          type="button"
          className="btn"
          disabled={controlsDisabled || !canPaint || !sourceId}
          onClick={onBrush}
          title={
            !canPaint
              ? "Select a paintable layer to use the history brush"
              : !sourceId
                ? "Save a snapshot first"
                : "Paint from the selected snapshot"
          }
          style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
        >
          Brush
        </button>
        <button
          type="button"
          className="btn"
          disabled={controlsDisabled || !canPaint || !sourceId}
          onClick={onRestore}
          title={!sourceId ? "Save a snapshot first" : "Restore current layer pixels"}
          style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
        >
          Restore layer
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={controlsDisabled || !sourceId}
          onClick={onOpenCopy}
          title={!sourceId ? "Save a snapshot first" : "Open snapshot as a new document"}
          style={{ height: 24, padding: "0 8px", fontSize: 11.5 }}
        >
          Open copy
        </button>
      </div>

      {error && (
        <p
          role="alert"
          style={{
            margin: "6px 0 0",
            fontSize: 11.5,
            color: "var(--ink-error)",
            overflowWrap: "anywhere",
          }}
        >
          {error}
        </p>
      )}

      <p className="inline-label" style={{ margin: "6px 0 2px", fontSize: 11 }}>
        Snapshots last until the document closes.
      </p>
    </section>
  );
};
