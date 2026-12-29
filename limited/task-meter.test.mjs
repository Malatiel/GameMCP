import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync,writeFileSync,readFileSync} from "node:fs";
import {openTaskMeter} from "./task-meter.mjs";
import {openProfiles} from "./profile-store.mjs";

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),"game-task-"));
  t.after(()=>{
    for(const f of readdirSync(directory))unlinkSync(join(directory,f));
    rmdirSync(directory);
  });
  let now=100;
  const options={directory,game:"private-game",task:"private-task",clock:()=>now};
  return {directory,open:(overrides={})=>openTaskMeter({...options,...overrides}),tick:n=>now+=n};
}

test("a task records calls and compares the last completed run for the same scope",async t=>{
  const {directory,open,tick}=fixture(t);
  const m=open();
  const payload={text:"private payload"};
  assert.equal(await m.call("game_view",async()=>{tick(8);return payload}),payload);
  await assert.rejects(m.call("game_input",()=>{tick(2);throw Error("private error")}),/private error/);
  assert.ok((await m.call("game_shortcut",()=>({isError:true}))).isError);
  tick(10);
  const {current:a,previous}=await m.finish({items:4,operations:7,observations:9});
  assert.equal(previous,null);
  assert.equal(a.compactions,null);
  assert.deepEqual([a.mcpCalls,a.mcpMs,a.mcpErrors,a.mcpInputs,a.mcpObservations],[3,10,2,2,1]);
  assert.deepEqual([a.wallMs,a.items,a.operations,a.observations,a.llmCalls,a.total],[20,4,7,9,null,null]);
  await assert.rejects(m.finish(),/closed/);
  await assert.rejects(m.call("game_view",()=>{}),/closed/);
  for(const scope of [{game:"other"},{task:"other"},{}]){
    const b=open(scope);
    tick(10);
    const run=await b.finish({completed:!!Object.keys(scope).length});
    if(Object.keys(scope).length)assert.equal(run.previous,null);
  }
  const c=open();
  tick(14);
  const report=await c.finish({items:7});
  assert.deepEqual(report.previous,a);
  assert.equal(report.delta.wallMs,-6);
  assert.equal(report.delta.items,3);
  assert.equal(report.delta.total,null);
  assert.equal(report.percent.wallMs,-30);
  assert.equal(report.current.mcpCalls,0);
  assert.equal(report.current.operations,null);
  assert.equal(report.perItem.current.wallMs,2);
  assert.equal(report.perItem.previous.wallMs,5);
  assert.equal(report.perItem.percent.wallMs,-60);
  assert.equal(report.perItem.delta.wallMs,-3);
  assert.equal(report.perItem.current.nonCached,null);
  assert.equal(report.perItem.percent.nonCached,null);
  for(const file of readdirSync(directory))
    assert.doesNotMatch(readFileSync(join(directory,file),"utf8"),/private|game_view/);
});

test("window control requests are calls only and inventory triage counts both reading and input",async t=>{
  const {open,tick}=fixture(t);
  const m=open();
  for(const mode of ["status","cancel",undefined])await m.call("game_window",()=>({}),mode);
  await m.call("game_inventory",()=>({}),"triage");
  tick(1);
  const {current}=await m.finish();
  assert.deepEqual([current.mcpCalls,current.mcpObservations,current.mcpInputs],[4,2,1]);
});

test("inventory stops, resumed work and verification samples remain distinct from RPC errors",async t=>{
  const {directory,open,tick}=fixture(t);
  const first=open();
  tick(1);
  const baseline=(await first.finish()).current;
  assert.equal(baseline.inventoryProfile,null);
  const meter=open();
  const call=(mode,result)=>meter.call(mode==="transfer"?"game_shortcut":"game_inventory",()=>({result}),mode);
  await call("triage",{state:"stopped",reason:"private ocr",resume:"private ticket",
    diagnostics:{stage:"tooltip",code:"capture_failed",cell:22,elapsedMs:300}});
  await call("triage",{state:"planned",resumed:true,metrics:{reused:5,verified:9}});
  await call("run",{state:"paused",resume:"private chunk",items:1});
  await call("run",{state:"stopped",diagnostics:{stage:"transfer",reason:"source_not_empty",
    samples:3,elapsedMs:52,diffPpm:30,firstDiffPpm:10000},reason:"private path"});
  await call("run",{state:"complete",resumed:true,metrics:{samples:6,verificationMs:11,recovered:2,peakDiffPpm:45},
    diagnostics:{stage:"transfer",samples:2,elapsedMs:4,diffPpm:29}});
  await call("transfer",{ok:true,diagnostics:{stage:"transfer",reason:"verified",
    firstReason:"destination_unconfirmed",samples:2,elapsedMs:19,diffPpm:10}});
  await call("transfer",{ok:false,reason:"source_unchanged",diagnostics:{stage:"transfer",samples:1}});
  await meter.call("game_inventory",()=>({isError:true,result:{state:"stopped"}}),"run");
  await assert.rejects(meter.call("game_inventory",()=>{throw Error("private")},"run"));
  tick(1);
  const {current,previous,delta}=await meter.finish({items:4});
  assert.deepEqual(previous,baseline);
  assert.deepEqual([current.mcpErrors,current.mcpCalls],[2,9]);
  assert.deepEqual(current.inventoryProfile,{
    run:3,triage:2,transfer:2,stopped:3,paused:1,resumed:2,reused:5,recovered:3,
    samples:12,verificationMs:82,peakDiffPpm:10000,
    stages:{tooltip:1,transfer:2},reasons:{capture_failed:1,source_not_empty:1,source_unchanged:1}
  });
  assert.equal(Object.hasOwn(delta,"inventoryProfile"),false);
  const next=open();
  tick(1);
  assert.deepEqual((await next.finish()).previous,current);
  for(const name of readdirSync(directory))
    assert.doesNotMatch(readFileSync(join(directory,name),"utf8"),/private|capture_failed|source_not_empty|tooltip/);
});

test("partial runs track new deferrals once and load alongside historical inventory totals",async t=>{
  const {open,tick}=fixture(t),first=open();
  await first.call("game_inventory",()=>({result:{state:"complete"}}),"run");
  tick(1);
  const original=(await first.finish()).current;
  const meter=open();
  for(const result of [
    {state:"paused",deferred:[7],metrics:{deferred:1,aimVerified:2,samples:3,referenceWaits:1}},
    {state:"partial",resumed:true,deferred:[7],metrics:{aimVerified:1,samples:2,referenceWaits:1}}
  ])await meter.call("game_inventory",()=>({result}),"run");
  tick(1);
  const {current,previous}=await meter.finish();
  assert.deepEqual(previous,original);
  assert.deepEqual(current.inventoryProfile,{
    run:2,triage:0,transfer:0,stopped:0,paused:1,resumed:1,reused:0,recovered:0,samples:5,
    verificationMs:0,peakDiffPpm:0,partial:1,deferred:1,aimVerified:3,referenceWaits:2,stages:{},reasons:{}
  });
  const next=open();
  tick(1);
  assert.deepEqual((await next.finish()).previous,current);
});

test("untrusted inventory labels, numbers and unrelated calls cannot expand the ledger",async t=>{
  const {directory,open,tick}=fixture(t);
  const m=open();
  for(const [name,mode,result] of [
    ["game_inventory","plan",{state:"stopped"}],["game_shortcut","lookup",{ok:false}],
    ["game_inventory","run",{state:"triaged"}],["game_inventory","triage",{state:"complete"}],
    ["game_shortcut","transfer",{ok:1}],["game_scene","run",{state:"stopped"}]
  ])await m.call(name,()=>({result}),mode);
  for(let i=0;i<1000;i++)await m.call("game_inventory",()=>({result:{state:"stopped",resumed:"private",
    diagnostics:{stage:i?"private"+i:"constructor",code:["focus_lost"],reason:"private"+i,
      samples:-1,diffPpm:1000001,firstDiffPpm:"9",elapsedMs:Infinity,cell:999},
    metrics:{samples:"100",peakDiffPpm:NaN,verificationMs:Number.MAX_SAFE_INTEGER,recovered:1.5},
    reason:"private/secret",resume:"private"+i}}),"run");
  tick(1);
  const report=await m.finish();
  assert.deepEqual(report.current.inventoryProfile,{
    run:1000,triage:0,transfer:0,stopped:1000,paused:0,resumed:0,reused:0,recovered:0,
    samples:0,verificationMs:0,peakDiffPpm:0,stages:{other:1000},reasons:{other:1000}
  });
  assert.doesNotMatch(JSON.stringify(report),/private|secret|constructor/);
  const {data}=openProfiles("task-meter",{directory}).read();
  const row=data.runs[0].inventoryProfile;
  assert.ok(JSON.stringify(row).length<500);
  assert.ok(row.flat().every(Number.isSafeInteger));
  assert.doesNotMatch(JSON.stringify(data),/private|secret|constructor/);
});

test("stored inventory profiles reject malformed rows, impossible totals and unknown counters",async t=>{
  const {directory,open,tick}=fixture(t);
  const meter=open();
  await meter.call("game_inventory",()=>({result:{state:"stopped"}}),"run");
  tick(1);
  await meter.finish();
  const db=openProfiles("task-meter",{directory});
  const original=db.read().data;
  for(const change of [
    row=>row.push("private"),row=>row[0].push(0),row=>row[1].push(0),row=>row[2][0]="private",
    row=>row[0][0]=2,row=>row[0][0]=-1,row=>row[1][0]++,row=>row[2][0]++
  ]){
    const data=structuredClone(original);
    change(data.runs[0].inventoryProfile);
    assert.equal(db.commit(db.read().revision,data).ok,true);
    const subsequent=open();
    tick(1);
    await assert.rejects(subsequent.finish(),/Invalid task measurement/);
  }
});

test("RPC profile partitions calls, elapsed time, peaks and content bytes without storing identifiers",async t=>{
  const {directory,open,tick}=fixture(t);
  const meter=open();
  const content=[{type:"text",text:"ёж"},{type:"text",text:"!"},{type:"image",data:"YQ=="},
    {type:"image",data:"YmM="}];
  await meter.call("game_view",()=>{tick(8);return {content,structuredContent:{duplicate:content}}});
  await meter.call("game_view",()=>{tick(3);return {content:[{type:"text",text:"bad"}],isError:true}});
  await assert.rejects(meter.call("game_input",()=>{tick(6);throw Error("private")},"mouse-left"));
  for(let i=0;i<100;i++){
    await meter.call("game_input",()=>({}),"private-"+i);
    await meter.call("game_private_"+i,()=>({}));
  }
  const {current}=await meter.finish();
  const rows=current.rpcProfile;
  assert.deepEqual(Object.keys(rows).sort(),["game_input.mouse-left","game_input.other","game_view","other"]);
  assert.deepEqual(rows.game_view,{calls:2,ms:11,peakMs:8,errors:1,textBytes:8,imageBase64Bytes:8,images:2});
  assert.deepEqual(rows["game_input.mouse-left"],
    {calls:1,ms:6,peakMs:6,errors:1,textBytes:0,imageBase64Bytes:0,images:0});
  assert.deepEqual([rows["game_input.other"].calls,rows.other.calls],[100,100]);
  for(const [field,metric] of [["calls","mcpCalls"],["ms","mcpMs"],["errors","mcpErrors"]])
    assert.equal(Object.values(rows).reduce((sum,row)=>sum+row[field],0),current[metric]);
  const next=open();
  tick(1);
  const report=await next.finish({items:1});
  assert.deepEqual(report.current.rpcProfile,{});
  assert.deepEqual(report.previous.rpcProfile,rows);
  assert.equal(Object.hasOwn(report.delta,"rpcProfile"),false);
  assert.equal(Object.hasOwn(report.perItem.current,"rpcProfile"),false);
  for(const file of readdirSync(directory))
    assert.doesNotMatch(readFileSync(join(directory,file),"utf8"),/private|game_view|mouse-left|ёж|YQ==/);
});

test("comparison pins a completed non-empty run and computes payload and timing rates without writes",async t=>{
  const {directory,open,tick}=fixture(t);
  const save=async(items,completed,images)=>{
    const meter=open();
    await meter.call("game_view",()=>{tick(2);return {content:Array.from({length:images},
      ()=>({type:"image",data:"YQ=="}))}});
    tick(6);
    return (await meter.finish({items,completed})).current;
  };
  const baseline=await save(2,true,4);
  const other=await save(1,true,3);
  const latest=await save(4,true,2);
  await save(0,true,0);
  await save(3,false,0);
  const compare=(...args)=>JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"task-meter.mjs"),
    "compare","--game","private-game","--task","private-task","--directory",directory,...args],
    {encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","pipe"]}));
  const db=openProfiles("task-meter",{directory}),revision=db.read().revision;
  assert.deepEqual(compare().previous,other);
  const report=compare("--baseline",String(baseline.startedMs));
  assert.deepEqual(report.current,latest);
  assert.deepEqual(report.previous,baseline);
  assert.equal(report.previous.imageBase64Bytes,16);
  assert.equal(report.current.images,2);
  assert.equal(report.current.wallMinusRpcMs,6);
  assert.equal(report.perItem.current.wallMinusRpcMs,1.5);
  assert.equal(report.perItem.percent.imageBase64Bytes,-75);
  assert.equal(report.percent.images,-50);
  assert.equal(report.delta.llmCalls,null);
  assert.ok(report.comparisonNotes.includes("differentItemCounts"));
  assert.throws(()=>compare("--baseline",String(latest.startedMs)));
  assert.throws(()=>compare("--baseline","9"));
  assert.equal(db.read().revision,revision);
});

test("thousands of calls use fixed numeric rows and inconsistent stored totals fail validation",async t=>{
  const {directory,open,tick}=fixture(t);
  const meter=open();
  const reply={content:[{type:"text",text:"{}"},{type:"image",data:"YQ=="}]};
  for(let i=0;i<3123;i++)await meter.call(i%2?"game_view":"game_input",()=>reply,"hover");
  tick(1);
  const {current}=await meter.finish();
  assert.equal(current.mcpCalls,3123);
  assert.equal(current.rpcProfile.game_view.calls,1561);
  assert.equal(current.rpcProfile["game_input.hover"].images,1562);
  const db=openProfiles("task-meter",{directory});
  const {revision,data}=db.read();
  const [{summary,rpcProfile}]=data.runs;
  assert.equal(Object.hasOwn(summary,"rpcProfile"),false);
  assert.equal(rpcProfile.length,2);
  assert.ok(rpcProfile.every(row=>row.every(Number.isSafeInteger)));
  summary.mcpCalls++;
  assert.equal(db.commit(revision,data).ok,true);
  const next=open();
  tick(1);
  await assert.rejects(next.finish(),/Invalid task measurement/);
});

test("malformed responses count once and local decoding time stays outside RPC latency",async t=>{
  const {open,tick}=fixture(t);
  const meter=open();
  await assert.rejects(meter.call("game_view",()=>{
    tick(3);
    return {content:[{type:"text",text:"invalid"}]};
  },undefined,reply=>{tick(8);return JSON.parse(reply.content[0].text)}),SyntaxError);
  const {current}=await meter.finish();
  assert.deepEqual([current.mcpCalls,current.mcpErrors,current.mcpMs,current.wallMs],[1,1,3,11]);
  assert.deepEqual(current.rpcProfile.game_view,
    {calls:1,ms:3,peakMs:3,errors:1,textBytes:7,imageBase64Bytes:0,images:0});
});

test("usage is opt-in, counts unique responses on a half-open interval and keeps missing data distinct",async t=>{
  const {directory,open}=fixture(t);
  const path=join(directory,"synthetic.jsonl");
  const event=(timestamp,id)=>JSON.stringify({type:"token_usage_record",timestamp,payload:{
    response_id:id,usage:{input_tokens:40,cached_input_tokens:35,output_tokens:8}
  }});
  writeFileSync(path,[event(19,"skip"),event(20,"a"),event(21,"a"),event(29,"b"),event(30,"other")].join("\n"));
  const a=await open({path}).finish({start:20,end:30,usage:true,items:4});
  assert.equal(a.perItem.current.nonCached,6.5);
  assert.equal(a.perItem.previous,null);
  assert.deepEqual([a.current.llmCalls,a.current.input,a.current.cached,a.current.output,
    a.current.uncached,a.current.total,a.current.nonCached],[2,80,70,16,10,96,26]);
  const b=await open({path,usage:true}).finish({start:30,end:40,items:2});
  assert.equal(b.perItem.percent.llmCalls,0);
  assert.equal(b.perItem.percent.nonCached,0);
  assert.equal(b.delta.llmCalls,-1);
  assert.equal(b.percent.total,-50);
  const none=await open({path,usage:true}).finish({start:40,end:50,items:0});
  assert.equal(none.current.llmCalls,0);
  assert.equal(none.perItem.current,null);
  assert.equal(none.perItem.percent,null);
  const missing=await open({path:join(directory,"missing"),usage:true}).finish({start:50,end:60});
  assert.equal(missing.current.llmCalls,null);
  assert.equal(missing.current.usageState,"unavailable");
  assert.equal(missing.current.compactions,null);
  assert.ok(missing.comparisonNotes.includes("usageUnavailable"));
  assert.equal(missing.delta.input,null);
  assert.equal((await open({path}).finish({start:60,end:70})).current.usageState,"disabled");
});

test("unequal completed workloads retain gross totals and expose compaction alongside per-item rates",async t=>{
  const {directory,open}=fixture(t);
  const path=join(directory,"private.jsonl");
  const event=(timestamp,id,input,cached,output)=>JSON.stringify({type:"token_usage_record",timestamp,payload:{
    response_id:id,usage:{input_tokens:input,cached_input_tokens:cached,output_tokens:output}
  }});
  writeFileSync(path,[event(10,"private-id",2200,1760,220),
    JSON.stringify({timestamp:30,type:"compacted",payload:{message:"private summary"}}),
    event(31,"private-response",9800,4900,490)].join("\n"));
  const first=await open({path,usage:true}).finish({start:10,end:30,items:22,operations:44});
  assert.ok(first.comparisonNotes.includes("noCompletedBaseline"));
  const report=await open({path,usage:true}).finish({start:30,end:50,items:49,operations:49});
  const {current,previous,perItem,comparisonNotes}=report;
  assert.deepEqual([current.compactions,previous.compactions,current.total,current.nonCached],[1,0,10290,5390]);
  assert.deepEqual([perItem.current.input,perItem.current.cached,perItem.current.uncached,
    perItem.current.output,perItem.current.nonCached,perItem.previous.nonCached],[200,100,100,10,110,30]);
  assert.equal(perItem.delta.nonCached,80);
  assert.equal(perItem.percent.nonCached,266.67);
  assert.equal(perItem.percent.operations,-50);
  assert.ok(comparisonNotes.includes("compactionObserved"));
  assert.ok(comparisonNotes.includes("differentItemCounts"));
  assert.doesNotMatch(JSON.stringify(report),/private/);
  for(const name of readdirSync(directory))if(join(directory,name)!==path)
    assert.doesNotMatch(readFileSync(join(directory,name),"utf8"),/private/);
});

test("interrupted runs are visible but never become completed comparisons",async t=>{
  const {open}=fixture(t);
  const save=(start,completed)=>open().finish({start,end:start+10,completed,items:5});
  const first=await save(10,false);
  assert.ok(first.comparisonNotes.includes("incompleteRun"));
  const baseline=await save(20,true);
  assert.equal(baseline.previous,null);
  assert.ok(baseline.comparisonNotes.includes("noCompletedBaseline"));
  const interrupted=await save(30,false);
  assert.deepEqual(interrupted.previous,baseline.current);
  assert.deepEqual([interrupted.delta,interrupted.percent,interrupted.perItem.delta,interrupted.perItem.percent],
    [null,null,null,null]);
  const next=await save(40,true);
  assert.deepEqual(next.previous,baseline.current);
  assert.ok(next.comparisonNotes.includes("skippedIncomplete"));
  assert.equal(next.perItem.percent.wallMs,0);
});

test("legacy recorded summaries keep their measured totals and unknown compaction status",async t=>{
  const {directory,open}=fixture(t);
  const path=join(directory,"synthetic.jsonl");
  writeFileSync(path,JSON.stringify({type:"token_usage_record",timestamp:10,payload:{
    response_id:"a",usage:{input_tokens:40,cached_input_tokens:35,output_tokens:8}
  }}));
  await open({path,usage:true}).finish({start:10,end:20,items:4});
  const db=openProfiles("task-meter",{directory});
  const {revision,data}=db.read();
  delete data.runs[0].summary.compactions;
  delete data.runs[0].rpcProfile;
  assert.equal(db.commit(revision,data).ok,true);
  const report=await open({path,usage:true}).finish({start:20,end:30,items:3});
  assert.equal(report.previous.compactions,null);
  assert.equal(report.previous.rpcProfile,null);
  assert.equal(report.previous.imageBase64Bytes,null);
  assert.equal(report.delta.images,null);
  assert.equal(report.previous.inventoryProfile,null);
  assert.equal(report.previous.nonCached,13);
  assert.equal(report.delta.compactions,null);
  assert.equal(report.current.llmCalls,0);
  assert.equal(report.delta.nonCached,null);
  assert.equal(report.percent.total,null);
  assert.equal(report.perItem.percent.output,null);
  assert.equal(report.delta.wallMs,0);
  assert.ok(report.comparisonNotes.includes("compactionUnknown"));
  assert.ok(report.comparisonNotes.includes("noRecordedResponses"));
});

test("no double accounting, future time, invalid counts or finishing before a reply",async t=>{
  const {open,tick}=fixture(t);
  const m=open();
  let release;
  const request=m.call("game_view",()=>new Promise(resolve=>{release=resolve}));
  await assert.rejects(m.finish(),/pending/);
  release({});
  await request;
  tick(30);
  await m.finish();
  for(const args of [{start:110,end:120},{start:131,end:140},{start:130,end:110},
    {start:30,end:90,items:-1},{start:"2025-11-11",end:130}])
    await assert.rejects(open().finish(args));
  assert.throws(()=>open({game:"../foo"}));
});

test("separate CLI processes mark, finish and compare with a historical interval",t=>{
  const {directory}=fixture(t);
  const run=(...args)=>JSON.parse(execFileSync(process.execPath,[join(import.meta.dirname,"task-meter.mjs"),
    ...args,"--game","sim","--task","inspect","--directory",directory],{encoding:"utf8",windowsHide:true}));
  const baseline=run("finish","--start","2001-01-01T00:00:00Z","--end","2001-01-01T00:00:01Z","--items","4");
  assert.equal(baseline.current.wallMs,1000);
  assert.equal(baseline.current.mcpCalls,null);
  const {id,startedMs}=run("start");
  const last=run("finish","--id",id,"--items","7","--mcpCalls","12","--mcpMs","85");
  assert.equal(last.current.startedMs,startedMs);
  assert.equal(last.current.mcpCalls,12);
  assert.equal(last.current.rpcProfile,null);
  assert.equal(last.delta.items,3);
  assert.equal(last.delta.mcpCalls,null);
  assert.deepEqual(run("show"),last);
  run("start");
  const interrupted=run("finish","--incomplete");
  assert.equal(interrupted.current.completed,false);
  assert.deepEqual(interrupted.previous,last.current);
  run("start");
  assert.deepEqual(run("finish").previous,last.current);
});
