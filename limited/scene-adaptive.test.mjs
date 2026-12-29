import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {z} from "./.work/source/node_modules/zod/index.js";
import {sceneSession,sceneSchema} from "./scene.mjs";
import {discover} from "./fast/layout.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const crop=z.object({x:z.number(),y:z.number(),width:z.number(),height:z.number()}).strict();
const schema=sceneSchema(z,crop,true,false);
const watch={x:10,y:15,width:460,height:210};
const region={x:210,y:30,width:250,height:190};
const points=[{x:285,y:111},{x:345,y:111}],rest={x:439,y:193};
const card={x:32,y:46,width:230,height:96};
const paint=(frame,x,y,w,h,n)=>{
  for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++)
    frame.data.writeUInt32LE((0xff000000+n*65793)>>>0,(j*frame.width+i)*4);
};
async function setup(){
  let time=0,current=-1,tick=0;
  const session=sceneSession(),moves=[];
  const storage=Buffer.alloc(480*240*4);
  const io={live:{scope:"example",width:480,height:240,patch:"any",scheme:"keyboard-mouse",language:"en-US"},
    origin:[10,20],version:"1",now:()=>time,sharp,discover,
    check(){if(io.lost)throw Error("Focus lost")},
    wait:async ms=>{time+=ms;tick++},
    send:async input=>{
      moves.push(input);
      tick=0;
      current=points.findIndex(p=>p.x===input.x);
      io.onMove?.(current);
    },
    frame:async()=>{
      // Recycle a single buffer, including while OCR of the previous card runs.
      const f={data:storage,width:480,height:240};
      paint(f,0,0,480,240,94);
      paint(f,10,165,148,37,10+time%70);
      if(current>=0){
        paint(f,points[current].x-10,90,25,40,130);
        if(io.omit!==current){
          paint(f,card.x,card.y,card.width,card.height,10+tick%3);
          for(let k=0;k<12;k++)paint(f,54+k*8,79,3,18,235);
          paint(f,172,79,io.wide===current?11:3,18,235);
        }
      }
      io.change?.(f,current);
      return f;
    },
    ocr:async png=>{
      const {width:w,height:h}=await sharp(png).metadata();
      if(w===region.width)return [];
      if(io.failOnce){io.failOnce=false;throw Error("External OCR error")}
      const rows=[{text:"Range 23",bbox:{x:w*0.1,y:h*0.34,width:w*0.62,height:h*0.2}}];
      if(io.duplicate)rows.push({text:"Range 66",bbox:{x:w*0.1,y:h*0.7,width:w*0.6,height:h*0.2}});
      return rows;
    }};
  const call=args=>session.request(schema.parse(args),io);
  const map=()=>call({mode:"map",review:0,region});
  const {cursor}=await map();
  const run=(opts={})=>call({mode:"survey",tracking:"adaptive",since:cursor,points,
    fields:["Range","Range"],watch,rest,timeoutMs:400,review:0,...opts});
  return {io,moves,map,call,run,cursor};
}

test("adaptive overlap, fresh neutral source, bounded row cache and one altered glyph",async()=>{
  const {io,moves,call,run}=await setup();
  const cold=await run();
  assert.equal(cold.state,"complete",JSON.stringify(cold));
  assert.deepEqual(cold.reports.map(r=>r.lines),[["Range 23"],["Range 23"]]);
  assert.deepEqual(moves,[points[0],rest,points[1],rest].map(p=>({action:"hover",...p})));
  assert.equal(cold.metrics.ocrCalls,2);
  assert.equal(cold.metrics.verified,2);
  assert.equal((await run()).state,"expired");
  assert.equal((await call({mode:"delta",since:cold.cursor})).state,"expired");
  assert.equal((await run({since:cold.cursor,fields:["HP","HP"]})).state,"expired");
  const warm=await run({since:cold.cursor});
  assert.equal(warm.metrics.ocrCalls,0);
  assert.equal(warm.metrics.hovers,4);
  assert.deepEqual(warm.reports,[{point:1,unchanged:true},{point:2,unchanged:true}]);
  io.wide=1;
  const changed=await run({since:warm.cursor});
  assert.equal(changed.metrics.ocrCalls,1);
  assert.equal(changed.reports[0].unchanged,true);
  assert.equal(changed.metrics.reconfirmed,1);
  assert.equal(changed.reports[1].unchanged,true);
});

test("a second occurrence elsewhere in the panel invalidates a selected field",async()=>{
  const {io,run}=await setup();
  const a=await run();
  io.duplicate=true;
  io.change=(f,index)=>{if(index===1)paint(f,78,115,8,12,235)};
  const b=await run({since:a.cursor});
  assert.equal(b.metrics.reused,1);
  assert.equal(b.reports[1].reason,"Multiple matching fields");
  assert.equal(b.state,"partial");
});

test("an old card outside the source must clear before hovering the next point",async()=>{
  for(const linger of [2,Infinity]){
    const {io,moves,run}=await setup();
    let remaining=0;
    io.onMove=index=>{if(index===-1&&moves.length===2)remaining=linger};
    io.change=(f,index)=>{
      if(index===0||index<0&&remaining>0){
        // The entire grid has already returned to its neutral appearance.
        paint(f,190,card.y,72,card.height,94);
        if(index<0){
          paint(f,card.x,card.y,158,card.height,11);
          for(let k=0;k<12;k++)paint(f,54+k*8,79,3,18,235);
          remaining--;
        }
      }
    };
    const out=await run();
    if(linger===Infinity){
      assert.equal(out.state,"stopped");
      assert.equal(out.cursor,undefined);
      assert.equal(moves.length,2);
    }else{
      assert.equal(remaining,0);
      assert.equal(out.state,"complete",JSON.stringify(out));
      assert.equal(moves.length,4);
    }
  }
});

test("previously moving strokes clear only when the source and card background return",async()=>{
  for(const kind of ["motion","residue","grid","card","fragment","new"]){
    const {io,moves,run}=await setup();
    let frames=0;
    io.change=(f,index)=>{
      if(index!==-1)return;
      if(moves.length===2&&kind!=="new"){
        for(let x=58;x<=122;x+=8)paint(f,x,79,2,18,235);
      }
      if(moves.length!==4)return;
      if(kind==="grid")paint(f,points[1].x,points[1].y,1,1,111);
      if(kind==="card")paint(f,card.x,card.y,160,card.height,12);
      if(kind==="fragment")paint(f,48,74,85,28,12);
      // Different moving stripes coincide with some strokes in each frame.
      // None remains in place unless we also leave a persistent fragment.
      const offset=kind==="fragment"?0:frames++%3*24;
      for(const x of [54,62])paint(f,x+offset,79,3,18,235);
      if(kind==="residue")for(const x of [142,172])paint(f,x,79,3,18,235);
    };
    const out=await run();
    if(kind==="motion"){
      assert.equal(out.state,"complete",JSON.stringify(out));
      assert.equal(out.metrics.motionClears,1);
      assert.equal(moves.length,4);
      assert.ok(frames>=3);
    }else{
      assert.equal(out.state,"stopped");
      assert.equal(out.cursor,undefined);
      assert.equal(moves.length,4);
      assert.equal(out.diagnostics.blockedBy,kind==="grid"?"source":"tooltip");
    }
  }
});

test("a one-shot guard failure in an overlapping reader is terminal",async()=>{
  const {io,moves,run}=await setup();
  let release,once=false;
  const blocked=new Promise(done=>{release=done});
  io.check=()=>{if(once){once=false;throw Error("Focus changed")}};
  const wait=io.wait;
  io.wait=async ms=>{await wait(ms);if(ms===35)await blocked};
  io.ocr=async()=>{once=true;release();return []};
  const out=await run();
  assert.equal(out.state,"stopped");
  assert.equal(out.cursor,undefined);
  assert.equal(moves.length,2);
});

test("a fresh map can compare readings after a source change, never authorize from stale pixels",async()=>{
  const {io,moves,map,run}=await setup();
  const a=await run();
  io.change=f=>paint(f,335,151,3,3,50);
  const fresh=await map();
  const b=await run({since:fresh.cursor,compare:a.cursor});
  assert.equal(b.metrics.reused,2);
  io.change=f=>paint(f,335,151,3,3,60);
  const n=moves.length;
  assert.equal((await run({since:b.cursor})).reason,"Source changed");
  assert.equal(moves.length,n);
});

test("one unreadable item does not spoil adjacent readings or create an unchanged entry",async()=>{
  for(const problem of ["omit","failOnce","field"]){
    const {io,run}=await setup();
    if(problem==="omit")io.omit=0;
    if(problem==="failOnce")io.failOnce=true;
    const fields=[problem==="field"?"Speed":"Range","range"];
    const a=await run({fields,review:1});
    assert.equal(a.state,"partial",JSON.stringify(a.metrics));
    assert.ok(a.reports[0].reason);
    assert.deepEqual(a.reports[1].lines,["Range 23"]);
    if(problem==="field"){
      assert.equal(a.images.length,1);
      assert.equal(a.reports[0].review.image,1);
    }
    io.omit=undefined;
    const b=await run({fields,since:a.cursor});
    assert.equal(b.metrics.ocrCalls,1);
    assert.equal(b.reports[1].unchanged,true);
  }
});

test("invalid plans, loss of focus, an obscured rest point or source drift cannot reach the next target",async()=>{
  for(const opts of [{points:[rest]},{rest:points[0]},{fields:["X"]},{points:[points[0],points[0]]},
    {watch:{...watch,width:510}},{watch:{...watch,height:1}},{rest:{x:1,y:1}},{tracking:undefined},{rest:undefined}]){
    const {run,moves}=await setup();
    await assert.rejects(run(opts));
    assert.deepEqual(moves,[]);
  }
  for(const type of ["lost","anchor","source","dismiss"]){
    const {io,moves,run}=await setup();
    if(type==="lost")io.onMove=()=>{io.lost=true};
    io.change=(f,current)=>{
      if(!moves.length)return;
      if(type==="anchor")paint(f,rest.x,rest.y,1,1,177);
      if(type==="dismiss")paint(f,region.x,region.y,region.width,region.height,0);
      if(type==="source"&&current===-1)paint(f,points[1].x,points[1].y,1,1,11);
    };
    const out=await run();
    assert.equal(out.state,"stopped");
    assert.equal(out.cursor,undefined);
    assert.equal(moves.length,type==="source"?2:1);
    assert.ok(moves.every(m=>m.action==="hover"&&m.x!==points[1].x));
  }
});
