// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NewDocumentDialog } from "../components/NewDocumentDialog";
import type { ClipboardImageSize, NewDocumentDefaults } from "../protocol";

type ClipboardSize = ClipboardImageSize | null;

const defaults: NewDocumentDefaults = {
  width: 800,
  height: 600,
  unit: "px",
  resolution: 300,
  precision: "u8-non-linear",
  background: "white",
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) { this.open = true; },
    close(this: HTMLDialogElement) { this.open = false; },
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function renderDialog(props: {
  open?: boolean;
  defaults?: NewDocumentDefaults;
  readClipboardSize: () => Promise<ClipboardSize>;
}) {
  const onCreate = vi.fn();
  await act(async () => {
    root.render(
      <NewDocumentDialog
        open={props.open ?? true}
        defaults={props.defaults ?? defaults}
        readClipboardSize={props.readClipboardSize}
        onClose={vi.fn()}
        onCreate={onCreate}
      />,
    );
  });
  return onCreate;
}

async function setInputValue(el: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(el, value);
    el.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function submit() {
  await act(async () => {
    container.querySelector("form")!.requestSubmit();
  });
}

const widthInput = () => container.querySelector<HTMLInputElement>("#nd-width")!;
const heightInput = () => container.querySelector<HTMLInputElement>("#nd-height")!;
const preset = (label: string) => Array.from(container.querySelectorAll<HTMLButtonElement>(".preset-row button"))
  .find((button) => button.textContent?.includes(label));
const clipboardButton = () => preset("Clipboard");

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => { resolve = res; });
  return { promise, resolve };
}

it("auto-fills exact clipboard pixels with non-px defaults, preserves other settings", async () => {
  const onCreate = await renderDialog({
    defaults: { ...defaults, unit: "cm", precision: "u16-non-linear", background: "black" },
    readClipboardSize: () => Promise.resolve({ width: 321, height: 457 }),
  });

  const button = clipboardButton();
  expect(button?.textContent).toMatch(/clipboard/i);
  expect(button?.textContent).toContain("321");
  expect(button?.textContent).toContain("457");
  expect(container.querySelector<HTMLSelectElement>("#nd-unit")!.value).toBe("px");
  expect(widthInput().value).toBe("321");
  expect(heightInput().value).toBe("457");

  // Blank name still submits the clipboard-sized document with a fallback name.
  await setInputValue(container.querySelector<HTMLInputElement>("#nd-name")!, "");
  await submit();
  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({
    name: "Untitled.xcf", width: 321, height: 457, unit: "px",
    resolutionX: 300, resolutionY: 300, precision: "u16-non-linear", background: "black",
  }));
});

it.each(["empty", "unavailable"])("keeps defaults usable when clipboard is %s", async (state) => {
  const onCreate = await renderDialog({
    readClipboardSize: async () => {
      if (state === "unavailable") throw new Error("denied");
      return null;
    },
  });
  expect(clipboardButton()).toBeUndefined();
  expect(widthInput().value).toBe("800");
  expect(heightInput().value).toBe("600");
  await submit();
  expect(onCreate).toHaveBeenCalledTimes(1);
  expect(onCreate.mock.calls[0][0]).toMatchObject({ width: 800, height: 600 });
});

it("keeps memory limits enabled and lets Last size recover from an oversized clipboard", async () => {
  const onCreate = await renderDialog({ readClipboardSize: async () => ({ width: 30000, height: 30000 }) });
  expect(container.querySelector<HTMLButtonElement>('button[type="submit"]')!.disabled).toBe(true);
  await submit();
  expect(onCreate).not.toHaveBeenCalled();
  await act(async () => preset("Last size")!.click());
  await submit();
  expect(onCreate).toHaveBeenCalledWith(expect.objectContaining({ width: 800, height: 600 }));
});

it("late clipboard results do not overwrite typed dimensions but can be reapplied", async () => {
  const gate = deferred<ClipboardSize>();
  await renderDialog({ readClipboardSize: () => gate.promise });
  await setInputValue(widthInput(), "500");
  await act(async () => gate.resolve({ width: 321, height: 457 }));

  expect(widthInput().value).toBe("500");
  expect(heightInput().value).toBe("600");
  const button = clipboardButton();
  expect(button?.textContent).toContain("321");
  await act(async () => button!.click());
  expect(widthInput().value).toBe("321");
  expect(heightInput().value).toBe("457");
});

it("late clipboard results do not overwrite another preset but can be reapplied", async () => {
  const gate = deferred<ClipboardSize>();
  await renderDialog({ readClipboardSize: () => gate.promise });
  await act(async () => preset("1920")!.click());
  await act(async () => gate.resolve({ width: 321, height: 457 }));

  expect(widthInput().value).toBe("1920");
  expect(heightInput().value).toBe("1080");
  const button = clipboardButton();
  expect(button?.textContent).toContain("321");
  await act(async () => button!.click());
  expect(widthInput().value).toBe("321");
  expect(heightInput().value).toBe("457");
});

it("ignores stale clipboard results after close and reopen", async () => {
  const first = deferred<ClipboardSize>();
  const readClipboardSize = vi.fn<() => Promise<ClipboardSize>>(() => first.promise);
  await renderDialog({ readClipboardSize });
  await renderDialog({ open: false, readClipboardSize });
  readClipboardSize.mockResolvedValue({ width: 77, height: 88 });
  await renderDialog({ readClipboardSize });
  await act(async () => first.resolve({ width: 999, height: 888 }));

  expect(readClipboardSize).toHaveBeenCalledTimes(2);
  expect(widthInput().value).toBe("77");
  expect(heightInput().value).toBe("88");
  expect(clipboardButton()?.textContent).not.toContain("999");
});

it("restores a personal preset across dialog mounts after changing size",async()=>{
  const props={readClipboardSize:async()=>null};
  await renderDialog(props);
  await setInputValue(widthInput(),"74");
  await setInputValue(heightInput(),"81");
  await setInputValue(container.querySelector<HTMLInputElement>('[aria-label="Preset name"]')!,"Sprite");
  await act(async()=>preset("Save preset")!.click());
  await act(async()=>root.render(null));
  const create=await renderDialog(props);
  expect(widthInput().value).toBe("800");
  await act(async()=>preset("Sprite")!.click());
  await submit();
  expect(create).toHaveBeenCalledWith(expect.objectContaining({width:74,height:81,unit:"px",resolutionX:300,background:"white"}));
  localStorage.removeItem("nc.document.presets.v1");
});
