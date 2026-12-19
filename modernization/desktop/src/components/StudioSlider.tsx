import React, { useEffect, useRef, useState } from "react";

export interface StudioSliderProps {
  id?: string;
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  defaultValue?: number;
  unit?: string;
  formatValue?: (v: number) => string;
  formatEditValue?: (v: number) => string;
  parseEditValue?: (text: string) => number;
  disabled?: boolean;
  compact?: boolean;
  /** Ignore native track jumps on pointer-down when editing a mixed selection. */
  requireDrag?: boolean;
  trackGradient?: string;
  onChange: (value: number) => void;
  onStart?: () => void;
  onEnd?: (value: number) => void;
  onCancel?: () => void;
}

export function beginRangeDrag(
  startX: number, initial: number, valueAt: (x: number) => number,
  callbacks: Pick<StudioSliderProps, "onStart" | "onChange" | "onEnd" | "onCancel">
) {
  let last = initial;
  let changed = false;
  return {
    move(x: number) {
      if (!changed && x === startX) return;
      const next = valueAt(x);
      if (next === last) return;
      if (!changed) callbacks.onStart?.();
      changed = true;
      last = next;
      callbacks.onChange(next);
    },
    finish(cancelled: boolean) {
      if (!changed) return;
      if (cancelled) callbacks.onCancel?.();
      else callbacks.onEnd?.(last);
    },
  };
}

/** Window capture-phase listeners also see releases outside the input when
 * native pointer capture is unavailable or a child stops propagation. */
export function trackRangePointer(
  input: Pick<HTMLElement, "setPointerCapture"> & Partial<Pick<HTMLElement, "releasePointerCapture">>,
  pointerId: number,
  drag: { move: (x: number, event: PointerEvent) => void; finish: (cancelled: boolean) => void },
  onFinish: () => void,
  events: Window = window
) {
  try {
    input.setPointerCapture(pointerId);
  } catch {
    // Window listeners remain authoritative.
  }
  const options = { capture: true };
  let active = true;
  const finish = (cancelled: boolean) => {
    if (!active) return;
    active = false;
    events.removeEventListener("pointermove", handle, options);
    events.removeEventListener("pointerup", handle, options);
    events.removeEventListener("pointercancel", handle, options);
    events.removeEventListener("keydown", onKeyDown, options);
    try {
      input.releasePointerCapture?.(pointerId);
    } catch {
      // The browser may already have released capture on cancellation.
    }
    onFinish();
    drag.finish(cancelled);
  };
  const handle = (ev: PointerEvent) => {
    if (ev.pointerId !== pointerId) return;
    if (ev.type === "pointercancel") finish(true);
    else if (ev.type === "pointerup" || (ev.buttons & 1) === 0) finish(false);
    else drag.move(ev.clientX, ev);
  };
  const onKeyDown = (ev: KeyboardEvent) => {
    if (ev.key !== "Escape") return;
    ev.preventDefault();
    ev.stopPropagation();
    finish(true);
  };
  events.addEventListener("keydown", onKeyDown, options);
  events.addEventListener("pointermove", handle, options);
  events.addEventListener("pointerup", handle, options);
  events.addEventListener("pointercancel", handle, options);
  return { finish };
}

/**
 * Tactile studio range slider with:
 *  - Live CSS accent progress fill
 *  - Click-to-type exact numeric editing on readout
 *  - Horizontal drag-to-scrub on label or readout (Shift=coarse, Alt=fine)
 *  - Double-click anywhere on control to reset to defaultValue
 */
export const StudioSlider: React.FC<StudioSliderProps> = ({
  id,
  label,
  value,
  min,
  max,
  step = 1,
  defaultValue,
  unit = "",
  formatValue,
  formatEditValue,
  parseEditValue,
  disabled = false,
  compact = false,
  requireDrag = false,
  trackGradient,
  onChange,
  onStart,
  onEnd,
  onCancel,
}) => {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [scrubbing, setScrubbing] = useState(false);
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const rangeInputRef = useRef<HTMLInputElement | null>(null);
  const rangeDragActiveRef = useRef(false);
  const dragRef = useRef<ReturnType<typeof trackRangePointer> | null>(null);
  const rangeDragCanceledRef = useRef(false);
  const latestValRef = useRef(value);
  const clamped = Math.min(max, Math.max(min, Number.isFinite(value) ? value : min));
  latestValRef.current = clamped;
  const pct = max > min ? ((clamped - min) / (max - min)) * 100 : 0;
  const decimals = step < 0.01 ? 3 : step < 0.1 ? 2 : step < 1 ? 1 : 0;
  const formatted = formatValue
    ? formatValue(clamped)
    : `${decimals > 0 ? clamped.toFixed(decimals) : Math.round(clamped)}${unit}`;
  const isNormalizedPct = Boolean(
    formatValue && !parseEditValue && min >= 0 && max <= 1 && formatted.trim().endsWith("%")
  );

  const onEndRef = useRef(onEnd);
  onEndRef.current = onEnd;

  // B1: Ensure any range drag cleans up ONLY on true unmount (never on inline onEnd re-renders!)
  useEffect(() => {
    return () => {
      dragRef.current?.finish(true);
      dragRef.current = null;
      if (rangeDragActiveRef.current) {
        rangeDragActiveRef.current = false;
        onEndRef.current?.(latestValRef.current);
      }
    };
  }, []);

  const snapValue = (raw: number): number => {
    const snapped = Math.round(raw / step) * step;
    const bounded = Math.min(max, Math.max(min, snapped));
    return Number(bounded.toFixed(Math.max(decimals, 4)));
  };

  const beginInlineEdit = () => {
    if (disabled) return;
    if (formatEditValue) {
      setDraft(formatEditValue(clamped));
    } else if (isNormalizedPct) {
      setDraft(String(Math.round(clamped * 100)));
    } else {
      setDraft(decimals > 0 ? clamped.toFixed(decimals) : String(Math.round(clamped)));
    }
    setEditing(true);
    requestAnimationFrame(() => {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select();
    });
  };

  const commitInlineEdit = () => {
    setEditing(false);
    const cleaned = draft.trim().replace(/%$/, "");
    const rawParsed = parseEditValue ? parseEditValue(draft) : parseFloat(cleaned);
    if (!Number.isFinite(rawParsed)) return;
    const scaled =
      parseEditValue || !isNormalizedPct
        ? rawParsed
        : draft.includes("%") || rawParsed > 1
        ? rawParsed / 100
        : rawParsed;
    const next = Math.min(max, Math.max(min, scaled));
    if (Math.abs(next - clamped) < 1e-6) return;
    onStart?.();
    onChange(next);
    onEnd?.(next);
  };

  const handleReset = () => {
    if (disabled || defaultValue === undefined) return;
    onStart?.();
    onChange(defaultValue);
    onEnd?.(defaultValue);
  };

  const onScrubPointerDown = (
    e: React.PointerEvent<HTMLElement>,
    allowClickToType: boolean
  ) => {
    if (disabled || e.button !== 0 || dragRef.current || rangeDragActiveRef.current) return;
    e.preventDefault();
    const s = {
      startX: e.clientX,
      lastClientX: e.clientX,
      accumVal: clamped,
      moved: false,
      lastVal: clamped,
    };

    const move = (clientX: number, ev: PointerEvent) => {
      const totalDx = clientX - s.startX;
      if (!s.moved && Math.abs(totalDx) >= 3) {
        s.moved = true;
        s.lastClientX = clientX;
        setScrubbing(true);
        onStart?.();
      }
      if (!s.moved) return;
      const stepDx = clientX - s.lastClientX;
      s.lastClientX = clientX;
      const range = max - min;
      const sensitivity = ev.shiftKey ? 2.5 : ev.altKey ? 0.15 : 1.0;
      s.accumVal = Math.min(
        max,
        Math.max(min, s.accumVal + (stepDx / 180) * range * sensitivity)
      );
      const next = snapValue(s.accumVal);
      if (next !== s.lastVal) {
        s.lastVal = next;
        onChange(next);
      }
    };

    const finish = (cancelled: boolean) => {
      setScrubbing(false);
      if (s.moved) {
        if (cancelled) onCancel?.();
        else onEnd?.(s.lastVal);
      } else if (!cancelled && allowClickToType) {
        beginInlineEdit();
      }
    };
    dragRef.current = trackRangePointer(e.currentTarget, e.pointerId, { move, finish }, () => {
      dragRef.current = null;
    });
  };

  return (
    <div
      className={`studio-slider ${compact ? "is-compact" : ""} ${disabled ? "is-disabled" : ""} ${
        scrubbing ? "is-scrubbing" : ""
      }`}
      onDoubleClick={handleReset}
      title={
        defaultValue !== undefined
          ? `${label} — drag label to scrub, click value to type, double-click to reset`
          : `${label} — drag label to scrub, click value to type`
      }
    >
      <div className="studio-slider-head">
        <label
          className="studio-slider-label is-scrubbable"
          htmlFor={id}
          onPointerDown={(e) => onScrubPointerDown(e, false)}
        >
          {label}
        </label>
        {editing ? (
          <input
            ref={inlineInputRef}
            type="text"
            className="studio-slider-inline-input tabular"
            aria-label={`Enter exact ${label}`}
            value={draft}
            autoFocus
            onDoubleClick={(e) => e.stopPropagation()}
            onChange={(e) => setDraft(e.target.value)}
            onBlur={commitInlineEdit}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                e.stopPropagation();
                commitInlineEdit();
              } else if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                setEditing(false);
                onCancel?.();
              }
            }}
          />
        ) : (
          <button
            type="button"
            className="studio-slider-readout tabular is-scrubbable"
            disabled={disabled}
            onPointerDown={(e) => onScrubPointerDown(e, true)}
            onClick={(e) => {
              // Keyboard activation (Enter/Space) triggers click with detail === 0
              if (e.detail === 0) beginInlineEdit();
            }}
            title="Click to type exact value, or drag horizontally to scrub"
          >
            {formatted}
          </button>
        )}
      </div>

      <input
        ref={rangeInputRef}
        id={id}
        type="range"
        className={`studio-range ${trackGradient ? "has-gradient" : ""}`}
        min={min}
        max={max}
        step={step}
        value={clamped}
        disabled={disabled}
        aria-label={label}
        aria-valuetext={formatted}
        style={
          {
            "--slider-progress": `${pct.toFixed(2)}%`,
            ...(trackGradient ? { "--slider-track-gradient": trackGradient } : {}),
          } as React.CSSProperties
        }
        onPointerDown={(e) => {
          if (disabled || e.button !== 0 || dragRef.current || rangeDragActiveRef.current) return;
          rangeDragCanceledRef.current = false;
          if (requireDrag) {
            e.preventDefault();
            const input = e.currentTarget;
            input.focus();
            const { left, width } = input.getBoundingClientRect();
            const drag = beginRangeDrag(e.clientX, clamped,
              (x) => snapValue(min + ((x - left) / Math.max(1, width)) * (max - min)),
              { onStart, onChange, onEnd, onCancel });
            dragRef.current = trackRangePointer(input, e.pointerId, drag, () => {
              dragRef.current = null;
            });
            return;
          }
          rangeDragActiveRef.current = true;
          onStart?.();
          const finishRangeDrag = () => {
            window.removeEventListener("pointerup", finishRangeDrag);
            window.removeEventListener("pointercancel", finishRangeDrag);
            rangeDragCanceledRef.current = false;
            if (!rangeDragActiveRef.current) return;
            rangeDragActiveRef.current = false;
            const raw = rangeInputRef.current
              ? parseFloat(rangeInputRef.current.value)
              : latestValRef.current;
            onEndRef.current?.(Number.isFinite(raw) ? raw : latestValRef.current);
          };
          window.addEventListener("pointerup", finishRangeDrag);
          window.addEventListener("pointercancel", finishRangeDrag);
        }}
        onChange={(e) => {
          if (dragRef.current || rangeDragCanceledRef.current) return;
          const next = parseFloat(e.target.value);
          latestValRef.current = next;
          onChange(next);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            if (dragRef.current) {
              dragRef.current.finish(true);
              return;
            }
            if (rangeDragActiveRef.current) {
              rangeDragActiveRef.current = false;
              rangeDragCanceledRef.current = true;
            }
            onCancel?.();
            return;
          }
          const isUp = e.key === "ArrowRight" || e.key === "ArrowUp" || e.key === "PageUp";
          const isDown = e.key === "ArrowLeft" || e.key === "ArrowDown" || e.key === "PageDown";
          if ((e.shiftKey || e.key === "PageUp" || e.key === "PageDown") && (isUp || isDown)) {
            e.preventDefault();
            const delta = (isUp ? 1 : -1) * step * 10;
            const next = snapValue(clamped + delta);
            onStart?.();
            onChange(next);
            onEnd?.(next);
          }
        }}
        onKeyUp={(e) => {
          if (
            !e.shiftKey &&
            (e.key === "ArrowLeft" ||
              e.key === "ArrowRight" ||
              e.key === "ArrowUp" ||
              e.key === "ArrowDown" ||
              e.key === "Home" ||
              e.key === "End")
          ) {
            onEnd?.(parseFloat((e.target as HTMLInputElement).value));
          }
        }}
      />
    </div>
  );
};
