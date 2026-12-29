import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import {hashRegion} from "./inventory-scan.mjs";
import {checkSpace,routeSpace,spaceSchema,validateSpace} from "./inventory-space.mjs";

const destination={x:2,y:4,width:84,height:64};
const grid={x:3,y:5,pitch:20.5,columns:4,rows:3};
const blue={tab:"blue",grid,empty:[1,12]};
const tabs=[{id:"blue"},{id:"red"}];
const schema=spaceSchema(z);
const pair={width:2,height:1},square={width:2,height:2};
function frame(){
  return {width:90,height:70,data:Buffer.alloc(90*70*4,Buffer.from([16,32,8,255]))};
}
function paint(f,ids,tone=128,corner=false){
  for(const id of ids){
    const r=hashRegion(grid,1+(id-1)%4,1+Math.floor((id-1)/4));
    for(let i=0;i<(corner?1:r.height);i++){
      const start=4*((r.y+i)*f.width+r.x);
      f.data.fill(Buffer.from([tone,32,8,255]),start,start+(corner?4:4*r.width));
    }
  }
}
const check=(f,size=square,pins=new Map(),spec=blue)=>checkSpace(f,destination,spec,size,pins);

test("space declarations are explicit, bounded and scoped to existing tabs and destination",()=>{
  assert.deepEqual(schema.parse(blue),blue);
  validateSpace([blue,{...blue,tab:"red"}],tabs,destination);
  for(const spec of [{...blue,empty:[1]},{...blue,empty:[0,1]},{...blue,tab:"constructor"},
    {...blue,grid:{...grid,pitch:1}},{...blue,unknown:true},{...blue,grid:{...grid,empty:null}}])
    assert.equal(schema.safeParse(spec).success,false);
  for(const list of [[blue,blue],[{...blue,tab:"missing"}],[{...blue,empty:[1,1]}],[{...blue,empty:[1,13]}],
      ...[{x:1},{y:3},{x:5},{y:7},{columns:256}].map(change=>[{...blue,grid:{...grid,...change}}])])
    assert.throws(()=>validateSpace(list,tabs,destination),/space/i);
});

test("only contiguous free rectangles count, without wraparound, rotation or stacking",async()=>{
  const f=frame();
  paint(f,[2,3,6,7,8,9,10,11]);
  // 1,4,5,12 are free. Only 1 and 5 are adjacent.
  assert.equal(await check(f,pair),"full");
  assert.equal(await check(f,{width:1,height:2}),"fits");
  assert.equal(await check(f),"full");
  assert.equal(await check(f,{width:5,height:1}),"full");
  paint(f,[2,6],16);
  assert.equal(await check(f),"fits");
});

test("a conflicting reference on the first frame cannot become trusted on a later frame",async()=>{
  const f=frame(),pins=new Map();
  paint(f,[1]);
  assert.equal(await check(f,square,pins),"unknown");
  paint(f,[12]);
  assert.equal(await check(f,square,pins),"unknown");
});

test("a verified transfer may fill a reference, but losing every witness never recalibrates",async()=>{
  const f=frame(),pins=new Map();
  assert.equal(await check(f,square,pins),"fits");
  paint(f,[1,2,5,6]);
  assert.equal(await check(f,square,pins),"fits");
  paint(f,[12]);
  assert.equal(await check(f,square,pins),"unknown");
  paint(f,[1,12],16);
  assert.equal(await check(f,square,pins),"unknown");
  assert.equal(await check(f,square,pins,{...blue,tab:"red"}),"fits");
});

test("one changed pixel in an otherwise vacant corner prevents a positive result",async()=>{
  const f=frame();
  paint(f,[3,4,7,8,9,10,11]);
  assert.equal(await check(f),"fits");
  paint(f,[6],220,true);
  assert.equal(await check(f),"unknown");
  paint(f,[6]);
  assert.equal(await check(f),"full");
});

test("no support for stale dimensions, changed grid or malformed footprints",async()=>{
  const f=frame(),pins=new Map();
  assert.equal(await check(f,square,pins),"fits");
  assert.equal(await check(f,square,pins,{...blue,grid:{...grid,x:4}}),"unknown");
  await assert.rejects(check({...f,width:78}),/frame/i);
  for(const size of [{width:0,height:1},{width:1.5,height:1},{width:1,height:NaN}])
    await assert.rejects(check(f,size),/footprint/i);
});

const primary={...blue,fallback:"red"},red={...blue,tab:"red"};
const configured=tabs.map(t=>({...t,strip:"strip-"+t.id}));
const [first,second]=configured;
const observed=(tab,f=frame())=>({strip:tab.strip,frame:f});
function blocked(){
  const f=frame();
  paint(f,[2,3,6,7,8,9,10,11]);
  return f;
}
const route=(source,options={})=>routeSpace({
  space:[primary,red],tabs:configured,destination,tab:first,now:observed(first,source),
  footprint:square,references:new Map(),select:()=>assert.fail("Unexpected tab change"),...options
});

test("fallback requires one explicitly configured destination with its own space checks",()=>{
  assert.deepEqual(schema.parse(primary),primary);
  validateSpace([primary,red],tabs,destination);
  for(const fallback of ["constructor","",true,["red"]])
    assert.equal(schema.safeParse({...blue,fallback}).success,false);
  const green={...blue,tab:"green"};
  for(const specs of [[primary],[{...blue,fallback:"blue"}],[primary,{...red,fallback:"blue"}],
    [primary,{...red,fallback:"green"},green]])
    assert.throws(()=>validateSpace(specs,[...tabs,{id:"green"}],destination),/fallback/i);
});

test("no change of tab on a fit, an unknown result or a full grid without a fallback",async()=>{
  const free=frame(),conflict=frame(),full=blocked();
  paint(conflict,[1]);
  for(const [f,room,options] of [[free,"fits"],[conflict,"unknown"],
    [conflict,"unknown",{footprint:{width:5,height:1}}],[full,"full",{space:[blue,red]}]]){
    const result=await route(f,options);
    assert.equal(result.room,room);
    assert.equal(result.tab,first);
    assert.equal(result.now.frame,f);
  }
});

test("a full grid routes once and verifies available space on the selected tab",async()=>{
  const conflict=frame();
  paint(conflict,[1]);
  for(const [f,room] of [[frame(),"fits"],[blocked(),"full"],[conflict,"unknown"]]){
    const references=new Map(),fresh=observed(second,f),visits=[];
    const result=await route(blocked(),{references,select:async t=>{visits.push(t);return fresh}});
    assert.deepEqual(visits,[second]);
    assert.equal(result.tab,second);
    assert.equal(result.now,fresh);
    assert.equal(result.room,room);
    assert.deepEqual([...references.keys()],["blue","red"]);
  }
});

test("a fallback retains its own witnesses across moves, even after losing them",async()=>{
  const references=new Map();
  for(const [ids,room] of [[[],"fits"],[[1,12],"unknown"],[[],"unknown"]]){
    const f=frame();
    paint(f,ids);
    const result=await route(blocked(),{references,select:async t=>observed(t,f)});
    assert.equal(result.room,room);
  }
});

test("routing rejects unconfirmed tabs and invalid frames before accepting a new destination",async()=>{
  const f=blocked();
  await assert.rejects(route(f,{now:observed(second,f)}),/tab/i);
  await assert.rejects(route(f,{tabs:[first,tabs[1]]}),/tab/i);
  await assert.rejects(route(f,{tabs:[first,{...second,strip:first.strip}]}),/tab/i);
  await assert.rejects(route(f,{space:[primary]}),/fallback/i);
  const alias=observed(second,{...f,data:f.data.subarray(0)});
  for(const fresh of [undefined,observed(first),observed(second,f),alias,observed(second,{...frame(),width:89})])
    await assert.rejects(route(f,{select:async()=>fresh}),/tab|frame/i);
  await assert.rejects(route(f,{select:async()=>{throw Error("Focus lost")}}),/Focus lost/);
});
