import { expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { DocumentSnapshot } from "../protocol";
import { objectAt, objectCoverage, readSelectionGuide, snapTrace, type SelectionGuide } from "../canvas/selectionGuide";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const doc = { document: "doc-7", incarnation: 4, revision: 18, session: "test", width: 800, height: 240 } as DocumentSnapshot;

it("binds detection to the open revision and decodes an unpadded label map", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(Uint8Array.from([0, 7, 9, 0, 0, 7, 9, 9, 4, 0, 2, 0]).buffer);
  const guide = await readSelectionGuide(doc, "object-select");
  expect(invoke).toHaveBeenCalledWith("object_labels", expect.objectContaining({
    document: "doc-7", incarnation: 4, revision: 18, expectedSession: "test", scale: 1,
  }));
  expect(guide).toMatchObject({ width: 4, height: 2, kind: "labels" });
  expect(objectAt(guide!, doc, { x: 242, y: 186 })).toBe(7);
  expect(objectAt(guide!, doc, { x: 750, y: 223 }, { x: 225, y: 1 })).toBe(9);
  const mask = objectCoverage(guide, doc, [{ x: 242, y: 186 }]);
  expect(Array.from(atob(mask.instance!), ch => ch.charCodeAt(0))).toEqual([0,255,0,0,0,255,0,0]);
  expect(objectCoverage(guide, doc, [{ x: 123, y: 120 }])).toEqual({});
  expect(objectCoverage(null, doc, [{ x: 423, y: 120 }])).toEqual({});
});

it("never forwards a truncated instance map to the native worker", async () => {
  vi.mocked(invoke).mockResolvedValueOnce(Uint8Array.from([3, 4, 0, 2, 0]).buffer);
  expect(await readSelectionGuide(doc, "object-select")).toBeNull();
});

it("keeps a magnetic edge in document coordinates when the sampled image is smaller", () => {
  const guide: SelectionGuide = { width: 400, height: 120, kind: "pixels", pixels: new Uint8Array(400*120*4) };
  for (let y = 0; y < guide.height; y++) guide.pixels.fill(255, (y*400+200)*4, (y+1)*400*4);
  const input = [20, 72, 130, 160].map(y => ({ x: 410, y }));
  const points = snapTrace(guide, doc, input, 18);
  expect(points.every(p => Math.abs(p.x - 400) <= 2)).toBe(true);
  expect(points.map(p => p.y)).toEqual(input.map(p => p.y));
});
