import {useState} from "react";
import type {LayerNode} from "../protocol";
import {controlFor, filtersFor, parseEdits, type LocalStep} from "../utils/localEdits";
import {ToolDialog} from "./DesignTools";

const examples=["Lift shadows 20%, reduce highlights 15%, then sharpen 45%",
  "Brighten 0.4 EV and warm up 25%", "Black and white, more contrast 15%", "Blur 3 px"];
export function DescribeEdit({close,busy,layer,edit}:{layer:LayerNode;close:()=>void;busy:boolean;
  edit:(cmd:string,args:Record<string,unknown>)=>Promise<void>}){
  const [phrase,write]=useState("");
  const [plan,update]=useState<LocalStep[]>([]);
  const [message,tell]=useState("");
  function propose(text:string) {
    write(text);tell("");
    try{update(parseEdits(text));}
    catch(e){update([]);tell(e instanceof Error?e.message:String(e));}
  }
  function move(i:number,dir:number){
    const next=plan.slice();[next[i],next[i+dir]]=[next[i+dir],next[i]];update(next);
  }
  return <ToolDialog title="Describe an edit" close={close} busy={busy}>
    <p className="meta-dim">Describe changes for “{layer.name}”. This local tool understands exposure, contrast, saturation, warmth, shadows, highlights, blur, sharpen and invert. Separate steps with commas.</p>
    <form className="nc-project-row" onSubmit={e=>{e.preventDefault();propose(phrase)}}>
      <input aria-label="Describe an edit" className="text-input" maxLength={512} autoFocus value={phrase} placeholder="Brighten 0.5 EV, then sharpen"
        onChange={e=>{write(e.target.value);update([]);tell("")}}/>
      <button className="btn btn-secondary" disabled={busy||!phrase.trim()}>Review steps</button>
    </form>
    {!plan.length&&examples.map(v=><button className="btn btn-secondary" key={v} disabled={busy} onClick={()=>propose(v)}>{v}</button>)}
    {plan.map((step,i)=>{
      const [title,min,max,interval,suffix]=controlFor(step);
      return <div key={i} className="nc-project-row"><div>
        <label htmlFor={"edit-step-"+i}>{i+1}. {title} {interval?step.value+suffix:""}</label>
        {!!interval&&<input style={{width:"100%"}} id={"edit-step-"+i} type="range" min={min} max={max} step={interval} value={step.value}
          onChange={e=>update(plan.map((s,j)=>i===j?{...s,value:e.target.valueAsNumber}:s))}/>}
        </div>
        <button className="btn btn-secondary" aria-label={"Move "+title+" up"} disabled={!i||busy} onClick={()=>move(i,-1)}>↑</button>
        <button className="btn btn-secondary" aria-label={"Move "+title+" down"} disabled={i===plan.length-1||busy} onClick={()=>move(i,1)}>↓</button>
        <button className="btn btn-secondary" disabled={busy} onClick={()=>update(plan.filter((_,j)=>j!==i))}>Remove</button>
      </div>;
    })}
    {message&&<span role="alert">{message}</span>}
    {!!plan.length&&<>
      <span className="meta-dim">Applied in the order shown. Adjust each filter later in Layers, save the stack in Filter Stacks or undo the whole edit in one step.</span>
      <button className="btn btn-primary" disabled={busy}
        onClick={()=>void edit("filter.applyStack",{layerId:layer.id,filters:filtersFor(plan)}).then(close).catch(e=>tell(String(e)))}>Apply editable filters</button>
    </>}
  </ToolDialog>;
}
