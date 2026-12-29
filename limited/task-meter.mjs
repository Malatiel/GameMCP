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
const metrics=["wallMs",...counts,...rpc,...tokens,"compactions"];
const reportMetrics=[...metrics,"imageBase64Bytes","images","wallMinusRpcMs"];
const rates=reportMetrics.filter(k=>k!=="items"&&k!=="compactions");
const summaryKeys=new Set([...metrics,"startedMs","endedMs","completed","usageState"]);
const observations=new Set(["game_view","game_read","game_fast","game_window"]);
const inventoryScans=new Set(["triage","sort","review"]);
const inventoryBatches=new Set(["run","execute"]);
const batchStates=new Set(["complete","partial","paused","stopped"]);
export function countsTransfers(name,mode,state){
  return name==="game_inventory"&&inventoryBatches.has(mode)&&batchStates.has(state);
}
export function isObservation(name,mode,result){
  if(name==="game_input")return result?.observedAgain===true;
  if(name==="game_window"&&(mode==="status"||mode==="cancel"))return false;
  return observations.has(name)||name==="game_intent"&&["read","prepare","take","survey","run"].includes(mode)||
    name==="game_inventory"&&(mode==="inspect"||inventoryScans.has(mode))||
    name==="game_scene"&&[undefined,"image","ascii","map","delta","queue","survey"].includes(mode)||
    name==="game_director"&&["sample","changes","watch","start","poll"].includes(mode);
}
export function countsVerified(name,mode){
  return name==="game_director"&&mode==="run"||name==="game_inventory"&&inventoryScans.has(mode)||
    ["game_intent","game_scene"].includes(name)&&(mode==="run"||mode==="survey");
}
const inputs=new Set(["game_input","game_shortcut","game_activate"]);
const fields=(keys,value)=>Object.fromEntries(keys.map(k=>[k,value(k)]));
const integer=n=>Number.isSafeInteger(n)&&n>=0;

// Append only. The ledger stores fixed numeric rows, never server-supplied names,
// modes or content. Each request belongs to exactly one bucket.
const buckets=["other","game_window","game_view","game_read","game_inventory","game_memory",
  "game_skills","game_scene","game_intent","game_director","game_fast","game_shortcut",
  "game_rank","game_activate","game_flow","game_input.other","game_input.hover",
  "game_input.mouse-left","game_input.mouse-right","game_input.wheel","game_input.text",
  "game_input.key","game_input.label"];
const columns=["calls","ms","peakMs","errors","textBytes","imageBase64Bytes","images"];
const tools=new Map(),actions=new Map();
buckets.forEach((name,id)=>{
  if(name.startsWith("game_input."))actions.set(name.slice("game_input.".length),id);
  else tools.set(name,id);
});
function recordRpc(profile,name,mode,ms,failed,response){
  const id=name==="game_input"?(actions.get(mode)??actions.get("other")):(tools.get(name)??0);
  let row=profile.get(id);
  if(!row)profile.set(id,row=fields(columns,()=>0));
  row.calls++;
  row.ms+=ms;
  row.peakMs=Math.max(row.peakMs,ms);
  if(failed)row.errors++;
  // Count each content block once, excluding JSON framing and structured duplicates.
  if(Array.isArray(response?.content))for(const part of response.content){
    if(part?.type==="text"&&typeof part.text==="string")row.textBytes+=Buffer.byteLength(part.text);
    if(part?.type==="image"&&typeof part.data==="string"){
      row.images++;
      row.imageBase64Bytes+=Buffer.byteLength(part.data);
    }
  }
}
function validProfile(rows,{mcpCalls,mcpMs,mcpErrors}){
  if(rows==null)return true;
  if(!Array.isArray(rows)||rows.length>buckets.length)return false;
  const seen=new Set();
  let calls=0,ms=0,errors=0;
  for(const row of rows){
    if(!Array.isArray(row)||row.length!==columns.length+1||!row.every(integer))return false;
    const [id,count,time,peak,failed]=row;
    if(id>=buckets.length||seen.has(id)||!count||peak>time||time>peak*count||failed>count)return false;
    seen.add(id);
    calls+=count;
    ms+=time;
    errors+=failed;
  }
  return calls===mcpCalls&&ms===mcpMs&&errors===mcpErrors;
}

// Logical stops are successful RPCs. Keep only fixed numeric rows, even when
// the server includes free text, a cell, a ticket or a resumable checkpoint.
const preflightStates=new Set(["review","empty","need_empty"]);
const originalInventoryKeys=["run","triage","transfer","stopped","paused","resumed","reused","recovered",
  "samples","verificationMs","peakDiffPpm"];
const inventoryKeys=[...originalInventoryKeys,"partial","deferred","aimVerified","referenceWaits"];
// Append labels only. Omitted trailing zeros keep older histograms valid.
const stopStages=["other","baseline","hover","tooltip","return","restore","read","transfer",
  "binding","grid","tab","source","verify","catalogue"];
const stopReasons=["other","source_changed","rest_obscured","stale_target","source_not_restored",
  "focus_lost","cancelled","guard_failed","capture_failed","input_failed","interrupted","incomplete",
  "source_not_empty","source_unchanged","destination_unconfirmed","unstable","panel_changed",
  "reference_changed","destination_transition","invalid_image","destination_size_mismatch",
  "source_size_mismatch","source_not_occupied"];
const sampleLimit=65536,msLimit=125000,ppmLimit=1000000,cellLimit=64;
const bounded=(n,limit)=>integer(n)&&n<=limit?n:0;
const bucket=(keys,value)=>Math.max(0,keys.indexOf(value));
const histogram=counts=>counts.slice(0,counts.findLastIndex(n=>n>0)+1);
function recordInventory(stats,name,mode,result){
  if(name==="game_inventory"){
    // Keep the 0.10 ledger readable in both directions. Count each wrapper
    // once in the phase it performs, never its nested calls or plan preview.
    const state=result?.state;
    if(inventoryScans.has(mode)&&(["triaged","planned","stopped"].includes(state)||
        mode!=="triage"&&preflightStates.has(state)))mode="triage";
    else if(countsTransfers(name,mode,state)||mode==="execute"&&preflightStates.has(state))mode="run";
    else return;
  }else if(name!=="game_shortcut"||mode!=="transfer"||typeof result?.ok!=="boolean")return;
  const p=stats.inventory??={...fields(inventoryKeys,()=>0),
    stages:stopStages.map(()=>0),reasons:stopReasons.map(()=>0)};
  const d=result.diagnostics??{},m=result.metrics??{};
  p[mode]++;
  if(mode==="transfer" ? !result.ok : result.state==="stopped"){
    p.stopped++;
    p.stages[bucket(stopStages,d.stage)]++;
    const reason=bucket(stopReasons,d.code)||bucket(stopReasons,d.reason)||bucket(stopReasons,result.reason);
    p.reasons[reason]++;
  }
  if(mode==="run"&&result.state==="paused")p.paused++;
  if(mode!=="transfer"&&result.resumed===true)p.resumed++;
  if(mode==="triage"){
    p.reused+=bounded(m.reused,cellLimit);
    return;
  }
  // A run's totals already include its last transfer. Never add it twice.
  const run=mode==="run"?m:{};
  const samples=bounded(run.samples??d.samples,sampleLimit);
  p.samples+=samples;
  p.verificationMs+=bounded(run.verificationMs??d.elapsedMs,msLimit);
  p.peakDiffPpm=Math.max(p.peakDiffPpm,bounded(run.peakDiffPpm,ppmLimit),
    bounded(d.firstDiffPpm,ppmLimit),bounded(d.diffPpm,ppmLimit));
  if(mode==="run"){
    p.recovered+=bounded(run.recovered,cellLimit);
    if(result.state==="partial")p.partial++;
    // The top-level list includes earlier chunks. Count only new deferrals.
    p.deferred+=bounded(run.deferred,cellLimit);
    p.aimVerified+=bounded(run.aimVerified,cellLimit);
    p.referenceWaits+=bounded(run.referenceWaits,samples);
  }
  else if(result.ok&&d.reason==="verified"&&samples>1&&
      ["source_not_empty","source_unchanged","destination_unconfirmed"].includes(d.firstReason))p.recovered++;
}
function validInventory(row,rpcRows){
  if(row==null)return true;
  if(!rpcRows||!Array.isArray(row)||row.length!==3)return false;
  const [values,stages,reasons]=row;
  const valid=(data,keys)=>Array.isArray(data)&&data.length<=keys.length&&data.at(-1)!==0&&data.every(integer);
  if(!Array.isArray(values)||![originalInventoryKeys.length,inventoryKeys.length].includes(values.length)||!values.every(integer)||
      !valid(stages,stopStages)||!valid(reasons,stopReasons))return false;
  const [run,triage,transfer,stopped,paused,resumed,reused,recovered,samples,ms,peak,
    partial=0,deferred=0,aimVerified=0,referenceWaits=0]=values;
  const successes=name=>{
    const r=rpcRows.find(([id])=>id===tools.get(name));
    return r?r[1]-r[4]:0;
  };
  const calls=run+triage+transfer,checks=run+transfer;
  const sum=entries=>entries.reduce((a,b)=>a+b,0);
  return calls>0&&integer(calls)&&run+triage<=successes("game_inventory")&&transfer<=successes("game_shortcut")&&
    paused+partial<=run&&stopped+paused+partial<=calls&&sum(stages)===stopped&&sum(reasons)===stopped&&resumed<=run+triage&&
    deferred<=run*cellLimit&&aimVerified<=run*cellLimit&&referenceWaits<=samples&&
    reused<=triage*cellLimit&&recovered<=run*cellLimit+transfer&&samples<=checks*sampleLimit&&
    ms<=checks*msLimit&&peak<=(checks?ppmLimit:0);
}
function inventoryReport(row){
  if(row==null)return null;
  const [values,stages,reasons]=row;
  const nonzero=(data,keys)=>Object.fromEntries(keys.flatMap((k,i)=>data[i]?[[k,data[i]]]:[]));
  return {...Object.fromEntries(values.map((value,i)=>[inventoryKeys[i],value])),
    stages:nonzero(stages,stopStages),reasons:nonzero(reasons,stopReasons)};
}
function reportSummary(entry){
  if(!entry)return null;
  const rpcProfile=entry.rpcProfile==null?null:Object.fromEntries(entry.rpcProfile.map(([id,...values])=>
    [buckets[id],Object.fromEntries(columns.map((key,i)=>[key,values[i]]))]));
  // Derived at read time. Legacy entries without a profile have unknown
  // payload sizes. Concurrent cancellation can make the time difference negative.
  const sum=key=>rpcProfile?Object.values(rpcProfile).reduce((n,r)=>n+r[key],0):null;
  return {...entry,rpcProfile,inventoryProfile:inventoryReport(entry.inventoryProfile),
    imageBase64Bytes:sum("imageBase64Bytes"),images:sum("images"),
    wallMinusRpcMs:entry.mcpMs==null?null:entry.wallMs-entry.mcpMs};
}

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
    metrics.every(k=>entry[k]===null||integer(entry[k])||k==="compactions"&&!Object.hasOwn(entry,k));
}

// Reuse the local profile store for its integrity checks and revision-guarded writes.
function ledger(options,readOnly=false){
  const {directory=root}=options,key=scope(options);
  if(!readOnly)mkdirSync(directory,{recursive:true});
  const db=openProfiles("task-meter",{directory});
  const {revision,data,warning}=db.read();
  check(!warning,"Measurement storage unavailable");
  const book=data??{schema:1,runs:[],active:[]};
  check(book.schema===1&&Array.isArray(book.runs)&&book.runs.length<=256&&
    book.runs.every(r=>validSummary(r?.summary)&&validProfile(r.rpcProfile,r.summary)&&
      validInventory(r.inventoryProfile,r.rpcProfile))&&
    Array.isArray(book.active)&&book.active.length<=32&&
    book.active.every(r=>integer(r?.startedMs)&&validId(r.id)));
  const matches=r=>r.key===key;
  const active=book.active.find(matches);
  // Schema 1 summaries predating compaction tracking have unknown counts.
  const records=book.runs.filter(matches).map(r=>({compactions:null,...r.summary,
    rpcProfile:r.rpcProfile,inventoryProfile:r.inventoryProfile}));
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
  function append(summary,id,rpcProfile,inventoryProfile){
    if(id!==undefined){
      check(validId(id)&&id===active?.id,"Unknown measurement");
      book.active=book.active.filter(r=>r!==active);
    }
    check(!records.some(r=>r.completed&&r.startedMs<summary.endedMs&&summary.startedMs<r.endedMs),
      "Overlapping task measurements");
    // Keep the extension outside the strict schema 1 summary allowlist.
    book.runs.unshift({key,summary,...(rpcProfile?{rpcProfile}:{}),...(inventoryProfile?{inventoryProfile}:{})});
    book.runs=book.runs.sort((a,b)=>b.summary.endedMs-a.summary.endedMs).slice(0,256);
    check(book.runs.some(r=>r.summary===summary),"History full for the requested interval");
    save();
    return comparison(records,{...summary,rpcProfile,inventoryProfile});
  }
  function compare(baseline){
    const current=records.find(r=>r.completed&&r.items>0);
    check(current,"No completed workload");
    const start=baseline===undefined?undefined:time(baseline);
    const prior=records.find(r=>r.completed&&r.items>0&&r.endedMs<=current.startedMs&&
      (start===undefined||r.startedMs===start));
    check(prior,"Missing completed baseline");
    const report=comparison([prior],current);
    if(records[0]!==current)report.comparisonNotes.push("skippedIncompleteOrEmptyCurrent");
    if(baseline!==undefined)report.comparisonNotes.push("pinnedBaseline");
    return report;
  }
  if(readOnly)return {compare};
  return {active,begin,append,show:()=>comparison(records,records[0])};
}

function comparison(records,current=null){
  const prior=current?records.filter(r=>r.endedMs<=current.startedMs):[];
  const previous=prior.find(r=>r.completed)??null;
  const pair=[current,previous].filter(Boolean);
  const noResponses=pair.some(r=>r.llmCalls===0);
  const comparisonNotes=[];
  if(current&&!current.completed)comparisonNotes.push("incompleteRun");
  if(current&&!previous)comparisonNotes.push("noCompletedBaseline");
  if(prior.length&&prior[0]!==previous)comparisonNotes.push("skippedIncomplete");
  if(previous&&current.items!=null&&previous.items!=null&&current.items!==previous.items)
    comparisonNotes.push("differentItemCounts");
  if(pair.some(r=>r.usageState==="unavailable"))comparisonNotes.push("usageUnavailable");
  if(noResponses)comparisonNotes.push("noRecordedResponses");
  if(pair.some(r=>r.usageState==="recorded"&&r.compactions===null))comparisonNotes.push("compactionUnknown");
  if(pair.some(r=>r.compactions>0))comparisonNotes.push("compactionObserved");
  function compare(a,b,keys){
    if(!a||!b||!current.completed)return {current:a,previous:b,delta:null,percent:null};
    // A window with no recorded responses cannot demonstrate token savings.
    const delta=fields(keys,k=>a[k]==null||b[k]==null||noResponses&&tokens.includes(k)?null:a[k]-b[k]);
    const percent=fields(keys,k=>delta[k]==null||!b[k]?null:Math.round(10000*delta[k]/b[k])/100);
    return {current:a,previous:b,delta,percent};
  }
  const unit=r=>r?.items>0?fields(rates,k=>r[k]==null?null:r[k]/r.items):null;
  const a=reportSummary(current),b=reportSummary(previous);
  return {...compare(a,b,reportMetrics),perItem:compare(unit(a),unit(b),rates),comparisonNotes};
}

async function saveRun(options,stats,id){
  const {start,end,clock=Date.now,completed=true,usage=false,path}=options;
  const startedMs=time(start),now=time(clock()),endedMs=time(end??now);
  check(startedMs<endedMs&&endedMs<=now,"Invalid or future measurement interval");
  check(typeof completed==="boolean"&&typeof usage==="boolean");
  const summary={startedMs,endedMs,wallMs:endedMs-startedMs,completed,
    ...fields(counts,k=>options[k]??null),...fields(rpc,k=>stats[k]??null),
    usageState:"disabled",compactions:null,...fields(tokens,()=>null)};
  if(usage){
    try {
      // Only already logged responses of the selected Codex thread in [start,end).
      const {calls,input,cached,uncached,output,compactions}=await currentUsage({start:startedMs,end:endedMs,path});
      Object.assign(summary,{usageState:"recorded",llmCalls:calls,input,cached,uncached,output,compactions,
        total:input+output,nonCached:uncached+output});
    }catch{summary.usageState="unavailable"}
  }
  const rows=stats.rpcProfile?Array.from(stats.rpcProfile,([id,row])=>[id,...columns.map(k=>row[k])]):null;
  const p=stats.inventory;
  const keys=p&&(p.partial||p.deferred||p.aimVerified||p.referenceWaits)?inventoryKeys:originalInventoryKeys;
  const inventory=p?[keys.map(k=>p[k]),histogram(p.stages),histogram(p.reasons)]:null;
  check(validSummary(summary)&&validProfile(rows,summary)&&validInventory(inventory,rows));
  return ledger(options).append(summary,id,rows,inventory);
}

export function openTaskMeter(options){
  options={...options};
  scope(options);
  const {clock=Date.now,start=clock()}=options;
  const startedMs=time(start);
  const stats={...fields(rpc,()=>0),rpcProfile:new Map()};
  let closed=false,pending=0;
  async function call(name,run,mode,decode){
    check(!closed,"Measurement closed");
    const before=clock();
    pending++;
    stats.mcpCalls++;
    if(inputs.has(name)&&!(name==="game_shortcut"&&mode==="lookup")||
        name==="game_inventory"&&(inventoryBatches.has(mode)||mode==="survey")||
        countsVerified(name,mode))stats.mcpInputs++;
    let response,reply,after,failed=true;
    try{
      response=await run();
      after=clock();
      // Decode once, outside RPC timing. A failed follow-up leaves the input successful.
      reply=decode?decode(response):response;
      failed=!!response?.isError;
      return reply;
    }finally{
      pending--;
      const ms=Math.max(0,(after??clock())-before);
      stats.mcpMs+=ms;
      if(failed)stats.mcpErrors++;
      else recordInventory(stats,name,mode,reply?.result);
      if(isObservation(name,mode,failed?undefined:reply?.result))stats.mcpObservations++;
      recordRpc(stats.rpcProfile,name,mode,ms,failed,response);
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
    ...fields(["directory","game","task","id","start","end","baseline",...counts,...rpc],()=>str),
    usage:flag,incomplete:flag
  }});
  const [cmd]=positionals;
  check(positionals.length===1&&["start","finish","show","compare"].includes(cmd));
  if(cmd==="compare"){
    check(Object.keys(values).every(k=>["directory","game","task","baseline"].includes(k)));
    return ledger(values,true).compare(values.baseline);
  }
  check(values.baseline===undefined);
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
    console.error("Check the task interval, active marker and storage. Use start|finish|show --game NAME --task NAME [--start TIME --end TIME] [--usage] or compare --game NAME --task NAME [--baseline START_TIME] with two completed non-empty runs.");
    process.exitCode=1;
  }
}
