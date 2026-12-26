import { useEffect, useRef, useState, type ReactNode } from "react";
import { open } from "@tauri-apps/plugin-dialog";
import { docCommand, readProjectionTile, type DocumentSnapshot, type FilterNode, type LayerNode } from "../protocol";
import { PathEditorDialog, type PathAnchor } from "./PathEditorDialog";

export function ToolDialog({title,children,close,busy=false,wide=false}:{
  title:string;children:ReactNode;close:()=>void;busy?:boolean;wide?:boolean;
}) {
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{ref.current?.showModal()},[]);
  return <dialog ref={ref} className="native-dialog production-tools" style={{width:wide?880:480,maxWidth:"94vw",maxHeight:"90vh"}}
    onCancel={e=>{e.preventDefault();if(!busy)close()}}>
    <div className="dialog-header"><h2 className="dialog-title">{title}</h2>
      <button className="btn btn-secondary" disabled={busy} onClick={close}>Close</button></div>
    <div className="dialog-body" style={{display:"grid",gap:12,overflowY:"auto"}}>{children}</div>
  </dialog>
}

const bound=(doc:DocumentSnapshot)=>({document:doc.document, incarnation:doc.incarnation,expectedSession:doc.session!,baseRevision:doc.revision});
type Common={doc:DocumentSnapshot;layer?:LayerNode;busy:boolean;close:()=>void;edit:(command:string,args:Record<string,unknown>)=>Promise<void>};
export function PathEdit({doc,pathId,edit,busy,close}:Common & {pathId:string}) {
  const [geometry,set]=useState<{points:PathAnchor[];closed:boolean;preview?:string}>();
  const [error,report]=useState("");
  useEffect(()=>{
    let alive=true;
    void (async()=>{
      const result=await docCommand<{points:PathAnchor[];closed:boolean}>("path.geometry",{...bound(doc),arguments:{pathId}});
      if(!result.ok||!result.data) throw new Error(result.error?.message||"Could not read path.");
      let preview:string|undefined;
      const scale=Math.min(1,1400/Math.max(doc.width,doc.height));
      if(scale>0.05) {
        const {meta,pixels}=await readProjectionTile({...bound(doc),x:0,y:0,width:Math.ceil(doc.width*scale),height:Math.ceil(doc.height*scale),scale});
        const c=document.createElement("canvas"); c.width=meta.width;c.height=meta.height;
        c.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels),meta.width,meta.height),0,0);
        preview=c.toDataURL();
      }
      if(alive)set({...result.data,preview});
    })().catch(e=>{if(alive)report(String(e))});
    return ()=>{alive=false};
  },[doc,pathId]);
  return geometry?<PathEditorDialog {...geometry} name={doc.paths?.find(p=>p.id===pathId)?.name??"Path"} width={doc.width} height={doc.height}
    busy={busy} onClose={close} onApply={async(points,closed)=>{await edit("path.edit",{pathId,points,closed});close()}}/>:
    <ToolDialog close={close} title="Edit path">{error||"Loading contour…"}</ToolDialog>
}

type Stack={name:string;filters:FilterNode[]};
const key="nc.filter-stacks.v1";
function readStacks():Stack[]{
  try {const list=JSON.parse(localStorage.getItem(key)||"[]");
    return Array.isArray(list)?list.filter(s=>typeof s?.name==="string"&&Array.isArray(s.filters)):[]}
  catch{return []}
}
export function FilterStacks({doc,layer,edit,busy,close}:Common) {
  const [from,chooseSource]=useState("");
  const [copyMask,setCopyMask]=useState(false);
  const flatten=(items:LayerNode[]):LayerNode[]=>items.flatMap(n=>[n,...flatten(n.children??[])]);
  const sources=flatten(doc.layers).filter(l=>l.id!==layer?.id&&!l.adjustment&&l.filters.length>0&&l.filters.length<=32);
  const source=sources.find(l=>l.id===from);
  const withMask=!!source?.hasFilterMask&&copyMask&&layer?.kind!=="group";
  const [stacks,set]=useState(readStacks);
  const [selected,pick]=useState(0);
  const [name,rename]=useState("");
  const [error,report]=useState("");
  const preset=stacks[selected];
  function save(next:Stack[],index:number){
    try {localStorage.setItem(key,JSON.stringify(next));set(next);pick(index);rename("");report("")}
    catch{report("Unable to save filter stacks on this device.")}
  }
  const unique=name.trim()&&!stacks.some(s=>s.name===name.trim());
  return <ToolDialog close={close} busy={busy} title="Filter stacks">
    {!!sources.length&&<fieldset style={{display:"grid",gap:8}}>
      <legend>Copy from another layer</legend>
      <select aria-label="Filter source" className="text-input" value={from} onChange={e=>{chooseSource(e.target.value);setCopyMask(false)}}>
        <option value="">Choose a layer…</option>
        {sources.map(l=><option key={l.id} value={l.id}>{l.name} · {l.filters.length} filters</option>)}
      </select>
      {source?.hasFilterMask&&layer?.kind!=="group"&&<label><input type="checkbox" checked={copyMask} onChange={e=>setCopyMask(e.target.checked)}/>
        {layer?.hasFilterMask?"Replace the current filter mask":"Include the filter mask"} · scales to this layer</label>}
      <button className="btn btn-primary" disabled={!source||busy||!layer||!!layer.adjustment}
        onClick={()=>void edit("filter.applyStack",{layerId:layer?.id,filters:source?.filters,...(withMask?{maskFromLayer:source?.id}:{})}).then(close).catch(e=>report(String(e)))}>
        Add filters to {layer?.name}</button>
    </fieldset>}
    <label>Save the {layer?.filters.length??0} filters on {layer?.name} as
      <input className="text-input" value={name} placeholder="Preset name" onChange={e=>rename(e.target.value)} maxLength={100}/></label>
    <div><button className="btn btn-secondary" disabled={busy||!unique||!layer?.filters.length||layer.filters.length>32||!!layer.adjustment}
      onClick={()=>save([{name:name.trim(),filters:layer!.filters},...stacks],0)}>Save stack</button>
      <button className="btn btn-secondary" disabled={!preset||busy||!unique} onClick={()=>save(stacks.map((s,i)=>i===selected?{...s,name:name.trim()}:s),selected)}>Rename selected</button></div>
    {preset?<><select aria-label="Saved stacks" className="text-input" value={selected} onChange={e=>pick(+e.target.value)}>
      {stacks.map((s,i)=><option key={s.name} value={i}>{s.name}</option>)}</select>
      <ol>{preset.filters.map((f,i)=><li key={i}>{f.name} · {Math.round(100*(f.opacity??1))}% · {f.blendMode??"replace"}{!f.visible?" · hidden":""}</li>)}</ol>
      <div><button className="btn btn-secondary" disabled={busy} onClick={()=>save(stacks.filter(s=>s!==preset),0)}>Delete preset</button>
      <button className="btn btn-primary" disabled={busy||!layer||!!layer.adjustment} onClick={()=>void edit("filter.applyStack",{layerId:layer?.id,filters:preset.filters}).then(close).catch(e=>report(String(e)))}>Add to layer</button></div></>:<p>Save up to 32 live filters per preset. Presets are available across documents on this Mac.</p>}
    {error&&<p role="alert">{error}</p>}
  </ToolDialog>
}

export function ExportComps({doc,close}:Common) {
  const comps=doc.layerComps??[];
  const [ids,set]=useState(()=>comps.map(c=>c.id));
  const [format,choose]=useState("png");
  const [busy,lock]=useState(false);
  const [status,tell]=useState("");
  async function run(){
    lock(true);
    const done:string[]=[];
    try{
      const folder=await open({directory:true,multiple:false,title:"Export selected Layer Comps"});
      if(typeof folder!=="string")return;
      for(const [index,comp] of comps.entries()){
        if(!ids.includes(comp.id))continue;
        const name=String(index+1).padStart(2,"0")+"-"+comp.name.replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,50)+"."+(format==="jpeg"?"jpg":format);
        tell("Exporting "+name);
        const env=await docCommand("document.exportComp",{...bound(doc),arguments:{compId:comp.id,destPath:folder+"/"+name,format}});
        if(!env.ok)throw new Error(name+" — "+env.error?.message);
        done.push(comp.id);
      }
      tell("Exported "+done.length+" files to "+folder);
    }catch(e){tell("Exported "+done.length+" files. "+String(e))}
    finally{set(ids.filter(id=>!done.includes(id)));lock(false)}
  }
  return <ToolDialog title="Export Layer Comps" busy={busy} close={close}>
    {comps.map(c=><label key={c.id}><input type="checkbox" disabled={busy} checked={ids.includes(c.id)}
      onChange={e=>set(e.target.checked?[...ids,c.id]:ids.filter(id=>id!==c.id))}/> {c.name}</label>)}
    <select aria-label="File format" className="text-input" value={format} disabled={busy} onChange={e=>choose(e.target.value)}>
      {["png","jpeg","webp","tiff"].map(f=><option key={f} value={f}>{f.toUpperCase()}</option>)}</select>
    <p className="meta-dim">Each comp gets a numbered file. Export stops if a file already exists.</p>
    <button className="btn btn-primary" disabled={!ids.length||busy} onClick={()=>void run()}>Export {ids.length} to folder…</button>
    <output>{status}</output>
  </ToolDialog>
}
