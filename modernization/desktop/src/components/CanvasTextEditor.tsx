import React, { useEffect, useRef, useState } from "react";
import { Check, X } from "@phosphor-icons/react";
import { LayerNode } from "../protocol";

interface CanvasTextEditorProps {
  layer: LayerNode;
  screenRect: { left: number; top: number; width: number; height: number };
  zoom: number;
  onCommit: (nextContent: string) => void;
  onCancel: () => void;
}

/**
 * Direct on-canvas live typography editing overlay (activated by double-clicking
 * any text layer on the canvas). Mirrors font family, scaled size, alignment,
 * and color right over the artwork.
 */
export const CanvasTextEditor: React.FC<CanvasTextEditorProps> = ({
  layer,
  screenRect,
  zoom,
  onCommit,
  onCancel,
}) => {
  const t = layer.text;
  const initialContent = t?.content ?? "";
  const [draft, setDraft] = useState(initialContent);
  const draftRef = useRef(draft);
  draftRef.current = draft;
  const initialRef = useRef(initialContent);
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    const startText = t?.content ?? "";
    initialRef.current = startText;
    setDraft(startText);
    draftRef.current = startText;
    const raf = requestAnimationFrame(() => {
      areaRef.current?.focus();
      areaRef.current?.select();
    });
    return () => cancelAnimationFrame(raf);
    // Only reset draft when switching to a different text layer ID.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layer.id]);

  // Capture-phase outside click commits (or cancels if empty/unchanged) and prevents
  // the pointerdown from leaking through to trigger a stray tool stroke underneath.
  useEffect(() => {
    const onPointerDownCapture = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (wrapRef.current && target && wrapRef.current.contains(target)) return;
      // Let clicks inside the Typography Inspector adjust font/size/color without closing.
      if (target instanceof Element && target.closest(".floating-inspector-island, .color-picker-popover, [data-neural-guide], [data-guide=help]")) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      const val = draftRef.current;
      if (val.trim() && val !== initialRef.current) {
        onCommit(val);
      } else {
        onCancel();
      }
    };
    window.addEventListener("pointerdown", onPointerDownCapture, true);
    return () => window.removeEventListener("pointerdown", onPointerDownCapture, true);
  }, [onCommit, onCancel]);

  if (!t) return null;

  const fontSizePx = Math.max(8, t.fontSize || 48);
  const scaledSize = Math.max(10, Math.min(260, fontSizePx * zoom));
  const scaledLetter = (t.letterSpacing ?? 0) * zoom;
  const computedLineHeight =
    typeof t.lineSpacing === "number" && Number.isFinite(t.lineSpacing)
      ? Math.max(0.8, 1.15 + t.lineSpacing / fontSizePx)
      : 1.15;
  const align =
    t.justify === "center"
      ? "center"
      : t.justify === "right"
      ? "right"
      : t.justify === "fill"
      ? "justify"
      : "left";

  const commitOrCancel = () => {
    if (draft.trim()) onCommit(draft);
    else onCancel();
  };

  return (
    <div
      ref={wrapRef}
      className="canvas-inline-text-wrap"
      style={{
        left: `${Math.max(8, screenRect.left - 2)}px`,
        top: `${Math.max(48, screenRect.top - 2)}px`,
        minWidth: `${Math.max(140, screenRect.width + 16)}px`,
        minHeight: `${Math.max(40, screenRect.height + 10)}px`,
      }}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div
        className="canvas-inline-text-bar"
        style={{
          position: "absolute",
          bottom: "calc(100% + 6px)",
          left: 0,
          whiteSpace: "nowrap",
        }}
      >
        <span>Editing Type · {t.font || "System"}</span>
        <div className="canvas-inline-text-btns">
          <button
            type="button"
            className="coach-btn is-primary"
            onClick={commitOrCancel}
            title="Apply text edit (⌘Enter)"
          >
            <Check size={11} weight="bold" aria-hidden="true" />
            Done
          </button>
          <button
            type="button"
            className="coach-btn"
            onClick={onCancel}
            title="Cancel (Esc)"
          >
            <X size={11} weight="bold" aria-hidden="true" />
          </button>
        </div>
      </div>

      <textarea
        ref={areaRef}
        className="canvas-inline-textarea"
        value={draft}
        aria-label={`Edit text on canvas for ${layer.name}`}
        style={{
          fontFamily: t.font ? `"${t.font}", sans-serif` : undefined,
          fontSize: `${scaledSize}px`,
          letterSpacing: `${scaledLetter}px`,
          color: t.colorHex || "#ffffff",
          textAlign: align,
          lineHeight: computedLineHeight,
        }}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            e.stopPropagation();
            onCancel();
          } else if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
            e.preventDefault();
            e.stopPropagation();
            commitOrCancel();
          }
        }}
      />
    </div>
  );
};
