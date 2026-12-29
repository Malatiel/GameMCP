import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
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
const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");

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

test("one-off destinations require a known, unprotected source and never teach a new category",()=>{
  const cells=[
    {id:1,row:1,col:1,occupied:true,category:"gear",hash:"a"},
    {id:2,row:1,col:2,occupied:true,category:"gear",hash:"b"},
    {id:3,row:1,col:3,occupied:true,hash:"c"},
    {id:4,row:1,col:4,occupied:true,category:"quest",hash:"d"},
    {id:5,row:1,col:5,occupied:false}
  ];
  const policy={keep:["quest"],routes:[{category:"gear",tab:"red"}]};
  const overrides=[{tab:"blue",cells:[1,3]}];
  const result=planCells(cells,{...policy,overrides},tabs);
  assert.deepEqual(result.moves.map(({id,category,tab})=>[id,category,tab]),[[1,"gear","blue"],[2,"gear","red"]]);
  assert.deepEqual([result.review,result.held,result.lessons],[[3],[4],[]]);
  for(const args of [
    {overrides:[{tab:"missing",cells:[1]}]},{overrides:[...overrides,...overrides]},
    {overrides:[{tab:"blue",cells:[4]}]},{overrides:[{tab:"blue",cells:[5]}]},
    {overrides,skip:[1]},{overrides:[{tab:"blue",cells:[2]}],footprints:[{cell:1,width:2,height:1}]}
  ])assert.throws(()=>planCells(cells,{...policy,...args},tabs),/override/i);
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
      if(io.refuse===id)return {ok:false,reason:io.refusal??"destination_unconfirmed"};
      paint(view,0);
      io.afterMove?.(id);
      return {ok:true,binding:confirmed};
    }};
  function open(){
    const store=openMemoryStore(game,{directory,clock});
    stores.push(store);
    const session=inventorySession({game,store,stored,clock});
    const call=async arg=>session.request(request.parse(arg),io);
    return {store,call,reset:session.reset};
  }
  const {store,call,reset}=open();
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
  return {call,store,open,advance,paint,inputs,transfers,lookups,io,live,survey,prepare,reset};
}

test("triage sends only the title of the unresolved source and avoids a duplicate cell image",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry Dust"],2:["Dust"],4:["Personal delivery"]});
  const out=await f.call({...triage,name:layout.name,useRoutes:true,preview:true,exceptionsOnly:true,reviewTitles:true});
  assert.deepEqual([out.state,out.review,out.protected,out.titleCells],["triaged",[1],[4],[1]]);
  assert.equal(out.images.length,1);
  assert.equal(out.imageCells?.length??0,0);
  const {format,width,height}=await sharp(out.images[0]).metadata();
  assert.equal(format,"png");
  assert.ok(width>0&&width<=400&&height>0&&height<=72);
  assert.equal(out.metrics.hovers,6); // three target visits and three returns
  assert.equal(out.metrics.ocrCalls,3);
});

test("a deferred source consumes its item budget and stays deferred after resume",async t=>{
  const f=fixture(t),ticket=await f.prepare(),send=f.io.call;
  let aimed=0;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode==="transfer"&&++aimed===1)
      throw Object.assign(Error("Cell changed while aiming"),{beforeTap:true,code:"AIM_UNVERIFIED"});
    return send(name,args,...rest);
  };
  const paused=await f.call({mode:"run",ticket,deferUnverified:true,maxItems:1});
  assert.deepEqual([paused.state,paused.pending,paused.deferred,paused.done],["paused",1,[2],[]]);
  const out=await f.call({mode:"run",resume:paused.resume});
  assert.deepEqual([out.state,out.deferred,out.remaining,aimed],["partial",[2],[2,4],2]);
  assert.deepEqual(f.transfers.map(v=>v.id),[1]);
  await assert.rejects(f.call({mode:"run",resume:paused.resume}),/continuation/i);
});

test("a private batch pins alternate vacancies throughout the hover and verifies the entire neutral grid",async t=>{
  const f=fixture(t),ticket=await f.prepare({...initial,confirmEmpty:[3,5,6]}),send=f.io.call;
  let observed=0;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode==="transfer"){
      const hooks=rest[4];
      assert.equal(typeof hooks.verifyHover,"function");
      assert.equal(hooks.verifyNeutral(f.io.frame()),true);
      const guard=hooks.reference;
      assert.equal(guard(f.io.frame()),true);
      f.paint(cell(6),84);
      assert.equal(hooks.verifyNeutral(f.io.frame()),false);
      assert.equal(guard(f.io.frame()),true);
      f.paint(cell(6),0);
      assert.equal(guard(f.io.frame()),true);
      observed++;
    }
    return send(name,args,...rest);
  };
  const out=await f.call({mode:"run",ticket});
  assert.equal(out.state,"complete",out.reason);
  assert.deepEqual([out.done,observed],[[2,1],2]);
});

test("only an isolated pre-dispatch aim failure may defer one reviewed source",async t=>{
  const f=fixture(t),ticket=await f.prepare(),send=f.io.call;
  let aimed=0;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode==="transfer"&&++aimed===1)
      throw Object.assign(Error("Cell changed while aiming"),{beforeTap:true,code:"AIM_UNVERIFIED"});
    return send(name,args,...rest);
  };
  const out=await f.call({mode:"run",ticket,deferUnverified:true});
  assert.equal(out.state,"partial");
  assert.deepEqual([out.done,out.deferred,out.remaining,aimed,out.resume],[[1],[2],[2,4],2,undefined]);
  assert.deepEqual(f.transfers.map(v=>v.id),[1]);
  await assert.rejects(f.call({mode:"run",ticket}),/again|used/i);
});

for(const cause of ["changed grid","attempted input","changed tab","other refusal"])
  test("deferral stops on "+cause,async t=>{
    const f=fixture(t),ticket=await f.prepare(),send=f.io.call;
    let attempts=0;
    f.io.call=async(name,args,...rest)=>{
      if(args.mode==="transfer"){
        attempts++;
        if(cause==="attempted input")rest[1]();
        if(cause==="changed grid")f.paint(cell(4),244);
        if(cause==="changed tab")f.paint(layout.tab,244);
        throw Object.assign(Error("unverified"),{beforeTap:true,code:cause==="other refusal"?"STOP":"AIM_UNVERIFIED"});
      }
      return send(name,args,...rest);
    };
    const out=await f.call({mode:"run",ticket,deferUnverified:true});
    assert.equal(out.state,"stopped");
    assert.equal(attempts,1);
    assert.deepEqual(out.done,[]);
    if(cause==="attempted input")assert.deepEqual([out.uncertain,out.resume],[true,undefined]);
  });

test("reciprocal hover geometry yields one source and verifies its entire footprint",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Berry"]},{1:[1,2],2:[1,2]});
  const summary=await f.call({...triage,name:layout.name,useRoutes:true,skip:[4],exceptionsOnly:true});
  assert.equal(summary.state,"planned",JSON.stringify(summary));
  assert.deepEqual(summary.footprints,[{cell:1,width:2,height:1}]);
  assert.deepEqual(summary.groups,{red:[1]});
  const send=f.io.call,proofs=[];
  f.io.call=async(name,args,...rest)=>{
    if(args.mode!=="transfer")return send(name,args,...rest);
    const [,dispatch,,footprint]=rest;
    proofs.push(await footprint(f.io.frame()));
    dispatch();
    const out=await send(name,args);
    proofs.push(await footprint(f.io.frame()));
    f.paint(cell(2),0);
    proofs.push(await footprint(f.io.frame()));
    return out;
  };
  const out=await f.call({mode:"run",ticket:summary.ticket});
  assert.equal(out.state,"complete",out.reason);
  assert.deepEqual(out.done,[1]);
  assert.deepEqual(proofs.slice(0,2),[undefined,false]);
  assert.match(proofs[2],/^[a-f0-9]{64}$/);
  assert.deepEqual(f.transfers.map(v=>v.id),[1]);
});

test("inconsistent highlights hold both cells and retain the protection reason",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust","Personal delivery"]},{1:[1,2],2:[2]});
  const out=await f.call({...triage,name:layout.name,useRoutes:true,skip:[4],exceptionsOnly:true});
  assert.equal(out.state,"triaged",JSON.stringify(out));
  assert.deepEqual([out.ambiguous,out.protected,out.held],[[1,2],[2],[1,2,4]]);
  assert.equal(out.matched,undefined);
  await assert.rejects(f.call({mode:"plan",ticket:out.ticket,labels:[labels[0]],routes}),/protected/i);
  assert.equal((await f.call(inspect)).known.ore,undefined);
  assert.equal(f.transfers.length,0);
});

test("an interrupted tooltip survey resumes from its restored prefix without leaking private readings",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust"],4:["Personal delivery"]});
  const send=f.io.call;
  let once=true;
  f.io.call=(name,args,...rest)=>{
    if(once&&args.input?.action==="hover"&&args.input.x===110){
      once=false;
      throw Error("input interrupted");
    }
    return send(name,args,...rest);
  };
  const stopped=await f.call({...triage,name:layout.name,useRoutes:true,exceptionsOnly:true});
  assert.equal(stopped.state,"stopped",JSON.stringify(stopped));
  assert.equal(stopped.diagnostics.completed,1);
  assert.match(stopped.resume,/^[a-f0-9]{24}$/);
  assert.doesNotMatch(JSON.stringify(stopped),/Berry|Dust|readings|hoverHash/);
  const ready=await f.call({mode:"triage",resume:stopped.resume});
  assert.equal(ready.state,"planned",JSON.stringify(ready));
  assert.equal(ready.resumed,true);
  assert.deepEqual([ready.metrics.reused,ready.metrics.ocrCalls,ready.protected],[1,2,[4]]);
  assert.deepEqual(ready.groups,{blue:[2],red:[1]});
  assert.equal(f.inputs.filter(i=>i.action==="hover"&&i.x===90&&i.y===50).length,1);
  assert.equal(f.transfers.length,0);
});

test("a failed final capture can revalidate the whole survey without redoing OCR",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"]});
  const frame=f.io.frame;
  const start=f.inputs.length;
  let reads=0;
  f.io.frame=()=>{
    if(f.inputs.length===start+2&&++reads===2)throw Error("temporary capture interruption");
    return frame();
  };
  const stopped=await f.call({...triage,name:layout.name,useRoutes:true,skip:[2,4]});
  assert.equal(stopped.state,"stopped",JSON.stringify(stopped));
  assert.deepEqual([stopped.diagnostics.stage,stopped.diagnostics.completed],["restore",1]);
  const ready=await f.call({mode:"triage",resume:stopped.resume});
  assert.deepEqual([ready.state,ready.metrics.reused,ready.metrics.ocrCalls],["planned",1,0]);
  assert.equal(f.inputs.length-start,2);
});

test("compact decision replies crop unresolved sources and keep unsafe items out of a partial plan",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry Dust"],2:["Dust"],4:["Personal delivery"]});
  const out=await f.call({...triage,name:layout.name,useRoutes:true,preview:true,exceptionsOnly:true});
  assert.deepEqual([out.state,out.review,out.imageCells,out.recognized],["triaged",[1],[1],1]);
  assert.equal(out.matched,undefined);
  assert.equal(out.images.length,1);
  assert.deepEqual(out.images[0],clip(f.io.frame(),cell(1)));
  const plan=await f.call({mode:"plan",ticket:out.ticket,useRoutes:true,readyOnly:true});
  assert.deepEqual([plan.state,plan.groups,plan.held,plan.review],["planned",{blue:[2]},[4],[1]]);
  const out2=await f.call({mode:"run",ticket:plan.ticket});
  assert.deepEqual([out2.done,out2.remaining],[[2],[1,4]]);
});

test("legacy unpositioned vacancies cannot turn a repeated occupied fragment into an empty reference",async t=>{
  const f=fixture(t);
  await f.prepare();
  const key=hash("inventory-v1/"+"a".repeat(64)).slice(0,24);
  const {revision,data}=f.store.load(key),view=data.views[0];
  view.emptyHash=view.items.find(item=>item.category==="food").hash;
  delete view.emptyHashes;
  delete view.emptySignatures;
  assert.equal(f.store.commit(key,revision,data).ok,true);
  f.paint(cell(2),40);
  const {call}=f.open();
  const old=await call({mode:"inspect",name:layout.name});
  assert.deepEqual([old.empty,old.uncertain],[null,[1,2,3,4,5,6]]);
  assert.equal((await call({mode:"plan",ticket:old.ticket,useRoutes:true})).state,"need_empty");
  assert.equal((await call({...inspect,empty:1})).reason,"empty_conflict");
  const fixed=await call(inspect);
  assert.deepEqual([fixed.occupied,fixed.known.food,fixed.empty],[3,[1,2],{col:3,row:2}]);
});

test("per-position calibration survives restart, rejects a bad reference and checks a full grid",async t=>{
  const f=fixture(t),all=[1,2,3,4,5,6];
  for(const id of all)f.paint(cell(id),0);
  const ticket=await f.survey({...initial,confirmEmpty:all});
  assert.equal((await f.call({mode:"plan",ticket,routes})).state,"empty");
  for(const id of all)f.paint(cell(id),id*40);
  const {call}=f.open();
  const bad=await call({...inspect,empty:2});
  assert.deepEqual([bad.state,bad.reason,bad.ticket],["review","empty_conflict",undefined]);
  const seen=await call({mode:"inspect",name:layout.name});
  assert.deepEqual([seen.empty,seen.occupied,seen.templates,seen.review,seen.uncertain],[null,6,6,all,undefined]);
  const plan=await call({mode:"plan",ticket:seen.ticket,useRoutes:true,labels:[{category:"food",cells:[1]}],readyOnly:true});
  assert.deepEqual([plan.state,plan.groups,plan.review],["planned",{red:[1]},[2,3,4,5,6]]);
  const states=[],send=f.io.call;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode!=="transfer")return send(name,args,...rest);
    const [,dispatch,compare]=rest;
    states.push(compare(f.io.frame()));
    dispatch();
    const out=await send(name,args);
    states.push(compare(f.io.frame()));
    return out;
  };
  const done=await call({mode:"run",ticket:plan.ticket});
  assert.deepEqual([done.state,done.done,done.remaining,states],["complete",[1],[2,3,4,5,6],["occupied","empty"]]);
  assert.deepEqual((await call({mode:"inspect",name:layout.name})).empty,{col:1,row:1});
  f.live.patch="v2";
  assert.equal((await call({mode:"inspect",name:layout.name})).reason,"layout_required");
});

test("unknown positions stay held on a full grid, verified moves add only their cleared cells",async t=>{
  const f=fixture(t);
  const done=await f.call({mode:"run",ticket:await f.prepare()});
  assert.deepEqual(done.done,[2,1]);
  for(let id=1;id<=6;id++)f.paint(cell(id),id*40);
  const call=f.open().call;
  const seen=await call({mode:"inspect",name:layout.name,exceptionsOnly:true,preview:true});
  assert.deepEqual([seen.templates,seen.occupied,seen.recognized,seen.uncertain],[3,6,2,[3,4,5]]);
  assert.equal(seen.known,undefined);
  assert.deepEqual(seen.imageCells,[3,4,5,6]);
  assert.equal(seen.images.length,4);
  assert.ok(seen.images.every(image=>image.length===14*14*4));
  await assert.rejects(call({mode:"plan",ticket:seen.ticket,useRoutes:true,labels:[{category:"ore",cells:[5]}]}),/protected/);
  const plan=await call({mode:"plan",ticket:seen.ticket,useRoutes:true,readyOnly:true});
  assert.deepEqual([plan.held,plan.groups,plan.review,plan.reusedRoutes],[[3,4,5],{blue:[2],red:[1]},[6],2]);
});

test("an independent live reference must have the right size, location and unchanged pixels",async t=>{
  const f=fixture(t),emptyRegion=rect(144,80,14,14);
  for(const ref of [cell(1),rect(0,40,14,14),rect(155,80,14,14),rect(144,80,13,14)])
    await assert.rejects(f.call({mode:"inspect",layout,emptyRegion:ref}),/overlapping|size/i);
  await assert.rejects(f.call({...initial,emptyRegion}),/choose/i);
  const plan=await f.prepare({mode:"inspect",layout,emptyRegion});
  f.paint(emptyRegion,25);
  const out=await f.call({mode:"run",ticket:plan});
  assert.deepEqual([out.state,out.uncertain,f.transfers],["stopped",false,[]]);
  assert.match(out.reason,/reference/i);
});

test("a resumed chunk keeps the original deadline and records each confirmed item once",async t=>{
  const f=fixture(t);
  const ticket=await f.prepare(),send=f.io.call;
  f.io.call=async(name,args,...rest)=>{
    const out=await send(name,args,...rest);
    return args.mode!=="transfer"?out:{...out,diagnostics:{stage:"transfer",firstReason:"source_not_empty",
      reason:"verified",samples:3,elapsedMs:355,firstDiffPpm:90000,diffPpm:500}};
  };
  const paused=await f.call({mode:"run",ticket,maxItems:1});
  assert.deepEqual([paused.state,paused.done,paused.pending],["paused",[2],1]);
  assert.deepEqual(paused.metrics,{samples:3,recovered:1,peakDiffPpm:90000,verificationMs:355});
  const reply=await f.call({mode:"run",resume:paused.resume});
  assert.deepEqual([reply.state,reply.done,reply.resumed,reply.remaining],["complete",[1],true,[4]]);
  await assert.rejects(f.call({mode:"run",resume:paused.resume}),/continuation/i);
  assert.deepEqual(f.transfers.map(v=>v.id),[2,1]);
});

for(const cause of ["changed","expired","reset","modified","connection","revision"])test("resume refuses "+cause+" before input",async t=>{
  const f=fixture(t);
  const paused=await f.call({mode:"run",ticket:await f.prepare(),maxItems:1});
  const req={mode:"run",resume:paused.resume},count=f.inputs.length;
  if(cause==="changed")f.paint(cell(4),234);
  if(cause==="expired")f.advance(60000);
  if(cause==="reset")f.reset();
  if(cause==="modified")req.gesture="shift-left";
  if(cause==="revision"){
    const other=f.open().call;
    const seen=await other(inspect);
    await other({mode:"plan",ticket:seen.ticket,labels:[{category:"ore",cells:[1]}],...policy});
  }
  const run=cause==="connection"?f.open().call:f.call;
  if(cause==="changed"){
    const stopped=await run(req);
    assert.deepEqual([stopped.state,stopped.diagnostics.stage,stopped.uncertain,stopped.resume],["stopped","grid",false,undefined]);
    assert.deepEqual([stopped.diagnostics.code,stopped.diagnostics.firstChanged,stopped.diagnostics.changedCells],
      ["source_changed",4,1]);
    assert.match(stopped.reason,/changed/i);
  }else await assert.rejects(run(req),/expired|continuation|changed/i);
  assert.deepEqual([f.transfers.map(v=>v.id),f.inputs.length],[[2],count]);
});

test("only a failure before dispatch can preserve the failed move",async t=>{
  const f=fixture(t),ticket=await f.prepare(),send=f.io.call;
  let attempt=0;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode!=="transfer")return send(name,args,...rest);
    if(++attempt===2)throw Object.assign(Error("Capture lost"),{beforeTap:true});
    rest[1]();
    if(attempt===3)throw Object.assign(Error("After input"),{beforeTap:true});
    return send(name,args,...rest);
  };
  const stopped=await f.call({mode:"run",ticket});
  assert.deepEqual([stopped.done,stopped.uncertain,stopped.cell],[[2],false,1]);
  assert.ok(stopped.resume);
  const late=await f.call({mode:"run",resume:stopped.resume});
  assert.deepEqual([late.state,late.done,late.cell,late.uncertain,late.resume],["stopped",[],1,true,undefined]);
  assert.deepEqual(f.transfers.map(v=>v.id),[2]);
});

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
  assert.deepEqual(result.remaining,[4]);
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

test("a one-off tab on a confirmed or refused move leaves the catalogue and route hints intact",async t=>{
  const {call,prepare,io,transfers,open}=fixture(t);
  await prepare();
  const overrides=[{tab:"red",cells:[2]}];
  async function send(){
    const observed=await call(inspect);
    assert.deepEqual(observed.known,{food:[1],ore:[2],quest:[4]});
    assert.deepEqual(observed.routeHints,routes);
    const plan=await call({mode:"plan",ticket:observed.ticket,overrides,skip:[1,4]});
    assert.equal(plan.state,"planned");
    assert.equal(plan.learned,0);
    assert.deepEqual(plan.groups,{red:[2]});
    assert.deepEqual(plan.overrides,overrides);
    return call({mode:"run",ticket:plan.ticket});
  }
  io.refuse=2;
  io.refusal="source_unchanged";
  assert.equal((await send()).state,"stopped");
  io.refuse=undefined;
  assert.deepEqual((await send()).remaining,[1,4]);
  assert.deepEqual(transfers.map(m=>[m.id,m.tab]),[[2,100],[2,100]]);
  assert.deepEqual((await open().call(inspect)).routeHints,routes);
});

test("manual corrections, exclusions and keep categories survive replanning and another tab survey",async t=>{
  const {call,prepare,transfers}=fixture(t);
  await prepare();
  const {ticket}=await call(inspect);
  const first=await call({mode:"plan",ticket,...policy,skip:[2],labels:[{category:"ore",cells:[1]}]});
  assert.deepEqual(first.groups,{blue:[1]});
  const again=await call({mode:"survey",ticket,tabs});
  const second=await call({mode:"plan",ticket:again.ticket,routes});
  assert.deepEqual(second.groups,{blue:[1]});
  assert.deepEqual(second.held,[2,4]);
  for(const id of [2,4]){
    await assert.rejects(call({mode:"plan",ticket:again.ticket,routes,overrides:[{tab:"red",cells:[id]}]}),/override|protected/i);
    await assert.rejects(call({mode:"plan",ticket:again.ticket,routes,labels:[{category:"food",cells:[id]}]}),/protected/i);
  }
  assert.deepEqual(transfers,[]);
});

test("reset invalidates both observation and execution tickets without changing stored categories",async t=>{
  const {call,prepare,reset,transfers}=fixture(t);
  const ticket=await prepare();
  reset();
  await assert.rejects(call({mode:"run",ticket}),/again|used/i);
  const seen=await call(inspect);
  assert.deepEqual(seen.known,{food:[1],ore:[2],quest:[4]});
  reset();
  await assert.rejects(call({mode:"plan",ticket:seen.ticket,routes}),/again/i);
  assert.deepEqual(transfers,[]);
});

test("reset during a tab switch or the final transfer check stops further input",async t=>{
  const {call,prepare,reset,io,inputs,transfers,advance}=fixture(t);
  const ticket=await prepare(),n=inputs.length;
  io.wait=ms=>{advance(ms);reset()};
  const switched=await call({mode:"run",ticket});
  assert.deepEqual([switched.state,switched.uncertain],["stopped",false]);
  assert.match(switched.reason,/cancel/i);
  assert.deepEqual(inputs.slice(n).map(i=>i.action),["mouse-left"]);
  io.wait=advance;
  const next=await prepare(),send=io.call;
  io.call=(name,args,hoverHash,beforeTransfer)=>{
    if(args.mode==="transfer"){
      reset();
      try{beforeTransfer()}catch(error){throw Object.assign(error,{beforeTap:true})}
    }
    return send(name,args,hoverHash);
  };
  const stopped=await call({mode:"run",ticket:next});
  assert.deepEqual([stopped.state,stopped.uncertain,stopped.done],["stopped",false,[]]);
  assert.match(stopped.reason,/cancel/i);
  assert.deepEqual(transfers,[]);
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

test("the host can distinguish a rejected preflight from a possibly delivered gesture",async t=>{
  const {call,prepare,io,transfers}=fixture(t);
  const ticket=await prepare(),send=io.call;
  io.call=(name,args,...rest)=>{
    if(args.mode==="transfer")throw Object.assign(Error("Stale shortcut proof"),{beforeTap:true});
    return send(name,args,...rest);
  };
  const out=await call({mode:"run",ticket});
  assert.deepEqual([out.state,out.reason,out.uncertain,out.done],["stopped","Stale shortcut proof",false,[]]);
  assert.deepEqual(transfers,[]);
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

test("a changed empty reference cannot verify a move or a remaining inventory",async t=>{
  const {call,prepare,io,paint,transfers}=fixture(t);
  io.afterMove=()=>paint(cell(6),80);
  const out=await call({mode:"run",ticket:await prepare()});
  assert.deepEqual([out.state,out.done,out.uncertain,out.remaining],["stopped",[],true,undefined]);
  assert.match(out.reason,/reference/i);
  assert.deepEqual(transfers.map(m=>m.id),[2]);
});

test("a partially cleared footprint remains uncertain and cannot count as a completed item",async t=>{
  const {call,io,survey,paint,transfers}=fixture(t);
  const footprints=[{cell:1,width:2,height:1}];
  const plan=await call({mode:"plan",ticket:await survey(),routes,labels:[labels[0]],skip:[4],footprints});
  assert.equal(plan.state,"planned");
  assert.equal(plan.learned,0,"a fragment alone cannot identify the item in another grid");
  const stopped=await call({mode:"run",ticket:plan.ticket});
  assert.deepEqual([stopped.state,stopped.done,stopped.items,stopped.uncertain],["stopped",[],0,true]);
  assert.match(stopped.reason,/footprint/i);
  paint(cell(1),40);
  io.afterMove=()=>paint(cell(2),0);
  const next=await call({mode:"plan",ticket:await survey(),routes,labels:[labels[0]],skip:[4],footprints});
  const complete=await call({mode:"run",ticket:next.ticket});
  assert.deepEqual([complete.state,complete.done,complete.remaining],["complete",[1],[4]]);
  assert.deepEqual(transfers.map(m=>m.id),[1,1]);
});

test("expiry during a tab switch or final shortcut check prevents a stale transfer",async t=>{
  const {call,io,prepare,advance,transfers,inputs}=fixture(t);
  const ticket=await prepare(),n=inputs.length;
  io.wait=ms=>advance(ms+60000);
  const first=await call({mode:"run",ticket});
  assert.equal(first.state,"stopped");
  assert.match(first.reason,/expired/i);
  assert.deepEqual(inputs.slice(n).map(i=>i.action),["mouse-left"]);
  io.wait=advance;
  const next=await prepare(),send=io.call;
  io.call=(name,args,hoverHash,beforeTransfer)=>{
    if(args.mode==="transfer"){
      advance(60000);
      try{beforeTransfer()}catch(error){throw Object.assign(error,{beforeTap:true})}
    }
    return send(name,args,hoverHash);
  };
  const last=await call({mode:"run",ticket:next});
  assert.equal(last.uncertain,false);
  assert.match(last.reason,/expired/i);
  assert.deepEqual(transfers,[]);
});

test("a concurrent catalogue update between two moves stops the next input",async t=>{
  const {call,io,prepare,open,transfers,inputs}=fixture(t);
  const ticket=await prepare(),other=open().call,send=io.call;
  let count;
  io.call=async(name,args)=>{
    const result=await send(name,args);
    if(args.mode==="transfer"&&transfers.length===1){
      const observed=await other(inspect);
      await other({mode:"plan",ticket:observed.ticket,...policy,labels:[{category:"ore",cells:[1]}]});
      count=inputs.length;
    }
    return result;
  };
  const stopped=await call({mode:"run",ticket});
  assert.equal(stopped.state,"stopped");
  assert.match(stopped.reason,/Catalogue changed/);
  assert.deepEqual(stopped.done,[2]);
  assert.equal(stopped.uncertain,false);
  assert.equal(inputs.length,count);
  assert.deepEqual(transfers.map(m=>m.id),[2]);
});

test("brief focus loss before a move requires a fresh grid and never repeats the previous input",async t=>{
  const {call,prepare,io,transfers,paint,advance}=fixture(t);
  const blur=()=>{throw Object.assign(Error("Lost focus"),{code:"GAME_MCP_BLUR"})};
  let paused=false,changed=false;
  const frame=io.frame;
  io.frame=()=>{
    if(paused)blur();
    return frame();
  };
  io.check=()=>{if(paused)blur()};
  io.wait=ms=>{
    advance(ms);
    if(paused&&changed)paint(cell(4),33);
    paused=false;
  };
  const shot=async()=>{
    const ticket=await prepare();
    paused=true;
    return call({mode:"run",ticket});
  };
  changed=true;
  const rejected=await shot();
  assert.match(rejected.reason,/Inventory changed/);
  assert.deepEqual(transfers,[]);
  changed=false;
  const ok=await shot();
  assert.equal(ok.state,"complete",ok.reason);
  assert.equal(ok.focusPauses,1);
  assert.deepEqual(transfers.map(t=>t.id),[2,1]);
});

test("an uncertain click is never replayed when focus returns",async t=>{
  const {call,prepare,io,transfers}=fixture(t);
  const ticket=await prepare(),send=io.call;
  io.call=async(name,args)=>{
    const result=await send(name,args);
    if(name==="game_shortcut"&&args.mode==="transfer")
      throw Object.assign(Error("Lost focus after input"),{code:"GAME_MCP_BLUR"});
    return result;
  };
  const out=await call({mode:"run",ticket});
  assert.equal(out.state,"stopped");
  assert.equal(out.uncertain,true);
  assert.deepEqual(transfers.map(t=>t.id),[2]);
  await assert.rejects(call({mode:"run",ticket}),/again|used/i);
});

test("a rejected source loses its cached route suggestion without retrying",async t=>{
  const {call,prepare,io,transfers}=fixture(t);
  const ticket=await prepare();
  io.refuse=2;
  io.refusal="source_unchanged";
  const out=await call({mode:"run",ticket});
  assert.deepEqual([out.reason,out.done],["source_unchanged",[]]);
  assert.deepEqual(transfers.map(t=>t.id),[2]);
  assert.deepEqual((await call(inspect)).review,[2]);
});

test("focus returning after a tab switch does not issue the same selection twice",async t=>{
  const {call,prepare,io,inputs,advance}=fixture(t);
  const ticket=await prepare(),start=inputs.length;
  let background=false;
  io.wait=ms=>{advance(ms);background=ms===290};
  io.check=()=>{if(background)throw Object.assign(Error("Blur"),{code:"GAME_MCP_BLUR"})};
  const out=await call({mode:"run",ticket});
  assert.equal(out.state,"complete",out.reason);
  assert.deepEqual(out.done,[2,1]);
  assert.equal(out.focusPauses,2);
  assert.deepEqual(inputs.slice(start).filter(i=>i.action==="mouse-left").map(i=>i.x),[12,48]);
});

test("persistent blur times out and window drift cannot be retried",async t=>{
  const {call,prepare,io,transfers,inputs,advance}=fixture(t);
  const ticket=await prepare(),n=inputs.length;
  let waited=0;
  io.wait=ms=>{advance(ms);waited+=ms};
  io.check=()=>{throw Object.assign(Error("Blur"),{code:"GAME_MCP_BLUR"})};
  const out=await call({mode:"run",ticket});
  assert.equal(out.state,"stopped");
  assert.equal(out.focusWaitMs,2000);
  io.check=()=>{throw Error("Target moved")};
  await assert.rejects(call(inspect),/moved/);
  assert.equal(waited,2000);
  assert.equal(inputs.length,n);
  assert.deepEqual(transfers,[]);
});

test("a second independent panel heading is optional and cannot overlap any input target",async t=>{
  const {prepare,call,transfers,inputs}=fixture(t);
  const ticket=await prepare(),prior=inputs.length;
  const extra={index:1,prefix:"Auxiliary",region:rect(134,0,22,14)};
  await assert.rejects(call({mode:"run",ticket,alternates:[{...extra,region:layout.tab}]}),/overlap/i);
  assert.equal(inputs.length,prior);
  assert.deepEqual(transfers,[]);
  const result=await call({mode:"run",ticket:await prepare(),alternates:[extra]});
  assert.equal(result.state,"complete",result.reason);
  assert.deepEqual(transfers[0].arg.proof.alternates,[extra]);
});

const triage={mode:"triage",watch:rect(0,30,155,68),
  rules:{protect:["Personal delivery"],classify:[
    {category:"food",phrases:["Berry"]},{category:"ore",phrases:["Dust"]}]}};

// Draw a fresh floating card on a virtual window. Only native input and OCR
// are simulated. The detector, grouping, hashes, rules and tickets are real.
function hoverCards(f,rows,lights={}){
  const {io}=f,frame=io.frame,send=io.call;
  let hovering=0,tick=0;
  io.now=()=>tick;
  io.wait=ms=>{tick+=ms;f.advance(ms)};
  io.sharp=sharp;
  io.call=async(tool,arg)=>{
    const r=await send(tool,arg);
    if(tool==="game_input"&&arg.input.action==="hover"){
      hovering=[1,2,4].find(n=>cell(n).x+7===arg.input.x&&cell(n).y+7===arg.input.y);
    }
    return r;
  };
  io.frame=()=>{
    const result=frame();
    if(hovering&&rows[hovering]){
      for(const id of lights[hovering]??[]){
        const r=cell(id);
        for(let y=r.y-1;y<=r.y+r.height;y++)for(let x=r.x-1;x<=r.x+r.width;x++)
          result.data[4*(y*160+x)+1]=75;
      }
      for(let y=42;y<86+2*hovering;y++)for(let x=6;x<70;x++){
        const n=y>=55&&y<=71&&x>18&&x<58&&x%6<3?238:69;
        result.data.writeUInt32LE((0xff000000+n*65793)>>>0,(y*160+x)*4);
      }
    }
    return result;
  };
  // OCR of the previous image can overlap the next hover. Identify the
  // submitted card by its dimensions instead of reading mutable cursor state.
  io.ocr=async png=>{
    const {height}=await sharp(png).metadata();
    const id=Math.round((height/1.75-44)/2);
    return rows[id].map((text,i)=>({text,bbox:{x:10,y:15+i*22,width:84,height:12}}));
  };
}

const sort={...triage,mode:"sort",name:layout.name};

// Two textured anchors remain visible while the background lights up.
function texturedCards(f,rows,lights,obscured){
  for(const id of [1,2]){
    const r=cell(id);
    for(let i=0;i<5;i++)f.paint(rect(r.x+3+i%2,r.y+4+i,1,1),211);
  }
  hoverCards(f,rows,lights);
  const capture=f.io.frame;
  f.io.frame=()=>{
    const frame=capture();
    for(let i=0;i<frame.data.length;i+=4)if(frame.data[i]===211)frame.data[i+1]=0;
    const input=f.inputs.at(-1);
    if(obscured&&input?.action==="hover"&&input.x===cell(obscured).x+7&&input.y===cell(obscured).y+7)
      frame.data[(input.y*frame.width+input.x)*4+2]=240;
    return frame;
  };
}

test("a stopped transfer consumes its proof and keeps only untouched evidence for a new plan",async t=>{
  const f=fixture(t);
  await f.prepare();
  texturedCards(f,{1:["Berry"],2:["Dust"],4:["Personal delivery"]},{1:[1],2:[2]});
  const first=await f.call(sort);
  f.io.refuse=2;
  f.io.refusal="source_unchanged";
  const stopped=await f.call({mode:"execute",ticket:first.ticket});
  assert.deepEqual([stopped.state,stopped.cell,stopped.uncertain,stopped.resume],["stopped",2,true,undefined]);
  const second=await f.call(inspect);
  assert.equal(second.restoredProofs,1);
  assert.deepEqual(second.pendingCells,[2]);
  await assert.rejects(f.call({mode:"plan",ticket:second.ticket,labels,routes}),/protected/i);
  const plan=await f.call({mode:"plan",ticket:second.ticket,skip:[4],labels:[labels[0]],routes});
  assert.deepEqual(plan.groups,{red:[1]});
  const send=f.io.call;
  let matches=0;
  f.io.call=async(name,args,...rest)=>{
    if(args.mode==="transfer"){
      const [old,dispatch,,,checks]=rest;
      assert.equal(old,undefined);
      assert.equal(checks.requireHover,true);
      const before=f.io.frame(),r=cell(1);
      const move=async(x,y)=>send("game_input",{input:{action:"hover",x,y}});
      await move(r.x+7,r.y+7);
      const input={before,first:f.io.frame(),last:f.io.frame()};
      assert.equal(checks.verifyHover(input),true);
      input.last.data[4*(r.y*160+r.x)]++;
      assert.equal(checks.verifyHover(input),false);
      await move(2,2);
      matches++;
      dispatch();
    }
    return send(name,args,...rest);
  };
  const done=await f.call({mode:"run",ticket:plan.ticket});
  assert.deepEqual([matches,done.state,done.done,done.metrics.restoredProofs],[1,"complete",[1],1],done.reason);
  assert.deepEqual(f.transfers.map(r=>r.id),[2,1]);
  const again=await f.call(inspect);
  assert.equal(again.restoredProofs,undefined);
  assert.deepEqual(again.pendingCells,[2]);
  f.paint(cell(2),0);
  assert.equal((await f.call(inspect)).pendingCells,undefined);
});

test("an unobstructed sibling can aim a reviewed rectangle and still verifies its entire footprint",async t=>{
  const f=fixture(t);
  await f.prepare();
  texturedCards(f,{1:["Dust"],2:["Dust"],4:["Personal delivery"]},{1:[1,2],2:[1,2]},1);
  const seen=await f.call({...sort,footprints:[{cell:1,width:2,height:1}]});
  f.io.afterMove=()=>{f.paint(cell(1),0);f.paint(cell(2),0)};
  const out=await f.call({mode:"execute",ticket:seen.ticket});
  assert.deepEqual([out.state,out.done,out.metrics.alternatePoints],["complete",[1],1],out.reason);
  assert.deepEqual(f.transfers.map(r=>r.id),[2]);
});

for(const change of ["pixel","age","catalogue","origin","window","reset"])test("recovery discards stale evidence on "+change,async t=>{
  const f=fixture(t);
  await f.prepare();
  texturedCards(f,{1:["Berry"],2:["Dust"],4:["Personal delivery"]},{1:[1],2:[2]});
  const seen=await f.call(sort);
  f.io.refuse=2;
  assert.equal((await f.call({mode:"execute",ticket:seen.ticket})).uncertain,true);
  assert.equal((await f.call(inspect)).restoredProofs,1);
  if(change==="pixel")f.paint(rect(cell(1).x-1,cell(1).y,1,1),66);
  if(change==="age")f.advance(180000);
  if(change==="catalogue"){
    const other=f.open();
    const snapshot=await other.call(inspect);
    await other.call({mode:"plan",ticket:snapshot.ticket,routes,labels,...policy});
  }
  if(change==="origin")f.io.origin=[30,50];
  if(change==="window")f.live.scope="another";
  if(change==="reset")f.reset();
  assert.equal((await f.call(inspect)).restoredProofs,undefined);
  assert.deepEqual(f.transfers.map(r=>r.id),[2]);
});

test("text-only sort and review keep unresolved ids and never render review images",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry Dust"],4:["Personal delivery"]});
  const seen=await f.call({...sort,preview:false});
  assert.deepEqual(seen.atlas.map(row=>row.id),[1,2]);
  assert.equal(seen.images,undefined);
  const retry=await f.call({mode:"review",ticket:seen.ticket,cells:[2]});
  assert.deepEqual(retry.atlas.map(row=>row.id),[1,2]);
  assert.equal(retry.images,undefined);
  assert.deepEqual(retry.protected,[4]);
});

test("a full grid routes a reviewed footprint once and verifies the new tab before dispatch",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Dust"],2:["Dust"],4:["Personal delivery"]});
  const seen=await f.call({...sort,footprints:[{cell:1,width:2,height:1}]});
  const grid={x:1,y:42,columns:2,rows:2,pitch:20};
  const space=[{grid,tab:"blue",empty:[1,3],fallback:"red"},{grid,tab:"red",empty:[1,3]}];
  const send=f.io.call;
  f.io.call=async(name,args,...rest)=>{
    const result=await send(name,args,...rest);
    if(args.input?.action==="mouse-left")
      f.paint(rect(23,44,16,36),args.input.x===tabs[0].x?125:0);
    return result;
  };
  f.io.afterMove=()=>f.paint(cell(2),0);
  const out=await f.call({mode:"execute",ticket:seen.ticket,space});
  assert.deepEqual([out.state,out.done,out.rerouted],["complete",[1],[{id:1,tab:"red"}]]);
  assert.deepEqual(f.transfers.map(v=>[v.id,v.tab]),[[1,100]]);
});

test("one review reads only the missing card, retains hover proof and cannot release a protected item",async t=>{
  const f=fixture(t),rows={1:["Berry"],4:["Personal delivery"]};
  await f.prepare();
  hoverCards(f,rows,{1:[1]});
  const first=await f.call(sort);
  assert.deepEqual([first.groups,first.protected,first.unread],[{red:[1]},[4],[2]]);
  assert.deepEqual(first.atlas.map(r=>r.id),[2]);
  assert.equal(first.atlas[0].iconOnly,true);
  assert.equal(first.images.length,1);
  assert.equal(first.memory.hoverProofs,1);
  assert.equal(first.metrics.hovers,8); // one retry for the missing tooltip
  const execute={mode:"execute",ticket:first.ticket};
  assert.deepEqual((await f.call(execute)).blocked,[2]);
  assert.deepEqual(f.transfers,[]);
  await assert.rejects(f.call({...execute,labels:[labels[1]]}),/protected/i);
  for(const cells of [[1],[4],[2,2]])await assert.rejects(f.call({mode:"review",ticket:first.ticket,cells}),/unresolved/);
  await assert.rejects(f.call({mode:"review",ticket:first.ticket,watch:rect(1,32,145,60)}),/narrow/);
  rows[2]=["Dust"];
  const second=await f.call({mode:"review",ticket:first.ticket});
  assert.deepEqual([second.metrics.hovers,second.memory.retained,second.memory.hoverProofs],[2,2,1]);
  assert.deepEqual([second.groups,second.protected,second.atlas],[{red:[1],blue:[2]},[4],[]]);
  await assert.rejects(f.call(execute),/mismatch/);
  const send=f.io.call,proofs=[];
  f.io.call=(name,args,...rest)=>{
    if(args.mode==="transfer")proofs.push(rest[0]);
    return send(name,args,...rest);
  };
  const done=await f.call({mode:"execute",ticket:second.ticket});
  assert.deepEqual([done.state,done.done,done.remaining],["complete",[2,1],[4]]);
  assert.equal(proofs[0],undefined);
  assert.match(proofs[1],/^[a-f0-9]{64}$/);
  await assert.rejects(f.call({mode:"execute",ticket:second.ticket}),/again|used/);
  assert.equal(f.transfers.length,2);
});

for(const changed of [[],[1]])test("review cannot split a conflicting highlight away from a protected neighbour "+JSON.stringify(changed),async t=>{
  const f=fixture(t),lights={1:[1,2],2:[2]};
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust","Personal delivery"]},lights);
  const seen=await f.call({...sort,skip:[4]});
  assert.deepEqual(seen.ambiguous,[1,2]);
  lights[1]=changed;
  const again=await f.call({mode:"review",ticket:seen.ticket,cells:[1]});
  assert.deepEqual([again.groups,again.held,again.protected],[{},[1,2,4],[2]]);
  await assert.rejects(f.call({mode:"execute",ticket:again.ticket,labels:[labels[0]],readyOnly:true}),/protected/i);
  assert.equal(f.transfers.length,0);
});

test("keeping a reviewed item explicitly leaves no unresolved work",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Unclear"]});
  const seen=await f.call({...sort,skip:[4],keep:["quest"]});
  const out=await f.call({mode:"execute",ticket:seen.ticket,labels:[{category:"quest",cells:[2]}]});
  assert.deepEqual([out.state,out.done,out.remaining],["complete",[1],[2,4]]);
});

test("unreadable geometry and missing routes require an explicit subset, even with cached exact matches",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust"]});
  const seen=await f.call({...sort,routes:[routes[0],{category:"ore",tab:"gone"}]});
  assert.deepEqual([seen.missingTabs,seen.review,seen.unread],[["gone"],[2],[4]]);
  const execute={mode:"execute",ticket:seen.ticket};
  const stopped=await f.call(execute);
  assert.deepEqual([stopped.state,stopped.review,stopped.blocked],["review",[2],[4]]);
  assert.equal(f.transfers.length,0);
  const done=await f.call({...execute,readyOnly:true});
  assert.deepEqual([done.state,done.done,done.unresolved,done.remaining],["partial",[1],[2,4],[2,4]]);
});

test("sort keeps protected footprints out of the atlas and rejects caller-supplied releases",async t=>{
  const f=fixture(t),ticket=await f.survey();
  hoverCards(f,{1:["Rare"],2:["Dust","Personal delivery"],4:["Berry"]});
  const start=await f.call({...triage,mode:"sort",ticket,routes,footprints:[{cell:1,width:2,height:1}]});
  assert.deepEqual([start.protected,start.held,start.atlas,start.images],[[2],[1,2],[],undefined]);
  for(const mode of ["sort","execute","review"])assert.throws(()=>readOnly.parse({mode}));
  const action={mode:"execute",ticket:start.ticket};
  for(const fields of [{labels:[labels[0]]},{overrides:[{tab:"red",cells:[2]}]},{routes},{footprints:[]}]){
    await assert.rejects(f.call({...action,...fields}),/protected|arguments/i);
  }
  const done=await f.call(action);
  assert.deepEqual([done.done,done.remaining],[[4],[1,2]]);
});

test("a deferred move cannot replay across chunks or teach its category, and informs a later sort",async t=>{
  const f=fixture(t),ticket=await f.survey();
  const rows={1:["Berry"],2:["New card"],4:["Personal delivery"]};
  hoverCards(f,rows);
  const start=await f.call({...triage,mode:"sort",ticket,routes});
  const send=f.io.call;
  let declined=false;
  f.io.call=(name,args,...rest)=>{
    if(args.mode==="transfer"&&!declined){
      declined=true;
      throw Object.assign(Error("Ambiguous tint"),{beforeTap:true,code:"AIM_UNVERIFIED"});
    }
    return send(name,args,...rest);
  };
  const part=await f.call({mode:"execute",ticket:start.ticket,labels:[labels[1]],maxItems:1});
  assert.deepEqual([part.state,part.items,part.deferred,part.exceptions],["paused",0,[2],[{id:2,reason:"aim_unverified"}]]);
  const done=await f.call({mode:"execute",resume:part.resume});
  assert.deepEqual([done.state,done.done,done.deferred,done.metrics.deferred],["partial",[1],[2],undefined]);
  assert.deepEqual(f.transfers.map(m=>m.id),[1]);
  const opened=f.open();
  f.paint(cell(1),40);
  assert.deepEqual((await opened.call(inspect)).known,{food:[1]});
  rows[2]=["Dust"];
  const next=await opened.call(sort);
  assert.deepEqual(next.warnings,[{id:2,reason:"aim_unverified",hint:"recheck_hover",count:1}]);
  assert.deepEqual((await opened.call({mode:"execute",ticket:next.ticket})).done,[2,1]);
  f.paint(cell(2),80);
  assert.equal((await opened.call(sort)).warnings,undefined);
});

test("a confirmed icon survives reopening as a suggestion but never authorizes a changed stack",async t=>{
  const f=fixture(t),rows={1:["Berry"]};
  const paint=bg=>{
    const r=cell(1);
    f.paint(r,bg);
    f.paint(rect(r.x+5,r.y,4,14),238);
    f.paint(rect(r.x,r.y+5,14,4),238);
  };
  paint(40);
  const ticket=await f.survey();
  hoverCards(f,rows);
  const start=await f.call({...triage,mode:"sort",ticket,routes,skip:[2,4]});
  const done=await f.call({mode:"execute",ticket:start.ticket});
  assert.deepEqual(done.done,[1]);
  paint(48);
  rows[1]=["Unknown"];
  const opened=f.open();
  const next=await opened.call({...sort,skip:[2,4]});
  assert.deepEqual(next.groups,{});
  assert.deepEqual(next.atlas[0].hint,{kind:"visual",category:"food"});
  const decision=await opened.call({mode:"execute",ticket:next.ticket});
  assert.deepEqual([decision.state,f.transfers.length],["review",1]);
  rows[1]=["Berry","Personal delivery"];
  const locked=await opened.call({mode:"review",ticket:next.ticket});
  assert.deepEqual([locked.protected,locked.atlas,locked.images],[[1],[],undefined]);
});

test("space preflight skips an ambiguous destination and still verifies the independent transfer",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust"],4:["Personal delivery"]});
  const seen=await f.call(sort);
  const spec={tab:"blue",grid:{x:1,y:42,columns:2,rows:1,pitch:20},empty:[1,2]};
  const action={mode:"execute",ticket:seen.ticket};
  await assert.rejects(f.call({...action,space:[spec,spec]}),/duplicate/i);
  f.paint(rect(24,46,12,12),120);
  const done=await f.call({...action,space:[spec]});
  assert.deepEqual([done.state,done.done,done.exceptions],["partial",[1],[{id:2,reason:"space_unknown"}]]);
  assert.deepEqual(f.transfers.map(m=>m.id),[1]);
});

for(const change of ["grid","patch","clock","scheme"])test("execute rejects stale "+change+" before input",async t=>{
  const f=fixture(t);
  await f.prepare();
  hoverCards(f,{1:["Berry"],2:["Dust"],4:["Personal delivery"]});
  const seen=await f.call(sort),n=f.inputs.length;
  if(change==="grid")f.paint(cell(4),222);
  if(change==="patch")f.live.patch="different";
  if(change==="clock")f.advance(180001);
  if(change==="scheme")f.live.scheme="keyboard-mouse.other";
  const attempt=f.call({mode:"execute",ticket:seen.ticket});
  if(change==="grid")assert.equal((await attempt).diagnostics.code,"source_changed");
  else await assert.rejects(attempt,/again/i);
  assert.deepEqual([f.inputs.length,f.transfers.length],[n,0]);
});

test("one triage and one run handle a known layout, including an incorrectly memorised protected item",async t=>{
  const f=fixture(t);
  await f.prepare();
  const {call,inputs,transfers}=f;
  hoverCards(f,{1:["Berry"],2:["Dust","Personal deliverv"],4:["Dust"]});
  const n=inputs.length;
  const out=await call({...triage,name:layout.name,skip:[4],routes});
  assert.equal(out.state,"planned",JSON.stringify(out));
  assert.deepEqual(out.protected,[2]);
  assert.deepEqual(out.groups,{red:[1]});
  assert.deepEqual(out.held,[2,4]);
  assert.equal(out.metrics.verified,2);
  assert.equal(inputs.length-n,4);
  assert.ok(inputs.slice(n).every(i=>i.action==="hover"));
  assert.doesNotMatch(JSON.stringify(out),/Berry|Dust|Personal/);
  const done=await call({mode:"run",ticket:out.ticket});
  assert.equal(done.state,"complete",done.reason);
  assert.deepEqual(transfers.map(t=>t.id),[1]);
  assert.deepEqual((await call(inspect)).known,{quest:[4]});
});

test("unreadable cards stay held and ambiguous counts cannot silently use a stale category",async t=>{
  const f=fixture(t);
  const {call,prepare,transfers}=f;
  await prepare();
  hoverCards(f,{1:["Berry Dust","Do not expose body"],4:["Dust"]});
  const {ticket}=await call(inspect);
  const out=await call({...triage,ticket,keep:["quest"],routes});
  assert.equal(out.state,"triaged",JSON.stringify(out));
  assert.deepEqual(out.review,[1]);
  assert.deepEqual(out.unread,[2]);
  assert.deepEqual(out.titles,{1:"Berry Dust"});
  assert.doesNotMatch(JSON.stringify(out),/expose/);
  await assert.rejects(call({mode:"plan",ticket,routes}),/mismatch/);
  assert.equal((await call({mode:"plan",ticket:out.ticket,routes})).state,"review");
  await assert.rejects(call({mode:"plan",ticket:out.ticket,routes,labels:[labels[1]]}),/protected/);
  const ok=await call({mode:"plan",ticket:out.ticket,routes,labels:[labels[0]]});
  assert.deepEqual(ok.held,[2,4]);
  assert.deepEqual(ok.groups,{red:[1]});
  assert.deepEqual(transfers,[]);
});

test("a protected footprint stays held through tab survey, preview and replanning",async t=>{
  const f=fixture(t);
  hoverCards(f,{1:["Berry"],2:["Berry","Personal delivery"],4:["Fresh produce"]});
  const {ticket}=await f.call(initial);
  const footprints=[{cell:1,width:2,height:1}];
  const out=await f.call({...triage,ticket,footprints,preview:true});
  assert.equal(out.state,"triaged");
  assert.deepEqual(out.held,[1,2]);
  assert.deepEqual(out.review,[4]);
  assert.deepEqual(out.matched,{});
  assert.deepEqual(out.images,[clip(f.io.frame(),rect(80,40,60,40))]);
  const survey=await f.call({mode:"survey",ticket:out.ticket,tabs});
  const args={mode:"plan",ticket:survey.ticket,routes,labels:[{category:"ore",cells:[4]}]};
  await assert.rejects(f.call({...args,footprints:[]}),/footprint/i);
  await assert.rejects(f.call({...args,overrides:[{tab:"red",cells:[1]}]}),/override|protected/i);
  const result=await f.call(args);
  assert.deepEqual(result.groups,{blue:[4]});
  assert.deepEqual(result.held,[1,2]);
  assert.deepEqual(result.footprints,footprints);
  assert.deepEqual(f.transfers,[]);
});

test("triage routes a reviewed footprint once, including a one-off tab, without teaching fragments",async t=>{
  const f=fixture(t),ticket=await f.survey();
  hoverCards(f,{1:["Berry"],2:["Berry"],4:["Dust"]});
  const footprints=[{cell:1,width:2,height:1}],overrides=[{tab:"blue",cells:[1]}];
  const out=await f.call({...triage,ticket,routes,preview:true,footprints,overrides,skip:[4]});
  assert.equal(out.state,"planned");
  assert.deepEqual(out.groups,{blue:[1]});
  assert.deepEqual(out.overrides,overrides);
  assert.deepEqual(out.footprints,footprints);
  assert.equal(out.images,undefined);
  assert.equal(out.learned,0);
  f.io.afterMove=()=>f.paint(cell(2),0);
  const result=await f.call({mode:"run",ticket:out.ticket});
  assert.deepEqual([result.done,result.remaining],[[1],[4]]);
  assert.deepEqual(f.transfers.map(m=>m.id),[1]);
});

test("a conflict inside a footprint requires reviewing the source and cannot split it",async t=>{
  const f=fixture(t),ticket=await f.survey();
  hoverCards(f,{1:["Berry"],2:["Dust"],4:["Dust"]});
  const footprints=[{cell:1,width:2,height:1}];
  const out=await f.call({...triage,ticket,footprints,routes});
  assert.equal(out.state,"triaged");
  assert.deepEqual(out.review,[1]);
  assert.deepEqual(out.matched,{ore:[4]});
  assert.deepEqual(out.footprints,footprints);
  const args={mode:"plan",ticket:out.ticket,routes};
  assert.equal((await f.call(args)).state,"review");
  await assert.rejects(f.call({...args,footprints:[]}),/footprint/i);
  const plan=await f.call({...args,labels:[labels[0]]});
  assert.deepEqual(plan.groups,{blue:[4],red:[1]});
  assert.equal(plan.learned,0);
  assert.deepEqual(f.transfers,[]);
});

test("an earlier skip also shields the rest of a footprint during a subsequent triage",async t=>{
  const f=fixture(t),ticket=await f.survey();
  await f.call({mode:"plan",ticket,skip:[2]});
  const n=f.inputs.length;
  hoverCards(f,{1:["Berry"],2:["Berry"],4:["Dust"]});
  const footprints=[{cell:1,width:2,height:1}];
  const out=await f.call({...triage,ticket,footprints,overrides:[{tab:"red",cells:[4]}]});
  assert.equal(out.state,"planned");
  assert.deepEqual(out.held,[1,2]);
  assert.deepEqual(out.groups,{red:[4]});
  assert.equal(f.inputs.length-n,2);
  const done=await f.call({mode:"run",ticket:out.ticket});
  assert.deepEqual([done.done,done.remaining],[[4],[1,2]]);
});

test("triage rejects invalid one-off destinations before hovering and reports newly detected restrictions",async t=>{
  const f=fixture(t),ticket=await f.survey(),n=f.inputs.length;
  hoverCards(f,{1:["Berry","Personal delivery"],2:["Dust"]});
  const args={...triage,ticket,skip:[4],routes};
  for(const cells of [[2,2],[4],[6]]){
    await assert.rejects(f.call({...args,overrides:[{tab:"red",cells}]}),/override/i);
  }
  assert.equal(f.inputs.length,n);
  const overrides=[{tab:"blue",cells:[1]}];
  const out=await f.call({...args,overrides});
  assert.deepEqual([out.state,out.held,out.protected],["triaged",[1,4],[1]]);
  const next={mode:"plan",ticket:out.ticket,routes};
  await assert.rejects(f.call({...next,overrides}),/override/i);
  const ready=await f.call(next);
  assert.deepEqual(ready.groups,{blue:[2]});
  const done=await f.call({mode:"run",ticket:ready.ticket});
  assert.deepEqual([done.done,done.remaining],[[2],[1,4]]);
});

test("triage rejects read-only use, absent empty references, invalid watch and moved windows",async t=>{
  assert.throws(()=>readOnly.parse({...triage,name:"backpack"}));
  const f=fixture(t);
  f.io.origin=[1,2];
  const start=await f.call({mode:"inspect",layout});
  assert.equal((await f.call({...triage,ticket:start.ticket})).state,"need_empty");
  const {ticket}=await f.call(initial);
  f.io.origin=[2,2];
  await assert.rejects(f.call({...triage,ticket}),/again/);
  f.io.origin=[1,2];
  await assert.rejects(f.call({...triage,ticket,watch:rect(0,2,165,25)}),/area/);
  await assert.rejects(f.call({mode:"plan",ticket}),/again/);
  assert.deepEqual(f.inputs,[]);
});

test("a missing tab preserves surveyed results for a new tab survey without issuing a run ticket",async t=>{
  const f=fixture(t);
  hoverCards(f,{1:["Berry"],2:["Dust"]});
  const {ticket}=await f.call(initial);
  const out=await f.call({...triage,ticket,skip:[4],routes});
  assert.equal(out.state,"triaged");
  assert.deepEqual(out.missingTabs,["red","blue"]);
  assert.deepEqual(out.matched,{food:[1],ore:[2]});
  const surveyed=await f.call({mode:"survey",ticket:out.ticket,tabs});
  const ready=await f.call({mode:"plan",ticket:surveyed.ticket,routes});
  assert.deepEqual(ready.held,[4]);
  assert.deepEqual(ready.groups,{blue:[2],red:[1]});
  assert.deepEqual(f.transfers,[]);
});

test("50 cards use one compact survey, one protected slot, and no LLM or game process",async t=>{
  const {call,io,inputs,transfers}=fixture(t);
  const width=336,height=164,storage=Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]));
  const large={...layout,grid:{x:80,y:40,pitch:20,columns:12,rows:6}};
  const fill=(box,value)=>{
    for(let y=box.y;y<box.y+box.height;y++){
      const start=4*(width*y+box.x);
      storage.fill(Buffer.from([value,value,value,255]),start,start+4*box.width);
    }
  };
  for(const [box,n] of [[layout.heads[0].region,10],[layout.heads[1].region,20],
    [layout.tab,50],[layout.controls,30]])fill(box,n);
  for(let i=0;i<50;i++)fill(rect(83+i%12*20,43+Math.floor(i/12)*20,14,14),i+40);
  let hovered=0,tick=0;
  Object.assign(io.live,{width,height});
  const sent=io.call;
  io.call=async(name,args)=>{
    const r=await sent(name,args);
    if(name==="game_input"){
      const {x,y}=args.input;
      hovered=x<80?0:1+(x-90)/20+(y-50)/20*12;
    }
    return r;
  };
  io.now=()=>tick;
  io.wait=ms=>{tick+=ms};
  io.sharp=sharp;
  io.frame=()=>{
    fill(rect(5,40,70,80),0);
    if(hovered){
      fill(rect(6,42,64,hovered===37?58:44),64);
      for(let x=14;x<61;x+=6)fill(rect(x,56,3,14),225);
    }
    return {width,height,data:Buffer.from(storage)};
  };
  const raw=[];
  io.ocr=async png=>{
    const {height}=await sharp(png).metadata();
    const lines=height>90?["Dust","Personal delivery"]:["Dust","Synthetic merchandise"];
    raw.push(lines);
    return lines.map((text,i)=>({text,bbox:{x:10,y:15+i*22,width:84,height:12}}));
  };
  const {ticket}=await call({mode:"inspect",layout:large,empty:72});
  const output=await call({...triage,ticket,watch:rect(0,30,80,102),compact:true});
  assert.equal(output.state,"triaged",JSON.stringify(output));
  assert.deepEqual(output.protected,[37]);
  assert.deepEqual(output.matched.ore,Array.from({length:50},(_,i)=>i+1).filter(id=>id!==37));
  assert.equal(output.metrics.verified,50);
  assert.equal(inputs.length,100);
  assert.ok(inputs.every(i=>i.action==="hover"));
  assert.deepEqual(transfers,[]);
  assert.equal(raw.length,50);
  const bytes=value=>Buffer.byteLength(JSON.stringify(value));
  assert.ok(bytes(output)<bytes(raw));
  t.diagnostic("Synthetic 50-card OCR rows "+bytes(raw)+" bytes, triage reply "+bytes(output)+" bytes. JSON only.");
});
