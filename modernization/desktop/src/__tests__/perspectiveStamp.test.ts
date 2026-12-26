// @vitest-environment jsdom
import {describe,expect,it} from "vitest";
import {assertDecalSize,bilinearSample,downscaleToLimit,renderCloneInto,renderDecalInto,
  type DecalImage,type CloneStrokeUV,type Point} from "../utils/perspectiveStamp";

const FULL:Point[]=[[0,0],[1,0],[1,1],[0,1]];
function solid(w:number,h:number,r:number,g:number,b:number,a:number){
  const d=new Uint8ClampedArray(w*h*4);
  for(let i=0;i<w*h;i++)d.set([r,g,b,a],i*4);
  return d;
}

describe("perspectiveStamp",()=>{
  it("bilinearly interpolates between texels",()=>{
    const src=new Uint8ClampedArray([0,0,0,0, 100,0,0,255, 0,0,0,0, 100,0,0,255]);
    const [r,,,a]=bilinearSample(src,2,2,0.5,0);
    expect(r).toBeCloseTo(50,5);
    expect(a).toBeCloseTo(127.5,5);
  });
  it("warps a decal onto the plane with alpha over",()=>{
    const dst=solid(4,4,0,0,0,0);
    const decal:DecalImage={data:solid(2,2,200,40,10,255),w:2,h:2};
    renderDecalInto(dst,4,4,FULL,decal,{cu:.5,cv:.5,su:1,sv:1});
    expect(dst[3]).toBeGreaterThan(200);
    expect(dst[0]).toBeCloseTo(200,0);
  });
  it("clips decal pixels outside the plane",()=>{
    const dst=solid(4,4,0,0,0,0);
    const decal:DecalImage={data:solid(2,2,9,9,9,255),w:2,h:2};
    const right:Point[]=[[.6,0],[1,0],[1,1],[.6,1]];
    renderDecalInto(dst,4,4,right,decal,{cu:1.5,cv:.5,su:.1,sv:.5});
    expect(dst.slice(0)).toEqual(solid(4,4,0,0,0,0));
  });
  it("clones from a plane-relative sample offset",()=>{
    const w=8,h=8,src=new Uint8ClampedArray(w*h*4);
    src.set([255,255,255,255],(0*w+1)*4);
    const dst=new Uint8ClampedArray(w*h*4);
    const stroke:CloneStrokeUV={surface:0,srcU:1/8,srcV:1/16,startU:5/8,startV:1/16,points:[[5/8,1/16]],size:.09};
    renderCloneInto(dst,w,h,src,w,h,FULL,stroke);
    const near=(0*w+5)*4,far=(7*w+7)*4;
    expect(dst[near+3]).toBeGreaterThan(0);
    expect(dst[far+3]).toEqual(0);
  });
  it("ignores strokes on a degenerate plane",()=>{
    const dst=solid(4,4,1,2,3,4);
    const before=dst.slice(0);
    const stroke:CloneStrokeUV={surface:0,srcU:.1,srcV:.1,startU:.5,startV:.5,points:[[.5,.5]],size:.1};
    renderCloneInto(dst,4,4,solid(4,4,9,9,9,255),4,4,[[0,0],[1,1],[0,0],[1,1]],stroke);
    renderDecalInto(dst,4,4,[[0,0],[1,1],[0,0],[1,1]],{data:solid(1,1,9,9,9,255),w:1,h:1},{cu:.5,cv:.5,su:1,sv:1});
    expect(dst.slice(0)).toEqual(before);
  });
  it("rejects hostile image sizes and downscales huge decals",()=>{
    expect(()=>assertDecalSize(0,10)).toThrow();
    expect(()=>assertDecalSize(20000,10)).toThrow();
    expect(()=>assertDecalSize(5000,5000)).toThrow();
    const {data,w,h}=downscaleToLimit(solid(4,4,7,8,9,255),4,4);
    expect([w,h]).toEqual([4,4]);
    expect(data[0]).toEqual(7);
  });
});
