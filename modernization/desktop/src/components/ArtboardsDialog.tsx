import React, { useEffect, useRef, useState } from "react";
import { Export, Layout, Plus, Trash, X } from "@phosphor-icons/react";
import { open as openFileDialog } from "@tauri-apps/plugin-dialog";
import { ArtboardFrame } from "../canvas/TileCanvasController";

interface ArtboardsDialogProps {
  open: boolean;
  artboards: ArtboardFrame[];
  docWidth: number;
  docHeight: number;
  busy: boolean;
  onClose: () => void;
  onChangeArtboards: (next: ArtboardFrame[], resizeCanvasTo?: { width: number; height: number }) => Promise<void>;
  onBatchExportArtboards: (destDir: string, format: "png" | "jpeg" | "webp") => Promise<void>;
}

const ARTBOARD_PRESETS: Array<{ label: string; boards: Array<{ name: string; width: number; height: number }> }> = [
  {
    label: "Instagram Carousel (3× 1080×1350)",
    boards: [
      { name: "Slide 1 · Cover", width: 1080, height: 1350 },
      { name: "Slide 2 · Detail", width: 1080, height: 1350 },
      { name: "Slide 3 · CTA", width: 1080, height: 1350 },
    ],
  },
  {
    label: "YouTube A/B Thumbnails (2× 1280×720)",
    boards: [
      { name: "Thumb A", width: 1280, height: 720 },
      { name: "Thumb B", width: 1280, height: 720 },
    ],
  },
  {
    label: "Social Pack (Square + Story + Wide)",
    boards: [
      { name: "Post 1:1", width: 1080, height: 1080 },
      { name: "Story 9:16", width: 1080, height: 1920 },
      { name: "Banner 16:9", width: 1920, height: 1080 },
    ],
  },
];

export const ArtboardsDialog: React.FC<ArtboardsDialogProps> = ({
  open,
  artboards,
  docWidth,
  docHeight,
  busy,
  onClose,
  onChangeArtboards,
  onBatchExportArtboards,
}) => {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const [newName, setNewName] = useState("Artboard");
  const [newW, setNewW] = useState("1080");
  const [newH, setNewH] = useState("1080");
  const [error, setError] = useState("");
  const [working, setWorking] = useState(false);
  const locked = busy || working;
  const validSize = [Number(newW), Number(newH)].every(n => Number.isInteger(n) && n >= 64 && n <= 8192);
  const [exportFmt, setExportFmt] = useState<"png" | "jpeg" | "webp">("png");

  useEffect(() => {
    const el = dialogRef.current;
    if (!el) return;
    if (open) {
      setError("");
      if (!el.open) el.showModal();
    } else if (el.open) {
      el.close();
    }
  }, [open]);

  if (!open) return null;

  const run = async (operation: () => Promise<void>) => {
    if (locked) return;
    setWorking(true);
    setError("");
    try {
      await operation();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setWorking(false);
    }
  };

  const appendFrames = async (boards: Array<Pick<ArtboardFrame, "name" | "width" | "height">>) => {
    const names = new Set(artboards.map(b => b.name.toLowerCase()));
    const gap = 80;
    let x = artboards.reduce((right, frame) => Math.max(right, frame.x + frame.width + gap), 48);
    const additions = boards.map(board => {
      let name = board.name;
      let number = 2;
      while (names.has(name.toLowerCase())) name = `${board.name} ${number++}`;
      names.add(name.toLowerCase());
      const frame = { ...board, id: `ab-${crypto.randomUUID()}`, name, x, y: 48 };
      x += frame.width + gap;
      return frame;
    });
    // A frame can reach the canvas limit. The optional gutter need not fit.
    const dimension = (current: number, edge: number) => {
      if (edge > 32768) {
        throw new Error("This layout exceeds the 32,768 px canvas limit. Use smaller artboards or remove a frame.");
      }
      return edge <= current ? current : Math.min(32768, edge + 64);
    };
    const width = dimension(docWidth, Math.max(...additions.map(f => f.x + f.width)));
    const height = dimension(docHeight, Math.max(...additions.map(f => f.y + f.height)));
    const resize = width > docWidth || height > docHeight ? { width, height } : undefined;
    await onChangeArtboards([...artboards, ...additions], resize);
  };

  const handleAddBoard = async () => {
    if (!validSize) return;
    const prefix = newName.trim() || "Artboard";
    const names = new Set(artboards.map(b => b.name.toLowerCase()));
    let number = artboards.length + 1;
    while (names.has(`${prefix} ${number}`.toLowerCase())) number++;
    await appendFrames([{ name: `${prefix} ${number}`, width: Number(newW), height: Number(newH) }]);
  };

  const handleBatchExport = async () => {
    const picked = await openFileDialog({
      directory: true,
      multiple: false,
      title: "Choose Output Folder for All Artboards",
    });
    if (typeof picked === "string" && picked) {
      await onBatchExportArtboards(picked, exportFmt);
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="native-dialog"
      style={{ width: 620, maxWidth: "calc(100vw - 32px)" }}
      aria-labelledby="artboards-title"
      onCancel={(e) => {
        e.preventDefault();
        if (!locked) onClose();
      }}
    >
      <div className="dialog-header">
        <h2 id="artboards-title" className="dialog-title" style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <Layout size={17} weight="duotone" aria-hidden="true" />
          Multi-Artboards Canvas &amp; Batch Export
        </h2>
        <button type="button" className="icon-btn" aria-label="Close Artboards dialog" disabled={locked} onClick={onClose}>
          <X size={15} aria-hidden="true" />
        </button>
      </div>

      <div className="dialog-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
        <p className="meta-dim" style={{ margin: 0 }}>
          Presets add frames to the right. These frames last until you close the document.
          Use Layer → New Artboard Group to save a frame with the project.
        </p>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
          {ARTBOARD_PRESETS.map((p) => (
            <button
              key={p.label}
              type="button"
              className="btn btn-secondary btn-xs"
              disabled={locked}
              onClick={() => void run(() => appendFrames(p.boards))}
            >
              {p.label}
            </button>
          ))}
        </div>

        {/* Add Custom Artboard Row */}
        <div style={{ display: "grid", gridTemplateColumns: "1.4fr 0.7fr 0.7fr auto", gap: 8, alignItems: "end" }}>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Name</span>
            <input className="text-input" value={newName} onChange={(e) => setNewName(e.target.value)} />
          </label>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Width (px)</span>
            <input type="number" min={64} max={8192} className="text-input tabular" value={newW} onChange={(e) => setNewW(e.target.value)} />
          </label>
          <label className="field-label" style={{ display: "flex", flexDirection: "column", gap: 4 }}>
            <span>Height (px)</span>
            <input type="number" min={64} max={8192} className="text-input tabular" value={newH} onChange={(e) => setNewH(e.target.value)} />
          </label>
          <button type="button" className="btn btn-primary btn-xs" style={{ height: 32 }} disabled={locked || !validSize} onClick={() => void run(handleAddBoard)}>
            <Plus size={13} aria-hidden="true" /> Add
          </button>
        </div>

        {!validSize && <p className="meta-dim">Enter whole numbers from 64 to 8,192 px.</p>}
        {error && <p role="alert">{error}</p>}
        {/* Active Artboards List */}
        <div style={{ display: "flex", flexDirection: "column", gap: 6, maxHeight: 200, overflowY: "auto" }}>
          {artboards.length === 0 ? (
            <p className="empty-hint" style={{ margin: 0 }}>
              No artboards defined yet. Pick a preset above or add a custom artboard — canvas expands automatically to fit side-by-side frames.
            </p>
          ) : (
            artboards.map((ab) => (
              <div key={ab.id} className="enhance-card" style={{ flexDirection: "row", alignItems: "center", justifyContent: "space-between", padding: "8px 10px" }}>
                <div>
                  <strong style={{ fontSize: 12.5 }}>{ab.name}</strong>
                  <div className="tabular" style={{ fontSize: 11, color: "var(--ink-secondary)" }}>
                    {ab.width}×{ab.height} px · at ({ab.x}, {ab.y})
                  </div>
                </div>
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={`Remove artboard ${ab.name}`}
                  disabled={locked || ab.id.startsWith("group-")}
                  title={ab.id.startsWith("group-")?"Manage this group in Layers":"Remove frame"}
                  onClick={() => void run(() => onChangeArtboards(artboards.filter((x) => x.id !== ab.id)))}
                >
                  <Trash size={14} aria-hidden="true" />
                </button>
              </div>
            ))
          )}
        </div>
      </div>

      <div className="dialog-footer" style={{ justifyContent: "space-between" }}>
        <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
          <select
            className="select-input"
            aria-label="Artboard export format"
            disabled={locked}
            style={{ height: 30, fontSize: 12 }}
            value={exportFmt}
            onChange={(e) => setExportFmt(e.target.value as "png" | "jpeg" | "webp")}
          >
            <option value="png">PNG</option>
            <option value="jpeg">JPEG</option>
            <option value="webp">WebP</option>
          </select>
          <button
            type="button"
            className="btn btn-primary"
            disabled={locked || artboards.length === 0}
            onClick={() => void run(handleBatchExport)}
          >
            <Export size={14} aria-hidden="true" /> Batch Export All ({artboards.length})…
          </button>
        </div>
        <button type="button" className="btn btn-secondary" disabled={locked} onClick={onClose}>
          Done
        </button>
      </div>
    </dialog>
  );
};
