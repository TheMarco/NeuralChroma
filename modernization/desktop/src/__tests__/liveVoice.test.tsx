import { isValidElement, type ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { App } from "../App";
import { BlendPreviewQueue } from "../utils/documentEdits";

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
  for (const transcript of ["undo", "flatten"]) {
    queue.hover(b, { id: "layer-b", mode: "normal" }, "multiply");
    await queue.drain(async () => {});
    await recognition.onresult({ results: [{ isFinal: true, 0: { transcript } }] });
  }
  expect(harness.invoke.mock.calls.every(([, args]) => args.expectedSession === b.session)).toBe(true);
  expect(harness.invoke.mock.calls.map(([, args]) => [args.document, args.incarnation, args.command])).toEqual([
    ["B", 2, "layer.setMode"], ["B", 2, "history.undo"],
    ["B", 2, "layer.setMode"], ["B", 2, "image.flatten"],
  ]);
});
