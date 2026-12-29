// @vitest-environment jsdom
import { act, useReducer, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, onTestFinished, vi } from "vitest";
import * as protocol from "../protocol";
import { StudioDialogHost } from "../StudioDialogHost";
import { closedDialogs, updateDialogs } from "../studioDialogs";

type HostProps = Parameters<typeof StudioDialogHost>[0];

// Render the real siblings. Mounting AgentHubDialog alone misses key collisions
// with other document-scoped dialogs, even when those dialogs are closed.
function Editor({ revision, autoStart, port }: { revision: number; autoStart?: boolean; port?: number }) {
  const [prefs, updatePrefs] = useState({ ...protocol.DEFAULT_PREFS, autoStartAgentMcp: autoStart, agentMcpPort: port });
  const [dialogs, setDialogs] = useReducer(updateDialogs, closedDialogs);
  const workspace = {
    ...dialogs, setDialogs, agentHubTab: "mcp",
    proceduralStudioOpen: false, channelsStudioOpen: false, layerStylesTargetId: null,
    colorStudioOpen: false, lutRangeOpen: false,
    doc: {
      session: "worker", document: "doc", incarnation: 1, revision, name: "Untitled",
      precision: "u8-non-linear", width: 128, height: 128, layers: [], warnings: [],
    },
    toolSettings: {}, prefs, updatePrefs, assistConfig: { enabled: false }, bugReportSeed: {},
    selectedIds: [], tabs: [], recordedSteps: [], recipes: [], quickKeys: [],
    assistJobs: [], mcpServers: [], mcpJobs: [],
  } as unknown as HostProps["workspace"];
  const commands = { shortcutCommands: [], everyday: {}, destinations: [] } as unknown as HostProps["commands"];
  return (
    <>
      <button id="open-hub" onClick={() => setDialogs({ agentHubOpen: true })}>Agent Hub</button>
      <StudioDialogHost workspace={workspace} commands={commands} />
    </>
  );
}

const stopped = { running: false, port: 47321, endpoint: "http://127.0.0.1:47321/mcp", authToken: "", requestCount: 0, skillCount: 0 };
const listening = { ...stopped, running: true };

function setup() {
  const start = vi.spyOn(protocol, "agentServerStart").mockResolvedValue(listening);
  const status = vi.spyOn(protocol, "agentServerStatus").mockResolvedValue(stopped);
  vi.spyOn(protocol, "agentListSkills").mockResolvedValue([]);
  vi.spyOn(protocol, "agentListProvenance").mockResolvedValue([]);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const prototype = HTMLDialogElement.prototype;
  const show = Object.getOwnPropertyDescriptor(prototype, "showModal");
  const close = Object.getOwnPropertyDescriptor(prototype, "close");
  if (!show) prototype.showModal = function () { this.open = true; };
  if (!close) prototype.close = function () { this.open = false; };
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  onTestFinished(async () => {
    await act(async () => root.unmount());
    host.remove();
    if (!show) Reflect.deleteProperty(prototype, "showModal");
    if (!close) Reflect.deleteProperty(prototype, "close");
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });
  const click = (selector: string) => act(async () => host.querySelector<HTMLButtonElement>(selector)!.click());
  return { host, root, start, status, click };
}

it.each(["Close", "X", "Escape"])("dismisses the Agent Hub with %s after a workspace refresh", async (method) => {
  const { host, root, click } = setup();

  await act(async () => root.render(<Editor revision={1} />));
  await click("#open-hub");
  const selector = 'dialog[aria-labelledby="agent-hub-title"]';
  const hub = host.querySelector<HTMLDialogElement>(selector)!;
  expect(hub.open).toBe(true);

  await act(async () => root.render(<Editor revision={2} />));
  expect(host.querySelectorAll(selector)).toHaveLength(1);
  expect(host.querySelector(selector)).toBe(hub);
  await act(async () => {
    if (method === "Escape") {
      hub.dispatchEvent(new Event("cancel", { cancelable: true }));
    } else {
      const button = method === "X" ? '[aria-label="Close Agent Hub"]' : ".dialog-footer button";
      hub.querySelector<HTMLButtonElement>(button)!.click();
    }
  });
  expect(hub.open).toBe(false);
  expect(host.querySelector(selector)).toBeNull();
});

it("shows a failed auto-start when the Hub opens later and can retry without losing the preference", async () => {
  const { host, root, start, click } = setup();
  start.mockRejectedValueOnce({ portInUse: 47321 });
  await act(async () => root.render(<Editor revision={1} autoStart />));
  expect(start).toHaveBeenCalledTimes(1);
  await click("#open-hub");
  const hub = host.querySelector("dialog[open]")!;
  expect(hub.querySelector(".agent-status-pill")?.textContent).toBe("PORT IN USE");
  expect(hub.querySelector('[role="alert"]')?.textContent).toContain("47321");
  expect(hub.textContent).not.toContain("Synced Live");
  expect(hub.textContent).not.toContain("Install Claude Desktop");
  expect(hub.querySelector<HTMLInputElement>('input[type="checkbox"]')?.checked).toBe(true);
  await click("dialog[open] .enhance-card button.btn-primary");
  expect(start).toHaveBeenCalledTimes(2);
  expect(start).toHaveBeenLastCalledWith(47321);
  expect(hub.textContent).toContain("Stop Server");
  expect(hub.textContent).not.toContain("PORT IN USE");
  expect(hub.querySelector('[role="alert"]')).toBeNull();
});

it("keeps a late stopped response from overriding a successful start when enabling auto-start", async () => {
  const { host, root, start, status, click } = setup();
  let resolve!: (value: typeof stopped) => void;
  status.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await act(async () => root.render(<Editor revision={1} />));
  await click("#open-hub");
  await click('dialog[open] input[type="checkbox"]');
  await act(async () => resolve(stopped));
  expect(start).toHaveBeenCalledTimes(1);
  expect(host.querySelector(".agent-status-pill")?.textContent).toContain("LISTENING");
});

it("uses the chosen port and tracks an auto-start that finishes after the Hub opens", async () => {
  const { host, root, start, click } = setup();
  let resolve!: (value: typeof listening) => void;
  start.mockReturnValueOnce(new Promise(done => { resolve = done; }));
  await act(async () => root.render(<Editor revision={1} autoStart port={51782} />));
  await click("#open-hub");
  expect(start).toHaveBeenCalledWith(51782);
  expect(host.querySelector(".agent-status-pill")?.textContent).toContain("STARTING");
  expect(host.querySelector<HTMLButtonElement>("dialog[open] .enhance-card button")?.disabled).toBe(true);
  await act(async () => resolve({ ...listening, port: 51782, endpoint: "http://127.0.0.1:51782/mcp" }));
  expect(host.querySelector(".agent-status-pill")?.textContent).toContain("LISTENING");
  expect(host.querySelector<HTMLInputElement>('dialog[open] input.text-input')?.value).toBe("51782");
  expect(start).toHaveBeenCalledTimes(1);
});
