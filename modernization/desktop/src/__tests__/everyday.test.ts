// @vitest-environment jsdom
import { expect, it } from "vitest";
import { computeMarqueeBox } from "../canvas/selectionGeometry";
import { replaceType } from "../utils/inlineType";
import { layerFiles } from "../components/EverydayDialogs";
import {
  keyBindingsStorage,
  readKeyBindings,
  rebind,
  shortcutKey,
  shortcutOverrides,
} from "../utils/keyBindings";
import type { LayerNode } from "../protocol";

it("places an exact marquee on a click and respects reverse drags and center", () => {
  const size = { mode: "size", w: 64, h: 32 } as const;
  expect(computeMarqueeBox(11.3, 7, 11.3, 7, false, false, size)).toEqual({
    x: 11.3,
    y: 7,
    width: 64,
    height: 32,
  });
  expect(computeMarqueeBox(50, 75, 4, 38, true, true, size)).toEqual({
    x: 18,
    y: 59,
    width: 64,
    height: 32,
  });
  expect(computeMarqueeBox(50, 75, 10, 50, false, false, { ...size, mode: "ratio" })).toEqual({
    x: 0,
    y: 50,
    width: 50,
    height: 25,
  });
});
it("keeps inline styles across repeated Unicode replacements", () => {
  const bold = { bold: true };
  expect(replaceType("🤖a Z 🤖a", "🤖a", "💡", [{ ...bold, start: 3, end: 4 }])).toEqual({
    count: 2,
    content: "💡 Z 💡",
    styleRuns: [{ ...bold, start: 2, end: 3 }],
  });
});
it("makes separate file names even on case insensitive filesystems", () => {
  const layers = ["A", "A", "a-2", "..", "dir/name"].map((name) => ({ name }) as LayerNode);
  expect(layerFiles(layers).map((f) => f.name)).toEqual([
    "A.png",
    "A-2.png",
    "a-2-2.png",
    "Layer.png",
    "dir_name.png",
  ]);
});
it("keeps layer files distinct when a filesystem equates Unicode spellings", () => {
  const names = ["Straße", "STRASSE", "σ", "ς", "Σ", "ﬂy", "fly", "e\u0301", "é"];
  const files = layerFiles(names.map((name) => ({ name }) as LayerNode));
  expect(files.map(file => file.name)).toEqual([
    "Straße.png", "STRASSE-2.png", "σ.png", "ς-2.png", "Σ-3.png",
    "ﬂy.png", "fly-2.png", "é.png", "é-2.png",
  ]);
});

it("swaps a conflicting binding, persists it and suppresses a displaced default", () => {
  const commands = ["B", "E"].map((shortcut) => ({
    id: "tool." + shortcut,
    label: shortcut,
    category: "Tool",
    enabled: true,
    synonyms: [],
    run: () => {},
    shortcut,
  }));
  const first = rebind(commands, {}, commands[0], "E")!;
  expect(first.conflict).toBe(commands[1]);
  localStorage.setItem(keyBindingsStorage, JSON.stringify(first.next));
  const bindings = readKeyBindings();
  expect(shortcutOverrides(commands, bindings).get("B")).toBe(commands[1]);
  const next = rebind(commands, bindings, commands[0], "⇧B")!.next;
  const keys = shortcutOverrides(commands, next);
  expect(keys.get("E")).toBe(null);
  expect(keys.get("⇧B")).toBe(commands[0]);
  expect(rebind(commands, bindings, commands[0], "⌘Q")).toBeNull();
  expect(
    shortcutKey(
      new KeyboardEvent("keydown", {
        key: "ß",
        code: "KeyS",
        altKey: true,
        metaKey: true,
        shiftKey: true,
      }),
    ),
  ).toBe("⌥⇧⌘S");
  localStorage.removeItem(keyBindingsStorage);
});
