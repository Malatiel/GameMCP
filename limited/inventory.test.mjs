import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {z} from "./.work/source/node_modules/zod/index.js";
import {inventorySchema,inventorySession,planCells} from "./inventory.mjs";
import {openMemoryStore} from "./memory-store.mjs";

const pixel=z.number().int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const {request,stored}=inventorySchema(z,crop,true,["ctrl-left","shift-left"]);
const readOnly=inventorySchema(z,crop,false).request;
const rect=(x,y,width,height)=>({x,y,width,height});
const layout={name:"backpack",binding:{context:"bag",action:"transfer"},
  grid:{x:80,y:40,columns:3,rows:2,pitch:20},
  heads:[{region:rect(0,0,50,14),prefix:"Storage"},{region:rect(80,0,50,14),prefix:"Inventory"}],
  controls:rect(80,20,50,14),tab:rect(0,20,64,14),destination:rect(0,40,64,56)};
const tabs=[{id:"blue",x:12,y:26},{id:"red",x:48,y:26}];
const labels=[{category:"food",cells:[1]},{category:"ore",cells:[2]},{category:"quest",cells:[4]}];
const routes=[{category:"food",tab:"red"},{category:"ore",tab:"blue"}];
const policy={routes,keep:["quest"]};
const inspect={mode:"inspect",name:"backpack",empty:6};
const initial={mode:"inspect",layout,empty:6};
const day=86400000;

test("exact lessons group moves by tab, leaving protected, skipped and uncertain cells alone",()=>{
  const cells=[
    {id:1,occupied:true,hash:"x",icon:"a"},{id:2,occupied:true,hash:"y",icon:"a",category:"ore"},
    {id:3,occupied:false},{id:4,occupied:true,hash:"z",icon:"c",category:"quest"},
    {id:5,occupied:true,hash:"w",icon:"a",hint:"ore"},{id:6,occupied:true,hash:"x",icon:"a"}
  ];
  assert.deepEqual(planCells(cells,{...policy,labels:[{category:"food",cells:[1,6]}]},tabs),{
    moves:[{id:2,tab:"blue",category:"ore"},{id:1,tab:"red",category:"food"},{id:6,tab:"red",category:"food"}],
    held:[4],review:[5],lessons:[{hash:"x",icon:"a",category:"food"}]
  });
  assert.deepEqual(planCells(cells,{...policy,skip:[2]},tabs).held,[2,4]);
  for(const args of [
    {skip:[3]},{skip:[2,2]},{skip:[1],labels},{keep:["ore"]},{routes:[...routes,routes[0]]},
    {routes:[{category:"ore",tab:"missing"}]},{labels:[{category:"ore",cells:[4]}]},
    {labels:[labels[0],labels[0]]},{labels:[labels[0],{category:"ore",cells:[6]}]}
  ])assert.throws(()=>planCells(cells,{...policy,...args},tabs),/Invalid|Conflicting/);
});

test("multi-slot footprints stay within the grid and cannot cover protected items",()=>{
  const cells=Array.from({length:6},(_,i)=>({id:i+1,row:1+Math.floor(i/3),col:i%3+1,hash:"x"+i,
    category:i===2?"quest":"ore",occupied:i<3}));
  const block={cell:1,width:2,height:1};
  const p=planCells(cells,{...policy,footprints:[block]},tabs);
  assert.deepEqual(p.moves,[{id:1,category:"ore",tab:"blue",slots:[1,2]}]);
  assert.deepEqual(p.held,[3]);
  for(const a of [[block,block],[{...block,width:3}],[{...block,height:3}]])
    assert.throws(()=>planCells(cells,{...policy,footprints:a},tabs),/footprint/);
});

const hash=b=>createHash("sha256").update(b).digest("hex");
const cell=id=>rect(83+20*((id-1)%3),43+20*Math.floor((id-1)/3),14,14);
function clip({width,data},r){
  const result=Buffer.alloc(r.width*r.height*4);
  for(let i=0;i<r.height;i++){
    const start=4*((i+r.y)*width+r.x);
    data.copy(result,4*i*r.width,start,start+4*r.width);
  }
  return result;
}

// Only the wall clock, window, OCR and host tools are simulated. The scan,
// schemas, planning, validation, persistence and revision checks are real.
function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),"gamemcp-inventory-")),game="a".repeat(64),stores=[];
  t.after(()=>{
    for(const store of stores)store.close();
    for(const file of readdirSync(directory))unlinkSync(join(directory,file));
    rmdirSync(directory);
  });
  let time=1800000000000,view;
  const clock=()=>time,advance=ms=>{time+=ms};
  const live={width:160,height:100,scope:"window",patch:"v1",language:"en-US",scheme:"keyboard-mouse"};
  const data=Buffer.alloc(live.width*live.height*4,Buffer.from([0,0,0,255]));
  function paint(r,value){
    for(let i=0;i<r.height;i++){
      const start=4*((i+r.y)*live.width+r.x);
      data.fill(Buffer.from([value,0,0,255]),start,start+4*r.width);
    }
  }
  for(const id of [1,2,4])paint(cell(id),id*40);
  paint(layout.heads[0].region,10);
  paint(layout.heads[1].region,20);
  paint(layout.controls,30);
  paint(layout.tab,50);
  const inputs=[],transfers=[],lookups=[];
  const confirmed={state:"confirmed",gesture:"ctrl-left"};
  const io={live,input:true,clip,wait:advance,check(){},binding:confirmed,
    frame:()=>({width:160,height:100,data:Buffer.from(data)}),
    labels:png=>[({10:"Storage",20:"Inventory"})[png[0]]??"Other"],
    async call(tool,arg){
      if(tool==="game_view"){
        view=arg.region;
        return {hash:hash(clip(io.frame(),view))};
      }
      if(tool==="game_input"){
        inputs.push(arg.input);
        if(arg.input.action==="mouse-left"){
          const index=tabs.findIndex(t=>t.x===arg.input.x&&t.y===arg.input.y);
          assert.ok(index>=0);
          paint(layout.tab,index?100:50);
        }else assert.equal(arg.input.action,"hover");
        return {};
      }
      assert.equal(tool,"game_shortcut");
      if(arg.mode==="lookup"){lookups.push(arg);return io.binding}
      assert.equal(arg.mode,"transfer");
      const id=[1,2,3,4,5,6].find(id=>cell(id).x===view.x&&cell(id).y===view.y);
      assert.deepEqual(view,cell(id));
      const bar=clip(io.frame(),layout.tab);
      transfers.push({id,arg,tab:bar[0]});
      assert.equal(arg.proof.tabHash,hash(bar));
      assert.equal(arg.proof.controlsHash,hash(clip(io.frame(),layout.controls)));
      advance(40);
      if(io.refuse===id)return {ok:false,reason:"destination_unconfirmed"};
      paint(view,0);
      io.afterMove?.(id);
      return {ok:true,binding:confirmed};
    }};
  function open(){
    const store=openMemoryStore(game,{directory,clock});
    stores.push(store);
    const session=inventorySession({game,store,stored,clock});
    const call=async arg=>session.request(request.parse(arg),io);
    return {store,call};
  }
  const {store,call}=open();
  async function survey(config=initial){
    const start=await call(config);
    const result=await call({mode:"survey",ticket:start.ticket,tabs});
    assert.equal(result.state,"surveyed");
    assert.deepEqual(result.tabs,["blue","red"]);
    return result.ticket;
  }
  async function prepare(config=initial){
    const result=await call({mode:"plan",ticket:await survey(config),labels,...policy});
    assert.equal(result.state,"planned");
    return result.ticket;
  }
  return {call,store,open,advance,paint,inputs,transfers,lookups,io,live,survey,prepare};
}

test("read-only tools and invalid regions, headings or markers cannot initiate input",async t=>{
  for(const mode of ["survey","run"])assert.throws(()=>readOnly.parse({mode}));
  assert.throws(()=>request.parse({mode:"run",gesture:"delete"}));
  assert.throws(()=>request.parse({...initial,script:"click"}));
  assert.throws(()=>request.parse({...initial,layout:{...layout,binding:{context:"bag",action:"../bad"}}}));
  const {call,inputs,transfers,paint,io}=fixture(t);
  await assert.rejects(call({...initial,layout:{...layout,destination:layout.controls}}),/overlapping/);
  const {ticket}=await call(initial);
  await assert.rejects(call({mode:"survey",ticket,tabs:[tabs[0],tabs[0]]}),/Duplicate/);
  await assert.rejects(call({mode:"survey",ticket,tabs:[{...tabs[0],y:80}]}),/misplaced/);
  io.input=false;
  await assert.rejects(call({mode:"survey",ticket,tabs}),/input required/i);
  paint(layout.heads[0].region,0);
  await assert.rejects(call(initial),/heading/);
  assert.deepEqual([inputs,transfers],[[],[]]);
});

test("a reviewed plan uses its own binding and a fresh proof per cell in tab order exactly once",async t=>{
  const {call,inputs,transfers,lookups,survey}=fixture(t);
  const ticket=await survey();
  const plan=await call({mode:"plan",ticket,labels,...policy});
  assert.equal(plan.state,"planned");
  assert.deepEqual(plan.groups,{blue:[2],red:[1]});
  assert.deepEqual(plan.held,[4]);
  assert.equal(transfers.length,0);
  const run={mode:"run",ticket:plan.ticket};
  const result=await call(run);
  assert.equal(result.state,"complete",result.reason);
  assert.deepEqual(result.done,[2,1]);
  assert.equal(result.transferMs,80);
  assert.deepEqual(transfers.map(({id,tab})=>[id,tab]),[[2,50],[1,100]]);
  assert.match(lookups[0].context,/^ui\.[0-9a-f]{28}$/);
  for(const {arg} of transfers){
    assert.deepEqual([arg.scheme,arg.context,arg.action],["keyboard-mouse",lookups[0].context,"transfer"]);
    assert.equal(arg.gesture,undefined);
    assert.deepEqual(arg.proof.empty,cell(6));
    assert.deepEqual(arg.proof.destination,layout.destination);
  }
  assert.deepEqual(inputs.filter(x=>x.action==="mouse-left").map(x=>x.x),[12,48,12,48]);
  await assert.rejects(call(run),/again|used/i);
  assert.equal(transfers.length,2);
  assert.deepEqual((await call(inspect)).known,{quest:[4]});
});

test("SQLite retains validated lessons across restart, never live tickets or a centre-only match",async t=>{
  const {call,prepare,store,open,paint,transfers}=fixture(t);
  assert.equal((await call(inspect)).reason,"layout_required");
  const ticket=await prepare();
  store.close();
  const reopened=open().call;
  await assert.rejects(reopened({mode:"run",ticket}),/again/i);
  assert.equal((await reopened({...inspect,name:"other"})).reason,"layout_required");
  const fresh=await reopened(inspect);
  assert.deepEqual(fresh.known,{food:[1],ore:[2],quest:[4]});
  assert.equal(fresh.active,"red");
  paint(rect(81,41,2,2),230);
  const changed=await reopened(inspect);
  assert.deepEqual(changed.known,{ore:[2],quest:[4]});
  assert.deepEqual(changed.suggestions,{food:[1]});
  const review=await reopened({mode:"plan",ticket:changed.ticket,...policy});
  assert.equal(review.state,"review");
  assert.deepEqual(review.review,[1]);
  assert.equal(review.ticket,undefined);
  const updated=await reopened({mode:"plan",ticket:changed.ticket,...policy,labels:[{category:"ore",cells:[1]}]});
  assert.deepEqual(updated.groups,{blue:[1,2]});
  assert.deepEqual((await reopened(inspect)).known,{ore:[1,2],quest:[4]});
  assert.deepEqual(transfers,[]);
});

test("layouts isolate shortcut hints and do not inherit categories across patches or display changes",async t=>{
  const {prepare,call,live,io,transfers,lookups,paint}=fixture(t);
  io.binding={state:"unknown"};
  async function context(view=layout){
    const ticket=await prepare({...initial,layout:view});
    const result=await call({mode:"run",ticket});
    assert.equal(result.state,"stopped");
    assert.match(result.reason,/shortcut/i);
    return lookups.at(-1).context;
  }
  const first=await context(),otherName=await context({...layout,name:"vault"});
  assert.notEqual(first,otherName);
  assert.equal(await context(),first);
  await assert.rejects(call({...initial,name:"vault"}),/Conflicting/);
  assert.equal((await call(inspect)).name,"backpack");
  assert.equal((await call({...inspect,name:"vault"})).name,"vault");
  for(const [key,value] of Object.entries({patch:"v2",width:161,scheme:"gamepad",language:"ru-RU"})){
    const previous=live[key];
    live[key]=value;
    assert.equal((await call(inspect)).reason,"layout_required");
    live[key]=previous;
  }
  paint(layout.controls,99);
  const other=await call(inspect);
  assert.deepEqual(other.tabs,[]);
  assert.deepEqual(other.review,[1,2,4]);
  const otherControls=await context();
  paint(layout.controls,30);
  const otherContext=await context({...layout,binding:{...layout.binding,context:"chest"}});
  const otherGeometry=await context({...layout,destination:{...layout.destination,width:62}});
  live.scheme="keyboard-mouse.wasd";
  const otherScheme=await context();
  assert.equal(new Set([first,otherName,otherControls,otherContext,otherGeometry,otherScheme]).size,6);
  assert.deepEqual(transfers,[]);
});

test("survey defers persistence until review, and refreshing tabs does not renew old labels",async t=>{
  const {survey,call,open,advance,store}=fixture(t);
  const ticket=await survey();
  assert.equal(store.status().subjects,0);
  await call({mode:"plan",ticket,labels,...policy});
  assert.equal(store.status().subjects,1);
  advance(29*day);
  const refreshed=await survey();
  const result=await call({mode:"plan",ticket:refreshed,labels:[labels[0]],...policy});
  assert.equal(result.learned,1);
  advance(day);
  const read=open().call;
  const partial=await read(inspect);
  assert.deepEqual(partial.known,{food:[1]});
  assert.deepEqual(partial.review,[2,4]);
  assert.deepEqual(partial.tabs,["blue","red"]);
  advance(29*day);
  assert.equal((await read(inspect)).reason,"layout_required");
});

test("another connection updating an exact category invalidates an outstanding plan",async t=>{
  const {prepare,call,open,transfers,lookups}=fixture(t);
  const ticket=await prepare(),other=open().call;
  const observed=await other(inspect);
  const next=await other({mode:"plan",ticket:observed.ticket,...policy,labels:[{category:"food",cells:[2]}]});
  assert.deepEqual(next.groups,{red:[1,2]});
  await assert.rejects(call({mode:"run",ticket}),/Catalogue changed/);
  assert.deepEqual((await call(inspect)).known,{food:[1,2],quest:[4]});
  assert.deepEqual([lookups,transfers],[[],[]]);
});

test("expired tickets and changes to the game scope refuse execution before any new input",async t=>{
  const {call,prepare,advance,live,lookups,transfers}=fixture(t);
  const expired=await prepare();
  advance(60000);
  await assert.rejects(call({mode:"run",ticket:expired}),/expired/i);
  const old=await call(inspect);
  advance(180000);
  await assert.rejects(call({mode:"plan",ticket:old.ticket,...policy}),/again/);
  for(const key of ["scope","patch"]){
    const ticket=await prepare(),previous=live[key];
    live[key]="other";
    await assert.rejects(call({mode:"run",ticket}),/again/);
    live[key]=previous;
  }
  assert.deepEqual([lookups,transfers],[[],[]]);
});

test("preflight catches an item change or conflicting gesture without switching tabs",async t=>{
  const {call,prepare,inputs,paint,transfers}=fixture(t);
  const ticket=await prepare();
  const conflict=await call({mode:"run",ticket,gesture:"shift-left"});
  assert.equal(conflict.state,"stopped");
  assert.match(conflict.reason,/conflict/i);
  const next=await prepare(),count=inputs.length;
  paint(cell(4),200);
  const result=await call({mode:"run",ticket:next});
  assert.equal(result.state,"stopped");
  assert.match(result.reason,/Inventory changed/);
  assert.equal(result.uncertain,false);
  assert.equal(inputs.length,count);
  assert.deepEqual(transfers,[]);
});

test("a refused transfer reports only verified moves and burns its ticket without retrying",async t=>{
  const {call,prepare,io,transfers}=fixture(t);
  const run={mode:"run",ticket:await prepare(),gesture:"ctrl-left"};
  io.binding={state:"observed",gesture:"ctrl-left"};
  io.refuse=1;
  const result=await call(run);
  assert.equal(result.state,"stopped");
  assert.deepEqual(result.done,[2]);
  assert.equal(result.cell,1);
  assert.equal(result.uncertain,true);
  assert.equal(result.reason,"destination_unconfirmed");
  await assert.rejects(call(run),/again|used/i);
  assert.deepEqual(transfers.map(({id,arg})=>[id,arg.gesture]),[[2,"ctrl-left"],[1,undefined]]);
});

test("an unrelated inventory change interrupts a batch after the first confirmed move",async t=>{
  const {call,prepare,io,paint,transfers}=fixture(t);
  io.afterMove=()=>paint(cell(4),200);
  const result=await call({mode:"run",ticket:await prepare()});
  assert.equal(result.state,"stopped");
  assert.match(result.reason,/Unexpected inventory change/);
  assert.deepEqual(result.done,[2]);
  assert.deepEqual(transfers.map(m=>m.id),[2]);
});
