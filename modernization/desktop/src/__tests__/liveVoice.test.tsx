import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { BlendPreviewQueue, textHistoryAction } from "../utils/documentEdits";

// Capture the live refs while rendering the App handlers without a WebView.
// One SpeechRecognition instance stays running during the tab change.
const harness = vi.hoisted(() => ({ refs: [] as Array<{ current: unknown }>, invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", async (load) => ({
  ...await load<typeof import("@tauri-apps/api/core")>(), invoke: harness.invoke,
}));
vi.mock("react", async (load) => {
  const react = await load<typeof import("react")>();
  return { ...react, useRef(initial: unknown) {
    const ref = react.useRef(initial);
    harness.refs.push(ref);
    return ref;
  } };
});

afterEach(() => {
  harness.refs.length = 0;
  harness.invoke.mockReset();
  vi.unstubAllGlobals();
});

function microphone(node: ReactNode): (() => void) | undefined {
  if (Array.isArray(node)) return node.map(microphone).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; "aria-label"?: string; onClick?: () => void }>(node)) return;
  if (node.props["aria-label"]?.startsWith("Toggle Push-to-Talk")) return node.props.onClick;
  return microphone(node.props.children);
}

it("restores the live tab and runs both spoken history and edits on it", async () => {
  let start!: () => void;
  function CaptureApp() {
    start = microphone(App({}) as ReactNode)!;
    return null;
  }
  renderToStaticMarkup(<CaptureApp />);
  const a = { session: "worker", document: "A", incarnation: 1, layers: [] };
  const b = { ...a, document: "B", incarnation: 2 };
  const state = harness.refs.map((r) => r.current).find((s) =>
    s && typeof s === "object" && "doc" in s && "activeTarget" in s
  ) as { doc: typeof a };
  const queue = harness.refs.map((r) => r.current).find((s) => s instanceof BlendPreviewQueue)!;
  let recognition!: Speech;
  class Speech {
    continuous = false;
    onresult!: (event: object) => Promise<void>;
    start() { recognition = this; }
  }
  vi.stubGlobal("window", { SpeechRecognition: Speech, __TAURI_INTERNALS__: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  state.doc = a;
  start();
  expect(recognition.continuous).toBe(true);
  state.doc = b;
  harness.invoke.mockResolvedValue({ ok: true, data: { snapshot: b } });
  const final = (transcript: string) => ({ isFinal: true, 0: { transcript } });
  const results = [];
  for (const transcript of ["undo", "flatten"]) {
    queue.hover(b, { id: "layer-b", mode: "normal" }, "multiply");
    await queue.drain(async () => {});
    results.push(final(transcript));
    await recognition.onresult({ resultIndex: results.length - 1, results: [...results,
      { isFinal: false, 0: { transcript: "zoom" } }] });
    await recognition.onresult({ resultIndex: 0, results: [...results] });
  }
  expect(harness.invoke.mock.calls.every(([, args]) => args.expectedSession === b.session)).toBe(true);
  expect(harness.invoke.mock.calls.map(([, args]) => [args.document, args.incarnation, args.command])).toEqual([
    ["B", 2, "layer.setMode"], ["B", 2, "history.undo"],
    ["B", 2, "layer.setMode"], ["B", 2, "image.flatten"],
  ]);
  state.doc = a;
  harness.invoke.mockResolvedValue({ ok: true, data: { snapshot: a } });
  await recognition.onresult({ resultIndex: 2, results: [...results, final("undo 3 steps"), final("redo 2 steps")] });
  expect(harness.invoke.mock.calls.slice(4).map(([, args]) => args)).toEqual([
    expect.objectContaining({ command: "history.jump", document: "A", incarnation: 1, expectedSession: "worker",
      arguments: { direction: "undo", steps: 3 } }),
    expect.objectContaining({ command: "history.jump", document: "A", incarnation: 1, expectedSession: "worker",
      arguments: { direction: "redo", steps: 2 } }),
  ]);
});

it("parses counted history phrases and bounds the requested steps", () => {
  expect(textHistoryAction("undo", "voice")).toEqual({ kind: "undo" });
  expect(textHistoryAction("redo", "voice")).toEqual({ kind: "redo" });
  for (const [text, steps] of [["undo 3", 3], ["undo three times", 3], ["step back 4", 4],
    ["undo 999", 20]] as const) {
    expect(textHistoryAction(text, "voice")).toEqual({ kind: "jump", direction: "undo", steps });
  }
  expect(textHistoryAction("undo 0", "voice")).toBeUndefined();
  expect(textHistoryAction("undo zero", "palette")).toBeUndefined();
});

type Script = (script: string) => Promise<{ ok: boolean; summary: string }>;
function scriptHandler(node: ReactNode): Script | undefined {
  if (Array.isArray(node)) return node.map(scriptHandler).find(Boolean);
  if (!isValidElement<{ children?: ReactNode; onRunScriptLine?: Script }>(node)) return;
  return node.props.onRunScriptLine ?? scriptHandler(node.props.children);
}

it("keeps both Copilot clauses and the returned LUT layer on A after switching to B", async () => {
  let script!: Script;
  function CaptureApp() {
    script = scriptHandler(App({}) as ReactNode)!;
    return null;
  }
  renderToStaticMarkup(<CaptureApp />);
  vi.stubGlobal("window", { __TAURI_INTERNALS__: {} });
  vi.stubGlobal("requestAnimationFrame", vi.fn());
  const layer = (id: string) => ({ id, name: id, kind: "layer", children: [] });
  const a = { session: "W1", document: "A", incarnation: 1, revision: 1, layers: [layer("original")] };
  const state = harness.refs.map((r) => r.current).find((s) =>
    s && typeof s === "object" && "doc" in s && "activeTarget" in s
  ) as { doc: typeof a; activeLayer: ReturnType<typeof layer> };
  state.doc = a;
  state.activeLayer = a.layers[0];
  let snapshot = a;
  harness.invoke.mockImplementation(async (_, args) => {
    state.doc = { ...a, document: "B", incarnation: 2, layers: [layer("other")] };
    state.activeLayer = state.doc.layers[0];
    const lut = args.command === "layer.applyLut";
    snapshot = { ...snapshot, revision: snapshot.revision + 1, layers: lut ? [layer("grade")] : snapshot.layers };
    return { ok: true, data: { snapshot, previewId: "p", layerId: lut ? "grade" : undefined } };
  });
  const result = await script("move 1 2; filter vintage; brighten; rename final");
  expect(result.ok, result.summary).toBe(true);
  expect(harness.invoke.mock.calls.map(([, a]) =>
    [a.command, a.expectedSession, a.document, a.incarnation, a.arguments.layerId])).toEqual([
    ["layer.translate", "W1", "A", 1, "original"],
    ["layer.applyLut", "W1", "A", 1, "original"],
    ["filter.previewBegin", "W1", "A", 1, "grade"],
    ["filter.commitLive", "W1", "A", 1, undefined],
    ["layer.rename", "W1", "A", 1, "grade"],
  ]);
});
