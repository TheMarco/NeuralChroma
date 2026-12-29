// @vitest-environment jsdom
import {describe,expect,it,vi} from "vitest";
import {act} from "react";
import {createRoot} from "react-dom/client";
import {registerLayers} from "../utils/registerLayers";
import {inverseRegistration,alignment,pinMap,portraitMap,plane,remap,type Point} from "../utils/layerTransforms";
import {composeTip} from "../components/BrushBuilder";
import {TypeStylesDialog} from "../components/TypeStylesDialog";
import {SmartPlacement} from "../components/SmartPlacement";
import type {LayerNode} from "../protocol";
import {PathEditorDialog} from "../components/PathEditorDialog";

describe("Production tools",()=>{
  it("keeps fixed pins, moves the requested source and preserves extended-range color",()=>{
    const map=pinMap([{x:1,y:0,toX:2,toY:0},{x:0,y:0,toX:0,toY:0}],1);
    expect(map(0,0)).toEqual([0,0]);
    expect(map(2,0)).toEqual([1,0]);
    const src=new Float32Array([0,0,0,1,2,-1,.5,1,0,0,0,0]);
    expect(Array.from(remap(src,3,1,map).slice(8))).toEqual([2,-1,.5,1]);
  });
  it("constrains pins exactly on the triangular mesh and rotates nearby pixels",()=>{
    const map=pinMap([{x:17,y:22,toX:20,toY:25,angle:90},{x:83,y:71,toX:83,toY:71}],1.5,100,100);
    expect(map(20,25)).toEqual([17,22]);
    expect(map(83,71)).toEqual([83,71]);
    expect(map(22,25)[1]).toBeCloseTo(20,1);
  });
  it("registers rotated and perspective-shifted detail at the reference resolution",()=>{
    const w=340,h=280,rgba8=new Uint8ClampedArray(w*h*4);
    let seed=82;
    const random=()=>((seed=Math.imul(seed,1664525)+1013904223)>>>0)/4294967296;
    for(let k=0;k<550;k++){
      const x=Math.floor(random()*(w-18)),y=Math.floor(random()*(h-18));
      const gray=Math.round(random()*250),size=4+Math.floor(random()*12);
      for(let i=0;i<size;i++)for(let j=0;j<size;j++)rgba8.set([gray,gray,gray,255],4*((y+j)*w+x+i));
    }
    for(const mode of ["similarity","perspective"] as const){
      const matrix=mode==="similarity"?[1.02,-.13,12,.13,1.02,-22,0,0,1]:[1.03,.025,4,-.01,1.01,8,.00014,.00004,1];
      const image=remap(rgba8,w,h,inverseRegistration(matrix)) as Uint8ClampedArray;
      const result=registerLayers({rgba8:image,w,h},{rgba8,w,h},mode);
      const fromOriginal=inverseRegistration(result.matrix);
      const fromWarp=inverseRegistration(matrix);
      for(const pt of [[91,86],[190,199],[254,111]] as Point[]){
        const [x,y]=fromWarp(...fromOriginal(...pt));
        expect(Math.hypot(x-pt[0],y-pt[1])).toBeLessThan(3);
      }
    }
  });
  it("maps the perspective grid in both directions and rejects crossed edges",()=>{
    const pts:Point[]=[[.15,.32],[.9,.2],[.7,.92],[.3,.98]];
    const p=plane(pts)!;
    const [x,y]=p.unproject(...p.project(.55,.26));
    expect(x).toBeCloseTo(.55);expect(y).toBeCloseTo(.26);
    expect(plane([pts[0],pts[2],pts[1],pts[3]])).toBeUndefined();
  });
  it("accepts mirrored Smart Object corners and rejects crossed edges",async()=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    Object.assign(HTMLDialogElement.prototype,{showModal:vi.fn()});
    const div=document.createElement("div"),root=createRoot(div);
    const edit=vi.fn(async()=>{});
    const show=async(quad:number[])=>{
      const layer={id:"layer-1",width:64,height:40,name:"Card",smartObject:{quad}} as LayerNode;
      await act(async()=>root.render(<SmartPlacement key={quad.join()} layer={layer} edit={edit} busy={false} close={()=>{}}/>));
      return div.querySelector<HTMLButtonElement>(".btn-primary")!;
    };
    try {
      const quad=[1,0,0,0,0,1,1,1];
      const apply=await show(quad);
      expect(apply.disabled).toBe(false);
      await act(async()=>apply.click());
      expect(edit).toHaveBeenCalledWith("smart.resize",expect.objectContaining({quad}));
      expect((await show([0,0,1,1,1,0,0,1])).disabled).toBe(true);
    } finally {
      await act(async()=>root.unmount());
      vi.unstubAllGlobals();
    }
  });
  it("limits face edits to the selected landmarks",()=>{
    const map=portraitMap({faceBox:[0,0,100,100],leftEyeBox:[10,20,12,8]},60,0,0);
    expect(map(20,24)[0]).toBeLessThan(20);
    expect(map(80,24)).toEqual([80,24]);
  });
  it("finds a layer translation and declines a uniform image",()=>{
    const raster=(offset:number)=>{
      const rgba8=new Uint8ClampedArray(80*80*4);
      for(let y=20;y<49;y++)for(let x=16;x<42;x++)
        rgba8.set([x*3,y,90,255],(y*80+x+offset)*4);
      return {w:80,h:80,rgba8};
    };
    expect(alignment(raster(0),raster(7))).toMatchObject({dx:7,dy:0});
    const flat=raster(0);flat.rgba8.fill(255);
    expect(()=>alignment(flat,flat)).toThrow("No reliable");
  });
  it("multiplies sampled tips and repeats texture deterministically",()=>{
    const base={mask:"/////w==",width:4,height:1};
    const second={mask:"/wA=",width:2,height:1};
    expect([...composeTip(base,second,2,1,0,false)]).toEqual([255,0,255,0]);
    expect(composeTip(base,second,2,1,.5,false)).toEqual(composeTip(base,second,2,1,.5,false));
  });
  it("subdivides a Bezier and submits the updated geometry",async()=>{
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT",true);
    Object.assign(HTMLDialogElement.prototype,{showModal:vi.fn()});
    const div=document.createElement("div"),root=createRoot(div);
    const apply=vi.fn(async()=>{});
    const click=async(pattern:RegExp)=>{
      const btn=Array.from(div.querySelectorAll("button")).find(b=>pattern.test(b.textContent??""));
      expect(btn).toBeTruthy();
      await act(async()=>btn!.click());
    };
    await act(async()=>root.render(<PathEditorDialog name="Line" width={100} height={50} closed={false} busy={false}
      points={[0,100].map(x=>({x,y:25,handleInX:x,handleInY:25,handleOutX:x,handleOutY:25}))} onClose={()=>{}} onApply={apply}/>));
    await click(/midpoint/i);await click(/apply/i);
    expect(apply).toHaveBeenCalledWith([expect.anything(),expect.objectContaining({x:50,y:25}),expect.anything()],false);
    const run=vi.fn(async()=>{});
    await act(async()=>root.render(<TypeStylesDialog styles={[]} active={{id:"layer-10",name:"Lead",font:"Sans",fontSize:20,colorHex:"#000000"}} busy={false}
      onClose={()=>{}} onRun={run}/>));
    const input=div.querySelector<HTMLInputElement>("#ts-name")!;
    await act(async()=>{Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,"value")!.set!.call(input,"Headline");input.dispatchEvent(new Event("input",{bubbles:true}))});
    await click(/create and link/i);
    expect(run).toHaveBeenCalledWith(expect.objectContaining({name:"Headline",layerId:"layer-10",action:"create"}));
    await act(async()=>root.unmount());
    vi.unstubAllGlobals();
  });
});
