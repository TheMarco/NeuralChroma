import {useState,useEffect,useRef,useMemo} from "react";
import {invoke} from "@tauri-apps/api/core";
import type {DocumentSnapshot,LayerNode} from "../protocol";
import {loadStudioSourceBuffer,type StudioSourceBuffer} from "../utils/studioPixelPipeline";
import {registerLayers} from "../utils/registerLayers";
import {inverseRegistration,remap,pinMap,portraitMap,plane,alignment,type Point,type Remap,type Face} from "../utils/layerTransforms";
import {assertDecalSize,downscaleToLimit,renderCloneInto,renderDecalInto,
  type DecalImage,type DecalPlacement} from "../utils/perspectiveStamp";
import {PinWarpDialog} from "./PinWarpDialog";
import {ToolDialog} from "./DesignTools";

type Props={doc:DocumentSnapshot;layer:LayerNode;mode:string;busy:boolean;close:()=>void;
  edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>;
  commit:(data:Uint8Array|Float32Array,w:number,h:number,label:string,name?:string,
    options?:{baseRevision:number;expectedSession:string;component:"layer";offsetX:number;offsetY:number;warpRig?:LayerNode["warpRig"]})=>Promise<void>};
function allLayers(layers:LayerNode[]):LayerNode[]{return layers.flatMap(l=>l.kind==="group"?allLayers(l.children):[l])}
const titles:Record<string,string>={"effect.pin":"Puppet Warp","effect.face":"Face-Aware Liquify","effect.plane":"Vanishing Point","layer.autoAlign":"Auto-Align Layers"};

export function TransformTools({doc,layer,mode,busy,close,edit,commit}:Props){
  const [src,set]=useState<StudioSourceBuffer>(),[error,tell]=useState("");
  const [faces,detect]=useState<Face[]>([]),[index,pick]=useState(0),[eyes,setEyes]=useState(0),[mouth,setMouth]=useState(0),[jaw,setJaw]=useState(0);
  const [working,lock]=useState(false);
  const [rightEye,setRightEye]=useState(0),[nose,setNose]=useState(0),[forehead,setForehead]=useState(0),[smile,setSmile]=useState(0);
  const [model,setModel]=useState<"translation"|"similarity"|"perspective">("translation");
  const [match,estimate]=useState<{dx:number;dy:number;score:number;warp?:{matrix:number[];matches:number;w:number;h:number;offsetX:number;offsetY:number}}>();
  const options=allLayers(doc.layers).filter(l=>l.id!==layer.id);
  const [target,select]=useState(options[0]?.id);
  const ref=useRef<HTMLCanvasElement>(null);
  const load=(id:string)=>loadStudioSourceBuffer(doc.document,doc.incarnation,doc.session!,id,900);
  const face=faces[index];
  const saved=mode==="effect.pin"?layer.warpRig:undefined;
  const rig=saved && typeof saved.sourceId==="string" && Array.isArray(saved.pins) &&
    saved.pins.length>=2 && saved.pins.length<=32 && saved.stiffness>=.3 && saved.stiffness<=3 &&
    saved.pins.every(p=>p&&[p.x,p.y,p.toX,p.toY,p.angle??0].every(Number.isFinite))?saved:undefined;
  useEffect(()=>{
    let active=true;
    void (async()=>{
      const buf=await load(rig?.sourceId??layer.id);
      if(buf.revision!==undefined&&buf.revision!==doc.revision)throw Error("The layer changed. Reopen this tool.");
      if(mode==="effect.face"){
        const result=await invoke<{faces:Face[]}>("portrait_landmarks",{document:doc.document,expectedSession:doc.session,incarnation:doc.incarnation,layerId:layer.id});
        if(!result.faces?.length)throw Error("No faces found by Apple Vision on this layer.");
        if(active)detect(result.faces);
      }
      if(active)set(buf);
    })().catch(e=>{if(active)tell(String(e))});
    return ()=>{active=false}
  },[]);
  const map=useMemo(()=>face?portraitMap(face,eyes,mouth,jaw,rightEye,nose,forehead,smile):null,[face,eyes,mouth,jaw,rightEye,nose,forehead,smile]);
  useEffect(()=>{
    if(!ref.current||!src||!map)return;
    const {previewCanvas:c,w,h}=src;
    const image=c.getContext("2d")!.getImageData(0,0,c.width,c.height);
    image.data.set(remap(image.data,c.width,c.height,map,w/c.width,h/c.height));
    ref.current.getContext("2d")!.putImageData(image,0,0);
  },[src,map]);
  async function run(fn:()=>Promise<void>){
    lock(true);tell("");
    try{await fn()}catch(e){tell(String(e))}finally{lock(false)}
  }
  async function save(buf:StudioSourceBuffer,fn:Remap|HTMLCanvasElement,warpRig?:LayerNode["warpRig"]){
    lock(true);
    try{
      await new Promise(resolve=>setTimeout(resolve,20));
      const {w,h,offsetX,offsetY}=buf;
      const result=typeof fn==="function"?remap(buf.rgbaF32??buf.rgba8,w,h,fn):fn.getContext("2d")!.getImageData(0,0,w,h).data;
      await commit(result instanceof Float32Array?result:new Uint8Array(result.buffer),w,h,titles[mode],
        warpRig?"Puppet Warp":typeof fn==="function"?undefined:"Perspective paint",{warpRig,offsetX,offsetY,component:"layer",baseRevision:doc.revision,expectedSession:doc.session!});
      close();
    }finally{lock(false)}
  }
  const pending=working||busy;
  const preview=useMemo(()=>src?.previewCanvas.toDataURL()??"",[src]);
  if(src&&mode==="effect.pin")return <PinWarpDialog width={src.w} height={src.h} preview={preview} busy={pending} onClose={close}
    initial={rig} onApply={(pins,s)=>save(src,pinMap(pins,s,src.w,src.h),{sourceId:rig?.sourceId??layer.id,pins,stiffness:s})}/>;
  return <ToolDialog title={titles[mode]} busy={pending} wide={mode!=="layer.autoAlign"} close={close}>
    {!src&&!error&&"Reading layer…"}
    {src&&mode==="effect.plane"&&<PerspectivePaint src={src} busy={pending} apply={c=>void run(()=>save(src,c))}/>}
    {src&&map&&<><canvas ref={ref} style={{maxWidth:"100%",maxHeight:"50vh",margin:"auto"}} width={src.previewCanvas.width} height={src.previewCanvas.height}/>
      <select className="text-input" aria-label="Detected face" value={index} onChange={e=>pick(+e.target.value)}>
        {faces.map((_,i)=><option key={i} value={i}>Face {i+1}</option>)}</select>
      {([["Left eye",eyes,setEyes,face.leftEyeBox],["Right eye",rightEye,setRightEye,face.rightEyeBox],["Nose width",nose,setNose,face.noseBox],
          ["Forehead",forehead,setForehead,face.faceBox],["Smile",smile,setSmile,face.lipsBox],["Mouth width",mouth,setMouth,face.lipsBox],["Jaw width",jaw,setJaw,face.faceBox]] as const)
        .map(([label,v,change,available])=><label key={label}>{label} · {v} <input type="range" disabled={!available||pending} min={-100} max={100} value={v} onChange={e=>change(+e.target.value)}/></label>)}
      <button className="btn btn-primary" disabled={pending||!(eyes||rightEye||mouth||jaw||nose||forehead||smile)} onClick={()=>void run(()=>save(src,map))}>Apply to layer</button></>}
    {src&&mode==="layer.autoAlign"&&<>
      <p>Match {layer.name} to a reference layer. Rotation and perspective create an aligned copy cropped to the reference bounds.</p>
      <select aria-label="Alignment model" className="text-input" value={model} disabled={pending}
        onChange={e=>{setModel(e.target.value as typeof model);estimate(undefined);tell("")}}>
        <option value="translation">Reposition</option><option value="similarity">Rotate and scale</option><option value="perspective">Perspective</option>
      </select>
      <select aria-label="Reference layer" className="text-input" disabled={pending} value={target} onChange={e=>{select(e.target.value);estimate(undefined)}}>
        {options.map(l=><option key={l.id} value={l.id}>{l.name}</option>)}</select>
      <button className="btn btn-secondary" disabled={!target||pending} onClick={()=>void run(async()=>{
        estimate(undefined);
        const other=await load(target);
        if(other.revision!==undefined&&other.revision!==doc.revision)throw Error("The reference changed. Reopen this tool.");
        if(model!=="translation"){
          const {matrix,matches,score}=registerLayers(src,other,model);
          const {w,h,offsetX,offsetY}=other;
          estimate({dx:0,dy:0,score,warp:{matrix,matches,w,h,offsetX,offsetY}});
          return;
        }
        const m=alignment(src,other);
        estimate({...m,dx:m.dx+other.offsetX-src.offsetX,dy:m.dy+other.offsetY-src.offsetY})
      })}>Find alignment</button>
      {match&&<><output>{match.warp?match.warp.matches+" matching points":match.dx+" px horizontally and "+match.dy+" px vertically"} · Match {Math.round(match.score*100)}%</output>
        <button className="btn btn-primary" disabled={pending||!(match.warp||match.dx||match.dy)} onClick={()=>void run(async()=>{
          if(match.warp){
            const {w,h,matrix,offsetX,offsetY}=match.warp;
            const result=remap(src.rgbaF32??src.rgba8,src.w,src.h,inverseRegistration(matrix),1,1,w,h);
            await commit(result instanceof Float32Array?result:new Uint8Array(result.buffer),w,h,titles[mode],"Aligned "+layer.name,
              {offsetX,offsetY,component:"layer",baseRevision:doc.revision,expectedSession:doc.session!});
          }else await edit("layer.translate",{layerId:layer.id,dx:match.dx,dy:match.dy});
          close()
        })}>Align layer</button></>}
    </>}
    {error&&<output role="alert">{error}</output>}
  </ToolDialog>
}

type Stroke={surface:number;points:Point[];size:number;color:string};
function paint(c:HTMLCanvasElement,corners:Point[],strokes:Stroke[],showGrid:boolean,fresh=true){
  const ctx=c.getContext("2d")!,p=plane(corners),w=c.width,h=c.height;
  if(fresh)ctx.clearRect(0,0,w,h);
  ctx.save();ctx.scale(w,h);
  if(showGrid){
    ctx.fillStyle="#42d9ff";
    for(const [x,y] of corners)ctx.fillRect(x-.006,y-.006,.012,.012);
    ctx.save();ctx.scale(1/w,1/h);ctx.font="bold 15px system-ui";
    corners.forEach(([x,y],i)=>ctx.fillText(String(i+1),x*w+6,y*h-5));ctx.restore();
  }
  if(p){
    ctx.beginPath();for(const pt of corners)ctx.lineTo(...pt);ctx.closePath();ctx.clip();
    for(const stroke of strokes){
      ctx.fillStyle=stroke.color;
      const dab=(x:number,y:number)=>{
        ctx.beginPath();
        for(let k=0;k<24;k++){
          const a=k*Math.PI/12;
          ctx.lineTo(...p.project(x+stroke.size*Math.cos(a),y+stroke.size*Math.sin(a)));
        }
        ctx.closePath();ctx.fill()
      };
      stroke.points.forEach(([x,y],i)=>{
        const [u,v]=stroke.points[i-1]??[x,y];
        const n=Math.max(1,Math.ceil(Math.hypot(x-u,y-v)/stroke.size*2));
        for(let j=1;j<=n;j++)dab(u+(x-u)*j/n,v+(y-v)*j/n)
      })
    }
    if(showGrid){
      ctx.strokeStyle="#53ceffcc";ctx.lineWidth=1/Math.max(w,h);ctx.beginPath();
      for(let i=0;i<=10;i++){
        ctx.moveTo(...p.project(0,i/10));ctx.lineTo(...p.project(1,i/10));
        ctx.moveTo(...p.project(i/10,0));ctx.lineTo(...p.project(i/10,1))
      }
      ctx.stroke()
    }
  }
  ctx.restore();
}
type CloneAction={surface:number;srcU:number;srcV:number;startU:number;startV:number;points:Point[];size:number};
type Decal={surface:number;full:DecalImage;at:DecalPlacement};
type Action={kind:"paint"|"clone"|"decal";index:number};

const MAX_UPLOAD_BYTES=50*1024*1024;
function PerspectivePaint({src,busy,apply}:{src:StudioSourceBuffer;busy:boolean;apply:(c:HTMLCanvasElement)=>void}){
  const [planes,update]=useState<Point[][]>([[]]),[strokes,set]=useState<Stroke[]>([]);
  const [clones,setClones]=useState<CloneAction[]>([]),[decals,setDecals]=useState<Decal[]>([]);
  const [order,remember]=useState<Action[]>([]);
  const [tool,pick]=useState<"paint"|"clone"|"decal">("paint");
  const [sample,aim]=useState<{surface:number;u:number;v:number}|null>(null);
  const [sel,select]=useState(0),[stampError,tellStamp]=useState("");
  const [edge,choose]=useState(1);
  const corners=planes[planes.length-1];
  function mark(next:Point[]){update([...planes.slice(0,-1),next])}
  function draw(canvas:HTMLCanvasElement,grid:boolean){
    const ctx=canvas.getContext("2d",{willReadFrequently:true})!,w=canvas.width,h=canvas.height;
    ctx.clearRect(0,0,w,h);
    let img: ImageData|undefined;
    const flush=()=>{if(img) ctx.putImageData(img,0,0);img=undefined};
    for(const {kind,index} of order) {
      if (kind==="paint") {
        flush();
        const stroke=strokes[index];
        if(stroke)paint(canvas,planes[stroke.surface],[stroke],false,false);
        continue;
      }
      img??=ctx.getImageData(0,0,w,h);
      if(kind==="clone"){
        const s=clones[index];
        if(s)renderCloneInto(img.data,w,h,src.rgba8,src.w,src.h,planes[s.surface],s);
      }else{
        const d=decals[index];
        if(d)renderDecalInto(img.data,w,h,planes[d.surface],d.full,d.at);
      }
    }
    flush();
    if(grid){
      planes.forEach(surface=>paint(canvas,surface,[],true,false));
      const p=sample&&planes[sample.surface]&&plane(planes[sample.surface]);
      if(p&&sample){
        const [x,y]=p.project(sample.u,sample.v);
        ctx.save();ctx.beginPath();ctx.arc(x*w,y*h,7,0,2*Math.PI);ctx.strokeStyle="#ffb02e";ctx.lineWidth=2;ctx.stroke();ctx.restore();
      }
    }
  }
  const [color,tint]=useState("#ee6534"),[size,resize]=useState(3),[scale]=useState(50);
  const ref=useRef<HTMLCanvasElement>(null),drag=useRef(false),file=useRef<HTMLInputElement>(null);
  const planeMap=plane(corners);
  useEffect(()=>{
    const frame=requestAnimationFrame(()=>{if(ref.current)draw(ref.current,true)});
    return ()=>cancelAnimationFrame(frame);
  },[src,planes,clones,strokes,decals,sample,order]);
  useEffect(()=>{select(s=>Math.min(s,Math.max(0,decals.length-1)))},[decals.length]);
  function locate(x:number,y:number){
    for(let surface=planes.length-1;surface>=0;surface--){
      const point=plane(planes[surface])?.unproject(x,y);
      if(point?.every(v=>v>=0&&v<=1))return {surface,point};
    }
  }
  function pointer(e:React.PointerEvent<HTMLCanvasElement>,start:boolean){
    if(busy||(!start&&!drag.current))return;
    const r=e.currentTarget.getBoundingClientRect(),x=(e.clientX-r.left)/r.width,y=(e.clientY-r.top)/r.height;
    if(corners.length<4){if(start)mark([...corners,[x,y]]);return}
    if(!planeMap)return;
    const hit=locate(x,y);
    if(!hit)return;
    if(e.altKey){aim({surface:hit.surface,u:hit.point[0],v:hit.point[1]});pick("clone");tellStamp("");return}
    if(start){e.currentTarget.setPointerCapture(e.pointerId);drag.current=true}
    if(tool==="clone"){
      if(!sample||sample.surface!==hit.surface){tellStamp("Alt/Option-click the plane first to pick the source.");return}
      tellStamp("");
      const sizeUV=size/100;
      const last=clones.at(-1);
      if(start||!last||last.surface!==hit.surface){
        remember(o=>[...o,{kind:"clone",index:clones.length}]);
        setClones([...clones,{surface:hit.surface,srcU:sample.u,srcV:sample.v,
          startU:hit.point[0],startV:hit.point[1],points:[hit.point],size:sizeUV}]);
      } else {
        const [pu,pv]=last.points[last.points.length-1],[u,v]=hit.point;
        const n=Math.max(1,Math.ceil(Math.hypot(u-pu,v-pv)/sizeUV*2)),pts:Point[]=[];
        for(let j=1;j<=n;j++)pts.push([pu+(u-pu)*j/n,pv+(v-pv)*j/n]);
        setClones([...clones.slice(0,-1),{...last,points:[...last.points,...pts]}]);
      }
      return;
    }
    if(tool==="decal"){
      const i=Math.min(sel,decals.length-1);
      if(i<0){tellStamp("Paste or choose an image first.");return}
      tellStamp("");
      const d=decals[i];
      if(d.surface!==hit.surface){tellStamp("That decal lives on another plane.");return}
      setDecals(old=>old.map((k,j)=>j===i?{...k,at:{...k.at,cu:hit.point[0],cv:hit.point[1]}}:k));
      return;
    }
    const last=strokes.at(-1);
    if(start||!last||last.surface!==hit.surface){
      remember(o=>[...o,{kind:"paint",index:strokes.length}]);
      set([...strokes,{surface:hit.surface,points:[hit.point],size:size/100,color}]);
    }else set([...strokes.slice(0,-1),{...last,points:[...last.points,hit.point]}]);
  }
  async function addFile(f:File){
    tellStamp("");
    try{
      if(!f.type.startsWith("image/"))throw Error("That file is not an image.");
      if(f.size>MAX_UPLOAD_BYTES)throw Error("That image exceeds the 50 MB paste limit.");
      const bmp=await createImageBitmap(f);
      try{
        assertDecalSize(bmp.width,bmp.height);
        const raw=document.createElement("canvas");
        raw.width=bmp.width;raw.height=bmp.height;
        const rctx=raw.getContext("2d",{willReadFrequently:true})!;
        rctx.drawImage(bmp,0,0);
        const px=rctx.getImageData(0,0,raw.width,raw.height);
        const {data,w,h}=downscaleToLimit(px.data,raw.width,raw.height);
        if(!planeMap)throw Error("Complete the plane before placing an image.");
        if(decals.reduce((sum,d)=>sum+d.full.w*d.full.h,w*h)>32*1024*1024)throw Error("Undo a decal before adding more images.");
        const su=scale/100;
        remember(o=>[...o,{kind:"decal",index:decals.length}]);
        select(decals.length);
        setDecals([...decals,{surface:planes.length-1,full:{data,w,h},at:{cu:.5,cv:.5,su,sv:su*h/w}}]);
        pick("decal");
      }finally{bmp.close()}
    }catch(err){
      if(err instanceof DOMException&&(err.name==="AbortError"||err.name==="EncodingError"))return;
      tellStamp(err instanceof Error?err.message:String(err));
    }
  }
  function undo(){
    const last=order[order.length-1];
    if(last){
      remember(order.slice(0,-1));
      if(last.kind==="paint")set(strokes.filter((_,i)=>i!==last.index));
      else if(last.kind==="clone")setClones(clones.filter((_,i)=>i!==last.index));
      else setDecals(decals.filter((_,i)=>i!==last.index));
      return;
    }
    if(strokes.length&&strokes[strokes.length-1].surface===planes.length-1)set(strokes.slice(0,-1));
    else if(planes.length>1&&corners.length===2)update(planes.slice(0,-1));
    else mark(corners.slice(0,-1));
  }
  function commit(){
    const c=document.createElement("canvas");
    c.width=src.w;c.height=src.h;
    draw(c,false);
    apply(c);
  }
  const bg=useMemo(()=>src.previewCanvas.toDataURL(),[src]);
  const hint=corners.length<4?(planes.length>1?"Click the remaining two corners of the adjoining surface.":"Click four corners clockwise around the plane.")
    :!planeMap?"Corners must form a convex plane. Undo the last corner."
    :tool==="clone"?(sample?"Brush to clone the sampled texture in perspective. Alt/Option-click to re-sample.":"Alt/Option-click the plane to pick the clone source, then brush.")
    :tool==="decal"?(decals.length?"Click or drag on the plane to move the decal.":"Paste an image (Ctrl/⌘V) or choose a file to place a decal.")
    :"Paint inside the grid. The brush follows the perspective of this surface.";
  const activeDecal=decals[Math.min(sel,decals.length-1)];
  return <div onPaste={e=>{
      const f=e.clipboardData?.files?.[0]??Array.from(e.clipboardData?.items??[]).find(i=>i.type.startsWith("image/"))?.getAsFile();
      if(f){e.preventDefault();e.stopPropagation();void addFile(f)}
    }}>
    <p>{hint}</p>
    <canvas ref={ref} width={src.previewCanvas.width} height={src.previewCanvas.height}
      style={{maxWidth:"100%",maxHeight:"54vh",margin:"auto",background:"url("+bg+") center/100% 100%",touchAction:"none",cursor:"crosshair"}}
      onPointerDown={e=>pointer(e,true)} onPointerMove={e=>pointer(e,false)} onLostPointerCapture={()=>drag.current=false}/>
    <div role="toolbar" aria-label="Perspective tools">
      {(["paint","clone","decal"] as const).map(t=>
        <button key={t} className={tool===t?"btn btn-primary":"btn btn-secondary"}
          disabled={busy} onClick={()=>{pick(t);tellStamp("")}}>{t[0].toUpperCase()+t.slice(1)}</button>)}
      {tool==="paint"&&<input type="color" aria-label="Paint color" value={color} onChange={e=>tint(e.target.value)}/>}
      <label> Radius {size}% <input type="range" min={0.5} max={15} step={0.5} value={size} onChange={e=>resize(+e.target.value)}/></label>
      {tool==="decal"&&activeDecal&&<label> Size {Math.round(activeDecal.at.su*100)}% <input type="range" aria-label="Decal size"
        min={5} max={100} value={Math.round(activeDecal.at.su*100)} onChange={e=>{
          const su=+e.target.value/100;
          setDecals(old=>old.map((k,j)=>j===Math.min(sel,old.length-1)?{...k,at:{...k.at,su,sv:su*k.full.h/k.full.w}}:k));
        }}/></label>}
      {tool==="decal"&&<><button className="btn btn-secondary" disabled={busy} onClick={()=>file.current?.click()}>Choose image</button>
        <input ref={file} type="file" accept="image/*" hidden onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)void addFile(f)}}/></>}
      <select aria-label="Shared edge" className="text-input" value={edge} onChange={e=>choose(+e.target.value)}>
        {[0,1,2,3].map(i=><option key={i} value={i}>Edge {i+1}–{(i+1)%4+1}</option>)}
      </select>
      <button className="btn btn-secondary" disabled={!planeMap||busy||planes.length>=12}
        onClick={()=>update([...planes,[corners[(edge+1)%4],corners[edge]]])}>Extend plane</button>
      <button className="btn btn-secondary" disabled={busy} onClick={undo}>Undo</button>
      <button className="btn btn-primary" disabled={busy||!(strokes.length||clones.length||decals.length)} onClick={commit}>Add paint layer</button></div>
    {stampError&&<output role="alert">{stampError}</output>}
  </div>
}
