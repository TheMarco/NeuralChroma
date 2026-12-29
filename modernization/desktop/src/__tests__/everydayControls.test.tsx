// @vitest-environment jsdom
import { act, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import { ExportDialog } from "../components/ExportDialog";
import type { DocumentSnapshot } from "../protocol";
import { CloseTabs, LayerActions } from "../components/EverydayDialogs";
import { CropRatio } from "../components/EverydayTools";
import { useEveryday, type Guide } from "../useEveryday";
import { MANUAL_CHAPTERS } from "../data/manualIndex";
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

it("remembers the source format for Export Again after overwriting an imported JPEG", async () => {
  const overwrite = vi.fn().mockResolvedValue(true);
  const doc = {
    document: "a", imported: true, importedPath: "/images/scene.JPG", name: "scene.JPG",
    precision: "u16-non-linear", width: 30, height: 40, layers: [],
  } as unknown as DocumentSnapshot;
  act(() => root.render(
    <ExportDialog open doc={doc} onClose={vi.fn()} onExport={vi.fn()} onOverwriteOriginal={overwrite} />,
  ));
  expect(host.querySelector("select")!.value).toBe("png");
  const button = Array.from(host.querySelectorAll("button")).find(b => b.textContent === "Overwrite Source")!;
  act(() => button.click());
  expect(overwrite).not.toHaveBeenCalled();
  await act(async () => button.click());
  expect(overwrite).toHaveBeenCalledWith(expect.objectContaining({ format: "jpeg", bitDepth: 8 }));
});

it("prevents Export Again from replacing another tab's source under a Unicode alias", () => {
  const w = {
    doc: { name: "Edit" }, tabs: [{ snapshot: { importedPath: "/photos/Straße.png" } }],
  } as unknown as StudioWorkspace;
  const b = {
    utility: "repeat",
    everyday: { repeat: { request: { format: "png" }, format: "png", path: "/photos/STRASSE.png" } },
  } as unknown as StudioCommands;
  act(() => root.render(<LayerActions w={w} b={b} close={vi.fn()} />));
  expect(host.querySelector<HTMLButtonElement>(".btn-primary")!.disabled).toBe(true);
  expect(host.textContent).toContain("open source");
});

function tabTools(edit = async (_name: string, _args: Record<string, unknown>) => {}) {
  const onError = vi.fn();
  let view = { zoom: 2, panX: 12, panY: 21, viewRotationDeg: 0, viewMirroredX: false };
  const ctrl = {
    syncGuides: vi.fn(),
    onGuidesChanged: undefined as ((lines: Guide[]) => void) | undefined,
    getViewportSnapshot: () => view,
    setViewportSnapshot: (next: typeof view) => { view = next; },
    fitRegion: () => { view = { ...view, zoom: 8, panX: -35, panY: -60 }; },
  };
  const controllerRef = { current: ctrl };
  const tabs = ["A", "B"].map((document, i) => ({
    snapshot: {
      document, incarnation: 1, guides: [{ axis: "v", pos: i + 1 }],
      layers: [{ id: document, width: 2, height: 3, offsetX: 0, offsetY: 0 }],
    },
  }));
  let tools!: ReturnType<typeof useEveryday>;
  function Harness({ index }: { index: number }) {
    const doc = tabs[index].snapshot;
    tools = useEveryday({
      doc, tabs, controllerRef, activeLayer: doc.layers[0], exportRecords: {}, toolSettings: {},
    } as unknown as StudioWorkspace, edit, onError);
    return null;
  }
  const show = (index: number) => act(() => root.render(<Harness index={index} />));
  const command = (id: string) => tools.commands.find(c => c.id === id)!;
  show(0);
  return { ctrl, tabs, command, show, onError };
}

it("keeps Previous Zoom independent in each open document", () => {
  const { ctrl, show, command } = tabTools();
  const first = ctrl.getViewportSnapshot();
  act(() => { command("view.zoomLayer").run(); });
  const fitted = ctrl.getViewportSnapshot();
  show(1);
  expect(command("view.lastZoom").enabled).toBe(false);
  ctrl.setViewportSnapshot({ ...first, zoom: 3 });
  act(() => { command("view.zoomSelection").run(); });
  show(0);
  ctrl.setViewportSnapshot(fitted);
  expect(command("view.lastZoom").enabled).toBe(true);
  act(() => { command("view.lastZoom").run(); });
  expect(ctrl.getViewportSnapshot()).toEqual(first);
  act(() => { command("view.lastZoom").run(); });
  expect(ctrl.getViewportSnapshot()).toEqual(fitted);
});

it("a rejected guide edit cannot replace the new tab's guides", async () => {
  let reject!: (e: Error) => void;
  const pending = new Promise<void>((_, fail) => { reject = fail; });
  const { ctrl, tabs, show, onError } = tabTools(() => pending);
  ctrl.onGuidesChanged!([{ axis: "v", pos: 14 }]);
  show(1);
  const failure = new Error("Cancelled edit");
  await act(async () => { reject(failure); });
  expect(onError).toHaveBeenCalledWith(failure);
  expect(ctrl.syncGuides).toHaveBeenLastCalledWith(tabs[1].snapshot.guides);
});

it("the documented Inline Fill shortcut works on groups without ungrouping the artwork", () => {
  const ungroup = vi.fn();
  const open = vi.fn();
  const scope = vi.fn();
  const commands = { shortcutRef: { current: { remapped: new Map() } } } as unknown as StudioCommands;
  function Harness() {
    useStudioShortcuts({
      toolSettings: { cropAspect: "free" }, prefs: {}, controllerRef: { current: null },
      doc: { selection: { empty: false } }, activeLayer: { kind: "group", id: "folder" },
      handleUngroupLayer: ungroup, setInlineAiOpen: open, setInlineAiScope: scope,
    } as unknown as StudioWorkspace, commands);
    return null;
  }
  act(() => root.render(<Harness />));
  const shortcut = MANUAL_CHAPTERS.flatMap(chapter => chapter.sections)
    .find(section => section.id === "inline-generative-fill-and-live-sketch")!.shortcut!;
  const key = shortcut.slice(-1);
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", {
      key, code: key === "/" ? "Slash" : "Key" + key,
      metaKey: shortcut.includes("⌘"), shiftKey: shortcut.includes("⇧"),
    }));
  });
  expect(ungroup).not.toHaveBeenCalled();
  expect(scope).toHaveBeenCalledWith("selection");
  expect(open).toHaveBeenCalledOnce();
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

it("does not carry a discard choice to an edit received during Close All", async () => {
  const handleCloseDoc = vi.fn().mockResolvedValue(true);
  const b = { utility: "closeAll", everyday: {}, workflowError: vi.fn() } as unknown as StudioCommands;
  function render(revision: number) {
    const tabs = [{
      snapshot: { document: "doc", name: "Poster", revision, incarnation: 1, session: "s", dirty: true },
    }];
    const w = { tabs, tabsRef: { current: tabs }, activeTab: tabs[0], handleCloseDoc } as unknown as StudioWorkspace;
    act(() => root.render(<CloseTabs w={w} b={b} close={() => {}} />));
  }
  render(3);
  const choice = host.querySelector("select")!;
  act(() => {
    choice.value = "discard";
    choice.dispatchEvent(new Event("change", { bubbles: true }));
  });
  render(4);
  expect(host.querySelector("select")!.value).toBe("keep");
  await act(async () => host.querySelector<HTMLButtonElement>(".btn-primary")!.click());
  expect(handleCloseDoc).not.toHaveBeenCalled();
  expect(b.workflowError).not.toHaveBeenCalled();
});

it("cannot turn Close Other Tabs into Close All when its target disappears", () => {
  const tabs = [{ snapshot: { document: "A", name: "A", revision: 1, incarnation: 1, session: "s" } }];
  const w = { tabs, tabsRef: { current: tabs }, activeTab: tabs[0] } as unknown as StudioWorkspace;
  const b = { utility: "closeOthers", everyday: { keepTab: "missing" } } as unknown as StudioCommands;
  act(() => root.render(<CloseTabs w={w} b={b} close={() => {}} />));
  expect(host.querySelector<HTMLButtonElement>(".btn-primary")!.disabled).toBe(true);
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
