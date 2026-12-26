import type { ActiveTool, SelectionMode } from "./TileCanvasController";

export type ZoomToolMode = "in" | "out";

export interface CursorContext {
  tool: ActiveTool;
  spaceHeld: boolean;
  isPanning: boolean;
  altHeld: boolean;
  shiftHeld: boolean;
  zoomMode: ZoomToolMode;
  selectionMode: SelectionMode;
  hasSelection?: boolean;
  paintBlocked?: boolean;
  overSplitDivider?: boolean;
  isDraggingSplit?: boolean;
  overGuideAxis?: "h" | "v" | null;
  draggingGuideAxis?: "h" | "v" | null;
  overRulerAxis?: "h" | "v" | null;
  overDirectHandle?: boolean;
  draggingDirectHandle?: boolean;
  overSelectionInterior?: boolean;
  overMoveLayer?: boolean;
  overTransformHandle?: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | null;
  overRotateCorner?: boolean;
  isRotatingLayer?: boolean;
  overCropHandle?: "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null;
  isScrubbingZoom?: boolean;
  tempZoomMode?: ZoomToolMode | null;
  closeLoopReady?: boolean;
  capsLockPrecision?: boolean;
  useCanvasBrushReticle?: boolean;
  viewRotationDeg?: number;
  viewMirroredX?: boolean;
}

function svgCursor(svgBody: string, hotX: number, hotY: number, fallback: string): string {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24">${svgBody}</svg>`;
  return `url("data:image/svg+xml,${encodeURIComponent(svg)}") ${hotX} ${hotY}, ${fallback}`;
}

function modifierBadgeSvg(op: SelectionMode): string {
  if (op === "add") {
    return (
      `<circle cx="18.5" cy="18.5" r="4.8" fill="#0B0F17" stroke="#FFFFFF" stroke-width="1.2"/>` +
      `<path d="M18.5 16.1v4.8M16.1 18.5h4.8" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"/>`
    );
  }
  if (op === "subtract") {
    return (
      `<circle cx="18.5" cy="18.5" r="4.8" fill="#0B0F17" stroke="#FFFFFF" stroke-width="1.2"/>` +
      `<path d="M16.1 18.5h4.8" stroke="#FFFFFF" stroke-width="1.5" stroke-linecap="round"/>`
    );
  }
  if (op === "intersect") {
    return (
      `<circle cx="18.5" cy="18.5" r="4.8" fill="#0B0F17" stroke="#FFFFFF" stroke-width="1.2"/>` +
      `<path d="M16.7 16.7l3.6 3.6M20.3 16.7l-3.6 3.6" stroke="#FFFFFF" stroke-width="1.4" stroke-linecap="round"/>`
    );
  }
  return "";
}

const PRECISION_CROSSHAIR_BASE =
  `<path d="M11 3v5M11 14v5M3 11h5M14 11h5" stroke="#000000" stroke-width="2.6" stroke-linecap="round"/>` +
  `<path d="M11 3v5M11 14v5M3 11h5M14 11h5" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round"/>` +
  `<circle cx="11" cy="11" r="1.2" fill="#FFFFFF" stroke="#000000" stroke-width="0.9"/>`;

const LASSO_BASE =
  `<path d="M4 19c-1.5-2.8.5-7.8 4.8-10.3 4.3-2.5 9.1-1.6 10.2 1.2 1.1 2.7-1.4 6.5-5.6 8.3-3.1 1.3-6.4 1.4-8.3.3" fill="none" stroke="#000000" stroke-width="2.8" stroke-linecap="round"/>` +
  `<path d="M4 19c-1.5-2.8.5-7.8 4.8-10.3 4.3-2.5 9.1-1.6 10.2 1.2 1.1 2.7-1.4 6.5-5.6 8.3-3.1 1.3-6.4 1.4-8.3.3" fill="none" stroke="#FFFFFF" stroke-width="1.3" stroke-linecap="round"/>` +
  `<circle cx="4" cy="19" r="2.1" fill="#38BDF8" stroke="#000000" stroke-width="1"/>`;

const WAND_BASE =
  `<path d="M5 19L15 9" stroke="#000000" stroke-width="3.2" stroke-linecap="round"/>` +
  `<path d="M5 19L15 9" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>` +
  `<path d="M15 4v3M15 11v3M10 9h3M17 9h3" stroke="#000000" stroke-width="2.2" stroke-linecap="round"/>` +
  `<path d="M15 4v3M15 11v3M10 9h3M17 9h3" stroke="#FACC15" stroke-width="1.2" stroke-linecap="round"/>`;

const CLOSE_LOOP_BADGE_SVG =
  `<circle cx="18.5" cy="18.5" r="4.3" fill="#0B0F17" stroke="#38BDF8" stroke-width="1.5"/>` +
  `<circle cx="18.5" cy="18.5" r="1.9" fill="none" stroke="#FFFFFF" stroke-width="1.3"/>`;

export const CURSORS = {
  brushDot: svgCursor(
    `<path d="M12 6.5v3M12 14.5v3M6.5 12h3M14.5 12h3" stroke="#000000" stroke-width="2.4" stroke-linecap="round"/>` +
      `<path d="M12 6.5v3M12 14.5v3M6.5 12h3M14.5 12h3" stroke="#FFFFFF" stroke-width="1.1" stroke-linecap="round"/>`,
    12,
    12,
    "crosshair"
  ),
  precisionCrosshair: svgCursor(PRECISION_CROSSHAIR_BASE, 11, 11, "crosshair"),
  cloneTarget: svgCursor(
    `<circle cx="12" cy="12" r="7.2" fill="none" stroke="#000000" stroke-width="2.8"/>` +
      `<circle cx="12" cy="12" r="7.2" fill="none" stroke="#FBBF24" stroke-width="1.4"/>` +
      `<path d="M12 2.5v4.5M12 17v4.5M2.5 12h4.5M17 12h4.5" stroke="#000000" stroke-width="2.6" stroke-linecap="round"/>` +
      `<path d="M12 2.5v4.5M12 17v4.5M2.5 12h4.5M17 12h4.5" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round"/>` +
      `<circle cx="12" cy="12" r="1.4" fill="#FBBF24" stroke="#000000" stroke-width="0.8"/>`,
    12,
    12,
    "crosshair"
  ),
  eyedropper: svgCursor(
    `<path d="M4 20l4.2-1.1 9.5-9.5-3.1-3.1-9.5 9.5L4 20z" fill="#FFFFFF" stroke="#000000" stroke-width="1.6" stroke-linejoin="round"/>` +
      `<path d="M14.2 5.4l3.5-2.6a1.6 1.6 0 012.2.2l1.1 1.1a1.6 1.6 0 01.2 2.2l-2.6 3.5" fill="#38BDF8" stroke="#000000" stroke-width="1.4" stroke-linejoin="round"/>` +
      `<path d="M12.5 4.8l6.7 6.7" stroke="#000000" stroke-width="2.2" stroke-linecap="round"/>`,
    4,
    20,
    "crosshair"
  ),
  bucket: svgCursor(
    `<path d="M5 13l7-7 7 7-5.8 5.8a1.7 1.7 0 01-2.4 0L5 13z" fill="#FFFFFF" stroke="#000000" stroke-width="1.5" stroke-linejoin="round"/>` +
      `<path d="M4.2 15.6c-1.5 2-2.2 3.1-2.2 4.1a2.2 2.2 0 004.4 0c0-1-.7-2.1-2.2-4.1z" fill="#38BDF8" stroke="#000000" stroke-width="1.2"/>`,
    4,
    20,
    "crosshair"
  ),
  gradient: svgCursor(
    PRECISION_CROSSHAIR_BASE +
      `<rect x="14.5" y="16" width="8" height="4.5" rx="1" fill="#FFFFFF" stroke="#000000" stroke-width="1.1"/>` +
      `<rect x="15.3" y="16.8" width="3.2" height="2.9" fill="#0B0F17"/>`,
    11,
    11,
    "crosshair"
  ),
  pen: svgCursor(
    `<path d="M4 3l14 5.5-5.2 2.3-2.3 5.2L4 3z" fill="#FFFFFF" stroke="#000000" stroke-width="1.5" stroke-linejoin="round"/>` +
      `<path d="M12.8 10.8l6.2 6.2" stroke="#000000" stroke-width="2.6" stroke-linecap="round"/>` +
      `<path d="M12.8 10.8l6.2 6.2" stroke="#FFFFFF" stroke-width="1.2" stroke-linecap="round"/>` +
      `<circle cx="9.2" cy="8.2" r="1.3" fill="#000000"/>`,
    4,
    3,
    "crosshair"
  ),
  penClose: svgCursor(
    `<path d="M4 3l14 5.5-5.2 2.3-2.3 5.2L4 3z" fill="#FFFFFF" stroke="#000000" stroke-width="1.5" stroke-linejoin="round"/>` +
      `<circle cx="9.2" cy="8.2" r="1.3" fill="#000000"/>` +
      CLOSE_LOOP_BADGE_SVG,
    4,
    3,
    "crosshair"
  ),
  crop: svgCursor(
    `<path d="M7 3v14h14M3 7h14v14" fill="none" stroke="#000000" stroke-width="3" stroke-linecap="square"/>` +
      `<path d="M7 3v14h14M3 7h14v14" fill="none" stroke="#FFFFFF" stroke-width="1.4" stroke-linecap="square"/>`,
    12,
    12,
    "crosshair"
  ),
  moveDuplicate: svgCursor(
    `<path d="M4 2.5v13l3.6-3.2 2.8 5.2 2.1-1.1-2.8-5.1 4.6-.3L4 2.5z" fill="#0B0F17" stroke="#FFFFFF" stroke-width="1.3" stroke-linejoin="round"/>` +
      `<path d="M11 6.5v11.2l3.1-2.7 2.4 4.4 1.8-1-2.4-4.3 4-.3L11 6.5z" fill="#FFFFFF" stroke="#0B0F17" stroke-width="1.2" stroke-linejoin="round"/>`,
    4,
    3,
    "copy"
  ),
  rotateCorner: svgCursor(
    `<path d="M7 10a5.8 5.8 0 019.8-2.4M17 14a5.8 5.8 0 01-9.8 2.4" fill="none" stroke="#000000" stroke-width="3.2" stroke-linecap="round"/>` +
      `<path d="M7 10a5.8 5.8 0 019.8-2.4M17 14a5.8 5.8 0 01-9.8 2.4" fill="none" stroke="#FFFFFF" stroke-width="1.6" stroke-linecap="round"/>` +
      `<polygon points="18.2,4.5 18.6,9.5 13.8,8.4" fill="#FFFFFF" stroke="#000000" stroke-width="0.9"/>` +
      `<polygon points="5.8,19.5 5.4,14.5 10.2,15.6" fill="#FFFFFF" stroke="#000000" stroke-width="0.9"/>`,
    12,
    12,
    "grab"
  ),
  selectCross: {
    replace: svgCursor(PRECISION_CROSSHAIR_BASE, 11, 11, "crosshair"),
    add: svgCursor(PRECISION_CROSSHAIR_BASE + modifierBadgeSvg("add"), 11, 11, "crosshair"),
    subtract: svgCursor(PRECISION_CROSSHAIR_BASE + modifierBadgeSvg("subtract"), 11, 11, "crosshair"),
    intersect: svgCursor(PRECISION_CROSSHAIR_BASE + modifierBadgeSvg("intersect"), 11, 11, "crosshair"),
  },
  lasso: {
    replace: svgCursor(LASSO_BASE, 4, 19, "crosshair"),
    add: svgCursor(LASSO_BASE + modifierBadgeSvg("add"), 4, 19, "crosshair"),
    subtract: svgCursor(LASSO_BASE + modifierBadgeSvg("subtract"), 4, 19, "crosshair"),
    intersect: svgCursor(LASSO_BASE + modifierBadgeSvg("intersect"), 4, 19, "crosshair"),
  },
  lassoClose: svgCursor(LASSO_BASE + CLOSE_LOOP_BADGE_SVG, 4, 19, "crosshair"),
  wand: {
    replace: svgCursor(WAND_BASE, 15, 9, "crosshair"),
    add: svgCursor(WAND_BASE + modifierBadgeSvg("add"), 15, 9, "crosshair"),
    subtract: svgCursor(WAND_BASE + modifierBadgeSvg("subtract"), 15, 9, "crosshair"),
    intersect: svgCursor(WAND_BASE + modifierBadgeSvg("intersect"), 15, 9, "crosshair"),
  },
} as const;

function resolveDirectionalResizeCursor(
  handle: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w",
  viewRotationDeg = 0,
  viewMirroredX = false
): string {
  const baseAngles: Record<typeof handle, number> = {
    e: 0,
    se: 45,
    s: 90,
    sw: 135,
    w: 180,
    nw: 225,
    n: 270,
    ne: 315,
  };
  let deg = baseAngles[handle];
  if (viewMirroredX) deg = 180 - deg;
  deg = ((deg + viewRotationDeg) % 180 + 180) % 180;
  if (deg < 22.5 || deg >= 157.5) return "ew-resize";
  if (deg < 67.5) return "nwse-resize";
  if (deg < 112.5) return "ns-resize";
  return "nesw-resize";
}

export function resolveEffectiveSelectionOp(
  baseMode: SelectionMode,
  shiftHeld: boolean,
  altHeld: boolean,
  hasSelection = true
): SelectionMode {
  // Photoshop semantics for marquees/selection tools: when no selection exists yet
  // and baseMode is replace, Shift = 1:1 square/circle and Option = draw from center
  // rather than Add/Subtract booleans (Shift+Alt still indicates intersect/centered-square).
  if (!hasSelection && baseMode === "replace") {
    return "replace";
  }
  if (shiftHeld && altHeld) return "intersect";
  if (shiftHeld) return "add";
  if (altHeld) return "subtract";
  return baseMode;
}

export function resolveEffectiveZoomMode(
  baseMode: ZoomToolMode,
  altHeld: boolean
): ZoomToolMode {
  if (!altHeld) return baseMode;
  return baseMode === "in" ? "out" : "in";
}

export function supportsAltQuickEyedropper(tool: ActiveTool): boolean {
  return (
    tool === "brush" ||
    tool === "pencil" ||
    tool === "bucket" ||
    tool === "gradient"
  );
}

export function resolveCanvasCursor(ctx: CursorContext): string {
  if (ctx.isPanning) return "grabbing";
  if (ctx.tempZoomMode) {
    return ctx.tempZoomMode === "out" ? "zoom-out" : "zoom-in";
  }
  if (ctx.spaceHeld || ctx.tool === "hand") return "grab";
  if (ctx.isDraggingSplit || ctx.overSplitDivider) return "ew-resize";
  if (ctx.draggingGuideAxis === "h" || ctx.overGuideAxis === "h") return "ns-resize";
  if (ctx.draggingGuideAxis === "v" || ctx.overGuideAxis === "v") return "ew-resize";
  if (ctx.overRulerAxis === "h") return "ns-resize";
  if (ctx.overRulerAxis === "v") return "ew-resize";
  if (ctx.draggingDirectHandle) return "grabbing";
  if (ctx.overDirectHandle) return "grab";
  if (ctx.isRotatingLayer) return CURSORS.rotateCorner;

  if (ctx.tool === "zoom") {
    if (ctx.isScrubbingZoom) return "ew-resize";
    return resolveEffectiveZoomMode(ctx.zoomMode, ctx.altHeld) === "out"
      ? "zoom-out"
      : "zoom-in";
  }

  if (ctx.tool === "move") {
    if (ctx.overTransformHandle) {
      return resolveDirectionalResizeCursor(
        ctx.overTransformHandle,
        ctx.viewRotationDeg ?? 0,
        Boolean(ctx.viewMirroredX)
      );
    }
    if (ctx.overRotateCorner) return CURSORS.rotateCorner;
    if (ctx.overSelectionInterior) return ctx.altHeld ? CURSORS.moveDuplicate : "move";
    if (ctx.overMoveLayer === false) return "default";
    if (ctx.altHeld) return CURSORS.moveDuplicate;
    return "move";
  }

  if (ctx.tool === "crop") {
    if (ctx.overCropHandle) {
      if (ctx.overCropHandle === "move") return "move";
      return resolveDirectionalResizeCursor(
        ctx.overCropHandle,
        ctx.viewRotationDeg ?? 0,
        Boolean(ctx.viewMirroredX)
      );
    }
    return CURSORS.crop;
  }

  if (ctx.tool === "rect-select" || ctx.tool === "ellipse-select") {
    const hasSel = ctx.hasSelection ?? true;
    const op = resolveEffectiveSelectionOp(
      ctx.selectionMode,
      ctx.shiftHeld,
      ctx.altHeld,
      hasSel
    );
    if (ctx.overSelectionInterior && op === "replace" && !ctx.shiftHeld && !ctx.altHeld) {
      return "move";
    }
    return CURSORS.selectCross[op];
  }

  if (ctx.tool === "patch" || ctx.tool === "content-move") return ctx.hasSelection ? "move" : "crosshair";
  if (ctx.tool === "history-brush") return "crosshair";

  if (ctx.tool === "magnetic-lasso" || ctx.tool === "object-select" || ctx.tool === "quick-select") {
    const op = resolveEffectiveSelectionOp(ctx.selectionMode, ctx.shiftHeld, ctx.altHeld, ctx.hasSelection ?? true);
    return ctx.tool === "magnetic-lasso" ? CURSORS.lasso[op] : ctx.tool === "object-select" ? CURSORS.wand[op] : "crosshair";
  }
  if (ctx.tool === "refine-edge") return "crosshair";

  if (ctx.tool === "lasso" || ctx.tool === "poly-lasso") {
    if (ctx.tool === "poly-lasso" && ctx.closeLoopReady) return CURSORS.lassoClose;
    const op = resolveEffectiveSelectionOp(
      ctx.selectionMode,
      ctx.shiftHeld,
      ctx.altHeld,
      ctx.hasSelection ?? true
    );
    if (ctx.overSelectionInterior && op === "replace" && !ctx.shiftHeld && !ctx.altHeld && !ctx.closeLoopReady) {
      return "move";
    }
    return CURSORS.lasso[op];
  }

  if (ctx.tool === "wand") {
    const op = resolveEffectiveSelectionOp(
      ctx.selectionMode,
      ctx.shiftHeld,
      ctx.altHeld,
      ctx.hasSelection ?? true
    );
    if (ctx.overSelectionInterior && op === "replace" && !ctx.shiftHeld && !ctx.altHeld) {
      return "move";
    }
    return CURSORS.wand[op];
  }

  if (ctx.tool === "clone" || ctx.tool === "heal") {
    if (ctx.altHeld) return CURSORS.cloneTarget;
    if (ctx.paintBlocked) return "not-allowed";
    if (ctx.capsLockPrecision) return CURSORS.precisionCrosshair;
    return ctx.useCanvasBrushReticle ? "none" : CURSORS.brushDot;
  }

  if (supportsAltQuickEyedropper(ctx.tool) && ctx.altHeld) {
    return CURSORS.eyedropper;
  }

  if (
    ctx.tool === "brush" ||
    ctx.tool === "eraser" ||
    ctx.tool === "pencil" ||
    ctx.tool === "dodge" ||
    ctx.tool === "burn" ||
    ctx.tool === "smudge"
  ) {
    if (ctx.paintBlocked) return "not-allowed";
    if (ctx.capsLockPrecision) return CURSORS.precisionCrosshair;
    return ctx.useCanvasBrushReticle ? "none" : CURSORS.brushDot;
  }

  if (ctx.tool === "eyedropper") return CURSORS.eyedropper;
  if (ctx.tool === "bucket") return ctx.paintBlocked ? "not-allowed" : CURSORS.bucket;
  if (ctx.tool === "gradient") return ctx.paintBlocked ? "not-allowed" : CURSORS.gradient;
  if (ctx.tool === "pen") return ctx.closeLoopReady ? CURSORS.penClose : CURSORS.pen;
  if (ctx.tool === "shape") return CURSORS.selectCross.replace;
  if (ctx.tool === "text") return "text";

  return "crosshair";
}
