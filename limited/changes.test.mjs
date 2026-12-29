import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import engine from "./out-fast/dist/index.js";
import {directorSchemas,runDirector} from "./director.mjs";

const region=x=>({x,y:1,width:1,height:1});
const probes=[{id:"price",kind:"number",region:region(0)},
  {id:"title",kind:"text",region:region(1)},
  {id:"icon",kind:"signature",region:region(2)}];
const crop=z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict();
const {request,parsePreset}=directorSchemas(z,crop,false);
const read=(io,opts={probes})=>runDirector(request.parse({mode:"changes",language:"en-US",...opts}),io);
function scene(){
  const data=Buffer.alloc(32);
  data.set([42,0,0,255,1,0,0,255,90,0,0,255],16);
  return {data,width:4,height:2,scope:"window",patch:"1",origin:[0,0],changesHistory:new Map(),
    regionsChanged:engine.win32LimitedRegionsChanged,ms:0,frames:0,reads:0,
    check(){if(this.lost)throw Error("Focus lost")},
    async frame(){this.frames++;return {width:this.width,height:this.height,data:Buffer.from(this.data)}},
    async labels(frame,r){
      this.reads++;
      const n=frame.data[16+4*r.x];
      return r.x===1?[n===1?"Iron":"Copper","  Guard "]:n===0?[]:[String(n)];
    }
  };
}
function clocked(){
  const io=scene();
  io.now=()=>io.ms;
  io.wait=async ms=>{io.ms+=ms};
  return io;
}

test("a cursor omits static fields, compares readings and keeps only digests of observations",async()=>{
  const io=clocked(),a=await read(io);
  assert.equal(a.state,"snapshot");
  assert.deepEqual(a.values,{price:42,title:"Iron Guard",icon:a.values.icon});
  assert.equal(typeof a.values.icon,"number");
  assert.deepEqual(a.metrics,{frames:1,ocrCalls:2,reused:0,ms:0});
  assert.doesNotMatch(JSON.stringify([...io.changesHistory.values()]),/Iron|Guard|"Buffer"/);
  io.data[15]=123; // adjacent but outside all three probes
  const b=await read(io,{since:a.cursor});
  assert.equal(b.state,"unchanged");
  assert.deepEqual(b.values,{});
  assert.equal(b.metrics.reused,3);
  assert.equal(io.reads,2);
  io.data[19]=99; // only alpha changed, same OCR result
  const c=await read(io,{since:b.cursor});
  assert.equal(c.metrics.ocrCalls,1);
  assert.equal(c.state,"unchanged");
  io.data[20]=2;
  const d=await read(io,{since:c.cursor});
  assert.equal(d.state,"delta");
  assert.deepEqual(d.values,{title:"Copper Guard"});
  assert.equal(d.metrics.ocrCalls,1);
  io.data[16]=0;
  const e=await read(io,{since:d.cursor});
  assert.deepEqual(e.values,{price:null});
  const f=await read(io,{since:e.cursor});
  assert.equal(f.metrics.ocrCalls,1);
  assert.deepEqual(f.values,{});
  io.labels=async()=>["0"];
  assert.deepEqual((await read(io,{since:f.cursor})).values,{price:0});
});

test("one bounded request waits for the first semantic change or the deadline",async()=>{
  const io=clocked(),{cursor}=await read(io);
  io.wait=async ms=>{
    io.ms+=ms;
    if(io.ms===80)io.data[18]++;
    if(io.ms===240)io.data[16]++;
  };
  const b=await read(io,{since:cursor,intervalMs:80,durationMs:600});
  assert.deepEqual(b.values,{price:43});
  assert.deepEqual(b.metrics,{frames:4,ocrCalls:2,reused:10,ms:240});
  const c=await read(io,{since:b.cursor,intervalMs:80,durationMs:240});
  assert.equal(c.state,"unchanged");
  assert.deepEqual(c.metrics,{frames:3,ocrCalls:0,reused:9,ms:240});
  assert.equal(io.frames,8);
});

test("one request batches stable frames, shares captures and returns the final snapshot",async()=>{
  const io=clocked();
  io.wait=async ms=>{
    io.ms+=ms;
    if(io.ms===80){io.data[16]=43;io.data[20]=2}
    if(io.ms===240)io.data[16]=40;
  };
  const a=await read(io,{probes,events:{limit:2},durationMs:500,intervalMs:80});
  assert.equal(a.state,"snapshot");
  assert.deepEqual(a.events,[
    {ms:160,values:{price:43,title:"Copper Guard"},delta:{price:1}},
    {ms:320,values:{price:40},delta:{price:-3}}
  ]);
  assert.deepEqual(a.values,{price:40,title:"Copper Guard",icon:a.values.icon});
  assert.equal(typeof a.values.icon,"number");
  assert.deepEqual(a.metrics,{frames:5,ocrCalls:5,reused:9,ms:320});
  assert.equal(io.frames,5);
  assert.equal(io.reads,5);
  assert.doesNotMatch(JSON.stringify([...io.changesHistory.values()]),/Iron|Copper|Guard|"Buffer"|:40\b/);
  const next=await read(io,{since:a.cursor});
  assert.equal(next.state,"unchanged");
  assert.equal(next.metrics.ocrCalls,0);
  assert.equal("events" in next,false);
});

test("a return to baseline discards partial hits and continuations only advance confirmed fields",async()=>{
  const io=clocked(),a=await read(io);
  io.data[16]=71;
  io.wait=async ms=>{
    io.ms+=ms;
    if(io.ms===80)io.data[16]=42;
    if(io.ms===160)io.data[16]=71;
  };
  const b=await read(io,{since:a.cursor,events:{},durationMs:240,intervalMs:80});
  assert.equal(b.state,"unchanged");
  assert.deepEqual(b.values,{});
  assert.deepEqual(b.events,[]);
  assert.equal(b.metrics.frames,3);
  const c=await read(io,{since:b.cursor,events:{previous:{price:42}},durationMs:200,intervalMs:80});
  assert.equal(c.state,"delta");
  assert.deepEqual(c.values,{price:71});
  assert.deepEqual(c.events,[{ms:80,values:{price:71},delta:{price:29}}]);
  const d=await read(io,{since:c.cursor,events:{},durationMs:200,intervalMs:80});
  assert.equal(d.state,"unchanged");
  assert.deepEqual(d.events,[]);
  assert.equal(d.metrics.ocrCalls,0);
});

test("events preserve a round trip and never subtract unknowns",async()=>{
  const io=clocked(),a=await read(io);
  io.data[16]=0;
  io.data[20]=2;
  io.wait=async ms=>{
    io.ms+=ms;
    if(io.ms===80)io.data[16]=41;
    if(io.ms===160){io.data[16]=42;io.data[20]=1}
  };
  const b=await read(io,{since:a.cursor,durationMs:240,intervalMs:80,events:{stable:1,previous:{price:42}}});
  assert.equal(b.state,"delta");
  assert.deepEqual(b.values,{});
  assert.deepEqual(b.events,[
    {ms:0,values:{price:null,title:"Copper Guard"}},
    {ms:80,values:{price:41}},
    {ms:160,values:{price:42,title:"Iron Guard"},delta:{price:1}}
  ]);
  io.data[16]=35;
  const c=await read(io,{since:b.cursor,durationMs:160,intervalMs:80,events:{stable:1}});
  assert.deepEqual(c.events,[{ms:0,values:{price:35}}]);
  const old=await read(io,{since:a.cursor});
  assert.deepEqual(old.values,{price:35});
});

test("a flapping field does not delay others or leak into the cursor at the event cap",async()=>{
  const io=clocked(),region0=region(0);
  const fields=[probes[0],probes[1],{id:"digits",kind:"text",region:region0},
    {id:"match",kind:"label",region:region0,text:"43"}];
  io.wait=async ms=>{
    io.ms+=ms;
    if(io.ms===80)io.data[16]=43;
    if(io.ms===160)io.data[20]=2;
  };
  const a=await read(io,{probes:fields,intervalMs:80,durationMs:500,events:{limit:1}});
  assert.deepEqual(a.events,[{ms:160,values:{price:43,digits:"43",match:1},delta:{price:1}}]);
  assert.deepEqual(a.values,{price:43,digits:"43",match:1,title:"Iron Guard"});
  assert.equal(io.reads,4);
  const b=await read(io,{since:a.cursor,intervalMs:80,durationMs:500,events:{limit:1}});
  assert.deepEqual(b.events,[{ms:80,values:{title:"Copper Guard"}}]);
  assert.equal(b.metrics.ocrCalls,1);
});

test("event options require bounded changes and a verified numeric cursor baseline",async()=>{
  const io=clocked(),a=await read(io);
  const bounded={since:a.cursor,durationMs:500};
  for(const events of [{limit:0},{limit:17},{stable:0},{stable:9},{unknown:1},
    {previous:{icon:a.values.icon}},{previous:{title:123}},{previous:{other:42}},
    {previous:{price:43}},{previous:{price:-2}},{previous:{price:Number.MAX_SAFE_INTEGER+1}}])
    await assert.rejects(async()=>read(io,{...bounded,events}));
  await assert.rejects(read(io,{probes,events:{}}),/durationMs/);
  await assert.rejects(read(io,{probes,durationMs:200,events:{previous:{price:42}}}),/since/);
  const writable=directorSchemas(z,crop,true).request;
  for(const mode of ["sample","watch","start","load","save","run"]){
    const args=writable.parse({probes:probes.slice(0,1),mode,events:{},durationMs:200});
    await assert.rejects(runDirector(args,io),/events/);
  }
  io.patch="2";
  assert.deepEqual(await read(io,{...bounded,events:{previous:{price:42}}}),{state:"expired"});
  assert.equal(io.frames,1);
});

test("loss of focus after an event cannot publish a partial cursor or mutate the baseline",async()=>{
  const io=clocked(),a=await read(io);
  io.data[16]=55;
  io.wait=async ms=>{io.ms+=ms;io.lost=true};
  await assert.rejects(read(io,{since:a.cursor,events:{stable:1},durationMs:400}),/Focus lost/);
  assert.equal(io.changesHistory.size,1);
  io.lost=false;
  assert.deepEqual((await read(io,{since:a.cursor})).values,{price:55});
});

test("window, geometry, patch, language, definitions, TTL and capacity isolate cursors",async()=>{
  for(const field of [{scope:"other"},{origin:[0,50]},{patch:"2"},{width:5,height:2}]){
    const io=clocked(),{cursor}=await read(io);
    Object.assign(io,field);
    assert.deepEqual(await read(io,{since:cursor}),{state:"expired"});
    assert.equal(io.frames,1);
  }
  const io=clocked(),{cursor}=await read(io);
  assert.deepEqual(await read(io,{since:cursor,language:"ru-RU"}),{state:"expired"});
  const changed=await read(io,{since:cursor,probes:probes.slice(0,1)});
  assert.equal(changed.state,"snapshot");
  assert.deepEqual(changed.values,{price:42});
  io.ms=60000;
  assert.deepEqual(await read(io,{since:cursor}),{state:"expired"});
  assert.equal(io.changesHistory.size,0);
  const a=await read(io,{since:cursor,probes});
  assert.equal(a.state,"snapshot");
  for(let i=0;i<8;i++)await read(io);
  assert.equal(io.changesHistory.size,8);
  assert.deepEqual(await read(io,{since:a.cursor}),{state:"expired"});
});

test("text is bounded, non-persistent and cannot be used in a rule or input plan",async()=>{
  const io=clocked();
  for(const opts of [{mode:"sample",probes},{mode:"watch",probes},{mode:"start",probes},
    {mode:"changes",rules:[],probes},{mode:"sample",since:"a".repeat(24),probes:probes.slice(0,1)}])
    await assert.rejects(read(io,opts));
  assert.throws(()=>parsePreset({probes,rules:[]}));
  await assert.rejects(runDirector({mode:"run",probes,tasks:[],viewport:{width:4,height:2}},
    {...io,send:()=>assert.fail("Unexpected input")}),/probe kind/);
  await assert.rejects(runDirector({mode:"changes",probes,tasks:[]},io),/permission/);
  assert.equal(io.frames,0);
  for(const lines of [[],["a".repeat(513)],["spoof\u202e"],[" "],["abc",42]]){
    io.labels=async()=>lines;
    assert.deepEqual((await read(io,{probes:[probes[1]]})).values,{title:null});
  }
});

test("same-frame OCR is shared, focus loss cannot publish a cursor or return a stale delta",async()=>{
  const io=clocked();
  const a=await read(io,{probes:[probes[0],{...probes[1],region:region(0)}]});
  assert.deepEqual(a.values,{price:42,title:"42"});
  assert.equal(io.reads,1);
  io.wait=async()=>{io.lost=true};
  await assert.rejects(read(io,{since:a.cursor,durationMs:500}),/Focus lost/);
  assert.equal(io.changesHistory.size,1);
});

test("watch retries unknown OCR, checks alpha and avoids reusing a mutable frame",async()=>{
  for(const mutable of [false,true]){
    const io=clocked();
    io.data[16]=0;
    io.frame=async()=>({width:4,height:2,data:mutable?io.data:Buffer.from(io.data)});
    const results=[];
    io.update=({values})=>results.push(values.price);
    io.wait=async ms=>{
      io.ms+=ms;
      if(io.ms===160)io.data[16]=7;
      if(io.ms===320)io.data[19]=1;
    };
    const r=await runDirector({mode:"watch",probes:[probes[0]],durationMs:400,intervalMs:80},io);
    assert.equal(r.state,"timeout");
    assert.deepEqual(results,[null,null,7,7,7]);
    assert.equal(io.reads,mutable?5:4);
    assert.equal(r.metrics.reused,mutable?0:1);
  }
});

test("run repeats the target check after hover even on identical RGBA pixels",async()=>{
  const io=clocked(),sent=[];
  io.send=async input=>sent.push(input.action);
  io.labels=async()=>[++io.reads===1?"Ready":"Cancel"];
  const guard=[{probe:"button",op:"eq",value:1}];
  const result=await runDirector({mode:"run",viewport:{width:4,height:2},
    probes:[{id:"button",kind:"label",region:region(0),text:"Ready"}],
    tasks:[{id:"confirm",priority:1,when:guard,steps:[
      {input:{action:"mouse-left",x:0,y:1},guard,expect:[{probe:"button",op:"changed"}]}
    ]}]},io);
  assert.equal(result.state,"stopped");
  assert.equal(result.reason,"Trigger changed");
  assert.deepEqual(sent,["hover"]);
  assert.equal(io.reads,2);
  assert.equal(io.changesHistory.size,0);
});
