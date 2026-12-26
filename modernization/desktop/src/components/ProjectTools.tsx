import {useEffect, useMemo, useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {open} from "@tauri-apps/plugin-dialog";
import type {DocumentSnapshot, LayerNode} from "../protocol";
import {ToolDialog} from "./DesignTools";

type Saved = {name:string;label:string;path:string;created:number;revision:number;bytes:number;source:string};
type FileInfo = {path:string;bytes:number|null};
const libraryKey="nc.localArtwork.v1";
const types=["png","jpg","jpeg","webp","tif","tiff"];
const fileName=(s:string)=>s.split(/[/\\]/).pop() || s;
const size=(bytes:number)=>bytes<1048576?Math.ceil(bytes/1024)+" KB":(bytes/1048576).toFixed(1)+" MB";
function loadLibrary():string[] {
  try {
    const items:unknown=JSON.parse(localStorage.getItem(libraryKey)||"[]");
    return Array.isArray(items)?[...new Set(items.filter((v):v is string=>typeof v==="string"&&!!v))].slice(0,256):[];
  } catch {return [];}
}
export function linkedAssets(layers:LayerNode[]) {
  const found=new Map<string,{layer:LayerNode;path:string}>();
  function visit(nodes:LayerNode[]) {
    for (const layer of nodes) {
      const path=layer.smartObject?.linkedFile||layer.link?.path;
      if(path)found.set(layer.smartObject?"so:"+layer.smartObject.id:"layer:"+layer.id,{layer,path});
      visit(layer.children||[]);
    }
  }
  visit(layers);
  return [...found.values()];
}
function writeCopy(doc:DocumentSnapshot,label:string,folder?:string,assets:string[]=[]){
  return invoke<{folder:string;collected:number;fonts:number}>("project_capture",{request:{
    document:doc.document,session:doc.session,incarnation:doc.incarnation,revision:doc.revision,
    label:label.trim(),folder,assets,
  }});
}

export function LocalVersions({doc,close,restore,busy}:{doc?:DocumentSnapshot|null;close:()=>void;
    restore:(path:string,label:string)=>Promise<boolean>;busy:boolean}) {
  const [label,setLabel]=useState("");
  const [items,update]=useState<Saved[]>([]);
  const [status,tell]=useState("");
  const [pending,wait]=useState(false);
  const [loading,load]=useState(true);
  const [scope,setScope]=useState(!!doc?.path);
  const [query,search]=useState("");
  const list=items.filter(item=>(!scope||item.source===doc?.path)&&
    (item.name+" "+item.label).toLowerCase().includes(query.trim().toLowerCase()));
  useEffect(()=>{
    let alive=true;
    invoke<Saved[]>("project_versions").then(v=>{if(alive)update(v)}).catch(e=>{if(alive)tell(String(e))}).finally(()=>{if(alive)load(false)});
    return ()=>{alive=false;};
  },[]);
  const locked=busy||pending||loading;
  async function create(){
    if(!doc||!label.trim()||locked)return;
    wait(true);
    try {
      await writeCopy(doc,label);
      update(await invoke<Saved[]>("project_versions"));
      tell("Saved “"+label.trim()+"” on this Mac."); setLabel("");search("");
    } catch(e){tell(String(e))}finally{wait(false)}
  }
  async function reopen(item:Saved){
    wait(true);
    try {if(await restore(item.path,item.label))close();else tell("Could not open that version. Check the file location.")}
    catch(e){tell(String(e))}finally{wait(false)}
  }
  return <ToolDialog title="Local versions" busy={locked} close={close}>
    <p className="meta-dim">Each version is a full XCF copy on this Mac. Open it as a separate unsaved tab. Named versions stay on disk independently of crash recovery.</p>
    {items.length>0&&<div className="meta-dim">{items.length} saved · {size(items.reduce((n,v)=>n+v.bytes,0))} total</div>}
    {doc&&<form className="nc-project-row" onSubmit={e=>{e.preventDefault();void create()}}>
      <input className="text-input" aria-label="Version name" disabled={locked} maxLength={100} value={label}
        placeholder="Name this version" onChange={e=>setLabel(e.target.value)}/>
      <button className="btn btn-primary" disabled={locked||!label.trim()}>Save version</button>
    </form>}
    <div className="nc-project-row">
      <input className="text-input" type="search" aria-label="Search versions" value={query} onChange={e=>search(e.target.value)} placeholder="Find a version"/>
      {!!doc?.path&&<label><input type="checkbox" checked={scope} onChange={e=>setScope(e.target.checked)}/> This project</label>}
    </div>
    <span role="status">{pending?"Working…":status}</span>
    {!loading && !list.length&&<p className="meta-dim">No versions in this view.</p>}
    {list.map(v=><div className="nc-project-row" key={v.path}>
      <div><strong>{v.label}</strong><div>{v.name}</div>
        <div className="meta-dim">{new Date(v.created).toLocaleString()} · {size(v.bytes)}</div>
        <details><summary>Storage location</summary><span className="nc-file-path">{v.path}</span></details>
      </div>
      <button className="btn btn-secondary" disabled={locked} onClick={()=>void reopen(v)}>Open copy</button>
    </div>)}
  </ToolDialog>
}

export function AssetLibrary({doc,busy,close,edit}:{doc:DocumentSnapshot;busy:boolean;close:()=>void;
    edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>}) {
  const [shelf,setShelf]=useState(loadLibrary);
  const [chosen,select]=useState<string[]>([]);
  const [status,tell]=useState("");
  const [query,filter]=useState("");
  const [pending,wait]=useState(false);
  const [info,show]=useState<FileInfo[]>([]);
  const [refresh,scan]=useState(0);
  const links=useMemo(()=>linkedAssets(doc.layers),[doc.layers]);
  const unique=useMemo(()=>Array.from(new Set(links.map(l=>l.path))),[links]);
  const active=chosen.filter(p=>unique.includes(p)&&typeof info.find(f=>f.path===p)?.bytes==="number");
  const locked=busy||pending;
  useEffect(()=>{
    let alive=true;
    const paths=Array.from(new Set([...unique,...shelf]));
    const inspect=async()=>{
      const out:FileInfo[]=[];
      for(let i=0;i<paths.length&&alive;i+=512)
        out.push(...await invoke<FileInfo[]>("project_assets",{paths:paths.slice(i,i+512)}));
      if(alive)show(out);
    };
    void inspect().catch(e=>{if(alive)tell(String(e))});
    return ()=>{alive=false;};
  },[unique,shelf,refresh]);
  function update(items:string[]){
    const next=[...new Set(items)];
    if(next.length>256)throw Error("Keep up to 256 artwork references in this library.");
    localStorage.setItem(libraryKey,JSON.stringify(next));setShelf(next);
  }
  async function act(fn:()=>Promise<void>){
    if(locked)return;
    wait(true);tell("");
    try{await fn()}catch(e){tell(String(e))}finally{wait(false)}
  }
  const location=(path:string)=>{
    const f=info.find(v=>v.path===path);
    return <div className="nc-file-path meta-dim">{!f?"Checking…":f.bytes===null?"Missing or inaccessible":size(f.bytes)} · {path}</div>;
  };
  const add=async()=>{
    const files=await open({multiple:true,title:"Add references to the library",filters:[{name:"Images",extensions:types}]});
    if(files)update([...shelf,...files]);
  };
  const relink=async(layer:LayerNode)=>{
    const object=layer.smartObject;
    const file=await open({multiple:false,title:"Relink "+layer.name,filters:[{name:"Artwork",extensions:object?[...types,"xcf"]:types}]});
    if(!file)return;
    if(object)await edit("smart.link",{objectId:object.id,version:object.version,path:file});
    else await edit("layer.repairLink",{layerId:layer.id,path:file});
    tell("Updated "+layer.name);
  };
  const pack=async()=>{
    const dir=await open({directory:true,multiple:false,title:"Choose a parent folder for a new project package"});
    if(!dir)return;
    const saved=await writeCopy(doc,"Project package",dir,active);
    tell("Saved "+saved.collected+" linked files and listed "+saved.fonts+" typefaces in "+saved.folder);
  };
  return <ToolDialog title="Asset library & project package" busy={locked} close={close} wide>
    <div className="nc-project-row"><strong>Project links · {links.length}</strong>
      <button className="btn btn-secondary" disabled={locked} onClick={()=>scan(v=>v+1)}>Check files</button></div>
    {links.map(({layer,path})=><div key={layer.id} className="nc-project-row">
      <div><strong>{layer.name}</strong> · {layer.smartObject?"Shared Smart Object":"Linked layer"}{location(path)}</div>
      <button className="btn btn-secondary" disabled={locked} onClick={()=>void act(()=>relink(layer))}>Relink…</button>
    </div>)}
    <p className="meta-dim">Package a new XCF, a typeface list and the files you check below. The XCF keeps its original link paths. After moving the folder, use Relink to choose a collected file from Links. Font files stay on this computer.</p>
    {unique.map(path=><label className="nc-file-path" key={path}><input type="checkbox"
      disabled={locked||typeof info.find(v=>v.path===path)?.bytes!=="number"} checked={active.includes(path)}
      onChange={e=>select(e.target.checked?[...chosen,path]:chosen.filter(x=>x!==path))}/> Collect {path}</label>)}
    <button className="btn btn-primary" disabled={locked||doc.oversizedSnapshot} onClick={()=>void act(pack)}>Package project with {active.length} linked files…</button>
    <output className="nc-file-path" role="status">{pending?"Working…":status}</output>
    <div className="nc-project-row"><strong>Reusable artwork</strong>
      <button className="btn btn-secondary" disabled={locked} onClick={()=>void act(add)}>Add files…</button></div>
    <p className="meta-dim">This library remembers file locations across projects. Removing a reference leaves the file on disk.</p>
    {shelf.length>0&&<input className="text-input" type="search" placeholder="Search artwork" value={query} onChange={e=>filter(e.target.value)}/>}
    {shelf.filter(path=>path.toLowerCase().includes(query.toLowerCase())).map(path=><div className="nc-project-row" key={path}>
      <div><strong>{fileName(path)}</strong>{location(path)}</div>
      <button className="btn btn-secondary" disabled={locked||typeof info.find(v=>v.path===path)?.bytes!=="number"}
        onClick={()=>void act(async()=>{await edit("layer.placeLinked",{path,x:0,y:0});close()})}>Place linked</button>
      <button className="btn btn-secondary" disabled={locked} onClick={()=>void act(async()=>update(shelf.filter(s=>s!==path)))}>Remove</button>
    </div>)}
  </ToolDialog>
}
