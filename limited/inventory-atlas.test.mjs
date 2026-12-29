import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {reviewAtlas} from "./inventory-atlas.mjs";
import {inspectCards} from "./inventory-triage.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const crop=(background,width=84,height=28)=>
  sharp({create:{width,height,channels:3,background}}).png().toBuffer();

test("one numbered sheet uses stable cell order and omits protected cells and siblings",async()=>{
  const hidden=await crop("#ff0000"),visible=await crop("#00ff00");
  const out=await reviewAtlas({
    ids:[9,7,9,10,8,2,61,62],omit:[8],ambiguous:[9,7,8,62],
    crops:new Map([[9,visible],[8,hidden],[7,hidden],[10,await crop("#0000ff")],[61,hidden]]),
    readings:[{id:7,state:"protected",title:"secret"},{id:8,state:"review",title:"private"},
      {id:9,state:"matched",title:"Silk"},{id:10,state:"review",title:"Tea"},
      {id:2,state:"matched"},{id:62,state:"unread",issue:"no_card"}]
  },{sharp});
  assert.deepEqual(out.atlas,[
    {id:9,reason:"geometry",title:"Silk",tile:1},{id:10,reason:"review",title:"Tea",tile:2},
    {id:2,reason:"unrouted"},{id:61,reason:"missing"},{id:62,reason:"no_card",ambiguous:true}
  ]);
  assert.equal(out.images.length,1);
  const {data,info}=await sharp(out.images[0]).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const marks=[0,0],colors=[];
  for(let i=0;i<data.length;i+=3){
    const [r,g,b]=data.subarray(i,i+3);
    if(r===255){assert.equal(g+b,510);marks[Math.floor(i/(3*info.width*info.height/2))]++}
    if(g===255&&!r||b===255&&!r)colors.push(g?"green":"blue");
  }
  assert.deepEqual([...new Set(colors)],["green","blue"]);
  assert.ok(marks[0]>0&&marks[1]>0&&marks[0]!==marks[1]);
});

test("atlas reasons survive missing images without arbitrary diagnostic text or raw readings",async()=>{
  const out=await reviewAtlas({ids:[1,2,3,4],readings:[
    {id:1,state:"unread",issue:"private OCR failure",title:"uncertain word"},
    {id:2,state:"review",title:"a\n\t"+"b".repeat(160),lines:["secret"]},
    {id:3,state:"protected"},{id:4,state:"matched",ambiguousHighlight:true}
  ]});
  assert.deepEqual(out,{atlas:[{id:1,reason:"unread"},
    {id:2,reason:"review",title:"a "+"b".repeat(62)},{id:4,reason:"geometry"}]});
  const hidden=await reviewAtlas({ids:[1,2,3],omit:[1,2],readings:[{id:3,state:"protected"}]});
  assert.deepEqual(hidden,{atlas:[]});
});

test("atlas fits 64 full-size noisy crops within one bounded PNG and checks cancellation",async()=>{
  const bytes=Buffer.alloc(400*72*3);
  let seed=5;
  for(let i=0;i<bytes.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    bytes[i]=seed>>>24;
  }
  const noisy=await sharp(bytes,{raw:{width:400,height:72,channels:3}}).png().toBuffer();
  const ids=Array.from({length:65},(_,i)=>256-i);
  const arg={ids,crops:new Map(ids.map(id=>[id,noisy])),readings:ids.map(id=>({id,state:"review"}))};
  const out=await reviewAtlas(arg,{sharp});
  assert.equal(out.atlas.length,64);
  assert.deepEqual(out.atlas.at(-1),{id:193,tile:64,reason:"review"});
  assert.equal(out.images.length,1);
  assert.ok(out.images[0].length<=2*1024*1024);
  const m=await sharp(out.images[0]).metadata();
  assert.equal(m.format,"png");
  assert.ok(m.width*m.height<=66*448*76);
  await assert.rejects(reviewAtlas(arg,{sharp,check(){throw Error("cancelled")}}),/cancelled/);
});

test("oversized crops cannot expand the sheet or leave a stale tile number",async()=>{
  const out=await reviewAtlas({ids:[1,2],crops:new Map([[1,await crop("red",401)],[2,await crop("blue")]]),
    readings:[{id:1,state:"review"},{id:2,state:"unread",issue:"uncertain"}]},{sharp});
  assert.deepEqual(out.atlas,[{id:1,reason:"review"},{id:2,reason:"uncertain",tile:1}]);
});

test("early noisy cards leave enough memory for the last title in a survey",async()=>{
  const rect=(x,y,width,height)=>({x,y,width,height});
  const initial={width:760,height:240,data:Buffer.alloc(760*240*4)};
  const card={...initial,data:Buffer.from(initial.data)};
  let seed=5;
  for(let y=70;y<220;y++)for(let x=6;x<406;x++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    card.data.writeUInt32LE((0xff000000|(seed>>>8))>>>0,(760*y+x)*4);
  }
  const cells=Array.from({length:32},(_,i)=>({id:i+1,region:rect(93+20*i,33,14,14)}));
  const args={cells,initial,region:rect(90,30,640,20),restRegion:rect(4,3,42,12),
    watch:rect(2,65,420,165),timeoutMs:400,rules:{protect:["Keep"]}};
  let time=0,point=0;
  const io={sharp,live:{width:760,height:240,language:"en-US"},now:()=>time,wait:ms=>{time+=ms},
    check(){},frame:()=>point>=90?card:initial,
    call(name,{input}){if(name==="game_input")point=input.x},
    ocr:async()=>[{text:"Tea",bbox:rect(7,8,36,12)}]};
  const out=await inspectCards({...args,collectAtlas:true},io);
  assert.equal(out.state,"read");
  assert.equal(out.headerCrops.size,32);
  assert.equal((await sharp(out.headerCrops.get(1)).metadata()).width,200);
  assert.ok([...out.headerCrops.values()].reduce((sum,png)=>sum+png.length,0)<=2*1024*1024);
});

test("triage builds an atlas from the same observations and reports a missed card separately",async()=>{
  const rect=(x,y,width,height)=>({x,y,width,height});
  const initial={width:160,height:100,data:Buffer.alloc(160*100*4)};
  const card={...initial,data:Buffer.from(initial.data)};
  for(let y=25;y<90;y++){
    const start=(160*y+6)*4;
    card.data.fill(70,start,start+66*4);
    if(y>=39&&y<53)for(let x=11;x<60;x+=6)card.data.fill(230,start+4*x,start+4*(x+3));
  }
  const cells=[{id:1,region:rect(93,33,14,14)},{id:2,region:rect(113,33,14,14)}];
  const args={cells,initial,region:rect(90,30,40,20),restRegion:rect(4,3,42,12),
    watch:rect(2,20,78,78),timeoutMs:400,rules:{protect:["Keep"],classify:[{category:"food",phrases:["Tea"]}]}};
  let time=0,point=0;
  const io={sharp,live:{width:160,height:100,language:"en-US"},now:()=>time,wait:ms=>{time+=ms},
    check(){},frame:()=>point===100?card:initial,
    call(name,{input}){if(name==="game_input")point=input.x},
    ocr:async()=>[{text:"Tea",bbox:rect(7,8,36,12)}]};
  const prior=await inspectCards({...args,collectTitles:true},io);
  const out=await inspectCards({...args,collectAtlas:true},io);
  assert.equal(out.state,"read");
  assert.deepEqual(out.metrics,prior.metrics);
  assert.equal(out.metrics.hovers,4);
  const legacy=await sharp(prior.headerCrops.get(1)).metadata();
  const trimmed=await sharp(out.headerCrops.get(1)).metadata();
  assert.ok(trimmed.height<legacy.height&&trimmed.height>=14);
  const report=await reviewAtlas({ids:[1,2],ambiguous:[1],readings:out.readings,crops:out.headerCrops},io);
  assert.deepEqual(report.atlas,[{id:1,reason:"geometry",title:"Tea",tile:1},{id:2,reason:"no_card"}]);
});
