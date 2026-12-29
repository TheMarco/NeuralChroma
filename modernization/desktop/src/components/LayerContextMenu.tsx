import React, { useEffect, useLayoutEffect, useRef, useState } from "react";
import {
  ArrowsHorizontal,
  ArrowsOut,
  ArrowsVertical,
  Checkerboard,
  Copy,
  Eye,
  FolderMinus,
  FolderPlus,
  GitMerge,
  ImageSquare,
  StackSimple,
  LockOpen,
  LockSimple,
  MaskHappy,
  PencilSimple,
  Plus,
  Selection,
  Sparkle,
  Stack,
  Trash,
  ArrowClockwise,
  ArrowCounterClockwise,
} from "@phosphor-icons/react";
import { LayerNode } from "../protocol";

export interface LayerContextMenuState {
  clientX: number;
  clientY: number;
  layerId: string;
}

interface LayerContextMenuProps {
  menu: LayerContextMenuState | null;
  layer: LayerNode | null;
  selectedCount: number;
  canMergeDown: boolean;
  onClose: () => void;
  onUtility?:(id:string,layerId:string)=>void;
  canPaste?:(layerId:string)=>boolean;
  onNewLayer: () => void;
  onDuplicateLayer: (layerId: string) => void;
  onGroupSelected: () => void;
  onUngroupLayer: (layerId: string) => void;
  onMergeDown: (layerId: string) => void;
  onMergeSelected: () => void;
  onMergeVisible: () => void;
  onStampVisible: () => void;
  onFlattenImage: () => void;
  onRasterizeLayer: (layerId: string) => void;
  onSelectTransparency: (layerId: string) => void;
  onSoloLayer: (layerId: string) => void;
  onFlipLayer: (layerId: string, direction: "horizontal" | "vertical") => void;
  onRotateLayer90: (layerId: string, direction: "cw" | "ccw") => void;
  onExpandToCanvas: (layerId: string) => void;
  onAddMask: (layerId: string, init: "white" | "black" | "alpha") => void;
  onApplyMask: (layerId: string) => void;
  onInvertMask: (layerId: string) => void;
  onToggleMaskDisabled: (layerId: string, disabled: boolean) => void;
  onDeleteMask: (layerId: string) => void;
  onEnableTransparency: (layerId: string) => void;
  onToggleLock: (layerId: string, locked: boolean) => void;
  onToggleClipping?: (layerId: string, clipped: boolean) => void;
  onOpenLayerStyles?: (layerId: string) => void;
  onOpenLutDialog?: () => void;
  onOpenRangeMaskDialog?: () => void;
  onFrequencySeparation?: (layerId: string) => void;
  onStartRename: (layerId: string) => void;
  onDeleteLayer: (layerId: string) => void;
}

export const LayerContextMenu: React.FC<LayerContextMenuProps> = ({
  menu,
  layer,
  selectedCount,
  canMergeDown,
  onClose,
  onUtility, canPaste, onNewLayer,
  onDuplicateLayer,
  onGroupSelected,
  onUngroupLayer,
  onMergeDown,
  onMergeSelected,
  onMergeVisible,
  onStampVisible,
  onFlattenImage,
  onRasterizeLayer,
  onSelectTransparency,
  onSoloLayer,
  onFlipLayer,
  onRotateLayer90,
  onExpandToCanvas,
  onAddMask,
  onApplyMask,
  onInvertMask,
  onToggleMaskDisabled,
  onDeleteMask,
  onEnableTransparency,
  onToggleLock,
  onToggleClipping,
  onOpenLayerStyles,
  onOpenLutDialog,
  onOpenRangeMaskDialog,
  onFrequencySeparation,
  onStartRename,
  onDeleteLayer,
}) => {
  const ref = useRef<HTMLDivElement | null>(null);
  const [clampedPos, setClampedPos] = useState<{ left: number; top: number } | null>(null);

  useEffect(() => {
    if (!menu) return;
    const onDown = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        onClose();
      }
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [menu, onClose]);

  useLayoutEffect(() => {
    if (!menu || !ref.current) {
      setClampedPos(null);
      return;
    }
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const rect = ref.current.getBoundingClientRect();
    const menuW = rect.width || 268;
    const menuH = rect.height || 520;
    const margin = 12;
    const left = Math.max(margin, Math.min(menu.clientX, vw - menuW - margin));
    const top = Math.max(margin, Math.min(menu.clientY, vh - menuH - margin));
    setClampedPos({ left, top });
  }, [menu, layer?.id, layer?.hasMask, layer?.kind, selectedCount]);

  if (!menu || !layer) return null;

  const isGroup = layer.kind === "group";
  const isText = layer.kind === "text";
  const isRasterizable =
    isText || Boolean(layer.shape) || layer.kind === "link" || layer.filters.length > 0;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1440;
  const vh = typeof window !== "undefined" ? window.innerHeight : 900;
  const menuW = 268;
  const estMenuH = 620;
  const left = clampedPos?.left ?? Math.max(12, Math.min(menu.clientX, vw - menuW - 12));
  const top = clampedPos?.top ?? Math.max(12, Math.min(menu.clientY, vh - estMenuH - 12));

  const run = (fn: () => void) => {
    onClose();
    fn();
  };

  return (
    <div
      ref={ref}
      className="canvas-context-menu layer-context-menu"
      style={{ left, top, width: menuW, maxHeight: "calc(100vh - 24px)", overflowY: "auto" }}
      role="menu"
      aria-label={`Layer options for ${layer.name}`}
    >
      <div className="ctx-label layer-ctx-header">
        <span className="truncate">{layer.name}</span>
        <span className="layer-ctx-meta">
          {selectedCount > 1 ? `${selectedCount} selected` : layer.kind}
        </span>
      </div>

      {onUtility && <><button type="button" className="ctx-item" role="menuitem" onClick={()=>run(()=>onUtility("file.selectedLayers",layer.id))}>Export Selected Layers…</button>
        <button type="button" className="ctx-item" role="menuitem" onClick={()=>run(()=>onUtility("view.zoomLayer",layer.id))}>Zoom to Layer</button>
        {layer.hasMask&&!layer.vectorMask&&<button type="button" className="ctx-item" role="menuitem" onClick={()=>run(()=>onUtility("mask.copy",layer.id))}>Copy Mask</button>}
        <button type="button" className="ctx-item" role="menuitem" disabled={!canPaste?.(layer.id)||!!layer.vectorMask} onClick={()=>run(()=>onUtility("mask.paste",layer.id))}>Paste Mask</button></>}
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onNewLayer)}>
        <Plus size={14} aria-hidden="true" />
        <span>New Layer</span>
        <kbd>⇧⌘N</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onDuplicateLayer(layer.id))}>
        <Copy size={14} aria-hidden="true" />
        <span>Duplicate Layer</span>
        <kbd>⌘J</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onStartRename(layer.id))}>
        <PencilSimple size={14} aria-hidden="true" />
        <span>Rename Layer</span>
        <kbd>F2</kbd>
      </button>

      <div className="ctx-sep" />

      {/* Photoshop Merge & Flatten Core */}
      {selectedCount > 1 ? (
        <button type="button" className="ctx-item is-accent" role="menuitem" onClick={() => run(onMergeSelected)}>
          <GitMerge size={14} aria-hidden="true" />
          <span>Merge Selected ({selectedCount})</span>
          <kbd>⌘E</kbd>
        </button>
      ) : (
        <button
          type="button"
          className="ctx-item is-accent"
          role="menuitem"
          disabled={!isGroup && !canMergeDown}
          onClick={() => run(() => onMergeDown(layer.id))}
        >
          <GitMerge size={14} aria-hidden="true" />
          <span>{isGroup ? "Merge Group" : "Merge Down"}</span>
          <kbd>⌘E</kbd>
        </button>
      )}
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onMergeVisible)}>
        <Stack size={14} aria-hidden="true" />
        <span>Merge Visible</span>
        <kbd>⇧⌘E</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onStampVisible)}>
        <Sparkle size={14} weight="duotone" aria-hidden="true" />
        <span>Stamp Visible to New Layer</span>
        <kbd>⌥⇧⌘E</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onFlattenImage)}>
        <ImageSquare size={14} aria-hidden="true" />
        <span>Flatten Image</span>
      </button>

      <div className="ctx-sep" />

      {/* Grouping, Clipping, Layer Styles & Rasterizing */}
      {!isGroup && onToggleClipping && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onToggleClipping(layer.id, !layer.clipped))}>
          <StackSimple size={14} aria-hidden="true" />
          <span>{layer.clipped ? "Release Clipping Mask" : "Create Clipping Mask"}</span>
          <kbd>⌥⌘G</kbd>
        </button>
      )}
      {!isGroup && onOpenLayerStyles && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onOpenLayerStyles(layer.id))}>
          <Sparkle size={14} weight="duotone" aria-hidden="true" />
          <span>Layer Styles (fx)…</span>
        </button>
      )}
      {onOpenLutDialog && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onOpenLutDialog)}>
          <ImageSquare size={14} aria-hidden="true" />
          <span>3D LUT Grade (.cube)…</span>
        </button>
      )}
      {onOpenRangeMaskDialog && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onOpenRangeMaskDialog)}>
          <MaskHappy size={14} aria-hidden="true" />
          <span>Luminosity / Hue Range Mask…</span>
        </button>
      )}
      {!isGroup && onFrequencySeparation && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onFrequencySeparation(layer.id))}>
          <Stack size={14} aria-hidden="true" />
          <span>Frequency Separation (Retouch)</span>
        </button>
      )}
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(onGroupSelected)}>
        <FolderPlus size={14} aria-hidden="true" />
        <span>Group Layers</span>
        <kbd>⌘G</kbd>
      </button>
      {isGroup && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onUngroupLayer(layer.id))}>
          <FolderMinus size={14} aria-hidden="true" />
          <span>Ungroup Layers</span>
          <kbd>⇧⌘G</kbd>
        </button>
      )}
      {isRasterizable && !isGroup && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onRasterizeLayer(layer.id))}>
          <StackSimple size={14} aria-hidden="true" />
          <span>Rasterize Layer</span>
        </button>
      )}

      <div className="ctx-sep" />

      {/* Selection, Solo & Quick Transforms */}
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onSelectTransparency(layer.id))}>
        <Selection size={14} aria-hidden="true" />
        <span>Select Pixels (Alpha)</span>
        <kbd>⌘Click</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onSoloLayer(layer.id))}>
        <Eye size={14} aria-hidden="true" />
        <span>Solo / Unsolo Layer</span>
        <kbd>⌥Eye</kbd>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onFlipLayer(layer.id, "horizontal"))}>
        <ArrowsHorizontal size={14} aria-hidden="true" />
        <span>Flip Horizontal</span>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onFlipLayer(layer.id, "vertical"))}>
        <ArrowsVertical size={14} aria-hidden="true" />
        <span>Flip Vertical</span>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onRotateLayer90(layer.id, "cw"))}>
        <ArrowClockwise size={14} aria-hidden="true" />
        <span>Rotate 90° CW</span>
      </button>
      <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onRotateLayer90(layer.id, "ccw"))}>
        <ArrowCounterClockwise size={14} aria-hidden="true" />
        <span>Rotate 90° CCW</span>
      </button>
      {!isGroup && !isText && (
        <button type="button" className="ctx-item" role="menuitem"
          disabled={layer.lockPosition || layer.lockContent}
          onClick={() => run(() => onExpandToCanvas(layer.id))}>
          <ArrowsOut size={14} aria-hidden="true" />
          <span>Expand Layer to Canvas</span>
        </button>
      )}

      <div className="ctx-sep" />

      {/* Mask Actions */}
      {!layer.hasMask ? (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onAddMask(layer.id, "white"))}>
          <MaskHappy size={14} aria-hidden="true" />
          <span>Add Layer Mask</span>
        </button>
      ) : (
        <>
          {!isGroup && !layer.smartObject && !layer.fillSource && !layer.adjustment && (
            <button type="button" className="ctx-item" role="menuitem"
              disabled={layer.maskLockContent || layer.lockContent}
              onClick={() => run(() => onApplyMask(layer.id))}>
              <MaskHappy size={14} aria-hidden="true" />
              <span>Apply Layer Mask</span>
            </button>
          )}
          <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onInvertMask(layer.id))}>
            <Checkerboard size={14} aria-hidden="true" />
            <span>Invert Layer Mask</span>
          </button>
          <button
            type="button"
            className="ctx-item"
            role="menuitem"
            onClick={() => run(() => onToggleMaskDisabled(layer.id, layer.maskApplied !== false))}
          >
            <Eye size={14} aria-hidden="true" />
            <span>{layer.maskApplied === false ? "Enable Layer Mask" : "Disable Layer Mask"}</span>
          </button>
          <button type="button" className="ctx-item is-danger" role="menuitem" onClick={() => run(() => onDeleteMask(layer.id))}>
            <Trash size={14} aria-hidden="true" />
            <span>Delete Layer Mask</span>
          </button>
        </>
      )}

      {!isGroup && !layer.hasAlpha && (
        <button type="button" className="ctx-item" role="menuitem" onClick={() => run(() => onEnableTransparency(layer.id))}>
          <Checkerboard size={14} aria-hidden="true" />
          <span>Enable Transparency (Alpha)</span>
        </button>
      )}

      <div className="ctx-sep" />

      <button
        type="button"
        className="ctx-item"
        role="menuitem"
        onClick={() => run(() => onToggleLock(layer.id, !layer.lockContent))}
      >
        {layer.lockContent ? <LockOpen size={14} aria-hidden="true" /> : <LockSimple size={14} aria-hidden="true" />}
        <span>{layer.lockContent ? "Unlock Layer" : "Lock Layer"}</span>
      </button>
      <button
        type="button"
        className="ctx-item is-danger"
        role="menuitem"
        onClick={() => run(() => onDeleteLayer(layer.id))}
      >
        <Trash size={14} aria-hidden="true" />
        <span>Delete Layer</span>
        <kbd>⌫</kbd>
      </button>
    </div>
  );
};
