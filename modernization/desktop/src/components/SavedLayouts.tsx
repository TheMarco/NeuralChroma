import {useState} from "react";
import type {PanelVisibility} from "./WorkspacePopover";
import type {WorkspacePrefs} from "../protocol";
import type {ActiveTool} from "../canvas/TileCanvasController";
import {isGuidedTool} from "../canvas/selectionGuide";

type LayoutPrefs=Pick<WorkspacePrefs,"density"|"layoutLocked"|"autoExpandLayer"|"inspectorWidth"|"propertiesSplitPct"|"showLayerBoundary"|"workspacePreset">;
export interface Layout {panel:PanelVisibility; settings:LayoutPrefs; tool:ActiveTool; bottom:"layers"|"paths"|"comps"|"history"; telemetry:boolean}
type Profile=Layout & {name:string};
const store="nc.savedLayouts.v1";
const tools="move shape rect-select ellipse-select lasso poly-lasso wand crop brush eraser pencil clone heal dodge burn smudge bucket gradient pen eyedropper text hand zoom".split(" ");
export function validLayout(v:Profile){
  const p=v?.settings;
  return typeof v?.name==="string" && v.name.trim() && v.name.length<=42 && p &&
    typeof v.tool==="string" && (tools.includes(v.tool)||isGuidedTool(v.tool)) &&
    ["layers","paths","comps","history"].includes(v.bottom) && typeof v.telemetry==="boolean" &&
    [v.panel?.toolDock,v.panel?.inspector,v.panel?.toolHud,v.panel?.zoomPill,p.showLayerBoundary].every(x=>typeof x==="boolean") &&
    [p.layoutLocked,p.autoExpandLayer].every(x=>x==null||typeof x==="boolean") &&
    Number.isFinite(p.inspectorWidth) && p.inspectorWidth>=220 && p.inspectorWidth<=640 &&
    Number.isFinite(p.propertiesSplitPct) && p.propertiesSplitPct>=0 && p.propertiesSplitPct<=100 &&
    ["comfortable","compact"].includes(p.density??"comfortable") &&
    ["essentials","advanced","photography","illustration","design","retouching"].includes(p.workspacePreset??"essentials");
}

export function layoutPrefs(p:WorkspacePrefs|LayoutPrefs):LayoutPrefs {
  // Only layout settings can be restored. Never capture recent files or service preferences.
  const {density,layoutLocked,autoExpandLayer,inspectorWidth,propertiesSplitPct,showLayerBoundary,workspacePreset}=p;
  return {density,layoutLocked,autoExpandLayer,inspectorWidth,propertiesSplitPct,showLayerBoundary,workspacePreset};
}
function read():Profile[]{
  try {
    const data:unknown=JSON.parse(localStorage.getItem(store)||"[]");
    return Array.isArray(data)?data.filter(validLayout).slice(0,20):[];
  }catch{return [];}
}
export function SavedLayouts({layout,apply}:{layout:Layout;apply:(layout:Layout)=>void}){
  const [items,set]=useState(read);
  const [name,type]=useState("");
  const [error,tell]=useState("");
  const [confirm,ask]=useState("");
  function save(next:Profile[]){
    try {localStorage.setItem(store,JSON.stringify(next));set(next);type("");tell("");ask("");}
    catch{tell("Workspace storage is unavailable.");}
  }
  const used=items.some(v=>v.name.toLowerCase()===name.trim().toLowerCase());
  return <details className="nc-save-layout">
    <summary>My workspaces · {items.length}</summary>
    <p className="meta-dim">Save the active tool, panels, split, density and layout preferences on this Mac.</p>
    <form className="nc-project-row" onSubmit={e=>{
      e.preventDefault();
      const profile={...layout,name:name.trim(),settings:layoutPrefs(layout.settings)};
      if(!used&&items.length<20&&validLayout(profile))save([...items,profile]);
    }}>
      <input className="text-input" aria-label="Workspace name" maxLength={42} placeholder="Workspace name" value={name} onChange={e=>type(e.target.value)}/>
      <button className="btn btn-primary" disabled={used||!name.trim()||items.length>=20}>Save</button>
    </form>
    {used&&<span role="status">Choose a new name.</span>}
    {items.map(v=><div className="nc-project-row" key={v.name}>
      <button className="btn btn-secondary" onClick={()=>apply(v)}>{v.name}</button>
      {confirm===v.name?<><button className="btn btn-secondary" onClick={()=>save(items.filter(x=>x!==v))}>Delete</button>
        <button className="btn btn-secondary" onClick={()=>ask("")}>Cancel</button></>:
        <button className="btn btn-secondary" onClick={()=>ask(v.name)}>Remove</button>}
    </div>)}
    {error&&<p role="alert">{error}</p>}
  </details>
}
