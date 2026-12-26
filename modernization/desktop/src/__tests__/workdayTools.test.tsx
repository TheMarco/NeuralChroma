// @vitest-environment jsdom
import {act} from "react";
import {createRoot} from "react-dom/client";
import {expect,it,vi} from "vitest";
import {parseEdits, filtersFor} from "../utils/localEdits";
import {layoutPrefs, validLayout, type Layout} from "../components/SavedLayouts";
import {linkedAssets,LocalVersions} from "../components/ProjectTools";
import {SelectAndMaskDialog} from "../components/SelectAndMaskDialog";
import type {LayerNode, WorkspacePrefs} from "../protocol";
import {invoke} from "@tauri-apps/api/core";
vi.mock("@tauri-apps/api/core",()=>({invoke:vi.fn()}));

it("turns supported phrases into a top-first editable filter stack and refuses partial instructions",()=>{
  const plan=parseEdits("Brighten 0.4 EV and warm up 25%");
  expect(plan.map(s=>s.kind)).toEqual(["exposure","temperature"]);
  expect(filtersFor(plan)).toEqual([
    {operation:"gegl:color-temperature", properties:{originalTemperature:6500,intendedTemperature:7375}},
    {operation:"gegl:exposure",properties:{exposure:0.4}}
  ]);
  expect(parseEdits("Black and white, more contrast 15%").map(s=>s.value)).toEqual([-100,15]);
  expect(parseEdits("Lift shadows 20%, reduce highlights 15%, then sharpen 45%").map(s=>s.value)).toEqual([20,-15,45]);
  expect(parseEdits("blur 3 px")).toEqual([{kind:"blur",value:3}]);
  expect(()=>parseEdits("brighten, then erase faces")).toThrow();
  expect(()=>parseEdits("brighten 30 EV")).toThrow();
  expect(()=>parseEdits("blur 12%")).toThrow();
});

it("stores only layout settings and rejects an impossible restored inspector",()=>{
  const settings=layoutPrefs({inspectorWidth:330,propertiesSplitPct:52,showLayerBoundary:true,recentFiles:[{path:"a.xcf"}]} as WorkspacePrefs);
  expect(settings).not.toHaveProperty("recentFiles");
  const layout:Layout&{name:string}={settings,name:"Photo",bottom:"layers",tool:"brush",telemetry:false,panel:{toolDock:true,toolHud:true,inspector:true,zoomPill:false}};
  expect(validLayout(layout)).toBe(true);
  expect(validLayout({...layout,settings:{...settings,inspectorWidth:9000}})).toBeFalsy();
});

it("groups shared object instances but retains the separate linked artwork in a group",()=>{
  const a={id:"a",smartObject:{id:"one",linkedFile:"/a.xcf"}};
  const tree=[{children:[a,{...a,id:"b"},{id:"c",link:{path:"/c.png"}}]}] as unknown as LayerNode[];
  expect(linkedAssets(tree).map(v=>v.path)).toEqual(["/a.xcf","/c.png"]);
});

async function fixture(run:(root:ReturnType<typeof createRoot>,div:HTMLDivElement)=>Promise<void>){
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
  const div=document.createElement("div");
  document.body.appendChild(div);
  const root=createRoot(div);
  const prior=HTMLDialogElement.prototype.showModal;
  HTMLDialogElement.prototype.showModal=vi.fn();
  try {await run(root,div);}
  finally{await act(async()=>root.unmount());div.remove();HTMLDialogElement.prototype.showModal=prior;vi.restoreAllMocks();vi.unstubAllGlobals();vi.useRealTimers();}
}

it("can reopen a version without another document open",()=>fixture(async(root,div)=>{
  const restore=vi.fn().mockResolvedValue(true);
  vi.mocked(invoke).mockResolvedValueOnce([{name:"Draft",path:"/v/Artwork.xcf",label:"Blue",created:1,revision:18,bytes:2048,source:"/m.xcf"}]);
  await act(async()=>root.render(<LocalVersions busy={false} close={vi.fn()} restore={restore}/>));
  const btn=Array.from(div.querySelectorAll("button")).find(b=>b.textContent==="Open copy");
  expect(btn).toBeTruthy();
  await act(async()=>btn!.click());
  expect(restore).toHaveBeenCalledWith("/v/Artwork.xcf","Blue");
}));

it("previews the real selection and discards the old revision when the target changes",()=>fixture(async(root,div)=>{
  vi.useFakeTimers();
  vi.spyOn(HTMLCanvasElement.prototype,"getContext").mockReturnValue(null);
  const apply=vi.fn().mockResolvedValue(undefined);
  const render=(rev:number)=><SelectAndMaskDialog open layer={{id:"l0"} as LayerNode} workerSession="S" documentId="D" incarnation={1}
    docRevision={rev} busy={false} deep={true} hasSelection onLiftSubject={vi.fn()} onSelectSky={vi.fn()} onClose={vi.fn()} onApplyRefinedMask={apply}/>;
  vi.mocked(invoke).mockClear().mockResolvedValue({png:"AAAA"});
  await act(async()=>root.render(render(1)));
  await act(async()=>root.render(render(2)));
  await act(async()=>vi.advanceTimersByTimeAsync(240));
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("local_refine_mask",expect.objectContaining({expectedRevision:2,selection:true,preview:true,decontaminate:0}));
  const create=Array.from(div.querySelectorAll("button")).find(b=>b.textContent==="Create masked layer");
  await act(async()=>create!.click());
  expect(apply).toHaveBeenCalledWith(expect.objectContaining({selection:true,asCopy:true,decontaminate:0}));
}));
