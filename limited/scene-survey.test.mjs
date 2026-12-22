import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {z} from "./.work/source/node_modules/zod/index.js";
import {sceneSession,sceneSchema} from "./scene.mjs";
import {discover} from "./fast/layout.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const crop=z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict();
const schema=sceneSchema(z,crop,true,false);
const region={x:15,y:60,width:155,height:32};
const watch={x:2,y:2,width:178,height:56};
const points=[{x:29,y:78},{x:112,y:79}];
const word=(text,y=2)=>({text,bbox:{x:1,y,width:83,height:10}});

// Only the desktop, time and OCR are simulated. OCR decodes a colour from
// the actual PNG passed to the engine, which also checks the crop offsets.
async function setup(map={}){
  const session=sceneSession();
  let time=0;
  const io={live:{scope:"fixture",width:192,height:98,patch:"any",scheme:"keyboard-mouse",language:"en-US"},
    origin:[10,20],version:"1",now:()=>time,sharp,discover,sent:[],tick:0,
    check(){if(io.lost)throw Error("Focus lost")},
    wait:async ms=>{time+=ms;io.tick++},
    send:async input=>{io.sent.push(input);io.tick=0;io.onMove?.()},
    frame:async()=>{
      const data=Buffer.alloc(192*98*4,Buffer.from([0,40,65,255]));
      const set=(x,y,n)=>{data[4*(y*192+x)]=n};
      const current=io.sent.at(-1);
      if(current)set(current.x,current.y,200);
      set(watch.x,watch.y,io.sent.length);
      io.paint?.(set);
      return {data,width:192,height:98};
    },
    ocr:async png=>{
      const {data,info}=await sharp(png).raw().toBuffer({resolveWithObject:true});
      if(info.width===region.width)return [word("Toolbar")];
      assert.deepEqual([info.width,info.height],[watch.width,watch.height]);
      return [word("Header"),...(io.tip?.(data[0])??(data[0]?[word("Power: "+data[0],22)]:[]))];
    }};
  const call=async args=>session.request(schema.parse(args),io);
  const {cursor}=await call({mode:"map",review:0,region,...map});
  const survey=(changes={})=>call({mode:"survey",since:cursor,points,watch,timeoutMs:650,...changes});
  return {io,call,survey};
}

test("one full map authorizes one bounded hover survey and only new stable tooltip lines",async()=>{
  const {io,survey}=await setup();
  const out=await survey();
  assert.equal(out.state,"complete");
  assert.deepEqual(out.reports,[{point:1,lines:[["Power","1"]]},{point:2,lines:[["Power","2"]]}]);
  assert.deepEqual(io.sent,points.map(p=>({action:"hover",...p})));
  assert.deepEqual([out.metrics.hovers,out.metrics.verified,out.metrics.attempts],[2,2,0]);
  assert.deepEqual([out.metrics.ocrCalls,out.metrics.reused],[3,2]);
  assert.equal(out.cursor,undefined);
  assert.equal(out.images,undefined);
  assert.equal((await survey()).state,"expired");
});

test("returning to the initial tooltip after another item yields its reading again",async()=>{
  const {io,survey}=await setup();
  io.tip=n=>[word("Power: "+(n||2),22)];
  const out=await survey();
  assert.equal(out.state,"complete");
  assert.deepEqual(out.reports.map(r=>r.lines),[[["Power","1"]],[["Power","2"]]]);
});

test("slow tooltips still get a second confirmation and static pixels skip repeated OCR",async()=>{
  const {io,survey}=await setup();
  io.paint=set=>{if(io.tick<4)set(watch.x,watch.y,0)};
  const out=await survey({points:[points[0]]});
  assert.equal(out.state,"complete");
  assert.equal(out.metrics.ocrCalls,2);
  assert.equal(out.metrics.reused,4);
  assert.equal(out.metrics.ms,300);
  assert.deepEqual(out.reports[0].lines,[["Power","1"]]);
});

test("hover survey preflights every point, window bound, permission and source before moving",async()=>{
  const readOnly=sceneSchema(z,crop,false,false);
  assert.equal(readOnly.safeParse({mode:"survey",points,watch}).success,false);
  assert.equal(readOnly.safeParse({mode:"map",points}).success,false);
  for(const changes of [{points:[]},{points:Array(9).fill(points[0])},{points:[...points,points[0]]},
    {points:[points[0],{x:170,y:80}]},{watch:region},{watch:{...watch,width:208}},
    {since:undefined},{steps:[{op:"sample"}]},{mode:"queue",steps:[{op:"sample"}]}]){
    const {io,survey}=await setup();
    await assert.rejects(survey(changes));
    assert.deepEqual(io.sent,[]);
  }
  const a=await setup({compact:true});
  await assert.rejects(a.survey(),/full map/);
  const b=await setup();
  b.io.live.scheme="gamepad";
  await assert.rejects(b.survey(),/authorized/);
  const c=await setup();
  c.io.live.patch="next";
  assert.equal((await c.survey()).state,"expired");
  assert.deepEqual([...a.io.sent,...b.io.sent,...c.io.sent],[]);
});

test("loss of input authority, changed layout, stale tooltips and OCR failures stop the series",async()=>{
  for(const failure of ["before","during","focus","empty","duplicate","blink","same","transport","truncated"]){
    const {io,survey}=await setup({limit:2});
    io.paint=set=>{
      if(failure==="before"||failure==="during"&&io.sent.length)set(112,79,31);
      if(failure==="blink"&&io.tick>1)set(watch.x,watch.y,0);
    };
    io.onMove=()=>{
      if(failure==="focus")io.lost=true;
      if(failure==="transport")throw Error("Disconnected");
    };
    if(failure==="empty")io.tip=()=>[];
    if(failure==="duplicate")io.tip=n=>n?[word("Header",25)]:[];
    if(failure==="same")io.tip=n=>n?[word("Unchanged",25)]:[];
    if(failure==="truncated")io.tip=n=>n?[word("New",24),word("Data",40)]:[];
    const out=await survey();
    assert.equal(out.state,"stopped",failure);
    assert.equal(out.step,failure==="same"?2:1,failure);
    assert.equal(io.sent.length,failure==="before"?0:out.step,failure);
    assert.equal(out.reports.length,out.step-1);
    assert.equal(out.images,undefined);
    io.lost=false;
    assert.equal((await survey()).state,"expired");
  }
});
