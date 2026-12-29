import test from "node:test";
import assert from "node:assert/strict";
import {channel} from "node:diagnostics_channel";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {adaptiveSurvey} from "./scene-adaptive.mjs";
import {pixels} from "./preview.mjs";
import {runShortcut} from "./flow.mjs";
import {binding,occupied,stable,transferEvidence} from "./fast/api.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
function probes(t){
  const replay=channel("gamemcp.replay"),events=[];
  const listen=event=>events.push(event);
  replay.subscribe(listen);
  t.after(()=>replay.unsubscribe(listen));
  return events;
}

for(const streaming of [false,true])test("record detector misses and hits on the exact survey frames, streaming="+streaming,async t=>{
  const events=probes(t),width=120,height=80;
  const watch={x:0,y:0,width,height},region={x:80,y:0,width:40,height};
  const point={x:92,y:30},rest={x:108,y:60},box={x:10,y:15,width:60,height:40};
  const frames=Array.from({length:5},()=>({width,height,data:Buffer.alloc(width*height*4)}));
  for(const frame of frames.slice(2,4)){
    for(let y=15;y<55;y++)for(let x=10;x<70;x++){
      const ink=x>20&&x<60&&x%4<2&&y>25&&y<45;
      frame.data.writeUInt32LE(ink?0xffeeeeee:0xff555555,4*(width*y+x));
    }
  }
  let time=0,index=0;
  const result=await adaptiveSurvey({points:[point],rest,watch,region,timeoutMs:400},{
    live:{width,height},metrics:{hovers:0,verified:0},pixels,digest:pixels(frames[0],region),
    check(){},now:()=>time,wait:ms=>{time+=ms},streaming:()=>streaming,
    capture:()=>({frame:frames[index++],seen:time}),send(){},onCard:()=>false
  });
  // Detection succeeded even though the downstream acceptance guard refused it.
  assert.equal(result.reports[0].reason,"Unconfirmed card");
  const copies=new Map(events.filter(e=>e.type==="copy").map(e=>[e.copy,e.source]));
  assert.equal(copies.size,streaming?0:4);
  const original=frame=>streaming?frame:copies.get(frame);
  const attempts=events.filter(e=>e.type==="tooltip");
  assert.deepEqual(attempts.map(e=>e.box),[null,box]);
  for(const [i,e] of attempts.entries()){
    assert.equal(original(e.before),frames[0]);
    assert.equal(original(e.first),frames[i+1]);
    assert.equal(e.last,frames[i+2]);
    assert.deepEqual([e.point,e.watch],[point,watch]);
  }
});

for(const template of [false,true])test("record each comparison before footprint and settling guards, template="+template,async t=>{
  const events=probes(t);
  const tile=background=>sharp({create:{width:16,height:16,channels:3,background}}).png().toBuffer();
  const empty=await tile("black"),source=await tile("white");
  const destination=await sharp({create:{width:40,height:40,channels:3,background:"black"}}).png().toBuffer();
  const moved=await sharp(destination).composite([{input:source,left:12,top:12}]).png().toBuffer();
  const hash=png=>createHash("sha256").update(png).digest("hex");
  const before={source,empty:template?source:empty,destination,heads:[source,empty],tab:empty,controls:source,
    templateState:template?"occupied":undefined};
  const after={...before,source:empty,empty,destination:moved,footprint:false,templateState:template?"empty":undefined};
  const frames=[before,{...before},after,{...after},{...after},{...after},{...after},{...after}];
  const args={mode:"transfer",scheme:"keyboard-mouse",context:"cargo",action:"load",gesture:"shift-left",
    heads:[{prefix:"Storage"},{prefix:"Inventory"}],tabHash:hash(empty)};
  let index=0,taps=0,time=0;
  const out=await runShortcut(args,{api:{binding,occupied,stable,transferEvidence},sharp,
    patch:"1234567890abcdef",profiles:{game:"virtual",read:()=>({revision:0})},hash,sourceHash:hash(source),
    labels:png=>[png===source?"Storage":"Inventory"],frame:()=>frames[index++],
    now:()=>time,wait:ms=>{time+=ms},check(){},hover(){},tap(){taps++},park(){}});
  assert.equal(out.ok,false);
  assert.equal(out.reason,"source_not_empty");
  assert.equal(taps,1);
  const comparisons=events.filter(e=>e.type==="transfer");
  assert.equal(comparisons.length,6);
  assert.equal(events.filter(e=>e.type==="pinned"&&e.ok).length,template?0:6);
  for(const [i,event] of comparisons.entries()){
    assert.equal(event.type,"transfer");
    assert.equal(event.before,before);
    assert.equal(event.after,frames[i+2]);
    assert.equal(event.template,template);
    assert.equal(event.proof.ok,true);
    assert.equal(event.proof.diagnostics.diffPpm,0);
  }
});
