import {useState,useEffect,useMemo} from "react";
import { save } from "@tauri-apps/plugin-dialog";
import {docCommand,type AbrBrushTip,type DocumentSnapshot} from "../protocol";
import {paintPreset,makeBrushPack,type LibraryBrush} from "../utils/brushLibrary";
import {ToolDialog} from "./DesignTools";

type Sample={width:number;height:number;mask:string};
const decode=(s:string)=>Uint8Array.from(atob(s),c=>c.charCodeAt(0));
function encode(bytes:Uint8Array){
  let result="";
  for(let i=0;i<bytes.length;i+=8192) result+=String.fromCharCode(...bytes.subarray(i,i+8192));
  return btoa(result);
}
export function composeTip(base:Sample,dual:Sample|undefined,repeat:number,amount:number,grain:number,invert:boolean){
  const mask=decode(base.mask),second=dual&&decode(dual.mask);
  let seed=7;
  for(let i=0;i<mask.length;i++){
    const x=i%base.width,y=Math.floor(i/base.width);
    const b=dual&&second?second[Math.floor(y*repeat*dual.height/base.height)%dual.height*dual.width+
      Math.floor(x*repeat*dual.width/base.width)%dual.width]/255:1;
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    mask[i]=Math.round((invert?255-mask[i]:mask[i])*(1-amount*(1-b))*(1-grain*(seed/4294967296)));
  }
  return mask;
}

export function BrushBuilder({doc,tips,active,add,close}:{doc:DocumentSnapshot;tips:LibraryBrush[];active?:LibraryBrush|null;
  add:(tips:AbrBrushTip[],path:string)=>Promise<void>;close:()=>void}){
  const [capture,set]=useState<Sample>();
  const [source,pick]=useState("capture"),[other,combine]=useState(""),[name,rename]=useState("Custom tip");
  const [grain,texture]=useState(0),[repeat,tile]=useState(1),[amount,mix]=useState(100),[invert,flip]=useState(false);
  const [mapping,mode]=useState("stamp"),[motion,drift]=useState(30);
  const [spacing,space]=useState(20),[busy,lock]=useState(false),[message,tell]=useState("");
  const bound={expectedSession:doc.session!,document:doc.document,incarnation:doc.incarnation,baseRevision:doc.revision};
  const sampled=tips.filter((t):t is LibraryBrush & Sample=>!!t.mask);
  useEffect(()=>{void docCommand<Sample>("paint.captureTip",bound).then(r=>{
    if(!r.ok||!r.data) throw Error(r.error?.message);
    set(r.data);
  }).catch(e=>tell(String(e)))},[]);
  const base=source==="capture"?capture:sampled.find(t=>t.id===source);
  const dual=other==="capture"?capture:sampled.find(t=>t.id===other);
  const result=useMemo(()=>{
    if(!base)return;
    const bytes=composeTip(base,dual,repeat,amount/100,grain/100,invert);
    const c=document.createElement("canvas");c.width=base.width;c.height=base.height;
    const ctx=c.getContext("2d")!,image=ctx.createImageData(c.width,c.height);
    bytes.forEach((a,i)=>image.data[4*i+3]=a);
    ctx.putImageData(image,0,0);
    return {dataUrl:c.toDataURL(),mask:encode(bytes),empty:!bytes.some(Boolean)};
  },[base,dual,repeat,amount,grain,invert]);
  const options=sampled.map(t=><option key={t.id} value={t.id}>{t.name}</option>);
  async function submit(exporting:boolean){
    if(!base||!result)return;
    lock(true);
    try {
      const tip:AbrBrushTip={name:name.trim(),width:base.width,height:base.height,mask:result.mask,dataUrl:result.dataUrl,spacing:spacing/100,sampled:true};
      if(!exporting&&dual&&mapping!=="stamp"){
        tip.mask=encode(composeTip(base,undefined,1,0,grain/100,invert));
        tip.texture={width:dual.width,height:dual.height,mask:dual.mask,depth:amount/100,repeat,fixed:mapping==="fixed",motion:motion/100};
      }
      if(exporting){
        const dest=await save({defaultPath:tip.name.replace(/[\\/:]/g,"-")+".abr",filters:[{name:"Photoshop Brush",extensions:["abr"]}]});
        if(!dest)return;
        const env=await docCommand("paint.exportAbr",{...bound,arguments:{name:tip.name,destPath:dest.endsWith(".abr")?dest:dest+".abr",brushPreset:paintPreset(makeBrushPack("",[tip])[0])}});
        if(!env.ok)throw Error(env.error?.message);
        tell("Saved sampled brush. ABR v2 includes spacing and the combined tip.");
      }else{await add([tip],"Custom tips");close()}
    }catch(e){tell(String(e))}finally{lock(false)}
  }
  const disabled=busy||!name.trim()||!result||result.empty;
  return <ToolDialog title="Define & export brush" close={close} busy={busy}>
    <div style={{display:"flex",gap:12,alignItems:"center"}}>
      {result&&<img alt="Brush stamp" src={result.dataUrl} style={{width:112,height:112,objectFit:"contain",background:"#fff",borderRadius:6}}/>}
      <div><input aria-label="Tip name" className="text-input" value={name} maxLength={120} onChange={e=>rename(e.target.value)}/>
        <p>{base?.width} × {base?.height} px · Black paints at full strength.</p>
        <label><input type="checkbox" checked={invert} onChange={e=>flip(e.target.checked)}/> Invert coverage</label></div>
    </div>
    <label>Base tip <select className="text-input" value={source} onChange={e=>{pick(e.target.value);const t=sampled.find(x=>x.id===e.target.value);if(t){rename(t.name);space(Math.round(100*t.spacing))}}}>
      <option value="capture">Visible artwork {doc.selection?.empty?"":"inside selection"}</option>{options}</select></label>
    {active?.mask&&<button className="btn btn-secondary" onClick={()=>{pick(active.id);rename(active.name);space(Math.round(active.spacing*100))}}>Use current brush</button>}
    <label>Dual brush / texture <select className="text-input" value={other} onChange={e=>combine(e.target.value)}>
      <option value="">None</option><option value="capture" disabled={!capture}>Use artwork as texture</option>{options}</select></label>
    {other&&<><label>Mapping <select className="text-input" value={mapping} onChange={e=>mode(e.target.value)}>
      <option value="stamp">Combine into stamp</option><option value="fixed">Continuous texture</option>
      <option value="drift">Moving second tip</option></select></label>
      {mapping==="drift"&&<label>Second tip travel · {motion}%<input type="range" min={0} max={100} value={motion} onChange={e=>drift(+e.target.value)}/></label>}
      {mapping!=="stamp"&&<p>Brush Library keeps the live settings. ABR v2 exports the combined stamp shown above.</p>}</>}
    {([[ "Spacing",spacing,space,2,400],["Grain",grain,texture,0,100],["Texture repeats",repeat,tile,1,16],["Second tip strength",amount,mix,0,100]] as const)
      .map(([title,value,update,min,max],i)=>i<2||other?<label key={title}>{title} · {value}{i!==2?"%":""}
        <input type="range" min={min} max={max} value={value} onChange={e=>update(+e.target.value)} /></label>:null)}
    <output>{result?.empty?"This tip is empty. Change the source or invert coverage.":message}</output>
    <div><button className="btn btn-secondary" disabled={disabled} onClick={()=>void submit(true)}>Export new ABR…</button>
      <button className="btn btn-primary" disabled={disabled} onClick={()=>void submit(false)}>Add to Brush Library</button></div>
  </ToolDialog>
}
