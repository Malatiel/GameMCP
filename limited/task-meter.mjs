// Client side only. Store bounded numeric summaries, never RPC payloads or log lines.
import {createHash,randomBytes} from "node:crypto";
import {mkdirSync} from "node:fs";
import {join} from "node:path";
import {parseArgs} from "node:util";
import {currentUsage} from "./fast/meter.mjs";
import {openProfiles} from "./profile-store.mjs";

const root=join(import.meta.dirname,".work","task-metrics");
const counts=["items","operations","observations"];
const rpc=["mcpCalls","mcpMs","mcpErrors","mcpObservations","mcpInputs"];
const tokens=["llmCalls","input","cached","uncached","output","total","nonCached"];
const metrics=["wallMs",...counts,...rpc,...tokens];
const summaryKeys=new Set([...metrics,"startedMs","endedMs","completed","usageState"]);
const observations=new Set(["game_view","game_read","game_fast","game_window"]);
export function isObservation(name,mode){
  return observations.has(name)||name==="game_intent"&&["read","prepare","take","survey","run"].includes(mode)||name==="game_inventory"&&mode==="inspect"||
    name==="game_scene"&&[undefined,"image","ascii","map","delta","queue","survey"].includes(mode)||
    name==="game_director"&&["sample","changes","watch","start","poll"].includes(mode);
}
export function countsVerified(name,mode){
  return name==="game_director"&&mode==="run"||["game_intent","game_scene"].includes(name)&&(mode==="run"||mode==="survey");
}
const inputs=new Set(["game_input","game_shortcut","game_activate"]);
const fields=(keys,value)=>Object.fromEntries(keys.map(k=>[k,value(k)]));
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const validId=s=>typeof s==="string"&&/^[a-f0-9]{24}$/.test(s);
const makeId=()=>randomBytes(12).toString("hex");
function check(test,message="Invalid task measurement"){
  if(!test)throw Error(message);
}
function time(value){
  if(typeof value==="string"){
    if(/^\d{1,16}$/.test(value))value=Number(value);
    else if(/^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value))value=Date.parse(value);
  }
  check(integer(value)&&value<=8640000000000000,"Invalid timestamp");
  return value;
}

function scope({game,task}){
  check([game,task].every(x=>typeof x==="string"&&/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/.test(x)));
  return createHash("sha256").update(JSON.stringify([game,task])).digest("hex");
}
function validSummary(entry){
  return entry&&integer(entry.startedMs)&&integer(entry.endedMs)&&entry.wallMs>0&&
    entry.endedMs-entry.startedMs===entry.wallMs&&typeof entry.completed==="boolean"&&
    ["disabled","recorded","unavailable"].includes(entry.usageState)&&
    Object.keys(entry).every(k=>summaryKeys.has(k))&&
    metrics.every(k=>entry[k]===null||integer(entry[k]));
}

// Reuse the local profile store for its integrity checks and revision-guarded writes.
function ledger(options){
  const {directory=root}=options,key=scope(options);
  mkdirSync(directory,{recursive:true});
  const db=openProfiles("task-meter",{directory});
  const {revision,data,warning}=db.read();
  check(!warning,"Measurement storage unavailable");
  const book=data??{schema:1,runs:[],active:[]};
  check(book.schema===1&&Array.isArray(book.runs)&&book.runs.length<=256&&
    book.runs.every(r=>validSummary(r?.summary))&&Array.isArray(book.active)&&book.active.length<=32&&
    book.active.every(r=>integer(r?.startedMs)&&validId(r.id)));
  const matches=r=>r.key===key;
  const active=book.active.find(matches);
  const records=book.runs.filter(matches).map(r=>r.summary);
  function save(){
    check(db.commit(revision,book).ok,"Measurement storage changed or unavailable");
  }
  function begin(startedMs){
    book.active=book.active.filter(r=>r.startedMs>startedMs-86400000);
    check(!book.active.some(matches)&&book.active.length<32,"A measurement is active");
    const id=makeId();
    book.active.unshift({key,id,startedMs});
    save();
    return {id,startedMs};
  }
  function append(summary,id){
    if(id!==undefined){
      check(validId(id)&&id===active?.id,"Unknown measurement");
      book.active=book.active.filter(r=>r!==active);
    }
    check(!records.some(r=>r.completed&&r.startedMs<summary.endedMs&&summary.startedMs<r.endedMs),
      "Overlapping task measurements");
    book.runs.unshift({key,summary});
    book.runs=book.runs.sort((a,b)=>b.summary.endedMs-a.summary.endedMs).slice(0,256);
    check(book.runs.some(r=>r.summary===summary),"History full for the requested interval");
    save();
    return comparison(records,summary);
  }
  return {active,begin,append,show:()=>comparison(records,records[0])};
}

function comparison(records,current){
  const previous=current&&records.find(r=>r.completed&&r.endedMs<=current.startedMs);
  const rates=["wallMs","mcpMs","mcpCalls","llmCalls","total","nonCached"];
  const unit=r=>r?.items>0?fields(rates,k=>r[k]==null?null:r[k]/r.items):null;
  const a=unit(current),b=unit(previous);
  const perItem={current:a,previous:b,percent:a&&b?fields(rates,k=>
    a[k]==null||!b[k]?null:Math.round(10000*(a[k]-b[k])/b[k])/100):null};
  if(!previous)return {current:current??null,previous:null,delta:null,percent:null,perItem};
  const delta=fields(metrics,k=>current[k]==null||previous[k]==null?null:current[k]-previous[k]);
  const percent=fields(metrics,k=>delta[k]==null||!previous[k]?null:
    Math.round(10000*delta[k]/previous[k])/100);
  return {current,previous,delta,percent,perItem};
}

async function saveRun(options,stats,id){
  const {start,end,clock=Date.now,completed=true,usage=false,path}=options;
  const startedMs=time(start),now=time(clock()),endedMs=time(end??now);
  check(startedMs<endedMs&&endedMs<=now,"Invalid or future measurement interval");
  check(typeof completed==="boolean"&&typeof usage==="boolean");
  const summary={startedMs,endedMs,wallMs:endedMs-startedMs,completed,
    ...fields(counts,k=>options[k]??null),...fields(rpc,k=>stats[k]??null),
    usageState:"disabled",...fields(tokens,()=>null)};
  if(usage){
    try {
      // Only already logged responses of the selected Codex thread in [start,end).
      const {calls,input,cached,uncached,output}=await currentUsage({start:startedMs,end:endedMs,path});
      Object.assign(summary,{usageState:"recorded",llmCalls:calls,input,cached,uncached,output,
        total:input+output,nonCached:uncached+output});
    }catch{summary.usageState="unavailable"}
  }
  check(validSummary(summary));
  return ledger(options).append(summary,id);
}

export function openTaskMeter(options){
  options={...options};
  scope(options);
  const {clock=Date.now,start=clock()}=options;
  const startedMs=time(start);
  const stats=fields(rpc,()=>0);
  let closed=false,pending=0;
  async function call(name,run,mode){
    check(!closed,"Measurement closed");
    const before=clock();
    pending++;
    stats.mcpCalls++;
    if(isObservation(name,mode))stats.mcpObservations++;
    if(inputs.has(name)&&!(name==="game_shortcut"&&mode==="lookup")||
        name==="game_inventory"&&(mode==="run"||mode==="survey")||
        countsVerified(name,mode))stats.mcpInputs++;
    try{
      const response=await run();
      if(response?.isError)stats.mcpErrors++;
      return response;
    }catch(error){
      stats.mcpErrors++;
      throw error;
    }finally{
      pending--;
      stats.mcpMs+=Math.max(0,clock()-before);
    }
  }
  async function finish(result={}){
    check(!closed,"Measurement closed");
    check(!pending,"Measurement has pending calls");
    closed=true;
    try{
      return await saveRun({...options,...result,game:options.game,task:options.task,directory:options.directory,
        clock,start:result.start??startedMs},stats);
    }catch(error){closed=false;throw error}
  }
  return Object.freeze({startedMs,call,finish});
}

async function cli(){
  const str={type:"string"},flag={type:"boolean"};
  const {positionals,values}=parseArgs({allowPositionals:true,options:{
    ...fields(["directory","game","task","id","start","end",...counts,...rpc],()=>str),
    usage:flag,incomplete:flag
  }});
  const [cmd]=positionals;
  check(positionals.length===1&&["start","finish","show"].includes(cmd));
  const book=ledger(values);
  if(cmd==="show")return book.show();
  if(cmd==="start")return book.begin(Date.now());
  for(const key of [...counts,...rpc])if(values[key]!==undefined){
    check(/^\d+$/.test(values[key]));
    values[key]=Number(values[key]);
  }
  check(!(values.id&&values.start));
  const marker=values.start===undefined?book.active:undefined;
  if(!values.start)check(marker&&(!values.id||marker.id===values.id),"No matching measurement");
  return saveRun({...values,start:values.start??marker.startedMs,completed:!values.incomplete},values,marker?.id);
}
if(import.meta.main){
  try{console.log(JSON.stringify(await cli()))}
  catch{
    console.error("Check the task interval, active marker and storage. Use start|finish|show --game NAME --task NAME [--start TIME --end TIME] [--usage]");
    process.exitCode=1;
  }
}
