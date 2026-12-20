import assert from "node:assert/strict";
import test from "node:test";
import {lstatSync,mkdirSync,mkdtempSync,rmSync} from "node:fs";
import {dirname,join} from "node:path";
import {openProfiles} from "./profile-store.mjs";
import {watchProfile} from "./watch-profiles.mjs";

const load={mode:"load",name:"front",scheme:"keyboard-mouse.rts",language:"en-US"};
const probes=[{id:"stock",kind:"number",region:{x:12,y:14,width:53,height:26}}];
const rules=[{id:"full",priority:50,when:[{probe:"stock",op:"gte",value:400}]}];
const save={...load,mode:"save",probes,rules};

function fixture(t){
  const work=join(import.meta.dirname,".work");
  mkdirSync(work,{recursive:true});
  const directory=mkdtempSync(join(work,"watch-profile-test-"));
  t.after(()=>{
    assert.equal(dirname(directory),work);
    assert.ok(lstatSync(directory).isDirectory());
    rmSync(directory,{recursive:true,force:true});
  });
  const open=(exe="strategy.exe",profile="")=>openProfiles(exe,{directory,profile});
  // The host normally supplies the director's strict schema. Limit this
  // storage fixture to one known observation and an optional threshold.
  function parsePreset(preset){
    if(!Array.isArray(preset.rules))throw Error("Expected rules");
    assert.deepEqual(preset,{probes,rules:preset.rules.length?rules:[]},"Unexpected watch fields");
    return structuredClone(preset);
  }
  const profiles=open();
  const io={profiles,width:1280,height:720,patch:"0123456789abcdef",parsePreset};
  return {io,profiles,open};
}

test("reopening a watch is read-only and requires the original game, scheme, patch, language and viewport",t=>{
  const {io,profiles,open}=fixture(t);
  assert.ok(profiles.commit("",{schema:1,screens:[],characters:[],routes:[]}).ok);
  assert.deepEqual(watchProfile(save,io),{state:"saved",name:load.name,probes,rules});
  const before=profiles.read();
  assert.deepEqual(before.data.routes,[]);
  assert.deepEqual(before.data.characters,[]);
  const stored=before.data.watches[0];
  assert.deepEqual(Object.keys(stored).sort(),["at","id","probes","rules"]);
  assert.deepEqual(watchProfile(load,{...io,profiles:open("STRATEGY")}),
    {state:"loaded",name:load.name,probes,rules});
  for(const scope of [{profiles:open("racing")},{profiles:open("strategy","second")},
      {patch:"other"},{width:1366},{height:768}])
    assert.throws(()=>watchProfile(load,{...io,...scope}),/Unknown or expired/);
  for(const spec of [{name:"base"},{scheme:"gamepad"},{language:"ru-RU"}])
    assert.throws(()=>watchProfile({...load,...spec},io),/Unknown or expired/);
  assert.deepEqual(profiles.read(),before);
});

test("a new save replaces its own entry, evicts the oldest and prunes expired watches",t=>{
  const {io,profiles}=fixture(t);
  for(let i=0;i<9;i++)watchProfile({...save,name:"hud"+i},io);
  assert.equal(profiles.read().data.watches.length,8);
  assert.throws(()=>watchProfile({...load,name:"hud0"},io),/expired/);
  watchProfile({...save,name:"hud1",rules:[]},io);
  assert.deepEqual(watchProfile({...load,name:"hud1"},io).rules,[]);
  const {revision,data}=profiles.read();
  assert.equal(data.watches.length,8);
  data.watches[0].at=Date.now()-30*86400000;
  assert.ok(profiles.commit(revision,data).ok);
  assert.throws(()=>watchProfile({...load,name:"hud1"},io),/expired/);
  watchProfile({...save,name:"hud2"},io);
  assert.equal(profiles.read().data.watches.length,7);
});

test("loading revalidates untrusted rules and refuses malformed profile metadata",t=>{
  const {io,profiles}=fixture(t);
  watchProfile(save,io);
  const {revision,data}=profiles.read();
  data.watches[0].rules[0].input={action:"mouse-left",x:1,y:2};
  const edited=profiles.commit(revision,data);
  assert.ok(edited.ok);
  assert.throws(()=>watchProfile(load,io),/Unexpected watch fields/);
  data.watches.push(data.watches[0]);
  const duplicate=profiles.commit(edited.revision,data);
  assert.ok(duplicate.ok);
  assert.throws(()=>watchProfile(save,io),/malformed/);
  assert.equal(profiles.read().revision,duplicate.revision);
});

test("missing memory, mixed requests, oversized data, focus loss and stale writers fail without overwriting",t=>{
  const {io,profiles}=fixture(t);
  assert.throws(()=>watchProfile(save,{...io,profiles:undefined}),/unavailable/);
  assert.throws(()=>watchProfile({...load,probes},io),/lookup/);
  assert.throws(()=>watchProfile({...save,scheme:"keyboard-mouse."},io),/scope/);
  assert.throws(()=>watchProfile({...save,probes:[{...probes[0],click:true}]},io),/Unexpected watch fields/);
  assert.throws(()=>watchProfile(save,{...io,parsePreset:()=>({probes:Array(500).fill(probes[0]),rules})}),/oversized/);
  let checks=0;
  assert.throws(()=>watchProfile(save,{...io,check(){if(++checks===2)throw Error("Focus lost")}}),/Focus lost/);
  assert.deepEqual(profiles.read(),{revision:"",data:null});
  const other={schema:1,screens:[],routes:[]};
  assert.throws(()=>watchProfile(save,{...io,parsePreset:preset=>{
    assert.ok(profiles.commit("",other).ok);
    return io.parsePreset(preset);
  }}),/conflict/);
  assert.deepEqual(profiles.read().data,other);
});
