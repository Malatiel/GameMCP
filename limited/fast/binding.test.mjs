import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openProfiles} from "../profile-store.mjs";
import {binding,orient,recall} from "./knowledge.mjs";

function host(t){
  const directory=mkdtempSync(join(tmpdir(),"game-binding-"));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const open=(game="Unknown",profile="")=>openProfiles(game,{directory,profile});
  return {open,io:{profiles:open(),patch:"0123456789abcdef",width:800,height:600}};
}
const query={mode:"lookup",action:"quick-transfer",context:"stash.inventory",scheme:"keyboard-mouse.wasd"};
const report={...query,mode:"observe",gesture:"ctrl-left",success:true};
const unknown={state:"unknown"};
const first={state:"observed",gesture:"ctrl-left",count:1};
const confirmed={state:"confirmed",gesture:"ctrl-left",count:2};

test("independent game, profile, patch, control scheme, context and action survive restart",t=>{
  const {io,open}=host(t);
  assert.deepEqual(binding(query,io),unknown);
  assert.equal(io.profiles.read().data,null);
  assert.deepEqual(binding(report,io),first);
  const restarted={...io,profiles:open()};
  assert.deepEqual(binding(query,restarted),first);
  assert.deepEqual(binding(report,restarted),confirmed);
  for(const profiles of [open("Other"),open("Unknown","other")])
    assert.deepEqual(binding(query,{...io,profiles}),unknown);
  assert.deepEqual(binding(query,{...io,patch:"aaaaaaaaaaaaaaaa"}),unknown);
  for(const override of [{scheme:"keyboard-mouse.click"},{scheme:"gamepad"},{context:"vendor"},{action:"buy"}])
    assert.deepEqual(binding({...query,...override},io),unknown);
  const pad={scheme:"gamepad",gesture:"pad-y"};
  assert.deepEqual(binding({...report,...pad},io),{...first,gesture:pad.gesture});
  assert.deepEqual(binding({...query,scheme:pad.scheme},io),{...first,gesture:pad.gesture});
  assert.deepEqual(binding(query,io),confirmed);
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data),/keyboard-mouse|stash|quick-transfer/);
});

test("a conflicting observation starts over and a failed verification revokes immediately",t=>{
  const {io}=host(t);
  binding(report,io);
  binding(report,io);
  const next={...report,gesture:"shift-left"};
  assert.deepEqual(binding(next,io),{...first,gesture:next.gesture});
  assert.deepEqual(binding(next,io),{...confirmed,gesture:next.gesture});
  assert.deepEqual(binding({...next,success:false},io),unknown);
  assert.deepEqual(binding(query,io),unknown);
  assert.deepEqual(binding(next,io),{...first,gesture:next.gesture});
});

test("scene and gesture writes coexist in schema 1 and share profile cleanup",async t=>{
  const {io,open}=host(t);
  const frame={description:{area:[0,0,10000,10000],lang:"en-US",visual:"b".repeat(64),
    tokens:[],shapes:[],tab:""},layout:{elements:[]}};
  const study={mode:"study"};
  const scene=await orient(study,frame,io);
  assert.equal(scene.state,"new");
  assert.deepEqual(binding(report,io),first);
  assert.equal((await orient(study,frame,io)).state,"known");
  assert.deepEqual(binding(query,io),first);
  assert.deepEqual(binding(report,io),confirmed);
  assert.equal(recall({},io).screens[0].id,scene.id);
  assert.equal(open("Other").maintenance({apply:true,now:Date.now()+91*86400000}).removed,1);
  assert.deepEqual(binding(query,io),unknown);
});

test("invalid observations, cancelled writes and revision conflicts cannot teach gestures",t=>{
  const {io}=host(t);
  for(const override of [{mode:"execute"},{gesture:"ctrl-left;enter"},{gesture:"pad-a"},
    {scheme:"gamepad"},{scheme:"unknown device"},{context:"/path"},{action:"a".repeat(41)},
    {success:1},{success:undefined},{gesture:undefined}])
    assert.throws(()=>binding({...report,...override},io),/binding/i);
  assert.throws(()=>binding(report,{...io,check:()=>{throw Error("superseded")}}),/superseded/);
  assert.equal(io.profiles.read().data,null);
  const stale=binding(report,{...io,check:()=>binding({...report,gesture:"mouse-left"},io)});
  assert.equal(stale.state,"unavailable");
  assert.match(stale.warning,/conflict/);
  assert.deepEqual(binding(query,io),{...first,gesture:"mouse-left"});
});

test("the 64 latest observations are bounded, expire and cannot expose malformed gestures",t=>{
  const {io}=host(t);
  for(let i=0;i<65;i++)binding({...report,context:"menu."+i},io);
  const {data,revision}=io.profiles.read();
  assert.equal(data.bindings.length,64);
  assert.deepEqual(binding({...query,context:"menu.0"},io),unknown);
  const last={...query,context:"menu.64"};
  assert.deepEqual(binding(last,io),first);
  data.bindings[0].at-=31*86400000;
  const aged=io.profiles.commit(revision,data);
  assert.ok(aged.ok);
  assert.deepEqual(binding(last,io),unknown);
  data.bindings[0].gesture="untrusted";
  const invalid=io.profiles.commit(aged.revision,data);
  assert.ok(invalid.ok);
  assert.equal(binding(report,io).state,"unavailable");
  assert.equal(io.profiles.read().revision,invalid.revision);
});
