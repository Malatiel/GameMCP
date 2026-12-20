import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync,mkdtempSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openProfiles} from "../profile-store.mjs";
import {memory} from "./memory.mjs";
import {recall} from "./knowledge.mjs";
import {events} from "./events.mjs";

const root=new URL("../out-fast/server.mjs",import.meta.url);
const files=["before","after"].map(f=>new URL("../fixtures/desktop-meter/"+f+".png",import.meta.url));
const ready=process.platform==="win32"&&existsSync(root);
const demo={skip:!ready||!files.every(f=>existsSync(f))};
const study={mode:"study"};
const report=(before,query)=>({...study,after:before.hash,query});
function host(t){
  const dir=mkdtempSync(join(tmpdir(),"game-action-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const req=createRequire(root),sharp=req("sharp");
  const {win32LimitedOcr}=req("./dist/index.js").default;
  const profile=game=>openProfiles(game,{directory:dir});
  const io={sharp,scope:"window",store:new Map(),patch:"0123456789abcdef",version:"release",
    profiles:profile("GameA"),width:560,height:378,
    ocr:async(buf,lang)=>JSON.parse(await win32LimitedOcr(buf,lang)).words};
  return {io,profile};
}

test("study remembers confirmed outcomes despite an intervening event and revalidates after a restart",demo,async t=>{
  const {io,profile}=host(t);
  const [a,b]=files.map(f=>readFileSync(f));
  let png=a;
  io.read=async()=>png;
  const first=await memory(study,io);
  png=b;
  const event=await events({detail:true},io);
  const changed=await memory(report(first,"tab.results"),io);
  assert.equal(changed.profile.id,event.layout.profile.id);
  const expected={action:"tab.results",to:changed.profile.id,effect:"scene",samples:1,confirmed:false};
  assert.deepEqual(changed.profile.feedback,expected);
  assert.equal((await memory(report(first,"tab.results"),io)).profile.feedback,undefined);
  png=a;
  const returned=await memory(study,io);
  assert.deepEqual(returned.profile.actions,[expected]);
  png=b;
  const again=await memory(report(returned,"tab.results"),io);
  assert.deepEqual(again.profile.feedback,{...expected,samples:2,confirmed:true});
  png=a;
  const next={...io,profiles:profile("GameA"),store:new Map(),scope:"restart"};
  const saved=await memory(study,next);
  assert.deepEqual(saved.profile.actions,[again.profile.feedback]);
  assert.deepEqual(recall({query:"tab.results"},next).screens[0].actions,saved.profile.actions);
  const other=await memory(report(saved,"tab.results"),{...next,profiles:profile("GameB")});
  assert.equal(other.cached,false);
  assert.equal(other.profile.feedback,undefined);
  assert.equal(other.profile.actions,undefined);
  const patch={...next,patch:"aaaaaaaaaaaaaaaa"};
  assert.equal(recall({query:"tab.results"},patch).count,0);
  const updated=await memory(report(saved,"tab.results"),patch);
  assert.equal(updated.profile.state,"patch");
  assert.ok(!updated.profile.actions&&!updated.profile.feedback);
  png=b;
  await memory({...study,refresh:true},next);
  assert.equal(recall({query:"tab.results"},next).count,0);
});

test("a contradictory effect resets evidence, identical reports cannot confirm themselves",demo,async t=>{
  const {io}=host(t);
  const [a,b]=files.map(f=>readFileSync(f));
  let png=a;
  io.read=async()=>png;
  const first=await memory(study,io);
  const action=report(first,"menu.details");
  const same=await memory(action,io);
  assert.equal(same.profile.feedback.effect,"unchanged");
  assert.equal((await memory(action,io)).profile.feedback,undefined);
  await memory(study,io);
  const confirmed=await memory(action,io);
  assert.equal(confirmed.profile.feedback.confirmed,true);
  await memory(study,io);
  png=b;
  const changed=await memory(action,io);
  assert.equal(changed.profile.feedback.samples,1);
  assert.equal(changed.profile.feedback.confirmed,false);
  assert.equal(changed.profile.feedback.effect,"scene");
  const {data,revision}=io.profiles.read();
  data.screens.find(s=>s.id===first.profile.id).actions[0].at-=31*86400000;
  assert.ok(io.profiles.commit(revision,data).ok);
  assert.equal(recall({query:action.query},io).count,0);
});

test("stale, malformed, cross-window and unobserved action labels are not saved",demo,async t=>{
  const {io}=host(t);
  io.read=async()=>readFileSync(files[0]);
  const first=await memory(study,io);
  const good=report(first,"open.filters");
  const record=io.store.values().next().value;
  record.source.at-=61000;
  assert.ok(!(await memory(good,io)).profile.feedback);
  await memory(study,io);
  assert.ok(!(await memory(good,{...io,scope:"other"})).profile.feedback);
  for(const arg of [{...study,query:"open.filters"},{...good,after:"0".repeat(24)},
    {...good,query:"Secret 998877"},{...good,query:"abc;foo"},{...good,query:"a".repeat(41)}]){
    assert.ok(!(await memory(arg,io)).profile.feedback);
  }
  assert.ok(!io.profiles.read().data.screens.some(s=>s.actions?.length));
});

test("dynamic resource readouts compare on-device and retain only field fingerprints", {skip:!ready},async t=>{
  const {io}=host(t);
  const image=n=>io.sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="560" height="378">'+
    '<rect width="100%" height="100%" fill="#123046"/><circle cx="70" cy="170" r="44" fill="cyan"/>'+
    '<g fill="white" font-family="Arial" font-size="32"><text x="155" y="52">Outpost Monitor</text>'+
    '<text x="155" y="160">Health '+n+'</text><text x="155" y="260">Generator online</text></g></svg>')).png().toBuffer();
  let png=await image(74329);
  io.read=async()=>png;
  const opts={...study,language:"en-US"};
  const a=await memory(opts,io);
  png=await image(74218);
  const b=await memory({...opts,after:a.hash,query:"apply.shield"},io);
  assert.equal(b.profile.id,a.profile.id);
  const field=b.elements.find(e=>e.kind==="resource");
  assert.equal(field.value,"74218");
  assert.equal(b.profile.feedback.effect,"fields");
  assert.deepEqual(b.profile.feedback.fields,[{element:field.id}]);
  const stored=io.profiles.read().data;
  assert.equal(stored.screens[0].actions[0].fields.length,1);
  assert.doesNotMatch(JSON.stringify(stored),/Health|Outpost|"74329"|"74218"/);
  assert.equal(recall({query:"apply.shield"},io).screens[0].actions[0].fields,undefined);
});
