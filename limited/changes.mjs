import {createHash,randomBytes} from "node:crypto";
import {readSignals} from "./signals.mjs";
import {pixels} from "./preview.mjs";

// A watch retains one frame only until the request finishes. Never compare a
// mutable capture with itself, even when wrapped in a different Buffer view.
export function unchangedFields(probes,previous,frame,io,known){
  const skip=new Set(),{width,height,data}=frame;
  if(!previous||!io.regionsChanged||width>32768||height>32768)return skip;
  const old=previous.data;
  if(old.buffer===data.buffer&&old.byteOffset<data.byteOffset+data.length&&
      data.byteOffset<old.byteOffset+old.length)return skip;
  const areas=probes.flatMap(({region:r})=>[r.x,r.y,r.width,r.height]);
  const counts=io.regionsChanged(old,data,width,height,areas,0,true);
  probes.forEach(({id},i)=>{if(counts[i]===0&&known(id))skip.add(id)});
  return skip;
}

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

// Never put pending samples or numeric readings in a cursor. A client can
// supply the previous numbers it wants to compare, bound to the exact cursor.
function batchChanges({limit=8,stable=2,previous},probes,base,values){
  const numbers={...previous},confirmed={...base},pending=new Map(),events=[];
  for(const [id,n] of Object.entries(numbers)){
    if(!probes.some(p=>p.id===id&&p.kind==="number")||base?.[id]?.value!==digest(n))
      throw Error("events.previous must match a numeric changes reading");
  }
  let initial=!base;
  function sample(next,fresh,ms){
    const changed={},delta={};
    for(const {id,kind} of probes){
      const field=next[id];
      if(!initial&&field.value===confirmed[id].value){
        pending.delete(id);
        confirmed[id]=field;
        continue;
      }
      // Reusing a known result on identical pixels still requires one new
      // capture per hit. Unknown OCR is read again even on a static crop.
      let candidate=pending.get(id);
      if(candidate?.fingerprint!==field.value){
        candidate={fingerprint:field.value,value:fresh[id],hits:0};
        pending.set(id,candidate);
      }
      if(!initial&&++candidate.hits<stable)continue;
      pending.delete(id);
      confirmed[id]=field;
      const {value}=candidate;
      if(!initial)changed[id]=value;
      if(base?.[id].value===field.value)delete values[id];
      else values[id]=value;
      if(kind==="number"){
        const n=numbers[id];
        if(Number.isSafeInteger(n)&&Number.isSafeInteger(value)&&Number.isSafeInteger(value-n))
          delta[id]=value-n;
        numbers[id]=value;
      }
    }
    initial=false;
    if(Object.keys(changed).length)
      events.push({ms,values:changed,...(Object.keys(delta).length?{delta}:{})});
    return events.length>=limit;
  }
  return {sample,events,confirmed};
}

// Cursors are read-only, scoped to a single live window and probe definition.
// Keep the caller's probe definitions and digests, never pixels or OCR results.
export async function readChanges(arg,io,clock,wait){
  const {since,durationMs=0,intervalMs=120}=arg;
  const {width,height,scope,patch,origin,changesHistory:cache}=io;
  const start=clock(),end=start+durationMs;
  io.check();
  if(cache)for(const [id,entry] of cache)if(start-entry.at>=60000)cache.delete(id);
  const match=scope&&since&&cache?.get(since);
  const probes=arg.probes??match?.probes;
  const key=digest([scope,patch,origin,width,height,arg.language,probes]);
  const base=match?.key===key?match.fields:undefined;
  if(!base&&(!arg.probes||arg.events?.previous))return {state:"expired"};
  const metrics={frames:0,ocrCalls:0,reused:0};
  let previous,fields=base;
  const values={};
  const batch=arg.events&&batchChanges(arg.events,probes,base,values);
  do{
    io.check();
    const before=clock(),frame=await io.frame();
    io.check();
    if(frame.width!==width||frame.height!==height||!Buffer.isBuffer(frame.data)||
        frame.data.length!==width*height*4)throw Error("Invalid RGBA frame");
    const skip=unchangedFields(probes,previous,frame,io,id=>fields[id].known);
    const next={};
    for(const {id,region} of probes){
      const prior=fields?.[id];
      if(skip.has(id)){next[id]=prior;continue}
      const hash=pixels(frame,region);
      if(prior?.known&&hash===prior.hash){
        skip.add(id);
        next[id]=prior;
      }else next[id]={hash};
    }
    const fresh=await readSignals(probes,frame,io,{skip,metrics,allowText:true});
    io.check();
    metrics.frames++;
    for(const [id,value] of Object.entries(fresh)){
      const fingerprint=digest(value);
      next[id].value=fingerprint;
      next[id].known=value!==null;
      if(!batch&&fingerprint!==base?.[id].value)values[id]=value;
    }
    fields=next;
    previous=frame;
    const done=batch?batch.sample(next,fresh,Math.round(before-start)):!base||Object.keys(values).length;
    if(done||clock()>=end)break;
    await wait(Math.max(1,Math.min(end-clock(),intervalMs-(clock()-before))));
  }while(clock()<end);
  io.check();
  const changed=batch?batch.events.length:Object.keys(values).length;
  const state=!base?"snapshot":changed?"delta":"unchanged";
  const cursor=randomBytes(12).toString("hex");
  if(scope&&cache){
    cache.set(cursor,{key,at:clock(),fields:batch?.confirmed??fields,probes});
    if(cache.size>8)cache.delete(cache.keys().next().value);
  }
  return {state,cursor,values,...(batch?{events:batch.events}:{}),metrics:{...metrics,ms:Math.round(clock()-start)}};
}
