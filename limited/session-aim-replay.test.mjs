import test from "node:test";
import assert from "node:assert/strict";
import {compareAim} from "./session-aim-replay.mjs";
import {hashRegion} from "./inventory-scan.mjs";

const clone=f=>({...f,data:Buffer.from(f.data)});
function fixture({clean=false,previous=false,changed=false,delay=0,covered=false}={}){
  const digest="e".repeat(64),width=160,height=96;
  const grid={columns:2,rows:1,x:96,y:16,pitch:32};
  const destination={x:0,y:16,width:64,height:64},strip={x:0,y:0,width:64,height:16};
  const box={x:0,y:16,columns:2,rows:2,pitch:32};
  const a={width,height,data:Buffer.alloc(width*height*4,Buffer.from([16,32,8,255]))};
  const b=clone(a);
  for(let col=1;col<=2;col++){
    const r=hashRegion(grid,col,1);
    for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
      const i=4*(width*y+x);
      if(x%32>=9&&x%32<=14)a.data[i]=b.data[i]=155;
      else b.data[i+1]+=24;
    }
    if(!clean)b.data[4*(r.y*width+r.x)]+=5;
  }
  const card=covered?hashRegion(grid,2,1):destination;
  const full=clone(a);
  full.data[0]++;
  for(let y=16;y<80;y++)for(let x=0;x<32;x++)full.data[4*(y*width+x)]=200;
  const frames=[a,b,clone(b),full,clone(a),clone(b),clone(b)];
  if(changed)for(const f of frames.slice(4))f.data[4*(18*width+130)]++;
  const events=[];
  let time=0;
  const emit=(type,fields)=>events.push({type,seq:events.length,ms:time++,...fields});
  const begin=(rpc,mode)=>emit("call",{name:"game_inventory",rpc,mode});
  const finish=(rpc,opts={})=>emit("result",{rpc,failed:false,...opts});
  const action=(action,x=112)=>emit("action",{action,x,y:32,ok:true});
  begin(1,"inspect");
  finish(1);
  begin(2,"sort");
  emit("frame",{id:0});
  for(const x of [112,144])emit("tooltip",{before:0,first:1,last:2,expected:card,point:{x,y:32}});
  finish(2,{verified:2});
  const options={session:digest,grid,survey:2,inspect:1,trusted:[1,2],runs:[4],
    footprints:[{cell:1,width:2,height:1}]};
  if(previous){
    begin(3,"execute");
    emit("frame",{id:3});
    action("hover",144);
    action("ctrl-left",144);
    emit("transfer",{destination,expected:{ok:false}});
    finish(3,{uncertain:true});
    options.strip=strip;
    options.space=[
      {rpc:3,spec:{tab:"first",grid:box,empty:[2,4],fallback:"spare"}},
      {rpc:4,spec:{tab:"spare",grid:box,empty:[2,4]}}
    ];
  }
  begin(4,"run");
  emit("frame",{id:4});
  action("hover");
  emit("frame",{id:5});
  time+=delay;
  emit("frame",{id:6});
  if(clean)action("ctrl-left");
  finish(4);
  const run=()=>compareAim({events,digest},id=>frames[id],options);
  return {events,options,run,frames};
}

test("replay recovers a repeatable highlight without touching the supplied frames or exposing a proof",async()=>{
  const {run,frames}=fixture(),saved=frames.map(clone);
  const r=await run();
  assert.deepEqual([r.attempts,r.baseline,r.candidate,r.added,r.lost,r.disagreements],[1,0,1,1,0,0]);
  assert.equal(r.negative.sourceMutations,1);
  assert.equal(r.negative.unexpectedMatches,0);
  assert.deepEqual(frames,saved);
  assert.equal(typeof r.rows[0].proof,"boolean");
  assert.doesNotMatch(JSON.stringify(r),/"data"|"strip"|"digest"/);
  const baseline=await fixture({clean:true}).run();
  assert.deepEqual([baseline.baseline,baseline.candidate,baseline.recordedTaps,baseline.disagreements],[1,1,1,0]);
});

test("expiry, partial trust, a card covering a second slot and a changed stack invalidate recovery",async()=>{
  const partial=fixture();
  partial.options.trusted.pop();
  for(const f of [partial,fixture({delay:180000}),fixture({covered:true}),fixture({changed:true})]){
    const r=await f.run();
    assert.equal(r.candidate,0);
    assert.equal(r.negative.sourceMutations,0);
  }
});

test("alternate survey points stay separate from actually repeated observations",async()=>{
  const {events,options,run}=fixture();
  events.find(e=>e.type==="tooltip").expected=hashRegion(options.grid,2,1);
  const r=await run();
  assert.deepEqual(r.alternateSurvey,[{cell:1,point:2,priorTap:false,available:true}]);
  assert.equal(r.candidate,0);
  assert.equal(r.rows[0].proof,false);
});

test("the reachability bound filters ambiguous geometry and never promotes unread items",async()=>{
  const {events,options,frames,run}=fixture({clean:true});
  options.empty=2;
  options.trusted=[1];
  options.footprints=[];
  events.find(e=>e.type==="tooltip").expected=hashRegion(options.grid,1,1);
  const blank=clone(frames[0]);
  for(let y=16;y<48;y++)for(let x=128;x<160;x++)blank.data[4*(y*160+x)]=16;
  events.find(e=>e.type==="frame").id=frames.push(blank)-1;
  const report=await run();
  assert.equal(report.candidate,1);
  assert.equal(report.reachability.occupied,1);
  assert.deepEqual(report.reachability.configured.shapeHeld,[1]);
  assert.equal(report.reachability.configured.candidate,0);
  assert.equal(report.reachability.reviewedSingles.candidate,1);
  options.trusted=[];
  const {reachability}=await run();
  assert.deepEqual(reachability.unread,[1]);
  assert.equal(reachability.reviewedSingles.eligible,0);
});

test("a conflicting second hover cannot fall back to a passing colour check",async()=>{
  const {frames,run}=fixture({clean:true});
  for(const f of frames.slice(5))for(let i=1;i<f.data.length;i+=4)
    if(f.data[i]!==frames[4].data[i])f.data[i]++;
  const r=await run();
  assert.equal(r.rows[0].proof,true);
  assert.deepEqual([r.baseline,r.candidate,r.lost],[1,0,1]);
});

test("a previous click in any slot prevents a retry and the spare must have contiguous room",async()=>{
  const {run,frames}=fixture({previous:true,clean:true});
  const r=await run();
  assert.deepEqual([r.baseline,r.candidate,r.priorTaps],[1,0,1]);
  assert.equal(r.space[0].uncertain,true);
  assert.deepEqual(r.space[0].room,{"1x1":"fits","2x1":"full"});
  assert.deepEqual(r.space[0].route,{"1x1":{rpc:3,room:"fits"},"2x1":{rpc:4,room:"fits"}});
  frames[4].data[0]=frames[3].data[0];
  await assert.rejects(run,/Unconfirmed/);
});

test("ambiguous timelines, edited annotations, partial frame sequences and invalid geometry fail closed",async()=>{
  for(const mutate of [
    f=>f.options.session="0".repeat(64),
    f=>f.options.path="out",
    f=>f.options.trusted=[1,1],
    f=>f.options.runs=[4,4],
    f=>f.options.footprints[0].cell=2,
    f=>f.options.grid.y=90,
    f=>f.events.find(e=>e.verified).verified=0,
    f=>f.events.find(e=>e.id===6).type="reference",
    f=>f.events.find(e=>e.type==="result").rpc=2
  ]){
    const f=fixture();
    mutate(f);
    await assert.rejects(f.run);
  }
});
