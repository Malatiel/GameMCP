import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {syntheticListings} from "../fixtures/synthetic-listings.mjs";
import {rankUpgrades} from "./rank.mjs";
import {readCards} from "./cards.mjs";
import {reviewMarket,sameListing} from "./market-review.mjs";
import {scan} from "./scan.mjs";
import {runFlow} from "../flow.mjs";
import {analyzeDecision} from "./decision.mjs";
// Synthetic offers. The gold cap rules out the otherwise affordable pair 3 + 4.
const build={level:80,dps:10000,ex:6,gold:8500,gemLevel:18,lightShare:1,
  lightFactor:500,coldFactor:300,castFactor:200,critChance:20,critBonus:150,
  str:50,dex:60,int:180,minStr:20,minDex:30,minInt:120,fireRes:50,coldRes:60,lightRes:75,
  slots:{left:{light:10,all:10,lightRes:20},right:{light:45,cast:30,int:20},
    amulet:{choir:true,dex:10,lightRes:50},
    staff:{int:10,crit:40,cast:20,extraLight:50,spellLevel:2,more:40,spell:20}},
  chaos:5,alch:10};
const reference=[
  [30,2,2000,18,15,0,12,0],[35,2,3000,16,20,10,0,0],[40,2,3500,20,15,12,0,0],
  [55,4,5500,36,50,20,0,0],[60,4,4000,22,25,30,0,0],[70,6,5000,34,45,20,0,0]
];
const columns=["level","ex","gold","cast","light","str","all","int"];
const rows=reference.map((numbers,i)=>({id:String(i+1),name:"ring"+(i+1),slot:"ring",sellerKey:"s"+i,
  issues:[],...Object.fromEntries(columns.map((k,j)=>[k,numbers[j]]))}));
const rank=items=>rankUpgrades(build,items);
// Four overlapping pages with one omitted strength roll and one truncated speed roll.
function observations(){
  return [[1,2,3],[2,3,4],[3,4,5],[4,5,6]].map((ids,p)=>({page:p+1,png:Buffer.from([p]),
    items:ids.map((n,i)=>({...rows[n-1],top:i*380,bottom:i*380+360,
      ...(p===1&&n===3?{str:0}:{}),...(p===2&&n===4?{cast:6}:{})}))}));
}
const reads = extra=>({
  reread:async(png,item,options)=>({...rows[+item.id-1],top:item.top,bottom:item.bottom,...extra?.(item,png,options)}),
  preview:async(png,item)=>Buffer.from([+item.id,png[0]])
});
test("the upgrade choice across 403 scenarios changes at cast 32 regardless of strength",async()=>{
  const options=[{id:"3",range:{field:"str",min:0,max:12}},{id:"4",range:{field:"cast",min:6,max:36}}];
  const result=await analyzeDecision({options},([strength,speed])=>{
    const {best,compared}=rank(rows.map(row=>row.id==="3"?{...row,...strength.values}:
      row.id==="4"?{...row,...speed.values}:row));
    assert.equal(compared,20);
    assert.deepEqual(best.ids,[speed.values.cast>=32?"4":"6"]);
    return best.ids[0];
  });
  assert.equal(result.scenarios,403);
  assert.deepEqual(result.review,[{id:"4",fields:["cast"],contexts:13,changes:13,thresholds:[32]}]);
  assert.deepEqual(result.possible,["4","6"]);
});
test("recovering omitted cast speed and strength restores both listings and all 20 alternatives",async()=>{
  const pages=observations(),before=rank(pages.flatMap(p=>p.items));
  assert.deepEqual([before.best.ids,before.compared,before.best.gainPct],[["6"],11,25.19]);
  const seen=[];
  const r=await reviewMarket(pages,rank,reads(item=>{seen.push(item.id)}));
  assert.deepEqual(r.visual.prioritized,["4"]);
  assert.equal(seen[0],"4");
  assert.ok(seen.includes("3"));
  assert.deepEqual([r.ranking.best.ids,r.ranking.compared,r.ranking.best.dps,r.ranking.best.gainPct],[["4"],20,12744,27.44]);
  assert.deepEqual(r.visual.unresolved,[]);
  assert.deepEqual(r.visual.cards.map(c=>c.id).sort(),["3","4","6"]);
  assert.deepEqual(r.visual.cards.map(c=>c.index),[1,2,3]);
  for(const c of r.visual.cards)assert.equal(r.images[c.index-1][0],+c.id);
  assert.ok(r.visual.cards.find(x=>x.id==="4").reasons.includes("finalist"));
  assert.ok(!JSON.stringify(r.visual).includes("sellerKey"));
  assert.equal(pages[2].items[1].cast,6);
});
test("a change in listing terms or seller cannot be voted away, even if the price looks better",async()=>{
  for(const change of [{gold:99},{ex:1},{ex:0,chaos:2},{sellerKey:"other"},{level:50},{slot:"amulet"}]){
    const pages=observations();
    Object.assign(pages[2].items[1],change);
    const r=await reviewMarket(pages,rank,reads());
    assert.ok(r.visual.unresolved.includes("4"),JSON.stringify(change));
    assert.ok(!r.items.some(i=>i.id==="4"));
    assert.equal(r.visual.prioritized,undefined);
  }
});
test("ambiguous readings require vision, missing proof and aborts do not silently succeed",async()=>{
  const io=reads(item=>item.id==="4"?{cast:46}:{});
  const r=await reviewMarket(observations(),rank,io);
  assert.ok(r.visual.unresolved.includes("4"));
  assert.equal(r.ranking.best.ids[0],"6");
  assert.ok(r.visual.cards.find(c=>c.id==="4").fields.includes("cast"));
  const absent=await reviewMarket(observations(),rank,{...io,preview:async()=>null});
  assert.equal(absent.images.length,0);
  assert.ok(absent.visual.missing.includes("4"));
  await assert.rejects(reviewMarket(observations(),rank,{...io,check(){throw Error("Focus lost")}}),/Focus lost/);
});
test("review is bounded and checks earlier-page finalists even with no OCR warning",async()=>{
  const pages=[{page:1,png:Buffer.from([1]),items:[rows[3]]},{page:2,png:Buffer.from([2]),items:[rows[5],rows[0]]}];
  const r=await reviewMarket(pages,rank,reads());
  assert.equal(r.visual.cards[0].page,1);
  assert.deepEqual(r.visual.cards.map(c=>c.id),["4","6"]);
  assert.equal(r.visual.retries,2);
  const items=Array.from({length:35},(_,i)=>({...rows[0],id:"i"+i,issues:["cast"]}));
  const lots=await reviewMarket([{page:1,items,png:Buffer.from([0])}],rank,{...reads(),reread:async()=>null});
  assert.ok(lots.images.length<=8&&lots.visual.retries<=16);
  assert.ok(lots.visual.missing.length>=27);
});

test("workflow refuses incomplete coverage, price drift and missing evidence instead of confirming the runner-up",async()=>{
  async function run({change=false,shown=6,bad=false}={}){
    const pages=observations();
    if(bad)pages[2].items[1].gold++;
    let n=0,refreshed=false;
    const invoke=async(name,a)=>{
      if(name==="game_rank")return rankUpgrades(a.build,a.items);
      if(name==="game_input"){assert.ok(["hover","wheel"].includes(a.input.action));return {}}
      if(name==="game_view")return {width:3440,height:1440};
      if(a.mode==="hud")return {panels:["market"]};
      assert.equal(a.mode,"scan");
      if(a.refresh)refreshed=true;
      const frame=a.refresh?pages[3]:pages[n++];
      const items=frame.items.map(i=>change&&a.refresh&&i.id==="4"?{...i,ex:3}:i);
      return {state:"ready",frame:frame.png,items,count:items.length,shown,hash:String(n)};
    };
    const r=await runFlow({mode:"market",filter:"visible",build,pages:4},invoke,
      {sameListing,review:(pages,rank)=>reviewMarket(pages,rank,reads())});
    assert.ok(refreshed);assert.equal(r.unique,6);
    return r;
  }
  const r=await run();
  assert.equal(r.state,"complete");
  assert.deepEqual(r.best.ids,["4"]);
  assert.deepEqual(r.verified,["4"]);
  assert.equal(r.images.length,3);
  assert.equal(r.visual.cards[0].page,4);
  assert.equal(r.metrics.inputs,4);
  const stale=await run({change:true});
  assert.equal(stale.state,"review");assert.equal(stale.best,null);
  assert.deepEqual(stale.visual.stale,["4"]);
  const partial=await run({shown:7});
  assert.equal(partial.best,null);assert.equal(partial.stop,"page-limit");
  assert.equal(partial.visual.coverage,"partial");
  assert.equal(r.visual.coverage,"all-shown");
  const conflict=await run({bad:true});
  assert.equal(conflict.state,"review");
  assert.equal(conflict.best,null);assert.deepEqual(conflict.provisionalBest.ids,["6"]);
  assert.ok(conflict.visual.cards.find(c=>c.id==="4").blocked);
});

const server=new URL("../out-fast/server.mjs",import.meta.url);
const windows=process.platform==="win32"&&existsSync(server);
function nativeOcr(){
  const req=createRequire(server);
  const sharp=req("sharp");
  const {win32LimitedOcr}=req("./desktop-touch-engine.win32-x64-msvc.node");
  return {sharp,ocr:async png=>JSON.parse(await win32LimitedOcr(png,"ru-RU")).words};
}
test("a single-card omission is resolved only by matching independent crop passes",{skip:!windows},async()=>{
  const io=nativeOcr(),png=await syntheticListings(io.sharp);
  // Drop a speed line and a fee from the initial OCR pass at all scales.
  // Rereads use the original pixels. A missing fee must still block that card.
  const items=await readCards(png,{...io,ocr:async image=>{
    const {width}=await io.sharp(image).metadata();
    return (await io.ocr(image)).filter(({bbox})=>{
      const y=(bbox.y+bbox.height/2)*1160/width;
      return Math.abs(y-650)>12&&Math.abs(y-963)>12;
    });
  }},{extended:true});
  const result=await reviewMarket([{page:1,png,items}],rank,io);
  const card=result.visual.cards.find(c=>c.id===items[1].id);
  assert.equal(items[1].cast,6);
  assert.equal(card.confirmedByOcr,true);
  assert.equal(card.values.cast,18);
  assert.equal(card.values.gold,2200);
  assert.equal(result.items.find(i=>i.id===card.id).cast,18);
  assert.ok(result.visual.unresolved.includes(items[2].id));
  const {width,height}=await io.sharp(result.images[card.index-1]).metadata();
  assert.deepEqual([width,height],[805,items[1].bottom-items[1].top]);
});

test("actual Windows OCR, count retry, cached frame, fresh scan and selective proof for a finalist",{skip:!windows},async()=>{
  const {sharp,ocr}=nativeOcr(),market=await syntheticListings(sharp);
  // Only the third ring improves either slot, so a single crop proves both finalists.
  const equipped={...build,slots:{...build.slots,left:{light:26,cast:18},right:{light:28,cast:18}}};
  const header=await sharp({create:{width:3440,height:184,channels:3,background:"black"}}).png().toBuffer();
  const word=(x,text)=>({text,bbox:{x,y:90,width:180,height:16}});
  let countReads=0,pageReads=0;
  const io={sharp,width:3440,height:1440,store:new Map(),scope:"fixture",
    read:async r=>r.width===3440?header:market,
    ocr:async png=>{
      const {width}=await sharp(png).metadata();
      if(width===3440)return [word(415,"Рынок"),word(2090,"Показано результатов: б")];
      if(width===1560){countReads++;return [word(30,"Показано результатов: 3")]}
      if(width===1160&&png.equals(market))pageReads++;
      return ocr(png);
    }};
  const invoke=async(name,a)=>{
    if(name==="game_rank")return rankUpgrades(a.build,a.items);
    assert.equal(name,"game_fast");
    assert.equal(a.mode,"scan");
    let frame;
    const r=await scan({...a,waitMs:0},{...io,onMarketFrame:png=>{frame=png}});
    assert.equal(frame,market);
    return {...r,frame};
  };
  const opts={mode:"scan",detail:true,build:{...equipped,upgrades:true}};
  assert.equal((await invoke("game_fast",opts)).cached,false);
  assert.equal((await invoke("game_fast",opts)).cached,true);
  const r=await runFlow({mode:"market",filter:"visible",pages:1,build:equipped},invoke,
    {sameListing,review:(pages,rank)=>reviewMarket(pages,rank,io)});
  assert.equal(r.state,"complete");
  assert.equal(r.shown,3);
  assert.equal(r.best.gold,3300);
  assert.deepEqual(r.verified,r.best.ids);
  assert.equal(r.metrics.inputs,0);
  assert.equal(r.visual.cards.length,1);
  assert.deepEqual(r.visual.cards[0].reasons,["finalist"]);
  assert.equal(pageReads,2);
  assert.equal(countReads,4);
  const {images,...text}=r;
  assert.equal(images.length,1);
  assert.equal((await sharp(images[0]).metadata()).width,805);
  assert.doesNotMatch(JSON.stringify(text),/Buffer|"frame"/);
});
