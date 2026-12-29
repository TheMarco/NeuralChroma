import { useCallback, useEffect, useRef, useState } from "react";
import type { StudioWorkspace } from "./useStudioWorkspace";
import { checkpointKey } from "./utils/documentEdits";
import { exportRecordKey } from "./studioDocuments";
import type { ViewportSnapshot } from "./canvas/TileCanvasController";
import type { PaletteCommand } from "./components/CommandPalette";
import { findLayerById } from "./protocol";

export type GridPrefs = {
  visible: boolean;
  locked: boolean;
  grid: boolean;
  spacing: number;
  pixels: boolean;
  snapGuides: boolean;
  snapGrid: boolean;
  snapLayers: boolean;
  snapCanvas: boolean;
};
export type Guide = { axis: "h" | "v"; pos: number };
export type Pin = { x: number; y: number; initial?: string };
const defaults: GridPrefs = {
  visible: true,
  locked: false,
  grid: false,
  spacing: 32,
  pixels: false,
  snapGuides: true,
  snapGrid: false,
  snapLayers: true,
  snapCanvas: true,
};
type Edit = (name: string, args: Record<string, unknown>) => Promise<void>;

export function useEveryday(w: StudioWorkspace, edit: Edit, error: (e: unknown) => void) {
  const { doc, activeLayer: l, controllerRef, toolSettings: s } = w;
  const key = doc ? checkpointKey(doc) : "";
  const [utility, setUtility] = useState("");
  const [keepTab, setKeepTab] = useState<string>();
  const [panel, setPanel] = useState("");
  const [settings, update] = useState<Record<string, GridPrefs>>({});
  const grid = settings[key] ?? defaults;
  const setGrid = (patch: Partial<GridPrefs>) =>
    update((old) => ({ ...old, [key]: { ...(old[key] ?? defaults), ...patch } }));
  const [clipboard, copy] = useState<{ key: string; id: string }>();
  const [transfer, setTransfer] = useState<{
    sourceLayerId: string;
    layerId: string;
    move: boolean;
    replace: boolean;
  }>();
  const [pinSets, setPins] = useState<Record<string, Pin[]>>({});
  const [previousViews, setPreviousViews] = useState<Record<string, ViewportSnapshot>>({});
  useEffect(() => {
    const open = new Set(w.tabs.map((t) => checkpointKey(t.snapshot)));
    function retain<T>(map: Record<string, T>) {
      const keys = Object.keys(map);
      return keys.every((k) => open.has(k))
        ? map
        : Object.fromEntries(keys.filter((k) => open.has(k)).map((k) => [k, map[k]]));
    }
    update(retain);
    setPins(retain);
    setPreviousViews(retain);
  }, [w.tabs]);
  const pins = pinSets[key];
  const updatePins = useCallback((list: Pin[]) => setPins((old) => ({ ...old, [key]: list })), [key]);
  const previous = previousViews[key];
  const repeat = doc ? w.exportRecords[exportRecordKey(doc)] : undefined;
  const current = useRef({ edit, error, doc });
  current.current = { edit, error, doc };
  useEffect(() => {
    const ctrl = controllerRef.current;
    if (!ctrl || !doc) return;
    ctrl.marquee = s.marquee;
    ctrl.overlays = grid;
    ctrl.pins = pins ?? [];
    ctrl.syncGuides(doc.guides ?? []);
    ctrl.onGuidesChanged = (guides) => {
      if (w.busyCmd || w.blurPreview) {
        ctrl.syncGuides(doc.guides ?? []);
        return;
      }
      void current.current.edit("image.guides", { guides }).catch((e) => {
        // The controller can already be displaying another tab by the time
        // the worker rejects this edit. Restore only the latest saved guides.
        const active = current.current.doc;
        if (ctrl === controllerRef.current && active && checkpointKey(active) === key) {
          ctrl.syncGuides(active.guides ?? []);
        }
        current.current.error(e);
      });
    };
    ctrl.onPin = (x, y) => {
      if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return;
      setPins((old) => ({ ...old, [key]: [...(old[key] ?? []).slice(-7), { x, y }] }));
      setPanel("samples");
    };
    return () => {
      ctrl.onGuidesChanged = undefined;
      ctrl.onPin = undefined;
    };
  }, [controllerRef, doc, grid, s.marquee, key, pins, w.busyCmd, w.blurPreview]);
  useEffect(() => {
    setTransfer(undefined);
    setUtility("");
  }, [key]);
  const change = (cmd: string, args: Record<string, unknown>) => void edit(cmd, args).catch(error);
  function transferMask(sourceLayerId: string, layerId: string, move: boolean) {
    if (!doc || sourceLayerId === layerId) return;
    const args = { sourceLayerId, layerId, move, replace: !!findLayerById(doc.layers, layerId)?.hasMask };
    if (args.replace) {
      setTransfer(args);
      setUtility("replaceMask");
    } else change("mask.transfer", args);
  }
  function property(property: string, value: boolean | number) {
    if (!l) return;
    change("layer.properties", {
      layerId: l.id,
      layerIds: w.selectedLayers.length ? w.selectedLayers.map((x) => x.id) : [l.id],
      property,
      ...(property === "tag" ? { tag: value } : { locked: value }),
    });
  }
  function zoom(layerOnly = false, target = l) {
    const ctrl = controllerRef.current;
    const bounds =
      !layerOnly && doc?.selection && !doc.selection.empty
        ? doc.selection
        : target && { x: target.offsetX, y: target.offsetY, width: target.width, height: target.height };
    if (!ctrl || !bounds) return;
    const before = ctrl.getViewportSnapshot();
    setPreviousViews((old) => ({ ...old, [key]: before }));
    ctrl.fitRegion(bounds);
  }
  function maskAvailable(id: string) {
    const layer = doc && findLayerById(doc.layers, id);
    return !!layer?.hasMask && !layer.vectorMask;
  }
  function canPaste(id: string) {
    return clipboard?.key === key && id !== clipboard.id && maskAvailable(clipboard.id);
  }
  function forLayer(action: string, layerId: string) {
    if (!doc || w.busyCmd || w.blurPreview) return;
    const layer = findLayerById(doc.layers, layerId);
    if (!layer) return;
    if (action === "view.zoomLayer") zoom(true, layer);
    else if (action === "mask.copy" && maskAvailable(layerId)) {
      copy({ key, id: layerId });
      w.announce("Mask source selected");
    } else if (action === "mask.paste" && clipboard && canPaste(layerId)) {
      transferMask(clipboard.id, layerId, false);
    } else if (action === "file.selectedLayers") setUtility("exportLayers");
  }
  const commands: PaletteCommand[] = [];
  function add(
    id: string,
    label: string,
    action: () => void,
    enabled = true,
    reason = "Open a document first",
  ) {
    const section = id.split(".")[0];
    commands.push({
      id,
      category: section[0].toUpperCase() + section.slice(1),
      label,
      run: action,
      enabled: !!doc && !w.busyCmd && !w.blurPreview && enabled,
      disabledReason: w.busyCmd || w.blurPreview ? "Finish the current edit first" : reason,
      synonyms: [id, label],
    });
  }
  add("view.zoomSelection", "Zoom to Selection or Layer", () => zoom());
  add("view.zoomLayer", "Zoom to Layer", () => zoom(true), !!l);
  add(
    "view.lastZoom",
    "Return to Previous Zoom",
    () => {
      const ctrl = controllerRef.current;
      if (ctrl && previous) {
        const before = ctrl.getViewportSnapshot();
        ctrl.setViewportSnapshot({
          ...before,
          zoom: previous.zoom,
          panX: previous.panX,
          panY: previous.panY,
        });
        setPreviousViews((old) => ({ ...old, [key]: before }));
      }
    },
    !!previous,
    "Zoom to a layer or selection first",
  );
  add("view.grid", "Grid, Guides & Snapping…", () => setUtility("grid"));
  add("view.pixelGrid", grid.pixels ? "Hide Pixel Grid" : "Show Pixel Grid at 500%+", () =>
    setGrid({ pixels: !grid.pixels }),
  );
  add("view.guideVisibility", grid.visible ? "Hide Guides" : "Show Guides", () =>
    setGrid({ visible: !grid.visible }),
  );
  add("view.guideLock", grid.locked ? "Unlock Guides" : "Lock Guides", () =>
    setGrid({ locked: !grid.locked }),
  );
  for (const [id, label] of [
    ["navigator", "Navigator"],
    ["samples", "Color Samplers"],
    ["reference", "Reference Image"],
    ["second", "Second View"],
  ]) {
    add("view." + id, (panel === id ? "Close " : "") + label, () => setPanel(panel === id ? "" : id));
  }
  add("file.selectedLayers", "Export Selected Layers…", () => setUtility("exportLayers"), !!l);
  add(
    "file.exportAgain",
    "Export Again" + (repeat?.request ? " → " + repeat.path.split("/").pop() : "…"),
    () => setUtility("repeat"),
    !!repeat?.request,
    "Export this document first",
  );
  add("file.closeAll", "Close All…", () => setUtility("closeAll"));
  add(
    "file.closeOthers",
    "Close Other Tabs…",
    () => {
      setKeepTab(undefined);
      setUtility("closeOthers");
    },
    w.tabs.length > 1,
    "Open another document first",
  );
  add("edit.findText", "Find and Replace Text…", () => setUtility("find"));
  add("image.straighten", "Straighten…", () => setUtility("straighten"));
  add(
    "layer.alphaLock",
    l?.lockAlpha ? "Unlock Transparency" : "Lock Transparency",
    () => property("alpha", !l?.lockAlpha),
    !!l?.hasAlpha,
    "Enable transparency first",
  );
  add(
    "layer.positionLock",
    l?.lockPosition ? "Unlock Position" : "Lock Position",
    () => property("position", !l?.lockPosition),
    !!l,
  );
  add(
    "mask.copy",
    "Copy Layer Mask",
    () => {
      if (l) forLayer("mask.copy", l.id);
    },
    !!l && maskAvailable(l.id),
    "Choose a layer with a pixel mask",
  );
  add(
    "mask.paste",
    "Paste Layer Mask",
    () => {
      if (l) forLayer("mask.paste", l.id);
    },
    !!l && canPaste(l.id),
    "Copy a different mask in this document first",
  );
  add(
    "mask.settings",
    "Mask Density and Feather…",
    () => setUtility("mask"),
    !!l?.hasMask && !l.vectorMask,
    "Choose a pixel mask",
  );
  return {
    commands,
    forLayer,
    canPaste,
    keepTab,
    setKeepTab,
    utility,
    setUtility,
    property,
    transferMask,
    transfer,
    grid,
    setGrid,
    repeat,
    panel,
    setPanel,
    pins: pins ?? [],
    updatePins,
  };
}
