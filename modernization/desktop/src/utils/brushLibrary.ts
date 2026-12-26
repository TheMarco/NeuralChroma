import type { AbrBrushTip } from "../protocol";

export type BrushTransfer = {
  sizeMin: number; sizeMid: number; opacityMin: number; opacityMid: number;
  tiltAngle: boolean; tiltSize: boolean;
};

export type LibraryBrush = AbrBrushTip & {
  transfer?: BrushTransfer;
  id: string;
  pack: string;
  importedAt: number;
  position: number;
  pressureSize: boolean;
  pressureOpacity: boolean;
  opacity: number;
  diameter: number;
  hardness: number;
  sampled: boolean;
};

export function makeBrushPack(path: string, tips: AbrBrushTip[]): LibraryBrush[] {
  const pack = path.split(/[\\/]/).pop()?.replace(/\.abr$/i, "") || "Imported";
  const importedAt = Date.now();
  const packId = crypto.getRandomValues(new Uint32Array(4)).join("-");
  return tips.map((tip, position) => {
    if (tip.sampled !== false && !tip.mask) throw new Error("A sampled brush is missing its paint mask.");
    return {
      ...tip, id: packId + "-" + position, pack, importedAt, position,
      diameter: Math.min(1000, Math.max(1, Math.round(tip.diameter ?? Math.max(tip.width, tip.height)))),
      hardness: tip.hardness ?? 100, sampled: tip.sampled !== false,
      spacing: Math.max(0.02, Math.min(4, tip.spacing)),
      pressureSize: tip.pressureSize ?? false, pressureOpacity: tip.pressureOpacity ?? false,
      opacity: 1,
    };
  });
}

// Send only paint parameters. Thumbnails, filenames and library identifiers
// stay in the editor, and the mask travels once per stroke, never per point.
export function paintPreset(tip: LibraryBrush) {
  return {
    sampled: tip.sampled,
    ...(tip.transfer ? { transfer: tip.transfer } : {}),
    ...(tip.sampled&&tip.texture?{texture:tip.texture}:{}),
    ...(tip.sampled ? { mask: tip.mask, width: tip.width, height: tip.height } : {}),
    spacing: tip.spacing, angle: tip.angle ?? 0, roundness: tip.roundness ?? 100,
    scatter: tip.scatter ?? 0, sizeJitter: tip.sizeJitter ?? 0,
    opacityJitter: tip.opacityJitter ?? 0, pressureSize: tip.pressureSize,
  };
}

// Persist the mask itself. Brushes remain usable after the original file moves.
function openLibrary(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open("neuralchroma-brush-library", 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore("tips", { keyPath: "id" });
      request.result.createObjectStore("settings");
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function libraryTransaction<T>(mode: IDBTransactionMode, work: (tx: IDBTransaction) => () => T): Promise<T> {
  const db = await openLibrary();
  try {
    return await new Promise<T>((resolve, reject) => {
      const tx = db.transaction(["tips", "settings"], mode);
      tx.onabort = () => reject(tx.error ?? new Error("Could not save brush library."));
      try {
        const result = work(tx);
        tx.oncomplete = () => resolve(result());
      } catch (error) {
        tx.abort();
        reject(error);
      }
    });
  } finally {
    db.close();
  }
}

export function loadBrushLibrary() {
  return libraryTransaction("readonly", (tx) => {
    const all = tx.objectStore("tips").getAll();
    const active = tx.objectStore("settings").get("selected");
    return () => ({
      brushes: (all.result as LibraryBrush[]).sort((a, b) => b.importedAt - a.importedAt || a.position - b.position),
      activeId: active.result as string | undefined,
    });
  });
}

export function updateBrushLibrary(change: { put?: LibraryBrush[]; remove?: string; activeId?: string | null }) {
  return libraryTransaction("readwrite", (tx) => {
    const tips = tx.objectStore("tips");
    for (const tip of change.put ?? []) tips.put(tip);
    if (change.remove) tips.delete(change.remove);
    if (change.activeId !== undefined) tx.objectStore("settings").put(change.activeId, "selected");
    return () => undefined;
  });
}
