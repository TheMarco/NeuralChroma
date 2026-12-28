import { useState } from "react";
import { ToolDialog } from "./ToolDialog";
import { LayerActions, GridDialog, FindText, ExportLayers, CloseTabs } from "./EverydayDialogs";
import { Straighten } from "./CanvasViews";
import type { StudioWorkspace } from "../useStudioWorkspace";
import type { StudioCommands } from "../useStudioCommands";
import "./EverydayTools.css";

export function EverydayTools({
  workspace: w,
  commands: b,
}: {
  workspace: StudioWorkspace;
  commands: StudioCommands;
}) {
  const close = () => b.setUtility("");
  const [unavailable, mark] = useState<string>();

  if (b.utility === "recent") {
    const remove = (path?: string) =>
      w.updatePrefs((p) => ({
        ...p,
        recentFiles: path ? p.recentFiles.filter((f) => f.path !== path) : [],
      }));
    const files = w.prefs.recentEnabled ? w.prefs.recentFiles : [];
    return (
      <ToolDialog title="Open Recent" close={close}>
        {!files.length && (
          <p>{w.prefs.recentEnabled ? "No recent documents" : "Recent history is disabled"}</p>
        )}
        {files.map((f) => (
          <div className="everyday-row" key={f.path}>
            <button
              className="btn btn-ghost recent-file"
              title={f.path}
              onClick={async () => {
                if (await w.openAnyPath(f.path)) close();
                else mark(f.path);
              }}
              disabled={w.busyCmd}
            >
              <strong>{f.name}</strong>
              <small dir="rtl">{f.path}</small>
            </button>
            <button className="btn btn-ghost" onClick={() => remove(f.path)}>
              Remove
            </button>
            {unavailable === f.path && (
              <div role="alert">
                Couldn’t open this file.
                <button
                  className="btn btn-secondary"
                  onClick={() => {
                    close();
                    void w.handleBrowseOpen();
                  }}
                >
                  Locate…
                </button>
              </div>
            )}
          </div>
        ))}
        <div className="everyday-row">
          <button
            className="btn btn-secondary"
            onClick={() => {
              close();
              void w.handleBrowseOpen();
            }}
          >
            Browse…
          </button>
          <button className="btn btn-ghost" disabled={!files.length} onClick={() => remove()}>
            Clear Recent
          </button>
        </div>
      </ToolDialog>
    );
  }
  if (!w.doc) return null;
  const props = { w, b, close };
  switch (b.utility) {
    case "grid":
      return <GridDialog {...props} />;
    case "mask":
    case "repeat":
    case "replaceMask":
      return <LayerActions key={b.utility} {...props} />;
    case "find":
      return <FindText {...props} />;
    case "exportLayers":
      return <ExportLayers {...props} />;
    case "closeAll":
    case "closeOthers":
      return <CloseTabs {...props} />;
    case "straighten":
      return <Straighten {...props} />;
    default:
      return null;
  }
}

export function CropRatio({
  value,
  onChange,
  width,
  height,
}: {
  value: string;
  onChange: (ratio: string) => void;
  width: number;
  height: number;
}) {
  const [custom, setCustom] = useState(() => {
    try {
      return localStorage.getItem("nc.crop.ratio") || "4:5";
    } catch {
      return "4:5";
    }
  });
  const choices = ["free", "original", "1:1", "4:3", "3:2", "4:5", "16:9", "9:16"];
  const [x, y] = (value === "free" ? custom : value === "original" ? width + ":" + height : value)
    .split(":")
    .map(Number);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState([String(x), String(y)]);
  const apply = (ratio: string) => {
    setCustom(ratio);
    onChange(ratio);
    try {
      localStorage.setItem("nc.crop.ratio", ratio);
    } catch {
      /* Session only */
    }
    setEditing(false);
  };
  return (
    <>
      <select
        aria-label="Crop aspect ratio"
        value={value}
        onChange={(e) => {
          if (e.target.value !== "custom") onChange(e.target.value);
          else {
            setDraft(custom.split(":"));
            setEditing(true);
          }
        }}
      >
        {[...new Set([...choices, value])].map((v) => (
          <option value={v} key={v}>
            {v === "free" ? "Free" : v === "original" ? "Original" : v}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      <button className="pill-toggle" title="Swap aspect ratio" onClick={() => apply(y + ":" + x)}>
        ⇄
      </button>
      {editing && (
        <ToolDialog title="Crop proportions" close={() => setEditing(false)}>
          <form
            className="everyday-row"
            onSubmit={(e) => {
              e.preventDefault();
              apply(draft.join(":"));
            }}
          >
            {draft.map((v, i) => (
              <label key={i}>
                {i ? "Height" : "Width"}{" "}
                <input
                  type="number"
                  min={1}
                  max={100000}
                  required
                  value={v}
                  onChange={(e) => setDraft(draft.map((old, j) => (i === j ? e.target.value : old)))}
                />
              </label>
            ))}
            <button className="btn btn-primary">Apply ratio</button>
          </form>
          <small>Sets proportions without changing pixel resolution.</small>
        </ToolDialog>
      )}
    </>
  );
}
