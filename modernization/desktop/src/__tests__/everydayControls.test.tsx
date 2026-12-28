// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { CloseTabs } from "../components/EverydayDialogs";
import { CropRatio } from "../components/EverydayTools";
import { useStudioShortcuts } from "../useStudioShortcuts";
import type { StudioCommands } from "../useStudioCommands";
import type { StudioWorkspace } from "../useStudioWorkspace";

let host: HTMLDivElement;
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
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("keeps all tabs if a later save is canceled, including a tab marked for discard", async () => {
  const tabs = ["a", "b", "c"].map((document) => ({
    snapshot: { document, name: document, revision: 7, incarnation: 1, session: "s", dirty: true },
  }));
  const save = vi.fn().mockResolvedValueOnce({ ok: true }).mockResolvedValueOnce({ ok: false });
  const close = vi.fn();
  const w = {
    tabs,
    tabsRef: { current: tabs },
    handleSaveProject: save,
    handleCloseDoc: close,
  } as unknown as StudioWorkspace;
  const commands = { utility: "closeAll", workflowError: vi.fn() } as unknown as StudioCommands;
  act(() => root.render(<CloseTabs w={w} b={commands} close={() => {}} />));
  const action = host.querySelector<HTMLSelectElement>('[aria-label="Action for c"]')!;
  act(() => {
    action.value = "discard";
    action.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(save).toHaveBeenCalledTimes(2);
  expect(close).not.toHaveBeenCalled();
  expect(commands.workflowError).not.toHaveBeenCalled();
});

it("swaps proportions and remembers the last custom crop", () => {
  const change = vi.fn();
  act(() => root.render(<CropRatio width={200} height={150} value="4:5" onChange={change} />));
  act(() => host.querySelector("button")!.click());
  expect(change).toHaveBeenCalledExactlyOnceWith("5:4");
  expect(localStorage.getItem("nc.crop.ratio")).toBe("5:4");
  localStorage.removeItem("nc.crop.ratio");
});

it("holds the eraser temporarily, distinguishes taps and never triggers a custom tool while typing", () => {
  let now = 0;
  vi.spyOn(performance, "now").mockImplementation(() => now);
  const run = vi.fn();
  const remapped = new Map([
    ["B", null],
    ["F", { enabled: true, run }],
  ]);
  const commands = { shortcutRef: { current: { remapped } } } as unknown as StudioCommands;
  function Harness() {
    const [tool, setTool] = useState("brush");
    const w = {
      tool,
      prefs: {},
      controllerRef: { current: null },
      toolSettings: { setTool, cropAspect: "free" },
    } as unknown as StudioWorkspace;
    useStudioShortcuts(w, commands);
    return (
      <>
        <span>{tool}</span>
        <input />
      </>
    );
  }
  act(() => root.render(<Harness />));
  const press = (key: string, target: EventTarget = window, repeat = false, up = false) =>
    act(() => {
      target.dispatchEvent(
        new KeyboardEvent(up ? "keyup" : "keydown", {
          code: "Key" + key.toUpperCase(),
          key,
          bubbles: true,
          repeat,
        }),
      );
    });
  press("e");
  expect(host.textContent).toBe("eraser");
  now = 300;
  press("e", window, true);
  press("e", window, false, true);
  expect(host.textContent).toBe("brush");
  press("e");
  now += 20;
  press("e", window, false, true);
  expect(host.textContent).toBe("eraser");
  press("b");
  expect(host.textContent).toBe("eraser");
  press("f", host.querySelector("input")!);
  press("f");
  press("f", window, true);
  expect(run).toHaveBeenCalledTimes(1);
});

it.each(["closeAll", "closeOthers"])("forwards only explicit discards to guarded close in %s", async (utility) => {
  const tabs = ["original", "untouched", "discard"].map((document) => ({
    snapshot: { document, name: document, revision: 3, incarnation: 1, session: "s", dirty: document === "discard" },
  }));
  const handleCloseDoc = vi.fn().mockResolvedValue(true);
  const w = { tabs, tabsRef: { current: tabs }, activeTab: tabs[0], handleCloseDoc } as unknown as StudioWorkspace;
  const b = { utility, everyday: {}, workflowError: vi.fn() } as unknown as StudioCommands;
  act(() => root.render(<CloseTabs w={w} b={b} close={() => {}} />));
  const choice = host.querySelector<HTMLSelectElement>('[aria-label="Action for discard"]')!;
  act(() => {
    choice.value = "discard";
    choice.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleCloseDoc).toHaveBeenCalledWith("discard", {
    origKey: "s:discard:1", baseRevision: 3, forceDiscard: true,
  });
  expect(handleCloseDoc).toHaveBeenCalledWith("untouched", expect.objectContaining({ forceDiscard: false }));
  expect(b.workflowError).not.toHaveBeenCalled();
});

it("keeps every ancestor of the chosen Smart Object even when another tab is active", async () => {
  const tabs = ["A", "B", "C", "other"].map((document, i) => ({
    snapshot: { document, name: document, revision: 7, incarnation: 1, session: "s", dirty: false },
    smartParent: i === 1 ? { key: "s:A:1" } : i === 2 ? { key: "s:B:1" } : undefined,
  }));
  const handleCloseDoc = vi.fn().mockResolvedValue(true);
  const w = { tabs, tabsRef: { current: tabs }, activeTab: tabs[3], handleCloseDoc } as unknown as StudioWorkspace;
  const b = { utility: "closeOthers", everyday: { keepTab: "C" }, workflowError: vi.fn() } as unknown as StudioCommands;
  act(() => root.render(<CloseTabs w={w} b={b} close={() => {}} />));
  expect(Array.from(host.querySelectorAll("select"), el => el.getAttribute("aria-label"))).toEqual(["Action for other"]);
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleCloseDoc).toHaveBeenCalledExactlyOnceWith("other", expect.objectContaining({ origKey: "s:other:1" }));
});

function smartCloseAll(parentDirty = false, concurrentEdit = false) {
  // Arrange the tabs so neither their visual order nor dirty status gives the save order.
  const tabs = ["A", "C", "B"].map((document) => ({
    snapshot: { document, name: document, revision: 7, incarnation: 1, session: "s",
      dirty: document === "C" || (document === "B" && parentDirty) },
    smartParent: document === "C" ? { key: "s:B:1" } : document === "B" ? { key: "s:A:1" } : undefined,
  }));
  const tabsRef = { current: tabs };
  const handleSaveProject = vi.fn(async (id: string) => {
    const child = tabsRef.current.find(t => t.snapshot.document === id)!;
    const parentKey = child.smartParent?.key;
    const parentUpdate = parentKey ? { key: parentKey, baseRevision: 7, revision: 8 } : undefined;
    tabsRef.current = tabsRef.current.map(t => {
      const { snapshot } = t;
      if (snapshot.document === id) return { ...t, snapshot: { ...snapshot, dirty: false } };
      if ("s:" + snapshot.document + ":1" === parentKey) {
        return { ...t, snapshot: { ...snapshot, dirty: true, revision: concurrentEdit ? 9 : 8 } };
      }
      return t;
    });
    return { ok: true, revision: child.snapshot.revision, parentUpdate };
  });
  const handleCloseDoc = vi.fn().mockResolvedValue(true);
  const setBanner = vi.fn();
  const w = { tabs, tabsRef, handleSaveProject, handleCloseDoc, setBanner } as unknown as StudioWorkspace;
  const b = { utility: "closeAll", workflowError: vi.fn() } as unknown as StudioCommands;
  act(() => root.render(<CloseTabs w={w} b={b} close={() => {}} />));
  return { handleSaveProject, handleCloseDoc, setBanner, workflowError: b.workflowError };
}

it.each([false, true])("saves nested contents before closing each parent (parent dirty: %s)", async (dirty) => {
  const { handleSaveProject, handleCloseDoc, setBanner, workflowError } = smartCloseAll(dirty);
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleSaveProject.mock.calls.map(([id]) => id)).toEqual(["C", "B", "A"]);
  expect(handleCloseDoc.mock.calls.map(([id, guard]) => [id, guard.baseRevision])).toEqual([
    ["C", 7], ["B", 8], ["A", 8],
  ]);
  expect(setBanner).not.toHaveBeenCalled();
  expect(workflowError).not.toHaveBeenCalled();
});

it("stops Close All when another edit follows a child save", async () => {
  const { handleSaveProject, handleCloseDoc, setBanner } = smartCloseAll(false, true);
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleSaveProject).toHaveBeenCalledTimes(1);
  expect(handleCloseDoc).not.toHaveBeenCalled();
  expect(setBanner).toHaveBeenCalledWith(expect.objectContaining({ severity: "warning" }));
});

it("keeps all tabs if saving the newly modified root project is canceled", async () => {
  const { handleSaveProject, handleCloseDoc } = smartCloseAll();
  const save = handleSaveProject.getMockImplementation()!;
  handleSaveProject.mockImplementation(async (id) =>
    id === "A" ? { ok: false, revision: 8, parentUpdate: undefined } : save(id));
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleSaveProject.mock.calls.map(([id]) => id)).toEqual(["C", "B", "A"]);
  expect(handleCloseDoc).not.toHaveBeenCalled();
});

it("prevents discarding the parent of contents marked for saving", () => {
  smartCloseAll(true);
  const action = host.querySelector<HTMLSelectElement>('[aria-label="Action for B"]')!;
  act(() => {
    action.value = "discard";
    action.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(host.querySelector<HTMLButtonElement>(".btn-primary")!.disabled).toBe(true);
  expect(host.querySelector('[role="alert"]')?.textContent).toContain("parent document");
});
