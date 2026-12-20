export const INLINE_ERROR_FALLBACK = "Generation failed.";
export const INLINE_ERROR_VISIBLE_MAX = 240;
export const INLINE_ERROR_PLACEHOLDER = "[base64 image omitted]";

export interface SanitizedInlineError {
  visible: string;
  full: string;
}

// Match wrapped payloads without consuming the human explanation after a space.
// The prefix and the bare run are alternatives so a URI is replaced only once.
const imagePayload = /data:[a-z0-9/+.-]+;base64,(?:\s*[a-z0-9+/=]){24}[a-z0-9+/=]*(?:\s+[a-z0-9+/=]{12,}|\s+[a-z0-9+/]+={1,2})*|[a-z0-9+/=]{120,}/gi;

export function sanitizeInlineError(input: unknown): SanitizedInlineError {
  const raw = input instanceof Error ? input.message : String(input ?? "");
  const full = raw.replace(imagePayload, INLINE_ERROR_PLACEHOLDER).replace(/\s+/g, " ").trim()
    || INLINE_ERROR_FALLBACK;
  const visible = full.length <= INLINE_ERROR_VISIBLE_MAX
    ? full
    : full.slice(0, INLINE_ERROR_VISIBLE_MAX - 1).replace(/[\uD800-\uDBFF]$/, "").trimEnd() + "…";
  return { visible, full };
}
