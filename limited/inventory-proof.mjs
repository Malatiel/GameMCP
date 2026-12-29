import {createHash} from "node:crypto";

// Private evidence for one independently verified survey. A matching source
// is only a prerequisite for re-observation. The caller still owns lifetime,
// context, trusted readings, occupancy and all transfer guards.
class Proof {
  #source;
  #hover;
  constructor(source,hover){
    this.#source=source;
    this.#hover=hover;
  }
  static matches(proof,source,hover){
    return #source in proof&&proof.#source===source&&
      (hover===undefined||proof.#hover===hover);
  }
}

const aliases=(a,b)=>a.buffer===b.buffer&&a.byteOffset<b.byteOffset+b.length&&b.byteOffset<a.byteOffset+a.length;
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const inside=(r,w,h,min)=>r&&[r.x,r.y,r.width,r.height].every(Number.isSafeInteger)&&
  r.x>=0&&r.y>=0&&r.width>=min&&r.height>=min&&r.x+r.width<=w&&r.y+r.height<=h;
const valid=(frame,w,h)=>frame?.width===w&&frame.height===h&&Buffer.isBuffer(frame.data)&&
  frame.data.length===4*w*h;

function layout(input){
  const {before,regions,card}=input??{};
  const {width:w,height:h}=before??{};
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<1||h<1||w*h>33554432||
     !valid(before,w,h)||!Array.isArray(regions)||!regions.length||regions.length>256||
     card!==undefined&&!inside(card,w,h,1))return;
  const bounds=[w,h];
  let area=0;
  for(const [index,r] of regions.entries()){
    if(!inside(r,w,h,12)||card&&overlaps(r,card))return;
    area+=r.width*r.height;
    if(area>2097152||regions.slice(0,index).some(other=>overlaps(r,other)))return;
    bounds.push(r.x,r.y,r.width,r.height);
  }
  return JSON.stringify(bounds);
}

// Cover the ordered hashRegion rectangles, including peripheral stack counts.
function digest({width,data},regions,key){
  const hash=createHash("sha256").update(key);
  for(const r of regions)for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(width*y+r.x);
    hash.update(data.subarray(start,start+4*r.width));
  }
  return hash.digest("hex");
}

const delta=(a,b,i,j)=>Math.max(Math.abs(a[i]-b[j]),Math.abs(a[i+1]-b[j+1]),Math.abs(a[i+2]-b[j+2]));

// Reject high-contrast overlays even if they repeat. Require distributed
// feedback in every cell and a textured part of the original object.
function visible(a,b,c,stride,regions,strict){
  let detail=false;
  for(const r of regions){
    let samples=0,anchors=0,left=r.width,right=0,top=r.height,bottom=0;
    for(let y=0;y<r.height;y++){
      const start=(r.y+y)*stride+4*r.x;
      for(let x=0,i=start;x<r.width;x++,i+=4){
        if(b.readUInt32LE(i)!==c.readUInt32LE(i))return false;
        const change=delta(a,b,i,i);
        if(change>96)return false;
        if(!strict)continue;
        if(a[i+3]!==255||b[i+3]!==255)return false;
        if(!change&&(x&&delta(a,a,i,i-4)>=12||y&&delta(a,a,i,i-stride)>=12))anchors++;
        if(change<7)continue;
        samples++;
        left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      }
    }
    if(!strict)continue;
    if(samples<Math.max(6,r.width*r.height/100)||right-left<r.width/2&&bottom-top<r.height/2)return false;
    if(anchors>=Math.max(3,Math.min(r.width,r.height)/8))detail=true;
  }
  return !strict||detail;
}

function checkedKey(input,strict){
  const key=layout(input);
  if(!key)return;
  const {before,first,last,regions}=input,{width,height,data:a}=before;
  if(!valid(first,width,height)||!valid(last,width,height))return;
  const b=first.data,c=last.data;
  if(aliases(a,b)||aliases(a,c)||aliases(b,c)||!visible(a,b,c,4*width,regions,strict))return;
  return key;
}

// Veto only for legacy centre digests. No occupancy, texture or visibility
// guarantee is inferred from equal, unobstructed hover frames alone.
export function isHoverUnobstructed(input){
  return !!checkedKey(input,false);
}

function observe(input){
  const key=checkedKey(input,true);
  if(!key)return;
  const {before,first,regions}=input;
  return {source:digest(before,regions,key),hover:digest(first,regions,key)};
}

export function createHoverProof(input){
  const result=observe(input);
  return result?new Proof(result.source,result.hover):null;
}

export function matchesProofSource(proof,input){
  if(!(proof instanceof Proof))return false;
  const key=layout(input);
  return !!key&&Proof.matches(proof,digest(input.before,input.regions,key));
}

export function matchesHoverProof(proof,input){
  if(!(proof instanceof Proof))return false;
  const result=observe(input);
  return !!result&&Proof.matches(proof,result.source,result.hover);
}
