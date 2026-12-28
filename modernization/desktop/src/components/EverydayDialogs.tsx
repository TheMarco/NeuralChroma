import { useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import { docCommand, flattenLayers, type LayerNode } from "../protocol";
import { boundDocument, checkpointKey, needsSave } from "../utils/documentEdits";
import { pruneSelectedDescendants } from "../studioDocuments";
import { replaceType } from "../utils/inlineType";
import type { StudioWorkspace } from "../useStudioWorkspace";
import type { StudioCommands } from "../useStudioCommands";
import type { Guide } from "../useEveryday";
import { ToolDialog } from "./ToolDialog";

export type ToolsProps = { w: StudioWorkspace; b: StudioCommands; close: () => void };
export function LayerActions({ w, b, close }: ToolsProps) {
  const { activeLayer: l, doc } = w;
  const { transfer, repeat } = b.everyday;
  const [density, setDensity] = useState(l?.maskSettings?.density ?? 100);
  const [feather, setFeather] = useState(l?.maskSettings?.feather ?? 0);
  const apply = async (cmd: string, args: Record<string, unknown>) => {
    try {
      await b.runWorkflowEdit(cmd, args);
      close();
    } catch (e) {
      close();
      b.workflowError(e);
    }
  };
  if (!doc) return null;
  if (b.utility === "repeat" && repeat?.request) {
    const dest = repeat.path;
    const normalize = (s: string) => s.normalize("NFC").toLowerCase();
    const unsafe = w.tabs.some((t) =>
      [t.snapshot.path, t.snapshot.importedPath].some((p) => p && normalize(p) === normalize(dest)),
    );
    return (
      <ToolDialog title="Export Again" close={close}>
        <strong>
          {doc.name} · {repeat.format.toUpperCase()}
        </strong>
        <div style={{ overflowWrap: "anywhere" }}>{dest}</div>
        <p>
          {unsafe
            ? "This destination is an open source. Choose another name."
            : "Replacing this file overwrites any changes made outside NeuralChroma."}
        </p>
        <div className="everyday-row">
          <button
            className="btn btn-secondary"
            onClick={() => {
              close();
              void w.handleExportImage(repeat.request!);
            }}
          >
            Choose another file…
          </button>
          <button
            disabled={unsafe || w.busyCmd}
            className="btn btn-primary"
            onClick={() => {
              close();
              void w.handleExportImage(repeat.request!, dest);
            }}
          >
            Replace file
          </button>
        </div>
      </ToolDialog>
    );
  }
  if (b.utility === "replaceMask" && transfer)
    return (
      <ToolDialog title="Replace existing mask?" close={close}>
        <p>The destination already has a mask. This action can be undone.</p>
        <button
          className="btn btn-primary"
          disabled={w.busyCmd}
          onClick={() => void apply("mask.transfer", transfer)}
        >
          Replace mask
        </button>
      </ToolDialog>
    );
  if (b.utility === "mask" && l)
    return (
      <ToolDialog title={"Mask · " + l.name} close={close}>
        <label>
          Density{" "}
          <input
            type="range"
            min="0"
            max="100"
            value={density}
            onChange={(e) => setDensity(+e.target.value)}
          />
          {density}%
        </label>
        <label>
          Feather{" "}
          <input
            type="range"
            min="0"
            max="100"
            step=".5"
            value={feather}
            onChange={(e) => setFeather(+e.target.value)}
          />
          {feather} px
        </label>
        <small>
          Settings use the original mask. Painting after applying creates a new starting point for the
          next adjustment.
        </small>
        <div className="everyday-row">
          <button
            className="btn btn-ghost"
            onClick={() => {
              setDensity(100);
              setFeather(0);
            }}
          >
            Reset
          </button>
          <button
            className="btn btn-primary"
            disabled={w.busyCmd}
            onClick={() => void apply("mask.properties", { layerId: l.id, density, feather })}
          >
            Apply
          </button>
        </div>
      </ToolDialog>
    );
  return null;
}

export function GridDialog({ w, b, close }: ToolsProps) {
  const { grid, setGrid } = b.everyday;
  const [lines, setLines] = useState<Guide[]>(w.doc?.guides ?? []);
  const [axis, setAxis] = useState<Guide["axis"]>("v");
  const [pos, setPos] = useState("50%");
  const [cols, columns] = useState(3),
    [rows, setRows] = useState(3),
    [gutter, setGutter] = useState(0),
    [margin, setMargin] = useState(0);
  if (!w.doc) return null;
  const { width, height } = w.doc;
  const size = axis === "h" ? height : width;
  const n = /^\d+(\.\d+)?%?$/.test(pos)
    ? Math.round(parseFloat(pos) * (pos.endsWith("%") ? size / 100 : 1))
    : NaN;
  const append = (more: Guide[]) =>
    setLines((old) => [...new Map([...old, ...more].map((g) => [g.axis + g.pos, g])).values()]);
  function layout(axis: Guide["axis"], count: number, span: number) {
    const result: Guide[] = [];
    const step = (span - margin * 2 + gutter) / count;
    if (step <= gutter) return result;
    for (let i = 0; i < count; i++)
      for (const at of [margin + i * step, margin + (i + 1) * step - gutter])
        if (at > 0 && at < span) result.push({ axis, pos: Math.round(at) });
    return result;
  }
  return (
    <ToolDialog title="Grid, Guides & Snapping" close={close}>
      <div className="everyday-row">
        {(
          [
            ["visible", "Show guides"],
            ["locked", "Lock guides"],
            ["grid", "Grid"],
            ["pixels", "Pixel grid ≥ 500%"],
          ] as const
        ).map(([id, text]) => (
          <label key={id}>
            <input type="checkbox" checked={grid[id]} onChange={() => setGrid({ [id]: !grid[id] })} />
            {text}
          </label>
        ))}
      </div>
      <label>
        Grid spacing{" "}
        <input
          type="number"
          min={1}
          max={8192}
          value={grid.spacing}
          onChange={(e) => setGrid({ spacing: Math.min(8192, Math.max(1, Math.round(+e.target.value))) })}
        />
        px
      </label>
      <div className="everyday-row">
        Snap to{" "}
        {(
          [
            ["snapCanvas", "Canvas"],
            ["snapLayers", "Layers"],
            ["snapGuides", "Guides"],
            ["snapGrid", "Grid"],
          ] as const
        ).map(([id, text]) => (
          <label key={id}>
            <input type="checkbox" checked={grid[id]} onChange={() => setGrid({ [id]: !grid[id] })} />
            {text}
          </label>
        ))}
      </div>
      <strong>Document guides · {lines.length}</strong>
      <div className="everyday-row">
        <select
          aria-label="Guide axis"
          value={axis}
          onChange={(e) => setAxis(e.target.value as Guide["axis"])}
        >
          <option value="v">Vertical</option>
          <option value="h">Horizontal</option>
        </select>
        <input
          aria-label="Position in pixels or percent"
          value={pos}
          size={9}
          onChange={(e) => setPos(e.target.value)}
        />
        <button
          className="btn btn-secondary"
          disabled={!(n >= 0 && n <= size)}
          onClick={() => append([{ axis, pos: n }])}
        >
          Add guide
        </button>
      </div>
      <div className="everyday-row">
        {(
          [
            ["Columns", cols, columns],
            ["Rows", rows, setRows],
            ["Gutter", gutter, setGutter],
            ["Margin", margin, setMargin],
          ] as const
        ).map(([name, val, change], i) => (
          <label key={name}>
            {name}
            <input
              type="number"
              min={i < 2 ? 1 : 0}
              value={val}
              onChange={(e) =>
                change(Math.min(i < 2 ? 64 : 32768, Math.max(i < 2 ? 1 : 0, Math.round(+e.target.value))))
              }
            />
          </label>
        ))}
        <button
          className="btn btn-secondary"
          onClick={() => append([...layout("v", cols, width), ...layout("h", rows, height)])}
        >
          Add layout
        </button>
      </div>
      <div style={{ maxHeight: 100, overflow: "auto" }}>
        {lines.map((g, i) => (
          <button
            key={i}
            title="Remove guide"
            className="btn btn-ghost"
            onClick={() => setLines(lines.filter((_, j) => j !== i))}
          >
            {g.axis.toUpperCase()} {g.pos} ×
          </button>
        ))}
      </div>
      <div className="everyday-row">
        <button className="btn btn-ghost" onClick={() => setLines([])}>
          Clear
        </button>
        <button
          className="btn btn-primary"
          disabled={lines.length > 512 || w.busyCmd}
          onClick={() => {
            if (JSON.stringify(lines) !== JSON.stringify(w.doc?.guides ?? []))
              void b.runWorkflowEdit("image.guides", { guides: lines }).catch(b.workflowError);
            close();
          }}
        >
          Save guides
        </button>
      </div>
    </ToolDialog>
  );
}

export function FindText({ w, b, close }: ToolsProps) {
  const [find, search] = useState(""),
    [to, replace] = useState(""),
    [index, next] = useState(0);
  const hits = flattenLayers(w.doc?.layers ?? []).flatMap(({ layer: l }) => {
    const t = l.text;
    if (!find || !t?.content.includes(find)) return [];
    const count = t.content.split(find).length - 1;
    const tooLong = t.content.length + (to.length - find.length) * count > 8192;
    const result = tooLong ? null : replaceType(t.content, find, to, t.styleRuns);
    const reason = l.lockContent
      ? "Locked"
      : t.hasMarkup && !t.styleRuns
        ? "Unsupported formatting"
        : !result || new TextEncoder().encode(result.content).length > 8192
          ? "Too long"
          : !result.content
            ? "Empty text"
            : result.styleRuns.length > 256
              ? "Too many styles"
              : "";
    return [{ l, reason, count, result }];
  });
  const edits = hits.flatMap(({ l, reason, result }) =>
    !reason && result ? [{ layerId: l.id, content: result.content, styleRuns: result.styleRuns }] : [],
  );
  return (
    <ToolDialog title="Find and Replace Text" close={close}>
      <input
        aria-label="Find text"
        autoFocus
        placeholder="Find · case-sensitive"
        value={find}
        onChange={(e) => {
          search(e.target.value);
          next(0);
        }}
      />
      <input
        aria-label="Replacement"
        placeholder="Replace with"
        value={to}
        maxLength={8192}
        onChange={(e) => replace(e.target.value)}
      />
      <div className="everyday-row">
        <strong>
          {hits.reduce((n, v) => n + v.count, 0)} matches · {edits.length} editable layers
        </strong>
        <button
          className="btn btn-secondary"
          disabled={!hits.length}
          onClick={() => {
            w.handleSelectTarget({ layerId: hits[index % hits.length].l.id, component: "layer" });
            next((i) => (i + 1) % hits.length);
          }}
        >
          Find Next
        </button>
      </div>
      {hits.map(({ l, reason, result }, i) => (
        <button
          key={l.id}
          className="btn btn-ghost"
          onClick={() => w.handleSelectTarget({ layerId: l.id, component: "layer" })}
        >
          {w.activeLayer?.id === l.id ? "● " : ""}
          {i + 1}. {l.name} · {reason || result?.content.slice(0, 45)}
        </button>
      ))}
      {hits.some((h) => h.l.text?.boxMode === "fixed") && (
        <small>Check fixed text boxes for overflow after replacing.</small>
      )}
      <button
        className="btn btn-primary"
        disabled={w.busyCmd || !edits.length || to === find || edits.length > 256}
        onClick={() => {
          void b.runWorkflowEdit("text.replace", { edits }).catch(b.workflowError);
          close();
        }}
      >
        Replace All · {edits.length}
      </button>
    </ToolDialog>
  );
}

export function layerFiles(layers: LayerNode[]) {
  const used = new Set<string>();
  return layers.map((l) => {
    const stem =
      Array.from(
        l.name
          .normalize("NFC")
          .replace(/[\/\\:*?"<>|\u0000-\u001f]/g, "_")
          .trim()
          .replace(/^\.+/, ""),
      )
        .slice(0, 48)
        .join("") || "Layer";
    let name = stem + ".png",
      n = 1;
    while (used.has(name.toLowerCase())) name = stem + "-" + ++n + ".png";
    used.add(name.toLowerCase());
    return { l, name };
  });
}

export function ExportLayers({ w, close }: ToolsProps) {
  const [bounds, choose] = useState("layer"),
    [report, status] = useState("");
  const doc = w.doc;
  if (!doc) return null;
  const roots = pruneSelectedDescendants(
    doc.layers,
    w.selectedLayers.map((l) => l.id),
  );
  const files = layerFiles(w.selectedLayers.filter((l) => roots.includes(l.id)));
  async function run() {
    if (!doc) return;
    const parent = await open({
      title: "Export selected layers as PNG",
      directory: true,
      multiple: false,
    }).catch((e) => {
      status(String(e));
      return null;
    });
    if (!parent || Array.isArray(parent)) return;
    w.setBusyCmd(true);
    const skipped: string[] = [];
    try {
      const dir = await invoke<string>("create_layer_export_folder", { parent });
      for (const { l, name } of files) {
        status("Exporting " + name + "…");
        const env = await docCommand("export.recipeRun", {
          ...boundDocument(doc),
          baseRevision: doc.revision,
          arguments: {
            source: { kind: l.kind === "group" ? "group" : "layer", layerId: l.id },
            bounds: { mode: bounds },
            sampling: "nearest",
            trim: false,
            outputs: [
              {
                scale: 1,
                destPath: dir + "/" + name,
                format: "png",
                quality: 90,
                matteHex: "#ffffff",
                bitDepth: 8,
              },
            ],
          },
        });
        if (!env.ok) skipped.push(name + " · " + env.error?.message);
      }
      status(
        "Exported " +
          (files.length - skipped.length) +
          " of " +
          files.length +
          " to " +
          dir +
          ". " +
          skipped.join(" · "),
      );
    } catch (e) {
      status(String(e));
    } finally {
      w.setBusyCmd(false);
    }
  }
  return (
    <ToolDialog title="Export Selected Layers" close={close}>
      <label>
        PNG bounds
        <select value={bounds} onChange={(e) => choose(e.target.value)}>
          <option value="layer">Layer</option>
          <option value="document">Canvas</option>
        </select>
      </label>
      <small>Transparent PNG · 1× · One file per layer or group in a new Layers subfolder</small>
      <div style={{ maxHeight: 220, overflow: "auto" }}>
        {files.map((f) => (
          <p key={f.l.id}>{f.name}</p>
        ))}
      </div>
      <div role="status">{report}</div>
      <button
        className="btn btn-primary"
        disabled={w.busyCmd || !files.length}
        onClick={() => void run()}
      >
        Choose folder…
      </button>
    </ToolDialog>
  );
}

export function CloseTabs({ w, b, close }: ToolsProps) {
  const [decisions, choose] = useState<Record<string, string>>({});
  const others = b.utility === "closeOthers";
  const keep = others
    ? w.tabs.find((t) => t.snapshot.document === (b.everyday.keepTab ?? w.activeTab?.snapshot.document))
    : null;
  // Saving nested contents requires the entire chain of parent tabs.
  const byKey = new Map(w.tabs.map((tab) => [checkpointKey(tab.snapshot), tab]));
  const protectedKeys = new Set<string>();
  let key = keep && checkpointKey(keep.snapshot);
  while (key && !protectedKeys.has(key)) {
    protectedKeys.add(key);
    key = byKey.get(key)?.smartParent?.key;
  }
  const rows = [...w.tabs]
    .reverse()
    .filter((t) => !protectedKeys.has(checkpointKey(t.snapshot)))
    .sort((a, b) => Number(needsSave(b)) - Number(needsSave(a)));
  const decision = (t: (typeof rows)[number]) =>
    decisions[checkpointKey(t.snapshot)] ?? (needsSave(t) ? "save" : "close");
  // A tab can itself be embedded in another project. Finish every child
  // before its parent, regardless of tab order or the dialog's dirty-first sort.
  const order: typeof rows = [];
  const scheduled = new Set<string>();
  function schedule(tab: (typeof rows)[number]) {
    const key = checkpointKey(tab.snapshot);
    if (scheduled.has(key)) return;
    scheduled.add(key);
    for (const child of rows) if (child.smartParent?.key === key) schedule(child);
    order.push(tab);
  }
  rows.forEach(schedule);

  const savingInto = new Set<string>();
  for (const tab of order) {
    const action = decision(tab);
    if (tab.smartParent && (action === "save" ||
        (action === "close" && savingInto.has(checkpointKey(tab.snapshot))))) {
      savingInto.add(tab.smartParent.key);
    }
  }
  const conflict = rows.some((t) => savingInto.has(checkpointKey(t.snapshot)) && decision(t) === "discard");

  async function run() {
    const expected = new Map(w.tabs.map((tab) => [checkpointKey(tab.snapshot), tab.snapshot.revision]));
    const current = (key: string) => {
      const tab = w.tabsRef.current.find((t) => checkpointKey(t.snapshot) === key);
      return tab && tab.snapshot.revision === expected.get(key) ? tab : undefined;
    };
    const changed = () => w.setBanner({
      severity: "warning",
      message: "A document changed. Review remaining tabs before closing.",
    });
    close();
    for (const t of order) {
      const key = checkpointKey(t.snapshot);
      const action = decision(t);
      if (action === "keep") continue;
      const now = current(key);
      if (!now) return changed();
      if (action === "discard" || (action === "close" && !needsSave(now))) continue;
      if (action === "close" && now.snapshot.revision === t.snapshot.revision) return changed();
      const parentKey = t.smartParent?.key;
      if (parentKey && expected.has(parentKey) && !current(parentKey)) return changed();
      const { ok, parentUpdate } = await w.handleSaveProject(t.snapshot.document);
      if (!ok) return;
      if (parentUpdate) {
        // Only the exact transition returned by smart.apply or filter.mask
        // can advance our guard. A newer edit must still stop the close.
        if (parentUpdate.key !== parentKey || expected.get(parentKey) !== parentUpdate.baseRevision)
          return changed();
        expected.set(parentKey, parentUpdate.revision);
        if (!current(parentKey)) return changed();
      }
    }
    for (const t of order) {
      const key = checkpointKey(t.snapshot);
      const action = decision(t);
      if (action === "keep") continue;
      const now = current(key);
      if (!now || (action !== "discard" && needsSave(now))) return changed();
      if (
        !(await w.handleCloseDoc(t.snapshot.document, {
          origKey: key,
          baseRevision: now.snapshot.revision,
          forceDiscard: action === "discard",
        }))
      )
        return;
    }
  }
  const orphan = rows.some(
    (t) =>
      decision(t) === "keep" &&
      t.smartParent &&
      rows.some((p) => checkpointKey(p.snapshot) === t.smartParent?.key && decision(p) !== "keep"),
  );
  return (
    <ToolDialog title={others ? "Close Other Tabs" : "Close All"} close={close}>
      <p>
        {rows.filter(needsSave).length} modified · {rows.length} tabs{" "}
        {keep ? " · Keeping " + keep.snapshot.name : ""}
      </p>
      {orphan && <p role="alert">Keep the parent document open while editing its contents.</p>}
      {conflict && <p role="alert">Save or keep the parent document to preserve the contents you’re saving.</p>}
      {rows.map((t) => (
        <div key={t.snapshot.document} className="everyday-row">
          <strong>{t.snapshot.name}</strong>
          <select
            aria-label={"Action for " + t.snapshot.name}
            value={decision(t)}
            onChange={(e) => choose({ ...decisions, [checkpointKey(t.snapshot)]: e.target.value })}
          >
            {needsSave(t) ? (
              <>
                <option value="save">Save and close</option>
                <option value="discard">Discard changes</option>
              </>
            ) : (
              <option value="close">{savingInto.has(checkpointKey(t.snapshot)) ? "Save and close" : "Close"}</option>
            )}
            <option value="keep">Keep open</option>
          </select>
        </div>
      ))}
      <button
        className="btn btn-primary"
        disabled={orphan || conflict || !rows.length || w.busyCmd}
        onClick={() => void run().catch(b.workflowError)}
      >
        Continue
      </button>
    </ToolDialog>
  );
}
