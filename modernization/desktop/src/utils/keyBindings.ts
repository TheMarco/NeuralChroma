import type { PaletteCommand } from "../components/CommandPalette";

export type KeyBindings = Record<string, string>;
export const keyBindingsStorage = "nc.shortcuts.v1";
const supported = /^⌥?⇧?⌘?[A-Z]$/;
const reserved = new Set(
  "Q D X ⇧W ⌘Q ⌘H ⌘M ⌘K ⌘W ⌘X ⌘C ⌘V ⌘A ⌘Z ⇧⌘Z ⌘Y ⌘L ⌘T ⌘U ⌥⌘C ⌥⌘G ⇧⌘G ⇧⌘J".split(" "),
);
export const isReserved = (key: string) => reserved.has(key) || key.endsWith("⌘K");
export function shortcutKey(
  event: Pick<KeyboardEvent, "code" | "key" | "ctrlKey" | "metaKey" | "shiftKey" | "altKey">,
) {
  const letter = /^Key[A-Z]$/.test(event.code) ? event.code.slice(3) : event.key.toUpperCase();
  if (!/^[A-Z]$/.test(letter)) return "";
  return (
    (event.altKey ? "⌥" : "") +
    (event.shiftKey ? "⇧" : "") +
    (event.metaKey || event.ctrlKey ? "⌘" : "") +
    letter
  );
}

export function readKeyBindings(): KeyBindings {
  try {
    const raw = JSON.parse(localStorage.getItem(keyBindingsStorage) ?? "{}");
    return Object.fromEntries(
      Object.entries<string>(raw).filter(
        ([id, key]) =>
          /^[\w.-]+$/.test(id) &&
          typeof key === "string" &&
          (key === "" || (supported.test(key) && !isReserved(key))),
      ),
    );
  } catch {
    return {};
  }
}
export function canRebind(command: PaletteCommand) {
  return (
    !command.id.startsWith("recent.") &&
    !command.id.startsWith("mcp.") &&
    (!command.shortcut || (supported.test(command.shortcut) && !isReserved(command.shortcut)))
  );
}
export function rebind(
  commands: PaletteCommand[],
  bindings: KeyBindings,
  command: PaletteCommand,
  key: string,
) {
  if (!canRebind(command) || (key && (!supported.test(key) || isReserved(key)))) return null;
  const conflict = key
    ? commands.find((c) => c.id !== command.id && (bindings[c.id] ?? c.shortcut) === key)
    : undefined;
  if (conflict && !canRebind(conflict)) return null;
  const next = { ...bindings };
  function assign(c: PaletteCommand, k: string) {
    if (k === (c.shortcut ?? "")) delete next[c.id];
    else next[c.id] = k;
  }
  if (conflict) assign(conflict, bindings[command.id] ?? command.shortcut ?? "");
  assign(command, key);
  return { next, conflict };
}

// Only intercept overrides and displaced defaults. Group cycling, modifiers
// and the original command handlers retain their normal behavior otherwise.
export function shortcutOverrides(commands: PaletteCommand[], bindings: KeyBindings) {
  const keys = new Map<string, PaletteCommand | null>();
  for (const command of commands) {
    if (canRebind(command) && Object.hasOwn(bindings, command.id) && command.shortcut)
      keys.set(command.shortcut, null);
  }
  for (const command of commands) {
    if (canRebind(command) && bindings[command.id]) keys.set(bindings[command.id], command);
  }
  return keys;
}
