// @vitest-environment jsdom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { MovieTimelineDialog, type MovieProject } from "../components/MovieTimelineDialog";

it("shows live progress, cancels the current movie and re-enables export", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const dialog = HTMLDialogElement.prototype;
  const original = dialog.showModal;
  dialog.showModal = function () { this.open = true; };
  const container = document.createElement("div");
  const root = createRoot(container);
  const initial: MovieProject = {
    width: 64, height: 64, fps: 24,
    clips: [{kind: "video", path: "/clip.mp4", name: "clip", id: "a", duration: 2,
      start: 0, end: 2, volume: 1, offset: 0, fade: 0}],
  };
  const button = (label: string) => [...container.querySelectorAll("button")].find(b => b.textContent === label)!;
  let reject!: (err: Error) => void;
  const cancel = vi.fn(async () => reject(new Error("Movie canceled")));
  try {
    await act(async () => root.render(<MovieTimelineDialog initial={initial} onClose={vi.fn()}
      onSave={vi.fn()} onChoose={vi.fn()} onRender={(_, __, report) => {
        report(42, cancel);
        return new Promise<string>((_, fail) => { reject = fail; });
      }} />));
    await act(async () => button("Export MP4…").click());
    expect(container.querySelector("progress")?.value).toBe(42);
    expect(button("Export MP4…").disabled).toBe(true);
    await act(async () => button("Cancel render").click());
    expect(cancel).toHaveBeenCalledOnce();
    expect(container.textContent).toContain("Export canceled");
    expect(button("Export MP4…").disabled).toBe(false);
    expect(container.querySelector("progress")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    dialog.showModal = original;
    vi.unstubAllGlobals();
  }
});
