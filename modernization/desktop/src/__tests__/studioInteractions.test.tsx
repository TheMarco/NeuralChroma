import { isValidElement, type ComponentProps, type ReactNode } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { StudioSlider } from "../components/StudioSlider";
import { WelcomeStudio } from "../components/WelcomeStudio";
import { discardRecovery, type RecoveryEntry } from "../protocol";

// Exercise the actual JSX handlers and effect cleanup in Vitest's Node environment.
const hooks = vi.hoisted(() => ({
  cleanup: [] as Array<() => void>,
  confirmation: null as RecoveryEntry | null,
  invoke: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: hooks.invoke }));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return {
    ...react,
    useRef: (current: unknown) => ({ current }),
    useState: (initial: unknown) => [initial, vi.fn()],
    useEffect: (setup: () => () => void) => hooks.cleanup.push(setup()),
    default: {
      ...react,
      useState: () => [hooks.confirmation, (entry: RecoveryEntry | null) => { hooks.confirmation = entry; }],
    },
  };
});

afterEach(() => {
  hooks.cleanup.splice(0).forEach((dispose) => dispose());
  hooks.confirmation = null;
  vi.unstubAllGlobals();
});

type Control = {
  children?: ReactNode;
  className?: string;
  onClick?: () => void;
  onPointerDown?: (event: object) => void;
};
function controls(node: ReactNode): Control[] {
  if (Array.isArray(node)) return node.flatMap(controls);
  if (!isValidElement<Control>(node)) return [];
  return [node.props, ...controls(node.props.children)];
}

function visibleText(node: ReactNode): string {
  if (Array.isArray(node)) return node.map(visibleText).join("");
  if (isValidElement<Control>(node)) return visibleText(node.props.children);
  return typeof node === "string" ? node : "";
}

function welcomeTree(overrides: Partial<ComponentProps<typeof WelcomeStudio>>) {
  const noop = vi.fn();
  return WelcomeStudio({
    locale: "en", busy: false, fixtures: null, recentFiles: [], recoverable: [],
    onQuickCreate: noop, onOpenNewDialog: noop, onBrowseOpen: noop, onOpenPath: noop,
    onOpenRecovery: noop, onDiscardRecovery: noop, onOpenBatch: noop, onOpenMcpStudio: noop,
    mcpServerCount: 0, onOpenShortcuts: noop, onOpenManual: noop, onOpenAbout: noop,
    ...overrides,
  });
}

it("Welcome confirms only the displayed generation and sends its identity to discard", async () => {
  const original: RecoveryEntry = {
    docKey: "rec-1", displayName: "Photo", sourcePath: "/photo.xcf", revision: 4,
    width: 10, height: 12, savedAtMs: 20, generation: 1, checkpointPath: "/a.xcf", sha256: "first",
  };
  const replacement = { ...original, generation: 2, checkpointPath: "/b.xcf", sha256: "second" };
  const discard = vi.fn((entry: RecoveryEntry) => discardRecovery(entry.docKey, entry));
  const click = async (entry: RecoveryEntry) => {
    const tree = await welcomeTree({ recoverable: [entry], onDiscardRecovery: discard });
    controls(tree).find((c) => c.children === "Discard" || c.children === "Confirm Discard?")!.onClick!();
  };
  await click(original);
  await click(replacement);
  expect(discard).not.toHaveBeenCalled();
  await click(replacement);
  expect(discard).toHaveBeenCalledExactlyOnceWith(replacement);
  expect(hooks.invoke).toHaveBeenCalledExactlyOnceWith("recovery_discard", {
    docKey: original.docKey, expected: replacement,
  });
});

const layeredLabel = "Open F0 Layered Sample";
const protectedLabel = "Protected-Open Sample";

it.each([
  ["", ""],
  ["./modernization/fixtures/f0/f0.xcf", "./modernization/fixtures/f0/f0-missing-op.xcf"],
  ["C:f0.xcf", "\\f0-missing-op.xcf"],
])("Welcome hides Reference Workspaces for invalid paths %j and %j", async (f0Path, f0MissingOpPath) => {
  const tree = await welcomeTree({
    fixtures: { repoRoot: "", defaultSaveDir: "/out", f0Path, f0MissingOpPath },
  });
  const text = visibleText(tree);
  expect(text).not.toContain("Reference Workspaces");
  expect(text).not.toContain(layeredLabel);
  expect(text).not.toContain(protectedLabel);
});

it.each([
  ["/samples/f0.xcf", "", layeredLabel, protectedLabel],
  ["./f0.xcf", "C:\\samples\\f0-missing-op.xcf", protectedLabel, layeredLabel],
])("Welcome shows only the available sample for %j and %j", async (f0Path, f0MissingOpPath, shown, hidden) => {
  const tree = await welcomeTree({
    fixtures: { repoRoot: "/repo", defaultSaveDir: "/out", f0Path, f0MissingOpPath },
  });
  const text = visibleText(tree);
  expect(text).toContain("Reference Workspaces");
  expect(text).toContain(shown);
  expect(text).not.toContain(hidden);
});

it.each([
  ["/samples/f0.xcf", "/samples/f0-missing-op.xcf"],
  ["C:/samples/f0.xcf", "\\\\server\\share\\f0-missing-op.xcf"],
])("Welcome opens both sample paths unchanged (%s, %s)", async (f0Path, f0MissingOpPath) => {
  const onOpenPath = vi.fn();
  const tree = await welcomeTree({
    fixtures: { repoRoot: "/repo", defaultSaveDir: "/out", f0Path, f0MissingOpPath },
    onOpenPath,
  });
  expect(visibleText(tree)).toContain("Reference Workspaces");
  for (const label of [layeredLabel, protectedLabel]) {
    const button = controls(tree).find((c) => c.onClick && visibleText(c.children).includes(label));
    button!.onClick!();
  }
  expect(onOpenPath.mock.calls).toEqual([[f0Path], [f0MissingOpPath]]);
});

for (const control of ["label", "readout"]) {
  it.each(["pointercancel", "unmount", "pointerup", "lost buttons", "Escape"])(
    control + " scrub filters unrelated pointers and cleans up on %s", async (end) => {
      const events = new EventTarget();
      vi.stubGlobal("window", events);
      const onStart = vi.fn(), onChange = vi.fn(), onEnd = vi.fn(), onCancel = vi.fn();
      const tree = await StudioSlider({ label: "Opacity", min: 0, max: 100, value: 50,
        onStart, onChange, onEnd, onCancel });
      const target = { setPointerCapture: vi.fn(), releasePointerCapture: vi.fn() };
      controls(tree).find((c) => c.className?.includes("studio-slider-" + control))!.onPointerDown!({
        pointerId: 7, clientX: 10, button: 0, currentTarget: target, preventDefault: vi.fn(),
      });
      const send = (type: string, pointerId: number, clientX: number, buttons = 1) =>
        events.dispatchEvent(Object.assign(new Event(type), { pointerId, clientX, buttons }));
      send("pointermove", 8, 100);
      expect(onStart).not.toHaveBeenCalled();
      send("pointermove", 7, 14);
      send("pointercancel", 8, 150, 0);
      send("pointerup", 8, 100, 0);
      send("pointermove", 7, 32);
      expect(onStart).toHaveBeenCalledOnce();
      expect(onEnd).not.toHaveBeenCalled();
      expect(onCancel).not.toHaveBeenCalled();
      if (end === "unmount") hooks.cleanup.splice(0).forEach((dispose) => dispose());
      else if (end === "Escape") {
        const escape = () => Object.assign(new Event("keydown", { cancelable: true }), { key: "Escape" });
        expect(events.dispatchEvent(escape())).toBe(false);
        expect(events.dispatchEvent(escape())).toBe(true);
      } else send(end === "lost buttons" ? "pointermove" : end, 7, 150, 0);
      send("pointermove", 7, 50);
      send("pointerup", 7, 50, 0);
      expect(onChange).toHaveBeenCalledExactlyOnceWith(60);
      expect(target.releasePointerCapture).toHaveBeenCalledExactlyOnceWith(7);
      const cancelled = end === "pointercancel" || end === "unmount" || end === "Escape";
      expect(onEnd.mock.calls).toEqual(cancelled ? [] : [[60]]);
      expect(onCancel).toHaveBeenCalledTimes(cancelled ? 1 : 0);
    }
  );
}
