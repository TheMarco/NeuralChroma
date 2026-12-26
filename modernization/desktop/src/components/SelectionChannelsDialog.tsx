import React, { useEffect, useMemo, useRef, useState } from "react";
import { X } from "@phosphor-icons/react";
import type { SelectionChannel } from "../protocol";

export type SelectionChannelsMode = "save" | "load" | "manage";

interface SelectionChannelsDialogProps {
  mode: SelectionChannelsMode;
  channels: SelectionChannel[];
  hasSelection: boolean;
  busy: boolean;
  onClose: () => void;
  onRun: (command: string, args: Record<string, unknown>) => Promise<void>;
  onEdit: (channelId: string) => void;
}

type Tab = SelectionChannelsMode;
type Operation = "replace" | "add" | "subtract" | "intersect";

const OPERATIONS: Array<{ value: Operation; label: string }> = [
  { value: "replace", label: "Replace" },
  { value: "add", label: "Add" },
  { value: "subtract", label: "Subtract" },
  { value: "intersect", label: "Intersect" },
];

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "save", label: "Save Selection" },
  { id: "load", label: "Load Selection" },
  { id: "manage", label: "Alpha Channels" },
];

const defaultChannelName = (channels: SelectionChannel[]): string => {
  const taken = new Set(channels.map((c) => c.name.trim().toLowerCase()));
  let n = 1;
  while (taken.has(`alpha ${n}`)) n += 1;
  return `Alpha ${n}`;
};

export const SelectionChannelsDialog: React.FC<SelectionChannelsDialogProps> = ({
  mode,
  channels,
  hasSelection,
  busy,
  onClose,
  onRun,
  onEdit,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [tab, setTab] = useState<Tab>(mode);
  const [error, setError] = useState<string | null>(null);
  const [running, setRunning] = useState(false);

  // Save state
  const [newName, setNewName] = useState(() => defaultChannelName(channels));
  const [destId, setDestId] = useState<string | null>(null);
  const [saveOp, setSaveOp] = useState<Operation>("replace");
  // Load state
  const [loadId, setLoadId] = useState<string | null>(channels[0]?.id ?? null);
  const [loadOp, setLoadOp] = useState<Operation>("replace");
  const [invert, setInvert] = useState(false);
  // Manage state
  const [selectedId, setSelectedId] = useState<string | null>(channels[0]?.id ?? null);
  const [renameName, setRenameName] = useState("");
  const [manageNewName, setManageNewName] = useState("");
  const [confirmDelete, setConfirmDelete] = useState(false);

  const disabled = busy || running;

  useEffect(() => {
    const el = dialogRef.current;
    if (el && !el.open) el.showModal();
  }, []);

  useEffect(() => {
    setTab(mode);
  }, [mode]);

  // Retain a valid selection across channel updates; clear a stale one.
  useEffect(() => {
    const ids = new Set(channels.map((c) => c.id));
    const first = channels[0]?.id ?? null;
    setDestId((prev) => (prev && ids.has(prev) ? prev : null));
    setLoadId((prev) => (prev && ids.has(prev) ? prev : first));
    setSelectedId((prev) => (prev && ids.has(prev) ? prev : first));
  }, [channels]);

  useEffect(() => {
    setConfirmDelete(false);
    const current = channels.find((c) => c.id === selectedId);
    if (current) setRenameName(current.name);
  }, [selectedId, channels]);

  const byId = useMemo(() => new Map(channels.map((c) => [c.id, c])), [channels]);
  const selected = selectedId ? (byId.get(selectedId) ?? null) : null;
  const dest = destId ? (byId.get(destId) ?? null) : null;
  const namesTaken = useMemo(
    () => new Set(channels.map((c) => c.name.trim().toLowerCase())),
    [channels],
  );

  const trimmedNew = newName.trim();
  const newNameError =
    !trimmedNew ? "Enter a channel name" : namesTaken.has(trimmedNew.toLowerCase()) ? "A channel with this name already exists" : null;

  const trimmedManageNew = manageNewName.trim();
  const manageNewError =
    !trimmedManageNew
      ? "Enter a channel name"
      : namesTaken.has(trimmedManageNew.toLowerCase())
        ? "A channel with this name already exists"
        : null;

  const trimmedRename = renameName.trim();
  const renameError = !selected
    ? null
    : !trimmedRename
      ? "Enter a channel name"
      : channels.some((c) => c.id !== selected.id && c.name.trim().toLowerCase() === trimmedRename.toLowerCase())
        ? "A channel with this name already exists"
        : null;

  const run = async (command: string, args: Record<string, unknown>, opts?: { keepOpen?: boolean }) => {
    setError(null);
    setRunning(true);
    try {
      await onRun(command, args);
      if (!opts?.keepOpen) onClose();
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };

  const handleSaveNew = () => {
    if (newNameError || !hasSelection || disabled) return;
    void run("select.save", { name: trimmedNew });
  };

  const handleSaveInto = () => {
    if (!dest || dest.locked || !hasSelection || disabled) return;
    void run("select.save", { channelId: dest.id, operation: saveOp });
  };

  const handleLoad = () => {
    if (!loadId || disabled) return;
    void run("select.load", { channelId: loadId, operation: loadOp, invert });
  };

  const handleManage = (action: "create" | "rename" | "duplicate" | "invert" | "delete", extra?: Record<string, unknown>) =>
    void run("channel.manage", { action, ...extra }, { keepOpen: true });

  const renderChannelList = (
    value: string | null,
    onPick: (id: string) => void,
    name: string,
    label: string,
  ) => (
    <div role="radiogroup" aria-label={label} style={{ display: "flex", flexDirection: "column", gap: 4, maxHeight: 220, overflowY: "auto" }}>
      {channels.map((c) => (
        <label
          key={c.id}
          style={{
            display: "flex",
            alignItems: "center",
            gap: 8,
            padding: "6px 8px",
            borderRadius: 6,
            border: "1px solid var(--border-subtle)",
            background: value === c.id ? "var(--surface-raised)" : "transparent",
            fontSize: 12,
            cursor: disabled ? "default" : "pointer",
          }}
        >
          <input
            type="radio"
            name={name}
            checked={value === c.id}
            disabled={disabled}
            onChange={() => onPick(c.id)}
            aria-label={`${c.name}${c.locked ? " (locked)" : ""}${c.visible ? "" : " (hidden)"}`}
          />
          <span style={{ flex: 1, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.name}</span>
          {c.locked && <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>Locked</span>}
          {!c.visible && <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>Hidden</span>}
        </label>
      ))}
    </div>
  );

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 480, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="selection-channels-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) onClose();
      }}
      onClose={onClose}
    >
      <div className="dialog-header" style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h2 id="selection-channels-title" className="dialog-title">
          Selection &amp; Channels
        </h2>
        <button type="button" className="icon-btn" disabled={disabled} aria-label="Close Selection and Channels dialog" onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <div className="segmented-mini" role="group" aria-label="Selection channels view">
          {TABS.map((t) => (
            <button
              key={t.id}
              type="button"
              aria-pressed={tab === t.id}
              className={tab === t.id ? "is-active" : undefined}
              disabled={disabled}
              onClick={() => {
                setTab(t.id);
                setError(null);
                setConfirmDelete(false);
              }}
            >
              {t.label}
            </button>
          ))}
        </div>

        {error && (
          <div role="alert" style={{ fontSize: 12, color: "var(--ink-warning)" }}>
            {error}
          </div>
        )}

        {tab === "save" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
            {!hasSelection && (
              <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>
                There is no active selection. Make a selection on the canvas first, then save it here.
              </p>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                handleSaveNew();
              }}
              style={{ display: "flex", flexDirection: "column", gap: 6 }}
            >
              <label className="field-label" htmlFor="save-new-name">
                Save as new alpha channel
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="save-new-name"
                  className="text-input"
                  value={newName}
                  disabled={disabled}
                  placeholder="Channel name"
                  aria-label="New channel name"
                  onChange={(e) => setNewName(e.target.value)}
                />
                <button type="submit" className="btn btn-primary" disabled={disabled || !hasSelection || !!newNameError}>
                  {running ? "Saving…" : "Save"}
                </button>
              </div>
              {newNameError && trimmedNew && <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>{newNameError}</span>}
            </form>

            <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
              <span className="field-label" id="save-dest-label">
                Save into existing channel
              </span>
              {channels.length === 0 ? (
                <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>
                  Save the selection as a new channel above.
                </p>
              ) : (
                <>
                  {renderChannelList(destId, setDestId, "save-dest", "Existing destination channel")}
                  <label className="field-label" htmlFor="save-op">
                    Operation
                  </label>
                  <select
                    id="save-op"
                    className="select-input"
                    value={saveOp}
                    disabled={disabled}
                    aria-label="Save operation"
                    onChange={(e) => setSaveOp(e.target.value as Operation)}
                  >
                    {OPERATIONS.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                  {dest?.locked && (
                    <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                      “{dest.name}” is locked and cannot be overwritten.
                    </span>
                  )}
                  <div>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      disabled={disabled || !hasSelection || !dest || dest.locked}
                      onClick={handleSaveInto}
                    >
                      {dest ? `${OPERATIONS.find((o) => o.value === saveOp)?.label} into “${dest.name}”` : "Choose a channel above"}
                    </button>
                  </div>
                </>
              )}
            </div>
          </div>
        )}

        {tab === "load" && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              handleLoad();
            }}
            style={{ display: "flex", flexDirection: "column", gap: 8 }}
          >
            {channels.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>
                No saved alpha channels yet. Save the current selection first, or create one in Alpha Channels.
              </p>
            ) : (
              <>
                {renderChannelList(loadId, setLoadId, "load-src", "Channel to load as selection")}
                <div style={{ display: "flex", gap: 8 }}>
                  <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: 4 }}>
                    <label className="field-label" htmlFor="load-op">
                      Operation
                    </label>
                    <select
                      id="load-op"
                      className="select-input"
                      value={loadOp}
                      disabled={disabled}
                      aria-label="Load operation"
                      onChange={(e) => setLoadOp(e.target.value as Operation)}
                    >
                      {OPERATIONS.map((o) => (
                        <option key={o.value} value={o.value}>
                          {o.label}
                        </option>
                      ))}
                    </select>
                  </div>
                  <label style={{ display: "flex", alignItems: "flex-end", gap: 6, fontSize: 12, paddingBottom: 5 }}>
                    <input type="checkbox" checked={invert} disabled={disabled} onChange={(e) => setInvert(e.target.checked)} />
                    Invert
                  </label>
                </div>
              </>
            )}
            <div>
              <button type="submit" className="btn btn-primary" disabled={disabled || !loadId}>
                {running ? "Loading…" : "Load Selection"}
              </button>
            </div>
          </form>
        )}

        {tab === "manage" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            {channels.length === 0 ? (
              <p style={{ margin: 0, fontSize: 12, color: "var(--ink-secondary)" }}>
                No alpha channels yet. Create one below to store a reusable mask or selection.
              </p>
            ) : (
              <>
                {renderChannelList(selectedId, (id) => setSelectedId(id), "manage-src", "Alpha channel to manage")}
                {selected && (
                  <div style={{ display: "flex", flexDirection: "column", gap: 8, borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}>
                    {hasSelection && <small>Painting a channel is limited to the current selection. Deselect to paint anywhere.</small>}
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={disabled || selected.locked}
                        onClick={() => {
                          onClose();
                          onEdit(selected.id);
                        }}
                      >
                        Edit on Canvas
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={disabled}
                        onClick={() => handleManage("duplicate", { channelId: selected.id })}
                      >
                        Duplicate
                      </button>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        disabled={disabled || selected.locked}
                        title={selected.locked ? "Locked channels cannot be inverted" : undefined}
                        onClick={() => handleManage("invert", { channelId: selected.id })}
                      >
                        Invert
                      </button>
                      {!confirmDelete ? (
                        <button
                          type="button"
                          className="btn btn-secondary"
                          disabled={disabled || selected.locked}
                          title={selected.locked ? "Locked channels cannot be deleted" : undefined}
                          onClick={() => setConfirmDelete(true)}
                        >
                          Delete
                        </button>
                      ) : (
                        <>
                          <span style={{ fontSize: 12, alignSelf: "center" }}>Delete “{selected.name}”?</span>
                          <button
                            type="button"
                            className="btn btn-primary"
                            disabled={disabled}
                            onClick={() => {
                              setConfirmDelete(false);
                              handleManage("delete", { channelId: selected.id });
                            }}
                          >
                            Confirm
                          </button>
                          <button type="button" className="btn btn-secondary" disabled={disabled} onClick={() => setConfirmDelete(false)}>
                            Keep
                          </button>
                        </>
                      )}
                    </div>
                    <form
                      onSubmit={(e) => {
                        e.preventDefault();
                        if (!selected || selected.locked || renameError || disabled) return;
                        handleManage("rename", { channelId: selected.id, name: trimmedRename });
                      }}
                      style={{ display: "flex", gap: 8 }}
                    >
                      <input
                        className="text-input"
                        value={renameName}
                        disabled={disabled || selected.locked}
                        aria-label={`Rename channel ${selected.name}`}
                        placeholder="Channel name"
                        onChange={(e) => setRenameName(e.target.value)}
                      />
                      <button type="submit" className="btn btn-secondary" disabled={disabled || selected.locked || !!renameError}>
                        Rename
                      </button>
                    </form>
                    {renameError && trimmedRename && (
                      <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>{renameError}</span>
                    )}
                    {selected.locked && (
                      <span style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                        “{selected.name}” is locked — rename, invert and delete are unavailable, but it can still be duplicated.
                      </span>
                    )}
                  </div>
                )}
              </>
            )}
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (manageNewError || disabled) return;
                setManageNewName("");
                handleManage("create", { name: trimmedManageNew });
              }}
              style={{ display: "flex", flexDirection: "column", gap: 6, borderTop: "1px solid var(--border-subtle)", paddingTop: 10 }}
            >
              <label className="field-label" htmlFor="manage-new-name">
                New empty channel
              </label>
              <div style={{ display: "flex", gap: 8 }}>
                <input
                  id="manage-new-name"
                  className="text-input"
                  value={manageNewName}
                  disabled={disabled}
                  placeholder={defaultChannelName(channels)}
                  aria-label="New empty channel name"
                  onChange={(e) => setManageNewName(e.target.value)}
                />
                <button type="submit" className="btn btn-secondary" disabled={disabled || !!manageNewError || !trimmedManageNew}>
                  Create
                </button>
              </div>
            </form>
          </div>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={disabled} onClick={onClose}>
          Close
        </button>
      </div>
    </dialog>
  );
};
