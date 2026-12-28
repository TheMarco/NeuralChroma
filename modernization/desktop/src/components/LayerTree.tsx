import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ArrowsOut,
  CaretDown,
  CaretRight,
  Copy,
  Eye,
  EyeSlash,
  FolderSimple,
  Image as ImageIcon,
  LinkSimple,
  LockSimple,
  MagnifyingGlass,
  Shapes,
  Sparkle,
  TextT,
  Trash,
  X,
} from "@phosphor-icons/react";
import {
  ActiveTarget,
  FilterNode,
  LayerNode,
  SUPPORTED_FILTER_OP_SET,
  flattenLayers,
} from "../protocol";
import { LayerThumbnailCanvas } from "./LayerThumbnailCanvas";

export const layerTags=["None","Blue","Green","Yellow","Orange","Brown","Red","Violet","Gray"];
const tagColors=["transparent","#448de9","#34bd8b","#f5d25a","#ed8b45","#af7956","#ec6161","#b287ef","#999"];
type LayerFilterKind = "all" | "text" | "fx" | "masked" | "locked";

interface LayerTreeProps {
  documentId: string | null;
  expectedSession: string;
  incarnation: number;
  revision: number;
  docWidth?: number;
  docHeight?: number;
  layers: LayerNode[];
  target: ActiveTarget | null;
  selectedIds: string[];
  selectedFilterId: string | null;
  disabled: boolean;
  onTransferMask?:(src:string,dst:string,move:boolean)=>void;
  onSelectTarget: (target: ActiveTarget, modifiers?: { shift?: boolean; toggle?: boolean }) => void;
  onToggleVisibility: (layerId: string, visible: boolean) => void;
  onRenameLayer: (layerId: string, nextName: string) => void;
  onReorderLayer: (layerId: string, direction: "up" | "down") => void;
  onMoveLayerTo?: (layerId: string, parentId: string | null, index: number) => void;
  onEditFill?: (layer: LayerNode) => void;
  onEditSmartObject?: (layer: LayerNode) => void;
  onDuplicateLayer: (layerId: string) => void;
  onDeleteLayer: (layerId: string) => void;
  onExpandLayerToCanvas?: (layerId: string) => void;
  onToggleFilterVisible: (layerId: string, filterId: string, visible: boolean) => void;
  onRemoveFilter: (layerId: string, filterId: string) => void;
  onSelectFilter: (layerId: string, filter: FilterNode) => void;
  onOpenContextMenu?: (clientX: number, clientY: number, layerId: string) => void;
  onSelectLayerAlpha?: (
    layerId: string,
    mode: "replace" | "add" | "subtract" | "intersect",
    fromMask?: boolean
  ) => void;
  onToggleShowMask?: (layerId: string, show: boolean) => void;
  onToggleDisableMask?: (layerId: string, disabled: boolean) => void;
  onDeleteMask?: (layerId: string) => void;
  onSoloLayer?: (layerId: string) => void;
  onToggleClipping?: (layerId: string, clipped: boolean) => void;
  onOpenLayerStyles?: (layerId: string) => void;
  renameRequest?: { layerId: string; seq: number } | null;
  aiLayerIds?: Set<string>;
  hasSelection?: boolean;
}

export const LayerTree: React.FC<LayerTreeProps> = ({
  documentId,
  expectedSession,
  incarnation,
  revision,
  docWidth,
  docHeight,
  layers,
  target,
  selectedIds,
  selectedFilterId,
  disabled,
  onTransferMask, onSelectTarget,
  onToggleVisibility,
  onRenameLayer,
  onReorderLayer,
  onMoveLayerTo,
  onEditFill,
  onEditSmartObject,
  onDuplicateLayer,
  onDeleteLayer,
  onExpandLayerToCanvas,
  onToggleFilterVisible,
  onRemoveFilter,
  onSelectFilter,
  onOpenContextMenu,
  onSelectLayerAlpha,
  onToggleShowMask,
  onToggleDisableMask,
  onDeleteMask,
  onSoloLayer,
  onToggleClipping,
  onOpenLayerStyles,
  renameRequest,
  aiLayerIds,
  hasSelection = false,
}) => {
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState("");
  const [searchQuery, setSearchQuery] = useState("");
  const [colorFilter, filterColor] = useState(-1);
  const [kindFilter, setKindFilter] = useState<LayerFilterKind>("all");
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [dropHint, setDropHint] = useState<{
    targetId: string;
    position: "before" | "inside" | "after";
  } | null>(null);
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  const layersRef = useRef(layers);
  layersRef.current = layers;
  const lastHandledRenameSeqRef = useRef<number>(0);
  const eyeScrubTargetRef = useRef<boolean | null>(null);

  useEffect(() => {
    const clearEyeScrub = () => {
      eyeScrubTargetRef.current = null;
    };
    window.addEventListener("pointerup", clearEyeScrub);
    window.addEventListener("pointercancel", clearEyeScrub);
    return () => {
      window.removeEventListener("pointerup", clearEyeScrub);
      window.removeEventListener("pointercancel", clearEyeScrub);
    };
  }, []);

  useEffect(() => {
    if (!renameRequest || renameRequest.seq === lastHandledRenameSeqRef.current) return;
    lastHandledRenameSeqRef.current = renameRequest.seq;
    const found = flattenLayers(layersRef.current).find(
      (n) => n.layer.id === renameRequest.layerId
    );
    if (found) {
      setRenamingId(found.layer.id);
      setRenameDraft(found.layer.name);
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renameRequest]);

  const isDescendant = useCallback(
    (ancestorId: string, candidateId: string): boolean => {
      const walk = (nodes: LayerNode[], inside: boolean): boolean => {
        for (const n of nodes) {
          const nextInside = inside || n.id === ancestorId;
          if (inside && n.id === candidateId) return true;
          if (n.children.length > 0 && walk(n.children, nextInside)) return true;
        }
        return false;
      };
      return walk(layers, false);
    },
    [layers]
  );

  const matchesNode = useCallback(
    (node: LayerNode): boolean => {
      const q = searchQuery.trim().toLowerCase();
      const nameMatch =
        !q ||
        node.name.toLowerCase().includes(q) ||
        node.kind.toLowerCase().includes(q) ||
        (node.text?.content.toLowerCase().includes(q) ?? false);
      const kindMatch =
        kindFilter === "all" ||
        (kindFilter === "text" && node.kind === "text") ||
        (kindFilter === "fx" && node.filters.length > 0) ||
        (kindFilter === "masked" && node.hasMask) ||
        (kindFilter === "locked" && (node.lockContent || node.maskLockContent || node.lockAlpha || node.lockPosition));
      if (nameMatch && kindMatch && (colorFilter<0 || (node.colorTag??0)===colorFilter)) return true;
      return node.children.some((ch) => matchesNode(ch));
    },
    [kindFilter, searchQuery,colorFilter]
  );

  const visibleLayers = useMemo(() => {
    if (colorFilter<0 && !searchQuery.trim() && kindFilter === "all") return layers;
    return layers.filter((l) => matchesNode(l));
  }, [kindFilter, layers, matchesNode, searchQuery,colorFilter]);

  useEffect(() => {
    if (renamingId) {
      requestAnimationFrame(() => {
        renameInputRef.current?.focus();
        renameInputRef.current?.select();
      });
    }
  }, [renamingId]);

  const toggleGroup = useCallback((id: string) => {
    setCollapsed((prev) => ({ ...prev, [id]: !prev[id] }));
  }, []);

  const startRename = useCallback((node: LayerNode) => {
    setRenamingId(node.id);
    setRenameDraft(node.name);
  }, []);

  const commitRename = useCallback(
    (node: LayerNode) => {
      const next = renameDraft.trim();
      setRenamingId(null);
      if (next && next !== node.name) {
        onRenameLayer(node.id, next);
      }
    },
    [onRenameLayer, renameDraft]
  );

  const isFiltered = colorFilter>=0 || Boolean(searchQuery.trim()) || kindFilter !== "all";
  const flat = useMemo(() => flattenLayers(layers), [layers]);

  const visibleFlat = useMemo(() => {
    const out: LayerNode[] = [];
    const walk = (nodes: LayerNode[]) => {
      for (const n of nodes) {
        if (isFiltered && !matchesNode(n)) continue;
        out.push(n);
        if (n.kind === "group" && (isFiltered || !collapsed[n.id]) && n.children.length > 0) {
          walk(n.children);
        }
      }
    };
    walk(layers);
    return out;
  }, [collapsed, isFiltered, layers, matchesNode]);

  const handleKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (renamingId) return;
      if (!target || visibleFlat.length === 0) return;
      const idx = visibleFlat.findIndex((item) => item.id === target.layerId);
      if (idx < 0) return;
      const current = visibleFlat[idx];

      if (e.key === "ArrowDown" && idx < visibleFlat.length - 1) {
        e.preventDefault();
        if (e.altKey) {
          onReorderLayer(current.id, "down");
        } else {
          onSelectTarget(
            { layerId: visibleFlat[idx + 1].id, component: "layer" },
            { shift: e.shiftKey }
          );
        }
      } else if (e.key === "ArrowUp" && idx > 0) {
        e.preventDefault();
        if (e.altKey) {
          onReorderLayer(current.id, "up");
        } else {
          onSelectTarget(
            { layerId: visibleFlat[idx - 1].id, component: "layer" },
            { shift: e.shiftKey }
          );
        }
      } else if (e.key === "ArrowRight") {
        if (current.kind === "group" && collapsed[current.id]) {
          e.preventDefault();
          toggleGroup(current.id);
        } else if (current.hasMask && target.component === "layer") {
          e.preventDefault();
          onSelectTarget({ layerId: current.id, component: "mask" });
        }
      } else if (e.key === "ArrowLeft") {
        if (target.component === "mask") {
          e.preventDefault();
          onSelectTarget({ layerId: current.id, component: "layer" });
        } else if (current.kind === "group" && !collapsed[current.id]) {
          e.preventDefault();
          toggleGroup(current.id);
        }
      } else if (e.key === "F2") {
        e.preventDefault();
        startRename(current);
      } else if (
        (e.key === "Delete" || e.key === "Backspace") &&
        !e.altKey &&
        !e.metaKey &&
        !e.ctrlKey &&
        !e.shiftKey &&
        !hasSelection
      ) {
        e.preventDefault();
        if (target.component === "mask" && current.hasMask && onDeleteMask) {
          onDeleteMask(current.id);
        } else {
          onDeleteLayer(current.id);
        }
      }
    },
    [
      collapsed,
      hasSelection,
      onDeleteLayer,
      onDeleteMask,
      onReorderLayer,
      onSelectTarget,
      renamingId,
      startRename,
      target,
      toggleGroup,
      visibleFlat,
    ]
  );

  const renderNode = (
    node: LayerNode,
    depth: number,
    parentId: string | null,
    siblingIndex: number
  ): React.ReactNode => {
    const isPrimary = target?.layerId === node.id;
    const isSelected = selectedIds.includes(node.id) || isPrimary;
    const isLayerActive = isPrimary && target?.component === "layer";
    const isMaskActive = isPrimary && target?.component === "mask";
    const isGroup = node.kind === "group";
    const isCollapsed = !isFiltered && !!collapsed[node.id];
    const isRenaming = renamingId === node.id;
    const isDragging = draggedId === node.id;
    const dropPos = dropHint?.targetId === node.id ? dropHint.position : null;
    const kindGlyph = node.smartObject ? "SO" :
      node.kind === "group"
        ? "G"
        : node.kind === "text"
        ? "T"
        : node.shape
        ? "S"
        : node.kind === "link"
        ? "Lk"
        : "L";

    return (
      <div
        key={node.id}
        role="treeitem"
        aria-selected={isSelected}
        aria-expanded={isGroup ? !isCollapsed : undefined}
        className="layer-branch"
        style={node.colorTag ? {boxShadow:"inset 3px 0 "+tagColors[node.colorTag]}:undefined}
        onContextMenu={(ev) => {
          if (!onOpenContextMenu) return;
          ev.preventDefault();
          ev.stopPropagation();
          if (!isSelected) {
            onSelectTarget({ layerId: node.id, component: "layer" });
          }
          onOpenContextMenu(ev.clientX, ev.clientY, node.id);
        }}
      >
        <div
          className={`layer-row ${isSelected ? "is-selected" : ""} ${
            isPrimary ? "is-primary" : ""
          } ${!node.visible ? "is-hidden" : ""} ${isDragging ? "is-dragging" : ""} ${
            node.clipped ? "is-clipped" : ""
          } ${dropPos ? `drop-${dropPos}` : ""}`}
          style={{ paddingLeft: `${8 + depth * 16 + (node.clipped ? 14 : 0)}px` }}
          draggable={!disabled && !isRenaming && !isFiltered && Boolean(onMoveLayerTo)}
          onDragStart={(ev) => {
            if (disabled || isRenaming || isFiltered || !onMoveLayerTo) return;
            setDraggedId(node.id);
            ev.dataTransfer.effectAllowed = "move";
            ev.dataTransfer.setData("text/plain", node.id);
          }}
          onDragOver={(ev) => {
            if(ev.dataTransfer.types.includes("application/x-nc-mask")) {
              ev.preventDefault();ev.dataTransfer.dropEffect=ev.altKey?"copy":"move"; return;
            }
            if (!draggedId || !onMoveLayerTo) return;
            if (draggedId === node.id || isDescendant(draggedId, node.id)) return;
            ev.preventDefault();
            ev.dataTransfer.dropEffect = "move";
            const rect = ev.currentTarget.getBoundingClientRect();
            const relY = (ev.clientY - rect.top) / Math.max(1, rect.height);
            let pos: "before" | "inside" | "after";
            if (isGroup && relY > 0.28 && relY < 0.72) {
              pos = "inside";
            } else {
              pos = relY < 0.5 ? "before" : "after";
            }
            if (dropHint?.targetId !== node.id || dropHint?.position !== pos) {
              setDropHint({ targetId: node.id, position: pos });
            }
          }}
          onDragLeave={(ev) => {
            if (ev.currentTarget.contains(ev.relatedTarget as Node | null)) return;
            if (dropHint?.targetId === node.id) setDropHint(null);
          }}
          onDrop={(ev) => {
            const srcMask=ev.dataTransfer.getData("application/x-nc-mask");
            if(srcMask){ev.preventDefault();ev.stopPropagation();if(srcMask!==node.id)onTransferMask?.(srcMask,node.id,!ev.altKey);return;}
            ev.preventDefault();
            const srcId = draggedId || ev.dataTransfer.getData("text/plain");
            const pos = dropHint?.targetId === node.id ? dropHint.position : "before";
            setDraggedId(null);
            setDropHint(null);
            if (!srcId || !onMoveLayerTo) return;
            if (srcId === node.id || isDescendant(srcId, node.id)) return;
            if (pos === "inside" && isGroup) {
              onMoveLayerTo(srcId, node.id, 0);
            } else {
              const findLoc = (
                nodes: LayerNode[],
                curParent: string | null
              ): { parentId: string | null; index: number } | null => {
                for (let i = 0; i < nodes.length; i++) {
                  if (nodes[i].id === srcId) return { parentId: curParent, index: i };
                  if (nodes[i].children.length > 0) {
                    const found = findLoc(nodes[i].children, nodes[i].id);
                    if (found) return found;
                  }
                }
                return null;
              };
              let targetIndex = pos === "after" ? siblingIndex + 1 : siblingIndex;
              const srcLoc = findLoc(layers, null);
              if (srcLoc && srcLoc.parentId === parentId && srcLoc.index < targetIndex) {
                targetIndex = Math.max(0, targetIndex - 1);
              }
              onMoveLayerTo(srcId, parentId, targetIndex);
            }
          }}
          onDragEnd={() => {
            setDraggedId(null);
            setDropHint(null);
          }}
          onClick={(ev) => {
            if (ev.altKey && onToggleClipping) {
              ev.stopPropagation();
              onToggleClipping(node.id, !node.clipped);
              return;
            }
            onSelectTarget(
              { layerId: node.id, component: "layer" },
              { shift: ev.shiftKey, toggle: ev.metaKey || ev.ctrlKey }
            );
          }}
          onContextMenu={(ev) => {
            if (!onOpenContextMenu) return;
            ev.preventDefault();
            ev.stopPropagation();
            if (!isSelected) {
              onSelectTarget({ layerId: node.id, component: "layer" });
            }
            onOpenContextMenu(ev.clientX, ev.clientY, node.id);
          }}
        >
          <button
            type="button"
            className={`icon-btn vis-btn ${node.visible ? "is-on" : ""}`}
            aria-label={`${node.visible ? "Hide" : "Show"} layer ${node.name}`}
            title={`${node.visible ? "Hide" : "Show"} layer (drag across eyes to sweep · ⌥Click to Solo)`}
            aria-pressed={node.visible}
            disabled={disabled}
            onPointerDown={(ev) => {
              if (disabled || ev.button !== 0) return;
              ev.stopPropagation();
              if (ev.altKey && onSoloLayer) {
                onSoloLayer(node.id);
                return;
              }
              const nextVis = !node.visible;
              eyeScrubTargetRef.current = nextVis;
              onToggleVisibility(node.id, nextVis);
            }}
            onPointerEnter={(ev) => {
              if (disabled || eyeScrubTargetRef.current === null || (ev.buttons & 1) === 0) return;
              if (node.visible !== eyeScrubTargetRef.current) {
                onToggleVisibility(node.id, eyeScrubTargetRef.current);
              }
            }}
            onClick={(ev) => {
              ev.stopPropagation();
              // Keyboard activation (detail === 0) still toggles normally
              if (ev.detail === 0) {
                if (ev.altKey && onSoloLayer) onSoloLayer(node.id);
                else onToggleVisibility(node.id, !node.visible);
              }
            }}
          >
            {node.visible ? (
              <Eye size={14} weight="regular" aria-hidden="true" />
            ) : (
              <EyeSlash size={14} weight="regular" aria-hidden="true" />
            )}
          </button>

          {isGroup ? (
            <button
              type="button"
              className="icon-btn disclose-btn"
              aria-label={`${isCollapsed ? "Expand" : "Collapse"} group ${node.name}`}
              onClick={(ev) => {
                ev.stopPropagation();
                toggleGroup(node.id);
              }}
            >
              {isCollapsed ? (
                <CaretRight size={12} weight="bold" aria-hidden="true" />
              ) : (
                <CaretDown size={12} weight="bold" aria-hidden="true" />
              )}
            </button>
          ) : (
            <span className="disclose-spacer" aria-hidden="true" />
          )}

          <button
            type="button"
            className={`thumb-btn layer-thumb ${isLayerActive ? "is-target" : ""}`}
            title={`Select ${node.name} pixels (${node.width}×${node.height}) · ⌘Click to load selection`}
            aria-label={`Select ${node.name} pixels`}
            aria-pressed={isLayerActive}
            onClick={(ev) => {
              ev.stopPropagation();
              if ((ev.metaKey || ev.ctrlKey) && onSelectLayerAlpha) {
                const mode =
                  ev.shiftKey && ev.altKey
                    ? "intersect"
                    : ev.shiftKey
                    ? "add"
                    : ev.altKey
                    ? "subtract"
                    : "replace";
                onSelectLayerAlpha(node.id, mode);
                return;
              }
              onSelectTarget({ layerId: node.id, component: "layer" });
            }}
          >
            {documentId ? (
              <LayerThumbnailCanvas
                documentId={documentId}
                expectedSession={expectedSession}
                incarnation={incarnation}
                revision={revision}
                layerId={node.id}
                component="layer"
                fallbackGlyph={kindGlyph}
              />
            ) : (
              <span className="thumb-glyph">{kindGlyph}</span>
            )}
            {node.lockContent && (
              <span className="thumb-lock" title="Layer content locked">
                <LockSimple size={9} weight="bold" aria-hidden="true" />
              </span>
            )}
          </button>

          {node.hasMask && (
            <button
              type="button"
              draggable={!disabled && !!onTransferMask}
              onDragStart={e=>{e.stopPropagation();e.dataTransfer.effectAllowed="copyMove";e.dataTransfer.setData("application/x-nc-mask",node.id)}}
              className={`thumb-btn mask-thumb ${isMaskActive ? "is-target" : ""} ${
                node.maskApplied === false ? "is-mask-disabled" : ""
              }`}
              title={`Select ${node.name} mask${
                node.maskLockContent ? " (locked)" : ""
              }${node.showMask ? " (isolating)" : ""}${
                node.maskApplied === false ? " (disabled)" : ""
              } · ⌥Click isolate · ⇧Click toggle · ⌘Click load selection`}
              aria-label={`Select ${node.name} mask${
                node.maskLockContent ? " (locked)" : ""
              }`}
              aria-pressed={isMaskActive}
              onClick={(ev) => {
                ev.stopPropagation();
                if ((ev.metaKey || ev.ctrlKey) && onSelectLayerAlpha) {
                  const mode =
                    ev.shiftKey && ev.altKey
                      ? "intersect"
                      : ev.shiftKey
                      ? "add"
                      : ev.altKey
                      ? "subtract"
                      : "replace";
                  onSelectLayerAlpha(node.id, mode, true);
                  return;
                }
                if (ev.altKey && !ev.shiftKey && onToggleShowMask) {
                  onToggleShowMask(node.id, !node.showMask);
                  return;
                }
                if (ev.shiftKey && !ev.altKey && onToggleDisableMask) {
                  onToggleDisableMask(node.id, node.maskApplied !== false);
                  return;
                }
                onSelectTarget({ layerId: node.id, component: "mask" });
              }}
            >
              {documentId ? (
                <LayerThumbnailCanvas
                  documentId={documentId}
                  expectedSession={expectedSession}
                  incarnation={incarnation}
                  revision={revision}
                  layerId={node.id}
                  component="mask"
                  fallbackGlyph="M"
                />
              ) : (
                <span className="mask-swatch" aria-hidden="true" />
              )}
              {node.maskApplied === false && (
                <span className="thumb-mask-disabled-x" aria-hidden="true">
                  ×
                </span>
              )}
              {node.maskLockContent && (
                <span className="thumb-lock" title="Mask content locked">
                  <LockSimple size={9} weight="bold" aria-hidden="true" />
                </span>
              )}
            </button>
          )}

          <div className="layer-meta">
            {isRenaming ? (
              <input
                ref={renameInputRef}
                type="text"
                className="rename-input"
                aria-label={`Rename ${node.name}`}
                value={renameDraft}
                onClick={(ev) => ev.stopPropagation()}
                onChange={(ev) => setRenameDraft(ev.target.value)}
                onBlur={() => commitRename(node)}
                onKeyDown={(ev) => {
                  ev.stopPropagation();
                  if (ev.key === "Enter") {
                    commitRename(node);
                  } else if (ev.key === "Escape") {
                    setRenamingId(null);
                  }
                }}
              />
            ) : (
              <>
                  <span className="layer-name-row">
                  {node.clipped && (
                    <span
                      className="layer-clip-arrow"
                      title="Clipped to layer below (⌥Click or ⌥⌘G to toggle)"
                      aria-label="Clipped layer"
                    >
                      ↳
                    </span>
                  )}
                  {node.fillSource ? (
                    <button type="button" className="layer-kind-pill is-shape"
                      style={{ width: "auto", padding: "0 4px", cursor: "pointer" }}
                      aria-label={`Edit fill of ${node.name}`} disabled={disabled}
                      title="Edit fill layer" onClick={ev => { ev.stopPropagation(); onEditFill?.(node); }}
                    >Fill</button>
                  ) : node.smartObject ? (
                    <button type="button" className="layer-kind-pill is-link"
                      style={{ width: "auto", padding: "0 4px", cursor: "pointer" }}
                      aria-label={`Edit Smart Object contents of ${node.name}`}
                      title="Edit Smart Object contents"
                      onClick={(ev) => { ev.stopPropagation(); onEditSmartObject?.(node); }}
                    >SO</button>
                  ) : <span
                    className={`layer-kind-pill ${node.adjustment ? "is-adj" : node.shape ? "is-shape" : `is-${node.kind}`}`}
                    title={`Layer type: ${node.adjustment ? `adjustment (${node.adjustment.kind})` : node.shape ? "parametric shape" : node.kind}`}
                  >
                    {node.kind === "group" ? (
                      <FolderSimple size={10} weight="fill" aria-hidden="true" />
                    ) : node.kind === "text" ? (
                      <TextT size={10} weight="bold" aria-hidden="true" />
                    ) : node.shape ? (
                      <Shapes size={10} weight="fill" aria-hidden="true" />
                    ) : node.kind === "link" ? (
                      <LinkSimple size={10} weight="bold" aria-hidden="true" />
                    ) : (
                      <ImageIcon size={10} aria-hidden="true" />
                    )}
                  </span>}
                  <span
                    className="layer-name"
                    title="Double-click to rename"
                    onDoubleClick={(ev) => {
                      ev.stopPropagation();
                      if (!disabled) startRename(node);
                    }}
                  >
                    {node.name}
                  </span>
                  {isMaskActive && (
                    <span className="layer-state-tag is-mask">Mask</span>
                  )}
                  {node.adjustment && (
                    <span className="layer-state-tag is-adj" title={`Live Adjustment Layer (${node.adjustment.kind})`}>
                      ADJ
                    </span>
                  )}
                  {aiLayerIds?.has(node.id) && (
                    <span
                      className="layer-state-tag is-ai"
                      title="Non-Destructive AI Layer — click to edit prompt, seed, or swap takes in Inspector"
                    >
                      ✦ AI
                    </span>
                  )}
                  {node.styles && Object.values(node.styles).some((v) => typeof v === "object" && v !== null && "enabled" in v && v.enabled) && (
                    <button
                      type="button"
                      className="layer-state-tag is-fx"
                      title="Edit Layer Styles (fx)"
                      onClick={(ev) => {
                        ev.stopPropagation();
                        onOpenLayerStyles?.(node.id);
                      }}
                    >
                      fx
                    </button>
                  )}
                  {node.kind === "layer" && node.hasAlpha === false && (
                    <span
                      className="layer-state-tag"
                      title="No transparency enabled (enable transparency to erase cleanly)"
                    >
                      Opaque
                    </span>
                  )}
                </span>
                <span className="layer-sub tabular">
                  {Math.round(node.opacity * 100)}%
                  {node.mode && node.mode !== "normal" ? ` · ${node.mode}` : ""}
                  {node.showMask ? " · Viewing mask" : ""}
                  {node.filters.length > 0 ? ` · ${node.filters.length} fx` : ""}
                  {node.hasFilterMask ? " · Filter Mask" : ""}
                  {node.kind === "layer" &&
                  docWidth &&
                  docHeight &&
                  (node.width < docWidth || node.height < docHeight)
                    ? ` · ${node.width}×${node.height}`
                    : ""}
                </span>
              </>
            )}
          </div>

          {!isRenaming && (
            <div
              className={`row-actions ${isPrimary ? "is-visible" : ""}`}
              onClick={(ev) => ev.stopPropagation()}
            >
              {node.kind === "layer" &&
                onExpandLayerToCanvas &&
                docWidth &&
                docHeight &&
                (node.width < docWidth ||
                  node.height < docHeight ||
                  node.offsetX !== 0 ||
                  node.offsetY !== 0) && (
                  <button
                    type="button"
                    className="icon-btn mini-btn"
                    aria-label={`Expand ${node.name} to canvas`}
                    title="Expand layer to full canvas"
                    disabled={disabled}
                    onClick={() => onExpandLayerToCanvas(node.id)}
                  >
                    <ArrowsOut size={12} weight="bold" aria-hidden="true" />
                  </button>
                )}
              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label={`Move ${node.name} up`}
                title="Move up (⌥↑)"
                disabled={disabled}
                onClick={() => onReorderLayer(node.id, "up")}
              >
                <ArrowUp size={12} weight="bold" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label={`Move ${node.name} down`}
                title="Move down (⌥↓)"
                disabled={disabled}
                onClick={() => onReorderLayer(node.id, "down")}
              >
                <ArrowDown size={12} weight="bold" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label={`Duplicate ${node.name}`}
                title="Duplicate (⌘J)"
                disabled={disabled}
                onClick={() => onDuplicateLayer(node.id)}
              >
                <Copy size={12} weight="regular" aria-hidden="true" />
              </button>
              <button
                type="button"
                className="icon-btn mini-btn"
                aria-label={`Delete ${node.name}`}
                title="Delete layer"
                disabled={disabled}
                onClick={() => onDeleteLayer(node.id)}
              >
                <Trash size={12} weight="regular" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>

        {node.filters.length > 0 && (
          <div
            className="filter-list"
            style={{ paddingLeft: `${36 + depth * 16}px` }}
          >
            {node.filters.map((fx) => {
              const isFxSelected = selectedFilterId === fx.id;
              const supported = SUPPORTED_FILTER_OP_SET.has(fx.operation);
              let summary = "";
              if (fx.operation === "gegl:gaussian-blur" && fx.properties.stdDevX !== undefined) {
                summary = `${Number(fx.properties.stdDevX).toFixed(1)} px`;
              } else if (fx.operation === "gegl:dropshadow") {
                summary = `${Math.round(Number(fx.properties.x ?? 8))}, ${Math.round(
                  Number(fx.properties.y ?? 10)
                )} · r${Math.round(Number(fx.properties.radius ?? 16))}`;
              } else if (fx.operation === "gegl:exposure" && fx.properties.exposure !== undefined) {
                const ev = Number(fx.properties.exposure);
                summary = `${ev >= 0 ? "+" : ""}${ev.toFixed(2)} EV`;
              } else if (fx.operation === "gegl:levels" || fx.operation === "gimp:levels") {
                summary = `${Number(fx.properties.inLow ?? 0).toFixed(2)}–${Number(
                  fx.properties.inHigh ?? 1
                ).toFixed(2)}`;
              } else if (fx.operation === "gegl:unsharp-mask" && fx.properties.stdDev !== undefined) {
                summary = `${Number(fx.properties.stdDev).toFixed(1)} px`;
              } else if (fx.operation === "gegl:hue-chroma") {
                const h = Math.round(Number(fx.properties.hue ?? 0));
                const c = Math.round(Number(fx.properties.chroma ?? 0));
                summary = `H ${h >= 0 ? "+" : ""}${h}° · C ${c >= 0 ? "+" : ""}${c}`;
              } else if (fx.operation === "gegl:color-temperature") {
                summary = `${Math.round(
                  Number(fx.properties.intendedTemperature ?? fx.properties.intendedTemp ?? 6500)
                )}K`;
              } else if (fx.operation === "gegl:shadows-highlights") {
                const sh = Math.round(Number(fx.properties.shadows ?? 0));
                const hi = Math.round(Number(fx.properties.highlights ?? 0));
                summary = `S ${sh >= 0 ? "+" : ""}${sh} · H ${hi >= 0 ? "+" : ""}${hi}`;
              } else if (fx.operation === "gegl:vignette") {
                summary = `r${Number(fx.properties.radius ?? 1.05).toFixed(2)}`;
              } else if (fx.operation === "gimp:curves") {
                const pts = Array.isArray(fx.properties.points) ? fx.properties.points.length : 2;
                summary = `${String(fx.properties.channel ?? "value")} (${pts}pt)`;
              } else if (fx.operation === "gimp:color-balance") {
                const rng = String(fx.properties.range ?? "midtones");
                const cr = Math.round(Number(fx.properties.cyanRed ?? 0) * 100);
                const mg = Math.round(Number(fx.properties.magentaGreen ?? 0) * 100);
                const yb = Math.round(Number(fx.properties.yellowBlue ?? 0) * 100);
                summary = `${rng} R${cr >= 0 ? "+" : ""}${cr} G${mg >= 0 ? "+" : ""}${mg} B${yb >= 0 ? "+" : ""}${yb}`;
              }
              return (
                <div
                  key={fx.id}
                  className={`filter-row ${isFxSelected ? "is-selected" : ""} ${
                    !fx.visible ? "is-bypassed" : ""
                  }`}
                >
                  <button
                    type="button"
                    className={`icon-btn vis-btn ${fx.visible ? "is-on" : ""}`}
                    aria-label={`${fx.visible ? "Bypass" : "Enable"} effect ${fx.name}`}
                    aria-pressed={fx.visible}
                    disabled={disabled}
                    onClick={() =>
                      onToggleFilterVisible(node.id, fx.id, !fx.visible)
                    }
                  >
                    <Sparkle
                      size={12}
                      weight={fx.visible ? "fill" : "regular"}
                      aria-hidden="true"
                    />
                  </button>
                  <button
                    type="button"
                    className="filter-select-btn"
                    disabled={disabled || !supported}
                    title={
                      supported
                        ? `Edit live effect ${fx.name}`
                        : `Native effect (${fx.operation})`
                    }
                    onClick={() => onSelectFilter(node.id, fx)}
                  >
                    <span className="filter-name">{fx.name}</span>
                    {summary && (
                      <span className="filter-param tabular">{summary}</span>
                    )}
                  </button>
                  <button
                    type="button"
                    className="icon-btn mini-btn"
                    aria-label={`Remove effect ${fx.name}`}
                    title={`Remove ${fx.name}`}
                    disabled={disabled}
                    onClick={() => onRemoveFilter(node.id, fx.id)}
                  >
                    <X size={11} weight="bold" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
          </div>
        )}

        {isGroup && !isCollapsed && node.children.length > 0 && (
          <div role="group" className="layer-children">
            {node.children
              .filter((child) => (colorFilter<0 && !searchQuery.trim() && kindFilter === "all") || matchesNode(child))
              .map((child, childIdx) => renderNode(child, depth + 1, node.id, childIdx))}
          </div>
        )}
      </div>
    );
  };

  if (layers.length === 0) {
    return <p className="empty-hint">No layers in document.</p>;
  }

  return (
    <div className="layer-tree-wrap">
      {(flat.length >= 2 || isFiltered) && (
        <div className="layer-search-bar">
          <div className="layer-search-input-wrap">
            <MagnifyingGlass size={12} aria-hidden="true" />
            <input
              type="text"
              className="layer-search-input"
              placeholder="Filter layers…"
              aria-label="Filter layers by name"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
            />
            <select aria-label="Filter by color label" style={{maxWidth:78,fontSize:11,background:"transparent",color:"inherit",border:0}} value={colorFilter} onChange={e=>filterColor(+e.target.value)}>
              <option value={-1}>All tags</option>{layerTags.map((t,i)=><option key={t} value={i}>{t}</option>)}</select>
            {isFiltered && (
              <button
                type="button"
                className="layer-search-clear"
                aria-label="Clear layer filter"
                onClick={() => {setSearchQuery("");filterColor(-1);setKindFilter("all")}}
              >
                <X size={10} weight="bold" aria-hidden="true" />
              </button>
            )}
          </div>
          <div className="layer-filter-chips" role="group" aria-label="Filter layer types">
            {(
              [
                ["all", "All"],
                ["text", "Type"],
                ["fx", "FX"],
                ["masked", "Mask"],
                ["locked", "Lock"],
              ] as Array<[LayerFilterKind, string]>
            ).map(([k, lbl]) => (
              <button
                key={k}
                type="button"
                className={`layer-filter-chip ${kindFilter === k ? "is-active" : ""}`}
                aria-pressed={kindFilter === k}
                onClick={() => setKindFilter(k)}
              >
                {lbl}
              </button>
            ))}
          </div>
        </div>
      )}

      <div
        className="layer-tree"
        role="tree"
        aria-label="Document layers"
        aria-multiselectable="true"
        tabIndex={0}
        onKeyDown={handleKeyDown}
      >
        {visibleLayers.length === 0 ? (
          <p className="empty-hint">No layers match “{searchQuery || kindFilter}”.</p>
        ) : (
          visibleLayers.map((layer, idx) => renderNode(layer, 0, null, idx))
        )}
      </div>
    </div>
  );
};
