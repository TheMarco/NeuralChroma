import { describe, expect, it } from "vitest";
import {
  classifyEscapeTarget,
  isEditableField,
  isRangeInput,
  isTextEditingField,
} from "../canvas/keyboardGuards";
import { matchLetterShortcut } from "../canvas/shortcuts";
import {
  compactPaintPoint,
  computeUnmaskedPlacement,
  simplifyStrokeDouglasPeucker,
} from "../utils/aiPlacement";
import { executeInlineAiTarget, resolveInlineSourceLayerId } from "../utils/inlineMcp";
import type { PaintCoord } from "../protocol";

describe("Round 2 Blocking #5: Escape works in <select>, number, and color inputs while text inputs own Escape", () => {
  it("classifies text-entry inputs as block-text so layer rename / text search keep Escape contained", () => {
    expect(classifyEscapeTarget({ tagName: "INPUT", type: "text" })).toBe("block-text");
    expect(classifyEscapeTarget({ tagName: "INPUT", type: "search" })).toBe("block-text");
    expect(classifyEscapeTarget({ tagName: "TEXTAREA" })).toBe("block-text");
    expect(classifyEscapeTarget({ tagName: "DIV", isContentEditable: true })).toBe("block-text");
    expect(isTextEditingField({ tagName: "INPUT", type: "text" })).toBe(true);
    expect(isEditableField({ tagName: "INPUT", type: "text" })).toBe(true);
  });

  it("classifies <select>, <input type=number>, and <input type=color> as blur-and-continue so Escape is never dead", () => {
    expect(classifyEscapeTarget({ tagName: "SELECT" })).toBe("blur-and-continue");
    expect(classifyEscapeTarget({ tagName: "INPUT", type: "number" })).toBe("blur-and-continue");
    expect(classifyEscapeTarget({ tagName: "INPUT", type: "color" })).toBe("blur-and-continue");
    // Still blocks bare single-key tool letters like B/V while focused
    expect(isEditableField({ tagName: "SELECT" })).toBe(true);
    expect(isEditableField({ tagName: "INPUT", type: "number" })).toBe(true);
    expect(isEditableField({ tagName: "INPUT", type: "color" })).toBe(true);
    // Range and checkbox allow canvas shortcuts and direct Escape
    expect(classifyEscapeTarget({ tagName: "INPUT", type: "range" })).toBe("continue");
    expect(isRangeInput({ tagName: "INPUT", type: "range" })).toBe(true);
    expect(isEditableField({ tagName: "INPUT", type: "range" })).toBe(false);
    expect(isEditableField({ tagName: "INPUT", type: "checkbox" })).toBe(false);
  });

  it("matches all 18 Cmd/Ctrl letter shortcuts on non-Latin keyboard layouts via physical e.code", () => {
    const cases: Array<[string, string, string]> = [
      ["k", "KeyK", "л"],
      ["n", "KeyN", "т"],
      ["o", "KeyO", "щ"],
      ["s", "KeyS", "ы"],
      ["e", "KeyE", "у"],
      ["p", "KeyP", "з"],
      ["a", "KeyA", "ф"],
      ["v", "KeyV", "м"],
      ["x", "KeyX", "ч"],
      ["c", "KeyC", "с"],
      ["r", "KeyR", "к"],
      ["l", "KeyL", "д"],
      ["m", "KeyM", "ь"],
      ["z", "KeyZ", "я"],
      ["w", "KeyW", "ц"],
      ["y", "KeyY", "н"],
      ["g", "KeyG", "п"],
      ["j", "KeyJ", "о"],
    ];
    for (const [letter, code, cyrillicKey] of cases) {
      expect(matchLetterShortcut({ key: cyrillicKey, code }, letter)).toBe(true);
    }
  });
});

describe("Round 2 Blocking #3 & Minor #3: Aspect-preserving unmasked AI placement & curvature-preserving stroke compaction", () => {
  it("never stretches a square 1024x1024 AI image into a 1920x1080 canvas and centers it cleanly", () => {
    const res = computeUnmaskedPlacement({
      targetX: 0,
      targetY: 0,
      targetWidth: 1920,
      targetHeight: 1080,
      imageWidth: 1024,
      imageHeight: 1024,
    });
    expect(res.width).toBe(1024);
    expect(res.height).toBe(1024);
    expect(res.x).toBe(448);
    expect(res.y).toBe(28);
  });

  it("scales oversized images proportionally (contain) without aspect distortion and respects non-zero Active Layer offsets", () => {
    const res = computeUnmaskedPlacement({
      targetX: 320,
      targetY: 140,
      targetWidth: 600,
      targetHeight: 300,
      imageWidth: 1200,
      imageHeight: 1200,
    });
    // Must fit inside 600x300 as 300x300 (1:1 aspect preserved!), centered at x = 320 + 150 = 470, y = 140
    expect(res.width).toBe(300);
    expect(res.height).toBe(300);
    expect(res.x).toBe(470);
    expect(res.y).toBe(140);
  });

  it("compacts paint coordinates and preserves sharp corners via Douglas-Peucker when capping extreme strokes", () => {
    const c = compactPaintPoint({ x: 12.345, y: 98.761, pressure: 0.51234, xtilt: 0, ytilt: 0, timeMs: 0 });
    expect(c).toEqual({ x: 12.3, y: 98.8, pressure: 0.512 });
    expect("xtilt" in c).toBe(false);

    // Build an L-shaped stroke with 200 dense points and a sharp 90-degree corner at (100, 0)
    const pts: PaintCoord[] = [];
    for (let i = 0; i <= 100; i++) pts.push({ x: i, y: 0, pressure: 1 });
    for (let i = 1; i <= 100; i++) pts.push({ x: 100, y: i, pressure: 1 });
    const simplified = simplifyStrokeDouglasPeucker(pts, 12);
    expect(simplified.length).toBeLessThanOrEqual(12);
    // Exact endpoints and sharp 90-degree corner MUST survive!
    expect(simplified[0]).toMatchObject({ x: 0, y: 0 });
    expect(simplified[simplified.length - 1]).toMatchObject({ x: 100, y: 100 });
    expect(simplified.some((p) => p.x === 100 && p.y === 0)).toBe(true);
  });

  it("Wave 3b #7: preserves intermediate pressure peaks on straight over-budget strokes", () => {
    const pts: PaintCoord[] = [];
    for (let i = 0; i <= 200; i++) {
      // Perfectly straight horizontal line, flat 0.1 pressure except a sharp 1.0 peak at x=100
      const dist = Math.abs(i - 100);
      const pressure = dist < 10 ? 0.1 + 0.9 * (1 - dist / 10) : 0.1;
      pts.push({ x: i, y: 50, pressure });
    }
    const simplified = simplifyStrokeDouglasPeucker(pts, 12);
    expect(simplified.length).toBeLessThanOrEqual(12);
    expect(simplified.some((p) => p.x === 100 && p.pressure >= 0.95)).toBe(true);
  });

  it("Wave 3b #3: Inline AI Regenerate preserves the original source layer instead of submitting the deleted preview layer ID", () => {
    // 1. Fresh run with original layer selected
    const first = resolveInlineSourceLayerId("layer-photo", null, null);
    expect(first).toBe("layer-photo");

    // 2. Preview inserted & auto-selected: Regenerate MUST still target "layer-photo"
    const regen1 = resolveInlineSourceLayerId("layer-preview-1", "layer-preview-1", first);
    expect(regen1).toBe("layer-photo");

    // 3. Second preview inserted & auto-selected: second Regenerate STILL targets "layer-photo"
    const regen2 = resolveInlineSourceLayerId("layer-preview-2", "layer-preview-2", regen1);
    expect(regen2).toBe("layer-photo");

    // 4. User manually selects a different layer before regenerating: switches to new layer
    const switched = resolveInlineSourceLayerId("layer-other", "layer-preview-2", regen2);
    expect(switched).toBe("layer-other");
  });

  it("Wave 3c #11: executeInlineAiTarget refuses Layer scope without an active layer instead of uploading Full Canvas", async () => {
    await expect(
      executeInlineAiTarget({
        target: {
          key: "direct:srv:edit",
          kind: "direct-tool",
          serverId: "srv",
          serverName: "Test MCP",
          label: "Test Edit",
          shortLabel: "Edit",
          description: "Edit image",
          tool: {
            name: "edit_image",
            description: "Edit image",
            inputSchema: {
              type: "object",
              properties: {
                prompt: { type: "string" },
                image_url: { type: "string" },
              },
            },
          },
          promptOptional: false,
          acceptsImage: true,
        },
        prompt: "add glow",
        scope: "layer",
        documentId: "doc-1",
        incarnation: 1,
        activeLayerId: null,
        hasSelection: false,
      })
    ).rejects.toThrow(/Select a layer before running AI in Active Layer scope/i);
  });
});
