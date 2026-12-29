import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {z} from "./.work/source/node_modules/zod/index.js";
import {sceneSession,sceneSchema} from "./scene.mjs";
import {discover} from "./fast/layout.mjs";
import {sceneMap} from "./scene-map.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const crop=z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict();
const schema=sceneSchema(z,crop,true,false);
const top=(text,x=10)=>({text,bbox:{x,y:8,width:42,height:12}});
const bottom=text=>({text,bbox:{x:10,y:46,width:50,height:12}});
const click=(object,label,from)=>({op:"click",id:object.id,label:object.label,expect:{label},from,timeoutMs:450});
const clickNext=(label,effect)=>({op:"clickNext",label,expect:{label:effect},timeoutMs:450});

// The window, clock, pointer and OCR engine are the only simulated boundaries.
// Run the real layout classifier, object mapping, cursor and action logic.
function fixture(store){
  const session=sceneSession(store?{game:"a".repeat(64),store}:undefined);
  const parser=store?sceneSchema(z,crop,true,true):schema;
  const live={scope:"test:1",width:192,height:98,patch:"test",scheme:"keyboard-mouse",language:"en-US"};
  let time=0;
  const io={live,origin:[0,0],version:"1",now:()=>time,sharp,discover,words:[top("Play")],tone:0,sent:[],
    check(){if(io.lost)throw Error("Focus lost")},
    wait:async ms=>{time+=ms},
    frame:async()=>({width:192,height:98,data:Buffer.alloc(192*98*4,Buffer.from([io.tone,50,80,255]))}),
    ocr:async()=>{time+=io.ocrTime??0;return structuredClone(io.words)},
    send:async input=>{io.sent.push(input.action);io.onSend?.(input.action)}
  };
  const call=(args={mode:"map"})=>session.request(parser.parse({review:0,...args}),io);
  return {io,call,live,session};
}

test("scene cursor skips identical pixels and reconstructs changed, removed and duplicate readings",async()=>{
  const {io,call}=fixture();
  io.words=[top("Rate: 42"),bottom("Other")];
  const a=await call({mode:"map",compact:true});
  assert.deepEqual(a.objects.map(row=>row.slice(1)),[["Rate","42"],["Other",null]]);
  const b=await call({mode:"delta",since:a.cursor});
  assert.equal(b.state,"unchanged");
  assert.deepEqual([b.metrics.ocrCalls,b.metrics.reused],[0,1]);
  io.tone=1;
  io.words=[top("Rate: 51")];
  const c=await call({mode:"delta",since:b.cursor});
  assert.deepEqual(c.objects,[[a.objects[0][0],"Rate","51"]]);
  assert.deepEqual(c.removed,[a.objects[1][0]]);
  io.tone=2;
  io.words.push(bottom("Rate: 52"));
  const d=await call({mode:"delta",since:c.cursor});
  assert.deepEqual(d.objects.map(row=>row.at(-1)),["ambiguous","ambiguous"]);
  const q=await call({mode:"queue",compact:true,steps:[{op:"sample"},{op:"sample"},{op:"sample"}]});
  assert.deepEqual(q.reports.map(r=>r.state),["snapshot","unchanged","unchanged"]);
  assert.deepEqual([q.metrics.frames,q.metrics.ocrCalls,q.metrics.reused],[3,1,2]);
});

test("compact samples can revisit an exact crop and still emit deltas from the last step",async()=>{
  const {io,call}=fixture();
  const steps=Array.from({length:4},()=>({op:"sample"}));
  const frame=io.frame;
  let captures=0;
  io.frame=async()=>{
    io.tone=captures++%2;
    io.words=io.tone?[top("Rate: 51")]:[top("Rate: 42"),bottom("Other")];
    return frame();
  };
  const out=await call({steps});
  const [a,b,c,d]=out.reports;
  assert.deepEqual(a.objects.map(row=>row.slice(1)),[["Rate","42"],["Other",null]]);
  assert.deepEqual(b,{state:"delta",objects:[[a.objects[0][0],"Rate","51"]],removed:[a.objects[1][0]]});
  assert.deepEqual(c,{...a,state:"delta"});
  assert.deepEqual(d,b);
  assert.deepEqual([out.metrics.frames,out.metrics.ocrCalls,out.metrics.reused],[4,2,2]);
  // Revisited text belongs only to this request. A cursor can skip only
  // its last identical sample, never recover text for an earlier screen.
  const next=await call({since:out.cursor,steps:[{op:"sample"}]});
  assert.deepEqual(next.reports,[c]);
  assert.equal(next.metrics.ocrCalls,1);
});

test("empty or incomplete samples are recognized again when the same crop returns",async()=>{
  for(const unread of [[],[top("Rate: 42"),bottom("Other")]]){
    const {io,call}=fixture();
    const frame=io.frame;
    let captures=0;
    io.frame=async()=>{
      io.tone=captures%2;
      io.words=captures++===0?unread:[top(io.tone?"Wait":"Recovered")];
      return frame();
    };
    const out=await call({limit:1,steps:Array.from({length:3},()=>({op:"sample"}))});
    assert.equal(out.reports[2].objects[0][1],"Recovered");
    assert.deepEqual([out.metrics.ocrCalls,out.metrics.reused],[3,0]);
  }
});

test("cursor isolation, exact crop and bounded expiry apply to map and compact reports",async()=>{
  const {io,call,live}=fixture();
  const region={x:22,y:15,width:120,height:60};
  const first=await call({mode:"map",region});
  assert.deepEqual([first.objects[0].x,first.objects[0].y],[32,23]);
  const again=()=>call({mode:"delta",since:first.cursor});
  for(const field of ["scope","patch","language","scheme","width","height"]){
    const original=live[field];live[field]="changed";
    assert.equal((await again()).state,"expired");
    live[field]=original;
  }
  io.origin[1]=100;
  assert.equal((await again()).state,"expired");
  io.origin[1]=0;
  assert.equal((await call({mode:"delta",since:first.cursor,compact:true})).state,"expired");
  for(let n=0;n<8;n++)await call();
  assert.equal((await again()).state,"expired");
  const a=await call();
  await io.wait(60000);
  assert.equal((await call({mode:"delta",since:a.cursor})).state,"expired");
  await assert.rejects(call({mode:"map",region:{...region,width:200}}),/outside/);
});

test("read-only continuations cannot duplicate a full map's input authority",async()=>{
  const {io,call}=fixture();
  const map=await call(),step=click(map.objects[0],"Success");
  const run={mode:"run",since:map.cursor,steps:[step]};
  for(const query of [{mode:"queue",steps:[{op:"sample"}]},
    {mode:"queue",since:map.cursor,steps:[{op:"inspect",id:step.id}]},
    {mode:"delta",since:map.cursor}]){
    const {cursor}=await call(query);
    assert.ok(cursor);
    await assert.rejects(call({...run,since:cursor}),/full map/);
    await assert.rejects(call({...run,steps:[{...step,from:cursor}]}),/absent|full map/);
    assert.deepEqual(io.sent,[]);
  }
  io.onSend=action=>{if(action==="mouse-left")io.words=[bottom("Success")]};
  assert.equal((await call(run)).state,"complete");
  assert.deepEqual(io.sent,["hover","mouse-left"]);
});

test("unchanged pixels cannot preserve deleted bindings in compact reports",async()=>{
  let saved={revision:0,data:null};
  const {call,session}=fixture({
    load:()=>structuredClone(saved),
    commit(subject,revision,data){saved={revision:revision+1,data:structuredClone(data)};return {ok:true}}
  });
  const first=await call(),name="panel";
  const source=await call({mode:"delta",since:first.cursor});
  const bindings=[{id:first.objects[0].id,alias:"main"}];
  assert.equal((await call({mode:"learn",since:source.cursor,name,bindings})).state,"learned");
  const a=await call({name});
  assert.deepEqual(a.reports[0].memory.bindings,bindings);
  assert.equal(a.reports[0].objects[0][0],bindings[0].id);
  assert.equal(a.metrics.ocrCalls,1);
  saved={revision:0,data:null};
  const b=await call({name,since:a.cursor});
  assert.equal(b.reports[0].state,"delta");
  assert.equal(b.reports[0].memory.state,"unknown");
  assert.deepEqual(b.reports[0].removed,[bindings[0].id]);
  assert.equal(typeof b.reports[0].objects[0][0],"number");
  assert.equal(b.metrics.ocrCalls,1);
  session.reset();
  assert.equal((await call({name,since:b.cursor})).state,"expired");
});

test("a frame skipped when the review budget runs out is checked on continuation",async()=>{
  const {call,io}=fixture();
  io.words=[top("5/0")];
  const wait=io.wait;
  io.wait=async ms=>{await wait(ms);io.tone=1;io.words=[bottom("7/0")]};
  const first=await call({review:1});
  assert.equal(first.images.length,1);
  assert.equal(first.reports[1].review,undefined);
  const next=await call({since:first.cursor,review:1});
  assert.equal(next.reports[0].review?.[0].reason,"uncertain");
  assert.ok(next.reports[0].review[0].y>first.reports[0].review[0].y);
  assert.equal(next.images.length,1);
  assert.equal(next.metrics.reused,1);
});

test("sample reuses a complete wait report while inspect and wait still read fresh objects",async()=>{
  const {call}=fixture();
  const {cursor,objects:[{id}]}=await call();
  const out=await call({mode:"queue",since:cursor,steps:[
    {op:"inspect",id},{op:"wait",expect:{id,label:"Play"}},{op:"sample"}
  ]});
  assert.deepEqual(out.reports.map(r=>r.state),["inspected","unchanged","unchanged"]);
  assert.deepEqual([out.metrics.frames,out.metrics.ocrCalls,out.metrics.reused],[3,2,1]);
});

test("clipped or sanitized OCR cannot confirm a previously mapped control",async()=>{
  for(const unsafe of [top("Play\u202e",0),{text:"Play",bbox:{x:-1,y:8,width:43,height:12}}]){
    const {io,call}=fixture();
    io.words=[top("Play",0)];
    const first=await call();
    io.words=[unsafe];
    const out=await call({mode:"run",since:first.cursor,steps:[click(first.objects[0],"Success")]});
    assert.equal(out.state,"stopped");
    assert.deepEqual(io.sent,[]);
  }
});

test("input requires a scoped full map, exact label and fresh unambiguous hover confirmation",async()=>{
  for(const reason of ["moved","missing","ambiguous","exists","after-hover","stale","truncated","wrong-label"]){
    const {io,call}=fixture();
    const a=await call({mode:"map",limit:1});
    const step=click(a.objects[0],"Success");
    if(reason==="moved")io.words=[top("Play",12)];
    if(reason==="missing")io.words=[];
    if(reason==="ambiguous")io.words.push(bottom("Play"));
    if(reason==="exists")step.expect.label="Play";
    if(reason==="after-hover")io.onSend=()=>{io.words=[top("Cancel")]};
    if(reason==="stale")io.ocrTime=501;
    if(reason==="truncated")io.words.push(bottom("Other"));
    if(reason==="wrong-label")step.label="Back";
    const opts={mode:"run",since:a.cursor,limit:1,steps:[step],review:1};
    const out=await call(opts);
    assert.equal(out.state,"stopped",reason);
    assert.deepEqual(io.sent,reason==="after-hover"?["hover"]:[],reason);
    assert.equal(out.metrics.attempts,0);
    if(reason==="moved"||reason==="missing"){
      assert.equal(out.review[0].image,1);
      assert.equal(out.review[0].id,step.id);
      assert.equal(out.images.length,1);
    }
    assert.equal((await call(opts)).state,"expired");
  }
});

test("an unconfirmed click is never repeated or followed by more actions",async()=>{
  for(const fail of ["timeout","exception","focus","flash"]){
    const {io,call}=fixture();
    const a=await call();
    io.onSend=action=>{
      if(action!=="mouse-left")return;
      if(fail==="exception")throw Error("Transport failed");
      if(fail==="focus")io.lost=true;
      if(fail==="flash"){
        const read=io.ocr;
        io.ocr=async()=>{io.ocr=read;return [bottom("Success")]};
      }
    };
    const out=await call({mode:"run",since:a.cursor,steps:[click(a.objects[0],"Success"),{op:"sample"}]});
    assert.equal(out.state,"stopped");
    assert.deepEqual(io.sent,["hover","mouse-left"]);
    assert.deepEqual([out.metrics.attempts,out.metrics.verified],[1,0]);
    assert.deepEqual(out.reports,[]);
    assert.equal(out.images,undefined);
  }
});

test("an interrupted click discards earlier review images along with the reports",async()=>{
  const {io,call}=fixture();
  const a=await call();
  io.words.push(bottom("5/0"));
  io.onSend=action=>{if(action==="mouse-left")io.lost=true};
  const out=await call({mode:"run",since:a.cursor,review:1,steps:[
    {op:"sample"},click(a.objects[0],"Success")
  ]});
  assert.deepEqual([out.state,out.reason,out.step],["stopped","Input unconfirmed",2]);
  assert.deepEqual(io.sent,["hover","mouse-left"]);
  assert.deepEqual(out.reports,[]);
  assert.equal(out.images?.length??0,0);
});

test("a minimum effect timeout can still confirm two new frames",async()=>{
  const {io,call}=fixture();
  const a=await call();
  io.onSend=action=>{if(action==="mouse-left")io.words=[bottom("Success")]};
  const step={...click(a.objects[0],"Success"),timeoutMs:200};
  const result=await call({mode:"run",since:a.cursor,steps:[step]});
  assert.equal(result.state,"complete");
  assert.deepEqual([result.metrics.frames,result.metrics.verified],[4,1]);
});

test("an explicit second scene ID can be used after the first effect remains visible",async()=>{
  for(const changed of [false,true]){
    const {io,call}=fixture();
    io.words=[top("Continue"),bottom("Lobby")];
    const b=await call();
    io.words=[top("Play")];
    const a=await call();
    let clicks=0;
    io.onSend=action=>{
      if(action==="mouse-left"){
        clicks++;
        io.words=clicks===1?[top("Continue"),bottom("Lobby")]:[bottom("Success")];
      }else if(changed&&clicks)io.words=[top("Continue"),bottom("Different")];
    };
    const out=await call({mode:"run",since:a.cursor,steps:[
      click(a.objects[0],"Lobby"),click(b.objects[0],"Success",b.cursor)]});
    assert.equal(out.state,changed?"stopped":"complete");
    assert.equal(out.metrics.verified,changed?1:2);
    assert.equal(clicks,changed?1:2);
    if(changed)assert.equal(out.reason,"Previous condition changed");
    assert.equal((await call({mode:"delta",since:b.cursor})).state,"expired");
  }
});

test("clickNext follows newly confirmed buttons and tabs without an intermediate map request",async()=>{
  const {io,call}=fixture();
  const first=await call();
  const screens=[[bottom("Continue")],[top("Graphics"),top("Audio",85)],[bottom("Ready")]];
  const sent=[];
  io.send=async input=>{
    sent.push([input.action,input.x,input.y]);
    if(input.action==="mouse-left")io.words=screens.shift();
  };
  const out=await call({mode:"run",since:first.cursor,steps:[
    click(first.objects[0],"Continue"),clickNext("Continue","Audio"),clickNext("Audio","Ready")
  ]});
  assert.equal(out.state,"complete");
  assert.deepEqual([out.metrics.attempts,out.metrics.verified,out.metrics.frames],[3,3,12]);
  assert.deepEqual(sent,[[31,14],[35,52],[106,14]].flatMap(([x,y])=>[["hover",x,y],["mouse-left",x,y]]));
  assert.deepEqual(out.reports.map(r=>r.objects.map(o=>o.label)),[["Continue"],["Graphics","Audio"],["Ready"]]);
  assert.equal((await call({mode:"delta",since:first.cursor})).state,"expired");
});

test("clickNext requires an authorized adjacent explicit chain before any input",async()=>{
  const {io,call}=fixture();
  const a=await call();
  const first=click(a.objects[0],"Continue"),next=clickNext("Continue","Success");
  const args={mode:"run",since:a.cursor,steps:[first,next]};
  assert.equal(sceneSchema(z,crop,false,false).safeParse({...args,mode:"queue"}).success,false);
  for(const extra of [{from:a.cursor},{id:first.id},{x:12}])
    assert.equal(schema.safeParse({...args,steps:[first,{...next,...extra}]}).success,false);
  await assert.rejects(call({...args,mode:"queue"}),/authorized/);
  for(const steps of [[next],[next,first],[first,{op:"sample"},next],
    [first,{op:"wait",expect:first.expect},next],[first,clickNext("continue","Success")],
    [first,clickNext("Continue","PLAY"),clickNext("PLAY","Done")],
    [{...first,expect:{label:"Continue",id:first.id}},next]]){
    await assert.rejects(call({...args,steps}),/authorized|clickNext|Duplicate/);
    assert.deepEqual(io.sent,[]);
  }
});

test("clickNext never follows unstable effects, changed controls or stale frames",async()=>{
  for(const issue of ["move-between","non-control","duplicate","move-before","move-after",
    "disappear","preexisting","effect-at-hover","stale","lost","unconfirmed"]){
    const {io,call}=fixture();
    const a=await call();
    if(issue==="preexisting")io.words.push(bottom("Continue"));
    let reads=0,clicks=0;
    const ocr=io.ocr;
    io.ocr=async()=>{
      if(clicks===1){
        reads++;
        if(issue==="move-between"&&reads===2||issue==="move-before"&&reads===3||
           issue==="move-after"&&reads===4)io.words=[top("Continue",50)];
        if(issue==="disappear"&&reads===4)io.words=[];
        if(issue==="effect-at-hover"&&reads===4)io.words.push(bottom("Ready"));
        if(issue==="stale"&&reads===4)io.ocrTime=501;
        if(issue==="lost"&&reads===4)io.lost=true;
      }
      return ocr();
    };
    const label=issue==="non-control"?"Lobby":"Continue";
    io.onSend=action=>{
      if(action!=="mouse-left")return;
      if(++clicks===1)io.words=issue==="duplicate"?[top(label),bottom(label)]:[top(label)];
    };
    const out=await call({mode:"run",since:a.cursor,steps:[
      click(a.objects[0],label),clickNext(label,"Ready"),{op:"sample"}
    ]});
    const attempts=issue==="preexisting"?0:issue==="unconfirmed"?2:1;
    assert.equal(out.state,"stopped",issue);
    assert.equal(clicks,attempts,issue);
    assert.equal(out.metrics.attempts,attempts,issue);
    if(["move-between","non-control","duplicate","move-before"].includes(issue))
      assert.deepEqual(io.sent,["hover","mouse-left"],issue);
    if(issue==="unconfirmed")assert.deepEqual([out.metrics.verified,out.step,out.reason],[1,2,"Effect unconfirmed"]);
    assert.equal(out.cursor,undefined);
  }
});

test("queue rejects out-of-scope targets, duplicate clicks, invalid options and lost focus",async()=>{
  const {io,call,live}=fixture();
  const a=await call(),step=click(a.objects[0],"Success");
  const run={mode:"run",since:a.cursor,steps:[step]};
  await assert.rejects(call({...run,steps:[step,step]}),/Duplicate/);
  await assert.rejects(call({...run,mode:"queue"}),/authorized/);
  await assert.rejects(call({...run,steps:[{...step,id:"o"+"0".repeat(16)}]}),/absent/);
  await assert.rejects(call({mode:"delta"}),/cursor/);
  await assert.rejects(call({mode:"map",columns:40}),/columns/);
  const c=await call({mode:"map",compact:true});
  await assert.rejects(call({...run,since:c.cursor}),/full map/);
  live.scheme="gamepad";
  await assert.rejects(call(run),/authorized/);
  live.scheme="keyboard-mouse";
  io.ocr=async()=>{io.lost=true;return io.words};
  await assert.rejects(call(run),/Focus lost/);
  assert.deepEqual(io.sent,[]);
});

test("aligned table cells span wide gaps and suspected OCR symbols request only a small crop",async()=>{
  const layout=sceneMap({region:{x:0,y:0,width:900,height:120},words:[
    top("Speed"),top("41",800),bottom("Energy"),{text:"16",bbox:{x:800,y:46,width:42,height:12}}]});
  assert.deepEqual(layout.objects.map(o=>[o.label,o.value]),[["Speed","41"],["Energy","16"]]);
  const {io,call}=fixture();
  io.words=[top("5/0")];
  const a=await call({mode:"map",review:1});
  assert.equal(a.review[0].reason,"uncertain");
  assert.ok(a.images[0].length>0);
  const b=await call({mode:"delta",since:a.cursor,review:1});
  assert.equal(b.state,"unchanged");
  assert.equal(b.images,undefined);
});
