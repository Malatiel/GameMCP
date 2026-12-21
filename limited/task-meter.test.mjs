import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync,writeFileSync,readFileSync} from "node:fs";
import {openTaskMeter} from "./task-meter.mjs";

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
  assert.equal(report.perItem.current.nonCached,null);
  assert.equal(report.perItem.percent.nonCached,null);
  for(const file of readdirSync(directory))
    assert.doesNotMatch(readFileSync(join(directory,file),"utf8"),/private|game_view/);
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
  assert.equal(missing.delta.input,null);
  assert.equal((await open({path}).finish({start:60,end:70})).current.usageState,"disabled");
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
