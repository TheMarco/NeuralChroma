import { isValidElement, type ReactNode } from "react";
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

it("Welcome confirms only the displayed generation and sends its identity to discard", async () => {
  const original: RecoveryEntry = {
    docKey: "rec-1", displayName: "Photo", sourcePath: "/photo.xcf", revision: 4,
    width: 10, height: 12, savedAtMs: 20, generation: 1, checkpointPath: "/a.xcf", sha256: "first",
  };
  const replacement = { ...original, generation: 2, checkpointPath: "/b.xcf", sha256: "second" };
  const discard = vi.fn((entry: RecoveryEntry) => discardRecovery(entry.docKey, entry));
  const noop = vi.fn();
  const click = async (entry: RecoveryEntry) => {
    const tree = await WelcomeStudio({
      locale: "en", busy: false, fixtures: null, recentFiles: [], recoverable: [entry],
      onQuickCreate: noop, onOpenNewDialog: noop, onBrowseOpen: noop, onOpenPath: noop,
      onOpenRecovery: noop, onDiscardRecovery: discard, onOpenBatch: noop, onOpenMcpStudio: noop,
      mcpServerCount: 0, onOpenShortcuts: noop, onOpenManual: noop, onOpenAbout: noop,
    });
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
