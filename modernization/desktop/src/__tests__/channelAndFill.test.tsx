// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ChannelBlendDialog } from "../components/ChannelBlendDialog";
import { FillLayerDialog, type FillConfig } from "../components/FillLayerDialog";
import { LayerComps } from "../components/LayerComps";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const choose = async (id: string, value: string) => {
  const input = host.querySelector<HTMLSelectElement>("#" + id)!;
  await act(async () => {
    input.value = value;
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};
const submit = () => act(async () => host.querySelector<HTMLButtonElement>('[type="submit"]')!.click());
const docs = [
  { document: "doc-1", incarnation: 2, revision: 8, name: "Main", layers: [{ id: "l1", name: "Logo", hasMask: true }] },
  { document: "doc-2", incarnation: 1, revision: 3, name: "Sky", layers: [], alphaChannels: [{ id: "channel-4", name: "Clouds", locked: false }] },
];

it("binds each calculation source to the chosen document and resets stale layer IDs", async () => {
  const apply = vi.fn(async () => {});
  await act(async () => root.render(<ChannelBlendDialog mode="calculate" documents={docs} activeId="doc-1"
    canPaint targetMask={false} busy={false} onClose={vi.fn()} onApply={apply} />));
  await choose("cb-s2-layer", "l1");
  await choose("cb-s2-doc", "doc-2");
  await choose("cb-s2-channel", "channel-4");
  await choose("cb-target", "selection");
  await submit();
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({
    target: "selection", blend: "multiply",
    source: expect.objectContaining({document:"doc-1",revision:8,channel:"red"}),
    second: {document:"doc-2",incarnation:1,revision:3,layerId:"merged",channel:"channel-4",invert:false},
  }));
});

it("defaults Apply Image to an active mask and allows it on a locked fill layer", async () => {
  const apply = vi.fn(async () => {});
  await act(async () => root.render(<ChannelBlendDialog mode="apply" documents={docs} activeId="doc-1" layerId="l1"
    canPaint={false} targetMask busy={false} onClose={vi.fn()} onApply={apply} />));
  await submit();
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({target:"mask",layerId:"l1"}));
});

it("uses a selection as a mask only when creating a fill and keeps sorted gradient stops", async () => {
  const initial: FillConfig = {kind:"gradient",style:"linear",color:"#000000",color2:"#ffffff",pattern:"checker",
    angle:0,scale:100,stops:[{hex:"#ffffff",position:1},{hex:"#000000",position:0}]};
  const apply = vi.fn(async () => {});
  for (const editing of [false,true]) {
    await act(async () => root.render(<FillLayerDialog initial={initial} editing={editing} hasSelection
      busy={false} onClose={vi.fn()} onApply={apply} />));
    await submit();
    expect(apply).toHaveBeenLastCalledWith({...initial,stops:[...initial.stops!].reverse()}, !editing);
  }
});

it("applies the requested comp without recapturing it", async () => {
  const run = vi.fn(async () => {});
  const comp = {id:"v1",name:"Mobile",visibility:true,position:false,appearance:false};
  await act(async () => root.render(<LayerComps comps={[comp]} busy={false} onRun={run} />));
  await act(async () => host.querySelector<HTMLButtonElement>('[aria-label="Apply Mobile"]')!.click());
  expect(run).toHaveBeenCalledWith({action:"apply",compId:"v1"});
});
