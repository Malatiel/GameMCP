import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openMemoryStore} from "./memory-store.mjs";
import {sceneMap} from "./scene-map.mjs";
import {sceneMemory} from "./scene-memory.mjs";

const game="a".repeat(64),other="b".repeat(64),day=86400000;
const id=n=>"o"+n.toString(16).padStart(16,"0");
const live={scope:"private-session",patch:"private-build",width:800,height:600,language:"en-US",scheme:"keyboard-mouse"};
const region={x:100,y:100,width:500,height:300};
const first={id:id(1),kind:"stat",x:120,y:200,width:80,height:20,label:"Refinery charge",
  value:"712983",near:{right:id(2)},actions:["inspect"]};
const last={id:id(2),kind:"button",x:320,y:200,width:90,height:20,label:"Run phase",
  near:{left:id(1)},actions:["click"]};
const objects=[first,last];
const bindings=[{alias:"meter",id:id(1)},{alias:"go",id:id(2)}];
const scene={live,region,name:"workshop",objects,check(){}};
const lesson={...scene,bindings};

function setup(t){
  const directory=mkdtempSync(join(tmpdir(),"gamemcp-scene-")),handles=[];
  let now=Date.now();
  const clock=()=>now;
  function open(gameId=game,options={}){
    const store=openMemoryStore(gameId,{directory,clock,...options});
    handles.push(store);
    return {store,...sceneMemory({game:gameId,store,clock})};
  }
  function row(){
    const db=new DatabaseSync(join(directory,"memory.sqlite"),{readOnly:true});
    try{return db.prepare("SELECT subject,revision,body FROM snapshots WHERE game=?").get(game)}
    finally{db.close()}
  }
  t.after(()=>{
    for(const store of handles)store.close();
    for(const file of readdirSync(directory))unlinkSync(join(directory,file));
    rmdirSync(directory);
  });
  return {open,row,advance(ms){now+=ms}};
}

test("a named scene reopens without retaining raw labels, values, object IDs or actions",t=>{
  const {open,row}=setup(t),writer=open();
  assert.equal(writer.recall(scene).state,"unknown");
  assert.deepEqual(writer.learn(lesson),{state:"learned",bindings,missing:[]});
  writer.store.close();
  const {body,revision}=row();
  for(const s of ["refinery","charge","run phase","712983",id(1),id(2),"click","inspect","private-"])
    assert.equal(body.toLowerCase().includes(s),false,"unexpected retained content: "+s);
  const stored=JSON.parse(body).views[0];
  assert.deepEqual(stored.entries[0].near,{right:"go"});
  const reader=open(game,{readOnly:true});
  const fresh=[{...last,id:id(6),near:{left:id(5)}},{...first,id:id(5),label:"REFINERY    charge",
    value:"3",near:{right:id(6)}}];
  const r=reader.recall({...scene,objects:fresh,live:{...live,scope:"another-window"}});
  assert.deepEqual(r,{state:"matched",bindings:[{alias:"meter",id:id(5)},{alias:"go",id:id(6)}],missing:[]});
  assert.throws(()=>reader.learn(lesson),/unavailable/);
  assert.equal(row().revision,revision);
});

test("profile, patch, viewport, crop, name, language and control scheme isolate scenes",t=>{
  const {open}=setup(t),s=open(),b=open(other);
  s.learn(lesson);
  assert.equal(b.recall(scene).state,"unknown");
  for(const changes of [{patch:"next"},{width:810},{height:605},{language:"ru-RU"},{scheme:"gamepad"}])
    assert.equal(s.recall({...scene,live:{...live,...changes}}).state,"unknown");
  for(const extra of [{name:"other"},{region:{...region,x:101}},{region:{...region,width:490}}])
    assert.equal(s.recall({...scene,...extra}).state,"unknown");
  b.learn(lesson);
  assert.equal(s.store.forget(),1);
  assert.equal(s.recall(scene).state,"unknown");
  assert.equal(b.recall(scene).state,"matched");
});

test("the scene map reuses aliases with dynamic readings but never hides duplicate controls",t=>{
  const {open,row}=setup(t),s=open();
  const map=(n,more=[])=>sceneMap({region,elements:[last,...more],
    words:[{text:"Output: "+n,bbox:{x:120,y:200,width:80,height:20}}]}).objects;
  const initial=map(14);
  assert.deepEqual(initial.map(o=>o.kind),["stat","button"]);
  const refs=initial.map((o,i)=>({alias:bindings[i].alias,id:o.id}));
  s.learn({...scene,objects:initial,bindings:refs});
  const changed=map(28);
  assert.equal(changed[0].value,"28");
  assert.deepEqual(s.recall({...scene,objects:changed}).bindings,refs);
  assert.doesNotMatch(row().body,/output|run phase/i);
  const duplicate=map(28,[{...last,y:270}]);
  assert.equal(s.recall({...scene,objects:duplicate}).state,"stale");
});

test("missing, moved, duplicated or differently related controls withhold all bindings",t=>{
  const {open}=setup(t),s=open();
  s.learn(lesson);
  for(const current of [[],[first],[first,{...last,x:321}],[first,{...last,width:91}],
    [first,{...last,kind:"text"}],[first,{...last,label:"Run process"}],
    [first,{...last,near:{}}],[first,{...last,near:{above:id(1)}}],
    [first,{...last,ambiguous:true}],[first,{...last,id:first.id}],
    [...objects,{...last,label:"ＲＵＮ  phase",id:id(3),y:240}]]){
    assert.deepEqual(s.recall({...scene,objects:current}),{state:"stale",bindings:[],missing:["meter","go"]});
  }
  assert.equal(s.recall(scene).state,"matched");
});

test("bad metadata or lost focus cannot seed a binding",t=>{
  const {open}=setup(t),s=open();
  for(const opts of [{live:{...live,patch:""}},{region:{...region,x:-1}},{name:"../bad"},
    {bindings:[]},{bindings:[...bindings,bindings[0]]},{bindings:[{id:id(4),alias:"go"}]},
    {bindings:[{id:id(2),alias:"constructor"}]},{bindings:[{id:id(2),alias:"alias",value:12}]},
    {objects:[first,{...last,id:"invalid"}]},{objects:[first,{...last,x:70}]},
    {objects:[first,{...last,label:""}]},{objects:[first,{...last,ambiguous:true}]},
    {objects:[first,{...last,near:{left:id(4)}}]},{objects:[...objects,{...last,id:id(4),y:280}]}])
    assert.throws(()=>s.learn({...lesson,...opts}),/Invalid|Ambiguous/);
  let checks=0;
  const lost=()=>{if(++checks>1)throw Error("Focus lost")};
  assert.throws(()=>s.learn({...lesson,check:lost}),/Focus lost/);
  assert.equal(s.store.status().subjects,0);
  s.learn(lesson);
  checks=0;
  assert.throws(()=>s.recall({...scene,check:lost}),/Focus lost/);
});

test("a stale writer cannot overwrite a concurrent lesson or repair malformed data silently",t=>{
  const {open,row}=setup(t),a=open(),b=open();
  let checks=0;
  const check=()=>{if(++checks===2)b.learn({...lesson,name:"second"})};
  assert.throws(()=>a.learn({...lesson,check}),/changed/);
  assert.equal(a.recall(scene).state,"unknown");
  assert.equal(a.recall({...scene,name:"second"}).state,"matched");
  const {subject,revision,body}=row();
  const data=JSON.parse(body);
  data.views[0].entries[0].action="click";
  const write=b.store.commit(subject,revision,data);
  assert.ok(write.ok);
  assert.deepEqual(a.recall({...scene,name:"second"}),{state:"stale",bindings:[],missing:[]});
  assert.throws(()=>a.learn(lesson),/Invalid scene memory/);
  assert.equal(row().revision,write.revision);
  b.store.close();
  assert.equal(b.recall(scene).state,"stale");
});

test("one bounded catalogue expires individual views, replaces by scope and follows store cleanup",t=>{
  const {open,row,advance}=setup(t),s=open();
  for(let n=0;n<17;n++)s.learn({...lesson,name:"v"+n});
  assert.equal(s.store.status().subjects,1);
  assert.equal(JSON.parse(row().body).views.length,16);
  assert.equal(s.recall({...scene,name:"v0"}).state,"unknown");
  advance(29*day);
  assert.equal(s.recall({...scene,name:"v1"}).state,"matched");
  s.learn({...lesson,name:"v1",bindings:[bindings[0]]});
  assert.deepEqual(s.recall({...scene,name:"v1"}).bindings,[bindings[0]]);
  advance(day);
  assert.equal(s.recall({...scene,name:"v2"}).state,"unknown");
  s.learn(lesson);
  assert.equal(JSON.parse(row().body).views.length,2);
  advance(90*day);
  assert.equal(s.store.maintenance(),1);
  assert.equal(s.store.status().subjects,0);
});
