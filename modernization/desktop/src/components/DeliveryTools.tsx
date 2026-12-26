import {useEffect,useState} from "react";
import {open,save} from "@tauri-apps/plugin-dialog";
import {Channel,invoke} from "@tauri-apps/api/core";
import {readProjectionTile,type DocumentSnapshot} from "../protocol";
import {ToolDialog} from "./DesignTools";
import {PsdCompatibility} from "./PsdCompatibility";
import {WebSlicesDialog} from "./WebSlicesDialog";
import {MovieTimelineDialog,type MovieClip,type MovieProject} from "./MovieTimelineDialog";

type Props={doc:DocumentSnapshot;busy:boolean;close:()=>void;edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>};
const bound=(doc:DocumentSnapshot)=>({document:doc.document,incarnation:doc.incarnation,expectedSession:doc.session!,baseRevision:doc.revision});
const localKey=(doc:DocumentSnapshot,feature:string)=>"nc."+feature+"."+(doc.path||doc.session+"/"+doc.document+"/"+doc.incarnation);

export function Slices({doc,close,busy,edit}:Props){
  const [preview,set]=useState(""),[error,report]=useState("");
  useEffect(()=>{
    let alive=true;
    void (async()=>{
      const scale=Math.max(.0501,Math.min(1,1600/Math.max(doc.width,doc.height)));
      if(doc.width*scale>4096||doc.height*scale>4096)throw Error("This canvas is too large for a slice preview.");
      const {meta,pixels}=await readProjectionTile({...bound(doc),x:0,y:0,width:Math.ceil(doc.width*scale),height:Math.ceil(doc.height*scale),scale});
      const canvas=document.createElement("canvas");canvas.width=meta.width;canvas.height=meta.height;
      canvas.getContext("2d")!.putImageData(new ImageData(new Uint8ClampedArray(pixels),meta.width,meta.height),0,0);
      if(alive)set(canvas.toDataURL());
    })().catch(e=>{if(alive)report(String(e))});
    return ()=>{alive=false};
  },[doc]);
  if(!preview)return <ToolDialog close={close} title="Web Slices">{error||"Preparing preview…"}</ToolDialog>;
  return <WebSlicesDialog width={doc.width} height={doc.height} preview={preview} initial={doc.webSlices??[]} busy={busy}
    onClose={close} onSave={slices=>edit("document.slices",{slices})}
    onCompare={slice=>invoke("web_regions",{...bound(doc),regions:[slice]})}
    onExport={async regions=>{
      const destDir=await open({directory:true,title:"Export slices"});
      if(!destDir)return "";
      const paths=await invoke<string[]>("web_regions",{...bound(doc),regions,destDir});
      return paths.length+" to "+destDir;
    }}/>;
}

export function PhotoshopHandoff({doc,close,busy,openPaths}:Props&{openPaths:(paths:string[])=>Promise<void>}){
  const key=localKey(doc,"exchange");
  const [file,set]=useState(()=>localStorage.getItem(key)||"");
  const needsLarge=Math.max(doc.width,doc.height)>30000;
  const [large,toggle]=useState(needsLarge);
  const [bitDepth,setDepth]=useState(/^(float|half)/.test(doc.precision)?32:doc.precision.startsWith("u16")?16:8);
  const [error,tell]=useState(""),[working,lock]=useState(false);
  const disabled=busy||working;
  async function run(fn:()=>Promise<void>){
    lock(true);tell("");try{await fn()}catch(e){tell(String(e))}finally{lock(false)}
  }
  async function send(){
    const destDir=await open({directory:true,title:"Save a new layered exchange copy"});
    if(!destDir)return;
    const path=await invoke<string>("photoshop_handoff",{...bound(doc),destDir,large,bitDepth});
    set(path);localStorage.setItem(key,path);
  }
  async function receive(path?:string){
    const chosen=path??await open({filters:[{name:"Photoshop",extensions:["psd","psb"]}]});
    if(chosen){close();await openPaths([chosen]);}
  }
  return <ToolDialog title="Photoshop Handoff" busy={disabled} close={close}>
    <p>Send a new layered copy to Photoshop on this Mac. Run installed plug-ins, place assets from Libraries or share for review there.</p>
    <p>Keep the XCF master. Some effects, text and linked content can change during conversion.</p>
    <label><input type="checkbox" checked={large} disabled={disabled||needsLarge} onChange={e=>toggle(e.target.checked)}/> Large document (PSB)</label>
    <label>Bits per channel <select className="text-input" disabled={disabled} value={bitDepth} onChange={e=>setDepth(Number(e.target.value))}>
      <option value={8}>8-bit</option><option value={16}>16-bit</option><option value={32}>32-bit float</option>
    </select></label>
    <PsdCompatibility doc={doc} bitDepth={bitDepth}/>
    <button className="btn btn-primary" disabled={disabled} onClick={()=>void run(send)}>Save copy and open in Photoshop…</button>
    <p>Save your changes in Photoshop, then open the returned file as a separate document.</p>
    {file&&<><output style={{overflowWrap:"anywhere"}}>{file}</output>
      <button className="btn btn-secondary" disabled={disabled} onClick={()=>void run(()=>receive(file))}>Open saved copy</button></>}
    <button className="btn btn-secondary" disabled={disabled} onClick={()=>void run(()=>receive())}>Choose returned file…</button>
    {working&&<output role="status">Preparing document…</output>}{error&&<output role="alert">{error}</output>}
  </ToolDialog>;
}

export function Movie({doc,close}:Props){
  const key=localKey(doc,"timeline");
  const [project]=useState<MovieProject>(()=>{
    try{const stored=JSON.parse(localStorage.getItem(key)??"null");if(stored&&Array.isArray(stored.clips))return stored;}catch{/* Start a new timeline. */}
    return {clips:[],width:1920,height:1080,fps:30};
  });
  return <MovieTimelineDialog initial={project} onClose={close} onSave={async p=>localStorage.setItem(key,JSON.stringify(p))}
    onChoose={async kind=>{
      const selected=await open({multiple:true,filters:[{name:kind==="audio"?"Audio":"Video",extensions:kind==="audio"?["wav","m4a","mp3","flac","aac","aiff","ogg"]:["mp4","mov","m4v","webm","mkv","avi"]}]});
      const clips:MovieClip[]=[];
      if((selected?.length??0)>24)throw Error("Choose up to 24 clips.");
      for(const path of selected??[]){
        const duration=await invoke<number>("movie_probe",{path,kind});
        clips.push({path,kind,duration,id:crypto.randomUUID(),name:path.split(/[\\/]/).pop()||kind,start:0,end:Math.min(duration,600),offset:0,volume:1,fade:0});
      }
      return clips;
    }}
    onRender={async (project,preview,report)=>{
      const destPath=preview?null:await save({defaultPath:"Sequence.mp4",filters:[{name:"MPEG-4",extensions:["mp4"]}]});
      if(!preview&&!destPath)return "";
      const jobId = crypto.randomUUID();
      const progress = new Channel<number>();
      progress.onmessage = pct => report(pct, () => invoke<void>("movie_cancel", {jobId}));
      return invoke<string>("movie_render", {project, destPath, jobId, progress});
    }}/>;
}
