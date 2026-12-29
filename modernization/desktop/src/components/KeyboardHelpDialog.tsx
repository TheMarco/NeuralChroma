import { ShortcutEditor, type ShortcutEditorProps } from "./ShortcutEditor";
import React, { useEffect, useMemo, useRef, useState } from "react";
import { SupportedLocale, t } from "../i18n";
import type { PaletteCommand } from "./CommandPalette";
import {
  QUICK_KEY_SLOTS,
  isQuickKeySlot,
  quickKeyLabel,
  readQuickKeys,
} from "../utils/quickKeys";

interface KeyboardHelpDialogProps {
  editor?:ShortcutEditorProps;
  open: boolean;
  locale: SupportedLocale;
  onClose: () => void;
  /** Palette commands available for quick-key assignment. Omit to show built-in help only. */
  commands?: PaletteCommand[];
  /** Current assignments: slot "1".."9" -> command id. Uncontrolled when omitted. */
  bindings?: Record<string, string>;
  /** Called with the next bindings for every valid bind/change/remove. */
  onBindingsChange?: (bindings: Record<string, string>) => void;
}

interface ShortcutRow {
  keys: string;
  action: string;
}

const CANVAS_SHORTCUTS: ShortcutRow[] = [
  { keys: "⌘N / ⌘O / ⌥⌘V", action: "New Document / Open Project or Image / New Document from Clipboard" },
  { keys: "⌘S / ⇧⌘S / ⌥⇧⌘S / ⌥⇧⌘W", action: "Save Project / Save As / Save Copy / Export Image" },
  { keys: "⌘Z / ⇧⌘Z / Ctrl+Y", action: "Undo / Redo / Redo on Windows and Linux" },
  { keys: "⌘C / ⇧⌘C / ⌘X / ⌘V", action: "Copy / Copy Merged / Cut / Paste" },
  { keys: "⌥⌘I / ⌥⌘C", action: "Image Size (Resample) / Canvas Size" },
  { keys: "⌘T / ⌘K / ⌘/", action: "Free Transform / Command Palette / Inline Generative Fill" },
  { keys: "⌘+ / ⌘− / ⌘0 / ⌘1", action: "Zoom In / Zoom Out / Zoom to Fit / Actual Size 100%" },
  { keys: "Space (hold) / Ctrl+Scroll or ⌘+Scroll / ⌘R", action: "Pan / Wheel Zoom / Show or Hide Rulers" },
  { keys: "⇧⌘H", action: "Show or hide selection edges without deselecting" },
  { keys: "⌘L / ⌘M / ⌘U / ⌘I / ⇧⌘U", action: "Levels / Curves / Hue-Saturation / Invert / Desaturate" },
];

const TOOL_SHORTCUTS: ShortcutRow[] = [
  { keys: "V / ⌥+Drag / Arrows (+⇧)", action: "Move / Duplicate Drag / 1 px or 10 px Nudge" },
  { keys: "M", action: "Rectangle or Elliptical Marquee (⇧ Add · ⌥ Sub · ⇧⌥ Intersect)" },
  { keys: "L / W / ⇧W", action: "Freehand, Polygonal or Magnetic Lasso / Magic Wand / Quick or Object Selection" },
  { keys: "G", action: "Paint Bucket or Gradient (hold ⌥ for Eyedropper)" },
  { keys: "B / E / P / [ ] / { }", action: "Brush / Eraser (hold for temporary) / Pencil (hold ⌥ for Eyedropper) · Size and Hardness" },
  { keys: "S / Y / J / O / R (⇧J)", action: "Clone / History Brush / Heal / Dodge-Burn Toggle / Smudge (⇧J Clipping Overlay)" },
  { keys: "Shift-click with Eyedropper", action: "Pin a reading in View → Color Samplers" },
  { keys: "I / T / N / C / U", action: "Eyedropper / Type / Pen / Crop / Shape" },
  { keys: "H / Z / Q / ⇧Q / \\", action: "Hand / Zoom / Quick Mask / Radial Palette / Split Compare" },
  { keys: "X / D / ⇧⌫ / ⌥⌫ / ⌘⌫ / 1–9,0", action: "Swap FG-BG / Reset B&W / Content-Aware Fill / Fill FG-BG / Brush or Layer Opacity" },
];

const LAYER_SHORTCUTS: ShortcutRow[] = [
  { keys: "⌘E / ⇧⌘E / ⌥⇧⌘E", action: "Merge Down or Selected / Merge Visible / Stamp Visible" },
  { keys: "⌘J / ⇧⌘J", action: "Duplicate or Layer via Copy / Layer via Cut" },
  { keys: "⌘G / ⇧⌘G / ⌥⌘G / ⇧⌘N", action: "Group Layers / Ungroup (Inline Fill outside groups) / Clipping Mask / New Layer" },
  { keys: "⌘-Click Thumb / ⌥-Click Eye", action: "Load Layer or Mask Selection / Solo Layer" },
  { keys: "⌥-Click / ⇧-Click Mask Thumb", action: "Isolate Mask View / Temporarily Disable Mask" },
  { keys: "Drag / ⌥-Drag Mask Thumb", action: "Move / Copy a pixel mask to another layer" },
  { keys: "Right-Click Layer", action: "Full Layer Menu (Merge, Flatten, Rasterize, Masks)" },
  { keys: "⇧⌘D", action: "Reselect" },
  { keys: "⌘F", action: "Repeat Last Filter" },
  { keys: "⌘A / ⌘D / ⇧⌘I / ⌫", action: "Select All / Deselect / Invert Selection / Clear Selected Pixels" },
];

const A11Y_SHORTCUTS: ShortcutRow[] = [
  { keys: "Shift + F10", action: "Layers Here at the pointer or canvas center" },
  { keys: "F6 / Shift + F6", action: "Cycle focus between Topbar, Tools, Canvas, and Inspector" },
  { keys: "F2 / Tab / Ctrl+Tab", action: "Rename Active Layer / Toggle Focus Mode / Cycle Documents" },
  { keys: "Esc", action: "Close popovers first, then cancel the active edit" },
  { keys: "Dock Splitter + Arrows", action: "Keyboard-resize Inspector and Properties split panes" },
  { keys: "? / F1", action: "Open keyboard help and Customize / Open the Complete Manual" },
  { keys: "--safe-mode", action: "Launch in Safe Mode (pauses optional local assist, resets dock defaults)" },
];

const MAX_SEARCH_RESULTS = 30;

export const KeyboardHelpDialog: React.FC<KeyboardHelpDialogProps> = ({
  open,
  locale,
  onClose,
  commands,
  bindings,
  onBindingsChange, editor,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [internalBindings, setInternalBindings] = useState<Record<string, string>>(() => readQuickKeys());
  const [custom, showCustom] = useState<boolean|"editor">(false);
  const [query, setQuery] = useState("");
  const [selectedSlot, setSelectedSlot] = useState<string>("1");
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    const dlg = dialogRef.current;
    if (!dlg) return;
    if (open && !dlg.open) {
      dlg.showModal();
    } else if (!open && dlg.open) {
      dlg.close();
    }
  }, [open ]);

  const effective = bindings ?? internalBindings;
  const commandList = commands ?? [];
  const byId = useMemo(() => new Map(commandList.map((c) => [c.id, c])), [commandList]);

  const results = useMemo(() => {
    const q = query.trim().toLowerCase();
    const pool = q
      ? commandList.filter((c) => {
          const hay = `${c.label} ${c.category} ${c.id} ${c.synonyms.join(" ")}`.toLowerCase();
          return q.split(/\s+/).every((token) => hay.includes(token));
        })
      : commandList.filter((c) => c.enabled);
    return pool.slice(0, MAX_SEARCH_RESULTS);
  }, [commandList, query]);

  if (!open) return null;

  const commit = (next: Record<string, string>) => {
    if (bindings === undefined) setInternalBindings(next);
    onBindingsChange?.(next);
  };

  const assign = (slot: string, commandId: string) => {
    const id = commandId.trim();
    if (!isQuickKeySlot(slot) || !id) return;
    // Reject unknown ids when a command list is provided; without one there
    // is nothing to validate against, so still accept the id.
    if (commandList.length > 0 && !byId.has(id)) return;
    const next: Record<string, string> = { ...effective };
    const conflictSlot = QUICK_KEY_SLOTS.find((s) => s !== slot && next[s] === id);
    if (conflictSlot) delete next[conflictSlot];
    next[slot] = id;
    commit(next);
    const label = byId.get(id)?.label ?? id;
    setNotice(
      conflictSlot
        ? `"${label}" moved from ${quickKeyLabel(conflictSlot)} to ${quickKeyLabel(slot)}.`
        : `"${label}" assigned to ${quickKeyLabel(slot)}.`,
    );
  };

  const remove = (slot: string) => {
    if (!isQuickKeySlot(slot) || !(slot in effective)) return;
    const next: Record<string, string> = { ...effective };
    const label = byId.get(next[slot])?.label ?? next[slot];
    delete next[slot];
    commit(next);
    setNotice(`"${label}" removed from ${quickKeyLabel(slot)}.`);
  };

  const renderSection = (title: string, rows: ShortcutRow[]) => (
    <section className="help-section">
      <h4>{title}</h4>
      <table className="shortcut-table">
        <tbody>
          {rows.map((r) => (
            <tr key={r.keys}>
              <td>
                <kbd>{r.keys}</kbd>
              </td>
              <td>{r.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );

  const renderQuickKeys = () => (
    <section className="help-section quick-keys-section" aria-label="Assignable quick commands">
      <h4>Choose a shortcut</h4>
      <p className="quick-keys-hint">
        Press Ctrl+Shift and a number from 1 to 9 to run a saved command outside text fields. Built-in shortcuts stay available. On Windows and Linux use Ctrl wherever a table shows ⌘.
      </p>
      <div className="quick-keys-slots" role="group" aria-label="Quick command slots">
        {QUICK_KEY_SLOTS.map((slot) => {
          const assignedId = effective[slot];
          const assigned = assignedId ? byId.get(assignedId) : undefined;
          return (
            <button
              key={slot}
              type="button"
              className="quick-keys-slot"
              aria-pressed={selectedSlot === slot}
              aria-label={`${quickKeyLabel(slot)}${assigned ? `, assigned to ${assigned.label}` : assignedId ? `, assigned to ${assignedId}` : ", unassigned"}`}
              title={assigned?.label ?? assignedId ?? "Unassigned"}
              onClick={() => {
                setSelectedSlot(slot);
                setNotice(null);
              }}
            >
              {slot}
              <span className="slot-state">{assigned ? "●" : assignedId ? "?" : "—"}</span>
            </button>
          );
        })}
      </div>
      <div className="quick-keys-row">
        <input
          type="search"
          className="quick-keys-search"
          placeholder="Search commands to assign…"
          aria-label="Search commands to assign to the selected quick slot"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <kbd>{quickKeyLabel(selectedSlot)}</kbd>
      </div>
      <ul className="quick-keys-list" aria-label="Matching commands">
        {results.map((cmd) => {
          const boundSlot = QUICK_KEY_SLOTS.find((s) => effective[s] === cmd.id);
          return (
            <li key={cmd.id}>
              <span className="cmd-label" title={cmd.disabledReason ?? cmd.label}>
                {cmd.label} <span className="cmd-cat">{cmd.category}</span>
              </span>
              {boundSlot ? (
                <kbd>
                  {quickKeyLabel(boundSlot)}
                </kbd>
              ) : null}
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                disabled={!cmd.enabled}
                title={
                  cmd.enabled
                    ? `Bind "${cmd.label}" to ${quickKeyLabel(selectedSlot)}`
                    : (cmd.disabledReason ?? "Command unavailable")
                }
                aria-label={`Bind ${cmd.label} to ${quickKeyLabel(selectedSlot)}`}
                onClick={() => assign(selectedSlot, cmd.id)}
              >
                Bind
              </button>
            </li>
          );
        })}
        {results.length === 0 ? <li>No matching commands.</li> : null}
      </ul>
      <ul className="quick-keys-assignments" aria-label="Current quick command assignments">
        {QUICK_KEY_SLOTS.map((slot) => {
          const assignedId = effective[slot];
          if (!assignedId) return null;
          const assigned = byId.get(assignedId);
          return (
            <li key={slot}>
              <kbd>{quickKeyLabel(slot)}</kbd>
              <span className="assigned-label">
                {assigned ? `${assigned.label} ` : `${assignedId} `}
                {!assigned ? <span className="cmd-cat">(unknown command)</span> : null}
                {assigned && !assigned.enabled ? (
                  <span className="cmd-cat"> (currently unavailable{assigned.disabledReason ? `: ${assigned.disabledReason}` : ""})</span>
                ) : null}
              </span>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                aria-label={`Change assignment on ${quickKeyLabel(slot)}`}
                onClick={() => {
                  setSelectedSlot(slot);
                  setQuery(assigned?.label ?? "");
                  setNotice(`Editing ${quickKeyLabel(slot)}: search and Bind a command, or Remove it.`);
                }}
              >
                Change
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-xs"
                aria-label={`Remove assignment from ${quickKeyLabel(slot)}`}
                onClick={() => remove(slot)}
              >
                Remove
              </button>
            </li>
          );
        })}
      </ul>
      <p className="quick-keys-notice" role="status" aria-live="polite">
        {notice ?? "Select a number, find a command and choose Bind. Reassigning a command moves it to the selected number."}
      </p>
    </section>
  );

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog nc-keyboard"
      aria-labelledby="keyboard-help-title"
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
    >
      <div className="dialog-header">
        <h3 className="dialog-title" id="keyboard-help-title">{t(locale, "help.title")}</h3>
        <button
          type="button"
          className="icon-btn"
          aria-label={t(locale, "help.close")}
          onClick={onClose}
        >
          ×
        </button>
      </div>
      <div className="nc-keyboard-nav" role="group" aria-label="Shortcut sections">
        <button type="button" className="pill-toggle" aria-pressed={!custom} onClick={()=>showCustom(false)}>Built-in shortcuts</button>
        <button type="button" className="pill-toggle" aria-pressed={custom===true} onClick={()=>showCustom(true)}>Quick Commands</button>
        {editor&&<button type="button" className="pill-toggle" aria-pressed={custom==="editor"} onClick={()=>showCustom("editor")}>Customize</button>}
      </div>
      <div className="dialog-body" key={custom?"custom":"reference"}>
        {custom==="editor"&&editor?<ShortcutEditor {...editor}/>:custom ? renderQuickKeys() : <div className="help-grid">
        {renderSection(t(locale, "help.sectionCanvas"), CANVAS_SHORTCUTS)}
        {renderSection(t(locale, "help.sectionTools"), TOOL_SHORTCUTS)}
        {renderSection(t(locale, "help.sectionLayers"), LAYER_SHORTCUTS)}
        {renderSection(t(locale, "help.sectionA11y"), A11Y_SHORTCUTS)}
        </div>}
      </div>
      <div className="dialog-footer">
        <button type="button" className="btn btn-primary" onClick={onClose}>
          {t(locale, "help.close")}
        </button>
      </div>
    </dialog>
  );
};
