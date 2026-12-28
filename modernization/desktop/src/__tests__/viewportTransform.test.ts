import { expect, it } from "vitest";
import { TileCanvasController } from "../canvas/TileCanvasController";

// Exercise the controller's real coordinate conversions without a WebGL surface.
const artwork = { x: 0, y: 0, width: 2000, height: 720 };
const panels = { left: 78, right: 344, top: 64, bottom: 28 };
const width = 1440;
const height = 900;

function viewport(rotation: number, mirrored: boolean) {
  const ctrl: TileCanvasController = Object.create(TileCanvasController.prototype);
  Object.assign(ctrl, {
    doc: artwork,
    cssWidth: width,
    cssHeight: height,
    emitViewport() {},
    requestVisibleTiles() {},
    scheduleDraw() {},
  });
  ctrl.setViewportInsets(panels);
  ctrl.setViewportSnapshot({
    viewRotationDeg: rotation, viewMirroredX: mirrored, zoom: 0.7, panX: -11, panY: 58,
  });
  return ctrl;
}

it.each([[0, false], [0, true], [90, false], [-37, true], [180, true]] as const)(
  "centers artwork in the unobscured area at %i degrees, mirrored %s",
  (angle, mirrored) => {
    const ctrl = viewport(angle, mirrored);
    function centered() {
      const bounds = ctrl.docToScreenRect(artwork);
      expect(bounds.left + bounds.width / 2).toBeCloseTo((width + panels.left - panels.right) / 2);
      expect(bounds.top + bounds.height / 2).toBeCloseTo((height + panels.top - panels.bottom) / 2);
      return bounds;
    }
    ctrl.fitToViewport();
    const fit = centered();
    const maxWidth = width - panels.left - panels.right - 40;
    const maxHeight = height - panels.top - panels.bottom - 40;
    expect(Math.max(fit.width / maxWidth, fit.height / maxHeight)).toBeCloseTo(1, 8);
    ctrl.setActualPixels();
    centered();
    expect(ctrl.getViewportSnapshot().zoom).toBe(1);
  },
);

it("keeps the document point under the zoom anchor after rotation and mirroring", () => {
  const ctrl = viewport(-37, true);
  const anchor = ctrl["docToCss"](817, 219);
  ctrl.zoomToLevel(2.5, anchor.x, anchor.y);
  const after = ctrl["cssToDoc"](anchor.x, anchor.y);
  expect(after.x).toBeCloseTo(817, 8);
  expect(after.y).toBeCloseTo(219, 8);
});

function tileViewport() {
  const ctrl = viewport(0, false);
  Object.assign(ctrl, {
    doc: { width: 1024, height: 1024, incarnation: 7 },
    cssWidth: 256, cssHeight: 256, zoom: 1, panX: 0, panY: 0,
    tiles: new Map(), inFlightJobs: new Map(), pendingQueue: [],
    requestVisibleTiles: TileCanvasController.prototype["requestVisibleTiles"],
    pumpTileQueue() {},
  });
  return ctrl;
}

it("requests only intersecting tiles at exact edges and drops queued work after panning away", () => {
  const ctrl = tileViewport();
  ctrl["requestVisibleTiles"]();
  expect(ctrl["pendingQueue"].map(t => [t.tx, t.ty])).toEqual([[0, 0]]);
  ctrl.zoomToLevel(0.5, 0, 0);
  expect(ctrl["pendingQueue"].map(t => [t.tx, t.ty, t.scale])).toEqual([[0, 0, 0.5]]);
  ctrl["panX"] = 300;
  ctrl["requestVisibleTiles"]();
  expect(ctrl["pendingQueue"]).toEqual([]);
});

it("loads the opposite edge when the repeated image enters view without a pan", () => {
  const ctrl = tileViewport();
  ctrl["panX"] = 128;
  ctrl["requestVisibleTiles"]();
  ctrl.setPaintingEngine({ wrapAroundMode: true });
  expect(ctrl["pendingQueue"].map(t => t.tx).sort()).toEqual([0, 3]);
  ctrl["panX"] = 1024;
  ctrl["requestVisibleTiles"]();
  expect(ctrl["pendingQueue"].map(t => [t.tx, t.ty])).toEqual([[0, 0]]);
  ctrl.setPaintingEngine({ wrapAroundMode: false });
  expect(ctrl["pendingQueue"]).toEqual([]);
});

it("requests each tile once even when multiple copies are visible", () => {
  const ctrl = tileViewport();
  ctrl["cssWidth"] = 3072;
  ctrl["panX"] = 1024;
  ctrl.setPaintingEngine({ wrapAroundMode: true });
  expect(ctrl["pendingQueue"].map(t => t.tx).sort()).toEqual([0, 1, 2, 3]);
});

it.each([[0, false], [-37, true], [90, true]] as const)(
  "fits a partly off-canvas layer and tracks the navigator at %i degrees, mirrored %s",
  (angle, mirrored) => {
    const ctrl = viewport(angle, mirrored);
    const target = { x: -38, y: 116, width: 210, height: 370 };
    ctrl.fitRegion(target);
    const bounds = ctrl.docToScreenRect(target);
    const availableWidth = width - panels.left - panels.right;
    const availableHeight = height - panels.top - panels.bottom;
    expect(bounds.left + bounds.width / 2).toBeCloseTo(panels.left + availableWidth / 2);
    expect(bounds.top + bounds.height / 2).toBeCloseTo(panels.top + availableHeight / 2);
    expect(Math.max(bounds.width / (availableWidth - 48), bounds.height / (availableHeight - 48))).toBeCloseTo(1);
    ctrl.focusPoint(198, 318);
    const corners = ctrl.getVisibleCorners();
    expect(corners.reduce((sum, p) => sum + p.x, 0) / 4).toBeCloseTo(198);
    expect(corners.reduce((sum, p) => sum + p.y, 0) / 4).toBeCloseTo(318);
  }
);

it("skips unchanged guide submissions while allowing actual changes and clearing", () => {
  const ctrl = viewport(0, false);
  const guides = [{axis:"v" as const, pos:42}];
  const edits: {axis:"h"|"v";pos:number}[][] = [];
  Object.assign(ctrl, {doc:{...artwork, guides}});
  ctrl.syncGuides(guides);
  ctrl.onGuidesChanged = lines => edits.push(lines);
  ctrl["commitGuides"]();
  expect(edits).toEqual([]);
  ctrl.addGuide("v", 72);
  expect(edits).toEqual([[...guides,{axis:"v",pos:72}]]);
  ctrl.clearGuides();
  expect(edits.at(-1)).toEqual([]);
});
