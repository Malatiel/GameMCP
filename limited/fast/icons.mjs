// Read-only icon recognition for a single trusted game. Only lossy paired
// contrast features and the standard perceptual hash survive a request.
import {createHash} from "node:crypto";
import {setImmediate as yieldTurn} from "node:timers/promises";
import {fingerprints,similarity,validPrint} from "./fingerprints.mjs";

const ttl=30*86400000,limit=32,maxArea=9000000;
const size=n=>Number.isSafeInteger(n)&&n>=1&&n<=32767;
const side=n=>size(n)&&n>=12&&n<=256;
const token=id=>typeof id==="string"&&/^[a-f0-9]{24}$/.test(id);
const valid=r=>token(r?.id)&&side(r.w)&&side(r.h)&&size(r.view)&&Number.isSafeInteger(r.at)&&r.at>0&&
  validPrint(r.hash)&&typeof r.pairs==="string"&&/^[a-f0-9]{64}$/.test(r.pairs);
const review=reason=>({state:"review",reason});

// A summed-area table makes both the stride and the sample size independent
// of the visual density of a scene. 9 million * 255 fits in a Uint32.
function integral(rgb,width,height){
  const pitch=width+1,sums=new Uint32Array(pitch*(height+1));
  for(let y=1,p=0;y<=height;y++){
    let row=0;
    for(let i=y*pitch+1,end=i+width;i<end;i++,p+=3){
      row+=(rgb[p]+2*rgb[p+1]+rgb[p+2])>>2;
      sums[i]=row+sums[i-pitch];
    }
  }
  return sums;
}

// Partition an 8x8 grid into disjoint pairs, storing a coarse signed
// brightness difference for each. The order is part of the persisted format.
function grid(width,height,pitch){
  function cell(i){
    const x=i%8,y=i>>3;
    const a=Math.round(x*width/8),b=Math.round(y*height/8);
    const c=Math.round((x+1)*width/8),d=Math.round((y+1)*height/8);
    return {tl:b*pitch+a,tr:b*pitch+c,bl:d*pitch+a,br:d*pitch+c,area:(c-a)*(d-b)};
  }
  return Array.from({length:32},(_,i)=>({a:cell(i*2),b:cell((i*13+7)%32*2+1)}));
}

function mean(sum,index,c){
  return (sum[index+c.br]-sum[index+c.tr]-sum[index+c.bl]+sum[index+c.tl])/c.area;
}
const contrast=(sum,index,pair)=>mean(sum,index,pair.a)-mean(sum,index,pair.b);
function learnFeatures(sum,width,height){
  const pairs=grid(width,height,width+1).map(pair=>Math.round(contrast(sum,0,pair)/4));
  if(pairs.filter(v=>Math.abs(v)>=6).length<5)return;
  return Buffer.from(pairs.map(v=>v+128)).toString("hex");
}

function score(sum,index,pairs,budget){
  let error=0;
  for(const p of pairs){
    const d=contrast(sum,index,p)-p.target;
    error+=d*d;
    if(error>budget)return Infinity;
  }
  return error;
}
function clustered(a,b){
  return Math.abs(a.x+a.width/2-b.x-b.width/2)<Math.min(a.width,b.width)*0.4&&
    Math.abs(a.y+a.height/2-b.y-b.height/2)<Math.min(a.height,b.height)*0.4;
}

async function candidates(entry,area,sum,io,stats){
  const {width:w,height:h}=area,pitch=w+1;
  const target=Array.from(Buffer.from(entry.pairs,"hex"),v=>(v-128)*4);
  const energy=target.reduce((s,n)=>s+n*n,0);
  if(!energy)return review("low-detail");
  const matches=[],sizes=new Set();
  for(const scale of [1,io.height/entry.view,0.5,2/3,0.75,1.25,1.5,2]){
    const width=Math.round(entry.w*scale),height=Math.round(entry.h*scale);
    if(scale<0.5||scale>2||Math.min(width,height)<12||width>w||height>h)continue;
    const key=width+"x"+height;
    if(sizes.has(key))continue;
    sizes.add(key);
    const pairs=grid(width,height,pitch).map((p,i)=>({...p,target:target[i]}))
      .sort((a,b)=>Math.abs(b.target)-Math.abs(a.target));
    const first=pairs[0],step=Math.max(1,Math.floor(Math.min(width,height)/14));
    const nx=Math.ceil((w-width)/step),ny=Math.ceil((h-height)/step);
    stats.positions+=(nx+1)*(ny+1);
    if(stats.positions>32000000)return review("narrow-search");
    for(let j=0;j<=ny;j++){
      if(j%128===0){
        await yieldTurn();
        io.check?.();
      }
      const y=Math.min(j*step,h-height);
      for(let i=0;i<=nx;i++){
        const x=Math.min(i*step,w-width),pos=y*pitch+x;
        if(Math.abs(contrast(sum,pos,first)-first.target)>Math.abs(first.target)*0.70)continue;
        if(!Number.isFinite(score(sum,pos,pairs,energy*0.34)))continue;
        // Refine each promising coarse hit on the native pixel grid.
        const radius=Math.floor(step/2);
        if((stats.refined+=(radius*2+1)**2)>150000)return review("narrow-search");
        let best;
        for(let v=Math.max(0,y-radius);v<=Math.min(h-height,y+radius);v++){
          for(let u=Math.max(0,x-radius);u<=Math.min(w-width,x+radius);u++){
            const error=score(sum,v*pitch+u,pairs,best?.error??energy*0.17);
            if(error<(best?.error??Infinity))best={x:u,y:v,width,height,error};
          }
        }
        if(!best)continue;
        const old=matches.findIndex(m=>clustered(m,best));
        if(old<0)matches.push(best);
        else if(best.error<matches[old].error)matches[old]=best;
        if(matches.length>64)return review("narrow-search");
      }
    }
  }
  return {boxes:matches.map(({x,y,width,height})=>({x,y,width,height}))};
}

async function pixels(io,region){
  io.check?.();
  const png=await io.read(region);
  const {data,info}=await io.sharp(png,{limitInputPixels:maxArea}).flatten({background:"black"})
    .toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  io.check?.();
  if(info.width!==region.width||info.height!==region.height||info.channels!==3)
    throw Error("Icon capture dimensions changed");
  return data;
}

// Normalize before hashing so the 16x16 feature grid still has sub-cell
// contrast for small icons. Keep only the selected rectangles in the pipeline.
async function signature(io,area,rgb,box){
  io.check?.();
  const raw={width:area.width,height:area.height,channels:3};
  const frame=io.sharp(rgb,{raw});
  if(box)frame.extract({left:box.x,top:box.y,width:box.width,height:box.height});
  const png=await frame.resize(96,96,{fit:"fill"}).png().toBuffer();
  return (await fingerprints(png,io)).scene;
}

// Re-read the selected pixels after the search. No observation here can
// authorize an input, even when both frames are identical.
async function stable(io,region,area,rgb){
  const next=await pixels(io,region);
  const row=region.width*3;
  for(let i=0;i<region.height;i++){
    const start=((i+region.y-area.y)*area.width+region.x-area.x)*3;
    if(!next.subarray(i*row,(i+1)*row).equals(rgb.subarray(start,start+row)))return false;
  }
  return true;
}

export async function icon(arg,io){
  const {profiles,width,height,patch}=io;
  const {id,learn=false}=arg.icon??{};
  if(!profiles||!patch)return {state:"disabled"};
  if(typeof id!=="string"||!/^[a-z][a-z0-9._-]{0,39}$/.test(id)||typeof learn!=="boolean")
    throw Error("Invalid icon request");
  const area=arg.region??{x:0,y:0,width,height};
  if(!size(width)||!size(height)||![area.x,area.y].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !size(area.width)||!size(area.height)||area.x+area.width>width||area.y+area.height>height||
    (learn&&(!arg.region||!side(area.width)||!side(area.height))))
    throw Error("Invalid icon region");
  io.check?.();
  const key=createHash("sha256").update(JSON.stringify([profiles.game,patch,id])).digest("hex").slice(0,24);
  const now=Date.now(),{data:raw,revision,warning}=profiles.read();
  const data=raw??{schema:1,screens:[]},list=data.icons??[];
  if(warning||data.schema!==1||!Array.isArray(data.screens)||!Array.isArray(list)||list.length>limit||
    !list.every(valid)||new Set(list.map(e=>e.id)).size!==list.length)
    return {state:"unavailable",warning:warning??"Malformed icon profile"};
  const keep=list.filter(r=>r.at<=now&&now-r.at<ttl);
  const entry=keep.find(r=>r.id===key);
  if(!learn&&!entry)return {state:"unknown"};
  if(area.width*area.height>maxArea)return review("narrow-search");
  const rgb=await pixels(io,area);
  const sum=integral(rgb,area.width,area.height);
  if(learn){
    const pairs=learnFeatures(sum,area.width,area.height);
    if(!pairs)return review("low-detail");
    const hash=await signature(io,area,rgb);
    if(!validPrint(hash))return review("low-detail");
    if(!await stable(io,area,area,rgb))return review("changed");
    const row={id:key,at:now,view:height,w:area.width,h:area.height,pairs,hash};
    const icons=[row,...keep.filter(r=>r.id!==key)].slice(0,limit);
    io.check?.();
    const saved=profiles.commit(revision,{...data,icons});
    if(!saved.ok)return {state:"unavailable",warning:saved.warning};
    io.maintain?.();
    return {state:"learned",region:area};
  }
  const stats={positions:0,refined:0};
  const result=await candidates(entry,area,sum,io,stats);
  if(!result.boxes)return {...result,stats};
  if(!result.boxes.length)return {...review("missing"),stats};
  // Confirm morphology and colour with an independent, finer descriptor.
  const scored=[];
  for(const box of result.boxes){
    const hash=await signature(io,area,rgb,box);
    scored.push({box,score:similarity(entry.hash,hash)});
  }
  io.check?.();
  scored.sort((a,b)=>b.score-a.score);
  const best=scored[0];
  if(best.score<0.89)return {...review("missing"),stats};
  if(scored[1]?.score>=0.84)return {...review("ambiguous"),stats};
  const {x,y,width:w,height:h}=best.box;
  const region={x:x+area.x,y:y+area.y,width:w,height:h};
  if(!await stable(io,region,area,rgb))return {...review("changed"),stats};
  return {state:"located",region,similarity:best.score,stats};
}
