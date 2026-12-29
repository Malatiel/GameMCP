// One parked-cursor frame, one-based cells, no input or persisted pixels.
import {createHash} from "node:crypto";
import {channel} from "node:diagnostics_channel";
const replay=channel("gamemcp.replay");

const pixel=n=>Number.isInteger(n)&&n>=0&&n<=32767;
const index=(n,count)=>Number.isInteger(n)&&n>=1&&n<=count;

function layout(grid){
  const {x,y,columns,rows,pitch}=grid??{};
  if(!pixel(x)||!pixel(y)||!index(columns,1024)||!index(rows,1024)||columns*rows>1024||
      !Number.isFinite(pitch)||pitch<12||pitch>256||columns*rows*pitch*pitch>8388608)
    throw Error("Invalid inventory grid");
  return Math.max(12,2*Math.floor(pitch*.35));
}

// Round absolute centres, never the pitch. Every transfer crop has the same
// even side length, including the empty cell used as its reference.
function square({x,y,pitch},col,row,side){
  return {x:x+Math.round((col-.5)*pitch)-side/2,y:y+Math.round((row-.5)*pitch)-side/2,
    width:side,height:side};
}

export function cellRegion(grid,col,row){
  const side=layout(grid);
  if(!index(col,grid.columns)||!index(row,grid.rows))throw Error("Cell outside inventory grid");
  return square(grid,col,row,side);
}

function emptyRegion(grid,frame,side){
  const {empty}=grid;
  if(empty===null)return null;
  if(empty&&Object.hasOwn(empty,"col")&&Object.hasOwn(empty,"row")&&Object.keys(empty).length===2)
    return cellRegion(grid,empty.col,empty.row);
  if(!empty||!pixel(empty.x)||!pixel(empty.y)||empty.width!==side||empty.height!==side||
      Object.keys(empty).length!==4||empty.x+side>frame.width||empty.y+side>frame.height)
    throw Error("Invalid empty reference");
  return empty;
}

function digest({data,width},r){
  const h=createHash("sha256");
  for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(y*width+r.x);
    h.update(data.subarray(start,start+4*r.width));
  }
  return h.digest("hex").slice(0,24);
}

function validFrame(frame){
  const {data,width,height}=frame??{};
  return pixel(width)&&pixel(height)&&width*height<=33554432&&
    Buffer.isBuffer(data)&&data.length===width*height*4;
}

function checkBounds(frame,{x,y,columns,rows,pitch}){
  if(!validFrame(frame)||x+Math.round(columns*pitch)>frame.width||y+Math.round(rows*pitch)>frame.height)
    throw Error("Invalid inventory frame or grid bounds");
}

// Exclude only the shared border while retaining corner counters.
const hashSide=(side,pitch)=>Math.max(side,2*Math.floor(pitch*.46));

export function hashRegion(grid,col,row){
  const {width}=cellRegion(grid,col,row);
  return square(grid,col,row,hashSide(width,grid.pitch));
}

// An equality check only needs the original full digests. Reclassification
// and icon hashing are reserved for scans that will actually use them.
export function changedCells(frame,grid,cells){
  const full=hashSide(layout(grid),grid.pitch),{columns,rows}=grid;
  checkBounds(frame,grid);
  if(!Array.isArray(cells)||cells.length!==columns*rows)throw Error("Invalid inventory cells");
  const changed=[];
  for(let i=0;i<cells.length;i++){
    const region=square(grid,i%columns+1,Math.floor(i/columns)+1,full);
    if(digest(frame,region)!==cells[i]?.hash)changed.push(i+1);
  }
  return changed;
}

const validHash=h=>typeof h==="string"&&/^[a-f0-9]{24}$/.test(h);
function checkHashes(hashes,count){
  if(hashes===undefined)return;
  if(!Array.isArray(hashes)||hashes.length!==count)throw Error("Invalid empty hashes");
  for(const h of hashes)if(h!==null&&!validHash(h))throw Error("Invalid empty hash");
}

// Only learn explicitly confirmed one-based cells from the original row-major
// scan. A visually blank part of a larger item is not itself a confirmation.
export function rememberEmpty(cells,indices,previous){
  checkHashes(previous,cells.length);
  if(!Array.isArray(indices))throw Error("Invalid empty indices");
  const hashes=previous?.slice()??Array(cells.length).fill(null);
  for(const id of indices){
    if(!index(id,cells.length))throw Error("Invalid empty indices");
    const c=cells[id-1];
    if(c.state!=="empty"||c.occupied)continue;
    if(!validHash(c.hash))throw Error("Invalid empty hash");
    hashes[id-1]=c.hash;
  }
  return hashes;
}

// Recover a live reference from an uncalibrated scan. Identical pixels in
// another slot or a matching centre icon do not prove this slot is empty.
export function findEmpty(cells,hashes){
  checkHashes(hashes,cells.length);
  if(!hashes)return null;
  const match=cells.find((c,i)=>hashes[i]!==null&&hashes[i]===c.hash&&c.state!=="occupied");
  return match?{col:match.col,row:match.row}:null;
}

// A tooltip can obscure the original vacancy while the pointer is over
// the source. Keep a small intersection of confirmed, still-identical
// vacancies across the neutral, aimed and result frames of one transfer.
// Primary pixels for occupancy comparisons always come from the neutral frame.
export function referenceGuard({frame,grid,cells,hashes}){
  const side=layout(grid),{columns,rows,pitch,x,y}=grid;
  checkBounds(frame,grid);
  if(!Array.isArray(cells)||cells.length!==columns*rows)throw Error("Invalid inventory cells");
  checkHashes(hashes,cells.length);
  const empty=emptyRegion(grid,frame,side);
  if(!empty)throw Error("Missing live reference");
  const primary=grid.empty.col?(grid.empty.row-1)*columns+grid.empty.col-1:-1;
  const full=hashSide(side,pitch);
  const witnesses=[],pool=[];
  if(primary===-1){
    if(empty.x<x+Math.round(columns*pitch)&&empty.x+side>x&&
       empty.y<y+Math.round(rows*pitch)&&empty.y+side>y)throw Error("Overlapping empty reference");
    witnesses.push({region:{...empty},hash:digest(frame,empty)});
  }
  for(let i=0;i<cells.length;i++){
    const c=cells[i],col=i%columns+1,row=Math.floor(i/columns)+1;
    if(c?.col!==col||c.row!==row||c.state!=="empty"||c.occupied!==false||!validHash(c.hash))continue;
    if(i===primary){
      const region=square(grid,col,row,full);
      if(hashes?.[i]&&hashes[i]!==c.hash||digest(frame,region)!==c.hash)throw Error("Changed empty reference");
      witnesses.push({region,hash:c.hash});
    }else if(hashes?.[i]===c.hash){
      pool.push({region:square(grid,col,row,full),hash:c.hash,distance:Infinity});
    }
  }
  if(!witnesses.length)throw Error("Unconfirmed empty reference");
  // Spread the witnesses out so a card covering one corner is less likely
  // to cover them all. Bound the number of per-frame digests to nine.
  while(pool.length&&witnesses.length<9){
    const last=witnesses.at(-1).region;
    let best=0;
    for(let i=0;i<pool.length;i++){
      const p=pool[i],r=p.region;
      const dx=r.x-last.x+(r.width-last.width)/2,dy=r.y-last.y+(r.height-last.height)/2;
      p.distance=Math.min(p.distance,dx*dx+dy*dy);
      if(p.distance>pool[best].distance)best=i;
    }
    const [candidate]=pool.splice(best,1);
    if(digest(frame,candidate.region)===candidate.hash)witnesses.push(candidate);
  }
  const {width,height}=frame;
  const baseline=replay.hasSubscribers?frame:undefined;
  let neutral=true;
  return raw=>{
    const observed=baseline&&witnesses.length?witnesses.map(w=>w.region):undefined;
    if(!validFrame(raw)||raw.width!==width||raw.height!==height)witnesses.length=0;
    for(let i=witnesses.length-1;i>=0;i--){
      const {region,hash}=witnesses[i];
      if(digest(raw,region)===hash)continue;
      if(neutral&&i===0)witnesses.length=0;
      else witnesses.splice(i,1);
    }
    if(observed&&raw?.width===width&&raw.height===height)
      replay.publish({type:"reference",before:baseline,after:raw,regions:observed,primary:neutral,ok:witnesses.length>0});
    neutral=false;
    return witnesses.length>0;
  };
}

// The live CDF counts values <= each intensity after flattening over black.
// Retain only five intensities per channel, with no spatial information.
const tenths=[0,1,5,9,10];
const rank=(size,j)=>Math.floor((size-1)*tenths[j]/10);
function cumulative({data,width},r){
  const counts=new Uint16Array(3*256);
  for(let y=r.y;y<r.y+r.height;y++){
    let p=4*(y*width+r.x);
    for(let x=0;x<r.width;x++,p+=4){
      const alpha=data[p+3];
      counts[Math.floor(data[p]*alpha/255)]++;
      counts[256+Math.floor(data[p+1]*alpha/255)]++;
      counts[512+Math.floor(data[p+2]*alpha/255)]++;
    }
  }
  for(let c=0;c<3;c++)for(let i=1+256*c;i<256*(c+1);i++)counts[i]+=counts[i-1];
  return counts;
}

export function emptySignature(frame,region){
  const {x,y,width,height}=region??{};
  if(!validFrame(frame)||!pixel(x)||!pixel(y)||!index(width,frame.width)||!index(height,frame.height)||
      x+width>frame.width||y+height>frame.height||width*height>65535)
    throw Error("Invalid empty signature region");
  const counts=cumulative(frame,region),bytes=Buffer.alloc(15);
  for(let c=0;c<3;c++){
    let v=0;
    for(let j=0;j<5;j++){
      const k=rank(width*height,j);
      while(counts[256*c+v]<=k)v++;
      bytes[5*c+j]=v;
    }
  }
  return bytes.toString("base64");
}

function readSignature(signature){
  if(signature===null)return null;
  if(typeof signature!=="string"||!/^[A-Za-z0-9+/]{20}$/.test(signature))
    throw Error("Invalid empty signature");
  const bytes=Buffer.from(signature,"base64");
  for(let i=0;i<15;i++)if(i%5&&bytes[i]<bytes[i-1])throw Error("Invalid empty signature ranks");
  return bytes;
}

function compareTemplate(frame,r,currentHash,hash,saved){
  if(currentHash===hash)return "empty";
  if(!saved)return "uncertain";
  const size=r.width*r.height,now=cumulative(frame,r),required=Math.ceil(size/10);
  // At most k pixels were < v, and at least k+1 were <= v. The live tails
  // beyond these allowances changed by >=16. Bounds can overlap, never sum.
  for(let c=0;c<3;c++)for(let j=0;j<5;j++){
    const k=rank(size,j),v=saved[5*c+j];
    const low=v<16?0:now[256*c+v-16];
    const high=v>=240?size:now[256*c+v+15];
    if(low-k>=required||k+1-high>=required)return "occupied";
  }
  return "uncertain";
}

export function templateState(frame,grid,col,row,hash,signature){
  const region=cellRegion(grid,col,row);
  checkBounds(frame,grid);
  if(hash!==null&&!validHash(hash))throw Error("Invalid empty hash");
  const full=square(grid,col,row,hashSide(region.width,grid.pitch));
  return compareTemplate(frame,region,digest(frame,full),hash,readSignature(signature));
}

// Match both tests in fast/transfer.mjs, including its black alpha flatten.
function classify({data,width},r,empty){
  const size=r.width*r.height,required=Math.ceil(size/10);
  let count=0,total=0;
  for(let y=0;y<r.height;y++){
    let a=4*((r.y+y)*width+r.x),b=4*((empty.y+y)*width+empty.x);
    for(let x=0;x<r.width;x++,a+=4,b+=4){
      const aa=data[a+3],ba=data[b+3];
      const d=Math.max(
        Math.abs(Math.floor(data[a]*aa/255)-Math.floor(data[b]*ba/255)),
        Math.abs(Math.floor(data[a+1]*aa/255)-Math.floor(data[b+1]*ba/255)),
        Math.abs(Math.floor(data[a+2]*aa/255)-Math.floor(data[b+2]*ba/255)));
      if(d>=16&&++count>=required)return "occupied";
      total+=d;
    }
  }
  return count*50<=size&&total<=7*size?"empty":"uncertain";
}

// A raw RGBA scan needs no PNG encoder. A centre match is only a category
// hint. Recheck the larger hash, including corner counters, before use.
export async function scanGrid(frame,grid,sharp){
  const side=layout(grid),{pitch,columns,rows,emptyHashes,emptySignatures}=grid;
  checkBounds(frame,grid);
  const empty=emptyRegion(grid,frame,side);
  checkHashes(emptyHashes,columns*rows);
  if(emptySignatures!==undefined&&(!Array.isArray(emptySignatures)||emptySignatures.length!==columns*rows))
    throw Error("Invalid empty signatures");
  const full=hashSide(side,pitch),core=2*Math.floor(pitch*.2);
  const cells=[];
  for(let row=1;row<=rows;row++)for(let col=1;col<=columns;col++){
    const region=square(grid,col,row,side);
    const hash=digest(frame,square(grid,col,row,full));
    const saved=emptyHashes?.[cells.length];
    const signature=emptySignatures===undefined?null:readSignature(emptySignatures[cells.length]);
    let state=empty?classify(frame,region,empty):compareTemplate(frame,region,hash,saved,signature);
    // A reference from another position may have a different background.
    // Never call a known vacancy occupied or erase evidence of a changed slot.
    if(empty&&saved){
      if(hash===saved)state="empty";
      else if(state==="empty")state="uncertain";
    }
    // Legacy callers may use !occupied as evidence that a transfer cleared
    // its source. Uncertain cells must never satisfy that check.
    cells.push({col,row,region,state,occupied:state!=="empty",hash,
      icon:digest(frame,square(grid,col,row,core))});
  }
  return cells;
}
