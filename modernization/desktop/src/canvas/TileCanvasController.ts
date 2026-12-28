import { isGuidedTool, objectAt, objectHighlight, snapTrace, type GuidedTool, type SelectionGuide } from "./selectionGuide";
import { requireWorkerSession } from "../utils/documentEdits";
import { symmetryTransforms } from "./strokeReplicas";
import {
  DirtyRect,
  DocumentSnapshot,
  MaskView,
  LayerNode,
  PaintCoord,
  ShapeKind,
  readProjectionTile,
} from "../protocol";
import {
  ZoomToolMode,
  resolveCanvasCursor,
  resolveEffectiveSelectionOp,
  resolveEffectiveZoomMode,
  supportsAltQuickEyedropper,
} from "./cursors";
import {
  computeMarqueeBox,
  pointInSelectionContours,
} from "./selectionGeometry";
import {
  clampZoom,
  computeWheelZoomTarget,
  stepCanonicalZoom,
} from "./zoomMath";
import { computeAlignedCloneSource } from "../utils/aiPlacement";

export type { ZoomToolMode };

export type SelectionMode = "replace" | "add" | "subtract" | "intersect";

export type ActiveTool =
  | GuidedTool
  | "move"
  | "shape"
  | "rect-select"
  | "ellipse-select"
  | "lasso"
  | "poly-lasso"
  | "wand"
  | "crop"
  | "brush"
  | "eraser"
  | "pencil"
  | "clone"
  | "heal"
  | "dodge"
  | "burn"
  | "smudge"
  | "bucket"
  | "gradient"
  | "pen"
  | "eyedropper"
  | "text"
  | "hand"
  | "zoom";

export type MoveTargetMode =
  | "auto"
  | "active-layer"
  | "selection-pixels"
  | "selection-outline";

export interface CanvasLayerBox {
  id: string;
  name: string;
  kind: LayerNode["kind"];
  x: number;
  y: number;
  width: number;
  height: number;
  locked: boolean;
  visible: boolean;
}

export interface ShapeDraftConfig {
  kind: ShapeKind;
  fillEnabled: boolean;
  fillHex: string;
  strokeEnabled: boolean;
  strokeHex: string;
  strokeWidth: number;
  cornerRadius: number;
}

export interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ArtboardFrame {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export type InspectionBackdrop = "checker" | "white" | "black" | "garment";

export interface ViewportState {
  zoom: number;
  panX: number;
  panY: number;
  cursorDocX: number | null;
  cursorDocY: number | null;
}

export interface TileTelemetryUpdate {
  workerMs: number;
  hostMs: number;
  uploadMs: number;
  bytes: number;
  cachedTiles: number;
  totalTilesFetched: number;
  activeScale: number;
}

export interface DraftPathPoint {
  x: number;
  y: number;
  handleInX?: number;
  handleInY?: number;
  handleOutX?: number;
  handleOutY?: number;
}

export interface ViewportSnapshot {
  zoom: number;
  panX: number;
  panY: number;
  viewRotationDeg: number;
  viewMirroredX: boolean;
}

export interface CanvasCallbacks {
  onViewportChange: (vp: ViewportState) => void;
  onTileMetrics: (metrics: TileTelemetryUpdate) => void;
  onFrameInterval: (ms: number) => void;
  onInvalidated: (dirtyRects: number, invalidatedTiles: number) => void;
  onStrokeBegin: (
    coord: PaintCoord,
    opts?: {
      altInverted?: boolean;
      brushSize?: number;
      colorHex?: string;
      paintTool?: ActiveTool;
      cloneSource?: { x: number; y: number } | null;
      cloneAligned?: boolean;
    }
  ) => Promise<boolean>;
  onStrokeAppend: (points: PaintCoord[]) => Promise<void>;
  onStrokeCommit: (recordedPoints?: PaintCoord[]) => Promise<void>;
  onStrokeCancel: () => Promise<void>;
  onMoveCommit: (dx: number, dy: number, targetLayerId?: string) => Promise<void>;
  onDuplicateMoveCommit?: (dx: number, dy: number, targetLayerId?: string) => Promise<void>;
  onBlockedLockedLayer?: (layerName: string, layerId?: string) => void;
  onSelectLayerByHit?: (
    layerId: string,
    modifiers?: { shift?: boolean; toggle?: boolean; preserveMultiIfSelected?: boolean }
  ) => void;
  onClearLayerSelection?: () => void;
  onDoubleClickLayer?: (layerId: string) => void;
  onResizeLayerCommit?: (
    layerId: string,
    scaleX: number,
    scaleY: number,
    dx: number,
    dy: number
  ) => Promise<void>;
  onRotateLayerCommit?: (layerId: string, angleDeg: number) => Promise<void>;
  onPickLayerAt?: (docX: number, docY: number) => Promise<string | null>;
  onGuidedSelect?: (tool: GuidedTool, points: Array<{x: number; y: number}>, mode: SelectionMode) => void;
  onLassoSelect?: (
    points: Array<{ x: number; y: number }>,
    mode?: SelectionMode
  ) => Promise<void>;
  onEllipseSelect?: (
    x: number,
    y: number,
    w: number,
    h: number,
    mode?: SelectionMode
  ) => Promise<void>;
  onBucketFill?: (x: number, y: number) => Promise<void>;
  onGradientCommit?: (
    startX: number,
    startY: number,
    endX: number,
    endY: number
  ) => Promise<void>;
  onMoveSelectionCommit?: (
    dx: number,
    dy: number,
    outlineOnly: boolean
  ) => Promise<void>;
  onShapeCommit?: (spec: {
    kind: ShapeKind;
    x: number;
    y: number;
    width: number;
    height: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  }) => Promise<void>;
  onContextMenu?: (info: {
    clientX: number;
    clientY: number;
    docX: number;
    docY: number;
    hitLayerId: string | null;
    keyboard?:boolean;
  }) => void;
  onRectSelect: (
    x: number,
    y: number,
    w: number,
    h: number,
    mode?: SelectionMode
  ) => Promise<void>;
  onWandSelect: (x: number, y: number, mode?: SelectionMode) => Promise<void>;
  onClearSelection?: () => Promise<void>;
  onPlaceText: (x: number, y: number) => Promise<void>;
  onSampleColor: (
    x: number,
    y: number,
    opts?: { background?: boolean; previewOnly?: boolean }
  ) => Promise<string | void>;
  onCropRectChange: (rect: CropRect | null) => void;
  onCommitCrop?: () => void;
  onSetCloneSource: (pt: { x: number; y: number }) => void;
  onAddPathPoint: (pt: DraftPathPoint) => void;
  onUpdateLastPathPoint?: (pt: DraftPathPoint) => void;
  onClosePath?: () => void;
  onDirectHandleMove?: (kind: "shadow" | "focus", docX: number, docY: number) => void;
  onOpenRadialPalette?: (clientX: number, clientY: number) => void;
  onBrushScrubChange?: (size: number, hardness: number) => void;
}

interface CachedTile {
  key: string;
  incarnation: number;
  scale: number;
  tx: number;
  ty: number;
  width: number;
  height: number;
  texture: WebGLTexture;
  pixels?: Uint8Array;
  generation: number;
  dirty: boolean;
  lastUsed: number;
}

const TILE_SIZE = 256;
const MAX_CACHED_TILES = 384;

/**
 * Computes a dynamic LRU tile ceiling large enough to hold the entire visible viewport
 * (including 4K/5K HiDPI displays and rotated views) with >= 2.5x headroom so panning
 * never evicts currently visible tiles.
 */
export function computeTileCacheLimit(
  cssWidth: number,
  cssHeight: number,
  dpr = 1
): number {
  const scale = Math.max(1, Math.min(3, Number.isFinite(dpr) ? dpr : 1));
  const effW = Math.max(256, (Number.isFinite(cssWidth) ? cssWidth : 1024) * scale);
  const effH = Math.max(256, (Number.isFinite(cssHeight) ? cssHeight : 768) * scale);
  const cols = Math.ceil(effW / TILE_SIZE) + 4;
  const rows = Math.ceil(effH / TILE_SIZE) + 4;
  return Math.min(2048, Math.max(MAX_CACHED_TILES, Math.ceil(cols * rows * 2.5)));
}
const MAX_IN_FLIGHT = 2;
const MAX_LASSO_POINTS = 3900;

function decimatePolygonPoints(
  pts: Array<{ x: number; y: number }>,
  maxPts = MAX_LASSO_POINTS
): Array<{ x: number; y: number }> {
  const deduped: Array<{ x: number; y: number }> = [];
  for (const p of pts) {
    const rx = Math.round(p.x);
    const ry = Math.round(p.y);
    const prev = deduped[deduped.length - 1];
    if (!prev || prev.x !== rx || prev.y !== ry) {
      deduped.push({ x: rx, y: ry });
    }
  }
  if (deduped.length <= maxPts) return deduped;
  const out: Array<{ x: number; y: number }> = [];
  const step = (deduped.length - 1) / (maxPts - 1);
  for (let i = 0; i < maxPts; i++) {
    const idx = Math.min(deduped.length - 1, Math.round(i * step));
    out.push(deduped[idx]);
  }
  return out;
}

const QUAD_VERT = `#version 300 es
precision highp float;
layout(location = 0) in vec2 a_pos;
uniform vec4 u_rect;
uniform vec2 u_viewport;
uniform vec2 u_viewCenter;
uniform vec2 u_viewCosSin;
uniform float u_viewMirrorX;
out vec2 v_uv;
void main() {
  vec2 px = u_rect.xy + a_pos * u_rect.zw;
  vec2 rel = px - u_viewCenter;
  vec2 rot = vec2(
    rel.x * u_viewCosSin.x - rel.y * u_viewCosSin.y,
    rel.x * u_viewCosSin.y + rel.y * u_viewCosSin.x
  );
  rot.x *= u_viewMirrorX;
  vec2 finalPx = rot + u_viewCenter;
  vec2 ndc = (finalPx / u_viewport) * 2.0 - 1.0;
  ndc.y = -ndc.y;
  gl_Position = vec4(ndc, 0.0, 1.0);
  v_uv = a_pos;
}
`;

const CHECKER_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform vec2 u_docSize;
uniform float u_zoom;
uniform int u_backdropMode;
uniform vec3 u_backdropColor;
out vec4 outColor;
void main() {
  if (u_backdropMode == 1) {
    outColor = vec4(u_backdropColor, 1.0);
    return;
  }
  vec2 screenPx = v_uv * u_docSize * u_zoom;
  vec2 cell = floor(screenPx / 10.0);
  float odd = mod(cell.x + cell.y, 2.0);
  vec3 c0 = vec3(0.26, 0.27, 0.29);
  vec3 c1 = vec3(0.35, 0.36, 0.39);
  outColor = vec4(mix(c0, c1, odd), 1.0);
}
`;

const TILE_FRAG = `#version 300 es
precision highp float;
in vec2 v_uv;
uniform sampler2D u_tex;
uniform vec2 u_texScale;
uniform int u_clipping;
uniform float u_exposureEv;
uniform int u_gamutWarn;
out vec4 outColor;

vec3 srgbToLinear(vec3 s) {
  return pow(max(s, vec3(0.0)), vec3(2.2));
}
vec3 linearToSrgb(vec3 l) {
  return pow(clamp(l, vec3(0.0), vec3(1.0)), vec3(1.0 / 2.2));
}

bool isOutOfCmykGamut(vec3 rgb) {
  float mx = max(rgb.r, max(rgb.g, rgb.b));
  float mn = min(rgb.r, min(rgb.g, rgb.b));
  float ch = mx - mn;
  if (ch < 0.42) return false;
  // CMYK inks struggle hardest with luminous greens, electric blues, cyans, and pure neon magentas.
  bool neonGreen = rgb.g > 0.72 && (rgb.g - max(rgb.r, rgb.b)) > 0.32;
  bool electricBlue = rgb.b > 0.76 && (rgb.b - max(rgb.r, rgb.g)) > 0.34;
  bool brightCyan = rgb.g > 0.75 && rgb.b > 0.75 && rgb.r < 0.25;
  bool neonMagenta = rgb.r > 0.78 && rgb.b > 0.68 && rgb.g < 0.22;
  bool hyperSat = ch > 0.78 && mx > 0.86;
  return neonGreen || electricBlue || brightCyan || neonMagenta || hyperSat;
}

void main() {
  vec4 c = texture(u_tex, v_uv * u_texScale);
  if (abs(u_exposureEv) > 0.001 && c.a > 0.001) {
    vec3 lin = srgbToLinear(c.rgb) * exp2(u_exposureEv);
    c.rgb = linearToSrgb(lin);
  }
  if (u_gamutWarn == 1 && c.a > 0.05 && isOutOfCmykGamut(c.rgb)) {
    vec2 cell = floor(gl_FragCoord.xy / 4.0);
    float stripe = mod(cell.x + cell.y, 2.0);
    vec3 warnCol = mix(vec3(0.54, 0.56, 0.60), vec3(0.95, 0.24, 0.62), stripe);
    c = vec4(mix(c.rgb, warnCol, 0.72), c.a);
  }
  if (u_clipping == 1 && c.a > 0.05) {
    float hi = max(c.r, max(c.g, c.b));
    float lo = min(c.r, min(c.g, c.b));
    if (hi >= 0.992) {
      c = vec4(mix(c.rgb, vec3(1.0, 0.22, 0.20), 0.78), c.a);
    } else if (lo <= 0.008) {
      c = vec4(mix(c.rgb, vec3(0.18, 0.48, 1.0), 0.78), c.a);
    }
  }
  outColor = c;
}
`;

function compileShader(
  gl: WebGL2RenderingContext,
  type: number,
  source: string
): WebGLShader {
  const shader = gl.createShader(type);
  if (!shader) throw new Error("Failed to create WebGL shader");
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    const info = gl.getShaderInfoLog(shader) ?? "unknown shader error";
    gl.deleteShader(shader);
    throw new Error(`WebGL shader error: ${info}`);
  }
  return shader;
}

function linkProgram(
  gl: WebGL2RenderingContext,
  vertSrc: string,
  fragSrc: string
): WebGLProgram {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vertSrc);
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fragSrc);
  const prog = gl.createProgram();
  if (!prog) throw new Error("Failed to create WebGL program");
  gl.attachShader(prog, vs);
  gl.attachShader(prog, fs);
  gl.linkProgram(prog);
  gl.deleteShader(vs);
  gl.deleteShader(fs);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
    const info = gl.getProgramInfoLog(prog) ?? "unknown link error";
    gl.deleteProgram(prog);
    throw new Error(`WebGL link error: ${info}`);
  }
  return prog;
}

export function formatTileKey(
  incarnation: number,
  scale: number,
  tx: number,
  ty: number
): string {
  // 4 decimal places is exact for every power-of-two tier (1, 0.5, 0.25, 0.125, 0.0625).
  return `${incarnation}:${scale.toFixed(4)}:${tx}:${ty}`;
}

export function tileIntersectsDirtyRegions(
  scale: number,
  tx: number,
  ty: number,
  regions: DirtyRect[]
): boolean {
  const tileDocX0 = (tx * TILE_SIZE) / scale;
  const tileDocY0 = (ty * TILE_SIZE) / scale;
  const tileDocX1 = ((tx + 1) * TILE_SIZE) / scale;
  const tileDocY1 = ((ty + 1) * TILE_SIZE) / scale;
  for (const r of regions) {
    if (
      r.x < tileDocX1 &&
      r.x + r.width > tileDocX0 &&
      r.y < tileDocY1 &&
      r.y + r.height > tileDocY0
    ) {
      return true;
    }
  }
  return false;
}

function chooseScaleTier(zoom: number): number {
  if (zoom >= 0.65) return 1.0;
  if (zoom >= 0.35) return 0.5;
  if (zoom >= 0.18) return 0.25;
  if (zoom >= 0.09) return 0.125;
  return 0.0625;
}

export class TileCanvasController {
  private container: HTMLElement;
  private glCanvas: HTMLCanvasElement;
  private overlayCanvas: HTMLCanvasElement;
  private gl: WebGL2RenderingContext;
  private overlayCtx: CanvasRenderingContext2D;
  private callbacks: CanvasCallbacks;

  private checkerProg: WebGLProgram;
  private tileProg: WebGLProgram;
  private quadVao: WebGLVertexArrayObject;
  private quadVbo: WebGLBuffer;

  private doc: DocumentSnapshot | null = null;
  private activeLayerBounds: {
    x: number;
    y: number;
    width: number;
    height: number;
  } | null = null;
  private activeLayerId: string | null = null;
  private activeLayerResizable = false;
  private layerBoxes: CanvasLayerBox[] = [];
  private hoveredLayer: CanvasLayerBox | null = null;
  private moveTargetMode: MoveTargetMode = "auto";
  private agentMode = false;

  private shapeConfig: ShapeDraftConfig = {
    kind: "rounded-rect",
    fillEnabled: true,
    fillHex: "#5ea3ff",
    strokeEnabled: false,
    strokeHex: "#ffffff",
    strokeWidth: 4,
    cornerRadius: 18,
  };
  private isDrawingShape = false;
  private shapePointerId: number | null = null;
  private shapeStartDocX = 0;
  private shapeStartDocY = 0;
  private shapeCurDocX = 0;
  private shapeCurDocY = 0;
  private shapeConstrained = false;
  private shapeFromCenter = false;
  private dragLastDocX = 0;
  private dragLastDocY = 0;

  private isResizingLayer = false;
  private resizePointerId: number | null = null;
  private resizeHandle: "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null = null;
  private resizeOriginBounds: { x: number; y: number; width: number; height: number } | null = null;
  private resizePreviewBounds: { x: number; y: number; width: number; height: number } | null = null;
  private resizeStartDocX = 0;
  private resizeStartDocY = 0;

  private isRotatingLayer = false;
  private rotatePointerId: number | null = null;
  private rotateStartAngle = 0;
  private rotateDeltaDeg = 0;
  private hoveredRotateCorner = false;
  private moveDownModifiers: { shift?: boolean; toggle?: boolean } = {};

  private isLassoSelecting = false;
  private lassoPointerId: number | null = null;
  private selectionGuide: SelectionGuide | null = null;
  private edgeSize = 36;
  private snapRadius = 12;
  private highlightedObject?: { id: number; canvas: HTMLCanvasElement };
  private lassoPoints: Array<{ x: number; y: number }> = [];
  private polyLassoPoints: Array<{ x: number; y: number }> = [];
  private polyLassoCursor: { x: number; y: number } | null = null;
  private selectionMode: SelectionMode = "replace";
  private activeSelectionOp: SelectionMode = "replace";
  private isEllipseSelect = false;
  private isDraggingGradient = false;
  private gradientPointerId: number | null = null;
  private gradientStart: { x: number; y: number } | null = null;
  private gradientEnd: { x: number; y: number } | null = null;
  private showRulers = false;
  private showEdges = true;
  public marquee: Parameters<typeof computeMarqueeBox>[6];
  public onGuidesChanged?: (lines:{axis:"h"|"v";pos:number}[])=>void;
  public onPin?: (x:number,y:number)=>void;
  public overlays = {visible:true,locked:false,grid:false,spacing:32,pixels:false,
    snapGuides:true,snapGrid:false,snapLayers:true,snapCanvas:true};
  public pins: {x:number;y:number}[]=[];
  public syncGuides(lines:{axis:"h"|"v";pos:number}[]) {
    if(!this.draggingGuideId) this.guides=lines.map((g,i)=>({...g,id:"saved-"+i}));
    this.scheduleDraw();
  }
  public getVisibleCorners(){
    const {left,right,top,bottom}=this.viewportInsets;
    return [[left,top],[this.cssWidth-right,top],[this.cssWidth-right,this.cssHeight-bottom],[left,this.cssHeight-bottom]]
      .map(([x,y])=>this.cssToDoc(x,y));
  }
  public focusPoint(x:number,y:number,zoom=this.zoom){
    const {left,right,top,bottom}=this.viewportInsets;
    const offset=this.screenDeltaToViewDelta((left-right)/2,(top-bottom)/2);
    this.zoom=clampZoom(zoom);
    this.panX=this.cssWidth/2-x*this.zoom+offset.dx;
    this.panY=this.cssHeight/2-y*this.zoom+offset.dy;
    this.emitViewport();this.requestVisibleTiles();this.scheduleDraw();
  }
  public fitRegion(b:{x:number;y:number;width:number;height:number}) {
    const {left,right,top,bottom}=this.viewportInsets;
    const theta=this.viewRotationDeg*Math.PI/180;
    const cos=Math.abs(Math.cos(theta)),sin=Math.abs(Math.sin(theta));
    this.focusPoint(b.x+b.width/2,b.y+b.height/2,Math.min(
      Math.max(16,this.cssWidth-left-right-48)/Math.max(1,b.width*cos+b.height*sin),
      Math.max(16,this.cssHeight-top-bottom-48)/Math.max(1,b.height*cos+b.width*sin)));
  }
  public setShowEdges(show: boolean) {
    this.showEdges = show;
    this.scheduleDraw();
  }
  private showLayerBoundary = false;
  private showClippingOverlay = false;
  private hdrExposureEv = 0;
  private showGamutWarning = false;
  private snapBadges: Array<{ x1: number; y1: number; x2: number; y2: number; px: number }> = [];
  private viewRotationDeg = 0;
  private viewMirroredX = false;
  private stabilizer = 0;
  private stabX = 0;
  private stabY = 0;
  private pressureCurve: "soft" | "linear" | "firm" = "linear";
  private symmetryMode: "off" | "vertical" | "horizontal" | "quad" | "radial-6" | "radial-8" | "radial-12" = "off";
  private wrapAroundMode = false;
  private recordedStrokePoints: PaintCoord[] = [];
  private artboards: ArtboardFrame[] = [];
  private altMeasureHeld = false;
  private shiftHeld = false;
  private zoomMode: ZoomToolMode = "in";
  private isZoomPressing = false;
  private zoomPointerId: number | null = null;
  private zoomStartClientX = 0;
  private zoomAnchorCssX = 0;
  private zoomAnchorCssY = 0;
  private zoomStartScale = 1.0;
  private zoomOriginPanX = 0;
  private zoomOriginPanY = 0;
  private zoomStartDocX = 0;
  private zoomStartDocY = 0;
  private zoomScrubbed = false;
  private zoomDownAlt = false;
  private zoomDownExplicitMode: ZoomToolMode | null = null;
  private tempZoomMode: ZoomToolMode | null = null;
  private moveDuplicateMode = false;
  private movePickGen = 0;
  private movePickPromise: Promise<string | null> | null = null;
  private movePickBlockedLocked = false;
  private lastHoverSplitDivider = false;
  private lastHoverSelectionInterior = false;
  private lastHoverMoveLayer: boolean | undefined = undefined;
  private lastHoverTransformHandle: "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | null = null;
  private lastHoverCropHandle: "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null = null;
  private lastHoverGuideAxis: "h" | "v" | null = null;
  private lastHoverRulerAxis: "h" | "v" | null = null;
  private lastHoverDirectHandle = false;
  private lastCloseLoopReady = false;
  private paintBlocked = false;
  private capsLockPrecision = false;
  private brushHardness = 0.72;
  private hardnessHudUntil = 0;
  private hardnessHudTimer: number | null = null;
  private isScrubbingBrush = false;
  private brushScrubPointerId: number | null = null;
  private brushScrubStartClientX = 0;
  private brushScrubStartClientY = 0;
  private brushScrubOriginSize = 24;
  private brushScrubOriginHardness = 0.72;
  private brushScrubAnchorDocX = 0;
  private brushScrubAnchorDocY = 0;
  private isSamplingColor = false;
  private samplePointerId: number | null = null;
  private sampleBackground = false;
  private samplePrevColor = "#ffffff";
  private sampleLiveColor: string | null = null;
  private sampleThrottleTs = 0;
  private isDraggingPenHandle = false;
  private penPointerId: number | null = null;
  private penAnchorDoc: { x: number; y: number } | null = null;
  private penBrokeCusp = false;
  private cloneAligned = true;
  private cloneStrokeStartDoc: { x: number; y: number } | null = null;
  private cloneAlignedOffset: { x: number; y: number } | null = null;
  private lastPaintDoc: { x: number; y: number; layerId: string | null; tool: ActiveTool } | null = null;
  private activeStrokeTool: ActiveTool | null = null;
  private paintAxisStartDoc: { x: number; y: number } | null = null;
  private paintAxisLocked: "x" | "y" | null = null;
  private lastStabTimeMs = 0;
  private paintCommitting = false;
  private wrapStrokeOffsetX = 0;
  private wrapStrokeOffsetY = 0;
  private queuedStrokes: Array<{
    pointerId: number;
    tool: ActiveTool;
    colorHex: string;
    cloneSource: { x: number; y: number } | null;
    cloneAligned: boolean;
    startCoord: PaintCoord;
    altInverted: boolean;
    brushSize: number;
    points: PaintCoord[];
    finished: boolean;
    axisStart: { x: number; y: number };
    axisLocked: "x" | "y" | null;
    lastTimeMs: number;
    stabX: number;
    stabY: number;
    wrapOffsetX: number;
    wrapOffsetY: number;
  }> = [];
  private cropPendingCreateOrigin: CropRect | null = null;
  private cropCreateDragged = false;
  private glContextLost = false;
  private directHandle: {
    kind: "shadow" | "focus";
    originX: number;
    originY: number;
    x: number;
    y: number;
    label: string;
  } | null = null;
  private draggingDirectHandle = false;
  private directHandlePointerId: number | null = null;
  private guides: Array<{ id: string; axis: "h" | "v"; pos: number }> = [];
  private draggingGuideId: string | null = null;
  private draggingGuideAxis: "h" | "v" | null = null;
  private guidePointerId: number | null = null;

  private splitCompareActive = false;
  private splitRatio = 0.5;
  private isDraggingSplit = false;
  private splitPointerId: number | null = null;
  private beforeTiles = new Map<string, CachedTile>();

  private isMovingSelection = false;
  private moveSelectionOutlineOnly = false;
  private moveSelectionPointerId: number | null = null;
  private moveSelectionStartDocX = 0;
  private moveSelectionStartDocY = 0;
  private moveSelectionDeltaX = 0;
  private moveSelectionDeltaY = 0;

  private tool: ActiveTool = "move";
  private backdrop: InspectionBackdrop = "checker";
  private garmentHex = "#2d4a3e";
  private brushSize = 24;
  private spaceHeld = false;
  private selectionRect: { x: number; y: number; width: number; height: number } | null = null;
  private selectionContours: number[][] | null = null;
  private selectionShape:
    | { kind: "rect" }
    | { kind: "ellipse"; x: number; y: number; width: number; height: number }
    | { kind: "polygon"; points: Array<{ x: number; y: number }> }
    | null = null;
  private antsOffset = 0;
  private antsTimer: number | null = null;
  private isRectSelecting = false;
  private rectSelectPointerId: number | null = null;
  private rectStartDocX = 0;
  private rectStartDocY = 0;
  private rectCurDocX = 0;
  private rectCurDocY = 0;
  private rectAllowShiftConstrain = true;
  private rectAllowAltCenter = true;
  private rectConstrained = false;
  private rectFromCenter = false;

  private isCropping = false;
  private cropPointerId: number | null = null;
  private cropStartDocX = 0;
  private cropStartDocY = 0;
  private cropMode: "create" | "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" = "create";
  private cropOriginRect: CropRect | null = null;
  private cropAspect: number | null = null;
  private cropRect: CropRect | null = null;
  private snapGuideX: number | null = null;
  private snapGuideY: number | null = null;
  private cloneSource: { x: number; y: number } | null = null;
  private draftPathPoints: DraftPathPoint[] = [];

  private zoom = 1.0;
  private panX = 0;
  private panY = 0;
  private dpr = window.devicePixelRatio || 1;
  private cssWidth = 800;
  private cssHeight = 600;
  private cursorDocX: number | null = null;
  private cursorDocY: number | null = null;

  private tiles = new Map<string, CachedTile>();
  private inFlightJobs = new Map<
    string,
    { generation: number; incarnation: number; scale: number; tx: number; ty: number }
  >();
  private pendingQueue: Array<{
    key: string;
    incarnation: number;
    scale: number;
    tx: number;
    ty: number;
    generation: number;
    distSq: number;
  }> = [];
  private docGeneration = 0;
  private staleInFlightKeys = new Set<string>();
  private totalTilesFetched = 0;
  private lruTick = 0;

  private isPanning = false;
  private panPointerId: number | null = null;
  private panStartX = 0;
  private panStartY = 0;
  private panOriginX = 0;
  private panOriginY = 0;

  private isMoving = false;
  private movePointerId: number | null = null;
  private moveStartDocX = 0;
  private moveStartDocY = 0;
  private moveDeltaX = 0;
  private moveDeltaY = 0;

  private isPainting = false;
  private paintStarting = false;
  private paintBeginPromise: Promise<boolean> | null = null;
  private paintFlushPromise: Promise<void> | null = null;
  private paintPointerId: number | null = null;
  private pendingPaintPoints: PaintCoord[] = [];
  private provisionalStroke: Array<{ x: number; y: number }> = [];

  private rafId: number | null = null;
  private lastRenderTs = 0;
  private needsDraw = true;
  private destroyed = false;
  private resizeObserver: ResizeObserver;

  constructor(
    container: HTMLElement,
    glCanvas: HTMLCanvasElement,
    overlayCanvas: HTMLCanvasElement,
    callbacks: CanvasCallbacks
  ) {
    this.container = container;
    this.glCanvas = glCanvas;
    this.overlayCanvas = overlayCanvas;
    this.callbacks = callbacks;

    // Critical cross-platform stability: NEVER use `desynchronized: true` or
    // `preserveDrawingBuffer: false` on a demand-rendered WebGL2 viewport sitting
    // underneath floating DOM/glass GUI chrome. `desynchronized: true` causes
    // severe black-screen blinking on Windows (WebView2/DirectComposition), Linux
    // (WebKitGTK/Wayland), and some macOS GPUs whenever the mouse hovers over GUI
    // overlays, and `preserveDrawingBuffer: false` clears the swapchain to solid
    // black when the compositor repaints without a fresh WebGL draw call.
    const gl = glCanvas.getContext("webgl2", {
      alpha: false,
      depth: true,
      antialias: false,
      desynchronized: false,
      premultipliedAlpha: false,
      preserveDrawingBuffer: true,
    });
    if (!gl) {
      throw new Error("WebGL2 is unavailable in this WebView");
    }
    this.gl = gl;

    const ctx2d = overlayCanvas.getContext("2d");
    if (!ctx2d) {
      throw new Error("2D overlay canvas unavailable");
    }
    this.overlayCtx = ctx2d;

    const glRes = this.initWebGLResources();
    this.checkerProg = glRes.checkerProg;
    this.tileProg = glRes.tileProg;
    this.quadVao = glRes.quadVao;
    this.quadVbo = glRes.quadVbo;

    this.bindEvents();
    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
    this.handleResize();
    this.scheduleDraw();
  }

  private initWebGLResources(): {
    checkerProg: WebGLProgram;
    tileProg: WebGLProgram;
    quadVao: WebGLVertexArrayObject;
    quadVbo: WebGLBuffer;
  } {
    const gl = this.gl;
    const checkerProg = linkProgram(gl, QUAD_VERT, CHECKER_FRAG);
    const tileProg = linkProgram(gl, QUAD_VERT, TILE_FRAG);

    const vao = gl.createVertexArray();
    const vbo = gl.createBuffer();
    if (!vao || !vbo) throw new Error("Failed to allocate WebGL quad");

    gl.bindVertexArray(vao);
    gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
    gl.bufferData(
      gl.ARRAY_BUFFER,
      new Float32Array([0, 0, 1, 0, 0, 1, 0, 1, 1, 0, 1, 1]),
      gl.STATIC_DRAW
    );
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.bindVertexArray(null);
    return { checkerProg, tileProg, quadVao: vao, quadVbo: vbo };
  }

  private onContextLost = (ev: Event): void => {
    ev.preventDefault();
    this.glContextLost = true;
  };

  private onContextRestored = (): void => {
    this.glContextLost = false;
    try {
      const glRes = this.initWebGLResources();
      this.checkerProg = glRes.checkerProg;
      this.tileProg = glRes.tileProg;
      this.quadVao = glRes.quadVao;
      this.quadVbo = glRes.quadVbo;
      // Re-upload any tiles still buffered in CPU RAM; mark others dirty.
      const gl = this.gl;
      for (const entry of this.tiles.values()) {
        const tex = gl.createTexture();
        if (!tex) continue;
        entry.texture = tex;
        if (entry.pixels) {
          gl.bindTexture(gl.TEXTURE_2D, tex);
          gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
          gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
          gl.texImage2D(
            gl.TEXTURE_2D,
            0,
            gl.RGBA,
            entry.width,
            entry.height,
            0,
            gl.RGBA,
            gl.UNSIGNED_BYTE,
            entry.pixels
          );
          gl.bindTexture(gl.TEXTURE_2D, null);
        } else {
          entry.dirty = true;
        }
      }
      this.beforeTiles.clear();
      this.requestVisibleTiles();
      this.drawWebGL();
      this.drawOverlay();
    } catch {
      // ignore
    }
  };

  private onWindowVisibilityOrFocus = (): void => {
    if (!this.destroyed && !this.glContextLost && !document.hidden) {
      this.scheduleDraw();
    }
  };

  private bindEvents(): void {
    window.addEventListener("focus", this.onWindowVisibilityOrFocus);
    document.addEventListener("visibilitychange", this.onWindowVisibilityOrFocus);
    this.glCanvas.addEventListener("webglcontextlost", this.onContextLost);
    this.glCanvas.addEventListener("webglcontextrestored", this.onContextRestored);
    this.glCanvas.addEventListener("pointerdown", this.onPointerDown);
    this.glCanvas.addEventListener("pointermove", this.onPointerMove);
    this.glCanvas.addEventListener("pointerup", this.onPointerUp);
    this.glCanvas.addEventListener("pointercancel", this.onPointerCancel);
    this.glCanvas.addEventListener("lostpointercapture", this.onLostPointerCapture);
    this.glCanvas.addEventListener("pointerleave", this.onPointerLeave);
    this.glCanvas.addEventListener("wheel", this.onWheel, { passive: false });
    this.glCanvas.addEventListener("dblclick", this.onDoubleClick);
    this.glCanvas.addEventListener("contextmenu", this.onContextMenu);
  }

  public destroy(): void {
    this.destroyed = true;
    if (this.antsTimer !== null) {
      window.clearInterval(this.antsTimer);
      this.antsTimer = null;
    }
    if (this.hardnessHudTimer !== null) {
      window.clearTimeout(this.hardnessHudTimer);
      this.hardnessHudTimer = null;
    }
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    this.resizeObserver.disconnect();
    window.removeEventListener("focus", this.onWindowVisibilityOrFocus);
    document.removeEventListener("visibilitychange", this.onWindowVisibilityOrFocus);
    this.glCanvas.removeEventListener("webglcontextlost", this.onContextLost);
    this.glCanvas.removeEventListener("webglcontextrestored", this.onContextRestored);
    this.glCanvas.removeEventListener("pointerdown", this.onPointerDown);
    this.glCanvas.removeEventListener("pointermove", this.onPointerMove);
    this.glCanvas.removeEventListener("pointerup", this.onPointerUp);
    this.glCanvas.removeEventListener("pointercancel", this.onPointerCancel);
    this.glCanvas.removeEventListener(
      "lostpointercapture",
      this.onLostPointerCapture
    );
    this.glCanvas.removeEventListener("pointerleave", this.onPointerLeave);
    this.glCanvas.removeEventListener("wheel", this.onWheel);
    this.glCanvas.removeEventListener("dblclick", this.onDoubleClick);
    this.glCanvas.removeEventListener("contextmenu", this.onContextMenu);
    this.clearAllTiles();
    this.gl.deleteBuffer(this.quadVbo);
    this.gl.deleteVertexArray(this.quadVao);
    this.gl.deleteProgram(this.checkerProg);
    this.gl.deleteProgram(this.tileProg);
  }

  public isGestureActive(): boolean {
    return (
      this.isPanning ||
      this.isMoving ||
      this.isResizingLayer ||
      this.isRotatingLayer ||
      this.isMovingSelection ||
      this.isRectSelecting ||
      this.isLassoSelecting ||
      this.isDrawingShape ||
      this.isDraggingGradient ||
      this.isCropping ||
      this.isZoomPressing ||
      this.isDraggingSplit ||
      this.draggingDirectHandle ||
      this.draggingGuideId !== null ||
      this.isPainting ||
      this.paintStarting ||
      this.paintCommitting ||
      this.queuedStrokes.length > 0 ||
      this.isScrubbingBrush ||
      this.isSamplingColor ||
      this.isDraggingPenHandle
    );
  }

  public hasActivePaintInteraction(): boolean {
    return (
      this.isPainting ||
      this.paintStarting ||
      this.paintCommitting ||
      this.queuedStrokes.length > 0
    );
  }

  public setTool(tool: ActiveTool): void {
    const prevTool = this.tool;
    if (prevTool !== tool) {
      // Cancel any in-flight drag or UNFINISHED stroke on tool switch, while letting
      // already-completed (released) queued strokes finish committing with their original tool & color!
      this.cancelActiveGesture();
      const keptCompleted: typeof this.queuedStrokes = [];
      for (const q of this.queuedStrokes) {
        if (q.finished) {
          keptCompleted.push(q);
        } else {
          this.releaseCaptureSafe(q.pointerId);
        }
      }
      this.queuedStrokes = keptCompleted;
      if ((this.isPainting || this.paintStarting) && this.paintPointerId !== null) {
        void this.cancelActiveStroke(false);
      }
      if (prevTool === "poly-lasso" && this.polyLassoPoints.length > 0) {
        this.polyLassoPoints = [];
        this.polyLassoCursor = null;
        this.syncAntsTimer();
      }
      if (prevTool === "crop" && this.cropRect) {
        this.cropRect = null;
        this.callbacks.onCropRectChange(null);
      }
    }
    this.tool = tool;
    // Entering Crop tool with a loaded document shows initial full-canvas L-bracket frame (Photoshop parity)
    if (tool === "crop" && !this.cropRect && this.doc) {
      this.cropRect = {
        x: 0,
        y: 0,
        width: this.doc.width,
        height: this.doc.height,
      };
      this.callbacks.onCropRectChange(this.cropRect);
    }
    this.lastHoverSplitDivider = false;
    this.lastHoverSelectionInterior = false;
    this.lastHoverMoveLayer = undefined;
    this.lastHoverTransformHandle = null;
    this.lastHoverCropHandle = null;
    this.lastHoverGuideAxis = null;
    this.lastHoverRulerAxis = null;
    this.lastHoverDirectHandle = false;
    this.lastCloseLoopReady = false;
    this.hoveredRotateCorner = false;
    this.updateCursorStyle();
    this.scheduleDraw();
  }

  public setBackdrop(mode: InspectionBackdrop, garmentHex?: string): void {
    this.backdrop = mode;
    if (garmentHex) this.garmentHex = garmentHex;
    this.scheduleDraw();
  }

  public setSelectionRect(
    rect: {
      x: number;
      y: number;
      width: number;
      height: number;
      contours?: number[][];
    } | null
  ): void {
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      this.selectionRect = null;
      this.selectionContours = null;
      this.selectionShape = null;
    } else {
      this.selectionRect = {
        x: rect.x,
        y: rect.y,
        width: rect.width,
        height: rect.height,
      };
      this.selectionContours =
        Array.isArray(rect.contours) && rect.contours.length > 0
          ? rect.contours
          : null;
      if (this.selectionContours) {
        this.selectionShape = null;
      } else if (this.selectionShape?.kind === "ellipse") {
        const sh = this.selectionShape;
        if (
          Math.abs(sh.x - rect.x) > 4 ||
          Math.abs(sh.y - rect.y) > 4 ||
          Math.abs(sh.width - rect.width) > 4 ||
          Math.abs(sh.height - rect.height) > 4
        ) {
          this.selectionShape = { kind: "rect" };
        }
      } else if (this.selectionShape?.kind === "polygon") {
        const pts = this.selectionShape.points;
        let minX = Infinity;
        let minY = Infinity;
        let maxX = -Infinity;
        let maxY = -Infinity;
        for (const p of pts) {
          if (p.x < minX) minX = p.x;
          if (p.y < minY) minY = p.y;
          if (p.x > maxX) maxX = p.x;
          if (p.y > maxY) maxY = p.y;
        }
        if (
          Math.abs(minX - rect.x) > 6 ||
          Math.abs(minY - rect.y) > 6 ||
          Math.abs(maxX - minX - rect.width) > 6 ||
          Math.abs(maxY - minY - rect.height) > 6
        ) {
          this.selectionShape = { kind: "rect" };
        }
      } else {
        this.selectionShape = { kind: "rect" };
      }
    }
    this.syncAntsTimer();
    this.scheduleDraw();
  }

  private syncAntsTimer(): void {
    const hasActiveSel =
      Boolean(this.selectionRect && this.selectionRect.width > 0 && this.selectionRect.height > 0);
    const hasDraftSel =
      this.isRectSelecting || this.isLassoSelecting || this.polyLassoPoints.length > 0;
    const needsAnts = !this.destroyed && !this.agentMode && (hasActiveSel || hasDraftSel);
    if (needsAnts && this.antsTimer === null) {
      this.antsTimer = window.setInterval(() => {
        if (this.destroyed || this.agentMode) return;
        this.antsOffset = (this.antsOffset + 1) % 8;
        this.scheduleDraw();
      }, 75);
    } else if (!needsAnts && this.antsTimer !== null) {
      window.clearInterval(this.antsTimer);
      this.antsTimer = null;
    }
  }

  private clearActiveSelection(): void {
    if (!this.selectionRect) return;
    this.selectionRect = null;
    this.selectionContours = null;
    this.selectionShape = null;
    this.syncAntsTimer();
    this.scheduleDraw();
    void this.callbacks.onClearSelection?.();
  }

  public setSelectionGuide(guide: SelectionGuide | null): void {
    this.selectionGuide = guide;
    this.highlightedObject = undefined;
    this.scheduleDraw();
  }

  public setSelectionBrush(size: number, snapRadius: number): void {
    this.edgeSize = size;
    this.snapRadius = Math.min(48, snapRadius);
    this.scheduleDraw();
  }

  public setBrushSize(size: number): void {
    this.brushSize = Math.max(1, size);
    this.scheduleDraw();
  }

  public setBrushHardness(hardness: number, showHud = false): void {
    this.brushHardness = Math.max(0, Math.min(1, hardness));
    if (showHud) {
      this.hardnessHudUntil = performance.now() + 750;
      if (this.hardnessHudTimer !== null) {
        window.clearTimeout(this.hardnessHudTimer);
      }
      this.hardnessHudTimer = window.setTimeout(() => {
        this.hardnessHudTimer = null;
        this.scheduleDraw();
      }, 780);
    }
    this.scheduleDraw();
  }

  public setPaintBlocked(blocked: boolean): void {
    if (this.paintBlocked === blocked) return;
    this.paintBlocked = blocked;
    this.updateCursorStyle();
    this.scheduleDraw();
  }

  public setCapsLockPrecision(enabled: boolean): void {
    if (this.capsLockPrecision === enabled) return;
    this.capsLockPrecision = enabled;
    this.updateCursorStyle();
    this.scheduleDraw();
  }

  public setTempZoomMode(mode: ZoomToolMode | null): void {
    if (this.tempZoomMode === mode) return;
    this.tempZoomMode = mode;
    this.updateCursorStyle();
  }

  public setCloneAligned(aligned: boolean): void {
    this.cloneAligned = aligned;
    if (!aligned) this.cloneAlignedOffset = null;
  }

  public setSamplePrevColor(hex: string): void {
    this.samplePrevColor = hex;
  }

  public getViewportSnapshot(): ViewportSnapshot {
    return {
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      viewRotationDeg: this.viewRotationDeg,
      viewMirroredX: this.viewMirroredX,
    };
  }

  public setViewportSnapshot(vp: ViewportSnapshot): void {
    this.zoom = Math.max(0.05, Math.min(16.0, vp.zoom || 1));
    this.panX = Number.isFinite(vp.panX) ? vp.panX : 0;
    this.panY = Number.isFinite(vp.panY) ? vp.panY : 0;
    this.viewRotationDeg = ((vp.viewRotationDeg % 360) + 540) % 360 - 180;
    this.viewMirroredX = Boolean(vp.viewMirroredX);
    this.emitViewport();
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public setSpaceHeld(held: boolean): void {
    if (this.spaceHeld === held) return;
    this.spaceHeld = held;
    this.updateCursorStyle();
  }

  public requestRedraw(): void {
    this.scheduleDraw();
  }

  public setActiveLayerBounds(
    bounds: { x: number; y: number; width: number; height: number } | null
  ): void {
    this.activeLayerBounds = bounds;
    this.scheduleDraw();
  }

  public setActiveLayerMeta(
    id: string | null,
    bounds: { x: number; y: number; width: number; height: number } | null,
    resizable: boolean
  ): void {
    this.activeLayerId = id;
    this.activeLayerBounds = bounds;
    this.activeLayerResizable = resizable;
    this.scheduleDraw();
  }

  public setLayerBoxes(boxes: CanvasLayerBox[]): void {
    this.layerBoxes = boxes;
    if (this.hoveredLayer) {
      this.hoveredLayer = boxes.find((b) => b.id === this.hoveredLayer?.id) ?? null;
    }
    this.scheduleDraw();
  }

  public setMoveTargetMode(mode: MoveTargetMode): void {
    this.moveTargetMode = mode;
    this.scheduleDraw();
  }

  public setSelectionMode(mode: SelectionMode): void {
    this.selectionMode = mode;
    this.updateCursorStyle();
  }

  public setZoomMode(mode: ZoomToolMode): void {
    if (this.zoomMode === mode) return;
    this.zoomMode = mode;
    this.updateCursorStyle();
  }

  public setShowLayerBoundary(enabled: boolean): void {
    if (this.showLayerBoundary === enabled) return;
    this.showLayerBoundary = enabled;
    this.scheduleDraw();
  }

  public setShowRulers(show: boolean): void {
    this.showRulers = show;
    this.scheduleDraw();
  }

  public setShowClippingOverlay(show: boolean): void {
    this.showClippingOverlay = show;
    this.scheduleDraw();
  }

  public setHdrExposureEv(ev: number): void {
    const clamped = Math.max(-4, Math.min(4, Number.isFinite(ev) ? ev : 0));
    if (Math.abs(this.hdrExposureEv - clamped) < 0.0001) return;
    this.hdrExposureEv = clamped;
    this.scheduleDraw();
  }

  public setGamutWarning(show: boolean): void {
    if (this.showGamutWarning === show) return;
    this.showGamutWarning = show;
    this.scheduleDraw();
  }

  public setViewTransform(rotationDeg: number, mirroredX: boolean): void {
    this.viewRotationDeg = ((rotationDeg % 360) + 540) % 360 - 180;
    this.viewMirroredX = mirroredX;
    // View rotation and mirror are applied cleanly inside the WebGL vertex shader
    // and overlay artwork transform — NEVER via CSS transform on <canvas>, so
    // hit-tests, rulers, split labels, tooltips, and tile culling remain exact.
    this.glCanvas.style.transform = "";
    this.overlayCanvas.style.transform = "";
    this.updateCursorStyle();
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public setPaintingEngine(opts: {
    stabilizer?: number;
    pressureCurve?: "soft" | "linear" | "firm";
    symmetryMode?: "off" | "vertical" | "horizontal" | "quad" | "radial-6" | "radial-8" | "radial-12";
    wrapAroundMode?: boolean;
  }): void {
    if (opts.stabilizer !== undefined) this.stabilizer = Math.max(0, Math.min(0.92, opts.stabilizer));
    if (opts.pressureCurve !== undefined) this.pressureCurve = opts.pressureCurve;
    if (opts.symmetryMode !== undefined) this.symmetryMode = opts.symmetryMode;
    if (opts.wrapAroundMode !== undefined && this.wrapAroundMode !== opts.wrapAroundMode) {
      this.wrapAroundMode = opts.wrapAroundMode;
      this.requestVisibleTiles();
    }
    this.scheduleDraw();
  }

  public setArtboards(frames: ArtboardFrame[]): void {
    this.artboards = frames;
    this.scheduleDraw();
  }

  public setAgentMode(enabled: boolean): void {
    this.agentMode = enabled;
    this.syncAntsTimer();
    this.scheduleDraw();
  }

  public setAltMeasureHeld(held: boolean): void {
    if (this.isPainting || this.paintStarting) return;
    if (this.altMeasureHeld === held) return;
    this.altMeasureHeld = held;
    if (this.isRectSelecting) {
      if (!held) this.rectAllowAltCenter = true;
      this.rectFromCenter = this.rectAllowAltCenter && held;
    }
    if (this.isDrawingShape) {
      this.shapeFromCenter = held;
    }
    if (this.isMoving && Boolean(this.callbacks.onDuplicateMoveCommit)) {
      this.moveDuplicateMode = held;
    }
    this.updateCursorStyle();
    this.scheduleDraw();
  }

  public setShiftHeld(held: boolean): void {
    if (this.shiftHeld === held) return;
    this.shiftHeld = held;
    if (this.isDrawingShape) {
      this.shapeConstrained = held;
    }
    if (this.isRectSelecting) {
      if (!held) this.rectAllowShiftConstrain = true;
      this.rectConstrained = this.rectAllowShiftConstrain && held;
    }
    this.updateCursorStyle();
    this.scheduleDraw();
  }

  public setDirectHandle(
    handle: {
      kind: "shadow" | "focus";
      originX: number;
      originY: number;
      x: number;
      y: number;
      label: string;
    } | null
  ): void {
    this.directHandle = handle;
    this.scheduleDraw();
  }

  private commitGuides(): void {
    const saved = this.doc?.guides ?? [];
    if (saved.length === this.guides.length &&
        saved.every(({ axis, pos }, i) => axis === this.guides[i].axis && pos === this.guides[i].pos)) {
      return;
    }
    this.onGuidesChanged?.(this.guides.map(({ axis, pos }) => ({ axis, pos })));
  }

  public addGuide(axis: "h" | "v", pos: number): void {
    this.guides.push({
      id: `g-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      axis,
      pos: Math.round(pos),
    });
    this.commitGuides();
    this.scheduleDraw();
  }

  public clearGuides(): void {
    this.guides = [];
    this.commitGuides();
    this.scheduleDraw();
  }

  public hasDraftPolyLasso(): boolean {
    return this.polyLassoPoints.length > 0;
  }

  public commitPolyLasso(): boolean {
    if (this.polyLassoPoints.length < 3) {
      this.polyLassoPoints = [];
      this.polyLassoCursor = null;
      this.syncAntsTimer();
      this.scheduleDraw();
      return false;
    }
    const pts = decimatePolygonPoints(this.polyLassoPoints);
    const mode = this.activeSelectionOp;
    this.polyLassoPoints = [];
    this.polyLassoCursor = null;
    this.lastCloseLoopReady = false;
    if (pts.length < 3) {
      this.syncAntsTimer();
      this.updateCursorStyle();
      this.scheduleDraw();
      return false;
    }
    const prevShape = this.selectionShape;
    if (mode === "replace") {
      this.selectionShape = { kind: "polygon", points: pts };
    }
    this.syncAntsTimer();
    this.updateCursorStyle();
    this.scheduleDraw();
    void Promise.resolve(this.callbacks.onLassoSelect?.(pts, mode)).catch(() => {
      if (mode === "replace") {
        this.selectionShape = prevShape;
        this.syncAntsTimer();
        this.scheduleDraw();
      }
    });
    return true;
  }

  public popPolyLassoPoint(): boolean {
    if (this.polyLassoPoints.length === 0) return false;
    this.polyLassoPoints.pop();
    if (this.polyLassoPoints.length === 0) {
      this.polyLassoCursor = null;
      this.lastCloseLoopReady = false;
      this.syncAntsTimer();
      this.updateCursorStyle();
    }
    this.scheduleDraw();
    return true;
  }

  private resolveSelectionOp(ev: PointerEvent): SelectionMode {
    const hasSel = Boolean(this.selectionRect && this.selectionRect.width > 0 && this.selectionRect.height > 0);
    return resolveEffectiveSelectionOp(this.selectionMode, ev.shiftKey, ev.altKey, hasSel);
  }

  public setShapeConfig(cfg: ShapeDraftConfig): void {
    this.shapeConfig = cfg;
    this.scheduleDraw();
  }

  private clientToCss(clientX: number, clientY: number): { x: number; y: number } {
    const rect = this.container.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  private docToCss(docX: number, docY: number): { x: number; y: number } {
    const lx = this.panX + docX * this.zoom;
    const ly = this.panY + docY * this.zoom;
    if (this.viewRotationDeg === 0 && !this.viewMirroredX) {
      return { x: lx, y: ly };
    }
    const cx = this.cssWidth * 0.5;
    const cy = this.cssHeight * 0.5;
    const rx = lx - cx;
    const ry = ly - cy;
    const rad = (this.viewRotationDeg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    let tx = rx * ca - ry * sa;
    const ty = rx * sa + ry * ca;
    if (this.viewMirroredX) tx = -tx;
    return { x: tx + cx, y: ty + cy };
  }

  private cssToDoc(cssX: number, cssY: number): { x: number; y: number } {
    if (this.viewRotationDeg === 0 && !this.viewMirroredX) {
      return {
        x: (cssX - this.panX) / this.zoom,
        y: (cssY - this.panY) / this.zoom,
      };
    }
    const cx = this.cssWidth * 0.5;
    const cy = this.cssHeight * 0.5;
    const m = this.viewMirroredX ? -1 : 1;
    const sx = (cssX - cx) * m;
    const sy = cssY - cy;
    const rad = (-this.viewRotationDeg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    const lx = sx * ca - sy * sa + cx;
    const ly = sx * sa + sy * ca + cy;
    return {
      x: (lx - this.panX) / this.zoom,
      y: (ly - this.panY) / this.zoom,
    };
  }

  private screenDeltaToViewDelta(dx: number, dy: number): { dx: number; dy: number } {
    if (this.viewRotationDeg === 0 && !this.viewMirroredX) {
      return { dx, dy };
    }
    const m = this.viewMirroredX ? -1 : 1;
    const sx = dx * m;
    const sy = dy;
    const rad = (-this.viewRotationDeg * Math.PI) / 180;
    const ca = Math.cos(rad);
    const sa = Math.sin(rad);
    return {
      dx: sx * ca - sy * sa,
      dy: sx * sa + sy * ca,
    };
  }

  public docToScreenRect(rect: {
    x: number;
    y: number;
    width: number;
    height: number;
  }): { left: number; top: number; width: number; height: number } {
    const c1 = this.docToCss(rect.x, rect.y);
    const c2 = this.docToCss(rect.x + rect.width, rect.y);
    const c3 = this.docToCss(rect.x, rect.y + rect.height);
    const c4 = this.docToCss(rect.x + rect.width, rect.y + rect.height);
    const minX = Math.min(c1.x, c2.x, c3.x, c4.x);
    const maxX = Math.max(c1.x, c2.x, c3.x, c4.x);
    const minY = Math.min(c1.y, c2.y, c3.y, c4.y);
    const maxY = Math.max(c1.y, c2.y, c3.y, c4.y);
    return {
      left: minX,
      top: minY,
      width: maxX - minX,
      height: maxY - minY,
    };
  }

  public captureBeforeSnapshot(): void {
    this.clearBeforeTiles();
    const gl = this.gl;
    for (const [key, tile] of this.tiles.entries()) {
      if (!tile.pixels) continue;
      const tex = gl.createTexture();
      if (!tex) continue;
      gl.bindTexture(gl.TEXTURE_2D, tex);
      gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texImage2D(
        gl.TEXTURE_2D,
        0,
        gl.RGBA,
        tile.width,
        tile.height,
        0,
        gl.RGBA,
        gl.UNSIGNED_BYTE,
        tile.pixels
      );
      gl.bindTexture(gl.TEXTURE_2D, null);
      this.beforeTiles.set(key, {
        ...tile,
        texture: tex,
        pixels: undefined,
      });
    }
    this.scheduleDraw();
  }

  public setSplitCompare(active: boolean): void {
    if (this.splitCompareActive === active) return;
    this.splitCompareActive = active;
    if (active) {
      this.splitRatio = 0.5;
      if (this.beforeTiles.size === 0) {
        this.captureBeforeSnapshot();
      }
    }
    this.scheduleDraw();
  }

  private clearBeforeTiles(): void {
    for (const entry of this.beforeTiles.values()) {
      this.gl.deleteTexture(entry.texture);
    }
    this.beforeTiles.clear();
  }

  private releaseCaptureSafe(pointerId: number | null): void {
    if (pointerId === null) return;
    try {
      this.glCanvas.releasePointerCapture(pointerId);
    } catch {
      // already released
    }
  }

  public cancelActiveGesture(): boolean {
    let canceled = false;
    if (this.isRectSelecting) {
      this.releaseCaptureSafe(this.rectSelectPointerId);
      this.isRectSelecting = false;
      this.isEllipseSelect = false;
      this.rectSelectPointerId = null;
      this.rectConstrained = false;
      this.rectFromCenter = false;
      canceled = true;
    }
    if (this.isCropping) {
      this.releaseCaptureSafe(this.cropPointerId);
      this.isCropping = false;
      this.cropPointerId = null;
      if (this.cropOriginRect) {
        this.cropRect = { ...this.cropOriginRect };
      } else if (this.cropPendingCreateOrigin) {
        this.cropRect = { ...this.cropPendingCreateOrigin };
      } else {
        this.cropRect = null;
      }
      this.cropOriginRect = null;
      this.cropPendingCreateOrigin = null;
      this.cropCreateDragged = false;
      this.callbacks.onCropRectChange(this.cropRect);
      canceled = true;
    }
    if (this.draggingGuideId !== null) {
      this.releaseCaptureSafe(this.guidePointerId);
      this.draggingGuideId = null;
      this.draggingGuideAxis = null;
      this.guidePointerId = null;
      this.syncGuides(this.doc?.guides??[]);
      canceled = true;
    }
    if (this.draggingDirectHandle) {
      this.releaseCaptureSafe(this.directHandlePointerId);
      this.draggingDirectHandle = false;
      this.directHandlePointerId = null;
      canceled = true;
    }
    if (this.isScrubbingBrush) {
      this.releaseCaptureSafe(this.brushScrubPointerId);
      this.isScrubbingBrush = false;
      this.brushScrubPointerId = null;
      this.brushSize = this.brushScrubOriginSize;
      this.brushHardness = this.brushScrubOriginHardness;
      this.callbacks.onBrushScrubChange?.(this.brushSize, this.brushHardness);
      canceled = true;
    }
    if (this.isSamplingColor) {
      this.releaseCaptureSafe(this.samplePointerId);
      this.isSamplingColor = false;
      this.samplePointerId = null;
      this.sampleLiveColor = null;
      canceled = true;
    }
    if (this.isDraggingPenHandle) {
      this.releaseCaptureSafe(this.penPointerId);
      this.isDraggingPenHandle = false;
      this.penPointerId = null;
      this.penAnchorDoc = null;
      canceled = true;
    }
    if (this.isRotatingLayer) {
      this.releaseCaptureSafe(this.rotatePointerId);
      this.isRotatingLayer = false;
      this.rotatePointerId = null;
      this.rotateDeltaDeg = 0;
      canceled = true;
    }
    if (this.isLassoSelecting) {
      this.releaseCaptureSafe(this.lassoPointerId);
      this.isLassoSelecting = false;
      this.lassoPointerId = null;
      this.lassoPoints = [];
      canceled = true;
    }
    if (this.polyLassoPoints.length > 0) {
      this.polyLassoPoints = [];
      this.polyLassoCursor = null;
      this.lastCloseLoopReady = false;
      canceled = true;
    }
    if (this.isDraggingGradient) {
      this.releaseCaptureSafe(this.gradientPointerId);
      this.isDraggingGradient = false;
      this.gradientPointerId = null;
      this.gradientStart = null;
      this.gradientEnd = null;
      canceled = true;
    }
    if (this.isDraggingSplit) {
      this.releaseCaptureSafe(this.splitPointerId);
      this.isDraggingSplit = false;
      this.splitPointerId = null;
      canceled = true;
    }
    if (this.isResizingLayer) {
      this.releaseCaptureSafe(this.resizePointerId);
      this.isResizingLayer = false;
      this.resizePointerId = null;
      this.resizeHandle = null;
      this.resizeOriginBounds = null;
      this.resizePreviewBounds = null;
      canceled = true;
    }
    if (this.isMovingSelection) {
      this.releaseCaptureSafe(this.moveSelectionPointerId);
      this.isMovingSelection = false;
      this.moveSelectionPointerId = null;
      this.moveSelectionDeltaX = 0;
      this.moveSelectionDeltaY = 0;
      canceled = true;
    }
    if (this.isDrawingShape) {
      this.releaseCaptureSafe(this.shapePointerId);
      this.isDrawingShape = false;
      this.shapePointerId = null;
      this.shapeFromCenter = false;
      canceled = true;
    }
    if (this.isZoomPressing) {
      this.releaseCaptureSafe(this.zoomPointerId);
      const wasScrub = this.zoomScrubbed;
      this.isZoomPressing = false;
      this.zoomPointerId = null;
      this.zoomScrubbed = false;
      this.zoomDownExplicitMode = null;
      if (wasScrub) {
        this.zoom = this.zoomStartScale;
        this.panX = this.zoomOriginPanX;
        this.panY = this.zoomOriginPanY;
        this.emitViewport();
        this.requestVisibleTiles();
      }
      canceled = true;
    }
    // Always invalidate any in-flight pixel pick even after pointerup cleared movePickPromise
    this.movePickGen += 1;
    this.movePickPromise = null;
    this.movePickBlockedLocked = false;
    if (this.isMoving) {
      this.releaseCaptureSafe(this.movePointerId);
      this.isMoving = false;
      this.moveDuplicateMode = false;
      this.movePointerId = null;
      this.moveDeltaX = 0;
      this.moveDeltaY = 0;
      this.snapGuideX = null;
      this.snapGuideY = null;
      this.snapBadges = [];
      canceled = true;
    }
    if (canceled) {
      this.syncAntsTimer();
      this.updateCursorStyle();
      this.scheduleDraw();
    }
    return canceled;
  }

  private pointInSelection(docX: number, docY: number): boolean {
    if (!this.selectionRect || this.selectionRect.width <= 0 || this.selectionRect.height <= 0) {
      return false;
    }
    if (
      docX < this.selectionRect.x ||
      docX > this.selectionRect.x + this.selectionRect.width ||
      docY < this.selectionRect.y ||
      docY > this.selectionRect.y + this.selectionRect.height
    ) {
      return false;
    }
    if (this.selectionContours && this.selectionContours.length > 0) {
      return pointInSelectionContours(docX, docY, this.selectionContours);
    }
    if (this.selectionShape?.kind === "ellipse") {
      const sh = this.selectionShape;
      const rx = Math.max(0.5, sh.width * 0.5);
      const ry = Math.max(0.5, sh.height * 0.5);
      const cx = sh.x + rx;
      const cy = sh.y + ry;
      const nx = (docX - cx) / rx;
      const ny = (docY - cy) / ry;
      return nx * nx + ny * ny <= 1.0;
    }
    if (this.selectionShape?.kind === "polygon" && this.selectionShape.points.length >= 3) {
      const flat: number[] = [];
      for (const p of this.selectionShape.points) {
        flat.push(p.x, p.y);
      }
      return pointInSelectionContours(docX, docY, [flat]);
    }
    return true;
  }

  private hitTestLayerAt(docX: number, docY: number): CanvasLayerBox | null {
    // Top-to-bottom visual stack; text layers always hit across their full bounding box
    // so clicking between letters never accidentally grabs the photo underneath.
    for (const box of this.layerBoxes) {
      if (!box.visible || box.kind === "group") continue;
      if (
        docX >= box.x &&
        docX <= box.x + box.width &&
        docY >= box.y &&
        docY <= box.y + box.height
      ) {
        return box;
      }
    }
    return null;
  }

  private hitTestRotateCorner(clientX: number, clientY: number): boolean {
    if (!this.activeLayerBounds || !this.activeLayerResizable || this.tool !== "move") {
      return false;
    }
    const css = this.clientToCss(clientX, clientY);
    const b = this.activeLayerBounds;
    const pt = this.cssToDoc(css.x, css.y);
    const outside = pt.x < b.x || pt.x > b.x + b.width || pt.y < b.y || pt.y > b.y + b.height;
    if (!outside) return false;
    const corners = [
      this.docToCss(b.x, b.y),
      this.docToCss(b.x + b.width, b.y),
      this.docToCss(b.x, b.y + b.height),
      this.docToCss(b.x + b.width, b.y + b.height),
    ];
    for (const c of corners) {
      const d = Math.hypot(css.x - c.x, css.y - c.y);
      if (d > 9 && d <= 24) return true;
    }
    return false;
  }

  private hitTestSplitDivider(clientX: number): boolean {
    if (!this.splitCompareActive) return false;
    const css = this.clientToCss(clientX, 0);
    const splitX = this.splitRatio * this.cssWidth;
    return Math.abs(css.x - splitX) <= 14;
  }

  private hitTestTransformHandle(
    clientX: number,
    clientY: number
  ): "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null {
    if (!this.activeLayerBounds || !this.activeLayerResizable || this.tool !== "move") {
      return null;
    }
    const css = this.clientToCss(clientX, clientY);
    const b = this.activeLayerBounds;
    const bw = b.width * this.zoom;
    const bh = b.height * this.zoom;
    const tol = 9;

    const nw = this.docToCss(b.x, b.y);
    const ne = this.docToCss(b.x + b.width, b.y);
    const sw = this.docToCss(b.x, b.y + b.height);
    const se = this.docToCss(b.x + b.width, b.y + b.height);
    if (Math.hypot(css.x - nw.x, css.y - nw.y) <= tol) return "nw";
    if (Math.hypot(css.x - ne.x, css.y - ne.y) <= tol) return "ne";
    if (Math.hypot(css.x - sw.x, css.y - sw.y) <= tol) return "sw";
    if (Math.hypot(css.x - se.x, css.y - se.y) <= tol) return "se";
    if (bw > 28) {
      const n = this.docToCss(b.x + b.width * 0.5, b.y);
      const s = this.docToCss(b.x + b.width * 0.5, b.y + b.height);
      if (Math.hypot(css.x - n.x, css.y - n.y) <= tol) return "n";
      if (Math.hypot(css.x - s.x, css.y - s.y) <= tol) return "s";
    }
    if (bh > 28) {
      const w = this.docToCss(b.x, b.y + b.height * 0.5);
      const e = this.docToCss(b.x + b.width, b.y + b.height * 0.5);
      if (Math.hypot(css.x - w.x, css.y - w.y) <= tol) return "w";
      if (Math.hypot(css.x - e.x, css.y - e.y) <= tol) return "e";
    }
    return null;
  }

  public setCropRect(rect: CropRect | null): void {
    this.cropRect = rect;
    this.scheduleDraw();
  }

  public setCloneSource(pt: { x: number; y: number } | null): void {
    this.cloneSource = pt;
    this.cloneAlignedOffset = null;
    this.scheduleDraw();
  }

  public setCropAspect(ratio: number | null): void {
    this.cropAspect = ratio;
    if (ratio && this.cropRect && this.doc) {
      const r = this.cropRect;
      const cx = r.x + r.width * 0.5;
      const cy = r.y + r.height * 0.5;
      let nextW = r.width;
      let nextH = Math.round(nextW / ratio);
      if (nextH > r.height) {
        nextH = r.height;
        nextW = Math.round(nextH * ratio);
      }
      nextW = Math.max(4, nextW);
      nextH = Math.max(4, nextH);
      const next: CropRect = {
        x: Math.round(cx - nextW * 0.5),
        y: Math.round(cy - nextH * 0.5),
        width: nextW,
        height: nextH,
      };
      this.cropRect = next;
      this.callbacks.onCropRectChange(next);
      this.scheduleDraw();
    }
  }

  private hitTestCropHandle(
    clientX: number,
    clientY: number
  ): "move" | "nw" | "ne" | "sw" | "se" | "n" | "s" | "e" | "w" | null {
    if (!this.cropRect) return null;
    const css = this.clientToCss(clientX, clientY);
    const pt = this.cssToDoc(css.x, css.y);
    const r = this.cropRect;
    const tolDoc = 12 / Math.max(this.zoom, 0.05);

    const nearL = Math.abs(pt.x - r.x) <= tolDoc;
    const nearR = Math.abs(pt.x - (r.x + r.width)) <= tolDoc;
    const nearT = Math.abs(pt.y - r.y) <= tolDoc;
    const nearB = Math.abs(pt.y - (r.y + r.height)) <= tolDoc;
    const inX = pt.x >= r.x - tolDoc && pt.x <= r.x + r.width + tolDoc;
    const inY = pt.y >= r.y - tolDoc && pt.y <= r.y + r.height + tolDoc;

    if (nearL && nearT) return "nw";
    if (nearR && nearT) return "ne";
    if (nearL && nearB) return "sw";
    if (nearR && nearB) return "se";
    if (nearT && inX) return "n";
    if (nearB && inX) return "s";
    if (nearL && inY) return "w";
    if (nearR && inY) return "e";
    if (pt.x > r.x && pt.x < r.x + r.width && pt.y > r.y && pt.y < r.y + r.height) return "move";
    return null;
  }

  public setDraftPathPoints(pts: DraftPathPoint[]): void {
    this.draftPathPoints = pts;
    this.scheduleDraw();
  }

  private maskView?: MaskView;

  public setMaskView(view?: MaskView): void {
    const previous = this.maskView;
    if (previous?.channelId === view?.channelId && previous?.opacity === view?.opacity &&
        previous?.grayscale === view?.grayscale) return;
    this.maskView = view && { channelId: view.channelId, opacity: view.opacity, grayscale: view.grayscale };
    // A tile for the same document and revision can represent a different
    // channel. Drop in-flight reads and the split-view cache as well.
    this.clearAllTiles();
    this.docGeneration++;
    if (this.doc) this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public setDocument(doc: DocumentSnapshot | null, fitToView: boolean): void {
    const prevInc = this.doc?.incarnation ?? null;
    const prevDoc = this.doc?.document ?? null;
    const prevW = this.doc?.width ?? null;
    const prevH = this.doc?.height ?? null;
    const changedDoc =
      !doc || this.doc?.session !== doc.session || doc.document !== prevDoc || doc.incarnation !== prevInc;
    const changedSize =
      !changedDoc && !!doc && (doc.width !== prevW || doc.height !== prevH);

    if (changedDoc) {
      this.maskView = undefined;
      this.setSelectionGuide(null);
      if (this.isLassoSelecting) this.cancelActiveGesture();
    }
    this.doc = doc;
    if (changedDoc) this.syncGuides(doc?.guides ?? []);
    if (changedDoc || changedSize) {
      this.clearAllTiles();
      this.docGeneration += 1;
      if (changedDoc) {
        this.provisionalStroke = [];
        if (doc && fitToView) {
          this.fitToViewport();
        } else {
          this.emitViewport();
        }
      }
      this.requestVisibleTiles();
      this.scheduleDraw();
    }
  }

  /**
   * Keeps the controller's active DocumentSnapshot reference in sync (e.g.
   * updated revision/session/layers) without clearing WebGL tiles when the
   * document identity and canvas dimensions did not change.
   */
  public syncDocumentSnapshot(doc: DocumentSnapshot | null): void {
    if (!doc) return;
    if (
      this.doc &&
      this.doc.session === doc.session &&
      this.doc.document === doc.document &&
      this.doc.incarnation === doc.incarnation &&
      this.doc.width === doc.width &&
      this.doc.height === doc.height
    ) {
      const maskChanged = this.maskView && this.doc.revision !== doc.revision;
      this.doc = doc;
      // A selection-only or hidden channel edit causes no projection damage.
      if (maskChanged) this.invalidateAll();
    }
  }

  private matchesTargetDocument(target?: { document: string; incarnation: number }): boolean {
    if (!this.doc) return false;
    if (!target) return true;
    return (
      this.doc.document === target.document &&
      this.doc.incarnation === target.incarnation
    );
  }

  public invalidateDirtyRegions(
    regions: DirtyRect[],
    target?: { document: string; incarnation: number }
  ): void {
    if (!this.matchesTargetDocument(target)) return;
    if (!regions || regions.length === 0) {
      // Metadata-only commands (such as layer.rename) return dirtyRegions: [].
      // Treat an empty list as a strict no-op; use invalidateAll() explicitly
      // when a full-viewport refresh is required.
      return;
    }

    const doc = this.doc!;
    this.docGeneration += 1;

    let invalidated = 0;
    for (const tile of this.tiles.values()) {
      if (tile.incarnation !== doc.incarnation) continue;
      if (tileIntersectsDirtyRegions(tile.scale, tile.tx, tile.ty, regions)) {
        tile.dirty = true;
        invalidated += 1;
      }
    }
    // Use exact numeric scale & coordinates from inFlightJobs rather than
    // parsing rounded string keys (prevents missed strips at 0.125 / 0.0625).
    for (const [key, job] of this.inFlightJobs.entries()) {
      if (
        job.incarnation === doc.incarnation &&
        tileIntersectsDirtyRegions(job.scale, job.tx, job.ty, regions)
      ) {
        this.staleInFlightKeys.add(key);
      }
    }

    this.callbacks.onInvalidated(regions.length, invalidated);
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public invalidateAll(target?: { document: string; incarnation: number }): void {
    if (!this.matchesTargetDocument(target)) return;
    const doc = this.doc!;
    this.docGeneration += 1;
    let count = 0;
    for (const tile of this.tiles.values()) {
      if (tile.incarnation === doc.incarnation) {
        tile.dirty = true;
        count += 1;
      }
    }
    for (const key of this.inFlightJobs.keys()) {
      this.staleInFlightKeys.add(key);
    }
    this.callbacks.onInvalidated(0, count);
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  private viewportInsets = { left: 78, right: 344, top: 68, bottom: 74 };

  public setViewportInsets(insets: { left: number; right: number; top: number; bottom: number }): void {
    this.viewportInsets = insets;
  }

  public fitToViewport(): void {
    if (!this.doc) return;
    const { left, right, top, bottom } = this.viewportInsets;
    const pad = 20;
    const availW = this.cssWidth - left - right - pad * 2;
    const availH = this.cssHeight - top - bottom - pad * 2;
    const radians = (this.viewRotationDeg * Math.PI) / 180;
    const c = Math.abs(Math.cos(radians));
    const s = Math.abs(Math.sin(radians));
    const rotatedW = this.doc.width * c + this.doc.height * s;
    const rotatedH = this.doc.width * s + this.doc.height * c;
    this.centerDocument(clampZoom(Math.min(availW / rotatedW, availH / rotatedH, 1)));
  }

  public setActualPixels(): void {
    this.centerDocument(1);
  }

  private centerDocument(zoom: number): void {
    if (!this.doc) return;
    const { left, right, top, bottom } = this.viewportInsets;
    // Panels occupy screen space, while pan is applied before rotation and mirroring.
    const offset = this.screenDeltaToViewDelta((left - right) / 2, (top - bottom) / 2);
    this.zoom = zoom;
    this.panX = (this.cssWidth - this.doc.width * zoom) / 2 + offset.dx;
    this.panY = (this.cssHeight - this.doc.height * zoom) / 2 + offset.dy;
    this.emitViewport();
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public zoomToLevel(targetZoom: number, anchorCssX?: number, anchorCssY?: number): void {
    const { left, right, top, bottom } = this.viewportInsets;
    const defaultCx = left + Math.max(80, this.cssWidth - left - right) * 0.5;
    const defaultCy = top + Math.max(80, this.cssHeight - top - bottom) * 0.5;
    const cx = anchorCssX ?? defaultCx;
    const cy = anchorCssY ?? defaultCy;
    const docPt = this.cssToDoc(cx, cy);
    const nextZoom = clampZoom(targetZoom);
    // Re-anchor so docPt remains under (cx, cy) even under rotated/mirrored view transforms
    const prevCss = this.docToCss(docPt.x, docPt.y);
    this.zoom = nextZoom;
    const newCss = this.docToCss(docPt.x, docPt.y);
    const delta = this.screenDeltaToViewDelta(prevCss.x - newCss.x, prevCss.y - newCss.y);
    this.panX += delta.dx;
    this.panY += delta.dy;
    this.emitViewport();
    this.requestVisibleTiles();
    this.scheduleDraw();
  }

  public stepZoom(direction: 1 | -1, anchorCssX?: number, anchorCssY?: number): void {
    const nextZoom = stepCanonicalZoom(this.zoom, direction);
    this.zoomToLevel(nextZoom, anchorCssX, anchorCssY);
  }

  public zoomByFactor(factor: number, anchorCssX?: number, anchorCssY?: number): void {
    this.zoomToLevel(this.zoom * factor, anchorCssX, anchorCssY);
  }

  public async cancelActiveStroke(dropCompletedQueued = true): Promise<boolean> {
    const hadQueued = this.queuedStrokes.length > 0;
    if (hadQueued) {
      if (dropCompletedQueued) {
        for (const q of this.queuedStrokes) {
          if (!q.finished) this.releaseCaptureSafe(q.pointerId);
        }
        this.queuedStrokes = [];
      } else {
        this.queuedStrokes = this.queuedStrokes.filter((q) => {
          if (!q.finished) {
            this.releaseCaptureSafe(q.pointerId);
            return false;
          }
          return true;
        });
      }
    }
    if (!this.isPainting && !this.paintStarting) {
      if (hadQueued) {
        this.provisionalStroke = [];
        this.scheduleDraw();
      }
      return hadQueued;
    }
    this.isPainting = false;
    this.paintStarting = false;
    this.pendingPaintPoints = [];
    this.provisionalStroke = [];
    if (this.paintPointerId !== null) {
      try {
        this.glCanvas.releasePointerCapture(this.paintPointerId);
      } catch {
        // capture already released
      }
      this.paintPointerId = null;
    }
    await this.callbacks.onStrokeCancel();
    this.scheduleDraw();
    return true;
  }

  private handleResize(): void {
    const rect = this.container.getBoundingClientRect();
    this.cssWidth = Math.max(1, Math.floor(rect.width));
    this.cssHeight = Math.max(1, Math.floor(rect.height));
    this.dpr = window.devicePixelRatio || 1;

    const physW = Math.max(1, Math.round(this.cssWidth * this.dpr));
    const physH = Math.max(1, Math.round(this.cssHeight * this.dpr));

    let resized = false;
    if (this.glCanvas.width !== physW || this.glCanvas.height !== physH) {
      this.glCanvas.width = physW;
      this.glCanvas.height = physH;
      resized = true;
    }
    if (
      this.overlayCanvas.width !== physW ||
      this.overlayCanvas.height !== physH
    ) {
      this.overlayCanvas.width = physW;
      this.overlayCanvas.height = physH;
      resized = true;
    }
    this.requestVisibleTiles();
    // Synchronously repaint after canvas backing-store resize so WebGL never flashes
    // a 1-frame cleared black buffer between resize and the next animation frame.
    if (resized && !this.destroyed && !this.glContextLost) {
      this.needsDraw = false;
      this.drawWebGL();
      this.drawOverlay();
    } else {
      this.scheduleDraw();
    }
  }

  private updateCursorStyle(): void {
    const hasSelection = Boolean(
      this.selectionRect && this.selectionRect.width > 0 && this.selectionRect.height > 0
    );
    const overRuler = this.lastHoverRulerAxis !== null;
    const useCanvasBrushReticle =
      !overRuler &&
      this.cursorDocX !== null &&
      this.cursorDocY !== null &&
      !this.isScrubbingBrush;
    this.glCanvas.style.cursor = resolveCanvasCursor({
      tool: this.tool,
      spaceHeld: this.spaceHeld,
      isPanning: this.isPanning,
      altHeld: this.altMeasureHeld,
      shiftHeld: this.shiftHeld,
      zoomMode: this.zoomMode,
      selectionMode: this.selectionMode,
      hasSelection,
      paintBlocked: this.paintBlocked,
      overSplitDivider: this.lastHoverSplitDivider,
      isDraggingSplit: this.isDraggingSplit,
      overGuideAxis: this.lastHoverGuideAxis,
      draggingGuideAxis: this.draggingGuideAxis,
      overRulerAxis: this.lastHoverRulerAxis,
      overDirectHandle: this.lastHoverDirectHandle,
      draggingDirectHandle: this.draggingDirectHandle,
      overSelectionInterior: this.lastHoverSelectionInterior,
      overMoveLayer: this.lastHoverMoveLayer,
      overTransformHandle: this.lastHoverTransformHandle,
      overRotateCorner: this.hoveredRotateCorner,
      isRotatingLayer: this.isRotatingLayer,
      overCropHandle: this.lastHoverCropHandle,
      isScrubbingZoom: this.isZoomPressing && this.zoomScrubbed,
      tempZoomMode: this.tempZoomMode,
      closeLoopReady: this.lastCloseLoopReady,
      capsLockPrecision: this.capsLockPrecision,
      useCanvasBrushReticle,
      viewRotationDeg: this.viewRotationDeg,
      viewMirroredX: this.viewMirroredX,
    });
  }

  private screenToDoc(clientX: number, clientY: number): { x: number; y: number } {
    const css = this.clientToCss(clientX, clientY);
    return this.cssToDoc(css.x, css.y);
  }

  private extractPressure(ev: PointerEvent): number {
    let raw = 1.0;
    if (ev.pointerType === "pen") {
      raw = Math.max(0.02, Math.min(1.0, ev.pressure > 0 ? ev.pressure : 0.5));
      // Subtle Apple Pencil / Wacom tilt boost for shading strokes
      const tiltMag = Math.hypot(ev.tiltX || 0, ev.tiltY || 0) / 90;
      raw = Math.min(1.0, raw * (1 + tiltMag * 0.12));
    } else {
      raw = ev.buttons > 0 ? 1.0 : 0.0;
    }
    if (this.pressureCurve === "soft") return Math.pow(raw, 0.65);
    if (this.pressureCurve === "firm") return Math.pow(raw, 1.55);
    return raw;
  }

  private computeWrapStrokeOffset(pt: { x: number; y: number }): { ox: number; oy: number } {
    if (!this.wrapAroundMode || !this.doc) return { ox: 0, oy: 0 };
    const w = Math.max(1, this.doc.width);
    const h = Math.max(1, this.doc.height);
    return {
      ox: -Math.floor(pt.x / w) * w,
      oy: -Math.floor(pt.y / h) * h,
    };
  }

  private applyWrapOffset(
    pt: { x: number; y: number },
    ox: number,
    oy: number
  ): { x: number; y: number } {
    if (!this.wrapAroundMode || !this.doc) return pt;
    return { x: pt.x + ox, y: pt.y + oy };
  }

  private snapAngle45(origin: { x: number; y: number }, target: { x: number; y: number }): { x: number; y: number } {
    const dx = target.x - origin.x;
    const dy = target.y - origin.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 1) return target;
    const snapped = Math.round(Math.atan2(dy, dx) / (Math.PI / 4)) * (Math.PI / 4);
    return {
      x: origin.x + Math.cos(snapped) * dist,
      y: origin.y + Math.sin(snapped) * dist,
    };
  }

  private isPaintTool(tool: ActiveTool = this.tool): boolean {
    return (
      tool === "brush" ||
      tool === "eraser" ||
      tool === "pencil" ||
      tool === "clone" ||
      tool === "heal" ||
      tool === "dodge" ||
      tool === "burn" ||
      tool === "smudge"
    );
  }

  private onPointerDown = (ev: PointerEvent): void => {
    if (!this.doc) return;

    // Reclaim canvas DOM focus so Spacebar pan & single-key tool shortcuts always
    // work immediately after clicking the canvas (even if a toolbar button had focus).
    if (
      document.activeElement instanceof HTMLElement &&
      document.activeElement !== this.container
    ) {
      document.activeElement.blur();
    }
    this.container.focus({ preventScroll: true });

    const css = this.clientToCss(ev.clientX, ev.clientY);

    // 0. Temporary Space+Cmd zoom OR Spacebar/Hand/Middle-click pan ALWAYS take highest priority
    if (this.tempZoomMode && ev.button === 0) {
      ev.preventDefault();
      this.isZoomPressing = true;
      this.zoomPointerId = ev.pointerId;
      this.zoomStartClientX = ev.clientX;
      this.zoomAnchorCssX = css.x;
      this.zoomAnchorCssY = css.y;
      this.zoomStartScale = this.zoom;
      this.zoomOriginPanX = this.panX;
      this.zoomOriginPanY = this.panY;
      const docPt = this.cssToDoc(css.x, css.y);
      this.zoomStartDocX = docPt.x;
      this.zoomStartDocY = docPt.y;
      this.zoomScrubbed = false;
      this.zoomDownAlt = this.tempZoomMode === "out" || ev.altKey;
      this.zoomDownExplicitMode = this.tempZoomMode;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    if (ev.button === 1 || this.spaceHeld || this.tool === "hand") {
      ev.preventDefault();
      this.isPanning = true;
      this.panPointerId = ev.pointerId;
      this.panStartX = ev.clientX;
      this.panStartY = ev.clientY;
      this.panOriginX = this.panX;
      this.panOriginY = this.panY;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.updateCursorStyle();
      return;
    }

    // 0b. macOS Photoshop Ctrl+Option+Drag live Brush Size (horizontal) & Hardness (vertical) HUD scrub
    if (ev.button === 0 && ev.ctrlKey && ev.altKey && this.isPaintTool()) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      this.isScrubbingBrush = true;
      this.brushScrubPointerId = ev.pointerId;
      this.brushScrubStartClientX = ev.clientX;
      this.brushScrubStartClientY = ev.clientY;
      this.brushScrubOriginSize = this.brushSize;
      this.brushScrubOriginHardness = this.brushHardness;
      this.brushScrubAnchorDocX = pt.x;
      this.brushScrubAnchorDocY = pt.y;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.updateCursorStyle();
      this.scheduleDraw();
      return;
    }

    // 1. Rulers (drag out new guide) & existing guides (draggable even when rulers are hidden!)
    if (ev.button === 0 && this.showRulers && !this.overlays.locked && this.overlays.visible) {
      const R = 22;
      if (css.y <= R && css.x > R) {
        ev.preventDefault();
        const pt = this.cssToDoc(css.x, css.y);
        const id = `g-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.guides.push({ id, axis: "h", pos: Math.round(pt.y) });
        this.draggingGuideId = id;
        this.draggingGuideAxis = "h";
        this.guidePointerId = ev.pointerId;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.updateCursorStyle();
        this.scheduleDraw();
        return;
      }
      if (css.x <= R && css.y > R) {
        ev.preventDefault();
        const pt = this.cssToDoc(css.x, css.y);
        const id = `g-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        this.guides.push({ id, axis: "v", pos: Math.round(pt.x) });
        this.draggingGuideId = id;
        this.draggingGuideAxis = "v";
        this.guidePointerId = ev.pointerId;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.updateCursorStyle();
        this.scheduleDraw();
        return;
      }
    }

    if (ev.button === 0 && this.tool === "move" && this.overlays.visible && !this.overlays.locked && this.guides.length > 0) {
      const pt = this.cssToDoc(css.x, css.y);
      const tolDoc = 5 / Math.max(this.zoom, 0.05);
      for (const g of this.guides) {
        if (
          (g.axis === "h" && Math.abs(pt.y - g.pos) <= tolDoc) ||
          (g.axis === "v" && Math.abs(pt.x - g.pos) <= tolDoc)
        ) {
          ev.preventDefault();
          this.draggingGuideId = g.id;
          this.draggingGuideAxis = g.axis;
          this.guidePointerId = ev.pointerId;
          try {
            this.glCanvas.setPointerCapture(ev.pointerId);
          } catch {
            // ignore
          }
          this.updateCursorStyle();
          this.scheduleDraw();
          return;
        }
      }
    }

    // Pillar 2: Direct-manipulation handle hit-test (Drop Shadow / Focus Blur on-canvas drag)
    if (ev.button === 0 && this.directHandle) {
      const hCss = this.docToCss(this.directHandle.x, this.directHandle.y);
      if (Math.hypot(css.x - hCss.x, css.y - hCss.y) <= 14) {
        ev.preventDefault();
        this.draggingDirectHandle = true;
        this.directHandlePointerId = ev.pointerId;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.updateCursorStyle();
        return;
      }
    }

    if (ev.button === 0 && this.splitCompareActive && this.hitTestSplitDivider(ev.clientX)) {
      ev.preventDefault();
      this.isDraggingSplit = true;
      this.splitPointerId = ev.pointerId;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.updateCursorStyle();
      return;
    }

    if (this.tool === "zoom" && ev.button === 0) {
      ev.preventDefault();
      this.isZoomPressing = true;
      this.zoomPointerId = ev.pointerId;
      this.zoomStartClientX = ev.clientX;
      this.zoomAnchorCssX = css.x;
      this.zoomAnchorCssY = css.y;
      this.zoomStartScale = this.zoom;
      this.zoomOriginPanX = this.panX;
      this.zoomOriginPanY = this.panY;
      const docPt = this.cssToDoc(css.x, css.y);
      this.zoomStartDocX = docPt.x;
      this.zoomStartDocY = docPt.y;
      this.zoomScrubbed = false;
      this.zoomDownAlt = ev.altKey;
      this.zoomDownExplicitMode = null;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      return;
    }

    if (this.tool === "move" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);

      const activeBox = this.activeLayerId
        ? this.layerBoxes.find((b) => b.id === this.activeLayerId) ?? null
        : null;

      // 1. Transform resize handle takes priority when active layer is resizable
      const handle = this.hitTestTransformHandle(ev.clientX, ev.clientY);
      if (handle && this.activeLayerBounds && this.activeLayerId) {
        if (activeBox?.locked) {
          this.callbacks.onBlockedLockedLayer?.(activeBox.name);
          return;
        }
        this.isResizingLayer = true;
        this.resizePointerId = ev.pointerId;
        this.resizeHandle = handle;
        this.resizeOriginBounds = { ...this.activeLayerBounds };
        this.resizePreviewBounds = { ...this.activeLayerBounds };
        this.resizeStartDocX = pt.x;
        this.resizeStartDocY = pt.y;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.scheduleDraw();
        return;
      }

      // 1b. Corner rotation zone (just outside the 4 corners)
      if (this.hitTestRotateCorner(ev.clientX, ev.clientY) && this.activeLayerBounds && this.activeLayerId) {
        if (activeBox?.locked) {
          this.callbacks.onBlockedLockedLayer?.(activeBox.name);
          return;
        }
        const cx = this.activeLayerBounds.x + this.activeLayerBounds.width * 0.5;
        const cy = this.activeLayerBounds.y + this.activeLayerBounds.height * 0.5;
        this.isRotatingLayer = true;
        this.rotatePointerId = ev.pointerId;
        this.rotateStartAngle = Math.atan2(pt.y - cy, pt.x - cx);
        this.rotateDeltaDeg = 0;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.updateCursorStyle();
        this.scheduleDraw();
        return;
      }

      // 2. Direct manipulation of selected pixels or selection outline when clicking inside marquee
      if (
        this.selectionRect &&
        this.pointInSelection(pt.x, pt.y) &&
        this.moveTargetMode !== "active-layer"
      ) {
        this.isMovingSelection = true;
        this.moveSelectionOutlineOnly = this.moveTargetMode === "selection-outline";
        this.moveSelectionPointerId = ev.pointerId;
        this.moveSelectionStartDocX = pt.x;
        this.moveSelectionStartDocY = pt.y;
        this.moveSelectionDeltaX = 0;
        this.moveSelectionDeltaY = 0;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.scheduleDraw();
        return;
      }

      // 3. Clicking the dark studio surround outside the canvas clears active layer focus
      //    (but preserves any active pixel selection — Photoshop parity).
      const outsideCanvas =
        pt.x < 0 || pt.y < 0 || pt.x > this.doc.width || pt.y > this.doc.height;

      // Auto-select layer under cursor (text bbox never clicks through; overlapping
      // raster layers pixel-hit-test via worker so transparent top layers never block!)
      this.movePickGen += 1;
      this.movePickPromise = null;
      this.movePickBlockedLocked = false;
      const pickGen = this.movePickGen;

      if (this.moveTargetMode === "auto") {
        const overlapping = outsideCanvas
          ? []
          : this.layerBoxes.filter(
              (box) =>
                box.visible &&
                box.kind !== "group" &&
                pt.x >= box.x &&
                pt.x <= box.x + box.width &&
                pt.y >= box.y &&
                pt.y <= box.y + box.height
            );
        const hit = overlapping[0] ?? null;
        if (hit) {
          const needsPixelPick =
            hit.kind !== "text" &&
            overlapping.length > 1 &&
            Boolean(this.callbacks.onPickLayerAt) &&
            !ev.shiftKey &&
            !ev.metaKey &&
            !ev.ctrlKey;
          if (needsPixelPick && this.callbacks.onPickLayerAt) {
            // Keep current active layer provisionally if it's among the overlapping stack,
            // otherwise default to topmost bbox while worker resolves exact non-transparent pixel.
            const provisional =
              overlapping.find((b) => b.id === this.activeLayerId) ?? hit;
            if (provisional.id !== this.activeLayerId) {
              this.activeLayerId = provisional.id;
              this.activeLayerBounds = {
                x: provisional.x,
                y: provisional.y,
                width: provisional.width,
                height: provisional.height,
              };
            }
            this.movePickPromise = this.callbacks
              .onPickLayerAt(Math.round(pt.x), Math.round(pt.y))
              .then((pickedId) => {
                if (pickGen !== this.movePickGen) return null;
                const resolvedId = pickedId ?? provisional.id;
                const resolvedBox =
                  this.layerBoxes.find((b) => b.id === resolvedId) ?? null;
                if (resolvedBox?.locked) {
                  this.movePickBlockedLocked = true;
                  if (this.isMoving) {
                    this.cancelActiveGesture();
                  }
                  this.callbacks.onBlockedLockedLayer?.(resolvedBox.name, resolvedBox.id);
                  return null;
                }
                if (resolvedBox) {
                  this.activeLayerId = resolvedBox.id;
                  this.activeLayerBounds = {
                    x: resolvedBox.x,
                    y: resolvedBox.y,
                    width: resolvedBox.width,
                    height: resolvedBox.height,
                  };
                  this.callbacks.onSelectLayerByHit?.(resolvedBox.id, {
                    preserveMultiIfSelected: true,
                  });
                  this.scheduleDraw();
                }
                return resolvedId;
              })
              .catch(() => provisional.id);
          } else if (
            hit.id !== this.activeLayerId ||
            ev.shiftKey ||
            ev.metaKey ||
            ev.ctrlKey
          ) {
            this.callbacks.onSelectLayerByHit?.(hit.id, {
              shift: ev.shiftKey,
              toggle: ev.metaKey || ev.ctrlKey,
              preserveMultiIfSelected: !ev.shiftKey && !ev.metaKey && !ev.ctrlKey,
            });
            this.activeLayerId = hit.id;
            this.activeLayerBounds = {
              x: hit.x,
              y: hit.y,
              width: hit.width,
              height: hit.height,
            };
          }
        } else {
          this.activeLayerId = null;
          this.activeLayerBounds = null;
          this.hoveredLayer = null;
          this.callbacks.onClearLayerSelection?.();
          this.scheduleDraw();
          return;
        }
      } else if (outsideCanvas) {
        this.activeLayerId = null;
        this.activeLayerBounds = null;
        this.hoveredLayer = null;
        this.callbacks.onClearLayerSelection?.();
        this.scheduleDraw();
        return;
      }

      if (!this.activeLayerId) return;
      const targetBox = this.layerBoxes.find((b) => b.id === this.activeLayerId) ?? null;
      if (targetBox?.locked && !this.movePickPromise) {
        this.callbacks.onBlockedLockedLayer?.(targetBox.name, targetBox.id);
        return;
      }

      this.isMoving = true;
      this.moveDuplicateMode = ev.altKey && Boolean(this.callbacks.onDuplicateMoveCommit);
      this.movePointerId = ev.pointerId;
      this.moveStartDocX = pt.x;
      this.moveStartDocY = pt.y;
      this.moveDownModifiers = { shift: ev.shiftKey, toggle: ev.metaKey || ev.ctrlKey };
      this.moveDeltaX = 0;
      this.moveDeltaY = 0;
      this.snapGuideX = null;
      this.snapGuideY = null;
      this.snapBadges = [];
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.scheduleDraw();
      return;
    }

    if (this.tool === "shape" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      this.isDrawingShape = true;
      this.shapePointerId = ev.pointerId;
      this.shapeStartDocX = pt.x;
      this.shapeStartDocY = pt.y;
      this.shapeCurDocX = pt.x;
      this.shapeCurDocY = pt.y;
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;
      this.shapeConstrained = ev.shiftKey;
      this.shapeFromCenter = ev.altKey;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.scheduleDraw();
      return;
    }

    if ((this.tool === "rect-select" || this.tool === "ellipse-select") && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const hasExistingSelection = Boolean(this.selectionRect);
      const selOp =
        !hasExistingSelection && this.selectionMode === "replace"
          ? "replace"
          : this.resolveSelectionOp(ev);
      // Photoshop & GIMP parity: dragging inside an active selection with a Marquee
      // tool repositions the selection outline only (⌘/Ctrl+Drag moves pixels).
      if (
        hasExistingSelection &&
        selOp === "replace" &&
        !ev.shiftKey &&
        !ev.altKey &&
        this.pointInSelection(pt.x, pt.y)
      ) {
        this.isMovingSelection = true;
        this.moveSelectionOutlineOnly = !(ev.metaKey || ev.ctrlKey);
        this.moveSelectionPointerId = ev.pointerId;
        this.moveSelectionStartDocX = pt.x;
        this.moveSelectionStartDocY = pt.y;
        this.moveSelectionDeltaX = 0;
        this.moveSelectionDeltaY = 0;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.scheduleDraw();
        return;
      }
      this.activeSelectionOp = selOp;
      this.rectAllowShiftConstrain = selOp === "replace" || !ev.shiftKey;
      this.rectAllowAltCenter = selOp === "replace" || !ev.altKey;
      this.rectConstrained = this.rectAllowShiftConstrain && ev.shiftKey;
      this.rectFromCenter = this.rectAllowAltCenter && ev.altKey;
      this.isEllipseSelect = this.tool === "ellipse-select";
      this.isRectSelecting = true;
      this.rectSelectPointerId = ev.pointerId;
      this.rectStartDocX = pt.x;
      this.rectStartDocY = pt.y;
      this.rectCurDocX = pt.x;
      this.rectCurDocY = pt.y;
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.syncAntsTimer();
      this.scheduleDraw();
      return;
    }

    if ((this.tool === "lasso" || isGuidedTool(this.tool)) && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      if (isGuidedTool(this.tool) &&
          (!this.doc || pt.x < 0 || pt.y < 0 || pt.x >= this.doc.width || pt.y >= this.doc.height)) return;
      if ((this.tool === "patch" || this.tool === "content-move") && this.selectionRect &&
          !this.pointInSelection(pt.x, pt.y)) return;
      const selOp = this.resolveSelectionOp(ev);
      if (
        this.tool === "lasso" && this.selectionRect &&
        selOp === "replace" &&
        !ev.shiftKey &&
        !ev.altKey &&
        this.pointInSelection(pt.x, pt.y)
      ) {
        this.isMovingSelection = true;
        this.moveSelectionOutlineOnly = !(ev.metaKey || ev.ctrlKey);
        this.moveSelectionPointerId = ev.pointerId;
        this.moveSelectionStartDocX = pt.x;
        this.moveSelectionStartDocY = pt.y;
        this.moveSelectionDeltaX = 0;
        this.moveSelectionDeltaY = 0;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // ignore
        }
        this.scheduleDraw();
        return;
      }
      this.activeSelectionOp = selOp;
      this.isLassoSelecting = true;
      this.lassoPointerId = ev.pointerId;
      this.lassoPoints = [{ x: pt.x, y: pt.y }];
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.syncAntsTimer();
      this.scheduleDraw();
      return;
    }

    if (this.tool === "poly-lasso" && ev.button === 0) {
      ev.preventDefault();
      let pt = this.cssToDoc(css.x, css.y);
      if (this.polyLassoPoints.length === 0) {
        this.activeSelectionOp = this.resolveSelectionOp(ev);
      } else if (ev.shiftKey) {
        pt = this.snapAngle45(this.polyLassoPoints[this.polyLassoPoints.length - 1], pt);
      }
      // Double-clicking with an active selection and fewer than 3 vertices cancels & deselects (Photoshop-style)
      if (ev.detail >= 2 && this.polyLassoPoints.length < 3) {
        this.polyLassoPoints = [];
        this.polyLassoCursor = null;
        this.lastCloseLoopReady = false;
        if (this.selectionRect && this.activeSelectionOp === "replace") {
          this.clearActiveSelection();
        } else {
          this.syncAntsTimer();
          this.scheduleDraw();
        }
        return;
      }
      // Double-click or clicking back on the starting vertex closes and commits the polygon!
      if (this.polyLassoPoints.length >= 3) {
        const firstCss = this.docToCss(this.polyLassoPoints[0].x, this.polyLassoPoints[0].y);
        const screenDist = Math.hypot(css.x - firstCss.x, css.y - firstCss.y);
        if (ev.detail >= 2 || screenDist <= 10) {
          this.commitPolyLasso();
          return;
        }
      }
      this.polyLassoPoints.push({ x: pt.x, y: pt.y });
      this.polyLassoCursor = { x: pt.x, y: pt.y };
      this.syncAntsTimer();
      this.scheduleDraw();
      return;
    }

    if (this.tool === "wand" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const selOp = this.resolveSelectionOp(ev);
      if (
        selOp === "replace" &&
        (pt.x < 0 || pt.y < 0 || pt.x >= this.doc.width || pt.y >= this.doc.height)
      ) {
        if (this.selectionRect) {
          this.clearActiveSelection();
        }
        return;
      }
      void this.callbacks.onWandSelect(Math.round(pt.x), Math.round(pt.y), selOp);
      return;
    }

    if (
      ev.button === 0 &&
      ev.altKey &&
      supportsAltQuickEyedropper(this.tool)
    ) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const ix = Math.max(0, Math.min(this.doc.width - 1, Math.floor(pt.x)));
      const iy = Math.max(0, Math.min(this.doc.height - 1, Math.floor(pt.y)));
      this.isSamplingColor = true;
      this.samplePointerId = ev.pointerId;
      this.sampleBackground = false;
      this.sampleThrottleTs = performance.now();
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      void Promise.resolve(this.callbacks.onSampleColor(ix, iy, { background: false })).then((hex) => {
        if (typeof hex === "string" && this.isSamplingColor) {
          this.sampleLiveColor = hex;
          this.scheduleDraw();
        }
      });
      return;
    }

    if (this.tool === "bucket" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      void this.callbacks.onBucketFill?.(Math.round(pt.x), Math.round(pt.y));
      return;
    }

    if (this.tool === "gradient" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      this.isDraggingGradient = true;
      this.gradientPointerId = ev.pointerId;
      this.gradientStart = { x: pt.x, y: pt.y };
      this.gradientEnd = { x: pt.x, y: pt.y };
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.scheduleDraw();
      return;
    }

    if (this.tool === "crop" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const sx = Math.max(0, Math.min(this.doc.width, Math.round(pt.x)));
      const sy = Math.max(0, Math.min(this.doc.height, Math.round(pt.y)));
      const hit = this.hitTestCropHandle(ev.clientX, ev.clientY);
      this.isCropping = true;
      this.cropPointerId = ev.pointerId;
      this.cropStartDocX = sx;
      this.cropStartDocY = sy;
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;
      if (hit && this.cropRect) {
        this.cropMode = hit;
        this.cropOriginRect = { ...this.cropRect };
        this.cropPendingCreateOrigin = null;
        this.cropCreateDragged = true;
      } else {
        // Require >= 4px drag before replacing an existing crop box so accidental outside clicks never wipe it
        this.cropMode = "create";
        this.cropOriginRect = null;
        this.cropPendingCreateOrigin = this.cropRect ? { ...this.cropRect } : null;
        this.cropCreateDragged = false;
      }
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.scheduleDraw();
      return;
    }

    if (this.tool === "eyedropper" && ev.button === 0 && ev.shiftKey && this.onPin) {
      const pt = this.cssToDoc(css.x, css.y);
      this.onPin(Math.floor(pt.x),Math.floor(pt.y));return;
    }
    if (this.tool === "eyedropper" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const ix = Math.max(0, Math.min(this.doc.width - 1, Math.floor(pt.x)));
      const iy = Math.max(0, Math.min(this.doc.height - 1, Math.floor(pt.y)));
      this.isSamplingColor = true;
      this.samplePointerId = ev.pointerId;
      this.sampleBackground = ev.altKey;
      this.sampleThrottleTs = performance.now();
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      void Promise.resolve(this.callbacks.onSampleColor(ix, iy, { background: ev.altKey })).then((hex) => {
        if (typeof hex === "string" && this.isSamplingColor) {
          this.sampleLiveColor = hex;
          this.scheduleDraw();
        }
      });
      return;
    }

    if (this.tool === "text" && ev.button === 0) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      // Photoshop parity: clicking an existing visible text layer with Type (T) enters live edit
      // instead of spawning a stacked duplicate "New Title" on top of it!
      const hitText = this.layerBoxes.find(
        (b) =>
          b.visible &&
          b.kind === "text" &&
          pt.x >= b.x &&
          pt.x <= b.x + b.width &&
          pt.y >= b.y &&
          pt.y <= b.y + b.height
      );
      if (hitText) {
        this.callbacks.onDoubleClickLayer?.(hitText.id);
        return;
      }
      void this.callbacks.onPlaceText(Math.round(pt.x), Math.round(pt.y));
      return;
    }

    if (this.tool === "pen" && ev.button === 0) {
      ev.preventDefault();
      let pt = this.cssToDoc(css.x, css.y);
      // Close loop when clicking back on the starting anchor (>= 3 anchors)
      if (this.draftPathPoints.length >= 3) {
        const firstCss = this.docToCss(this.draftPathPoints[0].x, this.draftPathPoints[0].y);
        if (Math.hypot(css.x - firstCss.x, css.y - firstCss.y) <= 10) {
          this.lastCloseLoopReady = false;
          this.callbacks.onClosePath?.();
          this.updateCursorStyle();
          return;
        }
      }
      if (ev.shiftKey && this.draftPathPoints.length > 0) {
        const prev = this.draftPathPoints[this.draftPathPoints.length - 1];
        pt = this.snapAngle45(prev, pt);
      }
      const anchor = { x: Math.round(pt.x), y: Math.round(pt.y) };
      this.callbacks.onAddPathPoint(anchor);
      this.isDraggingPenHandle = true;
      this.penPointerId = ev.pointerId;
      this.penAnchorDoc = anchor;
      this.penBrokeCusp = ev.altKey;
      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // ignore
      }
      this.scheduleDraw();
      return;
    }

    if ((this.tool === "clone" || this.tool === "heal") && ev.button === 0 && ev.altKey) {
      ev.preventDefault();
      const pt = this.cssToDoc(css.x, css.y);
      const src = { x: Math.round(pt.x), y: Math.round(pt.y) };
      this.cloneSource = src;
      this.cloneAlignedOffset = null;
      this.callbacks.onSetCloneSource(src);
      this.scheduleDraw();
      return;
    }

    if (this.isPaintTool() && ev.button === 0) {
      ev.preventDefault();
      const rawPt = this.cssToDoc(css.x, css.y);
      const wrapOff = this.computeWrapStrokeOffset(rawPt);
      const pt = this.applyWrapOffset(rawPt, wrapOff.ox, wrapOff.oy);
      const pressure = this.extractPressure(ev);
      const timeMs = Math.round(ev.timeStamp);
      const altInverted =
        (this.tool === "dodge" || this.tool === "burn") && ev.altKey;

      // H13: Queue new strokes whenever a previous stroke is committing OR a previously
      // released queued stroke is awaiting paint.begin so rapid multi-stroke hatching never drops!
      const canQueueNow =
        this.paintCommitting ||
        (this.paintStarting && this.paintPointerId === null) ||
        this.queuedStrokes.length > 0;
      if (canQueueNow) {
        const tail = this.queuedStrokes[this.queuedStrokes.length - 1];
        if ((tail && !tail.finished) || this.queuedStrokes.length >= 8) return;
        // Preserve Shift+click straight-line continuation & clone offset on queued strokes too!
        let prevEnd: { x: number; y: number } | null = null;
        if (ev.shiftKey) {
          if (tail && tail.tool === this.tool) {
            const lp = tail.points.length > 0 ? tail.points[tail.points.length - 1] : tail.startCoord;
            prevEnd = { x: lp.x, y: lp.y };
          } else if (this.recordedStrokePoints.length > 0 && this.activeStrokeTool === this.tool) {
            const lp = this.recordedStrokePoints[this.recordedStrokePoints.length - 1];
            prevEnd = { x: lp.x, y: lp.y };
          } else if (
            this.lastPaintDoc !== null &&
            this.lastPaintDoc.tool === this.tool &&
            this.lastPaintDoc.layerId === this.activeLayerId
          ) {
            prevEnd = { x: this.lastPaintDoc.x, y: this.lastPaintDoc.y };
          }
        }
        const qStart = prevEnd ?? pt;
        const qCoord: PaintCoord = {
          x: qStart.x,
          y: qStart.y,
          pressure,
          xtilt: (ev.tiltX || 0) / 90,
          ytilt: (ev.tiltY || 0) / 90,
          timeMs,
        };
        const qPoints: PaintCoord[] = [];
        const qProvisional: Array<{ x: number; y: number }> = [{ x: qStart.x, y: qStart.y }];
        if (prevEnd) {
          const dist = Math.hypot(pt.x - qStart.x, pt.y - qStart.y);
          const steps = Math.max(2, Math.min(240, Math.ceil(dist / Math.max(1, this.brushSize * 0.25))));
          for (let s = 1; s <= steps; s++) {
            const t = s / steps;
            const interp: PaintCoord = {
              x: qStart.x + (pt.x - qStart.x) * t,
              y: qStart.y + (pt.y - qStart.y) * t,
              pressure,
              xtilt: qCoord.xtilt,
              ytilt: qCoord.ytilt,
              timeMs: timeMs + s,
            };
            qPoints.push(interp);
            qProvisional.push({ x: interp.x, y: interp.y });
          }
        }
        let queuedCloneSource: { x: number; y: number } | null = null;
        if (this.tool === "clone" || this.tool === "heal") {
          this.cloneStrokeStartDoc = { x: qStart.x, y: qStart.y };
          const aligned = computeAlignedCloneSource({
            cloneSource: this.cloneSource,
            cloneAligned: this.cloneAligned,
            existingOffset: this.cloneAlignedOffset,
            strokeStart: qStart,
          });
          this.cloneAlignedOffset = aligned.nextOffset;
          queuedCloneSource = aligned.effectiveSource;
        }
        this.queuedStrokes.push({
          pointerId: ev.pointerId,
          tool: this.tool,
          colorHex: this.samplePrevColor,
          cloneSource: queuedCloneSource,
          cloneAligned: this.cloneAligned,
          startCoord: qCoord,
          altInverted,
          brushSize: this.brushSize,
          points: qPoints,
          finished: false,
          axisStart: { x: pt.x, y: pt.y },
          axisLocked: null,
          lastTimeMs: ev.timeStamp,
          stabX: pt.x,
          stabY: pt.y,
          wrapOffsetX: wrapOff.ox,
          wrapOffsetY: wrapOff.oy,
        });
        this.provisionalStroke = qProvisional;
        try {
          this.glCanvas.setPointerCapture(ev.pointerId);
        } catch {
          // synthetic pointer events may omit capture
        }
        this.scheduleDraw();
        return;
      }

      if (this.isPainting || this.paintStarting) return;

      this.wrapStrokeOffsetX = wrapOff.ox;
      this.wrapStrokeOffsetY = wrapOff.oy;

      // Photoshop / GIMP Shift+Click straight-line stroke from previous stroke endpoint
      const isShiftLine =
        ev.shiftKey &&
        this.lastPaintDoc !== null &&
        this.lastPaintDoc.tool === this.tool &&
        this.lastPaintDoc.layerId === this.activeLayerId;

      const startPt = isShiftLine ? { x: this.lastPaintDoc!.x, y: this.lastPaintDoc!.y } : pt;
      const coord: PaintCoord = {
        x: startPt.x,
        y: startPt.y,
        pressure,
        xtilt: (ev.tiltX || 0) / 90,
        ytilt: (ev.tiltY || 0) / 90,
        timeMs,
      };

      // Clone/Heal live offset crosshair tracking & integer-aligned per-stroke source computation
      let directCloneSource: { x: number; y: number } | null = null;
      if (this.tool === "clone" || this.tool === "heal") {
        this.cloneStrokeStartDoc = { x: startPt.x, y: startPt.y };
        const aligned = computeAlignedCloneSource({
          cloneSource: this.cloneSource,
          cloneAligned: this.cloneAligned,
          existingOffset: this.cloneAlignedOffset,
          strokeStart: startPt,
        });
        this.cloneAlignedOffset = aligned.nextOffset;
        directCloneSource = aligned.effectiveSource;
      }

      this.paintStarting = true;
      this.paintPointerId = ev.pointerId;
      this.pendingPaintPoints = [];
      this.stabX = pt.x;
      this.stabY = pt.y;
      this.lastStabTimeMs = ev.timeStamp;
      this.paintAxisStartDoc = { x: pt.x, y: pt.y };
      this.paintAxisLocked = null;
      this.recordedStrokePoints = [coord];
      this.provisionalStroke = [{ x: startPt.x, y: startPt.y }];

      if (isShiftLine) {
        const dist = Math.hypot(pt.x - startPt.x, pt.y - startPt.y);
        const steps = Math.max(2, Math.min(240, Math.ceil(dist / Math.max(1, this.brushSize * 0.25))));
        for (let s = 1; s <= steps; s++) {
          const t = s / steps;
          const interp: PaintCoord = {
            x: startPt.x + (pt.x - startPt.x) * t,
            y: startPt.y + (pt.y - startPt.y) * t,
            pressure,
            xtilt: coord.xtilt,
            ytilt: coord.ytilt,
            timeMs: timeMs + s,
          };
          this.pendingPaintPoints.push(interp);
          this.recordedStrokePoints.push(interp);
          this.provisionalStroke.push({ x: interp.x, y: interp.y });
        }
      }

      try {
        this.glCanvas.setPointerCapture(ev.pointerId);
      } catch {
        // synthetic pointer events may omit capture
      }
      this.scheduleDraw();

      this.activeStrokeTool = this.tool;
      this.paintBeginPromise = this.callbacks
        .onStrokeBegin(coord, {
          altInverted,
          brushSize: this.brushSize,
          paintTool: this.tool,
          cloneSource: directCloneSource,
          cloneAligned: this.cloneAligned,
        })
        .then((accepted) => {
          this.paintBeginPromise = null;
          if (!this.paintStarting) {
            if (accepted) {
              void this.callbacks.onStrokeCancel();
            }
            return false;
          }
          this.paintStarting = false;
          if (!accepted) {
            this.isPainting = false;
            this.provisionalStroke = [];
            this.pendingPaintPoints = [];
            this.releaseCaptureSafe(this.paintPointerId);
            this.paintPointerId = null;
            this.scheduleDraw();
            return false;
          }
          this.isPainting = true;
          if (this.pendingPaintPoints.length > 0) {
            void this.flushPaintQueue();
          }
          return true;
        });
    }
  };

  private onPointerMove = (ev: PointerEvent): void => {
    const css = this.clientToCss(ev.clientX, ev.clientY);
    const pt = this.cssToDoc(css.x, css.y);
    this.cursorDocX = pt.x;
    this.cursorDocY = pt.y;
    let modifiersChanged = false;
    if (this.altMeasureHeld !== ev.altKey && !this.isMoving && !this.isPainting && !this.paintStarting) {
      this.altMeasureHeld = ev.altKey;
      modifiersChanged = true;
    }
    if (this.shiftHeld !== ev.shiftKey) {
      this.shiftHeld = ev.shiftKey;
      modifiersChanged = true;
    }

    // Live Ctrl+Option+Drag Brush Size & Hardness Scrub HUD
    if (this.isScrubbingBrush && ev.pointerId === this.brushScrubPointerId) {
      const dx = ev.clientX - this.brushScrubStartClientX;
      const dy = this.brushScrubStartClientY - ev.clientY; // up = harder, down = softer
      const nextSize = Math.max(
        1,
        Math.min(1000, Math.round(this.brushScrubOriginSize * Math.exp(dx * 0.009)))
      );
      const nextHardness = Math.max(
        0,
        Math.min(1, Math.round((this.brushScrubOriginHardness + dy * 0.005) * 100) / 100)
      );
      this.brushSize = nextSize;
      this.brushHardness = nextHardness;
      this.callbacks.onBrushScrubChange?.(nextSize, nextHardness);
      this.scheduleDraw();
      return;
    }

    // Live Eyedropper / Quick-Eyedropper drag-scrub sampling with loupe
    if (this.isSamplingColor && ev.pointerId === this.samplePointerId && this.doc) {
      const now = performance.now();
      if (now - this.sampleThrottleTs >= 32) {
        this.sampleThrottleTs = now;
        const ix = Math.max(0, Math.min(this.doc.width - 1, Math.floor(pt.x)));
        const iy = Math.max(0, Math.min(this.doc.height - 1, Math.floor(pt.y)));
        void Promise.resolve(
          this.callbacks.onSampleColor(ix, iy, {
            background: this.sampleBackground,
            previewOnly: true,
          })
        ).then((hex) => {
          if (typeof hex === "string" && this.isSamplingColor) {
            this.sampleLiveColor = hex;
            this.scheduleDraw();
          }
        });
      }
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    // Pen tool Bezier handle pull on pointerdown + drag
    if (this.isDraggingPenHandle && ev.pointerId === this.penPointerId && this.penAnchorDoc) {
      const anchor = this.penAnchorDoc;
      const dx = pt.x - anchor.x;
      const dy = pt.y - anchor.y;
      if (Math.hypot(dx, dy) * this.zoom >= 4) {
        if (ev.altKey) this.penBrokeCusp = true;
        const outX = Math.round(pt.x);
        const outY = Math.round(pt.y);
        const updated: DraftPathPoint = this.penBrokeCusp
          ? {
              x: anchor.x,
              y: anchor.y,
              handleInX: anchor.x,
              handleInY: anchor.y,
              handleOutX: outX,
              handleOutY: outY,
            }
          : {
              x: anchor.x,
              y: anchor.y,
              handleInX: Math.round(anchor.x - dx),
              handleInY: Math.round(anchor.y - dy),
              handleOutX: outX,
              handleOutY: outY,
            };
        this.callbacks.onUpdateLastPathPoint?.(updated);
      }
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isZoomPressing && ev.pointerId === this.zoomPointerId) {
      const dx = ev.clientX - this.zoomStartClientX;
      if (this.zoomScrubbed || Math.abs(dx) >= 4) {
        this.zoomScrubbed = true;
        const nextZoom = Math.max(
          0.05,
          Math.min(16.0, this.zoomStartScale * Math.exp(dx * 0.0085))
        );
        const prevCss = this.docToCss(this.zoomStartDocX, this.zoomStartDocY);
        this.zoom = nextZoom;
        const newCss = this.docToCss(this.zoomStartDocX, this.zoomStartDocY);
        const delta = this.screenDeltaToViewDelta(prevCss.x - newCss.x, prevCss.y - newCss.y);
        this.panX += delta.dx;
        this.panY += delta.dy;
        this.updateCursorStyle();
        this.emitViewport();
        this.requestVisibleTiles();
        this.scheduleDraw();
      }
      return;
    }

    if (this.draggingDirectHandle && this.directHandle && ev.pointerId === this.directHandlePointerId) {
      this.directHandle = { ...this.directHandle, x: pt.x, y: pt.y };
      this.callbacks.onDirectHandleMove?.(this.directHandle.kind, pt.x, pt.y);
      this.scheduleDraw();
      return;
    }

    if (this.isDraggingSplit && ev.pointerId === this.splitPointerId) {
      this.splitRatio = Math.max(
        0.04,
        Math.min(0.96, css.x / Math.max(1, this.cssWidth))
      );
      this.scheduleDraw();
      return;
    }

    if (this.isRotatingLayer && ev.pointerId === this.rotatePointerId && this.activeLayerBounds) {
      const cx = this.activeLayerBounds.x + this.activeLayerBounds.width * 0.5;
      const cy = this.activeLayerBounds.y + this.activeLayerBounds.height * 0.5;
      const curAngle = Math.atan2(pt.y - cy, pt.x - cx);
      let deg = ((curAngle - this.rotateStartAngle) * 180) / Math.PI;
      while (deg > 180) deg -= 360;
      while (deg < -180) deg += 360;
      if (ev.shiftKey) {
        deg = Math.round(deg / 15) * 15;
      } else {
        deg = Math.round(deg * 2) / 2;
      }
      this.rotateDeltaDeg = deg;
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isLassoSelecting && ev.pointerId === this.lassoPointerId) {
      const last = this.lassoPoints[this.lassoPoints.length - 1];
      const minDist = Math.max(2, 3 / Math.max(this.zoom, 0.25));
      if (!last || Math.hypot(pt.x - last.x, pt.y - last.y) >= minDist) {
        if (this.tool === "object-select" || (this.selectionRect &&
          (this.tool === "patch" || this.tool === "content-move"))) this.lassoPoints.length = 1;
        if (this.lassoPoints.length >= 4095 && isGuidedTool(this.tool)) {
          this.lassoPoints = this.lassoPoints.filter((_, i) => i % 2 === 0);
        }
        this.lassoPoints.push({ x: pt.x, y: pt.y });
        this.emitViewport();
        this.scheduleDraw();
      }
      return;
    }

    if (this.isPanning && ev.pointerId === this.panPointerId) {
      const delta = this.screenDeltaToViewDelta(
        ev.clientX - this.panStartX,
        ev.clientY - this.panStartY
      );
      this.panX = this.panOriginX + delta.dx;
      this.panY = this.panOriginY + delta.dy;
      this.emitViewport();
      this.requestVisibleTiles();
      this.scheduleDraw();
      return;
    }

    if (this.isResizingLayer && ev.pointerId === this.resizePointerId && this.resizeOriginBounds && this.resizeHandle) {
      const o = this.resizeOriginBounds;
      const ddx = pt.x - this.resizeStartDocX;
      const ddy = pt.y - this.resizeStartDocY;
      let x1 = o.x;
      let y1 = o.y;
      let x2 = o.x + o.width;
      let y2 = o.y + o.height;
      const h = this.resizeHandle;
      if (ev.altKey) {
        // Option scales symmetrically from layer center!
        const cx = o.x + o.width * 0.5;
        const cy = o.y + o.height * 0.5;
        const halfW = h.includes("w")
          ? Math.max(2, o.width * 0.5 - ddx)
          : h.includes("e")
          ? Math.max(2, o.width * 0.5 + ddx)
          : o.width * 0.5;
        const halfH = h.includes("n")
          ? Math.max(2, o.height * 0.5 - ddy)
          : h.includes("s")
          ? Math.max(2, o.height * 0.5 + ddy)
          : o.height * 0.5;
        x1 = cx - halfW;
        x2 = cx + halfW;
        y1 = cy - halfH;
        y2 = cy + halfH;
      } else {
        if (h.includes("w")) x1 = Math.min(x2 - 4, o.x + ddx);
        if (h.includes("e")) x2 = Math.max(x1 + 4, o.x + o.width + ddx);
        if (h.includes("n")) y1 = Math.min(y2 - 4, o.y + ddy);
        if (h.includes("s")) y2 = Math.max(y1 + 4, o.y + o.height + ddy);
      }
      if (ev.shiftKey && h.length === 2 && o.width > 0 && o.height > 0) {
        // Respond smoothly to BOTH horizontal AND vertical corner drag!
        const rawW = Math.max(4, x2 - x1);
        const rawH = Math.max(4, y2 - y1);
        const scale = Math.max(rawW / o.width, rawH / o.height);
        const nextW = Math.max(4, o.width * scale);
        const nextH = Math.max(4, o.height * scale);
        if (ev.altKey) {
          const cx = o.x + o.width * 0.5;
          const cy = o.y + o.height * 0.5;
          x1 = cx - nextW * 0.5;
          x2 = cx + nextW * 0.5;
          y1 = cy - nextH * 0.5;
          y2 = cy + nextH * 0.5;
        } else {
          if (h.includes("w")) x1 = x2 - nextW;
          else x2 = x1 + nextW;
          if (h.includes("n")) y1 = y2 - nextH;
          else y2 = y1 + nextH;
        }
      }
      this.resizePreviewBounds = {
        x: Math.round(x1),
        y: Math.round(y1),
        width: Math.max(4, Math.round(x2 - x1)),
        height: Math.max(4, Math.round(y2 - y1)),
      };
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isMovingSelection && ev.pointerId === this.moveSelectionPointerId) {
      let dx = Math.round(pt.x - this.moveSelectionStartDocX);
      let dy = Math.round(pt.y - this.moveSelectionStartDocY);
      if (ev.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) dy = 0;
        else dx = 0;
      }
      this.moveSelectionDeltaX = dx;
      this.moveSelectionDeltaY = dy;
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isDrawingShape && ev.pointerId === this.shapePointerId) {
      if (this.spaceHeld) {
        const sdx = pt.x - this.dragLastDocX;
        const sdy = pt.y - this.dragLastDocY;
        this.shapeStartDocX += sdx;
        this.shapeStartDocY += sdy;
        this.shapeCurDocX += sdx;
        this.shapeCurDocY += sdy;
      } else {
        this.shapeCurDocX = pt.x;
        this.shapeCurDocY = pt.y;
      }
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;
      this.shapeConstrained = ev.shiftKey;
      this.shapeFromCenter = ev.altKey;
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isMoving && ev.pointerId === this.movePointerId) {
      if (Boolean(this.callbacks.onDuplicateMoveCommit)) {
        this.moveDuplicateMode = ev.altKey;
      }
      let dx = Math.round(pt.x - this.moveStartDocX);
      let dy = Math.round(pt.y - this.moveStartDocY);
      let shiftLockAxis: "x" | "y" | null = null;
      if (ev.shiftKey) {
        if (Math.abs(dx) >= Math.abs(dy)) {
          dy = 0;
          shiftLockAxis = "y";
        } else {
          dx = 0;
          shiftLockAxis = "x";
        }
      }
      this.snapGuideX = null;
      this.snapGuideY = null;
      this.snapBadges = [];
      if ((!ev.altKey || this.moveDuplicateMode) && this.doc && this.activeLayerBounds) {
        const snapDoc = Math.max(3, 6 / Math.max(this.zoom, 0.25));
        const b = this.activeLayerBounds;
        const candX: number[] = [0, this.doc.width * 0.5, this.doc.width];
        const candY: number[] = [0, this.doc.height * 0.5, this.doc.height];
        if(!this.overlays.snapCanvas){candX.length=0;candY.length=0;}
        if(this.overlays.snapGrid){
          const gap=this.overlays.spacing;
          for(const p of [b.x+dx,b.x+dx+b.width/2,b.x+dx+b.width]) candX.push(Math.round(p/gap)*gap);
          for(const p of [b.y+dy,b.y+dy+b.height/2,b.y+dy+b.height]) candY.push(Math.round(p/gap)*gap);
        }
        if(this.overlays.snapGuides) for (const g of this.guides) {
          if (g.axis === "v") candX.push(g.pos);
          else candY.push(g.pos);
        }
        const visibleSiblings: CanvasLayerBox[] = [];
        if(this.overlays.snapLayers) for (const other of this.layerBoxes) {
          if (!other.visible || other.id === this.activeLayerId || other.kind === "group") continue;
          visibleSiblings.push(other);
          candX.push(other.x, other.x + other.width * 0.5, other.x + other.width);
          candY.push(other.y, other.y + other.height * 0.5, other.y + other.height);
        }
        if (shiftLockAxis !== "x") {
          const curLeft = b.x + dx;
          const curMidX = b.x + dx + b.width * 0.5;
          const curRight = b.x + dx + b.width;
          let bestXDist = snapDoc + 1;
          for (const target of candX) {
            for (const [edge, offset] of [
              [curMidX, b.width * 0.5],
              [curLeft, 0],
              [curRight, b.width],
            ] as const) {
              const dist = Math.abs(edge - target);
              if (dist <= snapDoc && dist < bestXDist) {
                bestXDist = dist;
                dx = Math.round(target - offset - b.x);
                this.snapGuideX = target;
              }
            }
          }
        }
        if (shiftLockAxis !== "y") {
          const curTop = b.y + dy;
          const curMidY = b.y + dy + b.height * 0.5;
          const curBottom = b.y + dy + b.height;
          let bestYDist = snapDoc + 1;
          for (const target of candY) {
            for (const [edge, offset] of [
              [curMidY, b.height * 0.5],
              [curTop, 0],
              [curBottom, b.height],
            ] as const) {
              const dist = Math.abs(edge - target);
              if (dist <= snapDoc && dist < bestYDist) {
                bestYDist = dist;
                dy = Math.round(target - offset - b.y);
                this.snapGuideY = target;
              }
            }
          }
        }
        // Figma-style live spacing measurements to nearest horizontal & vertical siblings
        const finalL = b.x + dx;
        const finalR = finalL + b.width;
        const finalT = b.y + dy;
        const finalB = finalT + b.height;
        let nearestHGap: { x1: number; y1: number; x2: number; y2: number; px: number } | null = null;
        let nearestVGap: { x1: number; y1: number; x2: number; y2: number; px: number } | null = null;
        for (const other of visibleSiblings) {
          const oL = other.x;
          const oR = other.x + other.width;
          const oT = other.y;
          const oB = other.y + other.height;
          const overlapYTop = Math.max(finalT, oT);
          const overlapYBot = Math.min(finalB, oB);
          if (overlapYBot > overlapYTop) {
            const midY = (overlapYTop + overlapYBot) * 0.5;
            if (finalL >= oR) {
              const gap = Math.round(finalL - oR);
              if (gap > 0 && gap < 600 && (!nearestHGap || gap < nearestHGap.px)) {
                nearestHGap = { x1: oR, y1: midY, x2: finalL, y2: midY, px: gap };
              }
            } else if (oL >= finalR) {
              const gap = Math.round(oL - finalR);
              if (gap > 0 && gap < 600 && (!nearestHGap || gap < nearestHGap.px)) {
                nearestHGap = { x1: finalR, y1: midY, x2: oL, y2: midY, px: gap };
              }
            }
          }
          const overlapXLeft = Math.max(finalL, oL);
          const overlapXRight = Math.min(finalR, oR);
          if (overlapXRight > overlapXLeft) {
            const midX = (overlapXLeft + overlapXRight) * 0.5;
            if (finalT >= oB) {
              const gap = Math.round(finalT - oB);
              if (gap > 0 && gap < 600 && (!nearestVGap || gap < nearestVGap.px)) {
                nearestVGap = { x1: midX, y1: oB, x2: midX, y2: finalT, px: gap };
              }
            } else if (oT >= finalB) {
              const gap = Math.round(oT - finalB);
              if (gap > 0 && gap < 600 && (!nearestVGap || gap < nearestVGap.px)) {
                nearestVGap = { x1: midX, y1: finalB, x2: midX, y2: oT, px: gap };
              }
            }
          }
        }
        if (nearestHGap) this.snapBadges.push(nearestHGap);
        if (nearestVGap) this.snapBadges.push(nearestVGap);
      }
      this.moveDeltaX = dx;
      this.moveDeltaY = dy;
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.draggingGuideId && ev.pointerId === this.guidePointerId) {
      const g = this.guides.find((item) => item.id === this.draggingGuideId);
      if (g) {
        g.pos = Math.round(g.axis === "h" ? pt.y : pt.x);
      }
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isDraggingGradient && ev.pointerId === this.gradientPointerId && this.gradientStart) {
      let gx = pt.x;
      let gy = pt.y;
      if (ev.shiftKey) {
        const snapped = this.snapAngle45(this.gradientStart, { x: gx, y: gy });
        gx = snapped.x;
        gy = snapped.y;
      }
      this.gradientEnd = { x: gx, y: gy };
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.tool === "poly-lasso" && this.polyLassoPoints.length > 0) {
      const nextPt = ev.shiftKey
        ? this.snapAngle45(this.polyLassoPoints[this.polyLassoPoints.length - 1], pt)
        : pt;
      this.polyLassoCursor = { x: nextPt.x, y: nextPt.y };
      const firstCss = this.docToCss(this.polyLassoPoints[0].x, this.polyLassoPoints[0].y);
      this.lastCloseLoopReady =
        this.polyLassoPoints.length >= 3 && Math.hypot(css.x - firstCss.x, css.y - firstCss.y) <= 10;
      this.updateCursorStyle();
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isRectSelecting && ev.pointerId === this.rectSelectPointerId) {
      if (this.spaceHeld) {
        // Photoshop parity: hold Space mid-drag to reposition marquee smoothly!
        const sdx = pt.x - this.dragLastDocX;
        const sdy = pt.y - this.dragLastDocY;
        this.rectStartDocX += sdx;
        this.rectStartDocY += sdy;
        this.rectCurDocX += sdx;
        this.rectCurDocY += sdy;
      } else {
        if (!ev.shiftKey) this.rectAllowShiftConstrain = true;
        if (!ev.altKey) this.rectAllowAltCenter = true;
        this.rectConstrained = this.rectAllowShiftConstrain && ev.shiftKey;
        this.rectFromCenter = this.rectAllowAltCenter && ev.altKey;
        this.rectCurDocX = pt.x;
        this.rectCurDocY = pt.y;
      }
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    if (this.isCropping && ev.pointerId === this.cropPointerId && this.doc) {
      const padX = Math.round(this.doc.width * 0.5);
      const padY = Math.round(this.doc.height * 0.5);
      const minX = -padX;
      const maxX = this.doc.width + padX;
      const minY = -padY;
      const maxY = this.doc.height + padY;

      if (this.spaceHeld && this.cropRect) {
        const sdx = Math.round(pt.x - this.dragLastDocX);
        const sdy = Math.round(pt.y - this.dragLastDocY);
        this.cropStartDocX += sdx;
        this.cropStartDocY += sdy;
        if (this.cropOriginRect) {
          this.cropOriginRect = {
            ...this.cropOriginRect,
            x: Math.max(minX, Math.min(maxX - this.cropOriginRect.width, this.cropOriginRect.x + sdx)),
            y: Math.max(minY, Math.min(maxY - this.cropOriginRect.height, this.cropOriginRect.y + sdy)),
          };
        }
        this.cropRect = {
          ...this.cropRect,
          x: Math.max(minX, Math.min(maxX - this.cropRect.width, this.cropRect.x + sdx)),
          y: Math.max(minY, Math.min(maxY - this.cropRect.height, this.cropRect.y + sdy)),
        };
        this.dragLastDocX = pt.x;
        this.dragLastDocY = pt.y;
        this.callbacks.onCropRectChange(this.cropRect);
        this.emitViewport();
        this.scheduleDraw();
        return;
      }
      this.dragLastDocX = pt.x;
      this.dragLastDocY = pt.y;

      const cx = Math.max(minX, Math.min(maxX, Math.round(pt.x)));
      const cy = Math.max(minY, Math.min(maxY, Math.round(pt.y)));
      if (this.cropMode === "create" || !this.cropOriginRect) {
        if (!this.cropCreateDragged) {
          if (Math.hypot(cx - this.cropStartDocX, cy - this.cropStartDocY) * this.zoom < 4) {
            return;
          }
          this.cropCreateDragged = true;
          this.cropPendingCreateOrigin = null;
        }
        const effectiveAspect = this.cropAspect ?? (ev.shiftKey ? 1 : null);
        let x: number;
        let y: number;
        let width: number;
        let height: number;
        if (ev.altKey) {
          const halfW = Math.max(2, Math.abs(cx - this.cropStartDocX));
          const halfH = effectiveAspect
            ? Math.max(2, Math.round(halfW / effectiveAspect))
            : Math.max(2, Math.abs(cy - this.cropStartDocY));
          x = Math.max(minX, this.cropStartDocX - halfW);
          y = Math.max(minY, this.cropStartDocY - halfH);
          width = Math.min(maxX - x, halfW * 2);
          height = Math.min(maxY - y, halfH * 2);
        } else {
          x = Math.min(this.cropStartDocX, cx);
          y = Math.min(this.cropStartDocY, cy);
          width = Math.max(1, Math.abs(cx - this.cropStartDocX));
          height = Math.max(1, Math.abs(cy - this.cropStartDocY));
          if (effectiveAspect && (width > 2 || height > 2)) {
            if (width / Math.max(1, height) >= effectiveAspect) {
              height = Math.max(1, Math.round(width / effectiveAspect));
            } else {
              width = Math.max(1, Math.round(height * effectiveAspect));
            }
            if (cx < this.cropStartDocX) x = this.cropStartDocX - width;
            if (cy < this.cropStartDocY) y = this.cropStartDocY - height;
          }
        }
        this.cropRect = {
          x: Math.max(minX, x),
          y: Math.max(minY, y),
          width: Math.max(1, Math.min(maxX - Math.max(minX, x), width)),
          height: Math.max(1, Math.min(maxY - Math.max(minY, y), height)),
        };
      } else {
        const o = this.cropOriginRect;
        const ddx = Math.round(pt.x) - this.cropStartDocX;
        const ddy = Math.round(pt.y) - this.cropStartDocY;
        let x1 = o.x;
        let y1 = o.y;
        let x2 = o.x + o.width;
        let y2 = o.y + o.height;
        const effectiveAspect =
          this.cropAspect ?? (ev.shiftKey && o.height > 0 ? o.width / o.height : null);

        if (this.cropMode === "move") {
          const mx = Math.max(minX - o.x, Math.min(maxX - (o.x + o.width), ddx));
          const my = Math.max(minY - o.y, Math.min(maxY - (o.y + o.height), ddy));
          x1 = o.x + mx;
          y1 = o.y + my;
          x2 = x1 + o.width;
          y2 = y1 + o.height;
        } else {
          if (ev.altKey) {
            const centerX = o.x + o.width * 0.5;
            const centerY = o.y + o.height * 0.5;
            const hw = this.cropMode.includes("w")
              ? Math.max(2, o.width * 0.5 - ddx)
              : this.cropMode.includes("e")
              ? Math.max(2, o.width * 0.5 + ddx)
              : o.width * 0.5;
            const hh = this.cropMode.includes("n")
              ? Math.max(2, o.height * 0.5 - ddy)
              : this.cropMode.includes("s")
              ? Math.max(2, o.height * 0.5 + ddy)
              : o.height * 0.5;
            x1 = centerX - hw;
            x2 = centerX + hw;
            y1 = centerY - hh;
            y2 = centerY + hh;
          } else {
            if (this.cropMode.includes("w")) x1 = Math.max(minX, Math.min(x2 - 4, o.x + ddx));
            if (this.cropMode.includes("e")) x2 = Math.min(maxX, Math.max(x1 + 4, o.x + o.width + ddx));
            if (this.cropMode.includes("n")) y1 = Math.max(minY, Math.min(y2 - 4, o.y + ddy));
            if (this.cropMode.includes("s")) y2 = Math.min(maxY, Math.max(y1 + 4, o.y + o.height + ddy));
          }
          // Enforce locked aspect ratio across ALL 8 handles (corners AND edges!) + clamp bounds
          if (effectiveAspect) {
            const isEdgeH = this.cropMode === "n" || this.cropMode === "s";
            const isEdgeW = this.cropMode === "e" || this.cropMode === "w";
            if (isEdgeH) {
              const h = Math.max(4, y2 - y1);
              const w = Math.max(4, Math.round(h * effectiveAspect));
              const cxMid = o.x + o.width * 0.5;
              x1 = cxMid - w * 0.5;
              x2 = cxMid + w * 0.5;
            } else if (isEdgeW) {
              const w = Math.max(4, x2 - x1);
              const h = Math.max(4, Math.round(w / effectiveAspect));
              const cyMid = o.y + o.height * 0.5;
              y1 = cyMid - h * 0.5;
              y2 = cyMid + h * 0.5;
            } else {
              // Corner handle: respond to whichever axis moved further
              const rawW = Math.max(4, x2 - x1);
              const rawH = Math.max(4, y2 - y1);
              let w = rawW;
              let h = Math.max(4, Math.round(w / effectiveAspect));
              if (Math.abs(rawH - o.height) > Math.abs(rawW - o.width)) {
                h = rawH;
                w = Math.max(4, Math.round(h * effectiveAspect));
              }
              if (ev.altKey) {
                const cxMid = o.x + o.width * 0.5;
                const cyMid = o.y + o.height * 0.5;
                x1 = cxMid - w * 0.5;
                x2 = cxMid + w * 0.5;
                y1 = cyMid - h * 0.5;
                y2 = cyMid + h * 0.5;
              } else {
                if (this.cropMode.includes("w")) x1 = x2 - w;
                else x2 = x1 + w;
                if (this.cropMode.includes("n")) y1 = y2 - h;
                else y2 = y1 + h;
              }
            }
            // Clamp to expand bounds while preserving aspect ratio
            if (x1 < minX) {
              x1 = minX;
              const w = Math.max(4, x2 - x1);
              const h = Math.max(4, Math.round(w / effectiveAspect));
              if (this.cropMode.includes("n")) y1 = y2 - h;
              else y2 = y1 + h;
            }
            if (x2 > maxX) {
              x2 = maxX;
              const w = Math.max(4, x2 - x1);
              const h = Math.max(4, Math.round(w / effectiveAspect));
              if (this.cropMode.includes("n")) y1 = y2 - h;
              else y2 = y1 + h;
            }
            if (y1 < minY) {
              y1 = minY;
              const h = Math.max(4, y2 - y1);
              const w = Math.max(4, Math.round(h * effectiveAspect));
              if (this.cropMode.includes("w")) x1 = x2 - w;
              else x2 = x1 + w;
            }
            if (y2 > maxY) {
              y2 = maxY;
              const h = Math.max(4, y2 - y1);
              const w = Math.max(4, Math.round(h * effectiveAspect));
              if (this.cropMode.includes("w")) x1 = x2 - w;
              else x2 = x1 + w;
            }
          }
        }
        this.cropRect = {
          x: Math.round(x1),
          y: Math.round(y1),
          width: Math.max(4, Math.round(x2 - x1)),
          height: Math.max(4, Math.round(y2 - y1)),
        };
      }
      this.callbacks.onCropRectChange(this.cropRect);
      this.emitViewport();
      this.scheduleDraw();
      return;
    }

    this.lastHoverSplitDivider = false;
    this.lastHoverSelectionInterior = false;
    this.lastHoverMoveLayer = undefined;
    this.lastHoverTransformHandle = null;
    this.lastHoverCropHandle = null;
    this.lastHoverGuideAxis = null;
    this.lastHoverRulerAxis = null;
    this.lastHoverDirectHandle = false;
    this.lastCloseLoopReady = false;

    if (this.showRulers && (css.y <= 22 || css.x <= 22)) {
      if (css.y <= 22 && css.x > 22) this.lastHoverRulerAxis = "h";
      else if (css.x <= 22 && css.y > 22) this.lastHoverRulerAxis = "v";
      this.hoveredLayer = null;
      this.hoveredRotateCorner = false;
    } else if (this.directHandle) {
      const hCss = this.docToCss(this.directHandle.x, this.directHandle.y);
      if (Math.hypot(css.x - hCss.x, css.y - hCss.y) <= 14) {
        this.lastHoverDirectHandle = true;
      }
    }

    if (this.lastHoverRulerAxis === null && !this.lastHoverDirectHandle) {
      if (this.splitCompareActive && this.hitTestSplitDivider(ev.clientX) && !this.isPanning) {
        this.hoveredLayer = null;
        this.hoveredRotateCorner = false;
        this.lastHoverSplitDivider = true;
      } else if (this.tool === "move" && !this.spaceHeld && !this.isPanning) {
        // Check existing guide hover first
        const tolDoc = 5 / Math.max(this.zoom, 0.05);
        if(this.overlays.visible && !this.overlays.locked) for (const g of this.guides) {
          if (
            (g.axis === "h" && Math.abs(pt.y - g.pos) <= tolDoc) ||
            (g.axis === "v" && Math.abs(pt.x - g.pos) <= tolDoc)
          ) {
            this.lastHoverGuideAxis = g.axis;
            break;
          }
        }
        if (this.lastHoverGuideAxis) {
          this.hoveredLayer = null;
          this.hoveredRotateCorner = false;
        } else {
          const handleHit = this.hitTestTransformHandle(ev.clientX, ev.clientY);
          if (handleHit) {
            this.hoveredLayer = null;
            this.hoveredRotateCorner = false;
            this.lastHoverTransformHandle = handleHit;
          } else if (this.hitTestRotateCorner(ev.clientX, ev.clientY)) {
            this.hoveredLayer = null;
            this.hoveredRotateCorner = true;
          } else if (
            this.selectionRect &&
            this.pointInSelection(pt.x, pt.y) &&
            this.moveTargetMode !== "active-layer"
          ) {
            this.hoveredLayer = null;
            this.hoveredRotateCorner = false;
            this.lastHoverSelectionInterior = true;
          } else {
            this.hoveredRotateCorner = false;
            const hit = this.hitTestLayerAt(pt.x, pt.y);
            this.hoveredLayer = hit && hit.id !== this.activeLayerId ? hit : null;
            this.lastHoverMoveLayer = Boolean(hit);
          }
        }
      } else if (
        (this.tool === "rect-select" ||
          this.tool === "ellipse-select" ||
          this.tool === "lasso") &&
        !this.spaceHeld &&
        !this.isPanning
      ) {
        this.hoveredLayer = null;
        this.hoveredRotateCorner = false;
        this.lastHoverSelectionInterior = Boolean(
          this.selectionRect && this.pointInSelection(pt.x, pt.y)
        );
      } else if (this.tool === "pen" && this.draftPathPoints.length >= 3 && !this.spaceHeld) {
        const firstCss = this.docToCss(this.draftPathPoints[0].x, this.draftPathPoints[0].y);
        this.lastCloseLoopReady = Math.hypot(css.x - firstCss.x, css.y - firstCss.y) <= 10;
        this.hoveredLayer = null;
        this.hoveredRotateCorner = false;
      } else {
        this.hoveredLayer = null;
        this.hoveredRotateCorner = false;
      }
    }

    if (this.tool === "crop" && this.cropRect && !this.spaceHeld && !this.isPanning) {
      this.lastHoverCropHandle = this.hitTestCropHandle(ev.clientX, ev.clientY);
    }

    this.updateCursorStyle();
    if (modifiersChanged) {
      this.scheduleDraw();
    }

    const activeQueued = this.queuedStrokes[this.queuedStrokes.length - 1] ?? null;
    if (
      activeQueued &&
      !activeQueued.finished &&
      ev.pointerId === activeQueued.pointerId
    ) {
      const q = activeQueued;
      const events =
        typeof ev.getCoalescedEvents === "function"
          ? ev.getCoalescedEvents()
          : [ev];
      const list = events.length > 0 ? events : [ev];
      for (const sample of list) {
        let spt = this.applyWrapOffset(
          this.screenToDoc(sample.clientX, sample.clientY),
          q.wrapOffsetX,
          q.wrapOffsetY
        );
        if (sample.shiftKey) {
          const adx = spt.x - q.axisStart.x;
          const ady = spt.y - q.axisStart.y;
          if (!q.axisLocked && Math.hypot(adx, ady) >= 4) {
            q.axisLocked = Math.abs(adx) >= Math.abs(ady) ? "x" : "y";
          }
          if (q.axisLocked === "x") spt = { x: spt.x, y: q.axisStart.y };
          else if (q.axisLocked === "y") spt = { x: q.axisStart.x, y: spt.y };
        }
        const dt = Math.max(1, Math.min(60, sample.timeStamp - q.lastTimeMs));
        q.lastTimeMs = sample.timeStamp;
        if (this.stabilizer > 0.005) {
          const tau = 10 + this.stabilizer * 165;
          const alpha = 1 - Math.exp(-dt / tau);
          q.stabX += (spt.x - q.stabX) * alpha;
          q.stabY += (spt.y - q.stabY) * alpha;
        } else {
          q.stabX = spt.x;
          q.stabY = spt.y;
        }
        q.points.push({
          x: q.stabX,
          y: q.stabY,
          pressure: this.extractPressure(sample),
          xtilt: (sample.tiltX || 0) / 90,
          ytilt: (sample.tiltY || 0) / 90,
          timeMs: Math.round(sample.timeStamp),
        });
        this.provisionalStroke.push({ x: q.stabX, y: q.stabY });
      }
      this.scheduleDraw();
      return;
    }

    if (
      (this.isPainting || this.paintStarting) &&
      ev.pointerId === this.paintPointerId
    ) {
      const events =
        typeof ev.getCoalescedEvents === "function"
          ? ev.getCoalescedEvents()
          : [ev];
      const list = events.length > 0 ? events : [ev];
      for (const sample of list) {
        let spt = this.applyWrapOffset(
          this.screenToDoc(sample.clientX, sample.clientY),
          this.wrapStrokeOffsetX,
          this.wrapStrokeOffsetY
        );
        // Shift+Drag locks brush movement to dominant H/V axis once drag exceeds 4px
        if (sample.shiftKey && this.paintAxisStartDoc) {
          const adx = spt.x - this.paintAxisStartDoc.x;
          const ady = spt.y - this.paintAxisStartDoc.y;
          if (!this.paintAxisLocked && Math.hypot(adx, ady) >= 4) {
            this.paintAxisLocked = Math.abs(adx) >= Math.abs(ady) ? "x" : "y";
          }
          if (this.paintAxisLocked === "x") {
            spt = { x: spt.x, y: this.paintAxisStartDoc.y };
          } else if (this.paintAxisLocked === "y") {
            spt = { x: this.paintAxisStartDoc.x, y: spt.y };
          }
        }
        // Time-normalized stabilizer so 240Hz stylus and 60Hz mouse feel identical!
        const dt = Math.max(1, Math.min(60, sample.timeStamp - this.lastStabTimeMs));
        this.lastStabTimeMs = sample.timeStamp;
        if (this.stabilizer > 0.005) {
          const tau = 10 + this.stabilizer * 165;
          const alpha = 1 - Math.exp(-dt / tau);
          this.stabX += (spt.x - this.stabX) * alpha;
          this.stabY += (spt.y - this.stabY) * alpha;
        } else {
          this.stabX = spt.x;
          this.stabY = spt.y;
        }
        const coord: PaintCoord = {
          x: this.stabX,
          y: this.stabY,
          pressure: this.extractPressure(sample),
          xtilt: (sample.tiltX || 0) / 90,
          ytilt: (sample.tiltY || 0) / 90,
          timeMs: Math.round(sample.timeStamp),
        };
        this.pendingPaintPoints.push(coord);
        this.recordedStrokePoints.push(coord);
        this.provisionalStroke.push({ x: this.stabX, y: this.stabY });
      }
      if (this.isPainting) {
        void this.flushPaintQueue();
      }
      this.scheduleDraw();
      return;
    }

    this.emitViewport();
    this.scheduleDraw();
  };

  private async flushPaintQueue(): Promise<void> {
    if (!this.isPainting) return;
    if (this.paintFlushPromise) {
      await this.paintFlushPromise;
      return;
    }
    const run = (async () => {
      try {
        while (this.isPainting && this.pendingPaintPoints.length > 0) {
          const batch = this.pendingPaintPoints.splice(0, 64);
          await this.callbacks.onStrokeAppend(batch);
        }
      } finally {
        this.paintFlushPromise = null;
      }
    })();
    this.paintFlushPromise = run;
    await run;
  }

  private onPointerUp = (ev: PointerEvent): void => {
    if (this.isScrubbingBrush && ev.pointerId === this.brushScrubPointerId) {
      this.isScrubbingBrush = false;
      this.brushScrubPointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      this.scheduleDraw();
      return;
    }

    if (this.isSamplingColor && ev.pointerId === this.samplePointerId) {
      const bg = this.sampleBackground;
      this.isSamplingColor = false;
      this.samplePointerId = null;
      this.sampleLiveColor = null;
      this.releaseCaptureSafe(ev.pointerId);
      if (this.doc) {
        const pt = this.screenToDoc(ev.clientX, ev.clientY);
        const ix = Math.max(0, Math.min(this.doc.width - 1, Math.floor(pt.x)));
        const iy = Math.max(0, Math.min(this.doc.height - 1, Math.floor(pt.y)));
        void this.callbacks.onSampleColor(ix, iy, { background: bg, previewOnly: false });
      }
      this.scheduleDraw();
      return;
    }

    if (this.isDraggingPenHandle && ev.pointerId === this.penPointerId) {
      this.isDraggingPenHandle = false;
      this.penPointerId = null;
      this.penAnchorDoc = null;
      this.penBrokeCusp = false;
      this.releaseCaptureSafe(ev.pointerId);
      this.scheduleDraw();
      return;
    }

    if (this.isDraggingSplit && ev.pointerId === this.splitPointerId) {
      this.isDraggingSplit = false;
      this.splitPointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      return;
    }

    if (this.isRotatingLayer && ev.pointerId === this.rotatePointerId) {
      const layerId = this.activeLayerId;
      const deg = this.rotateDeltaDeg;
      this.isRotatingLayer = false;
      this.rotatePointerId = null;
      this.rotateDeltaDeg = 0;
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      this.scheduleDraw();
      if (layerId && Math.abs(deg) >= 0.25) {
        void this.callbacks.onRotateLayerCommit?.(layerId, deg);
      }
      return;
    }

    if (this.draggingDirectHandle && ev.pointerId === this.directHandlePointerId) {
      this.draggingDirectHandle = false;
      this.directHandlePointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      return;
    }

    if (this.draggingGuideId && ev.pointerId === this.guidePointerId) {
      const css = this.clientToCss(ev.clientX, ev.clientY);
      const gid = this.draggingGuideId;
      const axis = this.draggingGuideAxis;
      this.draggingGuideId = null;
      this.draggingGuideAxis = null;
      this.guidePointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      // Dropping onto the ruler bar OR off any viewport edge deletes the guide cleanly!
      if (
        (axis === "h" && (css.y <= 22 || css.y >= this.cssHeight - 4)) ||
        (axis === "v" && (css.x <= 22 || css.x >= this.cssWidth - 4))
      ) {
        this.guides = this.guides.filter((g) => g.id !== gid);
      }
      if(this.doc) this.guides=this.guides.filter(g=>g.pos>=0 && g.pos<=(g.axis==="h"?this.doc!.height:this.doc!.width));
      this.commitGuides();
      this.updateCursorStyle();
      this.scheduleDraw();
      return;
    }

    if (this.isDraggingGradient && ev.pointerId === this.gradientPointerId) {
      const start = this.gradientStart;
      const end = this.gradientEnd;
      this.isDraggingGradient = false;
      this.gradientPointerId = null;
      this.gradientStart = null;
      this.gradientEnd = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.scheduleDraw();
      if (start && end && Math.hypot(end.x - start.x, end.y - start.y) >= 2) {
        void this.callbacks.onGradientCommit?.(
          Math.round(start.x),
          Math.round(start.y),
          Math.round(end.x),
          Math.round(end.y)
        );
      }
      return;
    }

    if (this.isLassoSelecting && ev.pointerId === this.lassoPointerId) {
      const pts = this.lassoPoints;
      const mode = this.activeSelectionOp;
      this.isLassoSelecting = false;
      this.lassoPointerId = null;
      this.lassoPoints = [];
      this.releaseCaptureSafe(ev.pointerId);
      if (isGuidedTool(this.tool) && this.doc) {
        const css = this.clientToCss(ev.clientX, ev.clientY);
        const end = this.cssToDoc(css.x, css.y);
        if (this.tool === "object-select" || (this.selectionRect &&
            (this.tool === "patch" || this.tool === "content-move"))) pts.length = 1;
        pts.push(end);
        const { width, height } = this.doc;
        const points = pts.map(p => ({
          x: Math.max(0, Math.min(width - 0.001, p.x)),
          y: Math.max(0, Math.min(height - 0.001, p.y)),
        }));
        this.syncAntsTimer();
        this.scheduleDraw();
        this.callbacks.onGuidedSelect?.(this.tool, points, mode);
        return;
      }
      let minX = Infinity;
      let minY = Infinity;
      let maxX = -Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.x > maxX) maxX = p.x;
        if (p.y > maxY) maxY = p.y;
      }
      const draggedEnough = pts.length >= 3 && (maxX - minX >= 2 || maxY - minY >= 2);
      if (draggedEnough) {
        const rounded = decimatePolygonPoints(pts);
        if (rounded.length >= 3) {
          const prevShape = this.selectionShape;
          if (mode === "replace") {
            this.selectionShape = { kind: "polygon", points: rounded };
          }
          this.syncAntsTimer();
          this.scheduleDraw();
          void Promise.resolve(this.callbacks.onLassoSelect?.(rounded, mode)).catch(() => {
            if (mode === "replace") {
              this.selectionShape = prevShape;
              this.syncAntsTimer();
              this.scheduleDraw();
            }
          });
        }
      } else if (this.selectionRect && mode === "replace") {
        this.clearActiveSelection();
      } else {
        this.syncAntsTimer();
        this.scheduleDraw();
      }
      return;
    }

    if (this.isZoomPressing && ev.pointerId === this.zoomPointerId) {
      const wasScrub = this.zoomScrubbed;
      const anchorX = this.zoomAnchorCssX;
      const anchorY = this.zoomAnchorCssY;
      const effectiveMode =
        this.zoomDownExplicitMode ??
        resolveEffectiveZoomMode(
          this.zoomMode,
          this.zoomDownAlt || ev.altKey
        );
      this.isZoomPressing = false;
      this.zoomPointerId = null;
      this.zoomScrubbed = false;
      this.zoomDownExplicitMode = null;
      this.releaseCaptureSafe(ev.pointerId);
      if (!wasScrub) {
        this.stepZoom(effectiveMode === "out" ? -1 : 1, anchorX, anchorY);
      }
      this.updateCursorStyle();
      return;
    }

    if (this.isPanning && ev.pointerId === this.panPointerId) {
      this.isPanning = false;
      this.panPointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      return;
    }

    if (this.isResizingLayer && ev.pointerId === this.resizePointerId) {
      const origin = this.resizeOriginBounds;
      const preview = this.resizePreviewBounds;
      const layerId = this.activeLayerId;
      this.isResizingLayer = false;
      this.resizePointerId = null;
      this.resizeHandle = null;
      this.resizeOriginBounds = null;
      this.resizePreviewBounds = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.scheduleDraw();
      if (origin && preview && layerId && origin.width > 0 && origin.height > 0) {
        const sx = Math.max(0.05, Math.min(10, preview.width / origin.width));
        const sy = Math.max(0.05, Math.min(10, preview.height / origin.height));
        const dx = preview.x - origin.x;
        const dy = preview.y - origin.y;
        if (Math.abs(sx - 1) > 0.005 || Math.abs(sy - 1) > 0.005 || dx !== 0 || dy !== 0) {
          void this.callbacks.onResizeLayerCommit?.(layerId, sx, sy, dx, dy);
        }
      }
      return;
    }

    if (this.isMovingSelection && ev.pointerId === this.moveSelectionPointerId) {
      const dx = this.moveSelectionDeltaX;
      const dy = this.moveSelectionDeltaY;
      const outlineOnly = this.moveSelectionOutlineOnly;
      this.isMovingSelection = false;
      this.moveSelectionPointerId = null;
      this.moveSelectionDeltaX = 0;
      this.moveSelectionDeltaY = 0;
      this.releaseCaptureSafe(ev.pointerId);
      if (dx !== 0 || dy !== 0) {
        if (this.selectionContours) {
          this.selectionContours = this.selectionContours.map((loop) =>
            loop.map((v, idx) => v + (idx % 2 === 0 ? dx : dy))
          );
        }
        if (this.selectionShape?.kind === "ellipse") {
          this.selectionShape = {
            ...this.selectionShape,
            x: this.selectionShape.x + dx,
            y: this.selectionShape.y + dy,
          };
        } else if (this.selectionShape?.kind === "polygon") {
          this.selectionShape = {
            kind: "polygon",
            points: this.selectionShape.points.map((p) => ({ x: p.x + dx, y: p.y + dy })),
          };
        }
        this.scheduleDraw();
        void this.callbacks.onMoveSelectionCommit?.(dx, dy, outlineOnly);
      } else if (
        this.selectionRect &&
        (this.tool === "rect-select" ||
          this.tool === "ellipse-select" ||
          this.tool === "lasso" ||
          this.tool === "wand")
      ) {
        // Photoshop-style: single click without dragging in a SELECTION tool deselects;
        // clicking inside a selection with Move (V) NEVER destroys the selection!
        this.clearActiveSelection();
      } else {
        this.scheduleDraw();
      }
      return;
    }

    if (this.isDrawingShape && ev.pointerId === this.shapePointerId) {
      const geom = this.computeShapeGeometry();
      this.isDrawingShape = false;
      this.shapeFromCenter = false;
      this.shapePointerId = null;
      this.releaseCaptureSafe(ev.pointerId);
      this.scheduleDraw();
      const isLine = this.shapeConfig.kind === "line" || this.shapeConfig.kind === "arrow";
      const dist = Math.hypot(geom.x2 - geom.x1, geom.y2 - geom.y1);
      if ((isLine && dist >= 4) || (!isLine && geom.width >= 4 && geom.height >= 4)) {
        void this.callbacks.onShapeCommit?.({
          kind: this.shapeConfig.kind,
          ...geom,
        });
      }
      return;
    }

    if (this.isMoving && ev.pointerId === this.movePointerId) {
      const duplicateMove = this.moveDuplicateMode;
      const pendingPick = this.movePickPromise;
      const initialLayerId = this.activeLayerId ?? undefined;
      this.movePickPromise = null;
      this.isMoving = false;
      this.moveDuplicateMode = false;
      this.movePointerId = null;
      const dx = this.moveDeltaX;
      const dy = this.moveDeltaY;
      this.moveDeltaX = 0;
      this.moveDeltaY = 0;
      this.snapGuideX = null;
      this.snapGuideY = null;
      this.snapBadges = [];
      this.releaseCaptureSafe(ev.pointerId);
      this.updateCursorStyle();
      this.scheduleDraw();
      if (dx !== 0 || dy !== 0) {
        const runMove = (targetId?: string) => {
          if (this.movePickBlockedLocked) return;
          if (duplicateMove && this.callbacks.onDuplicateMoveCommit) {
            void this.callbacks.onDuplicateMoveCommit(dx, dy, targetId);
          } else {
            void this.callbacks.onMoveCommit(dx, dy, targetId);
          }
        };
        if (pendingPick) {
          const pickGen = this.movePickGen;
          void pendingPick.then((pickedId) => {
            if (pickGen !== this.movePickGen || !pickedId || this.movePickBlockedLocked) return;
            runMove(pickedId);
          });
        } else {
          runMove(initialLayerId);
        }
      } else if (
        !pendingPick &&
        this.moveTargetMode === "auto" &&
        this.callbacks.onPickLayerAt &&
        !this.moveDownModifiers.shift &&
        !this.moveDownModifiers.toggle
      ) {
        const pickGen = this.movePickGen;
        void this.callbacks
          .onPickLayerAt(Math.round(this.moveStartDocX), Math.round(this.moveStartDocY))
          .then((pickedId) => {
            if (pickGen !== this.movePickGen) return;
            if (pickedId && pickedId !== this.activeLayerId) {
              this.callbacks.onSelectLayerByHit?.(pickedId, { preserveMultiIfSelected: true });
            }
          });
      }
      return;
    }

    if (this.isRectSelecting && ev.pointerId === this.rectSelectPointerId) {
      const isEllipse = this.isEllipseSelect;
      const mode = this.activeSelectionOp;
      const box = computeMarqueeBox(
        this.rectStartDocX,
        this.rectStartDocY,
        this.rectCurDocX,
        this.rectCurDocY,
        this.rectConstrained,
        this.rectFromCenter, this.marquee
      );
      this.isRectSelecting = false;
      this.isEllipseSelect = false;
      this.rectSelectPointerId = null;
      this.rectConstrained = false;
      this.rectFromCenter = false;
      this.releaseCaptureSafe(ev.pointerId);
      const x = Math.round(box.x);
      const y = Math.round(box.y);
      const w = Math.round(box.width);
      const h = Math.round(box.height);
      const minimum=this.marquee?.mode==="size"?1:2;
      if (w >= minimum && h >= minimum) {
        if (mode === "replace") {
          this.selectionShape = isEllipse
            ? { kind: "ellipse", x, y, width: w, height: h }
            : { kind: "rect" };
        }
        this.syncAntsTimer();
        this.scheduleDraw();
        if (isEllipse) {
          void this.callbacks.onEllipseSelect?.(x, y, w, h, mode);
        } else {
          void this.callbacks.onRectSelect(x, y, w, h, mode);
        }
      } else if (this.selectionRect && mode === "replace") {
        this.clearActiveSelection();
      } else {
        this.syncAntsTimer();
        this.scheduleDraw();
      }
      return;
    }

    if (this.isCropping && ev.pointerId === this.cropPointerId) {
      const didDrag = this.cropCreateDragged;
      const preserved = this.cropPendingCreateOrigin;
      this.isCropping = false;
      this.cropPointerId = null;
      this.cropOriginRect = null;
      this.cropPendingCreateOrigin = null;
      this.cropCreateDragged = false;
      this.releaseCaptureSafe(ev.pointerId);
      if (!didDrag && preserved) {
        // Accidental outside click keeps existing crop frame intact
        this.cropRect = preserved;
      } else if (this.cropRect && (this.cropRect.width < 2 || this.cropRect.height < 2)) {
        this.cropRect = null;
        this.callbacks.onCropRectChange(null);
      }
      this.scheduleDraw();
      return;
    }

    const activeQueued = this.queuedStrokes[this.queuedStrokes.length - 1] ?? null;
    if (
      activeQueued &&
      !activeQueued.finished &&
      ev.pointerId === activeQueued.pointerId
    ) {
      activeQueued.finished = true;
      this.releaseCaptureSafe(ev.pointerId);
      return;
    }

    if (
      (this.isPainting || this.paintStarting) &&
      ev.pointerId === this.paintPointerId
    ) {
      void this.finishStroke(ev.pointerId, ev);
    }
  };

  private startQueuedStroke(next: TileCanvasController["queuedStrokes"][number]): void {
    if (!this.doc || (!this.isPaintTool() && !next.finished)) {
      this.queuedStrokes = this.queuedStrokes.filter((q) => q.finished);
      this.provisionalStroke = [];
      this.scheduleDraw();
      return;
    }
    this.wrapStrokeOffsetX = next.wrapOffsetX;
    this.wrapStrokeOffsetY = next.wrapOffsetY;
    this.activeStrokeTool = next.tool;
    this.paintStarting = true;
    this.paintPointerId = next.finished ? null : next.pointerId;
    this.pendingPaintPoints = next.points.slice();
    this.recordedStrokePoints = [next.startCoord, ...next.points];
    this.provisionalStroke = [
      { x: next.startCoord.x, y: next.startCoord.y },
      ...next.points.map((p) => ({ x: p.x, y: p.y })),
    ];
    this.stabX = next.stabX;
    this.stabY = next.stabY;
    this.lastStabTimeMs = next.lastTimeMs;
    this.paintAxisStartDoc = next.axisStart;
    this.paintAxisLocked = next.axisLocked;
    this.scheduleDraw();

    this.paintBeginPromise = this.callbacks
      .onStrokeBegin(next.startCoord, {
        altInverted: next.altInverted,
        brushSize: next.brushSize,
        colorHex: next.colorHex,
        paintTool: next.tool,
        cloneSource: next.cloneSource,
        cloneAligned: next.cloneAligned,
      })
      .then((accepted) => {
        this.paintBeginPromise = null;
        if (!this.paintStarting) {
          if (accepted) {
            void this.callbacks.onStrokeCancel();
          }
          return false;
        }
        this.paintStarting = false;
        if (!accepted) {
          this.isPainting = false;
          this.provisionalStroke = [];
          this.pendingPaintPoints = [];
          this.releaseCaptureSafe(this.paintPointerId);
          this.paintPointerId = null;
          const following = this.queuedStrokes.shift();
          if (following) {
            this.startQueuedStroke(following);
          } else {
            this.scheduleDraw();
          }
          return false;
        }
        this.isPainting = true;
        if (next.finished) {
          void this.finishStroke(null);
        } else if (this.pendingPaintPoints.length > 0) {
          void this.flushPaintQueue();
        }
        return true;
      });
  }

  private async finishStroke(pointerId: number | null, upEv?: PointerEvent): Promise<void> {
    if (pointerId !== null) {
      this.releaseCaptureSafe(pointerId);
    }
    this.paintPointerId = null;
    this.paintCommitting = true;

    try {
      // Wait for in-flight paint.begin so quick brush taps/dabs commit cleanly!
      if (this.paintBeginPromise) {
        const accepted = await this.paintBeginPromise;
        if (!accepted) {
          this.provisionalStroke = [];
          this.pendingPaintPoints = [];
          this.isPainting = false;
          this.scheduleDraw();
          return;
        }
      }

      if (!this.isPainting) return;

      // Stabilizer smooth tail catch-up so strokes don't stop short of the cursor on pointerup
      if (this.stabilizer > 0.05 && upEv) {
        const target = this.applyWrapOffset(
          this.screenToDoc(upEv.clientX, upEv.clientY),
          this.wrapStrokeOffsetX,
          this.wrapStrokeOffsetY
        );
        const rem = Math.hypot(target.x - this.stabX, target.y - this.stabY);
        if (rem >= 1.5 && rem < 240) {
          const tailSteps = Math.min(8, Math.max(2, Math.ceil(rem / 6)));
          const baseT = Math.round(upEv.timeStamp);
          for (let s = 1; s <= tailSteps; s++) {
            const frac = s / tailSteps;
            const c: PaintCoord = {
              x: this.stabX + (target.x - this.stabX) * frac,
              y: this.stabY + (target.y - this.stabY) * frac,
              pressure: Math.max(0.15, this.extractPressure(upEv) * (1 - frac * 0.35)),
              xtilt: (upEv.tiltX || 0) / 90,
              ytilt: (upEv.tiltY || 0) / 90,
              timeMs: baseT + s * 4,
            };
            this.pendingPaintPoints.push(c);
            this.recordedStrokePoints.push(c);
          }
          this.stabX = target.x;
          this.stabY = target.y;
        }
      }

      while (this.paintFlushPromise || this.pendingPaintPoints.length > 0) {
        if (this.paintFlushPromise) {
          await this.paintFlushPromise;
        } else {
          await this.flushPaintQueue();
        }
      }

      const recorded = this.recordedStrokePoints.slice();
      const finishedTool = this.activeStrokeTool ?? this.tool;
      if (recorded.length > 0) {
        const tail = recorded[recorded.length - 1];
        this.lastPaintDoc = {
          x: tail.x,
          y: tail.y,
          layerId: this.activeLayerId,
          tool: finishedTool,
        };
      }
      this.activeStrokeTool = null;
      this.recordedStrokePoints = [];
      this.cloneStrokeStartDoc = null;
      this.paintAxisStartDoc = null;
      this.paintAxisLocked = null;
      this.isPainting = false;
      this.provisionalStroke = [];
      await this.callbacks.onStrokeCommit(recorded);
    } finally {
      this.paintCommitting = false;
      const queued = this.queuedStrokes.shift();
      if (queued) {
        this.startQueuedStroke(queued);
      } else {
        this.scheduleDraw();
      }
    }
  }

  private onPointerCancel = (ev: PointerEvent): void => {
    if (this.isPanning && ev.pointerId === this.panPointerId) {
      this.isPanning = false;
      this.panPointerId = null;
      this.updateCursorStyle();
      return;
    }
    if (
      (this.isZoomPressing && ev.pointerId === this.zoomPointerId) ||
      (this.isDraggingSplit && ev.pointerId === this.splitPointerId) ||
      (this.isRotatingLayer && ev.pointerId === this.rotatePointerId) ||
      (this.isLassoSelecting && ev.pointerId === this.lassoPointerId) ||
      (this.isRectSelecting && ev.pointerId === this.rectSelectPointerId) ||
      (this.isDraggingGradient && ev.pointerId === this.gradientPointerId) ||
      (this.isCropping && ev.pointerId === this.cropPointerId) ||
      (this.draggingGuideId !== null && ev.pointerId === this.guidePointerId) ||
      (this.draggingDirectHandle && ev.pointerId === this.directHandlePointerId) ||
      (this.isScrubbingBrush && ev.pointerId === this.brushScrubPointerId) ||
      (this.isSamplingColor && ev.pointerId === this.samplePointerId) ||
      (this.isDraggingPenHandle && ev.pointerId === this.penPointerId) ||
      (this.isResizingLayer && ev.pointerId === this.resizePointerId) ||
      (this.isMovingSelection && ev.pointerId === this.moveSelectionPointerId) ||
      (this.isDrawingShape && ev.pointerId === this.shapePointerId) ||
      (this.isMoving && ev.pointerId === this.movePointerId)
    ) {
      this.cancelActiveGesture();
      return;
    }
    const cancelQueued = this.queuedStrokes[this.queuedStrokes.length - 1] ?? null;
    if (
      cancelQueued &&
      !cancelQueued.finished &&
      ev.pointerId === cancelQueued.pointerId
    ) {
      this.releaseCaptureSafe(ev.pointerId);
      this.queuedStrokes.pop();
      this.provisionalStroke = [];
      this.scheduleDraw();
      return;
    }
    if (ev.pointerId === this.paintPointerId) {
      void this.cancelActiveStroke();
    }
  };

  private onLostPointerCapture = (ev: PointerEvent): void => {
    if (this.isPanning && ev.pointerId === this.panPointerId) {
      this.isPanning = false;
      this.panPointerId = null;
      this.updateCursorStyle();
    }
    if (
      (this.isZoomPressing && ev.pointerId === this.zoomPointerId) ||
      (this.isDraggingSplit && ev.pointerId === this.splitPointerId) ||
      (this.isRotatingLayer && ev.pointerId === this.rotatePointerId) ||
      (this.isLassoSelecting && ev.pointerId === this.lassoPointerId) ||
      (this.isRectSelecting && ev.pointerId === this.rectSelectPointerId) ||
      (this.isDraggingGradient && ev.pointerId === this.gradientPointerId) ||
      (this.isCropping && ev.pointerId === this.cropPointerId) ||
      (this.draggingGuideId !== null && ev.pointerId === this.guidePointerId) ||
      (this.draggingDirectHandle && ev.pointerId === this.directHandlePointerId) ||
      (this.isScrubbingBrush && ev.pointerId === this.brushScrubPointerId) ||
      (this.isSamplingColor && ev.pointerId === this.samplePointerId) ||
      (this.isDraggingPenHandle && ev.pointerId === this.penPointerId) ||
      (this.isResizingLayer && ev.pointerId === this.resizePointerId) ||
      (this.isMovingSelection && ev.pointerId === this.moveSelectionPointerId) ||
      (this.isDrawingShape && ev.pointerId === this.shapePointerId) ||
      (this.isMoving && ev.pointerId === this.movePointerId)
    ) {
      this.cancelActiveGesture();
    }
    const lostQueued = this.queuedStrokes[this.queuedStrokes.length - 1] ?? null;
    if (
      lostQueued &&
      !lostQueued.finished &&
      ev.pointerId === lostQueued.pointerId
    ) {
      lostQueued.finished = true;
    }
    if (
      (this.isPainting || this.paintStarting) &&
      ev.pointerId === this.paintPointerId
    ) {
      void this.cancelActiveStroke();
    }
  };

  private computeShapeGeometry(): {
    x: number;
    y: number;
    width: number;
    height: number;
    x1: number;
    y1: number;
    x2: number;
    y2: number;
  } {
    let sx = this.shapeStartDocX;
    let sy = this.shapeStartDocY;
    let ex = this.shapeCurDocX;
    let ey = this.shapeCurDocY;
    const isLine = this.shapeConfig.kind === "line" || this.shapeConfig.kind === "arrow";

    if (this.shapeConstrained) {
      if (isLine) {
        const angle = Math.atan2(ey - sy, ex - sx);
        const snapped = Math.round(angle / (Math.PI / 4)) * (Math.PI / 4);
        const len = Math.hypot(ex - sx, ey - sy);
        ex = sx + Math.cos(snapped) * len;
        ey = sy + Math.sin(snapped) * len;
      } else {
        const size = Math.max(Math.abs(ex - sx), Math.abs(ey - sy));
        ex = sx + Math.sign(ex - sx || 1) * size;
        ey = sy + Math.sign(ey - sy || 1) * size;
      }
    }

    if (this.shapeFromCenter) {
      const dx = ex - sx;
      const dy = ey - sy;
      sx = sx - dx;
      sy = sy - dy;
    }

    const x = Math.round(Math.min(sx, ex));
    const y = Math.round(Math.min(sy, ey));
    const width = Math.max(1, Math.round(Math.abs(ex - sx)));
    const height = Math.max(1, Math.round(Math.abs(ey - sy)));
    return {
      x,
      y,
      width,
      height,
      x1: Math.round(sx),
      y1: Math.round(sy),
      x2: Math.round(ex),
      y2: Math.round(ey),
    };
  }

  private onDoubleClick = (ev: MouseEvent): void => {
    if (!this.doc) return;
    if (this.tool === "crop" && this.cropRect) {
      const pt = this.screenToDoc(ev.clientX, ev.clientY);
      const r = this.cropRect;
      if (pt.x >= r.x && pt.x <= r.x + r.width && pt.y >= r.y && pt.y <= r.y + r.height) {
        this.callbacks.onCommitCrop?.();
      }
      return;
    }
    if (this.tool !== "move" && this.tool !== "text") return;
    const pt = this.screenToDoc(ev.clientX, ev.clientY);
    const hit = this.hitTestLayerAt(pt.x, pt.y);
    if (hit) {
      this.callbacks.onDoubleClickLayer?.(hit.id);
    }
  };

  public showLayersHere(): void {
    if (!this.doc || this.isGestureActive()) return;
    const rect = this.container.getBoundingClientRect();
    const pos = this.cursorDocX === null || this.cursorDocY === null
      ? { x: rect.width / 2, y: rect.height / 2 }
      : this.docToCss(this.cursorDocX, this.cursorDocY);
    this.openCanvasMenu(rect.left + pos.x, rect.top + pos.y, true);
  }

  private onContextMenu = (ev: MouseEvent): void => {
    if (!this.doc) return;
    ev.preventDefault();
    if (this.isPaintTool() && this.callbacks.onOpenRadialPalette) {
      this.callbacks.onOpenRadialPalette(ev.clientX, ev.clientY);
      return;
    }
    this.openCanvasMenu(ev.clientX,ev.clientY,false);
  };

  private openCanvasMenu(clientX:number,clientY:number,keyboard:boolean) {
    const pt = this.screenToDoc(clientX, clientY);
    const hit = this.hitTestLayerAt(pt.x, pt.y);
    this.callbacks.onContextMenu?.({
      clientX, clientY, keyboard,
      docX: Math.floor(pt.x),
      docY: Math.floor(pt.y),
      hitLayerId: hit?.id ?? null,
    });
  };

  private onPointerLeave = (): void => {
    this.cursorDocX = null;
    this.cursorDocY = null;
    this.hoveredLayer = null;
    this.lastHoverSplitDivider = false;
    this.lastHoverSelectionInterior = false;
    this.lastHoverMoveLayer = undefined;
    this.lastHoverTransformHandle = null;
    this.lastHoverCropHandle = null;
    this.lastHoverGuideAxis = null;
    this.lastHoverRulerAxis = null;
    this.lastHoverDirectHandle = false;
    this.lastCloseLoopReady = false;
    this.hoveredRotateCorner = false;
    this.updateCursorStyle();
    this.emitViewport();
    this.scheduleDraw();
  };

  private onWheel = (ev: WheelEvent): void => {
    if (!this.doc) return;
    ev.preventDefault();
    const css = this.clientToCss(ev.clientX, ev.clientY);

    // Normalize line/page wheel deltas across Windows/Linux mice & macOS trackpads
    const modeScale = ev.deltaMode === 1 ? 32 : ev.deltaMode === 2 ? 320 : 1;
    const rawDy = ev.deltaY * modeScale;
    const rawDx = ev.deltaX * modeScale;

    if (
      ev.ctrlKey ||
      ev.metaKey ||
      ev.altKey ||
      (ev.deltaMode !== 0 && Math.abs(ev.deltaX) < 0.01)
    ) {
      const nextZoom = computeWheelZoomTarget(this.zoom, {
        deltaX: ev.deltaX,
        deltaY: ev.deltaY,
        deltaMode: ev.deltaMode,
        ctrlKey: ev.ctrlKey,
        metaKey: ev.metaKey,
        altKey: ev.altKey,
      });
      this.zoomToLevel(nextZoom, css.x, css.y);
    } else {
      const delta = this.screenDeltaToViewDelta(-rawDx, -rawDy);
      this.panX += delta.dx;
      this.panY += delta.dy;
      this.emitViewport();
      this.requestVisibleTiles();
      this.scheduleDraw();
    }
  };

  private emitViewport(): void {
    this.callbacks.onViewportChange({
      zoom: this.zoom,
      panX: this.panX,
      panY: this.panY,
      cursorDocX: this.cursorDocX,
      cursorDocY: this.cursorDocY,
    });
  }

  private tileKey(
    incarnation: number,
    scale: number,
    tx: number,
    ty: number
  ): string {
    return formatTileKey(incarnation, scale, tx, ty);
  }

  // Unproject all four corners. In wrap mode the viewport can intersect a
  // repeated copy without intersecting the central document at all.
  private visibleDocumentCopies(doc: DocumentSnapshot) {
    const c0 = this.cssToDoc(0, 0);
    const c1 = this.cssToDoc(this.cssWidth, 0);
    const c2 = this.cssToDoc(0, this.cssHeight);
    const c3 = this.cssToDoc(this.cssWidth, this.cssHeight);
    const left = Math.min(c0.x, c1.x, c2.x, c3.x);
    const top = Math.min(c0.y, c1.y, c2.y, c3.y);
    const right = Math.max(c0.x, c1.x, c2.x, c3.x);
    const bottom = Math.max(c0.y, c1.y, c2.y, c3.y);
    const radius = this.wrapAroundMode ? 1 : 0;
    const copies = [];
    for (let row = -radius; row <= radius; row++) {
      for (let col = -radius; col <= radius; col++) {
        const dx = col * doc.width;
        const dy = row * doc.height;
        const x0 = Math.max(0, left - dx);
        const y0 = Math.max(0, top - dy);
        const x1 = Math.min(doc.width, right - dx);
        const y1 = Math.min(doc.height, bottom - dy);
        if (x1 > x0 && y1 > y0) copies.push({ dx, dy, x0, y0, x1, y1 });
      }
    }
    return copies;
  }

  private requestVisibleTiles(): void {
    if (!this.doc || this.destroyed) return;
    const doc = this.doc;
    const scale = chooseScaleTier(this.zoom);
    const span = TILE_SIZE / scale;
    const needed = new Map<string, (typeof this.pendingQueue)[number]>();
    for (const { x0, y0, x1, y1 } of this.visibleDocumentCopies(doc)) {
      const centerTx = (x0 + x1) / (2 * span);
      const centerTy = (y0 + y1) / (2 * span);
      // The right and bottom endpoints are exclusive.
      for (let ty = Math.floor(y0 / span); ty * span < y1; ty++) {
        for (let tx = Math.floor(x0 / span); tx * span < x1; tx++) {
          const key = this.tileKey(doc.incarnation, scale, tx, ty);
          const cached = this.tiles.get(key);
          if (cached && !cached.dirty) {
            cached.lastUsed = ++this.lruTick;
            continue;
          }
          if (this.inFlightJobs.has(key)) continue;
          const dx = tx + 0.5 - centerTx;
          const dy = ty + 0.5 - centerTy;
          const distSq = dx * dx + dy * dy;
          if ((needed.get(key)?.distSq ?? Infinity) <= distSq) continue;
          needed.set(key, {
            key, incarnation: doc.incarnation, scale, tx, ty,
            generation: this.docGeneration, distSq,
          });
        }
      }
    }

    this.pendingQueue = [...needed.values()].sort((a, b) => a.distSq - b.distSq);
    this.pumpTileQueue();
  }

  private pumpTileQueue(): void {
    if (this.destroyed || !this.doc) return;
    while (
      this.inFlightJobs.size < MAX_IN_FLIGHT &&
      this.pendingQueue.length > 0
    ) {
      const next = this.pendingQueue.shift();
      if (!next) break;
      if (this.inFlightJobs.has(next.key)) continue;
      if (next.incarnation !== this.doc.incarnation) continue;
      void this.fetchTile(next);
    }
  }

  private async fetchTile(job: {
    key: string;
    incarnation: number;
    scale: number;
    tx: number;
    ty: number;
    generation: number;
  }): Promise<void> {
    if (!this.doc || this.destroyed) return;
    const doc = this.doc;
    this.inFlightJobs.set(job.key, {
      generation: job.generation,
      incarnation: job.incarnation,
      scale: job.scale,
      tx: job.tx,
      ty: job.ty,
    });

    const scaledW = Math.max(1, Math.ceil(doc.width * job.scale));
    const scaledH = Math.max(1, Math.ceil(doc.height * job.scale));
    const x = job.tx * TILE_SIZE;
    const y = job.ty * TILE_SIZE;
    const width = Math.min(TILE_SIZE, scaledW - x);
    const height = Math.min(TILE_SIZE, scaledH - y);

    if (width <= 0 || height <= 0) {
      if (this.inFlightJobs.get(job.key)?.generation === job.generation) {
        this.inFlightJobs.delete(job.key);
      }
      return;
    }

    try {
      const payload = await readProjectionTile({
        maskView: this.maskView,
        expectedSession: requireWorkerSession(doc),
        document: doc.document,
        incarnation: job.incarnation,
        x,
        y,
        width,
        height,
        scale: job.scale,
      });

      if (this.destroyed || !this.doc) return;
      if (
        this.doc.session !== doc.session ||
        this.doc.document !== doc.document ||
        this.doc.incarnation !== job.incarnation
      ) {
        return;
      }
      // Drop late responses from superseded generations or already-stale keys
      // without uploading old pixels or disturbing newer in-flight fetches.
      if (
        this.inFlightJobs.get(job.key)?.generation !== job.generation ||
        this.staleInFlightKeys.has(job.key)
      ) {
        return;
      }

      const t0 = performance.now();
      this.uploadTile(job, payload.meta.width, payload.meta.height, payload.pixels);
      const uploadMs = performance.now() - t0;

      this.totalTilesFetched += 1;
      this.callbacks.onTileMetrics({
        workerMs: payload.meta.workerMs ?? 0,
        hostMs: payload.meta.hostMs ?? 0,
        uploadMs: Math.round(uploadMs * 100) / 100,
        bytes: payload.meta.bytes ?? payload.pixels.byteLength,
        cachedTiles: this.tiles.size,
        totalTilesFetched: this.totalTilesFetched,
        activeScale: job.scale,
      });

      this.scheduleDraw();
    } catch {
      // Errors (stale incarnation or worker exit) are handled by doc commands
    } finally {
      const ownsInFlight =
        this.inFlightJobs.get(job.key)?.generation === job.generation;
      if (ownsInFlight) {
        this.inFlightJobs.delete(job.key);
        const becameStale = this.staleInFlightKeys.delete(job.key);
        if (
          this.doc &&
          this.doc.document === doc.document &&
          this.doc.incarnation === job.incarnation &&
          becameStale
        ) {
          const existing = this.tiles.get(job.key);
          if (existing) existing.dirty = true;
          this.requestVisibleTiles();
        } else {
          this.pumpTileQueue();
        }
      }
    }
  }

  private uploadTile(
    job: {
      key: string;
      incarnation: number;
      scale: number;
      tx: number;
      ty: number;
      generation: number;
    },
    width: number,
    height: number,
    pixels: Uint8Array
  ): void {
    const gl = this.gl;
    let entry = this.tiles.get(job.key);
    if (!entry) {
      const tex = gl.createTexture();
      if (!tex) return;
      entry = {
        key: job.key,
        incarnation: job.incarnation,
        scale: job.scale,
        tx: job.tx,
        ty: job.ty,
        width,
        height,
        texture: tex,
        generation: job.generation,
        dirty: false,
        lastUsed: ++this.lruTick,
      };
      this.tiles.set(job.key, entry);
      this.evictOldTiles();
    } else if (entry.generation > job.generation) {
      return;
    }

    gl.bindTexture(gl.TEXTURE_2D, entry.texture);
    gl.pixelStorei(gl.UNPACK_ALIGNMENT, 1);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.RGBA,
      width,
      height,
      0,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      pixels
    );
    gl.bindTexture(gl.TEXTURE_2D, null);

    entry.width = width;
    entry.height = height;
    entry.pixels = pixels;
    entry.generation = job.generation;
    entry.dirty = this.staleInFlightKeys.has(job.key);
    entry.lastUsed = ++this.lruTick;
  }

  private evictOldTiles(): void {
    const limit = computeTileCacheLimit(this.cssWidth, this.cssHeight, this.dpr);
    if (this.tiles.size <= limit) return;
    const entries = Array.from(this.tiles.values()).sort(
      (a, b) => a.lastUsed - b.lastUsed
    );
    const excess = this.tiles.size - limit;
    for (let i = 0; i < excess; i++) {
      this.gl.deleteTexture(entries[i].texture);
      this.tiles.delete(entries[i].key);
    }
  }

  private clearAllTiles(): void {
    for (const entry of this.tiles.values()) {
      this.gl.deleteTexture(entry.texture);
    }
    this.tiles.clear();
    this.clearBeforeTiles();
    this.splitCompareActive = false;
    this.pendingQueue = [];
    this.inFlightJobs.clear();
    this.staleInFlightKeys.clear();
  }

  private scheduleDraw(): void {
    this.needsDraw = true;
    if (this.rafId === null && !this.destroyed) {
      this.rafId = requestAnimationFrame(this.renderFrame);
    }
  }

  private renderFrame = (ts: number): void => {
    this.rafId = null;
    if (this.destroyed || !this.needsDraw) return;
    this.needsDraw = false;

    if (this.lastRenderTs > 0) {
      const dt = ts - this.lastRenderTs;
      if (dt > 0 && dt < 1000) {
        this.callbacks.onFrameInterval(Math.round(dt * 10) / 10);
      }
    }
    this.lastRenderTs = ts;

    this.drawWebGL();
    this.drawOverlay();
  };

  private drawWebGL(): void {
    if (this.glContextLost) return;
    const gl = this.gl;
    const physW = this.glCanvas.width;
    const physH = this.glCanvas.height;

    gl.viewport(0, 0, physW, physH);
    // Neutral surround distinct from transparency checkerboard (#18191B dark / #E1E4E8 light)
    const themeAttr = document.documentElement.dataset.theme;
    const isLight =
      themeAttr === "light" ||
      (themeAttr !== "dark" &&
        window.matchMedia &&
        window.matchMedia("(prefers-color-scheme: light)").matches);
    if (isLight) {
      gl.clearColor(0.894, 0.902, 0.918, 1.0);
    } else {
      gl.clearColor(0.078, 0.082, 0.09, 1.0);
    }
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

    if (!this.doc) return;

    const doc = this.doc;
    const docRectX = this.panX * this.dpr;
    const docRectY = this.panY * this.dpr;
    const docRectW = doc.width * this.zoom * this.dpr;
    const docRectH = doc.height * this.zoom * this.dpr;
    const viewRad = (this.viewRotationDeg * Math.PI) / 180;
    const viewCos = Math.cos(viewRad);
    const viewSin = Math.sin(viewRad);
    const viewMirrorX = this.viewMirroredX ? -1.0 : 1.0;
    const viewCx = physW * 0.5;
    const viewCy = physH * 0.5;

    gl.bindVertexArray(this.quadVao);

    // 1. Transparency checkerboard or view-only inspection backdrop within document bounds
    gl.disable(gl.BLEND);
    gl.useProgram(this.checkerProg);
    const uCheckerRect = gl.getUniformLocation(this.checkerProg, "u_rect");
    gl.uniform2f(
      gl.getUniformLocation(this.checkerProg, "u_viewport"),
      physW,
      physH
    );
    gl.uniform2f(
      gl.getUniformLocation(this.checkerProg, "u_viewCenter"),
      viewCx,
      viewCy
    );
    gl.uniform2f(
      gl.getUniformLocation(this.checkerProg, "u_viewCosSin"),
      viewCos,
      viewSin
    );
    gl.uniform1f(
      gl.getUniformLocation(this.checkerProg, "u_viewMirrorX"),
      viewMirrorX
    );
    gl.uniform2f(
      gl.getUniformLocation(this.checkerProg, "u_docSize"),
      doc.width,
      doc.height
    );
    gl.uniform1f(
      gl.getUniformLocation(this.checkerProg, "u_zoom"),
      this.zoom * this.dpr
    );
    if (this.backdrop === "checker") {
      gl.uniform1i(gl.getUniformLocation(this.checkerProg, "u_backdropMode"), 0);
      gl.uniform3f(gl.getUniformLocation(this.checkerProg, "u_backdropColor"), 0, 0, 0);
    } else {
      gl.uniform1i(gl.getUniformLocation(this.checkerProg, "u_backdropMode"), 1);
      if (this.backdrop === "white") {
        gl.uniform3f(gl.getUniformLocation(this.checkerProg, "u_backdropColor"), 1, 1, 1);
      } else if (this.backdrop === "black") {
        gl.uniform3f(gl.getUniformLocation(this.checkerProg, "u_backdropColor"), 0, 0, 0);
      } else {
        const value = this.garmentHex.replace(/^#/, "");
        const hex = /^[0-9a-f]{6}$/i.test(value) ? value : "2d4a3e";
        const r = parseInt(hex.slice(0, 2), 16) / 255;
        const g = parseInt(hex.slice(2, 4), 16) / 255;
        const b = parseInt(hex.slice(4, 6), 16) / 255;
        gl.uniform3f(gl.getUniformLocation(this.checkerProg, "u_backdropColor"), r, g, b);
      }
    }
    const copies = this.visibleDocumentCopies(doc);
    const pixelScale = this.zoom * this.dpr;
    for (const { dx, dy } of copies) {
      gl.uniform4f(uCheckerRect, docRectX + dx * pixelScale, docRectY + dy * pixelScale, docRectW, docRectH);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
    }

    // 2. Real GIMP projection tiles blended over checkerboard
    gl.enable(gl.BLEND);
    gl.blendFuncSeparate(
      gl.SRC_ALPHA,
      gl.ONE_MINUS_SRC_ALPHA,
      gl.ONE,
      gl.ONE_MINUS_SRC_ALPHA
    );

    gl.useProgram(this.tileProg);
    const uRect = gl.getUniformLocation(this.tileProg, "u_rect");
    const uViewport = gl.getUniformLocation(this.tileProg, "u_viewport");
    const uTex = gl.getUniformLocation(this.tileProg, "u_tex");
    const uTexScale = gl.getUniformLocation(this.tileProg, "u_texScale");
    const uClipping = gl.getUniformLocation(this.tileProg, "u_clipping");
    const uExposureEv = gl.getUniformLocation(this.tileProg, "u_exposureEv");
    const uGamutWarn = gl.getUniformLocation(this.tileProg, "u_gamutWarn");
    gl.uniform2f(uViewport, physW, physH);
    gl.uniform2f(gl.getUniformLocation(this.tileProg, "u_viewCenter"), viewCx, viewCy);
    gl.uniform2f(gl.getUniformLocation(this.tileProg, "u_viewCosSin"), viewCos, viewSin);
    gl.uniform1f(gl.getUniformLocation(this.tileProg, "u_viewMirrorX"), viewMirrorX);
    gl.uniform1i(uTex, 0);
    gl.uniform1i(uClipping, this.showClippingOverlay ? 1 : 0);
    gl.uniform1f(uExposureEv, this.hdrExposureEv);
    gl.uniform1i(uGamutWarn, this.showGamutWarning ? 1 : 0);
    gl.activeTexture(gl.TEXTURE0);

    const activeScale = chooseScaleTier(this.zoom);
    const filter = this.zoom >= 2.0 ? gl.NEAREST : gl.LINEAR;

    // Each tile is already a composite. All quads share one depth, so the
    // first fragment (even a transparent one) blocks older zoom levels from
    // blending a second time. The backdrop was drawn with depth testing off.
    gl.enable(gl.DEPTH_TEST);
    gl.depthFunc(gl.LESS);
    const drawScalePass = (source: Map<string, CachedTile>, matchActive: boolean, dirty: boolean) => {
      for (const tile of source.values()) {
        if (tile.incarnation !== doc.incarnation || tile.dirty !== dirty) continue;
        const isActiveTier = Math.abs(tile.scale - activeScale) < 0.001;
        if (isActiveTier !== matchActive) continue;

        const docX = (tile.tx * TILE_SIZE) / tile.scale;
        const docY = (tile.ty * TILE_SIZE) / tile.scale;
        // A partial edge tile is rounded up to a whole texel. Clip its
        // geometry and UVs so it cannot spill onto the next wrapped copy.
        const docW = Math.min(tile.width / tile.scale, doc.width - docX);
        const docH = Math.min(tile.height / tile.scale, doc.height - docY);
        let bound = false;
        for (const { dx, dy, x0, y0, x1, y1 } of copies) {
          if (docX >= x1 || docY >= y1 || docX + docW <= x0 || docY + docH <= y0) continue;
          if (!bound) {
            gl.bindTexture(gl.TEXTURE_2D, tile.texture);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter);
            gl.uniform2f(uTexScale, docW * tile.scale / tile.width, docH * tile.scale / tile.height);
            bound = true;
          }
          gl.uniform4f(uRect, docRectX + (docX + dx) * pixelScale, docRectY + (docY + dy) * pixelScale,
                       docW * pixelScale, docH * pixelScale);
          gl.drawArrays(gl.TRIANGLES, 0, 6);
        }
      }
    };

    const drawTiles = (source: Map<string, CachedTile>) => {
      drawScalePass(source, true, false);
      drawScalePass(source, false, false);
      // Keep the previous frame only where no current tile is available yet.
      drawScalePass(source, true, true);
      drawScalePass(source, false, true);
    };
    if (this.splitCompareActive && this.beforeTiles.size > 0) {
      const splitPhysX = Math.max(
        0,
        Math.min(physW, Math.round(this.splitRatio * this.cssWidth * this.dpr))
      );
      gl.enable(gl.SCISSOR_TEST);
      gl.scissor(0, 0, splitPhysX, physH);
      drawTiles(this.beforeTiles);
      gl.scissor(splitPhysX, 0, Math.max(0, physW - splitPhysX), physH);
      drawTiles(this.tiles);
      gl.disable(gl.SCISSOR_TEST);
    } else {
      drawTiles(this.tiles);
    }
    gl.disable(gl.DEPTH_TEST);
    gl.bindVertexArray(null);
  }

  private drawOverlay(): void {
    const ctx = this.overlayCtx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, this.cssWidth, this.cssHeight);

    if (!this.doc) return;

    // Apply view rotation & mirror strictly around artwork-space geometry so
    // Split Compare BEFORE/AFTER labels, Rulers, Scrub Brush HUD & Eyedropper
    // loupe always stay upright and readable!
    const withUprightAt = (ax: number, ay: number, drawFn: () => void) => {
      if (!this.viewMirroredX && this.viewRotationDeg === 0) {
        drawFn();
        return;
      }
      ctx.save();
      ctx.translate(ax, ay);
      if (this.viewRotationDeg !== 0) {
        ctx.rotate((-this.viewRotationDeg * Math.PI) / 180);
      }
      if (this.viewMirroredX) {
        ctx.scale(-1, 1);
      }
      ctx.translate(-ax, -ay);
      drawFn();
      ctx.restore();
    };

    ctx.save();
    if (this.viewRotationDeg !== 0 || this.viewMirroredX) {
      const vcx = this.cssWidth * 0.5;
      const vcy = this.cssHeight * 0.5;
      ctx.translate(vcx, vcy);
      if (this.viewMirroredX) ctx.scale(-1, 1);
      if (this.viewRotationDeg !== 0) {
        ctx.rotate((this.viewRotationDeg * Math.PI) / 180);
      }
      ctx.translate(-vcx, -vcy);
    }

    // Subtle document elevation halo + crisp hairline frame
    const dx = Math.round(this.panX) + 0.5;
    const dy = Math.round(this.panY) + 0.5;
    const dw = Math.round(this.doc.width * this.zoom);
    const dh = Math.round(this.doc.height * this.zoom);
    ctx.save();
    ctx.strokeStyle = "rgba(0, 0, 0, 0.42)";
    ctx.lineWidth = 1;
    ctx.shadowColor = "rgba(0, 0, 0, 0.45)";
    ctx.shadowBlur = 22;
    ctx.shadowOffsetY = 6;
    ctx.strokeRect(dx - 0.5, dy - 0.5, dw + 1, dh + 1);
    ctx.restore();

    ctx.strokeStyle = "rgba(241, 243, 245, 0.18)";
    ctx.lineWidth = 1;
    ctx.strokeRect(dx, dy, dw, dh);

    // Figma / Photoshop Smart Move snap alignment guides + live distance badges
    if (
      this.isMoving &&
      (this.snapGuideX !== null || this.snapGuideY !== null || this.snapBadges.length > 0)
    ) {
      ctx.save();
      ctx.strokeStyle = "#f43f5e";
      ctx.lineWidth = 1;
      if (this.snapGuideX !== null) {
        const gx = Math.round(this.panX + this.snapGuideX * this.zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(gx, Math.max(0, dy - 28));
        ctx.lineTo(gx, Math.min(this.cssHeight, dy + dh + 28));
        ctx.stroke();
      }
      if (this.snapGuideY !== null) {
        const gy = Math.round(this.panY + this.snapGuideY * this.zoom) + 0.5;
        ctx.beginPath();
        ctx.moveTo(Math.max(0, dx - 28), gy);
        ctx.lineTo(Math.min(this.cssWidth, dx + dw + 28), gy);
        ctx.stroke();
      }
      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
      for (const badge of this.snapBadges) {
        const sx1 = this.panX + badge.x1 * this.zoom;
        const sy1 = this.panY + badge.y1 * this.zoom;
        const sx2 = this.panX + badge.x2 * this.zoom;
        const sy2 = this.panY + badge.y2 * this.zoom;
        ctx.strokeStyle = "#f43f5e";
        ctx.beginPath();
        ctx.moveTo(sx1, sy1);
        ctx.lineTo(sx2, sy2);
        ctx.stroke();
        const midX = (sx1 + sx2) * 0.5;
        const midY = (sy1 + sy2) * 0.5;
        const text = `${badge.px}`;
        const tw = Math.max(20, ctx.measureText(text).width + 10);
        withUprightAt(midX, midY, () => {
          ctx.fillStyle = "#f43f5e";
          ctx.beginPath();
          ctx.roundRect(midX - tw * 0.5, midY - 8, tw, 16, 4);
          ctx.fill();
          ctx.fillStyle = "#ffffff";
          ctx.textAlign = "center";
          ctx.textBaseline = "middle";
          ctx.fillText(text, midX, midY + 0.5);
        });
      }
      ctx.restore();
    }

    // Hover layer outline + Figma-style identification pill in Select/Transform mode
    if (
      this.tool === "move" &&
      this.hoveredLayer &&
      !this.isMoving &&
      !this.isResizingLayer &&
      !this.isMovingSelection
    ) {
      const hx = this.panX + this.hoveredLayer.x * this.zoom;
      const hy = this.panY + this.hoveredLayer.y * this.zoom;
      const hw = this.hoveredLayer.width * this.zoom;
      const hh = this.hoveredLayer.height * this.zoom;
      ctx.save();
      ctx.strokeStyle = "rgba(94, 163, 255, 0.78)";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(hx + 0.5, hy + 0.5, hw, hh);
      const kindTag =
        this.hoveredLayer.kind === "text"
          ? "Text"
          : this.hoveredLayer.kind === "link"
          ? "Linked"
          : "Layer";
      const label = `${kindTag} · ${this.hoveredLayer.name}`;
      ctx.font = "500 11px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(label).width + 14;
      const py = Math.max(8, hy - 22);
      withUprightAt(hx + tw * 0.5, py + 9, () => {
        ctx.fillStyle = "rgba(20, 24, 32, 0.9)";
        ctx.beginPath();
        ctx.roundRect(hx, py, tw, 18, 5);
        ctx.fill();
        ctx.strokeStyle = "rgba(94, 163, 255, 0.55)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#DCEBFF";
        ctx.fillText(label, hx + 7, py + 12.5);
      });
      ctx.restore();
    }

    // Active layer transform bounding box + 8 handles (Select/Transform) or subtle dashed bounds
    const displayBounds =
      this.isResizingLayer && this.resizePreviewBounds
        ? this.resizePreviewBounds
        : this.activeLayerBounds
        ? {
            x: this.activeLayerBounds.x + this.moveDeltaX,
            y: this.activeLayerBounds.y + this.moveDeltaY,
            width: this.activeLayerBounds.width,
            height: this.activeLayerBounds.height,
          }
        : null;

    const transforming = this.tool === "move" || this.isMoving || this.isResizingLayer || this.isRotatingLayer;
    if (displayBounds && (transforming || this.showLayerBoundary)) {
      const lx = this.panX + displayBounds.x * this.zoom;
      const ly = this.panY + displayBounds.y * this.zoom;
      const lw = displayBounds.width * this.zoom;
      const lh = displayBounds.height * this.zoom;
      ctx.save();
      if (transforming) {
        ctx.strokeStyle =
          this.isMoving || this.isResizingLayer
            ? "#5EA3FF"
            : "rgba(94, 163, 255, 0.88)";
        ctx.lineWidth = this.isMoving || this.isResizingLayer ? 1.5 : 1.25;
        ctx.strokeRect(lx + 0.5, ly + 0.5, lw, lh);

        // Draw 8 transform handles when layer can be resized
        if (this.activeLayerResizable && !this.isMoving) {
          const pts: Array<[number, number]> = [
            [lx, ly],
            [lx + lw, ly],
            [lx, ly + lh],
            [lx + lw, ly + lh],
          ];
          if (lw > 28) {
            pts.push([lx + lw * 0.5, ly], [lx + lw * 0.5, ly + lh]);
          }
          if (lh > 28) {
            pts.push([lx, ly + lh * 0.5], [lx + lw, ly + lh * 0.5]);
          }
          const hs = 8;
          for (const [px, py] of pts) {
            ctx.fillStyle = "#FFFFFF";
            ctx.strokeStyle = "#2E7CF6";
            ctx.lineWidth = 1.5;
            ctx.beginPath();
            ctx.roundRect(px - hs * 0.5, py - hs * 0.5, hs, hs, 2);
            ctx.fill();
            ctx.stroke();
          }
        }
      } else {
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = "rgba(245, 185, 72, 0.45)";
        ctx.lineWidth = 1;
        ctx.strokeRect(lx + 0.5, ly + 0.5, lw, lh);
      }

      if (this.isRotatingLayer) {
        const cx = lx + lw * 0.5;
        const cy = ly + lh * 0.5;
        const rad = (this.rotateDeltaDeg * Math.PI) / 180;
        ctx.save();
        ctx.translate(cx, cy);
        ctx.rotate(rad);
        ctx.strokeStyle = "#5EA3FF";
        ctx.lineWidth = 1.6;
        ctx.setLineDash([5, 3]);
        ctx.strokeRect(-lw * 0.5, -lh * 0.5, lw, lh);
        ctx.setLineDash([]);
        ctx.strokeStyle = "rgba(255,255,255,0.8)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(-6, 0);
        ctx.lineTo(6, 0);
        ctx.moveTo(0, -6);
        ctx.lineTo(0, 6);
        ctx.stroke();
        ctx.restore();

        const sign = this.rotateDeltaDeg > 0 ? "+" : "";
        const badge = `${sign}${this.rotateDeltaDeg.toFixed(1)}°`;
        ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = ctx.measureText(badge).width + 18;
        const bx = cx - tw * 0.5;
        const by = Math.max(8, ly - 32);
        withUprightAt(cx, by + 12, () => {
          ctx.fillStyle = "rgba(18, 22, 30, 0.94)";
          ctx.beginPath();
          ctx.roundRect(bx, by, tw, 24, 7);
          ctx.fill();
          ctx.strokeStyle = "rgba(94, 163, 255, 0.65)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#F1F3F5";
          ctx.fillText(badge, bx + 9, by + 16);
        });
      }

      if (this.isResizingLayer && this.resizeOriginBounds) {
        const pctW = Math.round(
          (displayBounds.width / Math.max(1, this.resizeOriginBounds.width)) * 100
        );
        const badge = `${displayBounds.width} × ${displayBounds.height} px (${pctW}%)`;
        ctx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = ctx.measureText(badge).width + 16;
        const by = Math.max(6, ly - 28);
        withUprightAt(lx + tw * 0.5, by + 11, () => {
          ctx.fillStyle = "rgba(18, 22, 30, 0.94)";
          ctx.beginPath();
          ctx.roundRect(lx, by, tw, 22, 6);
          ctx.fill();
          ctx.strokeStyle = "rgba(94, 163, 255, 0.55)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#F1F3F5";
          ctx.fillText(badge, lx + 8, by + 15);
        });
      } else if (this.isMoving && (this.moveDeltaX !== 0 || this.moveDeltaY !== 0)) {
        const prefix = this.moveDuplicateMode ? "COPY · " : "";
        const badge = `${prefix}${this.moveDeltaX >= 0 ? "+" : ""}${this.moveDeltaX}, ${
          this.moveDeltaY >= 0 ? "+" : ""
        }${this.moveDeltaY} px`;
        ctx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = ctx.measureText(badge).width + 16;
        const by = Math.max(6, ly - 28);
        withUprightAt(lx + tw * 0.5, by + 11, () => {
          ctx.fillStyle = this.moveDuplicateMode
            ? "rgba(23, 58, 94, 0.94)"
            : "rgba(18, 22, 30, 0.92)";
          ctx.beginPath();
          ctx.roundRect(lx, by, tw, 22, 6);
          ctx.fill();
          ctx.fillStyle = "#F1F3F5";
          ctx.fillText(badge, lx + 8, by + 15);
        });
      }
      ctx.restore();
    }

    // Live interactive first-class Shape preview
    if (this.isDrawingShape) {
      const g = this.computeShapeGeometry();
      const sx = this.panX + g.x * this.zoom;
      const sy = this.panY + g.y * this.zoom;
      const sw = g.width * this.zoom;
      const sh = g.height * this.zoom;
      const sx1 = this.panX + g.x1 * this.zoom;
      const sy1 = this.panY + g.y1 * this.zoom;
      const sx2 = this.panX + g.x2 * this.zoom;
      const sy2 = this.panY + g.y2 * this.zoom;
      const cfg = this.shapeConfig;
      ctx.save();
      if (cfg.kind === "rect" || cfg.kind === "rounded-rect") {
        const r =
          cfg.kind === "rounded-rect"
            ? Math.min(cfg.cornerRadius * this.zoom, Math.min(sw, sh) * 0.5)
            : 0;
        ctx.beginPath();
        ctx.roundRect(sx, sy, sw, sh, r);
        if (cfg.fillEnabled) {
          ctx.fillStyle = cfg.fillHex;
          ctx.globalAlpha = 0.72;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        if (cfg.strokeEnabled) {
          ctx.strokeStyle = cfg.strokeHex;
          ctx.lineWidth = Math.max(1, cfg.strokeWidth * this.zoom);
          ctx.stroke();
        }
      } else if (cfg.kind === "ellipse") {
        ctx.beginPath();
        ctx.ellipse(
          sx + sw * 0.5,
          sy + sh * 0.5,
          Math.max(1, sw * 0.5),
          Math.max(1, sh * 0.5),
          0,
          0,
          Math.PI * 2
        );
        if (cfg.fillEnabled) {
          ctx.fillStyle = cfg.fillHex;
          ctx.globalAlpha = 0.72;
          ctx.fill();
          ctx.globalAlpha = 1;
        }
        if (cfg.strokeEnabled) {
          ctx.strokeStyle = cfg.strokeHex;
          ctx.lineWidth = Math.max(1, cfg.strokeWidth * this.zoom);
          ctx.stroke();
        }
      } else {
        const angle = Math.atan2(sy2 - sy1, sx2 - sx1);
        const lw = Math.max(1.5, cfg.strokeWidth * this.zoom);
        const head = Math.max(10, lw * 3.4);
        ctx.strokeStyle = cfg.strokeEnabled ? cfg.strokeHex : cfg.fillHex;
        ctx.fillStyle = cfg.strokeEnabled ? cfg.strokeHex : cfg.fillHex;
        ctx.lineWidth = lw;
        ctx.lineCap = "round";
        ctx.beginPath();
        ctx.moveTo(sx1, sy1);
        ctx.lineTo(
          cfg.kind === "arrow" ? sx2 - Math.cos(angle) * head * 0.65 : sx2,
          cfg.kind === "arrow" ? sy2 - Math.sin(angle) * head * 0.65 : sy2
        );
        ctx.stroke();
        if (cfg.kind === "arrow") {
          ctx.beginPath();
          ctx.moveTo(sx2, sy2);
          ctx.lineTo(sx2 - head * Math.cos(angle - 0.44), sy2 - head * Math.sin(angle - 0.44));
          ctx.lineTo(sx2 - head * Math.cos(angle + 0.44), sy2 - head * Math.sin(angle + 0.44));
          ctx.closePath();
          ctx.fill();
        }
      }
      const badge = `${g.width} × ${g.height} px`;
      ctx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(badge).width + 16;
      const by = Math.max(6, sy - 28);
      withUprightAt(sx + tw * 0.5, by + 11, () => {
        ctx.fillStyle = "rgba(18, 22, 30, 0.92)";
        ctx.beginPath();
        ctx.roundRect(sx, by, tw, 22, 6);
        ctx.fill();
        ctx.fillStyle = "#F1F3F5";
        ctx.fillText(badge, sx + 8, by + 15);
      });
      ctx.restore();
    }

    // Live coordinate badge when actively dragging selected pixels / selection outline
    if (
      this.isMovingSelection &&
      this.selectionRect &&
      (this.moveSelectionDeltaX !== 0 || this.moveSelectionDeltaY !== 0)
    ) {
      const mx = this.panX + (this.selectionRect.x + this.moveSelectionDeltaX) * this.zoom;
      const my = this.panY + (this.selectionRect.y + this.moveSelectionDeltaY) * this.zoom;
      ctx.save();
      const badge = `${this.moveSelectionOutlineOnly ? "Move Outline" : "Move Pixels"} (${
        this.moveSelectionDeltaX >= 0 ? "+" : ""
      }${this.moveSelectionDeltaX}, ${this.moveSelectionDeltaY >= 0 ? "+" : ""}${
        this.moveSelectionDeltaY
      } px)`;
      ctx.font = "500 12px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(badge).width + 16;
      const by = Math.max(6, my - 28);
      withUprightAt(mx + tw * 0.5, by + 11, () => {
        ctx.fillStyle = "rgba(18, 22, 30, 0.94)";
        ctx.beginPath();
        ctx.roundRect(mx, by, tw, 22, 6);
        ctx.fill();
        ctx.fillStyle = this.moveSelectionOutlineOnly ? "#FFD086" : "#86EFAC";
        ctx.fillText(badge, mx + 8, by + 15);
      });
      ctx.restore();
    }

    // Reuse a single path for the original, symmetry axes and wrapped views.
    if (this.provisionalStroke.length > 1) {
      const path = new Path2D();
      path.moveTo(this.provisionalStroke[0].x, this.provisionalStroke[0].y);
      for (let i = 1; i < this.provisionalStroke.length; i++) {
        path.lineTo(this.provisionalStroke[i].x, this.provisionalStroke[i].y);
      }
      ctx.save();
      ctx.translate(this.panX, this.panY);
      ctx.scale(this.zoom, this.zoom);
      ctx.lineWidth = 1.5 / this.zoom;
      ctx.strokeStyle = "rgba(145, 191, 255, 0.65)";
      ctx.stroke(path);
      if (this.symmetryMode !== "off" || this.wrapAroundMode) {
        ctx.strokeStyle = "rgba(192, 132, 252, 0.55)";
        const axes = symmetryTransforms(this.doc, this.symmetryMode);
        // A stroke can cross an edge even if the adjacent copy isn't visible.
        const radius = this.wrapAroundMode ? 1 : 0;
        for (const axis of axes) {
          for (let col = -radius; col <= radius; col++) {
            for (let row = -radius; row <= radius; row++) {
              if (axis === axes[0] && !col && !row) continue;
              ctx.save();
              ctx.translate(col * this.doc.width, row * this.doc.height);
              ctx.transform(...axis);
              ctx.stroke(path);
              ctx.restore();
            }
          }
        }
      }
      ctx.restore();
    }

    // Authentic Photoshop Animated Marching Ants (1.25px alternating black/white [4,4] dashes)
    const strokeMarchingAnts = () => {
      ctx.lineWidth = 1.25;
      ctx.lineCap = "butt";
      ctx.lineJoin = "round";
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = "#000000";
      ctx.lineDashOffset = -this.antsOffset;
      ctx.stroke();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineDashOffset = -this.antsOffset + 4;
      ctx.stroke();
    };

    const drawMarquee = (rx: number, ry: number, rw: number, rh: number) => {
      const sx = Math.round(this.panX + rx * this.zoom) + 0.5;
      const sy = Math.round(this.panY + ry * this.zoom) + 0.5;
      const sw = Math.max(1, Math.round(rw * this.zoom));
      const sh = Math.max(1, Math.round(rh * this.zoom));
      ctx.save();
      ctx.beginPath();
      ctx.rect(sx, sy, sw, sh);
      strokeMarchingAnts();
      ctx.restore();
    };

    const replacingExistingSelection =
      (this.isRectSelecting || this.isLassoSelecting) && this.activeSelectionOp === "replace";

    if (
      this.showEdges && !replacingExistingSelection &&
      this.selectionRect &&
      this.selectionRect.width > 0 &&
      this.selectionRect.height > 0
    ) {
      const shiftX = this.isMovingSelection ? this.moveSelectionDeltaX : 0;
      const shiftY = this.isMovingSelection ? this.moveSelectionDeltaY : 0;
      if (this.selectionContours && this.selectionContours.length > 0) {
        // Authentic multi-loop pixel-accurate marching ants (unions, L-shapes, islands, holes, wand, lasso)
        ctx.save();
        ctx.beginPath();
        for (const loop of this.selectionContours) {
          const n = loop.length >> 1;
          if (n < 3) continue;
          const x0 = Math.round(this.panX + (loop[0] + shiftX) * this.zoom) + 0.5;
          const y0 = Math.round(this.panY + (loop[1] + shiftY) * this.zoom) + 0.5;
          ctx.moveTo(x0, y0);
          for (let i = 1; i < n; i++) {
            const px = Math.round(this.panX + (loop[i * 2] + shiftX) * this.zoom) + 0.5;
            const py = Math.round(this.panY + (loop[i * 2 + 1] + shiftY) * this.zoom) + 0.5;
            ctx.lineTo(px, py);
          }
          ctx.closePath();
        }
        strokeMarchingAnts();
        ctx.restore();
      } else if (this.selectionShape?.kind === "ellipse") {
        const sh = this.selectionShape;
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(
          this.panX + (sh.x + shiftX + sh.width * 0.5) * this.zoom,
          this.panY + (sh.y + shiftY + sh.height * 0.5) * this.zoom,
          Math.max(1, sh.width * 0.5 * this.zoom),
          Math.max(1, sh.height * 0.5 * this.zoom),
          0,
          0,
          Math.PI * 2
        );
        strokeMarchingAnts();
        ctx.restore();
      } else if (this.selectionShape?.kind === "polygon" && this.selectionShape.points.length >= 3) {
        ctx.save();
        ctx.beginPath();
        this.selectionShape.points.forEach((p, idx) => {
          const px = this.panX + (p.x + shiftX) * this.zoom;
          const py = this.panY + (p.y + shiftY) * this.zoom;
          if (idx === 0) ctx.moveTo(px, py);
          else ctx.lineTo(px, py);
        });
        ctx.closePath();
        strokeMarchingAnts();
        ctx.restore();
      } else {
        drawMarquee(
          this.selectionRect.x + shiftX,
          this.selectionRect.y + shiftY,
          this.selectionRect.width,
          this.selectionRect.height
        );
      }
    }
    if (this.isRectSelecting) {
      const box = computeMarqueeBox(
        this.rectStartDocX,
        this.rectStartDocY,
        this.rectCurDocX,
        this.rectCurDocY,
        this.rectConstrained,
        this.rectFromCenter, this.marquee
      );
      const rx = box.x;
      const ry = box.y;
      const rw = box.width;
      const rh = box.height;
      const opTint =
        this.activeSelectionOp === "add"
          ? "rgba(56, 189, 248, 0.12)"
          : this.activeSelectionOp === "subtract"
          ? "rgba(244, 63, 94, 0.14)"
          : this.activeSelectionOp === "intersect"
          ? "rgba(250, 204, 21, 0.14)"
          : "rgba(94, 163, 255, 0.06)";
      if (this.isEllipseSelect) {
        ctx.save();
        ctx.beginPath();
        ctx.ellipse(
          this.panX + (rx + rw * 0.5) * this.zoom,
          this.panY + (ry + rh * 0.5) * this.zoom,
          Math.max(1, rw * 0.5 * this.zoom),
          Math.max(1, rh * 0.5 * this.zoom),
          0,
          0,
          Math.PI * 2
        );
        ctx.fillStyle = opTint;
        ctx.fill();
        strokeMarchingAnts();
        ctx.restore();
      } else {
        const sx = Math.round(this.panX + rx * this.zoom) + 0.5;
        const sy = Math.round(this.panY + ry * this.zoom) + 0.5;
        const sw = Math.max(1, Math.round(rw * this.zoom));
        const sh = Math.max(1, Math.round(rh * this.zoom));
        ctx.save();
        ctx.beginPath();
        ctx.rect(sx, sy, sw, sh);
        if (this.activeSelectionOp !== "replace") {
          ctx.fillStyle = opTint;
          ctx.fill();
        }
        strokeMarchingAnts();
        ctx.restore();
      }
      if (rw >= 2 || rh >= 2) {
        const opPrefix =
          this.activeSelectionOp === "add"
            ? "+ Add · "
            : this.activeSelectionOp === "subtract"
            ? "− Subtract · "
            : this.activeSelectionOp === "intersect"
            ? "∩ Intersect · "
            : "";
        const badge = `${opPrefix}${Math.round(rw)} × ${Math.round(rh)} px`;
        const bx = Math.round(this.panX + rx * this.zoom);
        const by = Math.max(6, Math.round(this.panY + ry * this.zoom) - 26);
        ctx.save();
        ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = ctx.measureText(badge).width + 14;
        withUprightAt(bx + tw * 0.5, by + 10, () => {
          ctx.fillStyle = "rgba(15, 20, 30, 0.92)";
          ctx.beginPath();
          ctx.roundRect(bx, by, tw, 20, 5);
          ctx.fill();
          ctx.strokeStyle =
            this.activeSelectionOp === "add"
              ? "rgba(56, 189, 248, 0.7)"
              : this.activeSelectionOp === "subtract"
              ? "rgba(244, 63, 94, 0.75)"
              : this.activeSelectionOp === "intersect"
              ? "rgba(250, 204, 21, 0.75)"
              : "rgba(255, 255, 255, 0.16)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#F8FAFC";
          ctx.fillText(badge, bx + 7, by + 13.5);
        });
        ctx.restore();
      }
    }

    // Live Polygonal Lasso draft overlay with animated marching ants & vertex nodes
    if (this.polyLassoPoints.length > 0) {
      ctx.save();
      ctx.beginPath();
      this.polyLassoPoints.forEach((p, idx) => {
        const px = this.panX + p.x * this.zoom;
        const py = this.panY + p.y * this.zoom;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if (this.polyLassoCursor) {
        ctx.lineTo(
          this.panX + this.polyLassoCursor.x * this.zoom,
          this.panY + this.polyLassoCursor.y * this.zoom
        );
      }
      strokeMarchingAnts();
      ctx.setLineDash([]);
      this.polyLassoPoints.forEach((p, idx) => {
        const px = this.panX + p.x * this.zoom;
        const py = this.panY + p.y * this.zoom;
        if (idx === 0 && this.lastCloseLoopReady) {
          ctx.beginPath();
          ctx.arc(px, py, 9, 0, Math.PI * 2);
          ctx.strokeStyle = "#38BDF8";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.beginPath();
        ctx.arc(px, py, idx === 0 ? 5 : 3.5, 0, Math.PI * 2);
        ctx.fillStyle = idx === 0 ? (this.lastCloseLoopReady ? "#22C55E" : "#5EA3FF") : "#FFFFFF";
        ctx.fill();
        ctx.strokeStyle = "#0F172A";
        ctx.lineWidth = 1.25;
        ctx.stroke();
      });
      ctx.restore();
    }

    // Live Gradient drag rubber-band vector + endpoint rings
    if (this.isDraggingGradient && this.gradientStart && this.gradientEnd) {
      const sx = this.panX + this.gradientStart.x * this.zoom;
      const sy = this.panY + this.gradientStart.y * this.zoom;
      const ex = this.panX + this.gradientEnd.x * this.zoom;
      const ey = this.panY + this.gradientEnd.y * this.zoom;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(ex, ey);
      ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 1.5;
      ctx.stroke();
      for (const [cx, cy, r] of [
        [sx, sy, 6],
        [ex, ey, 5],
      ] as const) {
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.fillStyle = "#5EA3FF";
        ctx.fill();
        ctx.strokeStyle = "#FFFFFF";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      ctx.restore();
    }

    if (this.tool === "object-select" && this.selectionGuide?.kind === "labels" &&
        this.cursorDocX !== null && this.cursorDocY !== null && !this.isPanning) {
      const cursor = { x: this.cursorDocX, y: this.cursorDocY };
      const id = objectAt(this.selectionGuide, this.doc, this.lassoPoints[0] ?? cursor, cursor);
      if (id) {
        if (this.highlightedObject?.id !== id) {
          this.highlightedObject = { id, canvas: objectHighlight(this.selectionGuide, id) };
        }
        ctx.drawImage(this.highlightedObject.canvas, this.panX, this.panY,
          this.doc.width * this.zoom, this.doc.height * this.zoom);
      }
    }
    if ((this.tool === "history-brush" || this.tool === "quick-select" || this.tool === "refine-edge") &&
        this.cursorDocX !== null && this.cursorDocY !== null && !this.isPanning && !this.spaceHeld) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(this.panX + this.cursorDocX * this.zoom, this.panY + this.cursorDocY * this.zoom,
        this.edgeSize * this.zoom / 2, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(0,0,0,0.65)";
      ctx.lineWidth = 3;
      ctx.stroke();
      ctx.strokeStyle = "white";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.restore();
    }

    if (this.isLassoSelecting && this.lassoPoints.length > 1) {
      const lassoTint =
        this.activeSelectionOp === "add"
          ? "rgba(56, 189, 248, 0.12)"
          : this.activeSelectionOp === "subtract"
          ? "rgba(244, 63, 94, 0.14)"
          : this.activeSelectionOp === "intersect"
          ? "rgba(250, 204, 21, 0.14)"
          : "rgba(94, 163, 255, 0.08)";
      ctx.save();
      ctx.beginPath();
      const path = this.tool === "magnetic-lasso"
        ? snapTrace(this.selectionGuide, this.doc, this.lassoPoints, this.snapRadius) : this.lassoPoints;
      path.forEach((p, idx) => {
        const px = this.panX + p.x * this.zoom;
        const py = this.panY + p.y * this.zoom;
        if (idx === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      });
      if ((this.tool === "patch" || this.tool === "content-move") && this.selectionRect) {
        const start = path[0], end = path[path.length - 1];
        const dx = Math.round(end.x - start.x), dy = Math.round(end.y - start.y);
        ctx.strokeStyle = "rgba(255,255,255,.8)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.beginPath();
        ctx.translate(this.panX + dx*this.zoom, this.panY + dy*this.zoom);
        if (this.selectionContours?.length) {
          for (const loop of this.selectionContours) {
            for (let i = 0; i + 1 < loop.length; i += 2) {
              if (!i) ctx.moveTo(loop[i]*this.zoom, loop[i+1]*this.zoom);
              else ctx.lineTo(loop[i]*this.zoom, loop[i+1]*this.zoom);
            }
            ctx.closePath();
          }
        } else {
          const {x, y, width, height} = this.selectionRect;
          ctx.rect(x*this.zoom, y*this.zoom, width*this.zoom, height*this.zoom);
        }
        ctx.fillStyle = "rgba(94,163,255,.18)";
        ctx.fill("evenodd");
        strokeMarchingAnts();
      } else if (this.tool === "history-brush" || this.tool === "quick-select" || this.tool === "refine-edge") {
        ctx.lineCap = "round";
        ctx.lineJoin = "round";
        ctx.lineWidth = Math.max(1, this.edgeSize * this.zoom);
        ctx.strokeStyle = this.activeSelectionOp === "subtract" ? "rgba(248,76,96,.36)" : "rgba(67,159,255,.4)";
        ctx.stroke();
      } else {
        if (this.tool === "object-select") {
          const start = path[0], end = path[path.length - 1];
          ctx.beginPath();
          ctx.rect(this.panX + start.x * this.zoom, this.panY + start.y * this.zoom,
            (end.x-start.x) * this.zoom, (end.y-start.y) * this.zoom);
        }
        ctx.closePath();
        ctx.fillStyle = lassoTint;
        ctx.fill();
        strokeMarchingAnts();
      }
      ctx.restore();
    }

    // Real-time Before / After Split-Screen Wipe divider + pills rendered AFTER restoring artwork transform below!

    // Interactive Crop & Generative Expand overlay: outside dimming + expand glow + rule-of-thirds + badge
    if (this.cropRect && this.tool === "crop") {
      const cx = this.panX + this.cropRect.x * this.zoom;
      const cy = this.panY + this.cropRect.y * this.zoom;
      const cw = this.cropRect.width * this.zoom;
      const ch = this.cropRect.height * this.zoom;
      const isExpand =
        this.cropRect.x < 0 ||
        this.cropRect.y < 0 ||
        this.cropRect.x + this.cropRect.width > this.doc.width ||
        this.cropRect.y + this.cropRect.height > this.doc.height;

      ctx.save();
      // 1. Always dim any cropped-away interior region (doc \ crop) dark
      ctx.save();
      ctx.beginPath();
      ctx.rect(dx, dy, dw, dh);
      ctx.clip();
      ctx.fillStyle = "rgba(0, 0, 0, 0.56)";
      ctx.beginPath();
      ctx.rect(dx, dy, dw, dh);
      ctx.rect(cx, cy, cw, ch);
      ctx.fill("evenodd");
      ctx.restore();

      // 2. If expanding beyond canvas, highlight ONLY the exterior expansion zone (crop \ doc) in luminous violet
      if (isExpand) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(cx, cy, cw, ch);
        ctx.clip();
        ctx.fillStyle = "rgba(139, 92, 246, 0.24)";
        ctx.beginPath();
        ctx.rect(cx, cy, cw, ch);
        ctx.rect(dx, dy, dw, dh);
        ctx.fill("evenodd");
        ctx.restore();
      }

      ctx.strokeStyle = isExpand ? "#a78bfa" : "#91BFFF";
      ctx.lineWidth = isExpand ? 2 : 1.5;
      ctx.strokeRect(cx + 0.5, cy + 0.5, cw, ch);

      // Rule of thirds
      ctx.strokeStyle = isExpand ? "rgba(196, 181, 253, 0.35)" : "rgba(241, 243, 245, 0.32)";
      ctx.lineWidth = 1;
      for (let i = 1; i <= 2; i++) {
        ctx.beginPath();
        ctx.moveTo(cx + (cw * i) / 3, cy);
        ctx.lineTo(cx + (cw * i) / 3, cy + ch);
        ctx.moveTo(cx, cy + (ch * i) / 3);
        ctx.lineTo(cx + cw, cy + (ch * i) / 3);
        ctx.stroke();
      }

      // Machined L-bracket corner handles + mid-edge bars
      const arm = Math.min(16, Math.max(8, Math.min(cw, ch) * 0.2));
      ctx.strokeStyle = "#FFFFFF";
      ctx.lineWidth = 3;
      ctx.lineCap = "square";
      ctx.beginPath();
      // NW
      ctx.moveTo(cx, cy + arm); ctx.lineTo(cx, cy); ctx.lineTo(cx + arm, cy);
      // NE
      ctx.moveTo(cx + cw - arm, cy); ctx.lineTo(cx + cw, cy); ctx.lineTo(cx + cw, cy + arm);
      // SW
      ctx.moveTo(cx, cy + ch - arm); ctx.lineTo(cx, cy + ch); ctx.lineTo(cx + arm, cy + ch);
      // SE
      ctx.moveTo(cx + cw - arm, cy + ch); ctx.lineTo(cx + cw, cy + ch); ctx.lineTo(cx + cw, cy + ch - arm);
      // Mid-edge grips
      if (cw > 48) {
        ctx.moveTo(cx + cw * 0.5 - 8, cy); ctx.lineTo(cx + cw * 0.5 + 8, cy);
        ctx.moveTo(cx + cw * 0.5 - 8, cy + ch); ctx.lineTo(cx + cw * 0.5 + 8, cy + ch);
      }
      if (ch > 48) {
        ctx.moveTo(cx, cy + ch * 0.5 - 8); ctx.lineTo(cx, cy + ch * 0.5 + 8);
        ctx.moveTo(cx + cw, cy + ch * 0.5 - 8); ctx.lineTo(cx + cw, cy + ch * 0.5 + 8);
      }
      ctx.stroke();

      const badge = isExpand
        ? `✦ EXPAND · ${this.cropRect.width} × ${this.cropRect.height} px`
        : `${this.cropRect.width} × ${this.cropRect.height} px`;
      ctx.font = "600 12px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(badge).width + 18;
      const bx = cx;
      const by = Math.max(6, cy - 28);
      withUprightAt(bx + tw * 0.5, by + 11, () => {
        ctx.fillStyle = isExpand ? "rgba(76, 29, 149, 0.92)" : "rgba(20, 21, 23, 0.92)";
        ctx.beginPath();
        ctx.roundRect(bx, by, tw, 22, 6);
        ctx.fill();
        ctx.strokeStyle = isExpand ? "rgba(196, 181, 253, 0.65)" : "rgba(241, 243, 245, 0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#F8FAFC";
        ctx.fillText(badge, bx + 9, by + 15);
      });
      ctx.restore();
    }

    // Clone / Heal live offset source crosshair overlay (tracks cursor while painting!)
    if ((this.tool === "clone" || this.tool === "heal") && this.cloneSource) {
      let srcDocX = this.cloneSource.x;
      let srcDocY = this.cloneSource.y;
      if (this.isPainting && this.cloneStrokeStartDoc && this.cursorDocX !== null && this.cursorDocY !== null) {
        if (this.cloneAligned && this.cloneAlignedOffset) {
          srcDocX = this.cursorDocX + this.cloneAlignedOffset.x;
          srcDocY = this.cursorDocY + this.cloneAlignedOffset.y;
        } else {
          srcDocX = this.cloneSource.x + (this.cursorDocX - this.cloneStrokeStartDoc.x);
          srcDocY = this.cloneSource.y + (this.cursorDocY - this.cloneStrokeStartDoc.y);
        }
      } else if (this.cloneAligned && this.cloneAlignedOffset && this.cursorDocX !== null && this.cursorDocY !== null) {
        srcDocX = this.cursorDocX + this.cloneAlignedOffset.x;
        srcDocY = this.cursorDocY + this.cloneAlignedOffset.y;
      }
      const sx = this.panX + srcDocX * this.zoom;
      const sy = this.panY + srcDocY * this.zoom;
      ctx.save();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
      ctx.lineWidth = 2.6;
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.moveTo(sx - 11, sy);
      ctx.lineTo(sx + 11, sy);
      ctx.moveTo(sx, sy - 11);
      ctx.lineTo(sx, sy + 11);
      ctx.stroke();
      ctx.strokeStyle = "#FFD086";
      ctx.lineWidth = 1.4;
      ctx.beginPath();
      ctx.arc(sx, sy, 7, 0, Math.PI * 2);
      ctx.moveTo(sx - 11, sy);
      ctx.lineTo(sx + 11, sy);
      ctx.moveTo(sx, sy - 11);
      ctx.lineTo(sx, sy + 11);
      ctx.stroke();
      ctx.restore();
    }

    // Pen tool draft cubic Bezier path + handles + rubber-band preview overlay
    if (this.draftPathPoints.length > 0 && this.tool === "pen") {
      ctx.save();
      ctx.strokeStyle = "#91BFFF";
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      this.draftPathPoints.forEach((p, idx) => {
        const px = this.panX + p.x * this.zoom;
        const py = this.panY + p.y * this.zoom;
        if (idx === 0) {
          ctx.moveTo(px, py);
        } else {
          const prev = this.draftPathPoints[idx - 1];
          const cp1x = this.panX + (prev.handleOutX ?? prev.x) * this.zoom;
          const cp1y = this.panY + (prev.handleOutY ?? prev.y) * this.zoom;
          const cp2x = this.panX + (p.handleInX ?? p.x) * this.zoom;
          const cp2y = this.panY + (p.handleInY ?? p.y) * this.zoom;
          ctx.bezierCurveTo(cp1x, cp1y, cp2x, cp2y, px, py);
        }
      });
      ctx.stroke();

      // Rubber-band curve/segment preview from last anchor to cursor
      if (this.cursorDocX !== null && this.cursorDocY !== null && !this.isDraggingPenHandle) {
        const last = this.draftPathPoints[this.draftPathPoints.length - 1];
        const nextPt = this.shiftHeld
          ? this.snapAngle45(last, { x: this.cursorDocX, y: this.cursorDocY })
          : { x: this.cursorDocX, y: this.cursorDocY };
        const lx = this.panX + last.x * this.zoom;
        const ly = this.panY + last.y * this.zoom;
        const cp1x = this.panX + (last.handleOutX ?? last.x) * this.zoom;
        const cp1y = this.panY + (last.handleOutY ?? last.y) * this.zoom;
        const nx = this.panX + nextPt.x * this.zoom;
        const ny = this.panY + nextPt.y * this.zoom;
        ctx.save();
        ctx.strokeStyle = "rgba(145, 191, 255, 0.58)";
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(lx, ly);
        ctx.bezierCurveTo(cp1x, cp1y, nx, ny, nx, ny);
        ctx.stroke();
        ctx.restore();
      }

      // Tangent handle stems + round handle knobs + square anchors
      this.draftPathPoints.forEach((p, idx) => {
        const px = this.panX + p.x * this.zoom;
        const py = this.panY + p.y * this.zoom;
        const hasIn = p.handleInX !== undefined && p.handleInY !== undefined && (p.handleInX !== p.x || p.handleInY !== p.y);
        const hasOut = p.handleOutX !== undefined && p.handleOutY !== undefined && (p.handleOutX !== p.x || p.handleOutY !== p.y);
        if (hasIn || hasOut) {
          ctx.strokeStyle = "#F59E0B";
          ctx.lineWidth = 1.1;
          ctx.beginPath();
          if (hasIn) {
            const ix = this.panX + p.handleInX! * this.zoom;
            const iy = this.panY + p.handleInY! * this.zoom;
            ctx.moveTo(px, py);
            ctx.lineTo(ix, iy);
          }
          if (hasOut) {
            const ox = this.panX + p.handleOutX! * this.zoom;
            const oy = this.panY + p.handleOutY! * this.zoom;
            ctx.moveTo(px, py);
            ctx.lineTo(ox, oy);
          }
          ctx.stroke();
          ctx.fillStyle = "#F59E0B";
          if (hasIn) {
            ctx.beginPath();
            ctx.arc(this.panX + p.handleInX! * this.zoom, this.panY + p.handleInY! * this.zoom, 3, 0, Math.PI * 2);
            ctx.fill();
          }
          if (hasOut) {
            ctx.beginPath();
            ctx.arc(this.panX + p.handleOutX! * this.zoom, this.panY + p.handleOutY! * this.zoom, 3, 0, Math.PI * 2);
            ctx.fill();
          }
        }
        if (idx === 0 && this.lastCloseLoopReady) {
          ctx.beginPath();
          ctx.arc(px, py, 9, 0, Math.PI * 2);
          ctx.strokeStyle = "#38BDF8";
          ctx.lineWidth = 2;
          ctx.stroke();
        }
        ctx.fillStyle = idx === 0 && this.lastCloseLoopReady ? "#22C55E" : "#FFFFFF";
        ctx.strokeStyle = "#18191B";
        ctx.lineWidth = 1.25;
        ctx.fillRect(px - 3.5, py - 3.5, 7, 7);
        ctx.strokeRect(px - 3.5, py - 3.5, 7, 7);
      });
      ctx.restore();
    }

    // Brush / Eraser / Pencil / Clone / Heal / Dodge / Burn / Smudge size outline + center indicator
    // Hide over rulers, during Quick Eyedropper, when Caps Lock precision crosshair is active, or when blocked.
    if (
      this.isPaintTool() &&
      !(this.altMeasureHeld && supportsAltQuickEyedropper(this.tool)) &&
      !this.spaceHeld &&
      !this.isPanning &&
      !this.paintBlocked &&
      !this.capsLockPrecision &&
      !this.isScrubbingBrush &&
      this.lastHoverRulerAxis === null &&
      this.cursorDocX !== null &&
      this.cursorDocY !== null
    ) {
      const cx = this.panX + this.cursorDocX * this.zoom;
      const cy = this.panY + this.cursorDocY * this.zoom;
      const r = Math.max(1.5, this.brushSize * this.zoom * 0.5);
      const isCloneSampleMode =
        (this.tool === "clone" || this.tool === "heal") && this.altMeasureHeld;

      ctx.save();
      if (isCloneSampleMode) {
        // OS cursor already renders CURSORS.cloneTarget; add only the crisp SAMPLE tag
        const tag = "SAMPLE";
        ctx.font = "700 9.5px -apple-system, BlinkMacSystemFont, sans-serif";
        const tw = ctx.measureText(tag).width + 10;
        const bx = cx - tw * 0.5;
        const by = cy - Math.max(14, r) - 20;
        withUprightAt(cx, by + 8, () => {
          ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
          ctx.beginPath();
          ctx.roundRect(bx, by, tw, 16, 4);
          ctx.fill();
          ctx.strokeStyle = "rgba(251, 191, 36, 0.85)";
          ctx.lineWidth = 1;
          ctx.stroke();
          ctx.fillStyle = "#FDE68A";
          ctx.fillText(tag, bx + 5, by + 11.5);
        });
      } else {
        // Transient hardness inner ring preview when adjusting with { / }
        if (performance.now() < this.hardnessHudUntil) {
          const innerR = Math.max(0.5, r * this.brushHardness);
          const grad = ctx.createRadialGradient(cx, cy, innerR * 0.8, cx, cy, r);
          grad.addColorStop(0, "rgba(239, 68, 68, 0.42)");
          grad.addColorStop(1, "rgba(239, 68, 68, 0.0)");
          ctx.fillStyle = grad;
          ctx.beginPath();
          ctx.arc(cx, cy, r, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.strokeStyle = "rgba(0, 0, 0, 0.72)";
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        ctx.strokeStyle = "rgba(241, 243, 245, 0.92)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.arc(cx, cy, r, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle hollow center crosshair when brush >= 8px (so tiny 1–6px brushes are never obscured!)
        if (r >= 6) {
          ctx.strokeStyle = "rgba(0, 0, 0, 0.7)";
          ctx.lineWidth = 2;
          ctx.beginPath();
          ctx.moveTo(cx - 3.5, cy);
          ctx.lineTo(cx + 3.5, cy);
          ctx.moveTo(cx, cy - 3.5);
          ctx.lineTo(cx, cy + 3.5);
          ctx.stroke();
          ctx.strokeStyle = "#FFFFFF";
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(cx - 3.5, cy);
          ctx.lineTo(cx + 3.5, cy);
          ctx.moveTo(cx, cy - 3.5);
          ctx.lineTo(cx, cy + 3.5);
          ctx.stroke();
        }

        // Dodge / Burn Option temporary-inversion micro badge (+ Lighten / − Darken)
        if ((this.tool === "dodge" || this.tool === "burn") && this.altMeasureHeld) {
          const invertedLabel = this.tool === "dodge" ? "BURN −" : "DODGE +";
          ctx.font = "700 9.5px -apple-system, BlinkMacSystemFont, sans-serif";
          const tw = ctx.measureText(invertedLabel).width + 10;
          const bx = cx - tw * 0.5;
          const by = cy - r - 20;
          withUprightAt(cx, by + 8, () => {
            ctx.fillStyle = "rgba(15, 23, 42, 0.92)";
            ctx.beginPath();
            ctx.roundRect(bx, by, tw, 16, 4);
            ctx.fill();
            ctx.strokeStyle = this.tool === "dodge" ? "#F97316" : "#FACC15";
            ctx.lineWidth = 1;
            ctx.stroke();
            ctx.fillStyle = "#F8FAFC";
            ctx.fillText(invertedLabel, bx + 5, by + 11.5);
          });
        }
      }
      // Lazy Nezumi weighted pull-string tether when stabilizer active
      if (this.isPainting && this.stabilizer > 0.05) {
        const sx = this.panX + this.stabX * this.zoom;
        const sy = this.panY + this.stabY * this.zoom;
        ctx.strokeStyle = "#38BDF8";
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(sx, sy);
        ctx.lineTo(cx, cy);
        ctx.stroke();
        ctx.fillStyle = "#38BDF8";
        ctx.beginPath();
        ctx.arc(sx, sy, 3, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Pillar 4: Symmetry & Mandala Axes + Wrap-Around Tile Seam Guide
    if (this.doc && this.symmetryMode !== "off") {
      const cx = this.panX + this.doc.width * 0.5 * this.zoom;
      const cy = this.panY + this.doc.height * 0.5 * this.zoom;
      const x0 = this.panX;
      const y0 = this.panY;
      const x1 = this.panX + this.doc.width * this.zoom;
      const y1 = this.panY + this.doc.height * this.zoom;
      ctx.save();
      ctx.strokeStyle = "rgba(192, 132, 252, 0.78)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      if (this.symmetryMode === "vertical" || this.symmetryMode === "quad") {
        ctx.moveTo(cx, y0);
        ctx.lineTo(cx, y1);
      }
      if (this.symmetryMode === "horizontal" || this.symmetryMode === "quad") {
        ctx.moveTo(x0, cy);
        ctx.lineTo(x1, cy);
      }
      if (this.symmetryMode.startsWith("radial-")) {
        const spokes = Number(this.symmetryMode.split("-")[1]) || 6;
        const rad = Math.hypot(this.doc.width, this.doc.height) * 0.5 * this.zoom;
        for (let i = 0; i < spokes; i++) {
          const a = (i / spokes) * Math.PI * 2;
          ctx.moveTo(cx, cy);
          ctx.lineTo(cx + Math.cos(a) * rad, cy + Math.sin(a) * rad);
        }
      }
      ctx.stroke();
      ctx.restore();
    }
    if (this.doc && this.wrapAroundMode) {
      ctx.save();
      ctx.strokeStyle = "rgba(56, 189, 248, 0.65)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([5, 5]);
      ctx.strokeRect(
        this.panX + 0.5,
        this.panY + 0.5,
        this.doc.width * this.zoom,
        this.doc.height * this.zoom
      );
      ctx.restore();
    }

    // Pillar 5: Multi-Artboard Frames & Labels on Infinite Canvas
    if (this.doc && this.artboards.length > 0) {
      ctx.save();
      ctx.font = "600 11px -apple-system, BlinkMacSystemFont, sans-serif";
      for (const ab of this.artboards) {
        const ax = this.panX + ab.x * this.zoom;
        const ay = this.panY + ab.y * this.zoom;
        const aw = ab.width * this.zoom;
        const ah = ab.height * this.zoom;
        ctx.strokeStyle = "rgba(96, 165, 250, 0.85)";
        ctx.lineWidth = 1.5;
        ctx.strokeRect(Math.round(ax) + 0.5, Math.round(ay) + 0.5, Math.round(aw), Math.round(ah));
        const tag = `${ab.name} · ${ab.width}×${ab.height}`;
        const tw = ctx.measureText(tag).width;
        withUprightAt(ax + (tw + 12) * 0.5, ay - 13, () => {
          ctx.fillStyle = "rgba(15, 23, 42, 0.9)";
          ctx.fillRect(ax, ay - 22, tw + 12, 18);
          ctx.fillStyle = "#93C5FD";
          ctx.fillText(tag, ax + 6, ay - 9);
        });
      }
      ctx.restore();
    }

    // Pillar 5: Figma-Style Live ⌥-Hover Pixel Spacing Readouts
    if (
      this.doc &&
      this.altMeasureHeld &&
      this.tool === "move" &&
      this.activeLayerBounds &&
      !this.isMoving
    ) {
      const a = this.activeLayerBounds;
      const targetBox = this.hoveredLayer ?? {
        x: 0,
        y: 0,
        width: this.doc.width,
        height: this.doc.height,
      };
      const drawMeasure = (x1: number, y1: number, x2: number, y2: number, pxVal: number) => {
        if (pxVal <= 0) return;
        const sx1 = this.panX + x1 * this.zoom;
        const sy1 = this.panY + y1 * this.zoom;
        const sx2 = this.panX + x2 * this.zoom;
        const sy2 = this.panY + y2 * this.zoom;
        ctx.strokeStyle = "#F43F5E";
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        ctx.moveTo(sx1, sy1);
        ctx.lineTo(sx2, sy2);
        ctx.stroke();
        const mx = (sx1 + sx2) * 0.5;
        const my = (sy1 + sy2) * 0.5;
        const txt = `${Math.round(pxVal)}`;
        ctx.font = "600 10px -apple-system, BlinkMacSystemFont, monospace";
        const tw = ctx.measureText(txt).width;
        withUprightAt(mx, my - 0.5, () => {
          ctx.fillStyle = "#F43F5E";
          ctx.fillRect(mx - tw * 0.5 - 4, my - 8, tw + 8, 15);
          ctx.fillStyle = "#FFFFFF";
          ctx.fillText(txt, mx - tw * 0.5, my + 3);
        });
      };
      ctx.save();
      const aMidX = a.x + a.width * 0.5;
      const aMidY = a.y + a.height * 0.5;
      if (this.hoveredLayer) {
        // Measure gaps between active layer and hovered sibling layer
        const b = targetBox;
        if (a.x + a.width < b.x) drawMeasure(a.x + a.width, aMidY, b.x, aMidY, b.x - (a.x + a.width));
        else if (b.x + b.width < a.x) drawMeasure(b.x + b.width, aMidY, a.x, aMidY, a.x - (b.x + b.width));
        if (a.y + a.height < b.y) drawMeasure(aMidX, a.y + a.height, aMidX, b.y, b.y - (a.y + a.height));
        else if (b.y + b.height < a.y) drawMeasure(aMidX, b.y + b.height, aMidX, a.y, a.y - (b.y + b.height));
      } else {
        // Measure all 4 distances to canvas margins
        drawMeasure(0, aMidY, a.x, aMidY, a.x);
        drawMeasure(a.x + a.width, aMidY, this.doc.width, aMidY, this.doc.width - (a.x + a.width));
        drawMeasure(aMidX, 0, aMidX, a.y, a.y);
        drawMeasure(aMidX, a.y + a.height, aMidX, this.doc.height, this.doc.height - (a.y + a.height));
      }
      ctx.restore();
    }

    // Pillar 2: On-Canvas Direct Manipulation Handle (Shadow Direction / Focus Blur Center)
    if (this.directHandle && this.doc) {
      const ox = this.panX + this.directHandle.originX * this.zoom;
      const oy = this.panY + this.directHandle.originY * this.zoom;
      const hx = this.panX + this.directHandle.x * this.zoom;
      const hy = this.panY + this.directHandle.y * this.zoom;
      ctx.save();
      if (this.directHandle.kind === "shadow") {
        ctx.strokeStyle = "rgba(56, 189, 248, 0.8)";
        ctx.lineWidth = 1.5;
        ctx.setLineDash([4, 3]);
        ctx.beginPath();
        ctx.moveTo(ox, oy);
        ctx.lineTo(hx, hy);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = "rgba(56, 189, 248, 0.4)";
        ctx.beginPath();
        ctx.arc(ox, oy, 4, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = "#38BDF8";
      ctx.strokeStyle = "#0F172A";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(hx, hy, 7, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const handleLabel = this.directHandle.label;
      ctx.font = "600 10.5px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(handleLabel).width;
      withUprightAt(hx + 12 + (tw + 12) * 0.5, hy - 1, () => {
        ctx.fillStyle = "rgba(15, 23, 42, 0.88)";
        ctx.fillRect(hx + 12, hy - 11, tw + 12, 20);
        ctx.fillStyle = "#E0F2FE";
        ctx.fillText(handleLabel, hx + 18, hy + 3);
      });
      ctx.restore();
    }

    // Overlay geometry follows the view transform and never enters projection reads.
    const drawGrid = (step:number,color:string) => {
      if(step*this.zoom<4 || !this.doc)return;
      const corners=[[0,0],[0,this.cssHeight],[this.cssWidth,0],[this.cssWidth,this.cssHeight]].map(([x,y])=>this.cssToDoc(x,y));
      const xs=corners.map(p=>p.x),ys=corners.map(p=>p.y);
      const first=(p:number[])=>Math.max(0,Math.floor(Math.min(...p)/step)*step);
      const lastX=Math.min(this.doc.width,Math.max(...xs)),lastY=Math.min(this.doc.height,Math.max(...ys));
      ctx.save(); ctx.beginPath();ctx.lineWidth=1;ctx.strokeStyle=color;
      for(let i=first(xs);i<=lastX;i+=step) {
        const x=Math.floor(this.panX+i*this.zoom)+.5; ctx.moveTo(x,this.panY);ctx.lineTo(x,this.panY+this.doc.height*this.zoom);
      }
      for(let i=first(ys);i<=lastY;i+=step) {
        const y=Math.floor(this.panY+i*this.zoom)+.5; ctx.moveTo(this.panX,y);ctx.lineTo(this.panX+this.doc.width*this.zoom,y);
      }
      ctx.stroke();ctx.restore();
    };
    if(this.overlays.grid)drawGrid(this.overlays.spacing,"rgba(60,173,235,.6)");
    if(this.overlays.pixels && this.zoom>=5)drawGrid(1,"rgba(140,140,140,.55)");
    this.pins.forEach((pin,i)=>{
      const x=this.panX+(pin.x+.5)*this.zoom,y=this.panY+(pin.y+.5)*this.zoom;
      withUprightAt(x,y,()=>{ctx.save();ctx.fillStyle="#111";ctx.strokeStyle="#fff";ctx.lineWidth=1;
        ctx.beginPath();ctx.arc(x,y,8,0,Math.PI*2);ctx.fill();ctx.stroke();
        ctx.fillStyle="white";ctx.font="bold 10px system-ui";ctx.textAlign="center";ctx.fillText(String(i+1),x,y+3);ctx.restore()});
    });
    // User cyan alignment guides
    if (this.overlays.visible && this.guides.length > 0) {
      ctx.save();
      for (const g of this.guides) {
        const isDrag = g.id === this.draggingGuideId;
        ctx.strokeStyle = isDrag ? "#38BDF8" : "rgba(56, 189, 248, 0.78)";
        ctx.lineWidth = isDrag ? 1.5 : 1;
        ctx.beginPath();
        if (g.axis === "h") {
          const y = Math.round(this.panY + g.pos * this.zoom) + 0.5;
          ctx.moveTo(0, y);
          ctx.lineTo(this.cssWidth, y);
        } else {
          const x = Math.round(this.panX + g.pos * this.zoom) + 0.5;
          ctx.moveTo(x, 0);
          ctx.lineTo(x, this.cssHeight);
        }
        ctx.stroke();
      }
      ctx.restore();
    }

    // Restore upright screen-space transform BEFORE drawing UI chrome (Split Compare,
    // Brush Scrub HUD, Eyedropper Split Loupe, Pixel Rulers & Agent SOM HUD)!
    ctx.restore();

    // Real-time Before / After Split-Screen Wipe divider + upright pills
    if (this.splitCompareActive) {
      const splitX = Math.round(this.splitRatio * this.cssWidth) + 0.5;
      const midY = this.cssHeight * 0.5;
      ctx.save();
      ctx.strokeStyle = "rgba(0, 0, 0, 0.55)";
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, this.cssHeight);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.92)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.moveTo(splitX, 0);
      ctx.lineTo(splitX, this.cssHeight);
      ctx.stroke();

      ctx.fillStyle = "rgba(22, 26, 34, 0.94)";
      ctx.beginPath();
      ctx.arc(splitX, midY, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.48)";
      ctx.lineWidth = 1.25;
      ctx.stroke();
      ctx.fillStyle = "#F1F3F5";
      ctx.beginPath();
      ctx.moveTo(splitX - 9, midY);
      ctx.lineTo(splitX - 4, midY - 4);
      ctx.lineTo(splitX - 4, midY + 4);
      ctx.closePath();
      ctx.moveTo(splitX + 9, midY);
      ctx.lineTo(splitX + 4, midY - 4);
      ctx.lineTo(splitX + 4, midY + 4);
      ctx.closePath();
      ctx.fill();

      ctx.font = "600 10px -apple-system, BlinkMacSystemFont, sans-serif";
      const pillY = Math.max(76, dy + 14);
      const drawSplitPill = (text: string, x: number) => {
        const w = ctx.measureText(text).width + 16;
        ctx.fillStyle = "rgba(18, 21, 28, 0.88)";
        ctx.beginPath();
        ctx.roundRect(x, pillY, w, 20, 999);
        ctx.fill();
        ctx.strokeStyle = "rgba(255, 255, 255, 0.16)";
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = "#E8ECF3";
        ctx.fillText(text, x + 8, pillY + 13.5);
      };
      if (splitX > 100) drawSplitPill("BEFORE", splitX - 66);
      if (splitX < this.cssWidth - 100) drawSplitPill("AFTER", splitX + 12);
      ctx.restore();
    }

    // Live Photoshop-style Ctrl+Option+Drag Brush Size & Hardness HUD preview
    if (this.isScrubbingBrush) {
      const center = this.docToCss(this.brushScrubAnchorDocX, this.brushScrubAnchorDocY);
      const r = Math.max(2, this.brushSize * this.zoom * 0.5);
      const innerR = Math.max(0.5, r * this.brushHardness);
      ctx.save();
      const grad = ctx.createRadialGradient(center.x, center.y, innerR * 0.7, center.x, center.y, r);
      grad.addColorStop(0, "rgba(239, 68, 68, 0.65)");
      grad.addColorStop(1, "rgba(239, 68, 68, 0.0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(center.x, center.y, r, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.9)";
      ctx.lineWidth = 1.25;
      ctx.stroke();

      const label = `Size ${this.brushSize} px · Hardness ${Math.round(this.brushHardness * 100)}%`;
      ctx.font = "600 11.5px -apple-system, BlinkMacSystemFont, sans-serif";
      const tw = ctx.measureText(label).width + 18;
      const bx = Math.max(12, Math.min(this.cssWidth - tw - 12, center.x - tw * 0.5));
      const by = Math.max(66, center.y - r - 34);
      ctx.fillStyle = "rgba(15, 20, 30, 0.94)";
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 24, 7);
      ctx.fill();
      ctx.strokeStyle = "rgba(239, 68, 68, 0.65)";
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText(label, bx + 9, by + 16);
      ctx.restore();
    }

    // Photoshop-grade Eyedropper Split New/Old Color Loupe while drag-sampling
    if (this.isSamplingColor && this.cursorDocX !== null && this.cursorDocY !== null) {
      const cur = this.docToCss(this.cursorDocX, this.cursorDocY);
      const lr = 30;
      const newHex = this.sampleLiveColor ?? this.samplePrevColor;
      ctx.save();
      // Top semicircle = new sampled color
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, lr, Math.PI, Math.PI * 2);
      ctx.arc(cur.x, cur.y, lr - 8, Math.PI * 2, Math.PI, true);
      ctx.closePath();
      ctx.fillStyle = newHex;
      ctx.fill();
      // Bottom semicircle = previous color
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, lr, 0, Math.PI);
      ctx.arc(cur.x, cur.y, lr - 8, Math.PI, 0, true);
      ctx.closePath();
      ctx.fillStyle = this.samplePrevColor;
      ctx.fill();
      // Crisp outer/inner borders
      ctx.strokeStyle = "rgba(15, 20, 30, 0.9)";
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, lr, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = "rgba(255, 255, 255, 0.85)";
      ctx.lineWidth = 1.25;
      ctx.beginPath();
      ctx.arc(cur.x, cur.y, lr - 8, 0, Math.PI * 2);
      ctx.stroke();
      // Hex readout pill
      const tag = `${this.sampleBackground ? "BG " : ""}${newHex.toUpperCase()}`;
      ctx.font = "600 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      const tw = ctx.measureText(tag).width + 14;
      const bx = Math.max(12, Math.min(this.cssWidth - tw - 12, cur.x - tw * 0.5));
      const by = Math.max(66, cur.y - lr - 26);
      ctx.fillStyle = "rgba(15, 20, 30, 0.92)";
      ctx.beginPath();
      ctx.roundRect(bx, by, tw, 20, 6);
      ctx.fill();
      ctx.fillStyle = "#F8FAFC";
      ctx.fillText(tag, bx + 7, by + 13.5);
      ctx.restore();
    }

    // Photoshop-grade Interactive Pixel Rulers (⌘R)
    if (this.showRulers && this.doc) {
      const R = 22;
      ctx.save();
      ctx.fillStyle = "rgba(18, 20, 26, 0.92)";
      ctx.fillRect(0, 0, this.cssWidth, R);
      ctx.fillRect(0, 0, R, this.cssHeight);
      ctx.strokeStyle = "rgba(255, 255, 255, 0.12)";
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(0, R + 0.5);
      ctx.lineTo(this.cssWidth, R + 0.5);
      ctx.moveTo(R + 0.5, 0);
      ctx.lineTo(R + 0.5, this.cssHeight);
      ctx.stroke();

      // Choose clean adaptive major step based on zoom
      const targetScreenStep = 72;
      const rawStep = targetScreenStep / Math.max(this.zoom, 0.05);
      const niceSteps = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000];
      const majorStep = niceSteps.find((s) => s >= rawStep) ?? 2000;
      const minorStep = majorStep / 5;

      ctx.font = "500 9.5px -apple-system, BlinkMacSystemFont, monospace";
      ctx.fillStyle = "rgba(226, 232, 240, 0.72)";
      ctx.strokeStyle = "rgba(226, 232, 240, 0.34)";

      // Project document coordinates along the ruler axes so mirrored and rotated views stay accurate.
      const pTopL = this.cssToDoc(R, R);
      const pTopR = this.cssToDoc(this.cssWidth, R);
      const pBotL = this.cssToDoc(R, this.cssHeight);
      const isRotated = Math.abs(this.viewRotationDeg) > 0.05;

      ctx.beginPath();
      if (!isRotated) {
        // Unrotated (normal or horizontally mirrored): project exact document X/Y ticks via docToCss.
        const minDocX = Math.floor(Math.min(pTopL.x, pTopR.x) / minorStep) * minorStep;
        const maxDocX = Math.ceil(Math.max(pTopL.x, pTopR.x) / minorStep) * minorStep;
        for (let d = minDocX; d <= maxDocX; d += minorStep) {
          const sx = Math.round(this.docToCss(d, 0).x) + 0.5;
          if (sx <= R || sx > this.cssWidth) continue;
          const isMajor = Math.abs(d % majorStep) < 0.001;
          ctx.moveTo(sx, isMajor ? 5 : 14);
          ctx.lineTo(sx, R);
          if (isMajor) {
            ctx.fillText(String(Math.round(d)), sx + 3, 12);
          }
        }
        const minDocY = Math.floor(Math.min(pTopL.y, pBotL.y) / minorStep) * minorStep;
        const maxDocY = Math.ceil(Math.max(pTopL.y, pBotL.y) / minorStep) * minorStep;
        for (let d = minDocY; d <= maxDocY; d += minorStep) {
          const sy = Math.round(this.docToCss(0, d).y) + 0.5;
          if (sy <= R || sy > this.cssHeight) continue;
          const isMajor = Math.abs(d % majorStep) < 0.001;
          ctx.moveTo(isMajor ? 5 : 14, sy);
          ctx.lineTo(R, sy);
        }
        ctx.stroke();

        const firstMajorY = Math.floor(minDocY / majorStep) * majorStep;
        for (let d = firstMajorY; d <= maxDocY; d += majorStep) {
          const sy = Math.round(this.docToCss(0, d).y) + 0.5;
          if (sy <= R + 6 || sy > this.cssHeight) continue;
          ctx.save();
          ctx.translate(11, sy + 3);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(String(Math.round(d)), 0, 0);
          ctx.restore();
        }
      } else {
        // Rotated view: project viewport-aligned ticks relative to the rotated document origin (0,0)
        // in document-pixel scale so tick spacing and origin remain true under arbitrary view rotation!
        const originScreen = this.docToCss(0, 0);
        const minOffX = Math.floor((R - originScreen.x) / this.zoom / minorStep) * minorStep;
        const maxOffX = Math.ceil((this.cssWidth - originScreen.x) / this.zoom / minorStep) * minorStep;
        for (let d = minOffX; d <= maxOffX; d += minorStep) {
          const sx = Math.round(originScreen.x + d * this.zoom) + 0.5;
          if (sx <= R || sx > this.cssWidth) continue;
          const isMajor = Math.abs(d % majorStep) < 0.001;
          ctx.moveTo(sx, isMajor ? 5 : 14);
          ctx.lineTo(sx, R);
          if (isMajor) {
            ctx.fillText(String(Math.round(d)), sx + 3, 12);
          }
        }
        const minOffY = Math.floor((R - originScreen.y) / this.zoom / minorStep) * minorStep;
        const maxOffY = Math.ceil((this.cssHeight - originScreen.y) / this.zoom / minorStep) * minorStep;
        for (let d = minOffY; d <= maxOffY; d += minorStep) {
          const sy = Math.round(originScreen.y + d * this.zoom) + 0.5;
          if (sy <= R || sy > this.cssHeight) continue;
          const isMajor = Math.abs(d % majorStep) < 0.001;
          ctx.moveTo(isMajor ? 5 : 14, sy);
          ctx.lineTo(R, sy);
        }
        ctx.stroke();

        const firstMajorY = Math.floor(minOffY / majorStep) * majorStep;
        for (let d = firstMajorY; d <= maxOffY; d += majorStep) {
          const sy = Math.round(originScreen.y + d * this.zoom) + 0.5;
          if (sy <= R + 6 || sy > this.cssHeight) continue;
          ctx.save();
          ctx.translate(11, sy + 3);
          ctx.rotate(-Math.PI / 2);
          ctx.fillText(String(Math.round(d)), 0, 0);
          ctx.restore();
        }
      }

      // Live cyan cursor ticks on both rulers (uses docToCss so rotated & mirrored cursors match!)
      if (this.cursorDocX !== null && this.cursorDocY !== null) {
        const sc = this.docToCss(this.cursorDocX, this.cursorDocY);
        const cx = Math.round(sc.x) + 0.5;
        const cy = Math.round(sc.y) + 0.5;
        ctx.strokeStyle = "#38BDF8";
        ctx.lineWidth = 1.25;
        ctx.beginPath();
        if (cx > R && cx < this.cssWidth) {
          ctx.moveTo(cx, 0);
          ctx.lineTo(cx, R);
        }
        if (cy > R && cy < this.cssHeight) {
          ctx.moveTo(0, cy);
          ctx.lineTo(R, cy);
        }
        ctx.stroke();
      }

      // Corner origin square (signals rotated/mirrored view mode subtly)
      ctx.fillStyle = "rgba(24, 27, 36, 0.98)";
      ctx.fillRect(0, 0, R, R);
      ctx.fillStyle = isRotated || this.viewMirroredX ? "#38BDF8" : "rgba(148, 163, 184, 0.72)";
      ctx.fillText(isRotated ? "°" : this.viewMirroredX ? "⇄" : "px", isRotated ? 7 : 4, 14);
      ctx.restore();
    }

    // Computer-Use Agent Mode (⇧⌘A): Set-of-Mark Canvas Layer Tags & Fixed Telemetry HUD
    if (this.agentMode && this.doc) {
      const somPalette = ["#FACC15", "#38BDF8", "#F43F5E", "#4ADE80", "#C084FC", "#FB923C"];
      ctx.save();
      ctx.font = "700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      let markIdx = 0;
      for (const lb of this.layerBoxes) {
        if (!lb.visible || lb.width <= 0 || lb.height <= 0) continue;
        markIdx += 1;
        const col = somPalette[(markIdx - 1) % somPalette.length];
        const c0 = this.docToCss(lb.x, lb.y);
        const c1 = this.docToCss(lb.x + lb.width, lb.y);
        const c2 = this.docToCss(lb.x + lb.width, lb.y + lb.height);
        const c3 = this.docToCss(lb.x, lb.y + lb.height);
        const isActive = lb.id === this.activeLayerId;

        ctx.strokeStyle = col;
        ctx.lineWidth = isActive ? 2.5 : 1.5;
        ctx.setLineDash(isActive ? [] : [4, 3]);
        ctx.beginPath();
        ctx.moveTo(Math.round(c0.x) + 0.5, Math.round(c0.y) + 0.5);
        ctx.lineTo(Math.round(c1.x) + 0.5, Math.round(c1.y) + 0.5);
        ctx.lineTo(Math.round(c2.x) + 0.5, Math.round(c2.y) + 0.5);
        ctx.lineTo(Math.round(c3.x) + 0.5, Math.round(c3.y) + 0.5);
        ctx.closePath();
        ctx.stroke();
        ctx.setLineDash([]);

        const minX = Math.min(c0.x, c1.x, c2.x, c3.x);
        const minY = Math.min(c0.y, c1.y, c2.y, c3.y);
        const tag = `[#${markIdx} ${lb.name.slice(0, 18)}]`;
        const tw = ctx.measureText(tag).width;
        const ty = Math.max(this.showRulers ? 24 : 4, Math.round(minY));
        const tx = Math.max(this.showRulers ? 24 : 4, Math.round(minX));
        ctx.fillStyle = col;
        ctx.fillRect(tx, ty, tw + 8, 16);
        ctx.fillStyle = "#090B10";
        ctx.fillText(tag, tx + 4, ty + 11.5);
      }

      // Fixed high-contrast Computer-Use Coordinate & Bounds Strip (top-center below rulers)
      const cx = this.cursorDocX !== null ? Math.round(this.cursorDocX) : "—";
      const cy = this.cursorDocY !== null ? Math.round(this.cursorDocY) : "—";
      const ab = this.activeLayerBounds
        ? `[${Math.round(this.activeLayerBounds.x)},${Math.round(this.activeLayerBounds.y)},${Math.round(this.activeLayerBounds.width)},${Math.round(this.activeLayerBounds.height)}]`
        : "none";
      const sel = this.doc.selection && !this.doc.selection.empty
        ? `[${Math.round(this.doc.selection.x)},${Math.round(this.doc.selection.y)},${Math.round(this.doc.selection.width)},${Math.round(this.doc.selection.height)}]`
        : "none";
      const hudText = `AGENT SOM · DOC ${this.doc.width}x${this.doc.height} REV#${this.doc.revision} · CURSOR (${cx},${cy}) · LAYER ${ab} · SEL ${sel} · ZOOM ${Math.round(this.zoom * 100)}%`;
      ctx.font = "700 10.5px ui-monospace, SFMono-Regular, Menlo, monospace";
      const hw = ctx.measureText(hudText).width + 18;
      const hx = Math.max(this.showRulers ? 28 : 10, Math.round((this.cssWidth - hw) * 0.5));
      const hy = this.showRulers ? 28 : 10;
      ctx.fillStyle = "rgba(9, 11, 16, 0.94)";
      ctx.fillRect(hx, hy, hw, 22);
      ctx.strokeStyle = "#FACC15";
      ctx.lineWidth = 1.5;
      ctx.strokeRect(hx + 0.5, hy + 0.5, hw - 1, 21);
      ctx.fillStyle = "#FEF08A";
      ctx.fillText(hudText, hx + 9, hy + 14.5);
      ctx.restore();
    }
  }
}
