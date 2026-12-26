import {useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {save} from "@tauri-apps/plugin-dialog";
import {ToolDialog} from "./DesignTools";
import type {DocumentSnapshot, LayerNode} from "../protocol";

type Props={doc:DocumentSnapshot;layer?:LayerNode;busy:boolean;close:()=>void;edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>};
export function PrintPlates({doc,busy,close,edit,paint}:Props&{paint:(id:string)=>void}){
  const [solidity,setSolidity]=useState(100);
  const [depth,setDepth]=useState(doc.precision.startsWith("u8")?8:16);
  const [limit,setLimit]=useState(300);
  const [writing,setWriting]=useState(false);
  const [saved,setSaved]=useState("");
  async function exportSet(setId:string,mode:string){
    setWriting(true);tell("");setSaved("");
    try{
      const destPath=await save({defaultPath:mode.toUpperCase()+" plates.psd",filters:[{name:"Photoshop",extensions:["psd"]}]});
      if (!destPath)return;
      await invoke("process_psd",{document:doc.document,incarnation:doc.incarnation,expectedSession:doc.session,
        baseRevision:doc.revision,setId,bitDepth:depth,destPath});
      setSaved(destPath);
    }catch(e){tell(String(e))}finally{setWriting(false)}
  }
  const [name,rename]=useState("Spot ink"),[ink,change]=useState("#f05a39"),[error,tell]=useState("");
  const channels=doc.alphaChannels?.filter(c=>!!c.plate)??[];
  const sets=[...new Set(channels.map(c=>c.plate?.setId).filter(Boolean))];
  const run=(args:Record<string,unknown>)=>{tell("");void edit("image.plates",args).catch(e=>tell(String(e)))};
  busy=busy||writing;
  return <ToolDialog title="Color separations & spot channels" busy={busy} close={close}>
    <p>Separate the visible image into editable channels. Paint white for more coverage or black for less. Recompose to a new RGB layer.</p>
    <div>{["rgb","cmyk","lab"].map(mode=><button key={mode} className="btn btn-secondary" disabled={busy} onClick={()=>run({mode})}>Separate {mode.toUpperCase()}</button>)}</div>
    <p className="meta-dim">CMYK uses the document’s CMYK proof profile when available. Otherwise it uses a generic conversion. Save XCF to keep plate sets.</p>
    <label>Spot channel from selection or blank</label>
    <label>Ink solidity · {solidity}% <input type="range" min={0} max={100} value={solidity} onChange={e=>setSolidity(+e.target.value)}/></label>
    <p className="meta-dim">PSD and PSB store this display setting separately from painted ink coverage.</p>
    <div><input className="text-input" aria-label="Ink name" value={name} onChange={e=>rename(e.target.value)}/>
      <input type="color" aria-label="Spot ink" value={ink} onChange={e=>change(e.target.value)}/>
      <button className="btn btn-secondary" disabled={busy||!name.trim()} onClick={()=>run({mode:"spot",name,colorHex:ink,solidity})}>Add ink</button></div>
    {channels.filter(c=>c.plate?.mode==="spot").map(c=><button key={c.id} className="btn btn-secondary" disabled={busy||c.locked} onClick={()=>{close();paint(c.id)}}>
      <span style={{background:c.plate?.colorHex,width:15,height:15,display:"inline-block"}}/> Paint {c.name} · {c.plate?.solidity??100}%</button>)}
    {sets.length>0 && <>
      <p className="meta-dim">Paint a plate, then recompose for a new RGB preview. Export plates PSD writes the current CMYK or Lab channels directly, with opacity and spot inks in separate channels. Other layers are excluded.</p>
      <label>Process PSD depth <select className="text-input" value={depth} onChange={e=>setDepth(+e.target.value)}>
        <option value={8}>8-bit</option><option value={16}>16-bit</option></select></label>
      {channels.some(c=>c.plate?.mode==="cmyk") && <label>Total ink limit · {limit}% <input type="range" min={100} max={400} step={5} value={limit} onChange={e=>setLimit(+e.target.value)}/></label>}
      <p className="meta-dim">Ink warnings mark high process coverage in red. Spot proofs approximate ink on white paper. Hide proof layers before a regular export.</p>
    </>}
    {sets.map(id=>{
      const group=channels.filter(c=>c.plate?.setId===id),p=group[0].plate!;
      return <fieldset key={id}><legend>{p.mode.toUpperCase()} · {p.profile??(p.mode==="cmyk"?"Generic":"Composite")}</legend>
        {group.map(c=><button key={c.id} className="btn btn-secondary" disabled={busy||c.locked} onClick={()=>{close();paint(c.id)}}>{c.name}</button>)}
        <fieldset disabled={busy||group.length!==(p.mode==="cmyk"?5:4)} style={{display:"flex",flexWrap:"wrap",gap:6,padding:"8px 0",border:0}}>
          <button className="btn btn-secondary" onClick={()=>run({mode:p.mode,setId:id})}>Recompose</button>
          {p.mode==="cmyk"&&<button className="btn btn-secondary" onClick={()=>run({mode:p.mode,setId:id,inkLimit:limit})}>Show excess ink</button>}
          {channels.some(c=>c.plate?.mode==="spot")&&<button className="btn btn-secondary" onClick={()=>run({mode:p.mode,setId:id,overprint:true})}>Proof spot inks</button>}
          {id && p.mode!=="rgb"&&<button className="btn btn-primary" onClick={()=>void exportSet(id,p.mode)}>Export plates PSD…</button>}
        </fieldset></fieldset>
    })}
    {writing&&<output role="status">Writing process plates…</output>}
    {saved&&<output role="status" style={{overflowWrap:"anywhere"}}>Saved {saved}</output>}
    {error&&<output role="alert">{error}</output>}
  </ToolDialog>
}

export function MixTool({layer,kind,edit,busy,close}:Props&{kind:string}){
  const mixer=kind==="channel-mixer";
  const current=layer?.adjustment?.kind===kind?layer.adjustment:null;
  const defaults=mixer?[100,0,0,0,0,100,0,0,0,0,100,0]:Array(36).fill(0);
  const [values,change]=useState<number[]>(current?.values??defaults),[row,pick]=useState(0),[relative,mode]=useState(current?.relative??true);
  const [error,tell]=useState("");
  const range=mixer?200:100;
  return <ToolDialog title={mixer?"Channel Mixer":"Selective Color"} busy={busy} close={close}>
    <label>{mixer?"Output channel":"Colors"} <select className="text-input" value={row} onChange={e=>pick(+e.target.value)}>
      {(mixer?["Red","Green","Blue"]:["Reds","Yellows","Greens","Cyans","Blues","Magentas","Whites","Neutrals","Blacks"]).map((k,i)=><option key={k} value={i}>{k}</option>)}</select></label>
    {(mixer?["Red","Green","Blue","Constant"]:["Cyan","Magenta","Yellow","Black"]).map((k,i)=>{
      const idx=row*4+i;
      const update=(n:number)=>change(values.map((v,j)=>idx===j?Math.max(-range,Math.min(range,n)):v));
      return <label key={k} style={{display:"grid",gridTemplateColumns:"80px 1fr 74px",alignItems:"center"}}>{k}
        <input type="range" min={-range} max={range} value={values[idx]} onChange={e=>update(+e.target.value)}/>
        <input className="text-input" type="number" min={-range} max={range} value={values[idx]} onChange={e=>update(+e.target.value)}/></label>
    })}
    {mixer?<output>Total {values.slice(row*4,row*4+3).reduce((a,b)=>a+b,0)}%</output>:
      <label>Method <select className="text-input" value={relative?"relative":"absolute"} onChange={e=>mode(e.target.value==="relative")}><option value="relative">Relative</option><option value="absolute">Absolute</option></select></label>}
    <p>Choose this command again with the adjustment selected to change all its settings.</p>
    <div><button className="btn btn-secondary" onClick={()=>change(defaults)}>Reset all</button>
      <button className="btn btn-primary" disabled={busy} onClick={()=>void edit(current?"layer.reviseMix":"layer.addAdjustment",
        {kind,values,relative,...(current?{layerId:layer?.id}:{afterLayerId:layer?.id})}).then(close).catch(e=>tell(String(e)))}>{current?"Update adjustment":"Add adjustment"}</button></div>
    {error&&<output role="alert">{error}</output>}
  </ToolDialog>
}
