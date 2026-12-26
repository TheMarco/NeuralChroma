import type { WarpPin } from "../components/PinWarpDialog";

export type Point=[number,number];
export type Remap=(x:number,y:number)=>Point;
export type Box=[number,number,number,number];
export type Face={faceBox:Box;leftEyeBox?:Box;rightEyeBox?:Box;lipsBox?:Box;noseBox?:Box};
export function pinMap(pins:WarpPin[],stiffness:number,width?:number,height?:number):Remap {
  const handles=pins.map(p=>({...p,c:Math.cos((p.angle??0)*Math.PI/180),s:Math.sin((p.angle??0)*Math.PI/180)}));
  const sample:Remap=(x,y)=>{
    let total=0,u=0,v=0;
    for(const p of handles){
      const dx=x-p.toX,dy=y-p.toY,d=dx*dx+dy*dy;
      if(d<1e-8)return [p.x,p.y];
      const weight=stiffness===1?1/d:Math.pow(d,-stiffness);
      total+=weight;
      u+=(p.x+p.c*dx+p.s*dy)*weight;
      v+=(p.y-p.s*dx+p.c*dy)*weight;
    }
    return total?[u/total,v/total]:[x,y];
  };
  if(!width||!height||pins.length<2)return sample;
  // Pin coordinates are mesh vertices, so the constraints are exact at every zoom.
  const axis=(length:number,values:number[])=>Array.from(new Set([...values,
    ...Array.from({length:49},(_,i)=>length*i/48)])).sort((a,b)=>a-b);
  const xs=axis(width,pins.map(p=>p.toX)),ys=axis(height,pins.map(p=>p.toY));
  const mesh=ys.map(y=>xs.map(x=>sample(x,y)));
  function cell(axis:number[],v:number){
    let lo=0,hi=axis.length-1;
    while(lo+1<hi){const mid=(lo+hi)>>1;if(v<axis[mid])hi=mid;else lo=mid}
    return lo;
  }
  return (x,y)=>{
    const i=cell(xs,x),j=cell(ys,y),u=(x-xs[i])/(xs[i+1]-xs[i]),v=(y-ys[j])/(ys[j+1]-ys[j]);
    const a=mesh[j][i],b=mesh[j+1][i+1],c=u>v?mesh[j][i+1]:mesh[j+1][i];
    const wa=1-Math.max(u,v),wb=Math.min(u,v),wc=Math.abs(u-v);
    return [a[0]*wa+b[0]*wb+c[0]*wc,a[1]*wa+b[1]*wb+c[1]*wc];
  };
}
export function portraitMap(face:Face,eyes:number,mouth:number,jaw:number,rightEye=eyes,nose=0,forehead=0,smile=0):Remap{
  const [fx,fy,fw,fh]=face.faceBox;
  const zones:[number,number,number,number,number,number][]=[];
  function add(box:Box|undefined,strength:number,aspect:number){
    if(!box||!strength)return;
    const [x,y,w,h]=box;
    zones.push([x+w/2,y+h/2,Math.max(2,w*1.4),Math.max(h,w*0.8),strength/250,aspect]);
  }
  add(face.leftEyeBox,eyes,1);add(face.rightEyeBox,rightEye,1);add(face.noseBox,nose,0.3);add(face.lipsBox,mouth,0.3);
  if(jaw)zones.push([fx+fw/2,fy+fh*0.8,fw*0.88,fh*0.46,jaw/280,0]);
  return (x,y)=>{
    let sx=x,sy=y;
    for(const [cx,cy,rx,ry,s,a] of zones){
      const dx=x-cx,dy=y-cy,r=(dx/rx)**2+(dy/ry)**2;
      if(r<1){const f=s*(1-r)**2;sx-=f*dx;sy-=f*dy*a}
    }
    if(forehead){
      const r=((x-fx-fw/2)/(fw*.67))**2+((y-fy-fh*.17)/(fh*.36))**2;
      if(r<1)sy+=fh*forehead*.0008*(1-r)**2;
    }
    if(smile&&face.lipsBox){
      const [lx,ly,lw,lh]=face.lipsBox;
      const r=((Math.abs(x-lx-lw/2)-lw*.44)/Math.max(1,lw*.46))**2+((y-ly-lh/2)/Math.max(1,lw*.48))**2;
      if(r<1)sy+=lw*smile*.0015*(1-r)**2;
    }
    return [sx,sy];
  }
}

// Map in native layer coordinates. Filter straight-alpha data in premultiplied form.
export function remap(src:Uint8ClampedArray|Float32Array,w:number,h:number,fn:Remap,scaleX=1,scaleY=1,outW=w,outH=h){
  const count=outW*outH*4;
  const out=src instanceof Float32Array?new Float32Array(count):new Uint8ClampedArray(count);
  for(let y=0;y<outH;y++)for(let x=0;x<outW;x++){
    const [mx,my]=fn(x*scaleX,y*scaleY),u=mx/scaleX,v=my/scaleY;
    if(!(u>-1&&u<w&&v>-1&&v<h))continue;
    const x0=Math.floor(u),y0=Math.floor(v),i=(y*outW+x)*4;
    let alpha=0;
    for(let yy=y0;yy<=y0+1;yy++)for(let xx=x0;xx<=x0+1;xx++){
      if(xx<0||xx>=w||yy<0||yy>=h)continue;
      const j=(yy*w+xx)*4;
      alpha+=src[j+3]*(1-Math.abs(xx-u))*(1-Math.abs(yy-v));
    }
    if(alpha>0){
      out[i+3]=alpha;
      for(let c=0;c<3;c++){
        let v0=0;
        for(let yy=y0;yy<=y0+1;yy++)for(let xx=x0;xx<=x0+1;xx++){
          if(xx<0||xx>=w||yy<0||yy>=h)continue;
          const j=(yy*w+xx)*4;
          v0+=src[j+c]*src[j+3]*(1-Math.abs(xx-u))*(1-Math.abs(yy-v));
        }
        out[i+c]=v0/alpha;
      }
    }
  }
  return out;
}

// Unit square to a convex quadrilateral and its projective inverse.
export function plane(points:Point[]) {
  if(points.length!==4)return;
  const cross=points.map(([x,y],i)=>{
    const [u,v]=points[(i+1)%4],[s,t]=points[(i+2)%4];
    return (u-x)*(t-y)-(v-y)*(s-x);
  });
  if(!cross.every(c=>c>1e-7)&&!cross.every(c=>c< -1e-7))return;
  const [[x0,y0],[x1,y1],[x2,y2],[x3,y3]]=points;
  const u=x1-x2,v=x3-x2,w=x0-x1+x2-x3,p=y1-y2,q=y3-y2,r=y0-y1+y2-y3;
  const g=(w*q-v*r)/(u*q-v*p),h=(u*r-w*p)/(u*q-v*p);
  const a=x1-x0+g*x1,b=x3-x0+h*x3,c=y1-y0+g*y1,d=y3-y0+h*y3;
  const project:Remap=(x,y)=>[(a*x+b*y+x0)/(g*x+h*y+1),(c*x+d*y+y0)/(g*x+h*y+1)];
  const unproject:Remap=(x,y)=>{
    const A=a-x*g,B=b-x*h,C=c-y*g,D=d-y*h,det=A*D-B*C;
    return [((x-x0)*D-(y-y0)*B)/det,((y-y0)*A-(x-x0)*C)/det];
  };
  return {project,unproject};
}

type Raster={rgba8:Uint8ClampedArray;w:number;h:number};
// Coarse-to-fine normalized cross-correlation. Penalize small overlaps.
export function alignment(moving:Raster,reference:Raster){
  const max=Math.max(moving.w,moving.h,reference.w,reference.h);
  function lum(img:Raster,x:number,y:number){
    const i=(y*img.w+x)*4,p=img.rgba8;
    return (p[i]*0.21+p[i+1]*0.72+p[i+2]*0.07+32)*p[i+3]/255;
  }
  let dx=0,dy=0,score=-Infinity;
  for(let stride=2**Math.max(0,Math.ceil(Math.log2(max/64))),first=true;stride>=1;stride/=2,first=false){
    const range=first?Math.ceil(max/stride*0.6):3;
    const step=Math.max(stride,Math.floor(max/220));
    let bx=dx,by=dy;
    score=-Infinity;
    for(let i=-range;i<=range;i++)for(let j=-range;j<=range;j++){
      const tx=dx+i*stride,ty=dy+j*stride;
      let a=0,b=0,aa=0,bb=0,ab=0,n=0;
      for(let y=Math.max(0,-ty);y<Math.min(moving.h,reference.h-ty);y+=step)
        for(let x=Math.max(0,-tx);x<Math.min(moving.w,reference.w-tx);x+=step){
          const l=lum(moving,x,y),m=lum(reference,x+tx,y+ty);
          a+=l;b+=m;aa+=l*l;bb+=m*m;ab+=l*m;n++;
        }
      const overlap=n*step*step/Math.min(moving.w*moving.h,reference.w*reference.h);
      if(n<12||overlap<0.35)continue;
      const denom=Math.sqrt(Math.max(0,n*aa-a*a)*Math.max(0,n*bb-b*b));
      if(denom<1e-5)continue;
      const s=(ab*n-a*b)/denom-0.04*(1-overlap);
      if(s>score){score=s;bx=tx;by=ty}
    }
    dx=bx;dy=by;
  }
  if(score<0.25)throw Error("No reliable match. Choose layers with shared detail.");
  return {dx,dy,score};
}

// Inverse sampling avoids holes when a forward homography enlarges pixels.
export function inverseRegistration([a,b,c,d,e,f,g,h,i]:number[]):Remap {
  const A=e*i-f*h,B=c*h-b*i,C=b*f-c*e,D=f*g-d*i,E=a*i-c*g,F=c*d-a*f,G=d*h-e*g,H=b*g-a*h,I=a*e-b*d;
  const det=a*A+b*D+c*G;
  if(!Number.isFinite(det)||Math.abs(det)<1e-9)throw Error("The fitted alignment is singular.");
  return (x,y)=>{
    const z=G*x+H*y+I;
    return Math.abs(z)<1e-8?[-1,-1]:[(A*x+B*y+C)/z,(D*x+E*y+F)/z];
  };
}
