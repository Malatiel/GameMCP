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
const paths=[
  {id:"open",when:[eq("cover")],...click(3,"cover","withdrawn")},
  {id:"back",when:[eq("threat")],...click(2,"threat","supply")}
];
const fork=(choose=paths,waitMs)=>({...order,steps:[{choose,waitMs}]});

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

test("event windows use a reviewed probe preset without replaying rules or retaining live values",async()=>{
  const io=scene([[0],[1],[1]]);
  delete io.send;
  let saved,commits=0;
  Object.assign(io,{scope:"single",patch:"a",changesHistory:new Map(),
    profiles:{game:"test",read:()=>({revision:"",data:saved}),
      commit:(_,next)=>{saved=next;commits++;return {ok:true}}}});
  const layout={name:"base",scheme:"keyboard-mouse",language:"en-US"};
  const {proof}=await runDirector(readOnly.parse({...layout,mode:"save",probes,
    rules:[{id:"immediate",priority:1,when:[eq("panel")]}]}),io);
  const options={...layout,mode:"changes",proof,durationMs:1000,events:{limit:1,stable:2}};
  for(const invalid of [{proof:"f".repeat(24)},{scheme:"gamepad"},{probes},{rules:[]}])
    await assert.rejects(runDirector(readOnly.parse({...options,...invalid}),io));
  const result=await runDirector(readOnly.parse(options),io);
  assert.equal(result.state,"snapshot");
  assert.equal(result.metrics.frames,3);
  assert.deepEqual(result.events,[{ms:240,values:{panel:0,selected:100}}]);
  const next=await runDirector(readOnly.parse({mode:"changes",language:"en-US",since:result.cursor}),io);
  assert.equal(next.state,"unchanged");
  assert.equal(commits,1);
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

test("one request waits for the next screen, picks just one branch and verifies before continuing",async()=>{
  const second={choose:[{...paths[0],settle:2},paths[1]],waitMs:250};
  const task={...order,steps:[order.steps[0],second,click(4,"withdrawn","supply")]};
  const io=scene([[0],[0],[1],[1],[1,3],[1,3],[4],[4],[4],[5]]);
  const r=await run({tasks:[task]},io);
  assert.equal(r.state,"complete",r.reason);
  assert.deepEqual(io.inputs,[["hover",0,0],["mouse-left",0,100],["hover",3,400],
    ["mouse-left",3,500],["hover",4,700],["mouse-left",4,800]]);
  assert.equal(r.metrics.verified,3);
  assert.deepEqual(r.events.filter(e=>e.choice).map(e=>[e.type,e.step,e.choice]),
    [["attempt",2,"open"],["verified",2,"open"]]);
  // The other path has a separate target and effect, with no fall-through.
  const alternate=scene([[0,2],[0,2],[5]]);
  const next=await run({tasks:[fork()]},alternate);
  assert.equal(next.state,"complete");
  assert.deepEqual(alternate.inputs,[["hover",2,0],["mouse-left",2,100]]);
  assert.equal(next.events.at(-1).choice,"back");
});

test("all alternatives, including unreachable ones, are checked before any hover",async()=>{
  const io=scene([[0,3]]);
  const invalid=[
    {...paths[1],when:[eq("absent")]},
    {...paths[1],guard:[eq("panel")]},
    {...paths[1],expect:[eq("absent")]},
    {...paths[1],id:paths[0].id}
  ];
  for(const branch of invalid)
    await assert.rejects(run({tasks:[fork([paths[0],branch])]},io),/probe|guard|Duplicate/);
  const variants=Array.from({length:4},(_,i)=>({...paths[0],id:"case."+i}));
  const steps=Array.from({length:7},()=>({choose:variants}));
  await assert.rejects(run({tasks:[{...order,steps},{...urgent,steps}]},io),/Too many steps/);
  for(const step of [{choose:[]},{choose:[...variants,paths[1]]},{choose:paths,waitMs:5001},
    {choose:paths,...order.steps[0]},{choose:[{...paths[0],script:"foo"}]}])
    assert.throws(()=>request.parse({...plan,tasks:[{...order,steps:[step]}]}));
  assert.throws(()=>readOnly.parse({...plan,tasks:[fork()]}));
  assert.throws(()=>parsePreset({probes,rules:[fork()]}));
  assert.deepEqual(io.inputs,[]);
});

test("ambiguity, a swapped choice and a lost guard after hover stop before clicking",async()=>{
  for(const [frames,reason,phase] of [
    [[[0]],"No matching choice","choose"],
    [[[0,2,3]],"Ambiguous choice","choose"],
    [[[0,3],[0,2]],"Choice changed","recheck"],
    [[[0,3],[0]],"Choice changed","recheck"],
    [[[0,3],[0,3,2]],"Ambiguous choice","recheck"],
    [[[0,3,4]],"Effect already present","guard"]
  ]){
    const io=scene(frames);
    const r=await run({tasks:[fork(paths,phase==="recheck"?400:undefined)]},io);
    assert.equal(r.reason,reason);
    assert.equal(r.blocked.phase,phase);
    assert.deepEqual(io.inputs,phase==="recheck"?[["hover",3,0]]:[]);
  }
  const path={...paths[0],when:[eq("panel")]};
  const io=scene([[0,3],[0]]);
  const r=await run({tasks:[fork([path],500)]},io);
  assert.equal(r.reason,"Guard failed");
  assert.deepEqual(io.inputs,[["hover",3,0]]);
});

test("unknown OCR cannot disambiguate a choice and only pre-hover reads can recover",async()=>{
  const watched=[...probes,{id:"count",kind:"number",region:region(5)}];
  const choose=[paths[0],{...paths[1],when:[eq("count",1)]}];
  for(const recover of [false,true]){
    const io=scene([[0,3],[0,3],[0,3],[4]]);
    const labels=[[],["0"],["0"],["1"]];
    io.labels=async()=>labels.shift();
    const r=await run({probes:watched,tasks:[fork(choose,recover?200:undefined)]},io);
    if(recover){
      assert.equal(r.state,"complete");
      assert.deepEqual(io.inputs,[["hover",3,100],["mouse-left",3,200]]);
    }else{
      assert.equal(r.reason,"Choice unknown");
      assert.deepEqual(io.inputs,[]);
    }
  }
});

test("the selected branch must survive hover even if alternatives share the same target",async()=>{
  const choose=paths.map(p=>({...p,input:order.steps[0].input,guard:[eq("panel")]}));
  const io=scene([[0,3],[0,2]]);
  const r=await run({tasks:[fork(choose,300)]},io);
  assert.equal(r.reason,"Choice changed");
  assert.deepEqual(r.blocked,{task:"orders",step:1,phase:"recheck",choice:"open"});
  assert.deepEqual(io.inputs,[["hover",0,0]]);
});

test("a choice has a fixed observation deadline, including the last OCR read",async()=>{
  const monitored=[...probes,{id:"count",kind:"number",region:region(5)}];
  const choose=[{...paths[0],when:[eq("count",1)]}];
  for(const ms of [100,101]){
    const io=scene([[0,3],[0,3],[0,3],[4]]);
    let reads=0;
    io.labels=async()=>{
      if(++reads===1)return [];
      if(reads===2)await io.wait(ms);
      return ["1"];
    };
    const r=await run({probes:monitored,tasks:[fork(choose,200)]},io);
    if(ms===100){
      assert.equal(r.state,"complete",r.reason);
      assert.equal(io.inputs[0][2],200);
      assert.equal(r.metrics.attempts,1);
    }else{
      assert.equal(r.reason,"Choice timeout");
      assert.deepEqual(io.inputs,[]);
    }
  }
});

test("the wait bound and a higher-priority alert prevent any late pointer action",async()=>{
  const tasks=[fork(paths,150)];
  const late=scene([[0],[0],[0,3]]);
  const r=await run({tasks},late);
  assert.equal(r.reason,"Choice timeout");
  assert.equal(r.metrics.ms,150);
  assert.equal(r.metrics.frames,2);
  assert.deepEqual(r.blocked,{task:"orders",step:1,phase:"choose"});
  assert.deepEqual(late.inputs,[]);
  const alert=scene([[0],[0,3,5]]);
  const hit=await run({tasks,rules:[{id:"stop",priority:50,when:[eq("supply")]}]},alert);
  assert.equal(hit.state,"alert");
  assert.deepEqual(alert.inputs,[]);
});

test("an unconfirmed branch cannot retry or switch to its sibling",async()=>{
  const io=scene([[0,3],[0,3],[0,2],[0,2,5]]);
  const r=await run({tasks:[fork(paths,500)]},io);
  assert.equal(r.reason,"Effect timeout");
  assert.deepEqual(r.blocked,{task:"orders",step:1,phase:"verify",choice:"open"});
  assert.equal(r.tasks[0].state,"unconfirmed");
  assert.deepEqual(io.inputs,[["hover",3,0],["mouse-left",3,100]]);
});

test("ongoing context and the outer trigger still guard a delayed choice",async()=>{
  for(const [next,reason] of [[[0,3],"Task context changed"],[[3,5],"Trigger changed"]]){
    const io=scene([[0,5],next]);
    const task={...fork(paths,500),require:[eq("supply")]};
    const r=await run({tasks:[task]},io);
    assert.equal(r.reason,reason);
    assert.deepEqual(io.inputs,[]);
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

test("a higher or equal priority alert still wins after hover",async()=>{
  for(const priority of [100,order.priority]){
    const io=scene([[0],[0,2]]);
    const r=await run({rules:[{id:"threat",priority,when:[eq("threat")]}]},io);
    assert.equal(r.state,"alert");
    assert.equal(r.reason,"threat");
    assert.deepEqual(io.inputs,[["hover",0,0]]);
    assert.equal(r.metrics.attempts,0);
  }
});

test("unchanged colour coverage cannot authorize a different point after hover",async()=>{
  const marker={...probes[0],region:{...region(0),width:3}};
  const guard=[{probe:"panel",op:"gt",value:0}];
  const step={...order.steps[0],guard,input:{action:"mouse-left",x:1,y:0},expect:[eq("supply")]};
  const options={probes:[marker,probes[5]],tasks:[{...order,when:guard,steps:[step]}]};
  for(const [frames,expected] of [
    [[[2]],[]],
    [[[1],[2],[5]],[["hover",1,0]]]
  ]){
    const io=scene(frames),r=await run(options,io);
    assert.equal(r.reason,"Guard failed");
    assert.deepEqual(io.inputs,expected);
  }
  // A label or icon can cover the middle of a coloured button.
  const io=scene([[0,2],[0,2],[5]]);
  assert.equal((await run(options,io)).state,"complete");
  assert.deepEqual(io.inputs,[["hover",1,0],["mouse-left",1,100]]);
});

test("an exact line beside another label is informative but cannot locate a click",async()=>{
  const monitored=[{id:"panel",kind:"label",region:region(0),text:"Open"},probes[1]];
  const guard=[eq("panel",1)];
  const io=scene([[0],[0],[1]]);
  io.labels=async()=>["Open","Discard"];
  const r=await run({probes:monitored,tasks:[{...order,when:guard,steps:[{...order.steps[0],guard}]}]},io);
  assert.equal(r.values.panel,1);
  assert.equal(r.reason,"Guard failed");
  assert.deepEqual(io.inputs,[]);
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

test("the director reserves observation time before moving and before clicking",async()=>{
  for(const [durationMs,timeoutMs,settle] of [[200,300,1],[1200,150,2],[300,300,2]]){
    const io=scene([[0],[0],[1]]);
    const step={...order.steps[0],timeoutMs,settle};
    const r=await run({durationMs,tasks:[{...order,steps:[step]}]},io);
    assert.equal(r.state,"stopped");
    assert.match(r.reason,/verification/i);
    assert.deepEqual(io.inputs,[]);
  }
  const io=scene([[0],[0],[1]]);
  const frame=io.frame;
  io.frame=async()=>{
    if(io.inputs.length)await io.wait(60);
    return frame();
  };
  const r=await run({durationMs:250},io);
  assert.equal(r.state,"stopped");
  assert.deepEqual(io.inputs,[["hover",0,0]]);
});

test("a missed effect deadline never starts another capture after the cutoff",async()=>{
  const io=scene([[0],[0],[0],[1]]);
  const step={...order.steps[0],timeoutMs:150};
  const r=await run({tasks:[{...order,steps:[step]}]},io);
  assert.equal(r.reason,"Effect timeout");
  assert.equal(r.tasks[0].state,"unconfirmed");
  assert.equal(r.metrics.ms,250);
  assert.equal(r.metrics.frames,3);
  assert.equal(r.metrics.verified,0);
  const exact=await run({durationMs:301,tasks:[{...order,steps:[{...step,timeoutMs:200,settle:2}]}]},
    scene([[0],[0],[1],[1]]));
  assert.equal(exact.state,"complete");
  assert.equal(exact.metrics.ms,300);
});

test("verification cannot outlive required context or use a stale capture",async()=>{
  for(const stale of [false,true]){
    const io=scene([[0,5],[0,5],stale?[1,5]:[1]]);
    const frame=io.frame;
    io.frame=async()=>{
      if(stale&&io.inputs.length===2)await io.wait(501);
      return frame();
    };
    const step={...order.steps[0],timeoutMs:900};
    const r=await run({tasks:[{...order,require:[eq("supply")],steps:[step]}]},io);
    assert.equal(r.reason,stale?"Stale observation":"Task context changed");
    if(stale)assert.deepEqual(r.values,{});
    assert.equal(r.tasks[0].state,"unconfirmed");
    assert.equal(r.metrics.verified,0);
    assert.deepEqual(io.inputs,[["hover",0,0],["mouse-left",0,100]]);
  }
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

test("unknown readings never refresh a last-known value or carry it across window positions",async()=>{
  const io=scene([[0]]);
  Object.assign(io,{scope:"session",origin:[1,2],history:new Map(),labels:async()=>["20"]});
  const sample=()=>runDirector(request.parse({mode:"sample",
    probes:[probes[0],{id:"stock",kind:"number",region:region(5)}]}),io);
  assert.equal((await sample()).values.stock,20);
  io.labels=async()=>[];
  await io.wait(35000);
  assert.deepEqual((await sample()).stale,{stock:{last:20,ageMs:35000}});
  io.origin=[2,2];
  assert.equal((await sample()).stale,undefined);
  io.origin=[1,2];
  await io.wait(25000);
  assert.equal((await sample()).stale,undefined);
});

test("cancellation and focus loss cannot publish old readings as current, even on the last wait",async()=>{
  for(const stop of ["hover","click","wait"]){
    const io=scene([[0]]);
    const reports=[],owner=new AbortController();
    let lost=false;
    const send=io.send,wait=io.wait;
    io.signal=owner.signal;
    io.check=()=>{io.signal.throwIfAborted();if(lost)throw Error("Focus lost")};
    io.update=report=>reports.push(report);
    io.send=async input=>{
      await send(input);
      if(stop==="hover"&&input.action==="hover")lost=true;
      if(stop==="click"&&input.action==="mouse-left")owner.abort();
    };
    io.wait=async ms=>{await wait(ms);if(stop==="wait"&&io.now()>=200)lost=true};
    const r=stop==="wait"?await runDirector({mode:"watch",probes,durationMs:200,intervalMs:100},io):await run({},io);
    assert.equal(r.state,"stopped");
    assert.equal(r.reason,stop==="click"?"Cancelled":"Focus lost");
    assert.deepEqual(r.values,{});
    assert.equal(r.previous,undefined);
    if(stop==="hover"){
      assert.equal(reports.length,0);
      assert.equal(r.blocked.phase,"recheck");
      assert.equal(r.metrics.hovers,1);
      assert.equal(r.metrics.attempts,0);
    }
    if(stop==="click")assert.equal(r.tasks[0].state,"unconfirmed");
  }
});
