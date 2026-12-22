// A request owns the polling loop. Only reduced RGB references survive it, in
// a bounded in-memory cache scoped to the target, crop and exclusions.
import {createHash} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import {memory} from './memory.mjs';

const standalone=new Map();
const TILE=8;
const canonical=s=>s.toLowerCase().trim().replace(/\s+/gu,' ');

// Node retains old modules on hot reload. Keep their buffers out of module
// scope in the server and invalidate signatures when the detector changes.
function references(store,version) {
  if(!store)return standalone;
  const cached=store.get('events');
  const refs=cached?.version===version?cached.refs:new Map();
  store.delete('events');
  store.set('events',{version,refs,seen:performance.now()});
  return refs;
}

function remember(refs,key,data) {
  const hash=createHash('sha256').update(key).update(data).digest('hex').slice(0,24);
  refs.delete(hash);
  refs.set(hash,{key,data});
  if(refs.size>12)refs.delete(refs.keys().next().value);
  return hash;
}

function integer(value,min,max,name) {
  if(!Number.isInteger(value)||value<min||value>max)throw Error('Invalid '+name);
}
function rect({x,y,width,height},w,h) {
  integer(x,0,w-1,'x');
  integer(y,0,h-1,'y');
  integer(width,1,w-x,'width');
  integer(height,1,h-y,'height');
  return {x,y,width,height};
}

// Require two pixels over threshold in a tile (one for a single-pixel tile).
// Comparing RGB keeps changes between equally bright colours visible.
function differs(a,b,w,x,y,right,bottom,threshold) {
  if(!b)return true;
  let need=Math.min(2,(right-x)*(bottom-y));
  for(let row=y;row<bottom;row++) {
    const end=3*(row*w+right);
    for(let i=3*(row*w+x);i<end;i+=3) {
      if(Math.abs(a[i]-b[i])>=threshold||Math.abs(a[i+1]-b[i+1])>=threshold||
         Math.abs(a[i+2]-b[i+2])>=threshold) {
        if(!--need)return true;
      }
    }
  }
  return false;
}

// Track stability per tile so a spinner cannot starve another field. The new
// reference must not consume transient changes outside the accepted tiles.
function scan(frame,previous,base,streak,w,h,threshold,stableFrames,region) {
  let left=w,top=h,right=0,bottom=0,tiles=0,pending=false,k=0,next;
  for(let y=0;y<h;y+=TILE)for(let x=0;x<w;x+=TILE,k++) {
    const r=Math.min(w,x+TILE),b=Math.min(h,y+TILE);
    if(!differs(frame,base,w,x,y,r,b,threshold)){streak[k]=0;continue;}
    if(differs(frame,previous,w,x,y,r,b,threshold))streak[k]=0;
    if(streak[k]<stableFrames)streak[k]++;
    if(streak[k]<stableFrames){pending=true;continue;}
    if(base) {
      next??=Buffer.from(base);
      for(let j=y;j<b;j++){
        const start=3*(w*j+x);
        frame.copy(next,start,start,3*(w*j+r));
      }
    }
    tiles++;
    left=Math.min(x,left);top=Math.min(y,top);
    right=Math.max(r,right);bottom=Math.max(b,bottom);
  }
  if(!tiles)return {};
  const dx=Math.floor(left*region.width/w),dy=Math.floor(top*region.height/h);
  const changed={x:region.x+dx,y:region.y+dy,
    width:Math.ceil(right*region.width/w)-dx,height:Math.ceil(bottom*region.height/h)-dy};
  return {next:next??frame,tiles,changed,pending};
}

export async function events({region,after,waitMs=3000,intervalMs=220,stableFrames=2,
  threshold=14,text,language='ru-RU',ignore=[],detail=false,limit},io) {
  const {width,height,read,readRaw,sharp,ocr,signal,scope='',store,version,check}=io;
  const start=performance.now();
  signal?.throwIfAborted();
  integer(waitMs,0,15000,'waitMs');
  integer(intervalMs,60,2000,'intervalMs');
  integer(stableFrames,1,5,'stableFrames');
  integer(threshold,1,255,'threshold');
  if(after!==undefined&&(typeof after!=='string'||!/^[a-f0-9]{24}$/.test(after)))throw Error('Invalid after');
  if(text!==undefined&&(typeof text!=='string'||!text.trim()||text.length>100))throw Error('Invalid text');
  if(!['ru-RU','en-US'].includes(language))throw Error('Invalid language');
  if(!Array.isArray(ignore)||ignore.length>8)throw Error('Invalid ignore');
  region=rect(region??{x:0,y:0,width,height},width,height);
  const masks=ignore.map(item=>{
    const box=rect(item,width,height);
    const left=Math.max(0,box.x-region.x),top=Math.max(0,box.y-region.y);
    const right=Math.min(region.width,box.x+box.width-region.x);
    const bottom=Math.min(region.height,box.y+box.height-region.y);
    if(right<=left||bottom<=top)throw Error('Ignored area outside region');
    return {left,top,right,bottom};
  });
  const key=JSON.stringify([scope,width,height,region,masks,version]);
  const refs=references(store,version);
  let polls=0,ocrCalls=0,previous,rejected;
  const done=(state,hash,extra)=>({state,hash,ms:Math.round(performance.now()-start),
    polls,region,...(text?{ocrCalls}:{}),...extra});
  const ref=refs.get(after);
  if(after&&ref?.key!==key)return done('expired',null);
  if(ref){refs.delete(after);refs.set(after,ref);}
  const base=ref?.data;
  const scale=Math.min(1,Math.sqrt(393216/(region.width*region.height)));
  const w=Math.ceil(region.width*scale),h=Math.ceil(region.height*scale);
  const streak=new Uint8Array(Math.ceil(w/TILE)*Math.ceil(h/TILE));
  const rgba={width:region.width,height:region.height,channels:4};
  do {
    signal?.throwIfAborted();
    const crop=readRaw?await readRaw(region):await read(region);
    polls++;
    signal?.throwIfAborted();
    if(readRaw&&(!Buffer.isBuffer(crop?.data)||crop.width!==rgba.width||crop.height!==rgba.height||
        crop.data.length!==rgba.width*rgba.height*4))throw Error('Frame size changed');
    const original=()=>readRaw?sharp(crop.data,{raw:rgba}):sharp(crop);
    // Apply exclusions to an RGB copy before downsampling to avoid bleed.
    let image=original().removeAlpha().toColourspace('srgb');
    if(masks.length) {
      const {data,info}=await image.raw().toBuffer({resolveWithObject:true});
      if(info.width!==region.width||info.height!==region.height)throw Error('Frame size changed');
      for(const {left,top,right,bottom} of masks)for(let y=top;y<bottom;y++) {
        data.fill(0,3*(y*info.width+left),3*(y*info.width+right));
      }
      image=sharp(data,{raw:info});
    }
    const frame=await image.clone().resize(w,h,{fit:'fill',kernel:'linear'}).raw().toBuffer();
    signal?.throwIfAborted();
    check?.();
    // Only OCR or layout needs PNG. Preserve alpha on unmasked crops and
    // recheck the target after encoding, before sending pixels to OCR.
    const asPng=async()=>{
      if(!readRaw&&!masks.length)return crop;
      const png=await (masks.length?image:original()).png().toBuffer();
      signal?.throwIfAborted();
      check?.();
      return png;
    };
    const finish=async(state,data,extra,source,words)=>{
      if(detail) {
        // Describe the triggering frame, never a later recapture. Masking applies
        // to the OCR and the layout, not just to change detection.
        const input=source??await asPng();
        const layout=await memory({region,language,limit},{
          ...io,profiles:masks.length?undefined:io.profiles,readRaw:undefined,read:async()=>input,ocr:async(buf,lang)=>{
            if(buf===input&&words)return words;
            ocrCalls++;
            return ocr(buf,lang);
          }
        });
        extra={...extra,layout,ocrCalls};
      }
      signal?.throwIfAborted();
      check?.();
      return done(state,remember(refs,key,data),extra);
    };
    if(!after&&!text)return finish('baseline',frame);
    const {next,tiles,changed,pending}=scan(frame,previous,base,streak,w,h,threshold,stableFrames,region);
    previous=frame;
    if(next&&!text)return finish('changed',next,{changed,tiles});
    // The text filter uses the whole crop. Wait for all changed tiles there,
    // and never re-run OCR for an unchanged non-match.
    if(next&&!pending&&differs(frame,rejected,w,0,0,w,h,threshold)) {
      ocrCalls++;
      const input=await asPng();
      signal?.throwIfAborted();
      const words=await ocr(input,language);
      signal?.throwIfAborted();
      if(canonical(words.map(w=>w.text).join(' ')).includes(canonical(text))) {
        check?.();
        return finish('matched',next,after?{changed,tiles}:undefined,input,words);
      }
      rejected=frame;
    }
    const remaining=start+waitMs-performance.now();
    if(remaining<=0)break;
    await delay(Math.min(intervalMs,remaining),undefined,{signal});
  } while(performance.now()<start+waitMs);
  return done('timeout',after??null);
}
