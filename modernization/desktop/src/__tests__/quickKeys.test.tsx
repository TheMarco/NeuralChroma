// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { KeyboardHelpDialog } from "../components/KeyboardHelpDialog";
import type { PaletteCommand } from "../components/CommandPalette";
import {
  QUICK_KEYS_STORAGE_KEY,
  quickKeySlot,
  readQuickKeys,
  saveQuickKeys,
} from "../utils/quickKeys";

function keyEvent(init: Partial<KeyboardEvent> & { code?: string }): KeyboardEvent {
  return {
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    metaKey: false,
    repeat: false,
    code: "",
    ...init,
  } as KeyboardEvent;
}

describe("quickKeySlot", () => {
  it("decodes Ctrl+Shift+Digit1..9 on any layout via physical code", () => {
    for (const slot of ["1", "2", "3", "4", "5", "6", "7", "8", "9"]) {
      expect(
        quickKeySlot(keyEvent({ ctrlKey: true, shiftKey: true, code: `Digit${slot}` })),
      ).toBe(slot);
    }
  });

  it("rejects inexact modifiers, repeat, composition, and non-digit codes", () => {
    const base = { ctrlKey: true, shiftKey: true, code: "Digit1" };
    expect(quickKeySlot(keyEvent({ ...base, shiftKey: false }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, ctrlKey: false }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, altKey: true }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, metaKey: true }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, repeat: true }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, isComposing: true }))).toBeNull();
    // Layout-dependent key names and numpad/zero never match: no built-in overrides.
    expect(quickKeySlot(keyEvent({ ...base, code: "Key1" }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, code: "Numpad1" }))).toBeNull();
    expect(quickKeySlot(keyEvent({ ...base, code: "Digit0" }))).toBeNull();
  });
});

describe("readQuickKeys / saveQuickKeys", () => {
  beforeEach(() => localStorage.clear());

  it("round-trips valid bindings", () => {
    expect(saveQuickKeys({ "1": "flatten", "9": "export-png" })).toBe(true);
    expect(readQuickKeys()).toEqual({ "1": "flatten", "9": "export-png" });
  });

  it("drops invalid slots, non-string ids, and oversized ids", () => {
    expect(
      saveQuickKeys({ "0": "x", "10": "y", "1": "", "2": 42 as unknown as string, "3": "ok", "4": "x".repeat(500) }),
    ).toBe(true);
    expect(readQuickKeys()).toEqual({ "3": "ok" });
  });

  it("returns {} for missing or corrupted storage instead of throwing", () => {
    localStorage.setItem(QUICK_KEYS_STORAGE_KEY, "not-json{{{");
    expect(readQuickKeys()).toEqual({});
    localStorage.setItem(QUICK_KEYS_STORAGE_KEY, JSON.stringify({ "1": "ok", "bogus": "dropped" }));
    expect(readQuickKeys()).toEqual({ "1": "ok" });
  });
});

const COMMANDS: PaletteCommand[] = [
  { id: "flatten", label: "Flatten Image", category: "Layers", synonyms: ["merge"], enabled: true, run: () => {} },
  { id: "export-png", label: "Export PNG", category: "File", synonyms: ["save"], enabled: true, run: () => {} },
  { id: "locked-cmd", label: "Locked Action", category: "File", synonyms: [], enabled: false, disabledReason: "No document open", run: () => {} },
];

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  localStorage.clear();
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderHelp(props: {
  commands?: PaletteCommand[];
  bindings?: Record<string, string>;
  onBindingsChange?: (b: Record<string, string>) => void;
}) {
  const onBindingsChange = props.onBindingsChange ?? vi.fn();
  await act(async () => {
    root.render(
      <KeyboardHelpDialog
        open
        locale="en"
        onClose={vi.fn()}
        commands={props.commands}
        bindings={props.bindings}
        onBindingsChange={onBindingsChange}
      />,
    );
  });
  expect(container.textContent).toContain("Free Transform");
  await click(container.querySelector(".nc-keyboard-nav button:last-child"));
  return onBindingsChange as ReturnType<typeof vi.fn>;
}

async function setSearch(value: string) {
  const input = container.querySelector<HTMLInputElement>(".quick-keys-search")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function click(el: Element | null) {
  expect(el).not.toBeNull();
  await act(async () => {
    (el as HTMLElement).click();
  });
}

describe("KeyboardHelpDialog quick commands", () => {
  it("keeps the built-in help alongside the quick commands section", async () => {
    await renderHelp({ commands: COMMANDS, bindings: {} });
    expect(container.querySelector(".nc-keyboard-nav button:last-child")?.getAttribute("aria-pressed")).toBe("true");
    expect(container.textContent).toContain("Quick Commands");
    expect(container.querySelector(".quick-keys-section kbd")?.textContent).toContain("Ctrl+Shift+1");
  });

  it("searches commands and binds the match to the selected slot", async () => {
    const onChange = await renderHelp({ commands: COMMANDS, bindings: {} });
    await setSearch("export");
    expect(container.textContent).toContain("Export PNG");
    expect(container.textContent).not.toContain("Flatten Image");
    await click(container.querySelector('[aria-label="Bind Export PNG to Ctrl+Shift+1"]'));
    expect(onChange).toHaveBeenCalledWith({ "1": "export-png" });
    expect(container.textContent).toContain("assigned to Ctrl+Shift+1");
  });

  it("moves a conflicting assignment instead of duplicating it", async () => {
    const onChange = await renderHelp({ commands: COMMANDS, bindings: { "2": "export-png" } });
    await setSearch("export");
    await click(container.querySelector('[aria-label="Bind Export PNG to Ctrl+Shift+1"]'));
    expect(onChange).toHaveBeenCalledWith({ "1": "export-png" });
    expect(container.textContent).toContain("moved from Ctrl+Shift+2 to Ctrl+Shift+1");
  });

  it("removes an assignment and never binds disabled commands", async () => {
    const onChange = await renderHelp({ commands: COMMANDS, bindings: { "1": "export-png" } });
    await click(container.querySelector('[aria-label="Remove assignment from Ctrl+Shift+1"]'));
    expect(onChange).toHaveBeenCalledWith({});
    await setSearch("locked");
    const bindLocked = container.querySelector('[aria-label="Bind Locked Action to Ctrl+Shift+1"]');
    expect(bindLocked?.getAttribute("disabled")).not.toBeNull();
  });
});
