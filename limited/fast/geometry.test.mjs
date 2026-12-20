import assert from "node:assert/strict";
import test from "node:test";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {syntheticBuild,syntheticListings} from "../fixtures/synthetic-listings.mjs";
import {adaptMarket,anchorTransform,marketProjection,supportsMarket} from "./geometry.mjs";
import {watch} from "./observe.mjs";
import {scan} from "./scan.mjs";

const root=new URL("../out-fast/server.mjs",import.meta.url);
const ready=existsSync(new URL("./node_modules/sharp/package.json",root));
const word=(text,x,y,width=76,height=20)=>({text,bbox:{x:x-width/2,y:y-height/2,width,height}});
const labels=(x=0,y=0)=>[word("Рынок",445+x,96+y),word("Показано",1670+x,91+y,68,12),
  word("результатов:",1753+x,93+y,88,12),word("3",1807+x,91+y,8,12)];

test("generic landmarks learn scale and offset, reject stale or degenerate fits",()=>{
  const win={width:1600,height:900};
  const pairs=[{ref:{x:10,y:15},seen:{x:120,y:80}},{ref:{x:60,y:95},seen:{x:220,y:240}}];
  const f=anchorTransform(win,pairs);
  assert.equal(f.scale,2);
  assert.deepEqual(f.region({x:20,y:60,width:50,height:25}),{x:140,y:170,width:100,height:50});
  assert.deepEqual(f.inverse({x:140,y:170}),{x:20,y:60});
  assert.throws(()=>f.point({x:750,y:60}),/outside/);
  assert.throws(()=>f.region({x:0,y:0,width:20,height:500}),/outside/);
  assert.throws(()=>anchorTransform(win,[pairs[0],pairs[0]]),/Distinct/);
  assert.throws(()=>anchorTransform(win,pairs,{scale:1}),/Conflicting/);
  assert.throws(()=>anchorTransform(win,[...pairs,{ref:{x:40,y:25},seen:{x:40,y:220}}]),/Conflicting/);
});

test("market is height-scaled with separate left panel and centre of remaining space",()=>{
  assert.ok(supportsMarket(3440,1440));
  assert.ok(supportsMarket(1920,1080));
  assert.ok(supportsMarket(3840,2160));
  for(const [w,h] of [[480,270],[1440,1920],[1920,1200],[5120,1440],[NaN,1080]])
    assert.ok(!supportsMarket(w,h));
  const normal=marketProjection(1920,1080,labels());
  assert.deepEqual(normal.region,{x:978,y:86,width:870,height:968});
  const moved=marketProjection(1920,1080,labels(12,8));
  assert.equal(moved.region.x,987);
  assert.equal(moved.region.y,92);
  assert.ok(moved.results);
  assert.equal(marketProjection(1920,1080,labels().slice(1)),null);
  assert.equal(marketProjection(1920,1080,[...labels(),labels()[0]]),null);
  assert.equal(marketProjection(1920,1080,labels(100,0)),null);
  assert.ok(!marketProjection(1920,1080,[labels()[0],...labels(120,0).slice(1)]).results);
});

async function flowMock({form=false,badForm=false}={}){
  const sharp=createRequire(root)("sharp");
  const size={width:1920,height:1080};
  const state={projection:marketProjection(1920,1080,labels()),views:[],inputs:[],reads:[],size};
  const invoke=async(name,arg)=>{
    if(name==="game_fast"&&arg.mode==="hud")return {panels:["market"],projection:state.projection};
    if(name==="game_view"){state.views.push(arg.region);return state.size}
    if(name==="game_input"){state.inputs.push(arg.input);return {}}
    throw Error("Unexpected "+name);
  };
  const io={sharp,...size,read:async area=>{
    state.reads.push(area);
    return sharp({create:{width:area.width,height:area.height,channels:3,background:"black"}}).png().toBuffer();
  },ocr:async()=>{
    if(state.reads.length===1)return [word("Фильтр по типу",268,75,450)];
    return [word(badForm?"Другое":"Искать",573,87,183)];
  }};
  const call=await adaptMarket(invoke,io,{form});
  const hud=()=>call("game_fast",{mode:"hud"});
  const view=(x,y)=>call("game_view",{region:{x:x-20,y:y-16,width:40,height:32}});
  const input=(action,x,y)=>call("game_input",{input:{action,x,y}});
  return {state,call,hud,view,input};
}

test("only verified search actions and listing scroll are mapped to native pixels",{skip:!ready},async()=>{
  const {state,view,hud,input,call}=await flowMock({form:true});
  assert.equal(state.reads.length,2);
  await hud();
  assert.deepEqual(await view(425,1104),{width:3440,height:1440});
  await input("mouse-left",425,1104);
  assert.deepEqual(state.inputs[0],{action:"mouse-left",x:319,y:828});
  assert.deepEqual(state.views[0],{x:304,y:816,width:30,height:24});
  await assert.rejects(input("mouse-left",425,1104),/Unverified/);
  await assert.rejects(call("filter_words",{x:900,y:10,width:100,height:60}),/Outside/);
  await hud();
  await view(2475,817);
  await assert.rejects(input("mouse-left",2475,817),/Unverified/);
  await view(2475,817);
  await input("wheel",2475,817);
  assert.deepEqual(state.inputs[1],{action:"wheel",x:1526,y:613});
  assert.equal(state.inputs.length,2);
});

test("abort on changed anchor, occluded form, unauthorized region or resized window",{skip:!ready},async()=>{
  await assert.rejects(flowMock({form:true,badForm:true}),/anchors/);
  const {state,hud,view}=await flowMock();
  await hud();
  await assert.rejects(view(425,1104),/Unverified/);
  await assert.rejects(view(2500,817),/Unverified/);
  state.size={width:1921,height:1080};
  await assert.rejects(view(2475,817),/resized/);
  state.projection=marketProjection(1920,1080,labels(12,0));
  await assert.rejects(hud(),/heading changed/);
  assert.equal(state.inputs.length,0);
});

test("dynamic market reads normalize card pixels and validate current anchors twice",{
  skip:!ready||process.platform!=="win32"},async()=>{
  const req=createRequire(root),sharp=req("sharp");
  const {win32LimitedOcr}=req("./desktop-touch-engine.win32-x64-msvc.node");
  const strip=await syntheticListings(sharp);
  const header=await sharp({create:{width:2560,height:184,channels:3,background:"black"}}).png().toBuffer();
  const areas=[];
  let headings=0;
  const io={width:2560,height:1440,sharp,
    read:async region=>{areas.push(region);return region.width===2560?header:strip},
    ocr:async png=>(await sharp(png).metadata()).width===2560?labels():
      JSON.parse(await win32LimitedOcr(png,"ru-RU")).words};
  const result=await watch({mode:"market"},io);
  assert.equal(result.state,"ready");
  assert.equal(result.shown,3);
  assert.deepEqual(result.items.map(x=>x.gold),[1100,2200,3300]);
  assert.deepEqual(areas[1],{x:1304,y:115,width:1160,height:1290});
  const changed=await watch({mode:"market"},{...io,ocr:async png=>
    (await sharp(png).metadata()).width===2560?labels(++headings===1?0:12):io.ocr(png)});
  assert.equal(changed.state,"wrong-panel");
  assert.ok(!changed.items);
});

test("resampled workflow asks for per-card review, preserving the original cache for verification",{
  skip:!ready},async()=>{
  const sharp=createRequire(root)("sharp");
  const header=await sharp({create:{width:1920,height:138,channels:3,background:"black"}}).png().toBuffer();
  const page=await sharp(await syntheticListings(sharp)).resize(870,968,{fit:"fill"}).png().toBuffer();
  let observed;
  const io={sharp,width:1920,height:1080,scope:"geometry-test",store:new Map(),
    read:async region=>region.width===1920?header:page,
    onMarketFrame:png=>{observed=png},
    ocr:async png=>{
      const {width}=await sharp(png).metadata();
      if(width===2560)return labels();
      const s=width/1160;
      return [
        [41,"Тестовый лот"],[64,"Жемчужное кольцо"],[104,"Уровень предмета: 70"],
        [128,"Требуется: Уровень: 40"],[162,"6 % повышение скорости сотворения чар"],
        [220,"25% увеличение урона от молнии"],[267,"12% повышение скорости сотворения чар"],
        [349,"-В/О 4 EXALTED"],[117,"4Х",890],[162,"2200",1030]
      ].map(([y,text,x=250])=>word(text,(x+30)*s,y*s,60*s,10*s));
    }};
  const build=syntheticBuild();
  const result=await scan({build,detail:true},io);
  assert.equal(result.state,"ready");
  assert.deepEqual(result.items[0].issues,["scaled-preview"]);
  const {width,height}=await sharp(observed).metadata();
  assert.deepEqual([width,height],[1160,1290]);
  const recheck=await scan({build,detail:true,refresh:true},io);
  assert.deepEqual(recheck.items[0].issues,[]);
  assert.equal(recheck.best.ex,4);
  const direct=await scan({build,detail:true},{...io,onMarketFrame:undefined});
  assert.ok(direct.cached);
  assert.deepEqual(direct.items[0].issues,[]);
});
