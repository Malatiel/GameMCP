// Trusted launch option only. A tape contains private game pixels. Never
// serialize the RPC itself, a window title, OCR text, typed text or a ticket.
import {channel} from "node:diagnostics_channel";
import {createHash} from "node:crypto";
import {closeSync,openSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {createFrameWriter} from "./session-frames.mjs";

const channelName=channel("gamemcp.replay");
const point=({x,y})=>({x,y});
const rect=({x,y,width,height})=>({x,y,width,height});
const digest=bytes=>createHash("sha256").update(bytes).digest("hex");
const states=new Set(["ready","observed","complete","partial","planned","triaged","review","paused",
  "stopped","empty","need_empty","idle","running","cancelled","unavailable","confirmed","unknown","read"]);
const modes=new Set(["status","cancel","inspect","survey","review","sort","execute","plan","triage","run",
  "lookup","transfer","watch","changes","map","delta","image","queue","prepare","take","read","hover",
  "mouse-left","mouse-right","wheel","key","text","label","sample","scan","batch","navigate"]);
const names=new Set(["game_inventory","game_scene","game_intent","game_input","game_view","game_shortcut",
  "game_window","game_activate","game_flow","game_director","game_read","game_rank","game_fast","game_skills","game_memory"]);
const reasons=new Set(["source_not_empty","source_unchanged","destination_unconfirmed","unstable",
  "source_changed","source_not_restored","rest_obscured","stale_target","interrupted","focus_lost",
  "cancelled","guard_failed","capture_failed","input_failed","incomplete","reference_changed",
  "destination_transition","panel_changed","invalid_image","destination_size_mismatch","source_size_mismatch",
  "source_not_occupied"]);
const integer=n=>Number.isSafeInteger(n)&&n>=0?n:undefined;
function summary(reply){
  const failure=text=>text==="Empty reference lost"?"reference_lost":
    text==="Empty reference changed after transfer"?"reference_changed":undefined;
  if(reply.error||reply.result?.isError)return {failed:true,reason:failure(reply.result?.content?.[0]?.text)};
  let value;
  try{value=JSON.parse(reply.result?.content?.[0]?.text)}catch{}
  const reason=value?.diagnostics?.reason??value?.diagnostics?.code;
  return {failed:false,state:states.has(value?.state)?value.state:undefined,
    reason:failure(value?.reason)??(reasons.has(reason)?reason:undefined),items:integer(value?.items),
    verified:integer(value?.metrics?.verified),unread:integer(value?.metrics?.unread),
    ok:typeof value?.ok==="boolean"?value.ok:undefined,
    uncertain:typeof value?.uncertain==="boolean"?value.uncertain:undefined,
    observationFailed:value?.observationFailed===true||undefined};
}

// A recording failure must not change the result of an already dispatched
// input. Stop recording immediately and leave an explicitly incomplete tape.
export function recordSession(directory,{version,maxBytes}){
  const frames=createFrameWriter(join(directory,"frames.bin"),{maxBytes});
  let file;
  try{file=openSync(join(directory,"events.jsonl"),"wx",0o600)}
  catch(error){frames.close();throw error}
  const hash=createHash("sha256"),pending=new Map(),ids=new WeakMap(),transfers=new WeakMap();
  const surveys=new WeakMap();
  const start=performance.now();
  let seq=0,bytes=0,frameCount=0,calls=0,closed=false,recordMs=0;
  const ms=()=>Math.round((performance.now()-start)*1000)/1000;
  function append(type,fields){
    const line=JSON.stringify({seq:seq++,ms:ms(),type,...fields})+"\n";
    bytes+=Buffer.byteLength(line);
    if(bytes>16*1024*1024||seq>65536)throw Error("Session event limit");
    writeFileSync(file,line);
    hash.update(line);
  }
  function close(failed=false){
    if(closed)return;
    closed=true;
    channelName.unsubscribe(probe);
    process.off("exit",onExit);
    try{
      frames.close();
      writeFileSync(file,JSON.stringify({type:"end",complete:!failed&&!pending.size,events:seq,
        recordMs:Math.round(recordMs),digest:hash.digest("hex")})+"\n");
    }catch{}finally{try{closeSync(file)}catch{}}
  }
  function safe(fn){
    if(closed)return;
    const then=performance.now();
    try{fn()}catch{close(true)}
    finally{recordMs+=performance.now()-then}
  }
  function id(frame){
    if(!ids.has(frame))throw Error("Unknown recording frame");
    return ids.get(frame);
  }
  const triple=({before,first,last})=>({before:id(before),first:id(first),last:id(last)});
  function probe(event){
    safe(()=>{
      if(event.type==="copy")ids.set(event.copy,id(event.source));
      if(event.type==="tooltip"){
        append("tooltip",{before:id(event.before),first:id(event.first),last:id(event.last),
          watch:rect(event.watch),point:point(event.point),expected:event.box?rect(event.box):null});
      }
      // Link a private proof to its original captures without serializing
      // the object, OCR or the inventory policy. No additional frame writes.
      if(event.type==="aimSource")surveys.set(event.proof,{
        survey:{...triple(event),card:rect(event.card)},regions:event.regions.map(rect)
      });
      if(event.type==="aim"){
        const regions=event.regions.map(rect);
        const record=event.proof===undefined?undefined:surveys.get(event.proof);
        if(event.proof!==undefined&&(!record||JSON.stringify(record.regions)!==JSON.stringify(regions)))
          throw Error("Missing aim survey or changed geometry");
        append("aim",{...triple(event),regions,survey:record?.survey,expected:event.expected});
      }
      if(event.type==="transfer"){
        const {before,after,proof,template}=event;
        const a=transfers.get(before),b=transfers.get(after);
        const {ok,sourceChanged,sourceEmpty,destinationChanged,reason}=proof;
        append("transfer",{before:a.frame,after:b.frame,source:a.source,destination:a.destination,
          empty:template?null:a.empty,expected:{ok,sourceChanged,sourceEmpty,destinationChanged,
            reason:reasons.has(reason)?reason:null}});
      }
      if(event.type==="reference"){
        append("reference",{before:id(event.before),after:id(event.after),regions:event.regions.map(rect),
          primary:event.primary,png:false,expected:event.ok});
      }
      if(event.type==="pinned"){
        const a=transfers.get(event.before),b=transfers.get(event.after);
        append("reference",{before:a.frame,after:b.frame,regions:[a.empty],primary:true,png:true,expected:event.ok});
      }
    });
  }
  function onExit(code){close(code!==0)}
  safe(()=>append("start",{schema:1,version}));
  if(closed)throw Error("Session log unavailable");
  channelName.subscribe(probe);
  process.once("exit",onExit);
  return {
    close,
    // The SDK chains a previous onmessage callback when connecting.
    attach(transport){
      transport.onmessage=message=>safe(()=>{
        if(message?.method!=="tools/call"||message.id===undefined)return;
        const {name,arguments:args}=message.params??{};
        const mode=name==="game_input"?args?.input?.action:name==="game_window"?args?.control:args?.mode;
        if(pending.has(message.id))throw Error("Repeated RPC identifier");
        pending.set(message.id,++calls);
        append("call",{rpc:calls,name:names.has(name)?name:"other",mode:modes.has(mode)?mode:undefined});
      });
      const send=transport.send.bind(transport);
      transport.send=(reply,...rest)=>{
        safe(()=>{
          if(!pending.has(reply.id)||reply.method)return;
          const rpc=pending.get(reply.id);
          pending.delete(reply.id);
          append("result",{rpc,...summary(reply)});
        });
        return send(reply,...rest);
      };
    },
    frame(raw){
      safe(()=>{
        const ref=frames.write(raw);
        ids.set(raw,frameCount);
        append("frame",{id:frameCount++,ref});
      });
    },
    crop(raw,region,png){
      safe(()=>append("crop",{frame:id(raw),region:rect(region),expected:digest(png)}));
    },
    transfer(view,raw,source,destination,empty){
      safe(()=>transfers.set(view,{frame:id(raw),source:rect(source),destination:rect(destination),
        empty:empty?rect(empty):null}));
    },
    action(action,ok,x,y,steps){
      safe(()=>append("action",{action,ok:!!ok,x,y,steps}));
    }
  };
}

export function startRecording(option,version){
  const [,id,limit]=/^([0-9a-f]{32}):(\d{1,4})$/.exec(option)??[];
  if(!id||+limit<1||+limit>8192)throw Error("Invalid recording option");
  return recordSession(join(import.meta.dirname,"..",".work","sessions",id),{version,maxBytes:+limit*1024**2});
}
