// Assignable quick-command slots: Ctrl+Shift+1..9 on all platforms.
//
// The main App owns persistence (saveQuickKeys), global key targeting and
// command execution. This module only validates slots/bindings and decodes
// key events, so it never touches App state.

export const QUICK_KEYS_STORAGE_KEY = "gimp-next:quick-keys:v1";

export const QUICK_KEY_SLOTS = ["1", "2", "3", "4", "5", "6", "7", "8", "9"] as const;

export type QuickKeySlot = (typeof QUICK_KEY_SLOTS)[number];

const MAX_COMMAND_ID_LENGTH = 160;
const MAX_SERIALIZED_LENGTH = 2048;

export function isQuickKeySlot(slot: string): slot is QuickKeySlot {
  return slot.length === 1 && slot >= "1" && slot <= "9";
}

/** Human label for a slot, e.g. "Ctrl+Shift+3". */
export function quickKeyLabel(slot: string): string {
  return `Ctrl+Shift+${slot}`;
}

function sanitizeBindings(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!value || typeof value !== "object" || Array.isArray(value)) return out;
  for (const [key, candidate] of Object.entries(value as Record<string, unknown>)) {
    if (!isQuickKeySlot(key)) continue;
    if (typeof candidate !== "string") continue;
    const id = candidate.trim();
    if (!id || id.length > MAX_COMMAND_ID_LENGTH) continue;
    if (Object.keys(out).length >= QUICK_KEY_SLOTS.length) break;
    out[key] = id;
  }
  return out;
}

/** Read validated quick-key bindings (slot "1".."9" -> command id). Never throws. */
export function readQuickKeys(): Record<string, string> {
  try {
    const store = globalThis.localStorage;
    if (!store) return {};
    const raw = store.getItem(QUICK_KEYS_STORAGE_KEY);
    if (!raw) return {};
    return sanitizeBindings(JSON.parse(raw));
  } catch {
    return {};
  }
}

/**
 * Persist validated quick-key bindings to localStorage.
 * Returns true on success, false when storage is unavailable, the payload
 * is oversized, or the write fails (quota/private mode). Never throws.
 */
export function saveQuickKeys(bindings: Record<string, string>): boolean {
  try {
    const store = globalThis.localStorage;
    if (!store) return false;
    const raw = JSON.stringify(sanitizeBindings(bindings));
    if (raw.length > MAX_SERIALIZED_LENGTH) return false;
    store.setItem(QUICK_KEYS_STORAGE_KEY, raw);
    return true;
  } catch {
    return false;
  }
}

export interface QuickKeyEvent {
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly metaKey: boolean;
  readonly repeat: boolean;
  readonly code: string;
  readonly isComposing?: boolean;
}

/**
 * Decode a key event to its quick-key slot ("1".."9") or null.
 * Matches only the exact chord Ctrl+Shift+<physical digit>: no Alt/Meta,
 * no key repeat, no IME composition. Uses e.code (Digit1..Digit9) so the
 * shortcut works on any keyboard layout, and physical digits avoid
 * overriding built-in single-key and Ctrl+letter shortcuts.
 */
export function quickKeySlot(event: KeyboardEvent | QuickKeyEvent): string | null {
  try {
    if (!event) return null;
    if (event.repeat) return null;
    if (event.isComposing) return null;
    if (event.altKey || event.metaKey) return null;
    if (!event.ctrlKey || !event.shiftKey) return null;
    const match = /^Digit([1-9])$/.exec(event.code ?? "");
    return match ? match[1] : null;
  } catch {
    return null;
  }
}
