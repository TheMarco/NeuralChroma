import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { InlineAiStatusPill } from "../components/InlineAiBar";
import {
  INLINE_ERROR_FALLBACK,
  INLINE_ERROR_PLACEHOLDER,
  INLINE_ERROR_VISIBLE_MAX,
  sanitizeInlineError,
} from "../utils/inlineError";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const PAYLOAD_CHARS = 250 * 1024;

function pillHtml(message: string): string {
  return renderToStaticMarkup(
    <InlineAiStatusPill kind="error" message={message} onDismiss={() => {}} />
  );
}

describe("sanitizeInlineError", () => {
  it("redacts a 250KB data: URI payload but keeps the readable reason", () => {
    const payload = "Ab3+/=".repeat(Math.ceil(PAYLOAD_CHARS / 6)).slice(0, PAYLOAD_CHARS);
    const raw =
      `Generation failed: data:image/png;base64,${payload} ` +
      "connection reset by peer, please retry";
    const result = sanitizeInlineError(raw);
    expect(result.visible).toContain("connection reset by peer, please retry");
    expect(result.visible).not.toContain(payload.slice(0, 64));
    expect(result.visible.length).toBeLessThanOrEqual(INLINE_ERROR_VISIBLE_MAX);
    expect(result.full).toContain(INLINE_ERROR_PLACEHOLDER);
    expect(result.full).toContain("connection reset by peer, please retry");
    expect(result.full).not.toContain(payload.slice(0, 64));
  });

  it("redacts line-wrapped base64 payloads and preserves words after them", () => {
    const line = "aB3+xY9/qW2sD==".repeat(6);
    const wrapped = Array.from({ length: 8 }, () => line).join("\n");
    const result = sanitizeInlineError(
      `Error: data:image/jpeg;base64,${wrapped}\nupsampled on GPU timeout`
    );
    expect(result.full).toContain(INLINE_ERROR_PLACEHOLDER);
    expect(result.full).toContain("upsampled on GPU timeout");
    expect(result.full).not.toContain(line);
  });

  it("redacts bare base64 runs of 120+ chars and keeps short tokens", () => {
    const longRun = "z".repeat(200);
    const shortRun = "z".repeat(119);
    const result = sanitizeInlineError(`failed ${longRun} keep ${shortRun} here`);
    expect(result.full).toContain(INLINE_ERROR_PLACEHOLDER);
    expect(result.full).toContain(`keep ${shortRun} here`);
    expect(result.full).not.toContain(longRun);
  });

  it("falls back for blank, empty, and missing input", () => {
    for (const raw of ["", "   \n\t  ", null, undefined, new Error("   ")]) {
      expect(sanitizeInlineError(raw).visible).toBe(INLINE_ERROR_FALLBACK);
    }
  });

  it("caps visible text at 240 chars with an ellipsis and keeps the full tooltip", () => {
    const reason = `request rejected ${"because the canvas was locked ".repeat(20).trim()}`;
    const result = sanitizeInlineError(reason);
    expect(result.visible.length).toBeLessThanOrEqual(INLINE_ERROR_VISIBLE_MAX);
    expect(result.visible.endsWith("…")).toBe(true);
    expect(result.full).toBe(reason.replace(/\s+/g, " ").trim());
  });

  it("passes short readable errors and Error instances through", () => {
    expect(sanitizeInlineError("Select a layer before running AI.").visible).toBe(
      "Select a layer before running AI."
    );
    expect(sanitizeInlineError(new Error("boom")).visible).toBe("boom");
  });
});

describe("InlineAiStatusPill", () => {
  it("renders the readable reason with a tooltip for a 250KB payload", () => {
    const payload = "Q".repeat(PAYLOAD_CHARS);
    const html = pillHtml(
      `model_run failed: data:image/png;base64,${payload} server busy, try again`
    );
    expect(html).toContain('role="alert"');
    expect(html).toContain("server busy, try again");
    expect(html).toContain(INLINE_ERROR_PLACEHOLDER);
    expect(html).toContain('title="model_run failed: [base64 image omitted] server busy, try again"');
    expect(html).toContain(">model_run failed: [base64 image omitted] server busy, try again</span>");
    expect(html).not.toContain("data:image");
    expect(html).toContain('class="truncate"');
    expect(html.length).toBeLessThan(10000);
  });

  it("renders the fallback when the error is blank", () => {
    const html = pillHtml("  \n  ");
    expect(html).toContain(INLINE_ERROR_FALLBACK);
  });
});
