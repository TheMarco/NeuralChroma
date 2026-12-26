export type PaletteKey = "studio" | "cinema" | "portrait" | "ui" | "saved";

export const PALETTE_LIBRARIES: Record<Exclude<PaletteKey, "saved">, { label: string; colors: string[] }> = {
  studio: {
    label: "Studio",
    colors: [
      "#ffffff", "#e2e6ee", "#9aa3b2", "#525b6b", "#20242c", "#0a0c10",
      "#5ea3ff", "#2a71e8", "#34d399", "#f5c249", "#f06449", "#c084fc",
    ],
  },
  cinema: {
    label: "Cinema",
    colors: [
      "#0d1b2a", "#1b3a4b", "#2b6e78", "#5ec2c6", "#f4a261", "#e76f51",
      "#24172b", "#6b2d5c", "#c84b6b", "#f6bd60", "#d4a373", "#faedcd",
    ],
  },
  portrait: {
    label: "Portrait",
    colors: [
      "#fde2d1", "#f4ccb0", "#e6b38f", "#d79b73", "#c38259", "#a96842",
      "#8e5031", "#733c23", "#582b18", "#3f1d10", "#d97b73", "#a84a53",
    ],
  },
  ui: {
    label: "UI Pro",
    colors: [
      "#3b82f6", "#6366f1", "#8b5cf6", "#ec4899", "#f43f5e", "#f97316",
      "#f59e0b", "#eab308", "#22c55e", "#10b981", "#06b6d4", "#0ea5e9",
    ],
  },
};

export const SAVED_STORAGE_KEY = "neuralchroma-saved-swatches-v1";

export function loadSavedSwatches(): string[] {
  try {
    const raw = localStorage.getItem(SAVED_STORAGE_KEY);
    if (!raw) return ["#5ea3ff", "#ff8b4c", "#34d399", "#c084fc"];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string") : [];
  } catch {
    return ["#5ea3ff", "#ff8b4c", "#34d399", "#c084fc"];
  }
}
