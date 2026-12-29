import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {linkSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openProfiles} from "./profile-store.mjs";
import {openSkillStore} from "./skill-store.mjs";
import {planRoute,routeNamespace} from "./routes.mjs";
import {runFlow} from "./flow.mjs";
import {forgetGame} from "./forget-game.mjs";

const day=86400000;
function setup(t){
  const directory=mkdtempSync(join(tmpdir(),"gamemcp-sql-"));
  const file=join(directory,"skills.sqlite");
  let delta=0;
  const handles=new Set();
  function open(name="Simulator.exe",profile=""){
    const profiles=openProfiles(name,{directory,profile});
    const skills=openSkillStore(profiles.game,{directory,clock:()=>Date.now()+delta});
    handles.add(skills);
    return {profiles,skills,patch:"0123456789abcdef",width:800,height:600};
  }
  function close(io){io.skills.close();handles.delete(io.skills)}
  t.after(()=>{
    for(const store of handles)store.close();
    for(const name of readdirSync(directory)){
      assert.match(name,/^(skills\.sqlite(-journal)?|other|[a-f0-9]{64}\.json)$/);
      unlinkSync(join(directory,name));
    }
    rmdirSync(directory);
  });
  return {open,close,file,advance(days){delta=days*day}};
}
const language="en-US",skill="inspect_equipment";
const route={name:"open.gear",from:"dashboard",to:"equipment",scheme:"keyboard-mouse"};
const teach={mode:"navigate",language,route:{...route,skill},steps:[
  {action:"inspect.gear",label:"Secret fixture text",expect:"Private slot heading"}
]};
const scope=(io,change={})=>routeNamespace({...io,game:io.profiles.game,language,...route,...change});
function virtual(){
  let clicked=false;
  return async(name,arg)=>{
    if(name==="game_fast"&&arg.mode==="events")return arg.after?{state:"changed"}:{hash:"base"};
    if(name==="game_fast"&&arg.mode==="study")return {hash:"study"};
    if(name==="game_read"){
      const text=clicked?teach.steps[0].expect:teach.steps[0].label;
      return {lines:arg.find&&![arg.find].flat().includes(text)?[]:[[80,120,text]]};
    }
    assert.equal(name,"game_input");
    assert.equal(clicked,false);
    assert.equal(arg.input.label,teach.steps[0].label);
    clicked=true;
    return {};
  };
}
test("a real SQLite graph reopens across sessions, isolates bindings and shares only aggregate suggestions",async t=>{
  const {open,close,file}=setup(t);
  const a=open();
  const prior={schema:1,screens:[],characters:[]};
  assert.ok(a.profiles.commit("",prior).ok);
  const first=await runFlow(teach,virtual(),a);
  assert.equal(first.route?.state,"learned",first.reason);
  const proof=first.route.proof;
  assert.deepEqual(a.profiles.read().data,prior);
  close(a);
  const b=open(),c=open("Other.exe"),d=open("Simulator.exe","other");
  const answer=b.skills.recall(scope(b),skill);
  assert.equal(answer.routes[0].proof,proof);
  assert.equal(answer.routes[0].stats.attempts,1);
  assert.equal(b.skills.recall(scope(b),"inspect_unit").available,0);
  for(const changes of [{width:820},{height:900},{scheme:"keyboard-mouse.alt"},{adaptive:true},
    {patch:"fedcba9876543210"},{language:"ru-RU"}])
    assert.equal(b.skills.recall(scope(b,changes),skill).available,0);
  for(const io of [c,d]){
    assert.equal(io.skills.routes().length,0);
    assert.equal(io.skills.recall(scope(b),skill).available,0);
    const shared=io.skills.suggest({genre:"arpg"});
    assert.equal(shared.suggestions[0].skill,skill);
    assert.deepEqual(shared.suggestions[0].stats,{games:1,attempts:1,successes:1});
    assert.doesNotMatch(JSON.stringify(shared),/open\.gear|inspect\.gear|proof|Simulator|Secret/);
  }
  const retry={mode:"navigate",language,route:{name:route.name,scheme:route.scheme,proof}};
  assert.equal((await runFlow(retry,virtual(),b)).route.state,"reused");
  assert.equal(b.skills.recall(scope(b),skill).routes[0].stats.successes,2);
  assert.equal((await runFlow(teach,virtual(),c)).route.state,"learned");
  assert.deepEqual(d.skills.suggest({skill}).suggestions[0].stats,{games:2,attempts:3,successes:3});
  assert.doesNotMatch(readFileSync(file).toString("utf8"),/Private slot|Secret fixture|Simulator\.exe|dashboard/);
});

test("real failed replays quarantine the edge, never store free-form errors and allow fresh revalidation",async t=>{
  const {open,file}=setup(t),io=open();
  const {proof}=planRoute(teach,io).success(100);
  const replay={mode:"navigate",language,route:{...route,proof}};
  for(let i=0;i<3;i++){
    const result=await runFlow(replay,async()=>{throw Error("Focus changed: personal text")},io);
    assert.equal(result.state,"stopped");
    assert.equal(result.metrics.inputs,0);
  }
  const lookup=()=>planRoute({mode:"plan",language,route},io).inspection;
  assert.equal(lookup().state,"quarantined");
  assert.equal(io.skills.recall(scope(io),skill).available,0);
  assert.equal(io.skills.status().quarantined,1);
  assert.equal(io.skills.status().active,0);
  assert.equal(io.skills.status().recent.find(r=>r.outcome==="focus").count,3);
  assert.throws(()=>planRoute(replay,io),/Quarantined/);
  assert.equal((await runFlow(teach,virtual(),io)).route.state,"learned");
  assert.equal(lookup().state,"known");
  assert.equal(lookup().stats.attempts,5);
  assert.equal(lookup().stats.successes,2);
  assert.doesNotMatch(readFileSync(file).toString("utf8"),/personal text/);
});

test("stale writers, changed proofs and invalid samples cannot overwrite a verified edge",t=>{
  const {open}=setup(t),io=open(),second=open();
  const old=planRoute(teach,second);
  assert.equal(planRoute(teach,io).success(150).state,"learned");
  assert.equal(old.success(100).state,"unavailable");
  const [{stats,...row}]=second.skills.routes();
  const options={scope:scope(io),expected:row.proof,ms:90};
  assert.equal(stats.totalMs,150);
  for(const changes of [{ms:-1},{skill:"run.script"},{scope:"not a namespace"},{ms:Infinity}])
    assert.equal(io.skills.save(row,{...options,...changes}).ok,false);
  assert.equal(io.skills.save({...row,code:"command"},options).ok,false);
  assert.equal(second.skills.failure({...row,reason:"raw error",ms:10}).ok,false);
  assert.equal(second.skills.failure({...row,proof:"f".repeat(24),reason:"timeout",ms:10}).ok,false);
  assert.equal(io.skills.routes()[0].stats.attempts,1);
  const fresh=planRoute({...teach,steps:[{...teach.steps[0],label:"Different"}]},io).success(12);
  assert.notEqual(fresh.proof,row.proof);
  assert.equal(second.skills.save(row,options).ok,false);
  assert.equal(second.skills.routes()[0].proof,fresh.proof);
  assert.equal(second.skills.routes()[0].stats.totalMs,12);
});

test("seven-day samples, thirty-day reuse and ninety-day removal are independent",t=>{
  const {open,advance}=setup(t),io=open(),store=io.skills;
  planRoute(teach,io).success(50);
  assert.equal(store.status().recent[0].meanMs,50);
  advance(7);
  assert.deepEqual(store.maintenance(),{samples:1,routes:0});
  assert.equal(store.routes().length,1);
  advance(30);
  assert.equal(store.routes().length,0);
  assert.equal(store.status().archived,1);
  assert.equal(store.suggest({skill}).suggestions[0].stats.successes,1);
  advance(90);
  assert.deepEqual(store.maintenance(),{samples:0,routes:1});
  assert.equal(store.status().stored,0);
  assert.equal(store.suggest({skill}).suggestions[0].stats,undefined);
});

test("a named plan reads one edge, a graph lookup covers the whole scoped set",t=>{
  const {open}=setup(t),io=open();
  for(let i=0;i<5;i++){
    const save=planRoute({...teach,route:{...teach.route,name:"visit."+i}},io).success(40);
    assert.equal(save.state,"learned");
  }
  const sizes=[];
  const observed={...io,skills:{...io.skills,routes(...args){
    const rows=io.skills.routes(...args);
    sizes.push(rows.length);
    return rows;
  }}};
  const named=planRoute({mode:"plan",language,route:{...route,name:"visit.2"}},observed).inspection;
  const graph=planRoute({mode:"path",language,route:{scheme:route.scheme,from:route.from,to:route.to}},observed).inspection;
  assert.equal(named.state,"known");
  assert.equal(graph.cost,1);
  assert.deepEqual(sizes,[1,5]);
});

test("the per-profile cap preserves the newest route and bounds recent samples",t=>{
  const {open}=setup(t),io=open(),other=open("Other.exe");
  planRoute(teach,other).success(80);
  for(let i=0;i<257;i++){
    const route={...teach.route,name:"visit."+i};
    assert.equal(planRoute({...teach,route},io).success(100).state,"learned");
  }
  const rows=io.skills.routes();
  assert.equal(rows.length,256);
  assert.ok(rows.some(r=>r.edge.name==="visit.256"));
  assert.equal(other.skills.routes().length,1);
  const row=rows[0];
  for(let i=0;i<2;i++)assert.ok(io.skills.failure({...row,ms:50,reason:"mismatch"}).ok);
  assert.equal(io.skills.status().recent.reduce((n,r)=>n+r.count,0),256);
  assert.equal(io.skills.recall(scope(io),skill).routes.length,8);
});

test("foreign databases, linked files and tampered route data are rejected",t=>{
  const {open,close,file}=setup(t);
  const foreign=new DatabaseSync(file);
  foreign.exec("CREATE TABLE unrelated(a); INSERT INTO unrelated VALUES(5)");
  foreign.close();
  const prior=readFileSync(file);
  assert.throws(()=>open(),/unavailable/);
  assert.deepEqual(readFileSync(file),prior);
  unlinkSync(file);
  const other=join(file,"..","other");
  writeFileSync(other,"owner");
  linkSync(other,file);
  assert.throws(()=>open(),/unavailable/);
  assert.equal(readFileSync(other,"utf8"),"owner");
  unlinkSync(file);
  const io=open();
  planRoute(teach,io).success(120);
  close(io);
  const db=new DatabaseSync(file);
  db.exec("UPDATE edges SET body='{}'");
  db.close();
  const broken=open();
  assert.throws(()=>planRoute({mode:"plan",language,route},broken),/unavailable/);
});

test("offline preview uses a read-only connection and refuses empty or altered skill stores",t=>{
  const {open,close,file}=setup(t),directory=join(file,".."),args={exe:"Simulator.exe"};
  const io=open(),{game}=io.profiles;
  assert.equal(planRoute(teach,io).success(45).state,"learned");
  close(io);
  const bytes=readFileSync(file);
  const writer=new DatabaseSync(file);
  try{
    writer.exec("BEGIN IMMEDIATE");
    assert.equal(forgetGame(args,directory).routes,1);
    writer.exec("ROLLBACK");
  }finally{writer.close()}
  const view=openSkillStore(game,{directory,readOnly:true});
  try{
    const [row]=view.routes();
    assert.equal(view.failure({...row,reason:"timeout",ms:50}).ok,false);
    assert.throws(()=>view.maintenance(),/unavailable/);
    assert.throws(()=>view.forget(),/unavailable/);
  }finally{view.close()}
  assert.deepEqual(readFileSync(file),bytes);

  const edit=new DatabaseSync(file);
  try{edit.exec("ALTER TABLE edges ADD COLUMN extra TEXT DEFAULT 'private'")}finally{edit.close()}
  const changed=readFileSync(file);
  assert.throws(()=>open(),/unavailable/);
  for(const payload of [changed,""]){
    writeFileSync(file,payload);
    for(const apply of [false,true]){
      assert.throws(()=>forgetGame({...args,apply},directory),/unavailable/);
      assert.deepEqual(readFileSync(file),Buffer.from(payload));
    }
  }
});

test("an invalid clock cannot expire routes or samples in any profile",t=>{
  const {open,advance}=setup(t),a=open(),b=open("Other.exe");
  for(const io of [a,b])assert.equal(planRoute(teach,io).success(45).state,"learned");
  advance(Infinity);
  assert.throws(()=>a.skills.maintenance(),/unavailable/);
  advance(0);
  for(const io of [a,b]){
    assert.equal(io.skills.routes().length,1);
    assert.equal(io.skills.status().recent[0].count,1);
  }
});

test("after a clock rollback the preview still counts every route the profile owns",t=>{
  const {open,close,file,advance}=setup(t),io=open();
  assert.equal(planRoute(teach,io).success(45).state,"learned");
  const [{stats,...row}]=io.skills.routes();
  advance(1);
  assert.ok(io.skills.save({...row,at:row.at+day},{ms:stats.totalMs,expected:row.proof,scope:scope(io)}).ok);
  advance(0);
  assert.equal(io.skills.recall(scope(io),skill).available,0);
  assert.equal(io.skills.status().active,0);
  close(io);
  const directory=join(file,".."),args={exe:"Simulator.exe"};
  const preview=forgetGame(args,directory);
  assert.equal(preview.routes,1);
  assert.equal(forgetGame({...args,apply:true},directory).routes,preview.routes);
});

test("offline removal previews first and forgets exactly one synthetic profile in both stores",t=>{
  const {open,close,file}=setup(t);
  const args={exe:"Simulator.exe",profile:"slot-b"},directory=join(file,"..");
  assert.throws(()=>forgetGame({exe:"../Simulator.exe",apply:true},directory));
  assert.equal(forgetGame(args,directory).mode,"preview");
  assert.deepEqual(readdirSync(directory),[]);
  for(const name of ["","slot-b"]){
    const io=open(args.exe,name);
    const p=io.profiles;
    const first=p.commit("",{schema:1,screens:[]});
    assert.ok(p.commit(first.revision,{schema:1,screens:[]}).ok);
    assert.equal(p.forget(first.revision).ok,false);
    planRoute(teach,io).success(45);
    close(io);
  }
  const preview=forgetGame(args,directory);
  assert.equal(preview.json,true);
  assert.equal(preview.routes,1);
  assert.deepEqual(forgetGame({...args,apply:true},directory),{...preview,mode:"removed"});
  const b=open(args.exe,args.profile),a=open();
  assert.equal(b.skills.routes().length,0);
  assert.deepEqual(b.skills.status().recent,[]);
  assert.equal(b.profiles.read().data,null);
  assert.equal(a.skills.routes().length,1);
  assert.ok(a.profiles.read().data);
  assert.equal(a.skills.suggest({skill}).suggestions[0].stats.games,1);
});
