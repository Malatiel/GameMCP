import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {linkSync,mkdtempSync,readFileSync,readdirSync,rmdirSync,statSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openMemoryStore} from "./memory-store.mjs";

const game="a".repeat(64),other="b".repeat(64),subject="f".repeat(24);
const day=86400000,mib=1024*1024;
const reason=reason=>({ok:false,reason});
function setup(t){
  const directory=mkdtempSync(join(tmpdir(),"gamemcp-memory-"));
  const file=join(directory,"memory.sqlite"),handles=[];
  let time=Date.now();
  function open(id=game,options={}){
    const store=openMemoryStore(id,{directory,clock:()=>time,...options});
    handles.push(store);
    return store;
  }
  t.after(()=>{
    for(const store of handles)store.close();
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
  });
  return {directory,file,open,advance(ms){time+=ms}};
}

test("isolated snapshots reopen, report UTF-8 bytes and resist stale writers across deletion",t=>{
  const {open}=setup(t),a=open(),b=open(),c=open(other);
  const data={resources:{ore:40,active:true},slots:["меч","шлем",null]};
  assert.deepEqual(b.load(subject),{revision:0,data:null});
  const first=a.commit(subject,0,data);
  assert.ok(first.ok&&first.revision>0);
  assert.deepEqual(b.load(subject),{revision:first.revision,data});
  assert.deepEqual(c.load(subject),{revision:0,data:null});
  assert.deepEqual(b.status(),{subjects:1,bytes:Buffer.byteLength(JSON.stringify(data))});
  assert.deepEqual(b.commit(subject,0,{}),reason("conflict"));
  const second=a.commit(subject,first.revision,{ore:41});
  assert.ok(second.ok&&second.revision>first.revision);
  assert.deepEqual(b.commit(subject,first.revision,{}),reason("conflict"));
  assert.ok(c.commit(subject,0,{ore:13}).ok);
  a.close();
  const reopened=open();
  assert.deepEqual(reopened.load(subject),{revision:second.revision,data:{ore:41}});
  assert.equal(reopened.forget(),1);
  assert.deepEqual(b.status(),{subjects:0,bytes:0});
  const fresh=b.commit(subject,0,{ore:1});
  assert.ok(fresh.ok&&fresh.revision>second.revision);
  assert.deepEqual(reopened.commit(subject,second.revision,{}),reason("conflict"));
  assert.deepEqual(c.load(subject).data,{ore:13});
});

test("invalid inputs do not execute hooks or change stored data",t=>{
  const {open}=setup(t),store=open();
  for(const key of ["a",null,"../unsafe","G".repeat(64)]){
    assert.throws(()=>open(key),/unavailable/);
    assert.throws(()=>store.load(key),/unavailable/);
    assert.deepEqual(store.commit(key,0,{}),reason("invalid"));
  }
  const cyclic={};cyclic.nested=cyclic;
  let invoked=false;
  const hostile={get name(){invoked=true;return "name"}};
  for(const value of [null,1,false,"command",[],{v:BigInt(1)},{x:undefined},{x:Infinity},{x:NaN},
    {x:[,,]},cyclic,{x:()=>1},hostile,new Date(),{toJSON(){invoked=true;return {}}},
    JSON.parse('{"nested":{"__proto__":{}}}'),{bad:new Proxy({},{ownKeys(){invoked=true;return []}})}])
    assert.deepEqual(store.commit(subject,0,value),reason("invalid"));
  for(const revision of [-1,Number.MAX_SAFE_INTEGER+1,"0",NaN])
    assert.deepEqual(store.commit(subject,revision,{}),reason("invalid"));
  assert.equal(invoked,false);
  let shared={term:"x".repeat(4096)};
  for(let i=0;i<32;i++)shared={first:shared,second:shared};
  assert.deepEqual(store.commit(subject,0,shared),reason("quota"));
  assert.deepEqual(store.status(),{subjects:0,bytes:0});
});

test("a concurrent writer lock prevents partial updates and leaves the prior revision available",t=>{
  const {open,file}=setup(t),store=open();
  const first=store.commit(subject,0,{score:4});
  assert.ok(first.ok);
  const otherWriter=new DatabaseSync(file);
  try{
    otherWriter.exec("BEGIN IMMEDIATE");
    assert.deepEqual(store.commit(subject,first.revision,{score:8}),reason("unavailable"));
    otherWriter.exec("ROLLBACK");
  }finally{otherWriter.close()}
  assert.deepEqual(store.load(subject),{revision:first.revision,data:{score:4}});
  assert.ok(store.commit(subject,first.revision,{score:9}).ok);
});

test("a writer rechecks snapshot integrity when the body changes without a new revision",t=>{
  const {open,file}=setup(t),store=open();
  assert.ok(store.commit(subject,0,{score:4}).ok);
  const {revision}=store.load(subject);
  const edit=new DatabaseSync(file);
  try{edit.exec("UPDATE snapshots SET body='{}'")}finally{edit.close()}
  assert.deepEqual(store.commit(subject,revision,{score:8}),reason("unavailable"));
  assert.throws(()=>store.load(subject),/unavailable/);
  assert.equal(store.status().bytes,2);
});

test("discard stale profiles after ninety days without expiring newer observations",t=>{
  const {open,advance}=setup(t),a=open(),b=open(other),profile="2".repeat(24);
  for(const store of [a,b])assert.ok(store.commit(subject,0,{gold:4}).ok);
  const old=a.commit(profile,0,{gold:42});
  advance(90*day-1);
  assert.equal(a.load(subject).data.gold,4);
  assert.equal(a.maintenance(),0);
  assert.ok(a.commit(profile,old.revision,{gold:23}).ok);
  advance(1);
  assert.deepEqual(a.load(subject),{revision:0,data:null});
  assert.equal(a.maintenance(),2);
  assert.equal(b.status().subjects,0);
  assert.deepEqual(a.load(profile).data,{gold:23});
  assert.equal(a.maintenance(),0);
});

test("one MiB UTF-8 payload and sixteen subjects are hard limits per game",t=>{
  const {open,advance}=setup(t),store=open();
  const data={x:"я".repeat((mib-8)/2)};
  const full=store.commit(subject,0,data);
  assert.ok(full.ok);
  assert.equal(store.status().bytes,mib);
  assert.deepEqual(store.commit(subject,full.revision,{x:data.x+"x"}),reason("quota"));
  assert.deepEqual(store.load(subject).data,data);
  for(let i=0;i<15;i++)assert.ok(store.commit(i.toString(16).repeat(24),0,{i}).ok);
  const extra="af".repeat(12);
  assert.deepEqual(store.commit(extra,0,{}),reason("quota"));
  assert.ok(store.commit(subject,full.revision,{x:1}).ok);
  assert.equal(store.status().subjects,16);
  assert.ok(open(other).commit(extra,0,{}).ok);
  advance(90*day);
  assert.ok(store.commit(extra,0,{}).ok);
  assert.equal(store.status().subjects,1);
});

test("file quota fails atomically and leaves capacity for cleanup",t=>{
  const {open,file}=setup(t),a=open(),b=open(other);
  const large={text:"a".repeat(mib-256)};
  for(let i=0;i<16;i++){
    const key=i.toString(16).repeat(24);
    assert.ok(a.commit(key,0,large).ok);
    const result=b.commit(key,0,large);
    if(i===15)assert.deepEqual(result,reason("quota"));
    else assert.ok(result.ok);
  }
  assert.ok(statSync(file).size<=32*mib);
  assert.equal(a.status().subjects,16);
  assert.equal(b.status().subjects,15);
  assert.equal(a.forget(),16);
  assert.ok(b.commit(subject,0,{text:"restored"}).ok);
});

test("offline preview refuses to create any file or modify an existing one",t=>{
  const {open,file,directory}=setup(t);
  const preview=()=>open(game,{readOnly:true});
  for(const unavailable of [preview,()=>open(game,{existing:true})])
    assert.throws(unavailable,/unavailable/);
  assert.deepEqual(readdirSync(directory),[]);
  writeFileSync(file,"");
  assert.throws(preview,/unavailable/);
  assert.throws(()=>open(game,{existing:true}),/unavailable/);
  assert.equal(statSync(file).size,0);
  const writer=open();
  assert.ok(writer.commit(subject,0,{x:1}).ok);
  writer.close();
  const prior=readFileSync(file),view=preview();
  assert.equal(view.status().subjects,1);
  assert.deepEqual(view.load(subject).data,{x:1});
  assert.deepEqual(view.commit(subject,0,{}),reason("unavailable"));
  assert.throws(()=>view.maintenance(),/unavailable/);
  assert.throws(()=>view.forget(),/unavailable/);
  view.close();
  assert.deepEqual(readFileSync(file),prior);
  assert.equal(open(game,{existing:true}).forget(),1);
});

test("foreign schema, links, altered records and profile swaps are rejected",t=>{
  const {open,file,directory}=setup(t);
  const otherPath=join(directory,"fixture");
  writeFileSync(otherPath,"untouched");
  for(const suffix of ["","-journal","-wal","-shm"]){
    linkSync(otherPath,file+suffix);
    assert.throws(()=>open(),/unavailable/);
    unlinkSync(file+suffix);
    assert.equal(readFileSync(otherPath,"utf8"),"untouched");
  }
  function edit(sql){
    const db=new DatabaseSync(file);
    try{db.exec(sql)}finally{db.close()}
  }
  edit("CREATE TABLE unrelated(a)");
  const foreign=readFileSync(file);
  assert.throws(()=>open(),/unavailable/);
  assert.deepEqual(readFileSync(file),foreign);
  unlinkSync(file);
  const writer=open();
  assert.ok(writer.commit(subject,0,{test:"fixture"}).ok);
  writer.close();
  edit("UPDATE snapshots SET game='"+other+"'");
  const wrong=open(other);
  assert.throws(()=>wrong.load(subject),/unavailable/);
  wrong.close();
  edit("UPDATE snapshots SET game='"+game+"',body='{}'");
  const corrupt=open();
  assert.throws(()=>corrupt.load(subject),/unavailable/);
  corrupt.close();
  edit("CREATE VIEW surprise AS SELECT * FROM snapshots");
  assert.throws(()=>open(),/unavailable/);
});
