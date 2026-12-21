import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {forgetGame} from "./forget-game.mjs";
import {openProfiles} from "./profile-store.mjs";
import {openMemoryStore} from "./memory-store.mjs";

function fixture(t){
  const cwd=mkdtempSync(join(tmpdir(),"gamemcp-forget-"));
  const directory=join(cwd,"out-fast","profiles");
  mkdirSync(directory,{recursive:true});
  const files=["forget-game.mjs","profile-store.mjs","skill-store.mjs","routes.mjs","skill-library.mjs","memory-store.mjs"];
  t.after(()=>{
    for(const name of readdirSync(directory)){
      assert.match(name,/^(memory\.sqlite(-journal)?|[a-f0-9]{64}\.json)$/);
      unlinkSync(join(directory,name));
    }
    rmdirSync(directory);
    rmdirSync(join(cwd,"out-fast"));
    for(const name of files)unlinkSync(join(cwd,name));
    rmdirSync(cwd);
  });
  for(const name of files)copyFileSync(join(import.meta.dirname,name),join(cwd,name));
  const cli=(...args)=>JSON.parse(execFileSync(process.execPath,[
    "--permission","--allow-fs-read="+cwd,...(args.includes("--apply")?["--allow-fs-write="+directory]:[]),
    "forget-game.mjs","--exe","Simulator.exe","--profile","slot-a",...args
  ],{cwd,encoding:"utf8",windowsHide:true,timeout:5000}));
  function memory(profile,fn){
    const store=openMemoryStore(profile.game,{directory});
    try{return fn(store)}finally{store.close()}
  }
  const open=(profile="",exe="Simulator.exe")=>openProfiles(exe,{directory,profile});
  return {directory,cli,memory,open};
}

test("forget-game previews and removes only the named profile's memory even without a JSON cache",t=>{
  const {directory,cli,memory,open}=fixture(t);
  const slot=open("slot-a"),other=open(),anotherGame=open("slot-a","Another.exe");
  const summary={mode:"preview",profile:slot.game.slice(0,12),json:false,routes:0,subjects:0};
  assert.deepEqual(cli(),summary);
  assert.deepEqual(cli("--apply"),{...summary,mode:"removed"});
  assert.deepEqual(readdirSync(directory),[]);

  const character="a".repeat(24),world="b".repeat(24);
  for(const p of [slot,other,anotherGame])memory(p,s=>{
    assert.ok(s.commit(character,0,{hp:42}).ok);
    assert.ok(s.commit(world,0,{weather:"rain"}).ok);
  });
  const before=cli();
  assert.deepEqual(before,{...summary,subjects:2});
  assert.deepEqual(memory(slot,s=>s.load(character).data),{hp:42});
  assert.deepEqual(cli("--apply"),{...before,mode:"removed"});
  assert.deepEqual(cli(),summary);
  assert.equal(memory(slot,s=>s.status().subjects),0);
  for(const p of [other,anotherGame])memory(p,s=>{
    assert.deepEqual(s.load(character).data,{hp:42});
    assert.deepEqual(s.load(world).data,{weather:"rain"});
  });
  assert.deepEqual(readdirSync(directory),["memory.sqlite"]);
});

test("forget-game validates the memory database before deleting any JSON cache",t=>{
  const {directory,open}=fixture(t),slot=open("slot-a");
  const args={exe:"Simulator.exe",profile:"slot-a"};
  const saved=slot.commit("",{schema:1,screens:[]});
  assert.ok(saved.ok);
  const file=join(directory,"memory.sqlite");
  for(const payload of ["unrelated data",""]){
    writeFileSync(file,payload);
    for(const apply of [false,true]){
      assert.throws(()=>forgetGame({...args,apply},directory),/unavailable/);
      assert.equal(readFileSync(file,"utf8"),payload);
      assert.equal(slot.read().revision,saved.revision);
    }
  }
});
