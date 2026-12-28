import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  AlignCenterHorizontalSimple,
  ArrowsOut,
  Checkerboard,
  Copy,
  CornersOut,
  Cursor,
  Drop,
  LockOpen,
  LockSimple,
  MaskHappy,
  SelectionSlash,
  Sparkle,
  Square,
  Trash,
} from "@phosphor-icons/react";
import { LayerNode } from "../protocol";

export interface CanvasContextMenuState {
  clientX: number;
  clientY: number;
  docX: number;
  docY: number;
  hitLayerId: string | null;
  layerIds?:string[];
  keyboard?:boolean;
}

interface CanvasContextMenuProps {
  menu: CanvasContextMenuState | null;
  underPointer?: {id:string;name:string;thumbnail?:React.ReactNode}[];
  hitLayer: LayerNode | null;
  activeLayer: LayerNode | null;
  docWidth: number;
  docHeight: number;
  hasSelection: boolean;
  editingMask?: boolean;
  onClose: () => void;
  onSelectLayer: (layerId: string) => void;
  onCenterLayer: () => void;
  onExpandLayerToCanvas: () => void;
  onEnableTransparency: () => void;
  onDuplicateLayer: () => void;
  onAddMask: () => void;
  onAddDropShadow: () => void;
  onToggleLock: () => void;
  onDeleteLayer: () => void;
  onOutlineSelection: () => void;
  onLiftSelectionToLayer: () => void;
  onInvertSelection: () => void;
  onDeselect: () => void;
  onFitView: () => void;
  onActualSize: () => void;
  onOpenInlineAi: (scope: "selection" | "canvas" | "layer" | "generate") => void;
}

export const CanvasContextMenu: React.FC<CanvasContextMenuProps> = ({
  menu,
  underPointer, hitLayer,
  activeLayer,
  docWidth,
  docHeight,
  hasSelection,
  editingMask = false,
  onClose,
  onSelectLayer,
  onCenterLayer,
  onExpandLayerToCanvas,
  onEnableTransparency,
  onDuplicateLayer,
  onAddMask,
  onAddDropShadow,
  onToggleLock,
  onDeleteLayer,
  onOutlineSelection,
  onLiftSelectionToLayer,
  onInvertSelection,
  onDeselect,
  onFitView,
  onActualSize,
  onOpenInlineAi,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 12 });

  useLayoutEffect(() => {
    if (!menu) return;
    if(menu.keyboard)ref.current?.querySelector<HTMLElement>(".ctx-item")?.focus();
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = ref.current?.getBoundingClientRect();
    const menuW = rect?.width || 248;
    const menuH = Math.min(rect?.height || 420, vh - 24);
    const left = Math.min(vw - menuW - 12, Math.max(12, menu.clientX));
    const top = Math.min(vh - menuH - 12, Math.max(12, menu.clientY));
    setPos({ left, top });
  }, [menu, hasSelection, activeLayer?.id, hitLayer?.id]);

  useEffect(() => {
    if (!menu) return;
    const onPointerDownCapture = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    const onKeyCapture = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onPointerDownCapture, true);
    window.addEventListener("keydown", onKeyCapture, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDownCapture, true);
      window.removeEventListener("keydown", onKeyCapture, true);
    };
  }, [menu, onClose]);

  if (!menu) return null;

  const { left, top } = pos;

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  const layerSmallerThanCanvas =
    activeLayer &&
    activeLayer.kind === "layer" &&
    (activeLayer.width < docWidth ||
      activeLayer.height < docHeight ||
      activeLayer.offsetX !== 0 ||
      activeLayer.offsetY !== 0);

  return (
    <div
      ref={ref}
      className="canvas-context-menu"
      role="menu"
      aria-label="Canvas actions"
      style={{ left, top }}
    >
      {underPointer && underPointer.length > 0 && <details open={menu.keyboard||undefined}>
        <summary className="ctx-item">Layers Here ({underPointer.length})</summary>
        {underPointer.map(row=><button type="button" className="ctx-item" key={row.id} onClick={()=>run(()=>onSelectLayer(row.id))}>{row.thumbnail}{row.name}</button>)}
      </details>}
      {hitLayer && hitLayer.id !== activeLayer?.id && (
        <>
          <button
            type="button"
            role="menuitem"
            className="ctx-item is-accent"
            onClick={() => run(() => onSelectLayer(hitLayer.id))}
          >
            <Cursor size={14} aria-hidden="true" />
            <span>Select “{hitLayer.name}”</span>
          </button>
          <div className="ctx-sep" role="separator" />
        </>
      )}

      {hasSelection && (
        <>
          <div className="ctx-label">Active Selection</div>
          <button
            type="button"
            role="menuitem"
            className="ctx-item is-accent"
            onClick={() => run(() => onOpenInlineAi("selection"))}
          >
            <Sparkle size={14} weight="fill" aria-hidden="true" />
            <span>Generative Fill / Edit Selection…</span>
            <kbd>⇧⌘G</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onLiftSelectionToLayer)}
          >
            <Copy size={14} aria-hidden="true" />
            <span>Lift Selected Pixels to Layer</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onOutlineSelection)}
          >
            <Square size={14} aria-hidden="true" />
            <span>Outline Selection</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onInvertSelection)}
          >
            <CornersOut size={14} aria-hidden="true" />
            <span>Invert Selection</span>
            <kbd>⇧⌘I</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onDeselect)}
          >
            <SelectionSlash size={14} aria-hidden="true" />
            <span>Deselect</span>
            <kbd>⌘D</kbd>
          </button>
          <div className="ctx-sep" role="separator" />
        </>
      )}

      {activeLayer && (
        <>
          <div className="ctx-label">Layer · {activeLayer.name}</div>
          <button
            type="button"
            role="menuitem"
            className="ctx-item is-accent"
            onClick={() => run(() => onOpenInlineAi("layer"))}
          >
            <Sparkle size={14} weight="duotone" aria-hidden="true" />
            <span>AI Edit Layer…</span>
            <kbd>⇧⌘G</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(() => onOpenInlineAi("generate"))}
          >
            <Sparkle size={14} aria-hidden="true" />
            <span>AI Generate New Layer…</span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onCenterLayer)}
          >
            <AlignCenterHorizontalSimple size={14} aria-hidden="true" />
            <span>Center on Canvas</span>
          </button>
          {layerSmallerThanCanvas && (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => run(onExpandLayerToCanvas)}
            >
              <ArrowsOut size={14} aria-hidden="true" />
              <span>Expand Layer to Canvas</span>
            </button>
          )}
          {activeLayer.kind === "layer" && activeLayer.hasAlpha === false && (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => run(onEnableTransparency)}
            >
              <Checkerboard size={14} aria-hidden="true" />
              <span>Enable Transparency</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onAddDropShadow)}
          >
            <Sparkle size={14} aria-hidden="true" />
            <span>Add Drop Shadow</span>
          </button>
          {!activeLayer.hasMask && (
            <button
              type="button"
              role="menuitem"
              className="ctx-item"
              onClick={() => run(onAddMask)}
            >
              <MaskHappy size={14} aria-hidden="true" />
              <span>Add Layer Mask</span>
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onDuplicateLayer)}
          >
            <Copy size={14} aria-hidden="true" />
            <span>Duplicate Layer</span>
            <kbd>⌘J</kbd>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item"
            onClick={() => run(onToggleLock)}
          >
            {(editingMask ? activeLayer.maskLockContent : activeLayer.lockContent) ? (
              <LockOpen size={14} aria-hidden="true" />
            ) : (
              <LockSimple size={14} aria-hidden="true" />
            )}
            <span>
              {editingMask
                ? activeLayer.maskLockContent
                  ? "Unlock Mask"
                  : "Lock Mask"
                : activeLayer.lockContent
                ? "Unlock Layer"
                : "Lock Layer"}
            </span>
          </button>
          <button
            type="button"
            role="menuitem"
            className="ctx-item is-danger"
            onClick={() => run(onDeleteLayer)}
          >
            <Trash size={14} aria-hidden="true" />
            <span>Delete Layer</span>
          </button>
          <div className="ctx-sep" role="separator" />
        </>
      )}

      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        onClick={() => run(onFitView)}
      >
        <Drop size={14} style={{ opacity: 0 }} aria-hidden="true" />
        <span>Fit Canvas to Window</span>
        <kbd>⌘0</kbd>
      </button>
      <button
        type="button"
        role="menuitem"
        className="ctx-item"
        onClick={() => run(onActualSize)}
      >
        <Drop size={14} style={{ opacity: 0 }} aria-hidden="true" />
        <span>Actual Pixels (100%)</span>
        <kbd>⌘1</kbd>
      </button>
    </div>
  );
};
