import React, { useEffect, useRef, useState } from "react";
import { Palette, X } from "@phosphor-icons/react";

interface ColorTableDialogProps {
  colors: string[];
  busy: boolean;
  onClose: () => void;
  onApply: (colors: string[]) => Promise<void>;
}

const HEX_RE = /^#[0-9a-fA-F]{6}$/;

function toColorInputValue(value: string): string {
  return HEX_RE.test(value) ? value.toLowerCase() : "#000000";
}

export const ColorTableDialog: React.FC<ColorTableDialogProps> = ({
  colors,
  busy,
  onClose,
  onApply,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [draft, setDraft] = useState<string[]>(() => [...colors]);
  const [selected, setSelected] = useState(0);
  const [hexText, setHexText] = useState(draft[0] ?? "#000000");
  const [hexError, setHexError] = useState<string | null>(null);
  const [applyError, setApplyError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const count = draft.length;
  const safeSelected = count === 0 ? 0 : Math.min(selected, count - 1);
  const selectedValue = draft[safeSelected] ?? "#000000";
  const disabled = busy || submitting;

  // Mounted only while open: present modal immediately, Esc cancels via onClose.
  useEffect(() => {
    const dlg = dialogRef.current;
    if (dlg && !dlg.open) dlg.showModal();
  }, []);

  const selectIndex = (index: number) => {
    setSelected(index);
    setHexText(draft[index] ?? "#000000");
    setHexError(null);
    setApplyError(null);
  };

  const updateSelected = (value: string) => {
    setDraft((prev) => {
      if (prev[safeSelected] === value) return prev;
      const next = [...prev];
      next[safeSelected] = value;
      return next;
    });
    setHexText(value);
    setHexError(null);
  };

  const handleHexChange = (value: string) => {
    setHexText(value);
    const trimmed = value.trim();
    if (HEX_RE.test(trimmed)) {
      const normalized = trimmed.toUpperCase();
      setDraft((prev) => {
        if (prev[safeSelected] === normalized) return prev;
        const next = [...prev];
        next[safeSelected] = normalized;
        return next;
      });
      setHexError(null);
    } else {
      setHexError("Use #RRGGBB, e.g. #3FA9F5.");
    }
  };

  const handleHexBlur = () => {
    if (hexError) { setHexText(selectedValue); setHexError(null); }
  };

  const handleResetSelected = () => {
    const original = colors[safeSelected];
    if (original === undefined) return;
    updateSelected(original);
    setApplyError(null);
  };

  const handleResetAll = () => {
    setDraft([...colors]);
    setHexText(colors[safeSelected] ?? "#000000");
    setHexError(null);
    setApplyError(null);
  };

  const changedIndices = draft.reduce<number[]>((acc, value, index) => {
    if (value.toUpperCase() !== (colors[index] ?? "").toUpperCase()) acc.push(index);
    return acc;
  }, []);
  const changedCount = changedIndices.length;

  const handleApply = async () => {
    if (hexError || changedCount === 0 || disabled) return;
    setApplyError(null);
    setSubmitting(true);
    try {
      // Same exact length and fixed order; parent closes on success.
      await onApply([...draft]);
    } catch (err) {
      setApplyError(err instanceof Error ? err.message : "Could not apply the color table.");
    } finally {
      setSubmitting(false);
    }
  };

  const changedPreview = changedIndices.slice(0, 12).join(", ");

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 480, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="color-table-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!disabled) onClose();
      }}
      onClose={onClose}
    >
      <div className="dialog-header">
        <h2
          id="color-table-title"
          className="dialog-title"
          style={{ display: "flex", alignItems: "center", gap: 8 }}
        >
          <Palette size={17} weight="duotone" aria-hidden="true" />
          Indexed Color Table
        </h2>
        <button
          type="button"
          className="icon-btn"
          aria-label="Close color table dialog"
          disabled={disabled}
          onClick={onClose}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 12 }}>
        <p className="field-hint" style={{ margin: 0 }}>
          Editing index {count > 0 ? safeSelected : 0} of {count} recolors every pixel using
          that index. The palette keeps its size and order.
        </p>

        <div
          role="grid"
          aria-label={`Color table, ${count} colors`}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fill, minmax(30px, 1fr))",
            gap: 6,
            maxHeight: 220,
            overflowY: "auto",
            padding: 10,
            borderRadius: 10,
            background: "var(--surface-well)",
            border: "1px solid var(--border-subtle)",
          }}
        >
          {draft.map((color, index) => {
            const isActive = index === safeSelected;
            const isChanged = color.toUpperCase() !== (colors[index] ?? "").toUpperCase();
            return (
              <button
                key={index}
                type="button"
                disabled={disabled}
                role="gridcell"
                aria-label={`Index ${index}, ${color}${isChanged ? ", modified" : ""}`}
                aria-pressed={isActive}
                title={`#${index} ${color}${isChanged ? " (modified)" : ""}`}
                onClick={() => selectIndex(index)}
                style={{
                  height: 30,
                  borderRadius: 7,
                  background: color,
                  border: isActive
                    ? "2px solid var(--accent, #3b82f6)"
                    : "1px solid var(--border-subtle)",
                  outline: isChanged ? "2px dotted color-mix(in srgb, currentColor 55%, transparent)" : "none",
                  outlineOffset: 1,
                  cursor: "pointer",
                }}
              />
            );
          })}
        </div>

        <div
          style={{
            display: "flex",
            gap: 12,
            alignItems: "center",
            flexWrap: "wrap",
            padding: "10px 12px",
            borderRadius: 10,
            border: "1px solid var(--border-subtle)",
          }}
        >
          <span
            aria-hidden="true"
            style={{
              width: 40,
              height: 40,
              borderRadius: 9,
              background: selectedValue,
              border: "1px solid var(--border-subtle)",
              flexShrink: 0,
            }}
          />
          <div style={{ display: "flex", flexDirection: "column", gap: 4, flex: 1, minWidth: 180 }}>
            <label className="field-label" htmlFor="color-table-hex">
              Index <span className="tabular">{safeSelected}</span>
            </label>
            <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
              <input
                type="color"
                aria-label={`Pick color for index ${safeSelected}`}
                value={toColorInputValue(selectedValue)}
                disabled={disabled}
                onChange={(e) => updateSelected(e.target.value.toUpperCase())}
              />
              <input
                id="color-table-hex"
                className="text-input tabular"
                style={{ flex: 1, minWidth: 0 }}
                value={hexText}
                maxLength={7}
                spellCheck={false}
                autoComplete="off"
                disabled={disabled}
                aria-invalid={hexError ? true : undefined}
                aria-describedby={hexError ? "color-table-hex-error" : undefined}
                onChange={(e) => handleHexChange(e.target.value)}
                onBlur={handleHexBlur}
                onKeyDown={(e) => {
                  if (e.key === "Enter") (e.target as HTMLInputElement).blur();
                }}
                placeholder="#RRGGBB"
              />
            </div>
            {hexError ? (
              <span id="color-table-hex-error" role="alert" style={{ fontSize: 12, color: "var(--danger, #c2410c)" }}>
                {hexError} Press Esc or close to discard; invalid text is never applied.
              </span>
            ) : (
              <span className="field-hint">
                {changedCount === 0
                  ? "No changes yet."
                  : `${changedCount} changed${changedPreview ? `: ${changedPreview}${changedCount > 12 ? "…" : ""}` : ""}`}
              </span>
            )}
          </div>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={disabled || draft[safeSelected] === colors[safeSelected]}
            onClick={handleResetSelected}
          >
            Reset index {safeSelected}
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-xs"
            disabled={disabled || changedCount === 0}
            onClick={handleResetAll}
          >
            Reset all
          </button>
        </div>

        {applyError && (
          <span role="alert" style={{ fontSize: 12, color: "var(--danger, #c2410c)" }}>
            {applyError}
          </span>
        )}
      </div>

      <div className="dialog-footer">
        <button type="button" className="btn btn-secondary" disabled={disabled} onClick={onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={disabled || changedCount === 0 || Boolean(hexError)}
          onClick={() => void handleApply()}
        >
          {submitting || busy ? "Applying…" : `Apply ${changedCount > 0 ? `(${changedCount})` : ""}`}
        </button>
      </div>
    </dialog>
  );
};
