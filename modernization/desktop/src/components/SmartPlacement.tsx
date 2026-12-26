import {useState} from "react";
import type {LayerNode} from "../protocol";
import {ToolDialog} from "./DesignTools";
import {plane,type Point} from "../utils/layerTransforms";

const rectangle=[0,0,1,0,1,1,0,1];
export function SmartPlacement({layer,close,busy,edit}:{layer:LayerNode;close:()=>void;busy:boolean;edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>}){
  const [quad,set]=useState(layer.smartObject?.quad??rectangle);
  const [error,tell]=useState("");
  const [angle,rotate]=useState(0);
  const points:Point[]=[0,2,4,6].map(i=>[quad[i],quad[i+1]]);
  const surface=plane(points);
  const clockwise=(quad[2]-quad[0])*(quad[5]-quad[1])>(quad[3]-quad[1])*(quad[4]-quad[0]);
  const scale=Math.min(600/layer.width,360/layer.height);
  const w=layer.width*scale,h=layer.height*scale;
  function change(i:number,n:number){
    set(old=>old.map((v,j)=>i===j?Math.max(0,Math.min(1,n)):v));
  }
  function rotation(degrees:number){
    rotate(degrees);
    const rad=degrees*Math.PI/180,s=Math.sin(rad),c=Math.cos(rad);
    const fit=Math.min(w/(w*Math.abs(c)+h*Math.abs(s)),h/(h*Math.abs(c)+w*Math.abs(s)));
    set([0,2,4,6].flatMap(i=>{
      const x=(rectangle[i]-.5)*w,y=(rectangle[i+1]-.5)*h;
      return [.5+fit*(x*c-y*s)/w,.5+fit*(x*s+y*c)/h].map(v=>Math.max(0,Math.min(1,v)));
    }));
  }
  return <ToolDialog title="Smart Object perspective" busy={busy} close={close} wide>
    <p>Drag the four corners of {layer.name} within its current bounds. Editing the source keeps this placement.</p>
    <svg viewBox={[-12,-12,w+24,h+24].join(" ")} style={{width:"100%",height:Math.max(100,h+24),touchAction:"none"}}>
      <rect width={w} height={h} fill="var(--border-subtle)"/>
      <polygon points={points.map(([x,y])=>[x*w,y*h].join(",")).join(" ")} fill="var(--accent-focus)" opacity={.2}/>
      {surface&&Array.from({length:11},(_,i)=>[false,true].map(horizontal=>{
        const [x,y]=surface.project(horizontal?0:i/10,horizontal?i/10:0);
        const [u,v]=surface.project(horizontal?1:i/10,horizontal?i/10:1);
        return <line key={i+String(horizontal)} x1={x*w} y1={y*h} x2={u*w} y2={v*h} stroke="var(--accent-focus)"/>
      }))}
      {points.map(([x,y],i)=><g key={i}>
        <circle cx={x*w} cy={y*h} r={9} fill="var(--accent-focus)" style={{cursor:"grab"}}
          onPointerDown={e=>e.currentTarget.setPointerCapture(e.pointerId)}
          onPointerMove={e=>{
            if(!e.currentTarget.hasPointerCapture(e.pointerId))return;
            const p=new DOMPoint(e.clientX,e.clientY).matrixTransform(e.currentTarget.getScreenCTM()!.inverse());
            change(i*2,p.x/w);change(i*2+1,p.y/h);
          }}/>
        <text x={x*w} y={y*h+4} fill="white" fontSize={11} textAnchor="middle" pointerEvents="none">{i+1}</text>
      </g>)}
    </svg>
    <label>Rotate to fit · {angle}° <input type="range" min={-180} max={180} value={angle} onChange={e=>rotation(+e.target.value)}/></label>
    <div style={{display:"flex",gap:8,flexWrap:"wrap"}}>{points.map((p,i)=><div key={i}>Corner {i+1}
      {p.map((v,j)=><label key={j}> {j?"Y":"X"} <input type="number" className="text-input" style={{width:68}} min={0} max={100} value={Math.round(v*1000)/10} step={0.1}
        onChange={e=>change(2*i+j,+e.target.value/100)}/>%</label>)}</div>)}</div>
    {(!surface||!clockwise)&&<output>Keep corners clockwise and avoid crossing edges.</output>}
    {error&&<output role="alert">{error}</output>}
    <div><button className="btn btn-secondary" onClick={()=>rotation(0)}>Reset placement</button>
      <button className="btn btn-primary" disabled={busy||!surface||!clockwise} onClick={()=>void edit("smart.resize",{layerId:layer.id,width:layer.width,height:layer.height,quad}).then(close).catch(e=>tell(String(e)))}>Apply placement</button></div>
  </ToolDialog>
}

export function SmartLink({source,close,busy,edit}:{source:NonNullable<LayerNode["smartObject"]>;close:()=>void;busy:boolean;edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>}){
  const [file,set]=useState(source.linkedFile??"");
  const [error,tell]=useState("");
  async function choose(){
    const {open}=await import("@tauri-apps/plugin-dialog");
    const path=await open({title:"Link Smart Object",multiple:false,filters:[{name:"Artwork",extensions:["xcf","png","jpg","jpeg","tiff","tif","webp"]}]});
    if(typeof path==="string")set(path);
  }
  return <ToolDialog title="Linked Smart Object" busy={busy} close={close}>
    <p>Update every shared instance from this file. XCF keeps a cached copy and the file path. Refresh manually after saving changes to the source.</p>
    <output style={{overflowWrap:"anywhere"}}>{file||"No file selected"}</output>
    <button className="btn btn-secondary" disabled={busy} onClick={()=>void choose().catch(e=>tell(String(e)))}>Choose file…</button>
    <button className="btn btn-primary" disabled={!file||busy} onClick={()=>void edit("smart.link",{objectId:source.id,version:source.version,path:file}).then(close).catch(e=>tell(String(e)))}>
      {file===source.linkedFile?"Refresh from file":"Link and update"}</button>
    {source.linkedFile&&<button className="btn btn-secondary" disabled={busy}
      onClick={()=>void edit("smart.link",{objectId:source.id,version:source.version,embed:true}).then(close).catch(e=>tell(String(e)))}>
      Embed cached contents for all instances</button>}
    {error&&<output role="alert">{error}</output>}
  </ToolDialog>
}
