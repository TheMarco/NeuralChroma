import {useState} from "react";
import type {DocumentSnapshot,LayerNode} from "../protocol";
import type {ArtboardFrame} from "../canvas/TileCanvasController";
import {ToolDialog} from "./DesignTools";

export type PathType={font:string;fontSize:number;content:string;colorHex:string;letterSpacing:number;kerning:boolean;ligatures:boolean;baseline:number};
type Props={doc:DocumentSnapshot;layer?:LayerNode;busy:boolean;close:()=>void;edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>};

export function PathTypeDialog({doc,layer,close,busy,edit,fonts}:Props&{fonts:string[]}){
  const [pathId,pick]=useState(layer?.typePathId??doc.paths?.[0]?.id);
  const [config,set]=useState<PathType>(layer?.pathType??{font:layer?.text?.font??"Sans",content:layer?.text?.content??"Type on a path",
    fontSize:layer?.text?.fontSize??42,colorHex:layer?.text?.colorHex??"#202020",letterSpacing:layer?.text?.letterSpacing??0,baseline:0,kerning:true,ligatures:true});
  const [error,tell]=useState("");
  const change=(patch:Partial<PathType>)=>set({...config,...patch});
  return <ToolDialog title={layer?.pathType?"Edit type on path":"New type on path"} close={close} busy={busy}>
    <label>Path <select className="text-input" value={pathId} onChange={e=>pick(e.target.value)}>
      {doc.paths?.map(p=><option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
    <input className="text-input" aria-label="Text" value={config.content} maxLength={1000} onChange={e=>change({content:e.target.value})}/>
    <div><select aria-label="Typeface" className="text-input" style={{maxWidth:"78%"}} value={config.font} onChange={e=>change({font:e.target.value})}>
      {[...new Set([config.font,...fonts])].map(f=><option key={f}>{f}</option>)}</select>
      <input aria-label="Text color" type="color" value={config.colorHex} onChange={e=>change({colorHex:e.target.value})}/></div>
    <div style={{background:"#e6e6e6",borderRadius:6,color:config.colorHex,fontFamily:config.font,fontSize:Math.min(70,config.fontSize),
      letterSpacing:config.letterSpacing,fontKerning:config.kerning?"normal":"none",fontVariantLigatures:config.ligatures?"normal":"none",overflow:"hidden",whiteSpace:"nowrap",padding:10}}>{config.content}</div>
    {([["Font size","fontSize",1,2000],["Tracking","letterSpacing",-500,500],["Baseline shift","baseline",-5000,5000]] as const)
      .map(([label,key,min,max])=><label key={key}>{label} (px) <input type="number" min={min} max={max} className="text-input" value={config[key]} onChange={e=>change({[key]:+e.target.value})}/></label>)}
    <div><label><input type="checkbox" checked={config.kerning} onChange={e=>change({kerning:e.target.checked})}/> Kerning </label>
      <label><input type="checkbox" checked={config.ligatures} onChange={e=>change({ligatures:e.target.checked})}/> Standard ligatures</label></div>
    <p>Editing the path updates this lettering. Save as XCF to retain the link.</p>
    {error&&<output role="alert">{error}</output>}
    <button className="btn btn-primary" disabled={busy||!pathId||!config.content.trim()} onClick={()=>void edit("text.onPath",{pathId,config,layerId:layer?.pathType?layer.id:undefined}).then(close).catch(e=>tell(String(e)))}>Apply type</button>
  </ToolDialog>
}
export function BoardDialog({doc,layer,close,busy,edit,frames}:Props&{frames:ArtboardFrame[]}){
  const [frame,set]=useState({name:"Artboard",x:0,y:0,width:doc.width,height:doc.height});
  const [include,check]=useState(!!layer&&!layer.artboard&&doc.layers.includes(layer));
  const [error,tell]=useState("");
  return <ToolDialog title="New artboard group" busy={busy} close={close}>
    {frames.length>0&&<select aria-label="Copy frame" className="text-input" defaultValue="" onChange={e=>{
      const f=frames[+e.target.value];set({name:f.name,x:f.x,y:f.y,width:f.width,height:f.height})}}>
      <option value="" disabled>Use existing frame…</option>{frames.map((f,i)=><option key={f.id} value={i}>{f.name}</option>)}</select>}
    <input aria-label="Artboard name" className="text-input" value={frame.name} onChange={e=>set({...frame,name:e.target.value})}/>
    {(["x","y","width","height"] as const).map(k=><label key={k}>{k.toUpperCase()} <input className="text-input" type="number" min={k.length===1?0:1} value={frame[k]} onChange={e=>set({...frame,[k]:+e.target.value})}/></label>)}
    {layer&&!layer.artboard&&doc.layers.includes(layer)&&<label><input type="checkbox" checked={include} onChange={e=>check(e.target.checked)}/> Move {layer.name} into this artboard</label>}
    <p>Drag artwork into the group to clip it to the frame. Move the group to move its contents. Use File → Multi-Artboards for export.</p>
    {error&&<output role="alert">{error}</output>}
    <button className="btn btn-primary" disabled={busy||!frame.name.trim()} onClick={()=>void edit("layer.artboard",{...frame,layerId:include?layer?.id:undefined}).then(close).catch(e=>tell(String(e)))}>Create group</button>
  </ToolDialog>
}
