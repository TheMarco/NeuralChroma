import { invoke } from "@tauri-apps/api/core";
import { readProjectionTile, type DocumentSnapshot } from "../protocol";
import { snapMagneticPath, type MagneticLassoPoint as Point } from "./magneticLasso";

export type RetouchTool = "patch" | "content-move" | "history-brush";
export function isRetouchTool(tool: string): tool is RetouchTool {
  return tool === "patch" || tool === "content-move" || tool === "history-brush";
}

export type GuidedTool = RetouchTool | "quick-select" | "object-select" | "magnetic-lasso" | "refine-edge";
export function isGuidedTool(tool: string): tool is GuidedTool {
  return isRetouchTool(tool) || tool === "quick-select" || tool === "object-select" || tool === "magnetic-lasso" || tool === "refine-edge";
}

export type SelectionGuide = {
  kind: "pixels" | "labels";
  pixels: Uint8Array;
  width: number;
  height: number;
};

export async function readSelectionGuide(doc: DocumentSnapshot, tool: GuidedTool): Promise<SelectionGuide | null> {
  if (!doc.session || (tool !== "magnetic-lasso" && tool !== "object-select")) return null;
  const magnetic = tool === "magnetic-lasso";
  const scale = Math.min(1, (magnetic ? 2048 : 1536) / Math.max(doc.width, doc.height));
  if (scale <= 0.05) return null;
  const params = {
    document: doc.document, incarnation: doc.incarnation, expectedSession: doc.session,
    width: Math.ceil(doc.width * scale), height: Math.ceil(doc.height * scale), scale,
  };
  if (magnetic) {
    const { pixels, meta } = await readProjectionTile({ ...params, x: 0, y: 0 });
    if (meta.revision !== doc.revision) return null;
    return { kind: "pixels", pixels, width: meta.width, height: meta.height };
  }
  const bytes = new Uint8Array(await invoke<ArrayBuffer>("object_labels", { ...params, revision: doc.revision }));
  if (bytes.length < 5) return null;
  const footer = new DataView(bytes.buffer, bytes.byteLength - 4);
  const width = footer.getUint16(0, true), height = footer.getUint16(2, true);
  if (!width || !height || width * height !== bytes.length - 4) return null;
  return { kind: "labels", width, height, pixels: bytes.subarray(0, bytes.length - 4) };
}

type Bounds = { width: number; height: number };

export function snapTrace(guide: SelectionGuide | null, doc: Bounds, points: Point[], radius: number) {
  if (!guide || guide.kind !== "pixels") return points;
  const sx = guide.width / doc.width, sy = guide.height / doc.height;
  return snapMagneticPath(guide.pixels, guide.width, guide.height,
    points.map(p => ({ x: p.x * sx, y: p.y * sy })), Math.max(1, radius * Math.max(sx, sy)))
    .map(p => ({ x: p.x / sx, y: p.y / sy }));
}

// A box picks the instance with the greatest overlap. Zero is background.
export function objectAt(map: SelectionGuide, doc: Bounds, start: Point, end = start) {
  const sx = map.width / doc.width, sy = map.height / doc.height;
  if (Math.abs(end.x - start.x) < 4 || Math.abs(end.y - start.y) < 4) {
    if (start.x < 0 || start.y < 0 || start.x >= doc.width || start.y >= doc.height) return 0;
    return map.pixels[Math.floor(start.y * sy) * map.width + Math.floor(start.x * sx)] ?? 0;
  }
  const left = Math.max(0, Math.floor(Math.min(start.x, end.x) * sx));
  const top = Math.max(0, Math.floor(Math.min(start.y, end.y) * sy));
  const right = Math.min(map.width, Math.ceil(Math.max(start.x, end.x) * sx));
  const bottom = Math.min(map.height, Math.ceil(Math.max(start.y, end.y) * sy));
  const counts = new Uint32Array(256);
  let id = 0;
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const label = map.pixels[y * map.width + x];
      if (label && ++counts[label] > counts[id]) id = label;
    }
  }
  return id;
}

export function objectCoverage(map: SelectionGuide | null, doc: Bounds, points: Point[]) {
  if (!map || map.kind !== "labels") return {};
  const id = objectAt(map, doc, points[0], points[points.length - 1]);
  if (!id) return {};
  const mask = map.pixels.map(label => label === id ? 255 : 0);
  let data = "";
  for (let i = 0; i < mask.length; i += 8192) data += String.fromCharCode(...mask.subarray(i, i + 8192));
  return { instance: btoa(data), mapWidth: map.width, mapHeight: map.height };
}

export function objectHighlight(map: SelectionGuide, id: number) {
  const canvas = document.createElement("canvas");
  canvas.width = map.width;
  canvas.height = map.height;
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(map.width, map.height);
  for (let i = 0; i < map.pixels.length; i++) {
    if (map.pixels[i] !== id) continue;
    image.data.set([82, 168, 255, 102], i * 4);
  }
  ctx.putImageData(image, 0, 0);
  return canvas;
}
