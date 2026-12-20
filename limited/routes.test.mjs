import test from "node:test";
import assert from "node:assert/strict";
import {runFlow} from "./flow.mjs";
import {planRoute} from "./routes.mjs";

const route={name:"open.items",scheme:"keyboard-mouse.wasd"};
const region={x:11,y:21,width:105,height:205};
const steps=[{label:"Pouch",expect:"Stash",action:"open.pouch",region},
  {label:"Materials",expect:"Storage",action:"open.materials",region}];
const args={route,mode:"navigate",steps,language:"en-US"};
function fixture(){
  let data,revision=0;
  const profiles={game:"g1",read:()=>({revision,data:structuredClone(data)}),commit(rev,row){
    assert.equal(rev,revision);revision++;data=structuredClone(row);return {ok:true};
  }};
  const io={profiles,width:920,height:720,patch:"0123456789abcdef"};
  return {io,read:()=>data};
}
function game(labels){
  const clicks=[];
  async function invoke(n,a){
    if(n==="game_fast"&&a.mode==="study")return {hash:"frame",profile:{state:"known"}};
    if(n==="game_fast"&&a.mode==="events")return a.after?{state:"changed"}:{hash:"base"};
    if(n==="game_read")return {lines:labels.shift().map(x=>[123,21,x])};
    if(n==="game_input")clicks.push(a.input.label);
    return {};
  }
  return {clicks,invoke};
}
const fresh=()=>[["Pouch"],["Stash"],["Materials"],["Storage"]];

const chart={scheme:"keyboard-mouse.wasd",adaptive:true};
const query=(from,to,scope=chart)=>({mode:"path",language:"en-US",route:{...scope,from,to}});
async function teach(io,name,from,to,actions,scope=chart){
  const steps=actions.map((action,i)=>({action,label:"Entry "+i,anchor:"Context "+i,expect:"Destination "+i}));
  const view=game(steps.flatMap(s=>[[],[s.anchor,s.label],[s.expect]]));
  const result=await runFlow({mode:"navigate",language:"en-US",route:{...scope,name,from,to},steps},view.invoke,io);
  assert.equal(result.state,"complete",result.reason);
  assert.equal(result.route.state,"learned");
  assert.deepEqual(view.clicks,steps.map(s=>s.label));
  return {name,proof:result.route.proof,actions};
}

test("path minimizes verified clicks across directed routes, is read only and returns replayable proofs",async()=>{
  const {io,read}=fixture();
  const start="source.screen",middle="gear.screen",end="supply.screen";
  const a=await teach(io,"open.gear",start,middle,["open.pouch"]);
  const b=await teach(io,"open.items",middle,end,["open.storage"]);
  await teach(io,"round.trip",middle,start,["go.back"]);
  await teach(io,"longer",start,end,["open.a","open.b","open.c"]);
  const before=JSON.stringify(read());
  assert.doesNotMatch(before,/source\.screen|gear\.screen|supply\.screen|Entry |Destination |Context /);
  let calls=0;
  const lookup=q=>runFlow(q,()=>{calls++},{...io,width:1280,height:960});
  const out=await lookup(query(start,end));
  assert.equal(out.state,"known");
  assert.equal(out.cost,2);
  assert.deepEqual(out.path,[a,b]);
  assert.equal((await lookup(query(end,start))).state,"unknown");
  const here=await lookup(query(end,end));
  assert.equal(here.cost,0);
  assert.deepEqual(here.path,[]);
  assert.equal(calls,0);
  assert.equal(JSON.stringify(read()),before);
  for(const {name,proof} of out.path){
    const visit=game([[],["Entry 0","Context 0"],["Destination 0"]]);
    const result=await runFlow({mode:"navigate",route:{...chart,name,proof},language:"en-US"},visit.invoke,io);
    assert.equal(result.route.state,"reused");
    assert.deepEqual(visit.clicks,["Entry 0"]);
  }
  assert.deepEqual((await lookup(query(start,end))).path,[a,b]);
  const direct=await teach(io,"direct",start,end,["open.d"]);
  assert.deepEqual((await lookup(query(start,end))).path,[direct]);
});

test("path ignores incompatible, stale and failed edges and refuses corrupted endpoint metadata",async()=>{
  const {io,read}=fixture();
  const noInput=()=>assert.fail("No input expected");
  const q=query("bridge","cargo");
  const fixed={scheme:chart.scheme};
  const a=await teach(io,"ship.items","bridge","cargo",["tap"],fixed);
  const lookup=(arg,extra={})=>runFlow(arg,noInput,{...io,...extra});
  const fixedQ=query("bridge","cargo",fixed);
  assert.equal((await lookup(q)).state,"unknown");
  assert.deepEqual((await lookup(fixedQ)).path,[a]);
  for(const extra of [{height:600},{patch:"different"},{profiles:{...io.profiles,game:"other"}}])
    assert.equal((await lookup(fixedQ,extra)).state,"unknown");
  for(const arg of [{...fixedQ,language:"ru-RU"},query("bridge","cargo",{scheme:"keyboard-mouse.click"})])
    assert.equal((await lookup(arg)).state,"unknown");
  const replay={mode:"navigate",route:{...fixed,name:a.name,proof:a.proof},language:"en-US"};
  const already=game([["Destination 0"]]);
  assert.equal((await runFlow(replay,already.invoke,io)).state,"stopped");
  assert.deepEqual(already.clicks,[]);
  const bad={...fixedQ,mode:"navigate",route:{...fixedQ.route,name:"failed"},
    steps:[{label:"Cargo",expect:"Supplies",action:"find"}]};
  assert.equal((await runFlow(bad,game([[],["Cargo"],["Other"]]).invoke,io)).state,"stopped");
  assert.equal(read().routes.length,1);
  read().routes[0].edge.to="b".repeat(24);
  assert.equal((await lookup(fixedQ)).state,"stopped");
  assert.equal((await lookup(replay)).state,"stopped");
  const separate=fixture();
  await teach(separate.io,"ship.items","bridge","cargo",["tap"]);
  separate.read().routes[0].at-=31*86400000;
  assert.equal((await runFlow(q,noInput,separate.io)).state,"unknown");
});

test("invalid graph requests fail before input and an extension changes the destination only on success",async()=>{
  const {io}=fixture();
  const q=query("bridge","cargo");
  const a=await teach(io,"ship.items","bridge","cargo",["tap"]);
  let calls=0;
  const run=args=>runFlow(args,()=>{calls++},io);
  const extend={mode:"navigate",language:"en-US",route:{...chart,name:a.name,proof:a.proof,extend:true,
    from:"bridge",to:"storage"},steps:[{action:"open.more",label:"More",expect:"Items"}]};
  for(const args of [{mode:"path"},{...q,route:chart},{...q,steps},
    {...q,route:{...q.route,proof:a.proof}},{...q,route:{...q.route,from:"raw UI text"}},
    {...extend,route:{...extend.route,from:"other"}},{...extend,route:{...extend.route,to:undefined}},
    {...extend,route:{...extend.route,proof:undefined,extend:false,from:"storage"}}])
    assert.equal((await run(args)).state,"stopped");
  assert.equal(calls,0);
  assert.deepEqual((await run(q)).path,[a]);
  const view=game([["Destination 0"],[],["More"],["Items"]]);
  const result=await runFlow(extend,view.invoke,io);
  assert.equal(result.route.state,"extended");
  assert.equal((await run(q)).state,"unknown");
  assert.deepEqual((await run(query("bridge","storage"))).path,[
    {name:a.name,proof:result.route.proof,actions:["tap","open.more"]}]);
});

test("an explicitly pinned navigation sequence resolves both labels from live OCR on every step",async()=>{
  const {io,read}=fixture();
  const first=await runFlow(args,game(fresh()).invoke,io);
  assert.equal(first.route.state,"learned");
  assert.doesNotMatch(JSON.stringify(read()),/Pouch|Stash|Materials|Storage/);
  const retry={...args,steps:undefined,route:{...route,proof:first.route.proof}};
  let live=game(fresh());
  const second=await runFlow(retry,live.invoke,io);
  assert.equal(second.route.state,"reused");
  assert.deepEqual(live.clicks,["Pouch","Materials"]);
  for(const [changes,patch] of [[{scheme:"keyboard-mouse.click"}],[{proof:"0".repeat(24)}],[{},"x"]]){
    live=game(fresh());
    const r=await runFlow({...retry,route:{...retry.route,...changes}},live.invoke,{...io,patch:patch??io.patch});
    assert.equal(r.state,"stopped");
    assert.equal(live.clicks.length,0);
  }
  for(const [observed,expected] of [[[["Pouch","Pouch"]],0],[[["Pouch"],["Closed"]],1]]){
    const changed=game(observed);
    assert.equal((await runFlow(retry,changed.invoke,io)).state,"stopped");
    assert.equal(changed.clicks.length,expected);
  }
  read().routes[0].list[0].area[0]++;
  assert.equal((await runFlow(retry,game(fresh()).invoke,io)).state,"stopped");
});
test("failed navigation does not teach a partial route, including interrupted foreground",async()=>{
  const {io,read}=fixture();
  const failure=await runFlow(args,game([["Pouch"],["Closed"]]).invoke,io);
  assert.equal(failure.state,"stopped");
  assert.equal(read(),undefined);
  const r=await runFlow(args,game(fresh()).invoke,{...io,check(){throw Error("Focus changed")}});
  assert.equal(r.state,"stopped");
  assert.equal(read(),undefined);
});
test("batch reuses only filter sequence and the fresh caller budget, expires after inactivity",()=>{
  const {io,read}=fixture();
  const batch={mode:"batch",filters:["rings","staves"],route,build:{ex:10,gold:7000}};
  const {proof}=planRoute(batch,io).success();
  const replay={mode:"batch",route:{...route,proof},build:{ex:1,gold:3434}};
  const again=planRoute(replay,io);
  assert.deepEqual(again.args.filters,batch.filters);
  assert.deepEqual(again.args.build,replay.build);
  assert.doesNotMatch(JSON.stringify(read()),/gold|7000/);
  read().routes[0].at-=31*86400000;
  assert.throws(()=>planRoute(replay,io),/fresh/);
});
test("bad batches fail before reading or clicking",async()=>{
  for(const changes of [{filters:["rings","rings"]},{filters:["rings","staves"],pages:6},{filters:["visible","rings"]},{filter:"rings"},{filters:["buy"]}]){
    let calls=0;
    const r=await runFlow({mode:"batch",...changes},async()=>{calls++});
    assert.equal(r.state,"stopped");assert.equal(calls,0);
  }
});

test("teaches an on-screen route incrementally, plans without input and re-finds text at a different resolution",async()=>{
  const {io,read}=fixture();
  const portable={name:"ship.navigation",scheme:"keyboard-mouse",adaptive:true};
  const plan={mode:"plan",language:"en-US",route:portable};
  const first={...plan,mode:"navigate",steps:[{action:"open.systems",label:"Systems",anchor:"Bridge",expect:"Thrusters"}]};
  const second={action:"open.power",label:"Thrusters",expect:"Power",region:{x:46,y:72,width:460,height:360}};
  const noInput=()=>assert.fail("Lookup should not invoke game tools");
  assert.equal((await runFlow(plan,noInput,io)).state,"unknown");
  const init=game([[],["Bridge","Systems"],["Thrusters"]]);
  const r=await runFlow(first,init.invoke,io);
  assert.deepEqual(init.clicks,["Systems"]);
  const extend={...first,route:{...portable,proof:r.route.proof,extend:true},steps:[second]};
  const wrong=game([["Storage"]]);
  assert.equal((await runFlow(extend,wrong.invoke,io)).state,"stopped");
  assert.equal(wrong.clicks.length,0);
  const actual=game([["Thrusters"],[],["Thrusters"],["Power"]]);
  const s=await runFlow(extend,actual.invoke,io);
  assert.equal(s.route.state,"extended");
  assert.deepEqual(actual.clicks,["Thrusters"]);
  assert.doesNotMatch(JSON.stringify(read()),/Bridge|Thrusters|Power/);
  const resized={...io,width:1840,height:1440};
  const found=await runFlow(plan,noInput,resized);
  assert.deepEqual(found.actions,["open.systems","open.power"]);
  for(const changed of [{profiles:{...io.profiles,game:"different"}},{patch:"ffff000011112222"}]){
    assert.equal((await runFlow(plan,noInput,{...resized,...changed})).state,"unknown");
  }
  const replay={...plan,mode:"navigate",route:{...portable,proof:found.proof}};
  const visit=game([[],["Systems","Bridge"],["Thrusters"],[],["Thrusters"],["Power"]]);
  const areas=[];
  const out=await runFlow(replay,async(n,a)=>{
    if(n==="game_read")areas.push(a.region);
    return visit.invoke(n,a);
  },resized);
  assert.equal(out.route.state,"reused");
  assert.deepEqual(areas[1],{x:0,y:0,width:1840,height:1440});
  assert.deepEqual(areas[4],{x:92,y:144,width:920,height:720});
  assert.deepEqual(visit.clicks,["Systems","Thrusters"]);
  for(const rows of [[["Thrusters"]],[[],["Systems"]],[[],["Bridge","Systems","Systems"]]]){
    const unsafe=game(rows);
    assert.equal((await runFlow(replay,unsafe.invoke,resized)).state,"stopped");
    assert.equal(unsafe.clicks.length,0);
  }
});
