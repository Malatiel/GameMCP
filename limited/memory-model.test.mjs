import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openMemoryStore} from "./memory-store.mjs";
import {gameMemory} from "./memory-model.mjs";

const region={x:1,y:2,width:5,height:7};
const main=power=>({kind:"equipment",key:"main",values:{power},region});
const stat={kind:"skill",key:"attack",values:{level:12},dependsOn:["equipment/main"]};
const cost={kind:"estimate",key:"upgrade",values:{gain:8.5},dependsOn:["skill/attack"]};
const id="pilot",initial={mode:"record",id,revision:0,entries:[main(3),stat,cost]};
const recall={mode:"recall",id};
function setup(t){
  const directory=mkdtempSync(join(tmpdir(),"memory-model-")),game="f".repeat(64);
  let time=1800000000000;
  const clock=()=>time;
  const store=openMemoryStore(game,{directory,clock}),memory=gameMemory(store,game,clock);
  t.after(()=>{
    store.close();
    for(const f of readdirSync(directory))unlinkSync(join(directory,f));
    rmdirSync(directory);
  });
  const live={scope:"one",patch:"build",width:800,height:640,language:"ru-RU",scheme:"gamepad"};
  const io={live,read:async()=>Buffer.from("new frame")};
  return {memory,store,game,live,io,advance:ms=>time+=ms,call:(arg,other={})=>memory.request(arg,{...io,...other})};
}

test("malformed persisted observations cannot seed recall, crop checks or a subsequent write",async t=>{
  const {call,game,store}=setup(t);
  const hash=createHash("sha256").update(JSON.stringify([game,id])).digest("hex").slice(0,24);
  await call(initial);
  const original=store.load(hash).data;
  for(const change of [
    {region:{...region,extra:"unexpected"}},
    {region:null,pixels:undefined},
    {source:"panel"},
    {tick:0},
    {action:"unexpected"}
  ]){
    const data=structuredClone(original);
    Object.assign(data.rows[0],change);
    if(change.region===null)delete data.rows[0].pixels;
    const saved=store.commit(hash,store.load(hash).revision,data);
    assert.ok(saved.ok);
    let reads=0;
    await assert.rejects(call(recall),/Invalid local/);
    await assert.rejects(call({mode:"verify",id,revision:saved.revision,refs:["equipment/main"]},
      {read:async()=>{reads++;return Buffer.from("new frame")}}),/Invalid local/);
    await assert.rejects(call({...initial,revision:saved.revision}),/Invalid local/);
    assert.equal(reads,0);
    assert.equal(store.load(hash).revision,saved.revision);
  }
});

test("a panel missing its game identity cannot leave the subject unreadable",async t=>{
  const {call,memory}=setup(t),before=await call(initial);
  const finish=memory.beginPanel(id,"vitals");
  assert.throws(()=>finish({state:"ready",values:{health:10}}),/Missing game identity/);
  assert.equal((await call(recall)).revision,before.revision);
});

test("complete replacements, dependent refresh and no false stability after changing equipment",async t=>{
  const {call}=setup(t);
  const first=await call(initial);
  assert.deepEqual((await call(recall)).refresh,[]);
  const swap=await call({...initial,revision:first.revision,entries:[main(4)]});
  const delta=await call({...recall,since:first.cursor});
  assert.deepEqual(delta.records.map(r=>r.values),[{power:4}]);
  assert.deepEqual(delta.refresh.map(r=>r.ref),["skill/attack","estimate/upgrade"]);
  const again=await call({...initial,revision:swap.revision,entries:[cost,stat]});
  assert.deepEqual((await call(recall)).refresh,[]);
  assert.equal(again.state,"saved");
  const history=await call({mode:"history",id,kind:"equipment"});
  assert.deepEqual(history.events.map(e=>e.op),["update","create"]);
  assert.deepEqual(history.events[0].before,{power:3});
  const replaced=await call({...initial,revision:again.revision,
    entries:[{kind:"equipment",key:"main",values:{empty:true}}]});
  assert.equal(replaced.state,"saved");
  assert.deepEqual((await call({...recall,kind:"equipment"})).records[0].values,{empty:true});
});

test("re-checking unchanged values in the same batch handles dependency order",async t=>{
  const {call}=setup(t),one=await call(initial);
  await call({...initial,revision:one.revision,entries:[cost,main(5),stat]});
  assert.deepEqual((await call(recall)).refresh,[]);
});

test("offline, patch, control scheme, session boundaries and expiring offers",async t=>{
  const {call,advance,live,memory}=setup(t);
  const save={...initial,entries:[main(2),{kind:"mechanic",key:"crit",values:{base:15}},
    {kind:"interface",key:"map",values:{tab:"view"}},{kind:"offer",key:"first",values:{price:1}}]};
  const a=await call(save);
  assert.equal((await memory.request(recall)).refresh.length,4);
  assert.equal((await call(recall,{live:{...live,patch:"other"}})).refresh.length,4);
  assert.deepEqual((await call(recall,{live:{...live,scope:"another"}})).refresh.map(r=>r.reason),["session","session"]);
  assert.deepEqual((await call(recall,{live:{...live,scheme:"keyboard-mouse"}})).refresh.map(r=>r.reason),["layout","layout"]);
  advance(30000);
  const changed=await call({...recall,since:a.cursor});
  assert.deepEqual(changed.records,[]);
  assert.deepEqual(changed.refresh,[{ref:"offer/first",reason:"expired"}]);
  const fresh=await call({...save,revision:a.revision,entries:save.entries.slice(-1)});
  assert.equal((await call({...recall,since:a.cursor})).records[0].stale,false);
  assert.equal(fresh.state,"saved");
});

test("offer turnover evicts old unreferenced rows and resets paginated reads",async t=>{
  const {call,advance}=setup(t);
  const offers=(offset,count)=>Array.from({length:count},(_,i)=>
    ({kind:"offer",key:"item"+(i+offset),values:{price:i+offset}}));
  const a=await call({...initial,entries:[...offers(0,24),{...cost,dependsOn:["offer/item0"]}]});
  advance(1000);
  const b=await call({...initial,revision:a.revision,entries:offers(24,24)});
  advance(1000);
  await call({...initial,revision:b.revision,entries:offers(48,2)});
  const query={...recall,kind:"offer",since:b.cursor};
  const page=await call(query);
  assert.equal(page.reset,true);
  assert.equal(page.next,24);
  const tail=await call({...query,offset:page.next});
  assert.equal(tail.next,undefined);
  assert.deepEqual([...page.records,...tail.records].map(r=>r.values.price),
    [0,...Array.from({length:47},(_,i)=>i+3)]);
  assert.deepEqual((await call({...query,since:page.cursor})).records,[]);
});

test("verify checks exact crops, fails closed, and invalidates matching dependents",async t=>{
  const {call}=setup(t);
  const a=await call({...initial,entries:[main(4),{...stat,region:{...region,x:50}},cost]});
  const cmd={mode:"verify",id,revision:a.revision,refs:["skill/attack","equipment/main"]};
  const match=await call(cmd);
  assert.deepEqual(match.checks.map(c=>c.state),["match","match"]);
  assert.equal(a.revision,match.revision);
  const changed={read:async r=>Buffer.from(r.x===1?"changed":"new frame")};
  await assert.rejects(call(cmd,{...changed,check(){throw Error("Focus lost")}}),/Focus lost/);
  const next=await call(cmd,changed);
  assert.deepEqual(next.checks.map(c=>c.state),["review","review"]);
  assert.deepEqual((await call(recall)).refresh.map(r=>r.reason),["changed","dependency","dependency"]);
  assert.equal((await call({...cmd,revision:next.revision})).checks[1].state,"review");
});

test("concurrent writers cannot return a stale match or replace a panel with an older one",async t=>{
  const {call,memory,live}=setup(t);
  const a=await call(initial);
  const finish=memory.beginPanel(id,"vitals");
  const old=await call({mode:"verify",id,revision:a.revision,refs:["equipment/main"]},{
    read:async()=>{await call({...initial,revision:a.revision,entries:[main(9)]});return Buffer.from("new frame")}
  });
  assert.equal(old.state,"conflict");
  assert.equal(old.checks,undefined);
  assert.equal(finish({state:"ready",values:{health:10}},live).state,"conflict");
  assert.deepEqual((await call(recall)).records[0].values,{power:9});
});

test("a failed panel read retains the last known data only as stale, unchanged reads skip writes",async t=>{
  const {memory,call,live}=setup(t);
  const finish=report=>memory.beginPanel(id,"vitals")(report,live);
  const report={state:"ready",values:{hp:30}};
  const a=finish(report);
  assert.equal(finish(report).revision,a.revision);
  assert.equal((await call(recall)).records[0].source,"panel");
  finish({state:"review",values:{hp:90}});
  const old=await call(recall);
  assert.deepEqual(old.records[0].values,{hp:30});
  assert.equal(old.records[0].reason,"uncertain");
  finish(report);
  assert.deepEqual((await call(recall)).refresh,[]);
  finish({state:"delta",values:{hp:30,mana:12},agent:["mana"]});
  assert.equal((await call(recall)).records[0].source,"mixed");
  const base=await call(recall);
  await call({...initial,revision:base.revision});
  assert.equal((await call({...recall,kind:"panel"})).records[0].stale,true);
  finish(report);
  assert.deepEqual((await call(recall)).refresh,[]);
});

test("historical data requires review and cannot overwrite a live slot; bad dependencies commit nothing",async t=>{
  const {memory,call}=setup(t);
  const old={...initial,historical:true,entries:[{kind:"goal",key:"build",values:{damage:15}}]};
  const a=await memory.request(old);
  assert.equal((await call(recall)).records[0].reason,"historical");
  await assert.rejects(memory.request({...old,revision:a.revision}));
  for(const entries of [[stat],[main(2),main(3)],[main(1),{...stat,dependsOn:["skill/attack"]}],
    [{...stat,dependsOn:["estimate/upgrade"]},cost],[{...main(1),kind:"panel"}],[main("bad\nvalue")],
    [{...main(1),region:{...region,x:796}}]])
    await assert.rejects(call({...initial,revision:a.revision,entries}));
  assert.equal((await call(recall)).revision,a.revision);
  const b=await call({...old,historical:false,revision:a.revision});
  assert.equal((await call(recall)).records[0].stale,false);
  await call({mode:"invalidate",id,revision:b.revision,refs:["goal/build"]});
  assert.equal((await call(recall)).records[0].reason,"invalidated");
});
