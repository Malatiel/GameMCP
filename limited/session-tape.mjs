import {createHash,randomBytes} from "node:crypto";
import {lstatSync,mkdirSync,readFileSync} from "node:fs";
import {join} from "node:path";

const check=(ok,message="Invalid session log")=>{if(!ok)throw Error(message)};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const hex=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const realDir=path=>check(lstatSync(path).isDirectory(),"Expected a local recording directory");
function folder(id,create){
  check(typeof id==="string"&&/^[a-f0-9]{32}$/.test(id),"Invalid session ID");
  const root=join(import.meta.dirname,".work"),sessions=join(root,"sessions");
  realDir(root);
  if(create)mkdirSync(sessions,{recursive:true,mode:0o700});
  realDir(sessions);
  const path=join(sessions,id);
  if(create)mkdirSync(path,{mode:0o700});
  realDir(path);
  return path;
}
export const sessionPath=id=>folder(id,false);
export function newSession(){
  const id=randomBytes(16).toString("hex");
  return {id,directory:folder(id,true)};
}
export function recordingStarted(directory){
  try{
    const journal=lstatSync(join(directory,"events.jsonl"));
    return journal.isFile()&&journal.size>0&&lstatSync(join(directory,"frames.bin")).isFile();
  }catch{return false}
}

function validateCase(c,frames){
  const frame=i=>{
    check(integer(i)&&i<frames.length,"Missing session frame");
    return frames[i];
  };
  const same=(a,b)=>a.width===b.width&&a.height===b.height;
  const region=(r,f)=>check(r&&integer(r.x)&&integer(r.y)&&integer(r.width)&&integer(r.height)&&
    r.width>0&&r.height>0&&r.x+r.width<=f.width&&r.y+r.height<=f.height,"Invalid replay region");
  if(c.type==="crop"){
    region(c.region,frame(c.frame));
    check(hex(c.expected));
    return;
  }
  const a=frame(c.before);
  if(c.type==="aim"){
    const triple=t=>check(t&&t.before<t.first&&t.first<t.last&&
      same(a,frame(t.before))&&same(a,frame(t.first))&&same(a,frame(t.last)));
    triple(c);
    check(typeof c.expected==="boolean"&&Array.isArray(c.regions)&&c.regions.length>=1&&c.regions.length<=256);
    const overlaps=(r,b)=>r.x<b.x+b.width&&b.x<r.x+r.width&&r.y<b.y+b.height&&b.y<r.y+r.height;
    if(c.survey!==undefined){
      triple(c.survey);
      check(c.survey.last<c.before);
      region(c.survey.card,a);
    }
    let area=0;
    for(const [index,r] of c.regions.entries()){
      region(r,a);
      area+=r.width*r.height;
      check(r.width>=12&&r.height>=12&&area<=2097152&&
        !c.regions.slice(0,index).some(b=>overlaps(r,b))&&(!c.survey||!overlaps(r,c.survey.card)));
    }
    return;
  }
  if(c.type==="tooltip"){
    check(c.before<c.first&&c.first<c.last&&same(a,frame(c.first))&&same(a,frame(c.last)));
    check(integer(c.point?.x)&&integer(c.point.y)&&c.point.x<a.width&&c.point.y<a.height);
    region(c.watch,a);
    check(c.watch.width*c.watch.height<=8388608);
    if(c.expected!==null)region(c.expected,a);
    return;
  }
  check(c.before<c.after&&same(a,frame(c.after)));
  if(c.type==="reference"){
    check(typeof c.expected==="boolean"&&typeof c.primary==="boolean"&&typeof c.png==="boolean"&&
      Array.isArray(c.regions)&&c.regions.length>=1&&c.regions.length<=(c.png?1:9));
    for(const r of c.regions){region(r,a);check(r.width<=256&&r.height<=256)}
    return;
  }
  check(c.type==="transfer");
  region(c.source,a);
  region(c.destination,a);
  check(c.source.width<=256&&c.source.height<=256&&c.destination.width*c.destination.height<=4194304);
  if(c.empty!==null){region(c.empty,a);check(same(c.empty,c.source))}
  check(["ok","sourceChanged","sourceEmpty","destinationChanged"].every(k=>typeof c.expected?.[k]==="boolean")&&
    (c.expected.reason===null||typeof c.expected.reason==="string"));
}

// Validate timeline integrity and all references before the first timed pass.
// The frame reader separately checks each block against its descriptor.
export function readTape(directory){
  const log=join(directory,"events.jsonl"),file=lstatSync(log);
  check(file.isFile()&&file.size<=16*1024*1024+512);
  const lines=readFileSync(log,"utf8").split("\n");
  check(lines.pop()===""&&lines.length>=2&&lines.length<=65537,"Incomplete session log");
  const end=JSON.parse(lines.pop());
  check(end.type==="end"&&end.complete===true&&end.events===lines.length&&integer(end.recordMs),"Incomplete recording");
  check(createHash("sha256").update(lines.join("\n")+"\n").digest("hex")===end.digest,"Session digest mismatch");
  const events=lines.map(line=>JSON.parse(line)),start=events[0];
  check(start.type==="start"&&start.schema===1&&typeof start.version==="string"&&
    /^\d+\.\d+\.\d+([-+][a-zA-Z0-9.-]+)?$/.test(start.version),"Unsupported recording");
  const frames=[],cases=[],pending=new Map();
  let ms=0,rpc=0,rpcMs=0,errors=0,stops=0,actions=0,refused=0,bytes=0,firstCall,lastResult;
  for(const [seq,event] of events.entries()){
    check(event.seq===seq&&Number.isFinite(event.ms)&&event.ms>=ms);
    ms=event.ms;
    switch(event.type){
      case "start":check(seq===0);break;
      case "call":
        check(event.rpc===++rpc);
        firstCall??=ms;
        pending.set(event.rpc,ms);
        break;
      case "result":
        check(pending.has(event.rpc)&&typeof event.failed==="boolean");
        rpcMs+=ms-pending.get(event.rpc);
        lastResult=ms;
        pending.delete(event.rpc);
        if(event.failed)errors++;
        if(event.state==="stopped")stops++;
        break;
      case "frame":{
        const {id,ref}=event;
        check(id===frames.length&&integer(ref.width)&&integer(ref.height)&&ref.width*ref.height>0&&
          ref.width*ref.height<=33554432&&hex(ref.hash)&&integer(ref.length)&&ref.length>0&&integer(ref.offset));
        if(ref.offset===bytes)bytes+=ref.length;
        else check(JSON.stringify(ref)===JSON.stringify(frames.at(-1)),"Unexpected frame offset");
        frames.push(ref);
        break;
      }
      case "action":
        check(typeof event.action==="string"&&typeof event.ok==="boolean");
        actions++;
        if(!event.ok)refused++;
        break;
      case "crop":case "tooltip":case "transfer":case "reference":case "aim":
        validateCase(event,frames);
        cases.push(event);
        break;
      default:throw Error("Unknown recording event");
    }
  }
  check(!pending.size,"Missing RPC result");
  const data=lstatSync(join(directory,"frames.bin"));
  check(data.isFile()&&data.size===bytes,"Missing or extra frame data");
  const live={version:start.version,rpc,errors,stops,rpcMs:Math.round(rpcMs),spanMs:rpc?Math.round(lastResult-firstCall):null,actions,refused,
    frames:frames.length,frameBytes:bytes,recordMs:end.recordMs};
  return {digest:end.digest,live,cases,frames,events};
}
