// @vitest-environment jsdom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ContentScaleDialog } from "../components/ContentScaleDialog";
import { HistorySnapshots } from "../components/HistorySnapshots";
import type { DocumentSnapshot, LayerNode } from "../protocol";

let host: HTMLDivElement;
let root: Root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});
const click = async (name: string) => {
  await act(async () => Array.from(host.querySelectorAll("button")).find(b => b.textContent === name)!.click());
};

it("captures a uniquely named state and requires confirmation before deleting the selected source", async () => {
  const manage = vi.fn(async () => {});
  const snapshots = [{id: "s1", name: "Snapshot 2", revision: 3}];
  await act(async () => root.render(<HistorySnapshots snapshots={snapshots} sourceId="s1" canPaint={false}
    busy={false} onManage={manage} onChoose={vi.fn()} onBrush={vi.fn()} onRestore={vi.fn()} onOpenCopy={vi.fn()} />));
  await click("Save");
  expect(manage).toHaveBeenCalledWith("create", undefined, "Snapshot 3");
  await click("Delete");
  expect(manage).toHaveBeenCalledTimes(1);
  await click("Yes, delete");
  expect(manage).toHaveBeenLastCalledWith("delete", "s1", undefined);
});

it("defaults to protecting a selection, and forwards the saved channel ID and canvas choice", async () => {
  const apply = vi.fn(async () => {});
  const layer = {id:"l1", name:"Photo", width:200, height:100, offsetX:0, offsetY:0} as LayerNode;
  const doc = {width:200,height:100,layers:[layer],selection:{empty:false},
    alphaChannels:[{id:"channel-2",name:"Subject"}]} as DocumentSnapshot;
  await act(async () => root.render(<ContentScaleDialog doc={doc} layer={layer} busy={false} onClose={vi.fn()} onApply={apply} />));
  const select = host.querySelector("select")!;
  expect(select.value).toBe("selection");
  const width = host.querySelector<HTMLInputElement>("#scale-width")!;
  await act(async () => {
    select.value = "channel-2";
    select.dispatchEvent(new Event("change", {bubbles:true}));
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(width,"160");
    width.dispatchEvent(new Event("input", {bubbles:true}));
  });
  await click("Scale");
  expect(apply).toHaveBeenCalledWith({width:160,height:100,protection:"channel-2",resizeCanvas:true});
});
