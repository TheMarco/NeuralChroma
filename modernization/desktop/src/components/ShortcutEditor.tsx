import { useState } from "react";
import type { PaletteCommand } from "./CommandPalette";
import { canRebind, rebind, shortcutKey, type KeyBindings } from "../utils/keyBindings";

export interface ShortcutEditorProps {
  defaults: PaletteCommand[];
  overrides: KeyBindings;
  change: (next: KeyBindings) => void;
}

export function ShortcutEditor({ defaults, overrides, change }: ShortcutEditorProps) {
  const [query, search] = useState("");
  const [record, capture] = useState("");
  const [notice, notify] = useState("");
  const [swap, confirm] = useState<{ next: KeyBindings; label: string }>();
  function apply(c: PaletteCommand, key: string) {
    capture("");
    confirm(undefined);
    const proposal = rebind(defaults, overrides, c, key);
    if (!proposal) {
      notify("That shortcut is reserved. Try another letter or modifier.");
      return;
    }
    if (proposal.conflict) {
      const displaced = overrides[c.id] ?? c.shortcut;
      confirm({
        next: proposal.next,
        label:
          "Assign " +
          key +
          " to " +
          c.label +
          " and " +
          (displaced
            ? "move " + proposal.conflict.label + " to " + displaced
            : "clear the shortcut for " + proposal.conflict.label) +
          "?",
      });
    } else {
      change(proposal.next);
      notify(c.label + " updated");
    }
  }
  const rows = defaults.filter(
    (c) =>
      canRebind(c) &&
      [c.category, c.label, overrides[c.id] ?? c.shortcut, ...c.synonyms]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  return (
    <section className="everyday-body">
      <input
        type="search"
        className="text-input"
        value={query}
        placeholder="Search commands or keys"
        aria-label="Search commands or keys"
        onChange={(e) => {
          search(e.target.value);
          confirm(undefined);
          capture("");
        }}
      />
      <div className="everyday-row">
        <small>Click a key, then press a letter with optional modifiers. Esc cancels.</small>
        <button
          type="button"
          className="btn btn-ghost"
          onClick={() => {
            confirm(undefined);
            change({});
            notify("Restored default shortcuts");
          }}
        >
          Restore defaults
        </button>
      </div>
      <div role="status">
        {swap ? (
          <div className="everyday-row">
            {swap.label}
            <button
              className="btn btn-primary"
              onClick={() => {
                change(swap.next);
                confirm(undefined);
                notify("Shortcuts updated");
              }}
            >
              Reassign
            </button>
            <button className="btn btn-ghost" onClick={() => confirm(undefined)}>
              Cancel
            </button>
          </div>
        ) : (
          notice
        )}
      </div>
      <div style={{ overflow: "auto", maxHeight: "42vh" }}>
        {rows.map((c) => (
          <div key={c.id} className="everyday-row" style={{ paddingBlock: 4 }}>
            <span style={{ flex: 1 }}>
              <small>{c.category} · </small>
              {c.label}
            </span>
            <button
              type="button"
              className="btn btn-secondary"
              aria-label={"Rebind " + c.label}
              aria-pressed={record === c.id}
              onClick={() => {
                capture(c.id);
                confirm(undefined);
                notify("");
              }}
              onBlur={() => capture("")}
              onKeyDown={(e) => {
                if (record !== c.id) return;
                e.preventDefault();
                e.stopPropagation();
                if (e.key === "Escape") {
                  capture("");
                  return;
                }
                const key = shortcutKey(e);
                if (key && !e.repeat) apply(c, key);
              }}
            >
              {record === c.id ? "Press keys…" : (overrides[c.id] ?? c.shortcut) || "Assign"}
            </button>
            <button
              type="button"
              className="btn btn-ghost"
              disabled={!(c.id in overrides)}
              onClick={() => apply(c, c.shortcut ?? "")}
            >
              Reset
            </button>
          </div>
        ))}
      </div>
    </section>
  );
}
