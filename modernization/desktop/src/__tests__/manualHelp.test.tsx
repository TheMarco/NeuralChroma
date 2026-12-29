// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { ManualDialog } from "../components/ManualDialog";

it("opens 1.7 task instructions, the 1.6 guide and a compatibility result from F1 Help", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom does not expose the native modal dialog method.
  const dialog = HTMLDialogElement.prototype;
  const showModal = Object.getOwnPropertyDescriptor(dialog, "showModal");
  if (!showModal) Object.defineProperty(dialog, "showModal", {
    configurable: true,
    value(this: HTMLDialogElement) { this.open = true; },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<ManualDialog open onClose={() => {}} />));
    const tour = Array.from(host.querySelectorAll<HTMLButtonElement>(".manual-jump-pill"))
      .find(button => button.textContent === "What’s new in 1.7");
    expect(tour).toBeDefined();
    await act(async () => tour!.click());
    expect(host.querySelectorAll("main section nav button")).toHaveLength(30);
    const save = host.querySelector<HTMLButtonElement>('[data-manual-section="everyday-files"] nav button');
    expect(save?.textContent).toBe("Save As and Save Copy");
    await act(async () => save!.click());
    expect(host.querySelector('[data-manual-section="save-as-and-save-copy"]')?.textContent).toContain("⌥⇧⌘S");

    const lookup = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(lookup, "mask density");
      lookup.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const mask = Array.from(host.querySelectorAll<HTMLButtonElement>(".manual-hit-card"))
      .find(button => button.textContent?.includes("Mask Density and Feather"));
    expect(mask).toBeDefined();
    await act(async () => mask!.click());
    expect(host.querySelector('[data-manual-section="mask-density-feather"]')?.textContent).toContain("64 MiB");
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".manual-toc-chapter-btn")!.click();
    });
    const guide = Array.from(host.querySelectorAll<HTMLButtonElement>(".manual-jump-pill"))
      .find(button => button.textContent === "What’s new in 1.6");
    expect(guide).toBeDefined();
    await act(async () => guide!.click());
    expect(host.querySelector('[data-manual-section="indexed-color-and-png"]')?.textContent).toContain("Floyd");

    const search = host.querySelector<HTMLInputElement>('input[type="search"]')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(search, "Creative Cloud Libraries");
      search.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const result = Array.from(host.querySelectorAll<HTMLButtonElement>(".manual-hit-card"))
      .find(button => button.querySelector(".manual-hit-snippet")?.textContent?.includes("Creative Cloud Libraries"));
    expect(result).toBeDefined();
    await act(async () => result!.click());
    expect(host.querySelector("main h1")?.textContent).toBe("Photoshop compatibility");
    expect(host.querySelectorAll("main tbody tr")).toHaveLength(37);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (!showModal) Reflect.deleteProperty(dialog, "showModal");
    vi.unstubAllGlobals();
  }
});

it("scrolls to the latest F1 destination and gives it a fresh highlight interval", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const dialog = HTMLDialogElement.prototype;
  const show = Object.getOwnPropertyDescriptor(dialog, "showModal");
  const scroll = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "scrollIntoView");
  const visits: string[] = [];
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  const view = (id: string) => act(async () => root.render(
    <ManualDialog open initialSectionId={id} onClose={() => {}} />
  ));
  const advance = (ms: number) => act(async () => { vi.advanceTimersByTime(ms); });
  try {
    if (!show) Object.defineProperty(dialog, "showModal", {
      configurable: true, value(this: HTMLDialogElement) { this.open = true; },
    });
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      value(this: HTMLElement) { visits.push(this.dataset.manualSection ?? ""); },
    });
    await view("save-as-and-save-copy");
    await advance(1500);
    await view("mask-density-feather");
    await advance(600);
    expect(visits).toEqual(["save-as-and-save-copy", "mask-density-feather"]);
    expect(host.querySelector(".is-highlighted")?.getAttribute("data-manual-section")).toBe("mask-density-feather");
    await advance(1400);
    expect(host.querySelector(".is-highlighted")).toBeNull();
    await view("save-as-and-save-copy");
    await act(async () => root.render(<ManualDialog open={false} onClose={() => {}} />));
    await advance(2500);
    expect(visits).toHaveLength(3);
  } finally {
    await act(async () => root.unmount());
    host.remove();
    if (!show) Reflect.deleteProperty(dialog, "showModal");
    if (scroll) Object.defineProperty(HTMLElement.prototype, "scrollIntoView", scroll);
    else Reflect.deleteProperty(HTMLElement.prototype, "scrollIntoView");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});
