import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import {directorSchemas,runDirector} from "./director.mjs";

const pixel=z.number().int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const {request,parsePreset}=directorSchemas(z,crop,true);
const readOnly=directorSchemas(z,crop,false).request;
const viewport={width:6,height:1};
const region=x=>({x,y:0,width:1,height:1});
const rgb=[50,150,200];
const probes=["panel","selected","threat","cover","withdrawn","supply"].map((id,i)=>({
  id,kind:"color",rgb,tolerance:0,region:region(i)
}));
const eq=(probe,value=100)=>({probe,op:"eq",value});
const click=(x,id,expect)=>({
  input:{action:"mouse-left",x,y:0},guard:[eq(id)],expect:[eq(expect)],timeoutMs:300
});
const order={id:"orders",priority:10,when:[eq("panel")],steps:[click(0,"panel","selected")]};
const urgent={id:"escape",priority:90,when:[eq("threat")],steps:[click(3,"cover","withdrawn")]};
const plan={mode:"run",probes,tasks:[order],viewport,intervalMs:100,durationMs:1200};
const run=(options,io)=>runDirector(request.parse({...plan,...options}),io);

// Only external boundaries (frame source, pointer, wall clock and OCR) are simulated.
function scene(sequence){
  let ms=0,i=0;
  const inputs=[];
  return {...viewport,inputs,parsePreset,check(){},now:()=>ms,wait:async n=>{ms+=n},
    frame:async()=>{
      const data=Buffer.alloc(24);
      for(const x of sequence[Math.min(i++,sequence.length-1)])data.set([...rgb,255],4*x);
      return {...viewport,data};
    },
    send:async({action,x})=>{inputs.push([action,x,ms])}};
}

test("read-only schemas never authorize input, profiles store probes and alerts only",async()=>{
  assert.throws(()=>readOnly.parse(plan));
  assert.throws(()=>readOnly.parse({mode:"watch",tasks:[order],probes}));
  assert.throws(()=>parsePreset({probes,rules:[order]}));
  const io=scene([[0]]);
  delete io.send;
  await assert.rejects(run({},io),/permission/);
  const args={mode:"save",name:"base",scheme:"keyboard-mouse",language:"en-US"};
  const rules=[{id:"under-fire",priority:50,when:[eq("threat")]}];
  let saved;
  Object.assign(io,{patch:"a",profiles:{game:"test",read:()=>({revision:"",data:saved}),
    commit:(_,next)=>{saved=next;return {ok:true}}}});
  await assert.rejects(runDirector(request.parse({...args,probes,tasks:[order]}),io),/permission/);
  const ok=await runDirector(readOnly.parse({...args,probes,rules}),io);
  assert.equal(ok.state,"saved");
  assert.match(ok.proof,/^[0-9a-f]{24}$/);
  assert.deepEqual(await runDirector(readOnly.parse({...args,mode:"load"}),io),
    {state:"loaded",name:"base",probes,rules,proof:ok.proof});
  const sample=await runDirector(readOnly.parse({...args,mode:"sample"}),io);
  assert.equal(sample.values.panel,100);
  const scoped={...args,mode:"run",viewport,tasks:[order]};
  await assert.rejects(runDirector(request.parse(scoped),{...io,send(){}}),/proof/);
  const authorized=scene([[0],[0],[1]]);
  const verified=await runDirector(request.parse({...scoped,proof:ok.proof}),
    {...authorized,patch:io.patch,profiles:io.profiles});
  assert.equal(verified.state,"complete");
  assert.deepEqual(authorized.inputs,[["hover",0,0],["mouse-left",0,120]]);
  saved.watches[0].rules[0].priority++;
  await assert.rejects(runDirector(request.parse({...scoped,proof:ok.proof}),{...io,send(){}}),/proof/);
  io.patch="b";
  await assert.rejects(runDirector(readOnly.parse({...args,mode:"load"}),io),/expired/);
  assert.deepEqual(io.inputs,[]);
});

test("bad references, geometry, signatures alone and ambiguous plans fail before hover",async()=>{
  const io=scene([[0]]);
  const step=order.steps[0];
  for(const options of [
    {viewport:{width:5,height:1}},
    {tasks:[order,order]},
    {tasks:[{...order,when:[eq("absent")]}]},
    {tasks:[{...order,steps:[{...step,input:{...step.input,x:3}}]}]},
    {probes:[{id:"panel",region:region(0),kind:"signature"},...probes.slice(1)]},
    {tasks:[{...order,steps:[{...step,guard:[{probe:"panel",op:"changed"}]}]}]},
    {tasks:[{...order,steps:[{...step,expect:[{probe:"selected",op:"lte"}]}]}]},
  ])await assert.rejects(run(options,io));
  assert.throws(()=>request.parse({...plan,tasks:[{...order,script:"unknown"}]}));
  assert.deepEqual(io.inputs,[]);
});

test("a trigger must survive hover, the effect must be new and never causes an automatic retry",async()=>{
  for(const [frames,reason,attempts] of [
    [[[0],[]],"Trigger changed",0],
    [[[0,1]],"Effect already present",0],
    [[[0]],"Effect timeout",1]
  ]){
    const io=scene(frames);
    const r=await run({},io);
    assert.equal(r.reason,reason);
    assert.equal(r.metrics.attempts,attempts);
    assert.equal(io.inputs.filter(([name])=>name==="mouse-left").length,attempts);
    assert.equal(r.metrics.verified,0);
    if(attempts)assert.equal(r.tasks[0].state,"unconfirmed");
  }
});

test("an urgent threat with an unresolved click returns control before further input",async()=>{
  const io=scene([[0,3],[0,3],[0,2,3]]);
  const r=await run({tasks:[order,urgent]},io);
  assert.equal(r.state,"interrupted");
  assert.equal(r.tasks.find(t=>t.id===order.id).state,"unconfirmed");
  assert.equal(r.events.at(-1).id,urgent.id);
  assert.deepEqual(io.inputs,[["hover",0,0],["mouse-left",0,100]]);
});

test("a one-frame flash cannot confirm a two-frame effect or advance the queue",async()=>{
  const io=scene([[0],[0],[1],[0],[1],[1]]);
  const action={...order.steps[0],settle:2,timeoutMs:600};
  const r=await run({tasks:[{...order,steps:[action]}]},io);
  assert.equal(r.state,"complete");
  assert.equal(r.events.at(-1).ms,500);
  assert.equal(r.metrics.attempts,1);
  assert.equal(r.metrics.verified,1);
});

test("an alert interrupts a queued click when the target changes after hover",async()=>{
  const io=scene([[0],[0,2]]);
  const r=await run({rules:[{id:"threat",priority:100,when:[eq("threat")]}]},io);
  assert.equal(r.state,"alert");
  assert.equal(r.reason,"threat");
  assert.deepEqual(io.inputs,[["hover",0,0]]);
  assert.equal(r.metrics.attempts,0);
});

test("a context change after selection cancels the follow-up order",async()=>{
  const io=scene([[0,5],[0,5],[1,3,5],[1,3]]);
  const next=click(3,"cover","withdrawn");
  next.guard.push(eq("selected"));
  const r=await run({tasks:[{...order,require:[eq("supply")],steps:[...order.steps,next]}]},io);
  assert.equal(r.reason,"Task context changed");
  assert.equal(r.metrics.verified,1);
  assert.deepEqual(io.inputs.at(-1),["hover",3,200]);
});

test("stop during an async read, stale captures and lost focus leave the pointer idle",async()=>{
  for(const reason of ["cancelled","focus","age","dimensions"]){
    const io=scene([[0]]);
    const get=io.frame;
    const owner=new AbortController();
    io.signal=owner.signal;
    let lost=false;
    io.check=()=>{io.signal.throwIfAborted();if(lost)throw Error("Focus lost")};
    io.frame=async()=>{
      if(reason==="cancelled")owner.abort();
      if(reason==="focus")lost=true;
      if(reason==="age")await io.wait(501);
      if(reason==="dimensions")return {...await get(),width:4};
      return get();
    };
    const r=await run({},io);
    assert.equal(r.state,"stopped");
    assert.match(r.reason,/Cancelled|Focus lost|Stale|Viewport/);
    assert.deepEqual(io.inputs,[]);
  }
});

test("first readable OCR sets baseline, unstable readings do not satisfy a two-frame rule",async()=>{
  const io=scene([[]]);
  const reads=[[],["20"],["21"],["20"],["22"],["23"]];
  io.labels=async()=>reads.shift();
  const r=await runDirector(request.parse({mode:"watch",intervalMs:100,
    probes:[{id:"funds",kind:"number",region:region(0)}],
    rules:[{id:"new-amount",when:[{probe:"funds",op:"changed"}],priority:30,stable:2}]}),io);
  assert.equal(r.state,"alert");
  assert.equal(r.reason,"new-amount");
  assert.equal(r.metrics.frames,6);
  assert.deepEqual(io.inputs,[]);
});

test("previous values are informative only, unseen observations cannot trigger orders",async()=>{
  const io=scene([[0]]);
  io.history=new Map();
  io.scope="session";
  const monitored=[...probes,{id:"gold",region:region(5),kind:"number"}];
  io.labels=async()=>["400"];
  const first=await runDirector(request.parse({mode:"sample",probes:monitored}),io);
  assert.equal(first.values.gold,400);
  io.labels=async()=>[];
  const r=await run({probes:monitored,tasks:[{...order,when:[eq("gold",400)]}]},io);
  assert.equal(r.values.gold,null);
  assert.equal(r.stale.gold.last,400);
  assert.equal(r.state,"timeout");
  assert.deepEqual(io.inputs,[]);
  io.scope="new-session";
  assert.equal((await runDirector(request.parse({mode:"sample",probes:monitored}),io)).stale,undefined);
});
