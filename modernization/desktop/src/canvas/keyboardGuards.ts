/**
 * Keyboard focus-target classification for global shortcuts and Escape handling.
 *
 * Key distinction (Round 2 Blocking #5):
 * - Text-entry fields (<input type="text|search|url|email|password|tel">, <textarea>, contentEditable)
 *   own Escape so pressing Escape inside a layer rename or search input cancels only the text edit
 *   and does not fall through to canvas deselect / preview abort.
 * - Non-text form controls (<select>, <input type="number">, <input type="color">) block single-key
 *   letter tool shortcuts (e.g. 'b', 'v'), EXCEPT Escape: pressing Escape blurs the control and lets
 *   global Escape cancellation run so Escape is never dead after choosing a blend mode, number, or color!
 */

const TEXT_INPUT_TYPES = new Set([
  "",
  "text",
  "search",
  "url",
  "email",
  "password",
  "tel",
]);

export interface FocusElementLike {
  tagName?: string;
  type?: string;
  isContentEditable?: boolean;
  blur?: () => void;
}

export function isTextEditingField(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as FocusElementLike;
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "TEXTAREA" || Boolean(node.isContentEditable)) return true;
  if (tag === "INPUT") {
    const type = (node.type ?? "text").toLowerCase();
    return TEXT_INPUT_TYPES.has(type);
  }
  return false;
}

/**
 * True for any form control where bare single-letter canvas shortcuts (B, V, M, etc.)
 * should not fire while the control has focus.
 */
export function isEditableField(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  if (isTextEditingField(el)) return true;
  const node = el as FocusElementLike;
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (node.type ?? "text").toLowerCase();
    return type !== "range" && type !== "checkbox" && type !== "button" && type !== "submit" && type !== "reset";
  }
  return false;
}

export type EscapeTargetDisposition = "block-text" | "blur-and-continue" | "continue";

/**
 * Determines how the global Escape handler should treat the currently focused target.
 * - "block-text": focus is inside a text input / textarea / contentEditable (let the text field own Escape).
 * - "blur-and-continue": focus is inside <select>, <input type="number">, or <input type="color"> —
 *   blur it so focus returns to the workspace and continue executing global Escape cancellation.
 * - "continue": run global Escape cancellation directly.
 */
export function classifyEscapeTarget(el: unknown): EscapeTargetDisposition {
  if (!el || typeof el !== "object") return "continue";
  if (isTextEditingField(el)) return "block-text";
  const node = el as FocusElementLike;
  const tag = (node.tagName ?? "").toUpperCase();
  if (tag === "SELECT") return "blur-and-continue";
  if (tag === "INPUT") {
    const type = (node.type ?? "").toLowerCase();
    if (type === "number" || type === "color" || type === "date" || type === "time") {
      return "blur-and-continue";
    }
  }
  return "continue";
}

export function isRangeInput(el: unknown): boolean {
  if (!el || typeof el !== "object") return false;
  const node = el as FocusElementLike;
  return (node.tagName ?? "").toUpperCase() === "INPUT" && (node.type ?? "").toLowerCase() === "range";
}
