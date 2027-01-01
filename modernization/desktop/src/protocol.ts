import { Channel, invoke } from "@tauri-apps/api/core";

export interface DirtyRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface LevelsSettings {
  inLow?: number;
  inHigh?: number;
  gamma?: number;
  outLow?: number;
  outHigh?: number;
}

export interface FilterProperties extends LevelsSettings {
  levelChannels?: Partial<Record<RgbChannel, LevelsSettings>>;
  stdDevX?: number;
  stdDevY?: number;
  blackLevel?: number;
  exposure?: number;
  stdDev?: number;
  scale?: number;
  threshold?: number;
  x?: number;
  y?: number;
  radius?: number;
  opacity?: number;
  hue?: number;
  chroma?: number;
  lightness?: number;
  originalTemperature?: number;
  intendedTemperature?: number;
  shadows?: number;
  highlights?: number;
  whitepoint?: number;
  softness?: number;
  proportion?: number;
  channel?: "value" | "red" | "green" | "blue" | "alpha";
  points?: Array<[number, number]>;
  range?: "shadows" | "midtones" | "highlights";
  cyanRed?: number;
  magentaGreen?: number;
  yellowBlue?: number;
  preserveLuminosity?: boolean;
  ranges?: Record<
    "shadows" | "midtones" | "highlights",
    { cyanRed: number; magentaGreen: number; yellowBlue: number }
  >;
  [key: string]: unknown;
}

export type SupportedFilterOp =
  | "gegl:gaussian-blur"
  | "gegl:exposure"
  | "gegl:levels"
  | "gimp:levels"
  | "gegl:unsharp-mask"
  | "gegl:dropshadow"
  | "gegl:hue-chroma"
  | "gegl:color-temperature"
  | "gegl:shadows-highlights"
  | "gegl:vignette"
  | "gegl:brightness-contrast"
  | "gegl:invert-gamma"
  | "gegl:saturation"
  | "gegl:mono-mixer"
  | "gimp:posterize"
  | "gimp:threshold"
  | "gegl:motion-blur-linear"
  | "gegl:noise-rgb"
  | "gegl:median-blur"
  | "gegl:high-pass"
  | "gegl:pixelize"
  | "gegl:lens-distortion"
  | "gegl:bloom"
  | "gegl:noise-reduction"
  | "gegl:focus-blur"
  | "gimp:curves"
  | "gimp:color-balance";

export const SUPPORTED_FILTER_OPS: readonly SupportedFilterOp[] = [
  "gegl:gaussian-blur",
  "gegl:exposure",
  "gegl:levels",
  "gimp:levels",
  "gegl:unsharp-mask",
  "gegl:dropshadow",
  "gegl:hue-chroma",
  "gegl:color-temperature",
  "gegl:shadows-highlights",
  "gegl:vignette",
  "gegl:brightness-contrast",
  "gegl:invert-gamma",
  "gegl:saturation",
  "gegl:mono-mixer",
  "gimp:posterize",
  "gimp:threshold",
  "gegl:motion-blur-linear",
  "gegl:noise-rgb",
  "gegl:median-blur",
  "gegl:high-pass",
  "gegl:pixelize",
  "gegl:lens-distortion",
  "gegl:bloom",
  "gegl:noise-reduction",
  "gegl:focus-blur",
  "gimp:curves",
  "gimp:color-balance",
] as const;

export const SUPPORTED_FILTER_OP_SET = new Set<string>(SUPPORTED_FILTER_OPS);

export interface LayerShapeInfo {
  kind: ShapeKind;
  x: number;
  y: number;
  width: number;
  height: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  cornerRadius: number;
  fillEnabled: boolean;
  fillHex: string;
  strokeEnabled: boolean;
  strokeHex: string;
  strokeWidth: number;
}

export interface HistoryTimelineEntry {
  steps: number;
  label: string;
}

export interface HistoryTimeline {
  undo: HistoryTimelineEntry[];
  redo: HistoryTimelineEntry[];
}

export type ShapeKind = "rect" | "rounded-rect" | "ellipse" | "line" | "arrow";

export type AlignMode =
  | "left"
  | "centerH"
  | "right"
  | "top"
  | "centerV"
  | "bottom"
  | "distributeH"
  | "distributeV";

export type WorkspacePreset =
  | "essentials"
  | "photography"
  | "design"
  | "illustration"
  | "retouching"
  | "advanced";

export type UiDensity = "comfortable" | "compact";

export interface LayerLinkInfo {
  path: string;
  broken: boolean;
  scaleX: number;
  scaleY: number;
  originalWidth: number;
  originalHeight: number;
}

export interface PathNode {
  id: string;
  name: string;
  visible: boolean;
  strokeCount: number;
  anchorCount: number;
}

export interface HistogramResult {
  scope: "merged" | "layer";
  bins: number;
  pixelCount: number;
  value: number[];
  red: number[];
  green: number[];
  blue: number[];
  precision: string;
}

export interface RecipeOutputSpec {
  scale: number;
  filename: string;
}

export interface ExportRecipe {
  id: string;
  schema: number;
  name: string;
  sourceKind: "document" | "group" | "layer";
  sourceLayerId: string | null;
  sourceLabel: string;
  boundsMode: "document" | "layer" | "fixed";
  boundsX: number;
  boundsY: number;
  boundsWidth: number;
  boundsHeight: number;
  sampling: "nearest" | "linear" | "cubic";
  format: "png" | "jpeg" | "webp" | "tiff";
  quality: number;
  bitDepth: number;
  matteHex: string;
  trim: boolean;
  outputs: RecipeOutputSpec[];
}

export interface CompatibilityIssue {
  classification: "needs-resource" | "appearance-only" | "approximate" | "editable";
  layerId: string | null;
  layerName: string | null;
  resource: string | null;
  summary: string;
  detail: string;
  canDisplayFaithfully: boolean;
}

export interface CompatibilityReport {
  compatibilityIssueCount?: number;
  protectedOpen: boolean;
  canDisplayFaithfully: boolean;
  issues: CompatibilityIssue[];
}

export interface ColorSampleResult {
  x: number;
  y: number;
  scope: "merged" | "layer";
  radius: number;
  documentRgba: [number, number, number, number];
  srgb8: [number, number, number, number];
  srgbHex: string;
  outOfGamut: boolean;
  profile: ColorProfileSummary;
  precision: string;
}

export interface AssistConfig {
  enabled: boolean;
  endpointUrl: string;
  workflowTemplate: string;
  maxOutputCount: number;
  timeoutSeconds: number;
  maxBytes: number;
}

export interface AssistConnectionTest {
  reachable: boolean;
  endpoint: string;
  statusCode: number | null;
  serverInfo: string;
  missingNodes: string[];
  trustBoundaryNotice: string;
  error: string | null;
}

export interface AssistJob {
  workerSession: string;
  jobId: string;
  state: "queued" | "running" | "completed" | "canceled" | "failed";
  endpoint: string;
  workflowTemplate: string;
  documentId: string;
  incarnation: number;
  sourceRevision: number;
  sourceLayerId: string | null;
  bounds: { x: number; y: number; width: number; height: number };
  cropPath: string;
  maskPath: string;
  patchSha256: string;
  convertedTo8bitSrgb: boolean;
  promptPreview: string;
  seed: number;
  createdAtMs: number;
  candidates: Array<{ index: number; path: string; bytes: number }>;
  error: string | null;
}

export interface BatchConfig {
  inputs: string[];
  outputDir: string;
  maxLongEdge: number;
  format: "jpeg" | "png" | "webp" | "tiff";
  quality: number;
  matteHex: string;
  allowOverwrite: boolean;
}

export interface BatchItemReport {
  inputPath: string;
  destPath: string;
  filename: string;
  status:
    | "ready"
    | "collision"
    | "overwrite_blocked"
    | "completed"
    | "failed"
    | "canceled";
  origWidth: number | null;
  origHeight: number | null;
  outWidth: number | null;
  outHeight: number | null;
  resized: boolean;
  hadAlpha: boolean;
  matteApplied: boolean;
  bytes: number | null;
  warnings: string[];
  error: string | null;
}

export interface BatchSummary {
  dryRun: boolean;
  canceled: boolean;
  total: number;
  readyOrCompleted: number;
  failed: number;
  skipped: number;
  collisions: number;
  overwriteBlocked: number;
  items: BatchItemReport[];
}

export interface EngineInventory {
  gimpVersion: string;
  geglVersion: string;
  bablVersion: string;
  gtkLinked: boolean;
  totalGeglOperations: number;
  codecs: Array<{
    format: string;
    canImport: boolean;
    canExport: boolean;
    required: boolean;
    loaderOp: string;
    saverOp: string;
  }>;
  liveFilters: Array<{
    operation: string;
    label: string;
    available: boolean;
  }>;
}

export interface CommandSchemaEntry {
  id: string;
  version: number;
  category: string;
  mutatesDocument: boolean;
  createsUndo: boolean;
  previewSupported: boolean;
  requiredGrants: string[];
}

export interface DiagnosticsReport {
  appName: string;
  appVersion: string;
  os: string;
  arch: string;
  configDir: string;
  recoverableCount: number;
  worker: WorkerStatus;
}

export interface FilterNode {
  opacity?: number;
  blendMode?: string;
  id: string;
  name: string;
  operation: string;
  visible: boolean;
  properties: FilterProperties;
}

export type InlineStyle = {
  bold?:boolean; italic?:boolean; underline?:boolean; strike?:boolean;
  font?:string; fontSize?:number; colorHex?:string;
};
export type TypeRun = InlineStyle & {start:number;end:number};
export interface LayerTextInfo {
  styleRuns?:TypeRun[];
  content: string;
  font: string;
  fontSize: number;
  rotation?: number;
  colorHex: string;
  lineSpacing?: number;
  letterSpacing?: number;
  justify?: "left" | "center" | "right" | "fill";
  boxMode?: "dynamic" | "fixed";
  boxWidth?: number;
  boxHeight?: number;
  hasMarkup?: boolean;
}

export interface LayerAdjustmentInfo {
  values?: number[];
  relative?: boolean;
  startColor?: string;
  endColor?: string;
  kind: string;
  operation: string;
  clipToBelow: boolean;
}

export type RgbChannel = "red" | "green" | "blue";
export interface BlendRangePair {
  thisLayer: number[];
  underlying: number[];
}

export interface LayerStylesConfig {
  blendIf?: BlendRangePair & { enabled: boolean; channels?: Partial<Record<RgbChannel, BlendRangePair>> };
  globalLightAngle?: number;
  dropShadow?: { enabled: boolean; blur: number; distance: number; opacity: number; color: string; angle?: number };
  outerGlow?: { enabled: boolean; radius: number; opacity: number; color: string };
  stroke?: { enabled: boolean; size: number; position: "outside" | "inside" | "center"; opacity: number; color: string };
  innerShadow?: { enabled: boolean; blur: number; distance: number; opacity: number; color: string; angle?: number };
  innerGlow?: { enabled: boolean; radius: number; opacity: number; color: string };
  bevel?: { enabled: boolean; size: number; opacity: number; angle?: number };
  colorOverlay?: { enabled: boolean; opacity: number; color: string };
  gradientOverlay?: { enabled: boolean; opacity: number; angle: number; startColor: string; endColor: string };
}

export interface SmartObjectInfo {
  linkedFile?: string;
  quad?: number[];
  id: string;
  version: string;
  format: "xcf" | "psd" | "psb" | "png" | "jpg";
  sourceWidth: number;
  sourceHeight: number;
}

export interface LayerComp {
  id: string;
  name: string;
  visibility: boolean;
  position: boolean;
  appearance: boolean;
}

export interface LayerNode {
  warpRig?: import("./components/PinWarpDialog").WarpRig;
  pathType?: import("./components/LayoutTools").PathType;
  typePathId?: string;
  artboard?: {x:number;y:number;width:number;height:number};
  typeStyleId?: string;
  vectorMask?: boolean;
  vectorPathId?: string;
  vectorParts?: {pathId?:string;op:"add"|"subtract"|"intersect"}[];
  fillSource?: import("./components/FillLayerDialog").FillConfig;
  hasFilterMask?: boolean;
  filterMaskVersion?: string;
  styleCompanion?: boolean;
  smartObject?: SmartObjectInfo;
  id: string;
  name: string;
  kind: "group" | "text" | "link" | "layer";
  mode?: string;
  clipped?: boolean;
  adjustment?: LayerAdjustmentInfo;
  styles?: LayerStylesConfig;
  aiRecipe?: Record<string, unknown> | null;
  offsetX: number;
  offsetY: number;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
  maskSettings?: {density:number;feather:number};
  lockAlpha?: boolean;
  lockPosition?: boolean;
  colorTag?: number;
  lockContent: boolean;
  hasAlpha?: boolean;
  hasMask: boolean;
  maskId: string | null;
  maskLockContent: boolean;
  maskApplied?: boolean;
  showMask?: boolean;
  text?: LayerTextInfo;
  shape?: LayerShapeInfo;
  link?: LayerLinkInfo;
  filters: FilterNode[];
  children: LayerNode[];
}

export interface SelectionSummary {
  canReselect?: boolean;
  empty: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  /** Exact GIMP boundary contour loops `[x0, y0, x1, y1, ...]` (outer edges, islands, and holes). */
  contours?: number[][];
}

export interface HistorySummary {
  canUndo: boolean;
  undoLabel: string | null;
  canRedo: boolean;
  redoLabel: string | null;
  undoDepth: number;
  redoDepth: number;
  undoTopId?: number;
  undoCount?: number;
}

export interface ColorProfileSummary {
  name: string;
  baseType?: "rgb" | "grayscale" | "indexed";
  indexedColors?: string[];
  isRgb: boolean;
  isLinear: boolean;
  isBuiltin: boolean;
  simulationName?: string;
  isCmykProof?: boolean;
}

export interface SelectionChannel {
  plate?: {mode:"rgb"|"cmyk"|"lab"|"spot";index?:number;setId?:string;profile?:string;colorHex?:string;solidity?:number};
  id: string;
  name: string;
  visible: boolean;
  locked: boolean;
}

export interface MaskView {
  channelId: string;
  grayscale: boolean;
  opacity: number;
}

export interface DocumentSnapshot {
  guides?: {axis:"h"|"v";pos:number}[];
  typeStyles?: import("./components/TypeStylesDialog").TypeStyle[];
  layerComps?: LayerComp[];
  webSlices?: import("./components/WebSlicesDialog").WebSlice[];
  historySnapshots?: { id: string; name: string; revision: number }[];
  alphaChannels?: SelectionChannel[];
  oversizedSnapshot?: boolean;
  session?: string;
  exchangeSeq?: number;
  document: string;
  incarnation: number;
  revision: number;
  path: string;
  name: string;
  imported?: boolean;
  importedPath?: string;
  width: number;
  height: number;
  resolutionX?: number;
  resolutionY?: number;
  precision: string;
  colorProfile?: ColorProfileSummary;
  selection?: SelectionSummary;
  dirty: boolean;
  dirtyCount: number;
  warnings: string[];
  compatibility?: CompatibilityReport;
  history: HistorySummary;
  layers: LayerNode[];
  paths?: PathNode[];
}

export interface RecoveryEntry {
  ownerPid?: number | null;
  docKey: string;
  displayName: string;
  sourcePath: string;
  revision: number;
  width: number;
  height: number;
  savedAtMs: number;
  generation: number;
  checkpointPath: string;
  sha256: string;
  sourceSavedAtMs?: number | null;
  sourceSha256?: string | null;
  sourceExists?: boolean;
  sourceCurrentMtimeMs?: number | null;
  sourceChangedExternally?: boolean;
}

export interface ProtocolError {
  uncertainOutcome?: boolean;
  details?: {
    document: string;
    incarnation: number;
    revision: number;
    restoredPreview?: boolean;
    restoredPreviewAt?: { revision: number; exchangeSeq: number };
    dirtyRegions?: DirtyRect[];
  };
  code: string;
  message: string;
  target?: string;
}

export interface Envelope<T = Record<string, unknown>> {
  /** Local correlation for failures that may arrive after a tab switch. */
  requestDocument?: Pick<DocumentSnapshot, "document" | "incarnation" | "session">;
  uncertainOutcome?: boolean;
  exchangeSeq?: number;
  protocol: number;
  requestId: string;
  ok: boolean;
  session?: string;
  workerMs: number;
  hostMs?: number;
  data?: T;
  error?: ProtocolError;
}

export interface WorkerStatus {
  running: boolean;
  crashed: boolean;
  pid: number | null;
  session: string | null;
  gimpVersion: string | null;
  workerPath: string;
  spawnCount: number;
  lastExitNote: string | null;
  recentStderr: string[];
}

export interface DefaultFixtures {
  repoRoot: string;
  f0Path: string;
  f0MissingOpPath: string;
  defaultSaveDir: string;
}

export interface RecentDocument {
  path: string;
  name: string;
  lastOpenedMs: number;
}

export interface NewDocumentDefaults {
  width: number;
  height: number;
  unit: "px" | "in" | "mm" | "cm";
  resolution: number;
  precision: string;
  background: "transparent" | "white" | "black";
}

export interface WorkspacePrefs {
  schemaVersion?: number;
  theme: "dark" | "light" | "system";
  locale: "system" | "en" | "es" | "de";
  workspacePreset?: WorkspacePreset;
  density?: UiDensity;
  layoutLocked?: boolean;
  autoExpandLayer?: boolean;
  autoStartAgentMcp?: boolean;
  agentMcpPort?: number;
  autoCheckUpdates?: boolean;
  autoInstallUpdates?: boolean;
  showLayerBoundary: boolean;
  skippedUpdateVersion?: string;
  inspectorWidth: number;
  propertiesSplitPct: number;
  recentEnabled: boolean;
  recentFiles: RecentDocument[];
  lastNewDoc: NewDocumentDefaults;
}

export interface SafeModeStatus {
  active: boolean;
  reason: string | null;
  consecutiveUncleanStartups: number;
  channel: string;
  managedByHub?: boolean;
  assistSuppressed: boolean;
}

export const DEFAULT_PREFS: WorkspacePrefs = {
  schemaVersion: 1,
  theme: "dark",
  locale: "system",
  workspacePreset: "essentials",
  density: "comfortable",
  layoutLocked: false,
  autoExpandLayer: true,
  showLayerBoundary: false,
  inspectorWidth: 320,
  propertiesSplitPct: 58,
  recentEnabled: true,
  recentFiles: [],
  lastNewDoc: {
    width: 1920,
    height: 1080,
    unit: "px",
    resolution: 300,
    precision: "u8-non-linear",
    background: "white",
  },
};

export interface TileMeta {
  document?: string;
  incarnation?: number;
  revision: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
  stride: number;
  format: string;
  workerMs: number;
  hostMs: number;
  bytes: number;
}

export interface TilePayload {
  meta: TileMeta;
  pixels: Uint8Array;
}

export interface ThumbnailMeta {
  layerId: string;
  component: TargetComponent;
  width: number;
  height: number;
  stride: number;
  format: string;
  revision: number;
  workerMs: number;
  hostMs: number;
  bytes: number;
}

export interface ThumbnailPayload {
  meta: ThumbnailMeta;
  pixels: Uint8Array;
}

export interface PaintCoord {
  x: number;
  y: number;
  pressure: number;
  xtilt?: number;
  ytilt?: number;
  timeMs?: number;
}

export type TargetComponent = "layer" | "mask";

export interface ActiveTarget {
  layerId: string;
  component: TargetComponent;
}

export interface TelemetryStats {
  lastCommand: string;
  lastCommandWorkerMs: number;
  lastCommandHostMs: number;
  lastTileWorkerMs: number;
  lastTileHostMs: number;
  lastTileUploadMs: number;
  lastTileBytes: number;
  lastDirtyRects: number;
  lastInvalidatedTiles: number;
  totalTilesFetched: number;
  cachedTiles: number;
  lastFrameIntervalMs: number;
  activeScale: number;
}

export const EMPTY_TELEMETRY: TelemetryStats = {
  lastCommand: "—",
  lastCommandWorkerMs: 0,
  lastCommandHostMs: 0,
  lastTileWorkerMs: 0,
  lastTileHostMs: 0,
  lastTileUploadMs: 0,
  lastTileBytes: 0,
  lastDirtyRects: 0,
  lastInvalidatedTiles: 0,
  totalTilesFetched: 0,
  cachedTiles: 0,
  lastFrameIntervalMs: 0,
  activeScale: 1,
};

export interface BlendModeOption {
  nick: string;
  label: string;
  groupOnly?: boolean;
  group?: "normal" | "darken" | "lighten" | "contrast" | "invert" | "component";
}

export const BLEND_MODES: BlendModeOption[] = [
  { nick: "pass-through", label: "Pass Through", groupOnly: true, group: "normal" },
  { nick: "normal", label: "Normal", group: "normal" },
  { nick: "dissolve", label: "Dissolve", group: "normal" },

  { nick: "darken-only", label: "Darken", group: "darken" },
  { nick: "multiply", label: "Multiply", group: "darken" },
  { nick: "burn", label: "Color Burn", group: "darken" },
  { nick: "linear-burn", label: "Linear Burn", group: "darken" },

  { nick: "lighten-only", label: "Lighten", group: "lighten" },
  { nick: "screen", label: "Screen", group: "lighten" },
  { nick: "dodge", label: "Color Dodge", group: "lighten" },
  { nick: "addition", label: "Linear Dodge (Add)", group: "lighten" },

  { nick: "overlay", label: "Overlay", group: "contrast" },
  { nick: "softlight", label: "Soft Light", group: "contrast" },
  { nick: "hardlight", label: "Hard Light", group: "contrast" },
  { nick: "vivid-light", label: "Vivid Light", group: "contrast" },
  { nick: "linear-light", label: "Linear Light", group: "contrast" },
  { nick: "pin-light", label: "Pin Light", group: "contrast" },
  { nick: "hard-mix", label: "Hard Mix", group: "contrast" },

  { nick: "difference", label: "Difference", group: "invert" },
  { nick: "exclusion", label: "Exclusion", group: "invert" },
  { nick: "subtract", label: "Subtract", group: "invert" },
  { nick: "divide", label: "Divide", group: "invert" },
  { nick: "grain-extract", label: "Grain Extract", group: "invert" },
  { nick: "grain-merge", label: "Grain Merge", group: "invert" },

  { nick: "hsv-hue", label: "Hue", group: "component" },
  { nick: "hsv-saturation", label: "Saturation", group: "component" },
  { nick: "hsl-color", label: "Color", group: "component" },
  { nick: "luminance", label: "Luminosity", group: "component" },
];

const isTauriRuntime = (): boolean =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

export async function setDirtyDocsCount(count: number): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>("set_dirty_docs_count", { count });
  } catch {
    // Non-Tauri browser preview fallback
  }
}

export async function confirmAppExit(): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke<void>("confirm_app_exit");
  } catch {
    // Non-Tauri browser preview fallback
  }
}

export async function getSafeModeStatus(): Promise<SafeModeStatus> {
  return invoke<SafeModeStatus>("get_safe_mode_status");
}

export async function markStartupHealthy(): Promise<SafeModeStatus> {
  return invoke<SafeModeStatus>("mark_startup_healthy");
}

export async function resetSafeMode(): Promise<SafeModeStatus> {
  return invoke<SafeModeStatus>("reset_safe_mode");
}

export async function getWorkspacePrefs(): Promise<WorkspacePrefs> {
  return invoke<WorkspacePrefs>("get_workspace_prefs");
}

export async function saveWorkspacePrefs(
  prefs: WorkspacePrefs
): Promise<WorkspacePrefs> {
  if (!isTauriRuntime()) return prefs;
  return invoke<WorkspacePrefs>("save_workspace_prefs", { prefs });
}

export async function listExportRecipes(): Promise<ExportRecipe[]> {
  return invoke<ExportRecipe[]>("recipes_list");
}

export async function saveExportRecipe(recipe: ExportRecipe): Promise<ExportRecipe[]> {
  return invoke<ExportRecipe[]>("recipes_upsert", { recipe });
}

export async function deleteExportRecipe(recipeId: string): Promise<ExportRecipe[]> {
  return invoke<ExportRecipe[]>("recipes_delete", { recipeId });
}

export async function getPortableRecipeJson(
  recipe: ExportRecipe
): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("recipes_portable_json", { recipe });
}

export async function listRecoverable(): Promise<RecoveryEntry[]> {
  return invoke<RecoveryEntry[]>("recovery_list");
}

export type DiscardStatus = "deleted" | "absent" | "replaced";

export async function settleDiscardedDocument(workerSession: string, document: string, incarnation: number) {
  return invoke<void>("settle_discarded_document", { workerSession, document, incarnation });
}

export async function discardRecovery(docKey: string, expected: RecoveryEntry): Promise<DiscardStatus> {
  return invoke<DiscardStatus>("recovery_discard", { docKey, expected });
}

export async function saveRecoveryCheckpoint(params: {
  expectedPrevious?: RecoveryEntry;
  expectedSession: string;
  document: string;
  incarnation: number;
  docKey: string;
  displayName: string;
  sourcePath: string;
  currentPath?: string;
  revision: number;
  width: number;
  height: number;
}): Promise<RecoveryEntry> {
  return invoke<RecoveryEntry>("recovery_checkpoint", params);
}

export async function getWorkerStatus(): Promise<WorkerStatus> {
  return invoke<WorkerStatus>("worker_status");
}

export interface ActiveWorkerRequestInfo {
  operationId: number;
  command: string;
  elapsedMs: number;
  pid?: number | null;
}

export async function getWorkerActiveRequest(): Promise<ActiveWorkerRequestInfo | null> {
  return invoke<ActiveWorkerRequestInfo | null>("worker_active_request");
}

export async function cancelWorkerRequest(): Promise<boolean> {
  return invoke<boolean>("cancel_worker_request");
}

export async function restartWorker(
  force: boolean,
  acknowledgedSession?: string,
  cancelActiveOnly = false,
  operationId?: number
): Promise<WorkerStatus> {
  return invoke<WorkerStatus>(
    "worker_restart",
    cancelActiveOnly
      ? { force, acknowledgedSession, cancelActiveOnly: true, operationId }
      : { force, acknowledgedSession }
  );
}

export async function getDefaultFixtures(): Promise<DefaultFixtures> {
  return invoke<DefaultFixtures>("get_default_fixtures");
}

export async function getDiagnosticsReport(): Promise<DiagnosticsReport> {
  return invoke<DiagnosticsReport>("get_diagnostics_report");
}

export async function getAssistConfig(): Promise<AssistConfig> {
  return invoke<AssistConfig>("assist_get_config");
}

export async function saveAssistConfig(config: AssistConfig): Promise<AssistConfig> {
  return invoke<AssistConfig>("assist_save_config", { config });
}

export async function testAssistConnection(
  config: AssistConfig
): Promise<AssistConnectionTest> {
  return invoke<AssistConnectionTest>("assist_test_connection", { config });
}

export async function startAssistRepair(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  scope: "merged" | "layer";
  layerId: string | null;
  padding: number;
  prompt: string;
  seed: number;
}): Promise<AssistJob> {
  return invoke<AssistJob>("assist_start_repair", params);
}

export async function listAssistJobs(): Promise<AssistJob[]> {
  return invoke<AssistJob[]>("assist_list_jobs");
}

export async function cancelAssistJob(jobId: string): Promise<AssistJob> {
  return invoke<AssistJob>("assist_cancel_job", { jobId });
}

export async function discardAssistJob(jobId: string): Promise<void> {
  return invoke<void>("assist_discard_job", { jobId });
}

export async function readAssistImage(path: string): Promise<Uint8Array> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("assist_read_image", { path });
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
}

export async function planBatchExport(config: BatchConfig): Promise<BatchSummary> {
  return invoke<BatchSummary>("automation_plan_batch", { config });
}

export async function runBatchExport(config: BatchConfig): Promise<BatchSummary> {
  return invoke<BatchSummary>("automation_run_batch", { config });
}

export async function cancelBatchExport(): Promise<void> {
  return invoke<void>("automation_cancel_batch");
}

let skillRecorderHook: ((step: RecordedSkillStep) => void) | null = null;
// Keyed by `${session}::${document}::${incarnation}::${previewId}` so
// overlapping live previews across tabs never corrupt each other (M1).
const activePreviewFilterArgs = new Map<string, Record<string, unknown>>();
const activeOpacityGestureArgs = new Map<string, { layerId?: string; layerIds?: string[]; opacity?: number }>();

function stripGestureId(args: Record<string, unknown>): Record<string, unknown> {
  const out = { ...args };
  delete out.gestureId;
  return out;
}

function makePreviewKey(
  opts: { expectedSession?: string; document?: string; incarnation?: number },
  previewId: string
): string {
  return `${opts.expectedSession ?? ""}::${opts.document ?? ""}::${opts.incarnation ?? ""}::${previewId}`;
}

function findRecorderEntry<T>(
  map: Map<string, T>,
  opts: { expectedSession?: string; document?: string; incarnation?: number },
  id: string
): { key: string; value: T } | null {
  const exactKey = makePreviewKey(opts, id);
  const exact = map.get(exactKey);
  if (exact !== undefined) return { key: exactKey, value: exact };
  if (!opts.expectedSession) {
    const suffix = `::${opts.document ?? ""}::${opts.incarnation ?? ""}::${id}`;
    for (const [k, v] of map.entries()) {
      if (k.endsWith(suffix)) return { key: k, value: v };
    }
  }
  return null;
}

function stripPreviewId(args: Record<string, unknown>): Record<string, unknown> {
  const { previewId: _ignored, ...clean } = args;
  return clean;
}

export function setSkillRecorderHook(cb: ((step: RecordedSkillStep) => void) | null): void {
  skillRecorderHook = cb;
}

const QUIET_RECORD_COMMANDS = new Set([
  "session.ping",
  "session.inventory",
  "session.commands",
  "session.documents",
  "document.snapshot",
  "document.state",
  "document.open",
  "document.importImage",
  "document.openFilterMask",
  "document.openSmart",
  "document.create",
  "document.close",
  "document.save",
  "document.saveCopy",
  "document.exportImage",
  "image.histogram",
  "image.previewIndexed",
  "assist.capturePatch",
  "projection.readRect",
  "layer.exportPng",
  "layer.thumbnail",
  "layer.fillTile",
  "mask.setShow",
  "filter.maskBytes",
  "smart.bytes",
  "path.geometry",
  "paint.captureTip",
  "color.sample",
  "layer.pickAt",
  "text.listFonts",
  "export.estimateSize",
  "history.list",
  "paint.begin",
  "paint.append",
  "paint.cancel",
  "paint.commit",
  "opacity.begin",
  "opacity.update",
  "opacity.cancel",
  "filter.previewUpdate",
  "filter.previewAbort",
]);

export function resetSkillRecorderPreviewState(): void {
  activePreviewFilterArgs.clear();
  activeOpacityGestureArgs.clear();
}

export async function docCommand<T = Record<string, unknown>>(
  command: string,
  opts: (
    | { document: string; incarnation: number; expectedSession: string }
    | { document?: undefined; incarnation?: undefined; expectedSession?: string }
  ) & {
    baseRevision?: number;
    arguments?: Record<string, unknown>;
  } = {}
): Promise<Envelope<T>> {
  const args = opts.arguments ?? {};
  // Capture the active recorder before awaiting the IPC round-trip so toggling
  // recording mid-flight never drops an in-flight recorded command or spuriously
  // records an unrelated pre-existing command.
  const recorderAtDispatch = skillRecorderHook;
  const dispatchPreviewId =
    typeof args.previewId === "string" ? args.previewId : null;
  const dispatchGestureId =
    typeof args.gestureId === "string" ? args.gestureId : null;
  const commitPreviewSnapshot =
    command === "filter.commitLive" && dispatchPreviewId
      ? findRecorderEntry(activePreviewFilterArgs, opts, dispatchPreviewId)?.value ?? null
      : null;
  const commitOpacitySnapshot =
    command === "opacity.commit" && dispatchGestureId
      ? findRecorderEntry(activeOpacityGestureArgs, opts, dispatchGestureId)?.value ?? null
      : null;

  const env = await invoke<Envelope<T>>("doc_command", {
    command,
    expectedSession: opts.expectedSession ?? null,
    document: opts.document ?? null,
    incarnation: opts.incarnation ?? null,
    baseRevision: opts.baseRevision ?? null,
    arguments: args,
  });

  if (!env.ok && opts.document && opts.incarnation !== undefined) {
    return { ...env, requestDocument: {
      document: opts.document, incarnation: opts.incarnation, session: opts.expectedSession ?? env.session,
    } };
  }

  if (env.ok) {
    if (command === "filter.previewBegin") {
      const pid =
        env.data &&
        typeof env.data === "object" &&
        typeof (env.data as Record<string, unknown>).previewId === "string"
          ? ((env.data as Record<string, unknown>).previewId as string)
          : null;
      if (pid) {
        activePreviewFilterArgs.set(makePreviewKey(opts, pid), stripPreviewId(args));
      }
    } else if (command === "filter.previewUpdate" && dispatchPreviewId) {
      const hit = findRecorderEntry(activePreviewFilterArgs, opts, dispatchPreviewId);
      if (hit) {
        const existing = hit.value;
        const prevProps =
          existing.properties && typeof existing.properties === "object"
            ? (existing.properties as Record<string, unknown>)
            : {};
        const nextProps =
          args.properties && typeof args.properties === "object"
            ? (args.properties as Record<string, unknown>)
            : null;
        activePreviewFilterArgs.set(hit.key, {
          ...existing,
          ...stripPreviewId(args),
          ...(nextProps ? { properties: { ...prevProps, ...nextProps } } : {}),
        });
      }
    } else if (command === "filter.previewAbort" && dispatchPreviewId) {
      const hit = findRecorderEntry(activePreviewFilterArgs, opts, dispatchPreviewId);
      if (hit) activePreviewFilterArgs.delete(hit.key);
    } else if (command === "filter.commitLive" && dispatchPreviewId) {
      const hit = findRecorderEntry(activePreviewFilterArgs, opts, dispatchPreviewId);
      if (hit) activePreviewFilterArgs.delete(hit.key);
    } else if (command === "opacity.begin") {
      const gid =
        env.data &&
        typeof env.data === "object" &&
        typeof (env.data as Record<string, unknown>).gestureId === "string"
          ? ((env.data as Record<string, unknown>).gestureId as string)
          : null;
      if (gid) {
        activeOpacityGestureArgs.set(makePreviewKey(opts, gid), {
          layerId: typeof args.layerId === "string" ? args.layerId : undefined,
          layerIds: Array.isArray(args.layerIds) ? [...args.layerIds] : undefined,
        });
      }
    } else if (command === "opacity.update" && dispatchGestureId) {
      const hit = findRecorderEntry(activeOpacityGestureArgs, opts, dispatchGestureId);
      if (hit && typeof args.opacity === "number") {
        activeOpacityGestureArgs.set(hit.key, { ...hit.value, opacity: args.opacity });
      }
    } else if ((command === "opacity.cancel" || command === "opacity.commit") && dispatchGestureId) {
      const hit = findRecorderEntry(activeOpacityGestureArgs, opts, dispatchGestureId);
      if (hit) activeOpacityGestureArgs.delete(hit.key);
    }
  }

  if (
    env.ok &&
    recorderAtDispatch &&
    !QUIET_RECORD_COMMANDS.has(command) &&
    !(command === "layer.setMode" && (args.preview === true || args.restorePreview === true)) &&
    command !== "filter.previewBegin"
  ) {
    // The primary layer can return to its starting value while other
    // selected layers still change. Only the worker knows the whole set.
    if ((command === "opacity.commit" || command === "layer.setMode") &&
        env.data && typeof env.data === "object" &&
        "committed" in env.data && env.data.committed === false) return env;
    if (command === "filter.commitLive" && commitPreviewSnapshot) {
      const cleanArgs = stripPreviewId(commitPreviewSnapshot);
      recorderAtDispatch({
        command: "filter.commitLive",
        arguments: cleanArgs,
        label: String(cleanArgs.name ?? cleanArgs.operation ?? "Live Filter"),
      });
    } else if (command === "opacity.commit" && commitOpacitySnapshot) {
      if (typeof commitOpacitySnapshot.opacity !== "number") return env;
      const cleanArgs: Record<string, unknown> = {
        ...stripGestureId(args),
        ...(commitOpacitySnapshot.layerIds ? { layerIds: commitOpacitySnapshot.layerIds } : {}),
        ...(commitOpacitySnapshot.layerId ? { layerId: commitOpacitySnapshot.layerId } : {}),
        opacity: commitOpacitySnapshot.opacity,
      };
      recorderAtDispatch({
        command: "opacity.commit",
        arguments: cleanArgs,
        label:
          typeof cleanArgs.opacity === "number"
            ? `Layer Opacity ${Math.round(cleanArgs.opacity * 100)}%`
            : "Layer Opacity",
      });
    } else {
      const cleanArgs =
        command === "filter.commitLive"
          ? stripPreviewId(args)
          : command === "opacity.commit"
          ? stripGestureId(args)
          : { ...args };
      // A hover baseline belongs to the live UI. Replay resolves its own
      // original mode, and the agent API rejects this transient field.
      if (command === "layer.setMode") delete cleanArgs.baselineMode;
      recorderAtDispatch({
        command,
        arguments: cleanArgs,
        label: String(cleanArgs.name ?? cleanArgs.preset ?? cleanArgs.operation ?? command),
      });
    }
  }
  return env;
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8");

function encodePackedBinary(meta: unknown, payload: Uint8Array): Uint8Array {
  const metaBytes = textEncoder.encode(JSON.stringify(meta));
  const out = new Uint8Array(4 + metaBytes.byteLength + payload.byteLength);
  const view = new DataView(out.buffer);
  view.setUint32(0, metaBytes.byteLength, true);
  out.set(metaBytes, 4);
  out.set(payload, 4 + metaBytes.byteLength);
  return out;
}

function decodePackedBinary<M>(raw: ArrayBuffer | Uint8Array): {
  meta: M;
  pixels: Uint8Array;
} {
  const bytes =
    raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
  if (bytes.byteLength < 4) {
    throw new Error("Truncated binary response frame from host");
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const metaLen = view.getUint32(0, true);
  if (bytes.byteLength < 4 + metaLen) {
    throw new Error(`Truncated binary metadata (${metaLen} bytes)`);
  }
  const meta = JSON.parse(
    textDecoder.decode(bytes.subarray(4, 4 + metaLen))
  ) as M;
  const pixels = bytes.subarray(4 + metaLen);
  return { meta, pixels };
}

export async function readProjectionTile(params: {
  maskView?: MaskView;
  expectedSession: string;
  document: string;
  incarnation: number;
  x: number;
  y: number;
  width: number;
  height: number;
  scale: number;
}): Promise<TilePayload> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("projection_tile", {
    maskView: params.maskView,
    expectedSession: params.expectedSession,
    document: params.document,
    incarnation: params.incarnation,
    x: params.x,
    y: params.y,
    width: params.width,
    height: params.height,
    scale: params.scale,
  });
  return decodePackedBinary<TileMeta>(raw);
}

export async function readLayerThumbnail(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  layerId: string;
  component: TargetComponent;
  maxSize?: number;
}): Promise<ThumbnailPayload> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("layer_thumbnail", {
    expectedSession: params.expectedSession,
    document: params.document,
    incarnation: params.incarnation,
    layerId: params.layerId,
    component: params.component,
    maxSize: params.maxSize ?? 56,
  });
  return decodePackedBinary<ThumbnailMeta>(raw);
}

export function findLayerById(
  layers: LayerNode[],
  id: string | null
): LayerNode | null {
  if (!id) return null;
  for (const layer of layers) {
    if (layer.id === id) return layer;
    if (layer.children.length > 0) {
      const found = findLayerById(layer.children, id);
      if (found) return found;
    }
  }
  return null;
}

export interface LayerLocation {
  layer: LayerNode;
  parentId: string | null;
  index: number;
  siblings: LayerNode[];
}

export function findLayerLocation(
  layers: LayerNode[],
  id: string | null,
  parentId: string | null = null
): LayerLocation | null {
  if (!id) return null;
  for (let i = 0; i < layers.length; i++) {
    const layer = layers[i];
    if (layer.id === id) {
      return { layer, parentId, index: i, siblings: layers };
    }
    if (layer.children.length > 0) {
      const found = findLayerLocation(layer.children, id, layer.id);
      if (found) return found;
    }
  }
  return null;
}

export function flattenLayers(
  layers: LayerNode[],
  depth = 0
): Array<{ layer: LayerNode; depth: number }> {
  const out: Array<{ layer: LayerNode; depth: number }> = [];
  for (const layer of layers) {
    out.push({ layer, depth });
    if (layer.children.length > 0) {
      out.push(...flattenLayers(layer.children, depth + 1));
    }
  }
  return out;
}

export function pickDefaultLayer(layers: LayerNode[]): LayerNode | null {
  const subject = findLayerByName(layers, "Subject");
  if (subject) return subject;
  const flat = flattenLayers(layers);
  const raster = flat.find((e) => e.layer.kind === "layer");
  return raster?.layer ?? flat[0]?.layer ?? null;
}

function findLayerByName(layers: LayerNode[], name: string): LayerNode | null {
  for (const layer of layers) {
    if (layer.name === name) return layer;
    if (layer.children.length > 0) {
      const found = findLayerByName(layer.children, name);
      if (found) return found;
    }
  }
  return null;
}


// ============================================================================
// Universal MCP Client Types & Tauri Host Commands (Hedra, Magnific, Higgsfield, Any MCP)
// ============================================================================

export type McpTransport = "http" | "stdio";

export type McpProviderHint =
  | "magnific"
  | "hedra"
  | "higgsfield"
  | "scenario"
  | "fal"
  | "replicate"
  | "comfyui"
  | "custom";

export interface McpToolSpec {
  name: string;
  title?: string | null;
  description: string;
  inputSchema: Record<string, unknown>;
}

export interface McpOAuthState {
  accessToken?: string | null;
  refreshToken?: string | null;
  expiresAtMs?: number | null;
  tokenEndpoint?: string | null;
  clientId?: string | null;
  clientSecret?: string | null;
  scope?: string | null;
}

export interface McpServerConfig {
  id: string;
  name: string;
  providerHint: McpProviderHint | string;
  transport: McpTransport;
  enabled: boolean;
  command: string;
  args: string[];
  env: Record<string, string>;
  url: string;
  headers: Record<string, string>;
  oauth?: McpOAuthState | null;
  timeoutSeconds: number;
  cachedTools: McpToolSpec[];
  lastConnectedMs?: number | null;
  lastServerInfo?: string | null;
  lastError?: string | null;
  allowPrivateNetwork?: boolean;
}

export interface McpConnectResult {
  ok: boolean;
  server: McpServerConfig;
  serverInfo: string;
  tools: McpToolSpec[];
  error?: string | null;
  authRequired?: boolean;
  oauthSupported?: boolean;
  authHint?: string | null;
}

export interface McpOAuthSession {
  sessionId: string;
  serverId: string;
  serverName: string;
  state:
    | "discovering"
    | "waiting_for_browser"
    | "exchanging"
    | "completed"
    | "failed"
    | "canceled";
  authorizeUrl?: string | null;
  statusMessage: string;
  error?: string | null;
  connectResult?: McpConnectResult | null;
}

export interface DiscoveredLocalMcp {
  sourceApp: string;
  configPath: string;
  serverId: string;
  name: string;
  providerHint: string;
  transport: McpTransport | string;
  endpointPreview: string;
  alreadyConfigured: boolean;
}

export interface LocalMcpImportPick {
  configPath: string;
  serverId: string;
}

export type McpCanvasSource =
  | "full-canvas"
  | "active-layer"
  | "selection-crop"
  | "selection-mask"
  | "disk-file";

export type McpImageFormat =
  | "data-uri"
  | "data-uri-array"
  | "base64"
  | "base64-array"
  | "file-path"
  | "file-path-array"
  | "prepared-upload-url"
  | "prepared-upload-url-array"
  | "scenario-asset"
  | "scenario-asset-array"
  | "scenario-alpha-mask";

export interface McpCanvasBinding {
  source: McpCanvasSource;
  format: McpImageFormat;
  diskPath?: string | null;
}

export interface McpOutputAsset {
  index: number;
  path: string;
  mimeType: string;
  bytes: number;
  sourceLabel: string;
}

export interface McpCapturedRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  maskPath?: string | null;
  sourceRevision?: number | null;
  sourceLayerId?: string | null;
}

export interface McpRunJob {
  jobId: string;
  state: "running" | "completed" | "failed" | "canceled";
  stage?: string;
  stageStep?: number;
  stageTotal?: number;
  serverId: string;
  serverName: string;
  toolName: string;
  createdAtMs: number;
  finishedAtMs?: number | null;
  durationMs?: number | null;
  documentId?: string | null;
  incarnation?: number | null;
  session?: string | null;
  capturedRegion?: McpCapturedRegion | null;
  assets: McpOutputAsset[];
  textOutput: string;
  warnings?: string[];
  error?: string | null;
}

export async function listMcpServers(): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_list_servers");
}

export async function upsertMcpServer(
  server: McpServerConfig
): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_upsert_server", { server });
}

export async function deleteMcpServer(
  serverId: string
): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_delete_server", { serverId });
}

export async function importMcpServersJson(
  rawJson: string
): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_import_json", { rawJson });
}

export async function connectMcpServer(
  serverId: string
): Promise<McpConnectResult> {
  return invoke<McpConnectResult>("mcp_connect_server", { serverId });
}

export async function runMcpTool(params: {
  serverId: string;
  toolName: string;
  arguments: Record<string, unknown>;
  bindings?: Record<string, McpCanvasBinding>;
  document?: string | null;
  workerSession?: string;
  incarnation?: number | null;
  activeLayerId?: string | null;
  scope?: "selection" | "layer" | "canvas" | "generate" | null;
}): Promise<McpRunJob> {
  if (params.document != null && !params.workerSession?.trim()) {
    throw new Error("STALE_SESSION: Missing originating worker");
  }
  return invoke<McpRunJob>("mcp_run_tool", {
    workerSession: params.workerSession ?? null,
    serverId: params.serverId,
    toolName: params.toolName,
    arguments: params.arguments,
    bindings: params.bindings ?? null,
    document: params.document ?? null,
    incarnation: params.incarnation ?? null,
    activeLayerId: params.activeLayerId ?? null,
    scope: params.scope ?? null,
  });
}

export async function listMcpJobs(): Promise<McpRunJob[]> {
  return invoke<McpRunJob[]>("mcp_list_jobs");
}

export async function discardMcpJob(jobId: string): Promise<void> {
  return invoke<void>("mcp_discard_job", { jobId });
}

export async function cancelMcpJob(jobId: string): Promise<McpRunJob | null> {
  return invoke<McpRunJob | null>("mcp_cancel_job", { jobId });
}

export async function fitMcpCandidate(params: {
  assetPath: string;
  width: number;
  height: number;
  mode?: "exact" | "contain" | "cover" | "smart-mask";
}): Promise<string> {
  return invoke<string>("mcp_fit_candidate", {
    assetPath: params.assetPath,
    width: params.width,
    height: params.height,
    mode: params.mode ?? null,
  });
}

export async function fitMcpCandidateInfo(params: {
  assetPath: string;
  width: number;
  height: number;
  mode?: "exact" | "contain" | "cover" | "smart-mask";
}): Promise<{ path: string; width: number; height: number }> {
  return invoke<{ path: string; width: number; height: number }>(
    "mcp_fit_candidate_info",
    {
      assetPath: params.assetPath,
      width: params.width,
      height: params.height,
      mode: params.mode ?? "contain",
    }
  );
}

export async function readMcpAsset(path: string): Promise<Uint8Array> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("mcp_read_asset", { path });
  return raw instanceof Uint8Array ? raw : new Uint8Array(raw as ArrayBuffer);
}

export async function startMcpOAuth(serverId: string): Promise<McpOAuthSession> {
  return invoke<McpOAuthSession>("mcp_start_oauth", { serverId });
}

export async function getMcpOAuthStatus(): Promise<McpOAuthSession | null> {
  return invoke<McpOAuthSession | null>("mcp_oauth_status");
}

export async function cancelMcpOAuth(): Promise<void> {
  return invoke<void>("mcp_cancel_oauth");
}

export async function signOutMcpOAuth(serverId: string): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_sign_out_oauth", { serverId });
}

export async function scanLocalMcpApps(): Promise<DiscoveredLocalMcp[]> {
  return invoke<DiscoveredLocalMcp[]>("mcp_scan_local_apps");
}

export async function importLocalMcpApps(
  picks: LocalMcpImportPick[]
): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_import_local_apps", { picks });
}

export async function quickAddMcpInput(rawInput: string): Promise<McpServerConfig[]> {
  return invoke<McpServerConfig[]>("mcp_quick_add", { rawInput });
}

export interface UpdateCheckResult {
  currentVersion: string;
  latestVersion: string;
  updateAvailable: boolean;
  releaseName: string;
  releaseUrl: string;
  downloadUrl: string;
  downloadAssetName?: string | null;
  automaticAssetName?: string | null;
  previousInstallFailed: boolean;
  publishedAt?: string | null;
  releaseNotes: string;
  os: string;
}

export async function checkForUpdates(): Promise<UpdateCheckResult> {
  return invoke<UpdateCheckResult>("check_for_updates");
}

export function prepareUpdate(version: string, automatic: boolean, onProgress: (percent: number) => void) {
  const progress = new Channel<number>();
  progress.onmessage = onProgress;
  return invoke<void>("prepare_update", { version, automatic, progress });
}

export function cancelUpdate() {
  return invoke<void>("cancel_update");
}

export async function openExternalUrl(url: string): Promise<void> {
  return invoke<void>("open_external_url", { url });
}

export async function queryMcpTool(params: {
  serverId: string;
  toolName: string;
  arguments?: Record<string, unknown>;
}): Promise<Record<string, unknown>> {
  return invoke<Record<string, unknown>>("mcp_query_tool", {
    serverId: params.serverId,
    toolName: params.toolName,
    arguments: params.arguments ?? {},
  });
}

export async function clipboardTempPngPath(): Promise<string> {
  return invoke<string>("clipboard_temp_png_path");
}

export async function clipboardTextAction(cut: boolean): Promise<void> {
  if (/Mac/.test(navigator.platform)) {
    await invoke("clipboard_text_action", { cut });
  } else {
    document.execCommand(cut ? "cut" : "copy");
  }
}

export async function clipboardWritePng(path: string): Promise<boolean> {
  return invoke<boolean>("clipboard_write_png", { path });
}

export async function clipboardReadPng(previousPath?: string): Promise<string | null> {
  return invoke<string | null>("clipboard_read_png", { previousPath });
}

export interface ClipboardImageSize {
  width: number;
  height: number;
}

export async function clipboardImageSize(): Promise<ClipboardImageSize | null> {
  if (!isTauriRuntime()) return null;
  return invoke<ClipboardImageSize | null>("clipboard_image_size");
}

export async function clipboardReleasePng(path: string): Promise<void> {
  await invoke<void>("clipboard_release_png", { path }).catch(() => {});
}

export interface ImportedPsdLayer {
  artboard?:LayerNode["artboard"];
  floatPath?: string;
  vectorPath?: {points:import("./components/PathEditorDialog").PathAnchor[];disabled:boolean;
    parts?:{points:import("./components/PathEditorDialog").PathAnchor[];op:"add"|"subtract"|"intersect"}[]};
  fillSource?: Record<string,unknown>;
  adjustment?: { kind: string; properties: FilterProperties };
  styles?: LayerStylesConfig;
  smartFilters?: Omit<FilterNode, "id">[];
  filterMaskPath?: string;
  text?: LayerTextInfo;
  smartObject?: Omit<SmartObjectInfo, "id"> & { objectId: string; path: string };
  id: string;
  kind: "layer" | "group";
  parentId?: string | null;
  name: string;
  pngPath: string;
  x: number;
  y: number;
  width: number;
  height: number;
  opacity: number;
  visible: boolean;
  mode: string;
  clipped: boolean;
  maskPngPath?: string | null;
  maskDisabled: boolean;
}

export interface ExternalImportResult {
  alphaChannels?: { name: string; path: string; spotColor?:string; solidity?:number; process?:{mode:"lab"|"cmyk";index:number} }[];
  kind: "raster" | "psd-layers";
  name: string;
  width: number;
  height: number;
  rasterPath?: string | null;
  layers: ImportedPsdLayer[];
  formatLabel: string;
  bitDepth?: number;
  warnings?: string[];
  dpiX?: number;
  dpiY?: number;
  iccPath?: string;
  exifPath?: string;
  xmpPath?: string;
}

export async function importExternalImage(path: string): Promise<ExternalImportResult> {
  return invoke<ExternalImportResult>("import_external_image", { path });
}

export function stageSmartSource(doc: DocumentSnapshot, layerId: string): Promise<string> {
  return invoke<string>("stage_smart_source", {
    session: doc.session, document: doc.document, incarnation: doc.incarnation, revision: doc.revision, layerId,
  });
}

export async function cleanupExternalImportFiles(paths: string[]): Promise<void> {
  if (paths.length === 0) return;
  await invoke("cleanup_external_import_files", { paths }).catch(() => {});
}

export async function exportExternalFormat(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  destPath: string;
  format: "psd" | "psb" | "heic" | "pdf" | "cmyk-tiff" | "cmyk-jpeg";
  quality?: number;
  bitDepth?: 8 | 16 | 32;
}): Promise<{ path: string; format: string; bitDepth?: number; bytes: number; layerCount?: number; groupCount?: number; maskCount?: number }> {
  return invoke("export_external_format", {
    expectedSession: params.expectedSession,
    document: params.document,
    incarnation: params.incarnation,
    destPath: params.destPath,
    format: params.format,
    quality: params.quality ?? 92,
    bitDepth: params.bitDepth,
  });
}

export async function preparePrintPng(
  expectedSession: string,
  document: string,
  incarnation: number
): Promise<Uint8Array> {
  const arr = await invoke<number[]>("prepare_print_png", { expectedSession, document, incarnation });
  return new Uint8Array(arr);
}

export interface AbrBrushTip {
  texture?:{mask:string;width:number;height:number;repeat:number;depth:number;fixed:boolean;motion:number};
  sampled?: boolean;
  mask?: string | null;
  pressureSize?: boolean;
  pressureOpacity?: boolean;
  name: string;
  width: number;
  height: number;
  diameter?: number;
  spacing: number;
  hardness?: number;
  angle?: number;
  roundness?: number;
  scatter?: number;
  sizeJitter?: number;
  opacityJitter?: number;
  dataUrl: string;
}

export interface CapturedWindowLayer {
  name: string;
  path: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface CapturedDesktopResult {
  width: number;
  height: number;
  layers: CapturedWindowLayer[];
}

export interface VisionStaleConflict {
  code: "STALE_REVISION";
  document: string;
  incarnation: number;
  session: string;
  layerId: string;
  action: "lift-subject" | "select-sky" | "auto-enhance" | "super-res";
  baseRevision?: number | null;
  currentRevision?: number | null;
  candidatePath: string;
  isMask: boolean;
  invertMask: boolean;
  scale?: number | null;
  denoise?: number | null;
  message: string;
}

export async function localVisionAction(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  action: "lift-subject" | "select-sky" | "auto-enhance" | "super-res" | "depth-map";
  scale?: number;
  denoise?: number;
  invertMask?: boolean;
}): Promise<{
  meta: Record<string, unknown>;
  envelope?: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
  staleConflict?: VisionStaleConflict;
  depthPng?: number[];
  sourcePng?: number[];
}> {
  return invoke("local_vision_action", {
    document: params.document,
    incarnation: params.incarnation,
    expectedSession: params.expectedSession ?? null,
    layerId: params.layerId,
    action: params.action,
    scale: params.scale,
    denoise: params.denoise,
    invertMask: params.invertMask,
  });
}

export async function localVisionResolveConflict(params: {
  resolution: "place-as-layer" | "open-as-document" | "discard";
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  action: string;
  candidatePath: string;
  invertMask?: boolean;
}): Promise<{
  ok: boolean;
  discarded?: boolean;
  cleanupWarning?: string | null;
  envelope?: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("local_vision_resolve_conflict", {
    resolution: params.resolution,
    document: params.document,
    incarnation: params.incarnation,
    expectedSession: params.expectedSession ?? null,
    layerId: params.layerId,
    action: params.action,
    candidatePath: params.candidatePath,
    invertMask: params.invertMask ?? false,
  });
}

export async function localMatchColor(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  referencePath: string;
  strength: number;
}): Promise<Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>> {
  return invoke("local_match_color", {
    document: params.document,
    incarnation: params.incarnation,
    expectedSession: params.expectedSession ?? null,
    layerId: params.layerId,
    referencePath: params.referencePath,
    strength: params.strength,
  });
}

export interface RefineMaskParams {
  document: string;
  incarnation: number;
  expectedSession: string;
  expectedRevision: number;
  layerId: string;
  selection: boolean;
  asCopy: boolean;
  smooth: number;
  feather: number;
  contrast: number;
  shiftEdge: number;
  decontaminate: number;
}

export async function localRefineMask(params: RefineMaskParams): Promise<Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>> {
  return invoke("local_refine_mask", { ...params, preview: false });
}

export async function previewRefinedMask(params: RefineMaskParams): Promise<{png:string}> {
  return invoke("local_refine_mask", { ...params, preview: true });
}

export async function layerExportPngBytes(
  document: string,
  incarnation: number,
  expectedSession: string,
  layerId: string
): Promise<{ width: number; height: number; offsetX: number; offsetY: number; png: Uint8Array }> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("layer_export_png_bytes", {
    document,
    incarnation,
    expectedSession,
    layerId,
  });
  const { meta, pixels } = decodePackedBinary<{
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
  }>(raw);
  return { ...meta, png: pixels };
}

export async function layerExportStudioBuffer(
  document: string,
  incarnation: number,
  expectedSession: string,
  layerId: string,
  component: "layer" | "mask" = "layer"
): Promise<{
  width: number;
  height: number;
  offsetX: number;
  offsetY: number;
  bitDepth: 8 | 16 | 32;
  revision?: number;
  session?: string;
  linear?: boolean;
  component?: "layer" | "mask";
  data: Uint8Array;
}> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("layer_export_studio_buffer", {
    document,
    incarnation,
    expectedSession,
    layerId,
    component,
  });
  const { meta, pixels } = decodePackedBinary<{
    width: number;
    height: number;
    offsetX: number;
    offsetY: number;
    bitDepth?: number;
    revision?: number;
    session?: string | null;
    linear?: boolean;
    component?: "layer" | "mask";
  }>(raw);
  const bitDepth: 8 | 16 | 32 =
    meta.bitDepth === 32 ? 32 : meta.bitDepth === 16 ? 16 : 8;
  return {
    width: meta.width,
    height: meta.height,
    offsetX: meta.offsetX,
    offsetY: meta.offsetY,
    bitDepth,
    revision: typeof meta.revision === "number" ? meta.revision : undefined,
    session: typeof meta.session === "string" && meta.session ? meta.session : undefined,
    linear: typeof meta.linear === "boolean" ? meta.linear : undefined,
    component: meta.component === "mask" ? "mask" : component,
    data: pixels,
  };
}

export async function layerCommitRgbaBytes(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  baseRevision?: number;
  layerId?: string;
  component?: "layer" | "mask";
  width: number;
  height: number;
  rgba: Uint8Array | Float32Array;
  bitDepth?: 8 | 16 | 32;
  asNewLayerName?: string;
  offsetX?: number;
  offsetY?: number;
  placeAtOrigin?: boolean;
  warpRig?: LayerNode["warpRig"];
}): Promise<Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[]; layerId?: string }>> {
  const bitDepth: 8 | 16 | 32 =
    params.bitDepth ?? (params.rgba instanceof Float32Array ? 32 : 8);
  const rawBytes =
    params.rgba instanceof Float32Array
      ? new Uint8Array(params.rgba.buffer, params.rgba.byteOffset, params.rgba.byteLength)
      : params.rgba;
  const packed = encodePackedBinary(
    {
      document: params.document,
      incarnation: params.incarnation,
      expectedSession: params.expectedSession,
      baseRevision: params.baseRevision,
      layerId: params.layerId,
      component: params.component,
      width: params.width,
      height: params.height,
      bitDepth,
      asNewLayerName: params.asNewLayerName,
      offsetX: params.offsetX,
      offsetY: params.offsetY,
      placeAtOrigin: params.placeAtOrigin,
      warpRig: params.warpRig,
    },
    rawBytes
  );
  return invoke("layer_commit_rgba_bytes", packed);
}

export async function localDepthMapBytes(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
}): Promise<{ meta: Record<string, unknown>; depthPng: Uint8Array; sourcePng: Uint8Array }> {
  const raw = await invoke<ArrayBuffer | Uint8Array>("local_depth_map_bytes", {
    document: params.document,
    incarnation: params.incarnation,
    expectedSession: params.expectedSession,
    layerId: params.layerId,
  });
  const { meta, pixels } = decodePackedBinary<{
    meta: Record<string, unknown>;
    depthLen: number;
    srcLen: number;
  }>(raw);
  const depthPng = pixels.subarray(0, meta.depthLen);
  const sourcePng = pixels.subarray(meta.depthLen, meta.depthLen + meta.srcLen);
  return { meta: meta.meta, depthPng, sourcePng };
}

export interface ImportedBrushSet {
  brushes: AbrBrushTip[];
  totalInFile: number;
  warning?: string | null;
}

export async function importAbrBrushes(path: string): Promise<ImportedBrushSet> {
  return invoke<ImportedBrushSet>("import_abr_brushes", { path });
}

export async function captureMacosLayeredWindows(): Promise<CapturedDesktopResult> {
  return invoke<CapturedDesktopResult>("capture_macos_layered_windows");
}

export async function exportArtboardsBatch(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  destDir: string;
  format: "png" | "jpeg" | "webp";
  artboards: Array<{ name: string; x: number; y: number; width: number; height: number }>;
}): Promise<string[]> {
  return invoke<string[]>("export_artboards_batch", {
    expectedSession: params.expectedSession,
    document: params.document,
    incarnation: params.incarnation,
    destDir: params.destDir,
    format: params.format,
    artboards: params.artboards,
  });
}

// --- Agent-Native Local MCP Server, Macro Skills, C2PA Provenance & Vision-LLM ---

export interface RecordedSkillStep {
  command: string;
  arguments: Record<string, unknown>;
  label?: string;
}

export interface SavedAgentSkill {
  id: string;
  name: string;
  description: string;
  createdAtMs: number;
  steps: RecordedSkillStep[];
}

export interface ProvenanceEntry {
  workerSession: string;
  incarnation: number;
  timestampMs: number;
  documentId: string;
  actor: string;
  action: string;
  detail: string;
  layerId?: string | null;
}

export interface AgentServerStatus {
  running: boolean;
  endpoint: string;
  port: number;
  authToken: string;
  tokenPersisted?: boolean;
  binaryPath?: string;
  requestCount: number;
  skillCount: number;
  activeDocument?: string | null;
  activeLayerId?: string | null;
}

export interface McpClientInstallResult {
  client: string;
  transport: string;
  configPath: string;
  backupPath?: string | null;
  message: string;
}

export async function agentServerStart(port?: number): Promise<AgentServerStatus> {
  return invoke<AgentServerStatus>("agent_server_start", { port });
}

export async function agentServerStop(): Promise<AgentServerStatus> {
  return invoke<AgentServerStatus>("agent_server_stop");
}

export async function agentServerRotateToken(): Promise<AgentServerStatus> {
  return invoke<AgentServerStatus>("agent_server_rotate_token");
}

export async function agentInstallMcpClient(
  client: "claude-desktop" | "cursor" | "windsurf" | "antigravity",
  transport: "stdio" | "http" = "stdio"
): Promise<McpClientInstallResult> {
  return invoke<McpClientInstallResult>("agent_install_mcp_client", { client, transport });
}

export async function agentServerStatus(): Promise<AgentServerStatus> {
  return invoke<AgentServerStatus>("agent_server_status");
}

export async function agentSetActiveDoc(
  workerSession: string,
  document: string | null,
  incarnation: number | null,
  layerId?: string | null
): Promise<void> {
  return invoke("agent_set_active_doc", { workerSession, document, incarnation, layerId: layerId ?? null });
}

export async function agentListSkills(): Promise<SavedAgentSkill[]> {
  return invoke<SavedAgentSkill[]>("agent_list_skills");
}

export async function agentSaveSkill(skill: SavedAgentSkill): Promise<SavedAgentSkill> {
  return invoke<SavedAgentSkill>("agent_save_skill", { skill });
}

export async function agentDeleteSkill(id: string): Promise<void> {
  return invoke("agent_delete_skill", { id });
}

export async function agentRunSkill(
  workerSession: string,
  document: string,
  incarnation: number,
  id: string
): Promise<{ executed: number; snapshot?: DocumentSnapshot }> {
  return invoke("agent_run_skill", { workerSession, document, incarnation, id });
}

export async function agentListProvenance(workerSession: string, documentId: string | null, incarnation: number | null): Promise<ProvenanceEntry[]> {
  return invoke<ProvenanceEntry[]>("agent_list_provenance", { workerSession, documentId, incarnation });
}

export async function agentRecordProvenance(entry: ProvenanceEntry): Promise<void> {
  return invoke("agent_record_provenance", { entry });
}

export async function agentExportProvenance(
  workerSession: string,
  documentId: string | null,
  incarnation: number | null,
  destPath: string
): Promise<string> {
  return invoke<string>("agent_export_provenance", { workerSession, documentId, incarnation, destPath });
}

export async function agentSemanticMask(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  layerId: string;
  boxNorm: [number, number, number, number];
  feather?: number;
}): Promise<Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>> {
  return invoke("agent_semantic_mask", params);
}

export async function agentRenderAnnotatedPreview(params: {
  expectedSession: string;
  document: string;
  incarnation: number;
  maxEdge?: number;
  annotate?: boolean;
}): Promise<{
  width: number;
  height: number;
  pngBase64: string;
  legend: Array<{ mark: number; id: string; name: string; visible: boolean; bounds: number[] }>;
  sceneGraph: Record<string, unknown>;
}> {
  return invoke("agent_render_annotated_preview", params);
}

export interface LlmConfigPublic {
  provider: "openai" | "anthropic" | "gemini" | "ollama";
  model: string;
  baseUrl: string;
  hasApiKey: boolean;
  apiKeyHint: string;
  temperature: number;
  storedInKeychain?: boolean;
}

export interface LlmConfigSaveInput {
  provider: "openai" | "anthropic" | "gemini" | "ollama";
  model: string;
  baseUrl: string;
  apiKey?: string;
  keepExistingKey?: boolean;
  temperature?: number;
}

export interface LlmPlanStep {
  label: string;
  command: string;
  arguments: Record<string, unknown>;
}

export async function llmGetConfig(): Promise<LlmConfigPublic> {
  return invoke<LlmConfigPublic>("llm_get_config");
}

export async function llmSaveConfig(input: LlmConfigSaveInput): Promise<LlmConfigPublic> {
  return invoke<LlmConfigPublic>("llm_save_config", { input });
}

export async function llmTestConnection(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  reply: string;
}> {
  return invoke("llm_test_connection");
}

export async function llmArtDirectorPlan(params: {
  document: string;
  incarnation: number;
  workerSession: string;
  prompt: string;
  includeImage?: boolean;
}): Promise<{
  provider: string;
  model: string;
  plan: { critique?: string; summary?: string; steps?: LlmPlanStep[] };
}> {
  return invoke("llm_art_director_plan", params);
}

export async function llmExecuteAndVerify(params: {
  document: string;
  incarnation: number;
  workerSession: string;
  goal: string;
  steps: LlmPlanStep[];
  runVerify: boolean;
}): Promise<{
  execution: { executed: number; results: unknown[]; snapshot?: DocumentSnapshot };
  changedPercent: number;
  diffPreviewBase64?: string | null;
  verification?: {
    satisfied?: boolean;
    score?: number;
    feedback?: string;
    refinementSteps?: LlmPlanStep[];
  } | null;
}> {
  return invoke("llm_execute_and_verify", params);
}

export async function llmSemanticSelect(params: {
  document: string;
  incarnation: number;
  workerSession: string;
  layerId: string;
  description: string;
  feather?: number;
}): Promise<{
  grounded: { found?: boolean; label?: string; box?: number[]; confidence?: number };
  box: [number, number, number, number];
  envelope: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("llm_semantic_select", params);
}

export async function llmAutoNameLayers(params: {
  document: string;
  incarnation: number;
  workerSession: string;
  renameAll?: boolean;
}): Promise<{
  renames: Array<{ layerId: string; name: string; reason?: string }>;
  execution: { executed: number; snapshot?: DocumentSnapshot };
}> {
  return invoke("llm_auto_name_layers", params);
}

export async function llmReverseEngineerLook(params: {
  document: string;
  incarnation: number;
  workerSession: string;
  layerId: string;
  referencePath: string;
}): Promise<{
  provider: string;
  model: string;
  look: { analysis?: string; summary?: string; steps?: LlmPlanStep[] };
}> {
  return invoke("llm_reverse_engineer_look", params);
}

// --- Cross-Platform Capabilities & Local AI Wave 1–4 Commands ---

export interface PlatformCapabilities {
  os: string;
  arch: string;
  hasMacosHelper: boolean;
  hasSips: boolean;
  hasTesseract: boolean;
  engineLabel: string;
  layeredWindowCaptureAvailable: boolean;
  notes: string[];
}

export async function getPlatformCapabilities(): Promise<PlatformCapabilities> {
  return invoke<PlatformCapabilities>("get_platform_capabilities");
}

export async function getStartupOpenPaths(): Promise<string[]> {
  return invoke<string[]>("get_startup_open_paths");
}

export async function localContentAwareFill(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}): Promise<{
  engine: string;
  envelope: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("local_content_aware_fill", params);
}

export async function localOcrDerasterizeText(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  inpaintBackground?: boolean;
}): Promise<{
  engine: string;
  createdLayers: number;
  blocks: Array<{ text: string; x: number; y: number; width: number; height: number; colorHex?: string; fontSize?: number }>;
  snapshot?: DocumentSnapshot;
}> {
  return invoke("local_ocr_derasterize_text", params);
}

export async function localExplodeToLayers(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
}): Promise<{
  engine: string;
  createdLayers: string[];
  snapshot?: DocumentSnapshot;
}> {
  return invoke("local_explode_to_layers", params);
}

export async function localPortraitRetouch(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  skinSmooth: number;
  eyeBrighten: number;
  lipVibrance: number;
}): Promise<{
  engine: string;
  faceCount: number;
  envelope: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("local_portrait_retouch", params);
}

export interface AiBatchItemResult {
  file: string;
  status: "ok" | "failed";
  outputPath?: string | null;
  detail: string;
}

export interface AiBatchFolderReport {
  total: number;
  succeeded: number;
  failed: number;
  outputDir: string;
  engine: string;
  items: AiBatchItemResult[];
}

export async function aiBatchFolderRun(params: {
  inputDir: string;
  outputDir: string;
  preset: string;
  skillId?: string | null;
  outputFormat: "png" | "jpeg" | "webp" | "cmyk-tiff";
  quality?: number;
}): Promise<AiBatchFolderReport> {
  return invoke<AiBatchFolderReport>("ai_batch_folder_run", params);
}

// --- Next-Gen Pro Studios (Generative Expand, Animated GIF89a, Photo Merge, Tether & Plugins) ---

export async function localGenerativeExpand(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  layerId: string;
  x: number;
  y: number;
  width: number;
  height: number;
}): Promise<{
  engine: string;
  width: number;
  height: number;
  envelope: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("local_generative_expand", params);
}

export async function exportAnimatedGif(params: {
  destPath: string;
  width: number;
  height: number;
  delayCs: number;
  framesRgba: number[][];
}): Promise<{ path: string; bytes: number; frameCount: number }> {
  return invoke("export_animated_gif", params);
}

export async function photoMergeFiles(params: {
  mode: "hdr-bracket" | "focus-stack" | "panorama";
  paths: string[];
  outputName?: string;
}): Promise<{
  mode: string;
  width: number;
  height: number;
  path: string;
  envelope: Envelope<{ snapshot?: DocumentSnapshot; dirtyRegions?: DirtyRect[] }>;
}> {
  return invoke("photo_merge_files", params);
}

export async function tetherPollFolder(
  folderPath: string,
  knownFiles: string[]
): Promise<string[]> {
  return invoke<string[]>("tether_poll_folder", { folderPath, knownFiles });
}

export type PluginKind = "pixel-kernel" | "action-pipeline" | "preset-pack";
export type PluginParamType = "slider" | "toggle" | "color" | "select";

export interface PluginParamSpec {
  id: string;
  label: string;
  paramType: PluginParamType;
  min?: number;
  max?: number;
  step?: number;
  defaultValue: number | boolean | string;
  options?: string[];
}

export interface UserPluginSpec {
  id: string;
  name: string;
  description: string;
  author: string;
  sdkVersion?: number;
  kind?: PluginKind;
  version?: string;
  category?: string;
  permissions?: string[];
  params?: PluginParamSpec[];
  paramLabel: string;
  paramMin: number;
  paramMax: number;
  paramDefault: number;
  kernelJs: string;
  steps?: RecordedSkillStep[];
  presets?: unknown;
}

export async function pluginsList(): Promise<UserPluginSpec[]> {
  return invoke<UserPluginSpec[]>("plugins_list");
}

export async function pluginsSave(plugin: UserPluginSpec): Promise<UserPluginSpec[]> {
  return invoke<UserPluginSpec[]>("plugins_save", { plugin });
}

export async function pluginsImportFile(path: string): Promise<UserPluginSpec[]> {
  return invoke<UserPluginSpec[]>("plugins_import_file", { path });
}

export async function pluginsExportFile(
  destPath: string,
  plugin: UserPluginSpec
): Promise<string> {
  return invoke<string>("plugins_export_file", { destPath, plugin });
}

export async function pluginsDelete(id: string): Promise<UserPluginSpec[]> {
  return invoke<UserPluginSpec[]>("plugins_delete", { id });
}

export async function pluginsRunPipeline(params: {
  pluginId: string;
  document: string;
  incarnation: number;
  workerSession: string;
  name: string;
  paramValues?: Record<string, unknown>;
  targetLayerId?: string;
}): Promise<{ executed: number; atomic?: boolean; snapshot?: DocumentSnapshot; results?: unknown[] }> {
  return invoke("plugins_run_pipeline", {
    pluginId: params.pluginId,
    document: params.document,
    incarnation: params.incarnation,
    workerSession: params.workerSession,
    name: params.name,
    paramValues: params.paramValues ?? null,
    targetLayerId: params.targetLayerId ?? null,
  });
}

export async function runInteractiveActionPipeline(params: {
  document: string;
  incarnation: number;
  expectedSession: string;
  name: string;
  permissions: string[];
  steps: RecordedSkillStep[];
}): Promise<{ executed: number; atomic?: boolean; snapshot?: DocumentSnapshot; results?: unknown[] }> {
  return invoke("run_interactive_action_pipeline", {
    document: params.document,
    incarnation: params.incarnation,
    expectedSession: params.expectedSession,
    name: params.name,
    permissions: params.permissions,
    steps: params.steps,
  });
}

// --- v1.3.0 Adobe Ecosystem & Migration Parsers (.aco/.ase/.gpl/.xmp/.abr/.grd/.pat/.asl/.atn) ---

export interface ImportedSwatch {
  name: string;
  hex: string;
  group?: string | null;
  space: string;
}

export interface ImportedSwatchPalette {
  name: string;
  format: string;
  swatches: ImportedSwatch[];
}

export interface XmpHslBand {
  h: number;
  s: number;
  l: number;
}

export interface ImportedXmpPreset {
  name: string;
  sourcePath?: string | null;
  exposure: number;
  contrast: number;
  highlights: number;
  shadows: number;
  whites: number;
  blacks: number;
  clarity: number;
  dehaze: number;
  vibrance: number;
  saturation: number;
  temperature: number;
  tint: number;
  hsl: Record<string, XmpHslBand>;
  splitShadowHex: string;
  splitHighHex: string;
  splitStrength: number;
  toneCurve: Array<[number, number]>;
  matchedFields: number;
}

export interface ImportedGradientStop {
  hex: string;
  position: number;
  midpoint: number;
}

export interface ImportedGradientOpacityStop {
  opacity: number;
  position: number;
  midpoint: number;
}

export interface ImportedGradient {
  name: string;
  stops: ImportedGradientStop[];
  opacityStops: ImportedGradientOpacityStop[];
}

export interface ImportedPattern {
  name: string;
  id: string;
  width: number;
  height: number;
  dataUrl: string;
}

export interface ImportedLayerStyle {
  name: string;
  styles: LayerStylesConfig;
  mappedEffects: string[];
}

export interface CompiledActionStepReport {
  index: number;
  psEvent: string;
  psName: string;
  mapped: boolean;
  command?: string | null;
  note: string;
}

export interface CompiledPhotoshopAction {
  setName: string;
  name: string;
  skill: SavedAgentSkill;
  totalSteps: number;
  mappedSteps: number;
  unsupportedSteps: number;
  report: CompiledActionStepReport[];
}

export async function importAdobeSwatches(path: string): Promise<ImportedSwatchPalette> {
  return invoke<ImportedSwatchPalette>("import_adobe_swatches", { path });
}

export async function exportAdobeSwatches(params: {
  destPath: string;
  name: string;
  format: "aco" | "ase" | "gpl";
  swatches: ImportedSwatch[];
}): Promise<number> {
  return invoke<number>("export_adobe_swatches", params);
}

export async function importXmpPresets(path: string): Promise<ImportedXmpPreset[]> {
  return invoke<ImportedXmpPreset[]>("import_xmp_presets", { path });
}

export async function exportXmpPreset(
  destPath: string,
  preset: ImportedXmpPreset
): Promise<number> {
  return invoke<number>("export_xmp_preset", { destPath, preset });
}

export async function importAdobeGradients(path: string): Promise<ImportedGradient[]> {
  return invoke<ImportedGradient[]>("import_adobe_gradients", { path });
}

export interface ImportedPatternSet {
  patterns: ImportedPattern[];
  totalInFile: number;
  warning?: string | null;
}

export async function importAdobePatterns(path: string): Promise<ImportedPatternSet> {
  return invoke<ImportedPatternSet>("import_adobe_patterns", { path });
}

export async function importAdobeStyles(path: string): Promise<ImportedLayerStyle[]> {
  return invoke<ImportedLayerStyle[]>("import_adobe_styles", { path });
}

export async function importAdobeActions(path: string): Promise<CompiledPhotoshopAction[]> {
  return invoke<CompiledPhotoshopAction[]>("import_adobe_actions", { path });
}
