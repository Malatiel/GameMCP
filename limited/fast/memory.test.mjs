import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync,readFileSync} from "node:fs";
import {events,memory,scan} from "./api.mjs";
import {rememberCards} from "./memory.mjs";
const root=new URL("../out-fast/server.mjs",import.meta.url);
import {syntheticListings,syntheticBuild} from "../fixtures/synthetic-listings.mjs";
const demo=["before.png","after.png"].map(file=>new URL("../fixtures/desktop-meter/"+file,import.meta.url));
const onWindows=process.platform==="win32"&&existsSync(root);
const region={x:156,y:14,width:560,height:378};
function host(frames) {
  const req=createRequire(root),sharp=req("sharp");
  const {win32LimitedOcr}=req("./desktop-touch-engine.win32-x64-msvc.node");
  const counts={reads:0,ocr:0};
  return {sharp,counts,scope:"demo:11:12:34",version:"v1",store:new Map(),width:1200,height:800,
    read:async rect=>{
      assert.deepEqual(rect,region);
      return frames[Math.min(counts.reads++,frames.length-1)];
    },
    ocr:async(buf,lang="ru-RU")=>{
      counts.ocr++;
      return JSON.parse(await win32LimitedOcr(buf,lang)).words;
    }
  };
}
const demoTest={skip:!onWindows||!demo.every(f=>existsSync(f))};
const files=()=>demo.map(f=>readFileSync(f));
test("exact frames skip OCR, changed tabs return a delta, scoped to version and window",demoTest,async()=>{
  const [a,b]=files(),io=host([a,a,b,b,b,b,b]);
  const first=await memory({region},io);
  const old=first.elements.find(e=>e.label==="Поиск");
  assert.ok(old.x>region.x&&old.y>region.y&&old.value==="selected");
  const same=await memory({region,after:first.hash},io);
  assert.equal(same.state,"unchanged");
  assert.ok(same.cached);
  assert.equal(io.counts.ocr,1);
  const next=await memory({region,after:first.hash},io);
  assert.equal(next.state,"delta");
  assert.equal(next.changed.find(e=>e.value==="selected").label,"Мои лоты");
  assert.ok(next.changed.some(e=>e.id===old.id&&!e.value&&e.known));
  assert.ok(next.removed.includes(first.elements.find(e=>e.kind==="field").id));
  const copy=await memory({region},io);
  assert.ok(copy.cached&&copy.elements.every(e=>e.kind!=="field"));
  assert.equal(io.counts.ocr,2);
  for(const other of [{version:"v2"},{scope:"demo:11:13:34"},{width:1210}]) {
    const current=await memory({region,after:next.hash},{...io,...other});
    assert.ok(!current.cached&&current.state==="layout");
    assert.ok(current.elements.every(e=>!e.known));
  }
  assert.equal(io.counts.ocr,5);
});
test("event reports selected tab using only the triggering frame, no OCR for intermediate polls",demoTest,async()=>{
  const [a,b]=files(),io=host([a,a,b,b,a]);
  const start=await events({region,detail:true},io);
  assert.equal(start.layout.elements.find(e=>e.value==="selected").label,"Поиск");
  const result=await events({region,after:start.hash,detail:true,intervalMs:60,waitMs:1500},io);
  assert.equal(result.state,"changed");
  assert.equal(result.layout.elements.find(e=>e.value==="selected").label,"Мои лоты");
  assert.deepEqual(io.counts,{reads:4,ocr:2});
  assert.equal(result.ocrCalls,1);
});
test("event reuses matching words and masks the hidden field",demoTest,async()=>{
  const io=host(files());
  const ignore=[{x:region.x+20,y:region.y+140,width:350,height:50}];
  const r=await events({region,ignore,detail:true,text:"Поиск",stableFrames:1,waitMs:0},io);
  assert.equal(r.state,"matched");
  assert.equal(io.counts.ocr,1);
  assert.ok(!r.layout.elements.some(e=>e.kind==="field"||e.kind==="button"));
});
test("memory is bounded, does not cache questionable cards or save superseded reads",async()=>{
  const store=new Map(),sample=Buffer.from("page1");
  const io={scope:"a",store};
  const parse=()=>[{issues:[]}];
  const review=()=>[{issues:["gold"]}];
  assert.ok(!(await rememberCards(sample,io,review)).cached);
  assert.ok(!(await rememberCards(sample,io,parse)).cached);
  assert.ok((await rememberCards(sample,io,parse)).cached);
  assert.ok(!(await rememberCards(Buffer.from("page2"),io,parse)).cached);
  await assert.rejects(rememberCards(sample,{...io,check(){throw Error("superseded")}},parse),/superseded/);
  assert.ok((await rememberCards(Buffer.from("page2"),io,parse)).cached);
  for(let n=0;n<40;n++)await rememberCards(sample,{store,scope:String(n)},parse);
  assert.ok(store.size<=24);
  assert.ok(!(await rememberCards(sample,io,parse)).cached);
});
test("duplicate labels are not anchors and empty results drop earlier controls",async()=>{
  const io={store:new Map(),scope:"a",width:300,height:180,
    read:async()=>Buffer.from("frame"),sharp:()=>({metadata:async()=>({width:300,height:180}),
      removeAlpha(){return this},greyscale(){return this},raw(){return this},toBuffer:async()=>Buffer.alloc(300*180)}),
    ocr:async()=>[12,98].map(y=>({text:"Купить",bbox:{x:18,y,width:60,height:14}}))};
  const result=await memory({},io);
  assert.equal(result.elements.length,2);
  assert.ok(result.elements.every(e=>e.ambiguous&&!e.id));
  const clear=await memory({after:result.hash},{...io,read:async()=>Buffer.from("next"),ocr:async()=>[]});
  assert.equal(clear.state,"layout");
  assert.deepEqual(clear.elements,[]);
});
test("re-price a cached page for a new budget, re-check the panel and reject bad builds",{
  skip:!onWindows
},async()=>{
  const io=host([]),page=await syntheticListings(io.sharp);
  const header=await io.sharp({create:{width:3440,height:184,channels:3,background:"black"}}).png().toBuffer();
  const ocr=io.ocr;
  let active=true,headers=0;
  Object.assign(io,{width:3440,height:1440,read:async r=>r.width===3440?header:page,
    ocr:async png=>{
      if((await io.sharp(png).metadata()).width!==3440)return ocr(png);
      headers++;
      return active?[{text:"Рынок",bbox:{x:162,y:40}}]:[];
    }});
  await assert.rejects(scan({},io),/baseline/);
  assert.equal(headers,0);
  const build={...syntheticBuild(),upgrades:false,ex:10,gold:5500};
  const first=await scan({build},io);
  assert.deepEqual([first.best.slots.left.row,first.best.slots.right.row,first.best.dps],[2,3,1437.16]);
  assert.ok(!first.cached&&!first.items);
  const repeat=await scan({build:{...build,gold:5499},detail:true},io);
  assert.ok(repeat.cached&&repeat.items.length===3);
  assert.equal(repeat.best.gold,4400);
  assert.equal(io.counts.ocr,2);
  assert.equal(headers,4);
  active=false;
  const closed=await scan({build},io);
  assert.equal(closed.state,"wrong-panel");
  assert.ok(!closed.best);
});
