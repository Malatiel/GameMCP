import assert from "node:assert/strict";
import test from "node:test";
import {execFile} from "node:child_process";
import {promisify} from "node:util";
import {
  copyFileSync,linkSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,
  rmSync,symlinkSync,utimesSync,writeFileSync
} from "node:fs";
import {dirname,join,resolve} from "node:path";
import {openProfiles,plainJsonObject} from "./profile-store.mjs";

const run=promisify(execFile);
const work=resolve(import.meta.dirname,".work");
const cli=["--permission","--allow-fs-read=.","--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw"];
function fixture(t) {
  mkdirSync(work,{recursive:true});
  const cwd=mkdtempSync(join(work,"profile-test-"));
  t.after(()=>{
    assert.equal(dirname(cwd),work);
    assert.ok(lstatSync(cwd).isDirectory());
    rmSync(cwd,{recursive:true,force:true});
  });
  const directory=join(cwd,"profiles");
  mkdirSync(directory);
  const open=name=>openProfiles(name,{directory});
  const store=open("Demo.exe");
  const path=join(directory,store.game+".json");
  return {cwd,directory,open,store,path};
}

test("reopening in another process finds the same game and enforces a single revision",async t=>{
  const {cwd,directory,open,store}=fixture(t);
  assert.match(store.game,/^[a-f0-9]{64}$/);
  assert.equal(open("DEMO").game,store.game);
  assert.deepEqual(store.read(),{revision:"",data:null});
  copyFileSync(new URL("./profile-store.mjs",import.meta.url),join(cwd,"profile-store.mjs"));
  const child=async (id,write=true)=>{
    const script=`
      const s=require("./profile-store.mjs").openProfiles("DEMO.exe");
      const result=s.commit("",{id:${id}});
      console.log(JSON.stringify(result));`;
    const flags=write?[...cli,"--allow-fs-write=./profiles"]:cli;
    const {stdout}=await run(process.execPath,[...flags,"-e",script],{cwd,windowsHide:true});
    return JSON.parse(stdout);
  };
  assert.equal((await child(0,false)).ok,false);
  const attempts=await Promise.all([child(1),child(2)]);
  assert.equal(attempts.filter(x=>x.ok).length,1);
  const index=attempts.findIndex(x=>x.ok);
  assert.deepEqual(store.read(),{revision:attempts[index].revision,data:{id:index+1}});
  assert.deepEqual(open("Demo-2").read(),{revision:"",data:null});
  assert.deepEqual(readdirSync(directory),[store.game+".json"]);
});

test("stale writers cannot replace a profile, including when its content returns to an old value",t=>{
  const {store}=fixture(t);
  const first=store.commit("",{n:1});
  assert.ok(first.ok);
  const second=store.commit(first.revision,{n:2});
  assert.ok(second.ok);
  const third=store.commit(second.revision,{n:1});
  assert.ok(third.ok);
  assert.notEqual(third.revision,first.revision);
  const stale=store.commit(first.revision,{n:4});
  assert.equal(stale.ok,false);
  assert.match(stale.warning,/conflict/);
  assert.deepEqual(store.read(),{revision:third.revision,data:{n:1}});
});

test("malformed, oversized and swapped files fail closed and retain the original bytes",t=>{
  const {path,open,store,directory}=fixture(t);
  const other=open("Elsewhere");
  const alien=other.commit("",{n:99});
  assert.ok(alien.ok);
  assert.ok(store.commit("",{n:1}).ok);
  const altered=readFileSync(path,"utf8").replace('"n":1','"n":8');
  for(const entry of [altered,"{",readFileSync(join(directory,other.game+".json"),"utf8"),"x".repeat(2097153)]) {
    writeFileSync(path,entry);
    const result=store.read();
    assert.ok(result.warning);
    assert.equal(result.data,null);
    assert.equal(store.commit(result.revision,{n:2}).ok,false);
    assert.equal(readFileSync(path,"utf8"),entry);
  }
  assert.equal(readdirSync(directory).length,2);
});

test("refuses unserializable or oversized data and leaves a concurrent writer alone",t=>{
  const {store,directory}=fixture(t);
  const data={hud:["Меню",2],ok:true};
  const rev=store.commit("",data);
  assert.ok(rev.ok);
  const cycle={};cycle.self=cycle;
  for(const item of [cycle,null,[],{n:undefined},{n:NaN},{n:Infinity},{c:1n},
    {n:"А".repeat(1048576)},JSON.parse('{"__proto__":{}}')])
    assert.equal(store.commit(rev.revision,item).ok,false);
  const pending=join(directory,store.game+".pending");
  writeFileSync(pending,"writer");
  const refused=store.commit(rev.revision,{n:2});
  assert.ok(!refused.ok&&refused.warning);
  assert.equal(readFileSync(pending,"utf8"),"writer");
  assert.deepEqual(store.read(),{revision:rev.revision,data});
});

test("commits reject serialization hooks and silently discarded fields before touching the profile",t=>{
  const {store,path}=fixture(t);
  const saved=store.commit("",{n:1});
  assert.ok(saved.ok);
  const original=readFileSync(path);
  let invoked=false;
  const hook=()=>{invoked=true;return {}};
  const invalid=[
    {get field(){return hook()}},{nested:{toJSON:hook}},{nested:new Proxy({},{ownKeys:hook})},
    {nested:new Date(0)},{[Symbol()]:1},Object.defineProperty({},"hidden",{value:1}),
    {list:Object.assign([1],{extra:true})},{list:new Array(2)}
  ];
  for(const entry of invalid)assert.equal(store.commit(saved.revision,entry).ok,false);
  assert.equal(invoked,false);
  assert.deepEqual(readFileSync(path),original);
});

test("the byte limit includes the envelope and bounds repeated references before serialization",t=>{
  const {store,path}=fixture(t);
  const first=store.commit("",{label:""});
  assert.ok(first.ok);
  const free=2*1024*1024-lstatSync(path).size;
  const label="Я".repeat(Math.floor(free/2))+"x".repeat(free%2);
  const full=store.commit(first.revision,{label});
  assert.ok(full.ok);
  assert.equal(lstatSync(path).size,2*1024*1024);
  assert.equal(store.commit(full.revision,{label:label+"x"}).ok,false);
  let shared={sample:"x".repeat(4096)};
  for(let i=0;i<10;i++)shared={a:shared,b:shared};
  const budget={left:2*1024*1024};
  assert.equal(plainJsonObject(shared,budget),false);
  assert.ok(budget.left<0);
  assert.equal(store.commit(full.revision,shared).ok,false);
  assert.deepEqual(store.read(),{revision:full.revision,data:{label}});
});

test("missing and linked directories and files cannot redirect the store",t=>{
  const {cwd,path,store,directory,open}=fixture(t);
  const junction=join(cwd,"linked");
  symlinkSync(directory,junction,"junction");
  const outside=join(cwd,"unrelated");
  writeFileSync(outside,"unchanged");
  linkSync(outside,path);
  for(const candidate of [store,open("../escape"),open("x\\y"),open(""),
    openProfiles("test",{directory:junction}),openProfiles("test",{directory:join(cwd,"missing")})]){
    assert.ok(candidate.read().warning);
    assert.equal(candidate.commit("",{value:true}).ok,false);
  }
  assert.deepEqual(readdirSync(directory),[store.game+".json"]);
  assert.equal(readFileSync(outside,"utf8"),"unchanged");
});

test("same executable with two explicit profiles does not share state",t=>{
  const {directory,store,open}=fixture(t);
  const a=openProfiles("Demo.exe",{directory,profile:"steam"});
  const b=openProfiles("Demo.exe",{directory,profile:"offline"});
  assert.notEqual(a.game,open("demo-steam").game);
  assert.notEqual(a.game,store.game);
  assert.ok(a.commit("",{n:1}).ok&&b.commit("",{n:2}).ok);
  assert.deepEqual(a.read().data,{n:1});
  assert.deepEqual(b.read().data,{n:2});
  assert.equal(store.read().data,null);
  for(const profile of ["../app","A","x".repeat(33),null]) {
    const invalid=openProfiles("Demo.exe",{directory,profile});
    assert.ok(invalid.read().warning);
    assert.ok(invalid.maintenance({apply:true}).warning);
  }
});

const day=86400000;
const now=Date.UTC(2026,11,19);
function stamp(file,days) {
  const date=new Date(now-days*day);
  utimesSync(file,date,date);
}
test("90-day maintenance is a preview by default and ignores active, recent, invalid, foreign and linked files",t=>{
  const {directory,store,path,open,cwd}=fixture(t);
  const old=open("Old"),recent=open("Recent"),broken=open("Broken"),linked=open("Linked");
  const file=profile=>join(directory,profile.game+".json");
  for(const candidate of [store,old,recent,linked]){
    assert.ok(candidate.commit("",{screens:[]}).ok);
    stamp(file(candidate),candidate===recent?89:90);
  }
  const alien=join(directory,"notes.txt");
  writeFileSync(alien,"unrelated");
  writeFileSync(file(broken),'{"format":1,"data":{}}');
  stamp(alien,200);
  stamp(file(broken),120);
  linkSync(file(linked),join(cwd,"linked"));
  const bytes=lstatSync(path).size;
  const before=readdirSync(directory);
  assert.deepEqual(store.maintenance({now}),{ageDays:90,maxBytes:32*1024*1024,count:3,
    bytes:bytes*3,eligible:1,eligibleBytes:bytes,removed:0,freed:0,skipped:2});
  assert.deepEqual(readdirSync(directory),before);
  assert.equal(store.maintenance({now,apply:"true"}).removed,0);
  assert.equal(store.maintenance({now:-1,apply:true}).removed,0);
  const applied=store.maintenance({now,apply:true});
  assert.deepEqual([applied.removed,applied.freed,applied.skipped],[1,bytes,2]);
  assert.deepEqual(readdirSync(directory),before.filter(n=>n!==old.game+".json"));
  assert.deepEqual(store.read().data,{screens:[]});
  assert.equal(store.maintenance({now}).eligible,0);
});

test("the restricted host can clean profiles without write permission to other paths",async t=>{
  const {cwd,directory,store,open}=fixture(t);
  const old=open("Previous");
  assert.ok(old.commit("",{n:2}).ok);
  assert.ok(store.commit("",{n:1}).ok);
  stamp(join(directory,old.game+".json"),100);
  copyFileSync(new URL("./profile-store.mjs",import.meta.url),join(cwd,"profile-store.mjs"));
  const script=`
    const s=require("./profile-store.mjs").openProfiles("Demo");
    const result=s.maintenance({now:${now},apply:true});
    const hostWritable=process.permission.has("fs.write",require("node:path").resolve("profile-store.mjs"));
    console.log(JSON.stringify({result,hostWritable}));`;
  const {stdout}=await run(process.execPath,[...cli,"--allow-fs-write=./profiles","-e",script],{cwd,windowsHide:true});
  const {result,hostWritable}=JSON.parse(stdout);
  assert.equal(hostWritable,false);
  assert.equal(result.removed,1);
  assert.equal(old.read().data,null);
  assert.deepEqual(store.read().data,{n:1});
});

test("maintenance cannot evict a busy or interrupted writer",t=>{
  const {directory,open,store}=fixture(t);
  const busy=open("Busy");
  assert.ok(busy.commit("",{n:12}).ok);
  stamp(join(directory,busy.game+".json"),100);
  const pending=join(directory,busy.game+".pending");
  writeFileSync(pending,"in progress");
  const result=store.maintenance({apply:true,now});
  assert.deepEqual([result.eligible,result.removed,result.skipped],[1,0,1]);
  assert.deepEqual(busy.read().data,{n:12});
  assert.equal(readFileSync(pending,"utf8"),"in progress");
});

test("the last profile expires only when the host explicitly allows it and the full age has elapsed",t=>{
  const {store,path}=fixture(t);
  assert.ok(store.commit("",{items:3}).ok);
  stamp(path,89);
  assert.equal(store.maintenance({now,apply:true,includeExpiredSelf:true}).eligible,0);
  stamp(path,90);
  assert.equal(store.maintenance({now,apply:true}).removed,0);
  assert.equal(store.maintenance({now,apply:true,includeExpiredSelf:"true"}).removed,0);
  assert.equal(store.maintenance({now,includeExpiredSelf:true}).eligible,1);
  assert.deepEqual(store.read().data,{items:3});
  assert.equal(store.maintenance({now,apply:true,includeExpiredSelf:true}).removed,1);
  assert.deepEqual(store.read(),{revision:"",data:null});
});

test("over 32 MiB only the oldest unprotected profile is needed to satisfy quota",t=>{
  const {directory,store,open}=fixture(t);
  const data={sample:"x".repeat(2_000_000)};
  for(let i=0;i<17;i++){
    const profile=i===0?store:open("Game"+i);
    assert.ok(profile.commit("",data).ok);
    stamp(join(directory,profile.game+".json"),20-i);
  }
  const result=store.maintenance({now,apply:true,includeExpiredSelf:true});
  assert.ok(result.bytes>result.maxBytes&&result.bytes-result.freed<=result.maxBytes);
  assert.deepEqual([result.count,result.eligible,result.removed,result.skipped],[17,1,1,0]);
  assert.ok(store.read().revision);
  assert.equal(open("Game1").read().data,null);
  assert.ok(open("Game2").read().revision);
});
