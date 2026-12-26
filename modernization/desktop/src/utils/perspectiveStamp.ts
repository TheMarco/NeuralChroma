// Perspective clone + decal rendering for the Vanishing Point tool.
//
// All geometry is plane-relative (unit-square UV): a plane is a convex
// quadrilateral in normalized layer coordinates and `plane()` from
// layerTransforms maps UV <-> layer space. Commit-time rendering samples the
// original full-resolution pixels with bilinear filtering and composites with
// straight-alpha "over", clipped to the unit square.
import {plane,type Point} from "./layerTransforms";

export type {Point};
export const MAX_DECAL_PIXELS=4096*4096;
export interface CloneStrokeUV{surface:number;srcU:number;srcV:number;startU:number;startV:number;points:Point[];size:number}
export interface DecalImage{data:Uint8ClampedArray;w:number;h:number}
export interface DecalPlacement{cu:number;cv:number;su:number;sv:number;opacity?:number}

export function assertDecalSize(w:number,h:number){
  if(!Number.isFinite(w)||!Number.isFinite(h)||w<1||h<1||w>16384||h>16384)
    throw Error("That image has an unusable size.");
  if(w*h>MAX_DECAL_PIXELS)throw Error("That image is too large (over 16 megapixels).");
}

export function downscaleToLimit(data:Uint8ClampedArray,w:number,h:number){
  if(w*h<=MAX_DECAL_PIXELS)return {data,w,h};
  const s=Math.sqrt(w*h/MAX_DECAL_PIXELS),nw=Math.max(1,Math.floor(w/s)),nh=Math.max(1,Math.floor(h/s));
  const out=new Uint8ClampedArray(nw*nh*4);
  for(let y=0;y<nh;y++)for(let x=0;x<nw;x++){
    const sx=Math.min(w-1,Math.floor(x*s)),sy=Math.min(h-1,Math.floor(y*s));
    out.set(data.subarray((sy*w+sx)*4,(sy*w+sx)*4+4),(y*nw+x)*4);
  }
  return {data:out,w:nw,h:nh};
}

export function bilinearSample(src:Uint8ClampedArray|Float32Array,w:number,h:number,x:number,y:number){
  const x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0;
  let r=0,g=0,b=0,a=0;
  for(let j=0;j<2;j++)for(let i=0;i<2;i++){
    const xx=Math.min(w-1,Math.max(0,x0+i)),yy=Math.min(h-1,Math.max(0,y0+j));
    const k=(yy*w+xx)*4,weight=(i?fx:1-fx)*(j?fy:1-fy);
    r+=src[k]*weight;g+=src[k+1]*weight;b+=src[k+2]*weight;a+=src[k+3]*weight;
  }
  return [r,g,b,a] as const;
}

function over(dst:Uint8ClampedArray,i:number,r:number,g:number,b:number,a:number,opacity=1){
  const sA=Math.min(1,Math.max(0,a/255))*opacity,dA=dst[i+3]/255;
  const outA=sA+dA*(1-sA);
  if(outA<=0){dst[i+3]=0;return}
  dst[i]=(r*sA+dst[i]*dA*(1-sA))/outA;
  dst[i+1]=(g*sA+dst[i+1]*dA*(1-sA))/outA;
  dst[i+2]=(b*sA+dst[i+2]*dA*(1-sA))/outA;
  dst[i+3]=outA*255;
}

// Stamp one clone dab: every destination pixel near (u,v) copies the source
// pixel at the same relative offset from the sample point.
function stampDab(dst:Uint8ClampedArray,dw:number,dh:number,src:Uint8ClampedArray|Float32Array,sw:number,sh:number,
  project:(u:number,v:number)=>Point,unproject:(x:number,v2:number)=>Point,
  srcU:number,srcV:number,u:number,v:number,radius:number,opacity:number){
  const l=Math.max(0,u-radius),r=Math.min(1,u+radius),t=Math.max(0,v-radius),b=Math.min(1,v+radius);
  const bounds=[project(l,t),project(r,t),project(l,b),project(r,b)];
  const xs=bounds.map(q=>q[0]*dw),ys=bounds.map(q=>q[1]*dh);
  const x0=Math.max(0,Math.floor(Math.min(...xs))),x1=Math.min(dw-1,Math.ceil(Math.max(...xs)));
  const y0=Math.max(0,Math.floor(Math.min(...ys))),y1=Math.min(dh-1,Math.ceil(Math.max(...ys)));
  for(let y=y0;y<=y1;y++)for(let x=x0;x<=x1;x++){
    const [pu,pv]=unproject((x+.5)/dw,(y+.5)/dh);
    if(!(pu>=0&&pu<=1&&pv>=0&&pv<=1))continue;
    const du=Math.hypot(pu-u,pv-v);
    if(du>radius)continue;
    const sourceU=srcU+pu-u,sourceV=srcV+pv-v;
    if(sourceU<0||sourceU>1||sourceV<0||sourceV>1)continue;
    const fade=1-du/radius,[sx,sy]=project(sourceU,sourceV),su=sx*sw,sv=sy*sh;
    if(!(su>=0&&su<sw&&sv>=0&&sv<sh))continue;
    const [r,g,b,a]=bilinearSample(src,sw,sh,su-.5,sv-.5);
    if(a>0.5)over(dst,(y*dw+x)*4,r,g,b,a,fade*opacity);
  }
}

export function renderCloneInto(dst:Uint8ClampedArray,dw:number,dh:number,
  src:Uint8ClampedArray|Float32Array,sw:number,sh:number,
  corners:Point[],stroke:CloneStrokeUV,opacity=1){
  const p=plane(corners);
  if(!p)return;
  for(const [u,v] of stroke.points)
    stampDab(dst,dw,dh,src,sw,sh,p.project,p.unproject,stroke.srcU+u-stroke.startU,stroke.srcV+v-stroke.startV,u,v,stroke.size,opacity);
}

export function renderDecalInto(dst:Uint8ClampedArray,dw:number,dh:number,
  corners:Point[],decal:DecalImage,at:DecalPlacement){
  const p=plane(corners);
  if(!p)return;
  const u0=Math.max(0,at.cu-at.su/2),u1=Math.min(1,at.cu+at.su/2),v0=Math.max(0,at.cv-at.sv/2),v1=Math.min(1,at.cv+at.sv/2);
  const c00=p.project(u0,v0),c10=p.project(u1,v0),c01=p.project(u0,v1),c11=p.project(u1,v1);
  const minX=Math.max(0,Math.floor(Math.min(c00[0],c10[0],c01[0],c11[0])*dw));
  const maxX=Math.min(dw-1,Math.ceil(Math.max(c00[0],c10[0],c01[0],c11[0])*dw));
  const minY=Math.max(0,Math.floor(Math.min(c00[1],c10[1],c01[1],c11[1])*dh));
  const maxY=Math.min(dh-1,Math.ceil(Math.max(c00[1],c10[1],c01[1],c11[1])*dh));
  for(let y=minY;y<=maxY;y++)for(let x=minX;x<=maxX;x++){
    const [pu,pv]=p.unproject((x+.5)/dw,(y+.5)/dh);
    if(!(pu>=0&&pu<=1&&pv>=0&&pv<=1))continue;
    const du=(pu-at.cu)/at.su+.5,dv=(pv-at.cv)/at.sv+.5;
    if(!(du>=0&&du<=1&&dv>=0&&dv<=1))continue;
    const [r,g,b,a]=bilinearSample(decal.data,decal.w,decal.h,du*(decal.w-1),dv*(decal.h-1));
    if(a>0.5)over(dst,(y*dw+x)*4,r,g,b,a,at.opacity??1);
  }
}
