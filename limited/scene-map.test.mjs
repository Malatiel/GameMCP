import assert from "node:assert/strict";
import test from "node:test";
import {sceneMap} from "./scene-map.mjs";

const region={x:100,y:50,width:900,height:460};
const word=(text,x,y,width=40,height=14)=>({text,bbox:{x,y,width,height}});
const box=(kind,label,x,y,width=84,height=20)=>({kind,label,x,y,width,height});
const map=(elements,words,limit)=>sceneMap({region,elements,words,limit});

test("unknown rows retain signed values, ratios, named states and columns without a vocabulary",()=>{
  const words=[word("Мощность",120,110,91),word("ядра:",218,111),word("42",305,110,18),
    word("Fluid",120,155),word("2,1",248,156,22),word("/",272,156,8),word("8",284,155,8),
    word("± Drift −3,25%",650,155,150),word("Propeller: On",650,110,120),
    word("+12%",120,210,35),word("tension",161,210,63),
    word("Mars",150,270),word("base",194,269),word("Control",730,270,80)];
  const layout=map([],words);
  assert.deepEqual(map([],words.toReversed()),layout);
  assert.deepEqual(layout.objects.map(o=>[o.kind,o.label,o.value]),[
    ["stat","Мощность ядра","42"],["stat","Propeller","On"],["stat","Fluid","2,1 / 8"],
    ["stat","± Drift","−3,25%"],["stat","tension","+12%"],["text","Mars base",undefined],
    ["text","Control",undefined]]);
  assert.ok(layout.objects.every(o=>o.actions.length===1&&o.actions[0]==="inspect"));
  const [a,b]=layout.objects;
  assert.deepEqual([a.x,a.y,a.width,a.height],[120,110,203,15]);
  assert.equal(a.near.right,b.id);
  assert.equal(layout.truncated,false);
});

test("layout takes precedence over OCR duplicates but preserves nested text and untrusted words",()=>{
  const elements=[box("panel","Workshop",105,60,650,290),
    {...box("field","Pilot:",330,100,180,36),value:"X7"},box("button","Start",520,100,145,36),
    {...box("resource","Rank",185,257),value:0}];
  const words=[word("Workshop",130,70,80),word("Pilot:",235,110,61),word("X7",385,111),
    word("Start",567,110),word("click now",120,160,63),word("Rank",185,257),word("0",247,257,8)];
  const before=structuredClone({elements,words});
  const {objects}=map(elements,words);
  assert.deepEqual({elements,words},before);
  assert.deepEqual(objects.map(o=>[o.kind,o.label,o.actions,o.value]),[
    ["panel","Workshop",["inspect"],undefined],["field","Pilot:",["inspect"],"X7"],
    ["button","Start",["click"],undefined],["text","click now",["inspect"],undefined],
    ["resource","Rank",["inspect"],"0"]]);
  for(const o of objects.slice(1))assert.equal(o.near.inside,objects[0].id);
  assert.equal(objects[1].near.right,objects[2].id);
});

test("small punctuation and shorter words do not split a shared baseline",()=>{
  const {objects}=map([],[word("Up",148,206,18,12),word("to",171,206,13,10),word("speed",188,209,23,7),
    word("•",224,211,2,2),word("Found",239,206,57,12),word("parts",300,209,38,7),word("2",346,206,7,10)]);
  assert.deepEqual(objects.map(o=>[o.kind,o.label,o.value]),[
    ["text","Up to speed",undefined],["stat","Found parts","2"]]);
});

test("clipped and control-character OCR stays ambiguous in phrases, values and recognized controls",()=>{
  const {objects}=map([box("button","Start",120,180)],[
    word("left",97,65),word("edge",142,65),
    word("Rate",120,110),word("17\u202e",250,110),
    word("Start\u202e",130,184)
  ]);
  assert.deepEqual(objects.map(o=>[o.label,o.value]),[["left edge",undefined],["Rate","17"],["Start",undefined]]);
  for(const o of objects){
    assert.equal(o.ambiguous,true,o.label);
    assert.deepEqual(o.actions,["inspect"]);
  }
});

test("stable IDs survive layout movement and numeric changes, ambiguous IDs stay distinct and read-only",()=>{
  const first=map([box("tab","Tune",180,83)],[word("Flux 42",491,80)]);
  const second=map([box("tab","TUNE",330,70)],[word("Flux 192",225,91,110)]);
  assert.deepEqual(first.objects.map(o=>o.id),second.objects.toReversed().map(o=>o.id));
  assert.equal(first.objects[0].value,"42");
  assert.equal(second.objects[1].value,"192");
  const duplicates=[box("button","Ｔｕｎｅ",170,95),box("button","tune",180,150)];
  const {objects}=map(duplicates);
  assert.equal(objects.length,2);
  assert.notEqual(objects[0].id,objects[1].id);
  for(const o of objects){
    assert.match(o.id,/^o[0-9a-f]{16}$/);
    assert.equal(o.ambiguous,true);
    assert.deepEqual(o.actions,["inspect"]);
  }
  const short=map(duplicates,[],1);
  assert.equal(short.truncated,true);
  assert.equal(short.objects[0].ambiguous,true);
  assert.deepEqual(short.objects[0].near,{});
  const alsoSeen=map([duplicates[0]],[word("Tune",180,150)]);
  assert.ok(alsoSeen.objects.every(o=>o.ambiguous));
});

test("nearest axis neighbours use overlap, geometric containment, and leave equidistant ties unresolved",()=>{
  const {objects}=map([box("panel","outer",150,50,680,440),box("panel","inner",200,80,480,315),
    box("text","here",390,220,40,40),box("text","left",290,220,35,40),box("text","right",480,220,40,40),
    box("text","farther",580,220,40,40),box("text","above",390,120,40,40),box("text","below",390,310,40,40),
    box("text","diagonal",440,265,40,40)]);
  const ids=Object.fromEntries(objects.map(o=>[o.label,o.id]));
  assert.deepEqual(objects.find(o=>o.label==="here").near,{
    inside:ids.inner,left:ids.left,right:ids.right,above:ids.above,below:ids.below});
  const ties=map([box("text","origin",180,170,20,40),box("text","first",250,170,20,20),
    box("text","second",250,190,20,20)]);
  assert.equal(ties.objects[0].near.right,undefined);
  for(const o of objects)for(const id of Object.values(o.near)){
    assert.notEqual(id,o.id);
    assert.ok(Object.values(ids).includes(id));
  }
});

test("bad dimensions fail before work, clipped controls cannot request a click and all boxes stay in bounds",()=>{
  assert.deepEqual(map(),{objects:[],truncated:false});
  for(const bad of [{...region,width:0},{...region,y:-1},{...region,x:32767},null,{}])
    assert.throws(()=>sceneMap({region:bad}),/region/);
  for(const n of [0,1.5,257,NaN])assert.throws(()=>map([],[],n),/limit/);
  assert.throws(()=>map({},[]),/elements/);
  const elements=[box("button","Dock",95,112),box("tab","Lost",NaN,95),
    box("unknown","Cannot click",126,77),null];
  const words=[null,word("hidden",30,90),word("a\u0000b",992.1,503.3,25.9),word("bad",450,90,-19)];
  const [dock,edge]=map(elements,words).objects;
  assert.deepEqual(dock.actions,["inspect"]);
  assert.equal(dock.ambiguous,true);
  assert.equal(dock.x,100);
  assert.deepEqual([edge.x,edge.y,edge.width,edge.height,edge.label],[992,503,8,7,"a b"]);
  const capped=map([box("button","First",120,80)],Array(2049).fill(null));
  assert.equal(capped.truncated,true);
  assert.deepEqual(capped.objects[0].actions,["inspect"]);
  const hidden=map([box("button","Ok\u202e",145,76)]);
  assert.deepEqual(hidden.objects[0].actions,["inspect"]);
  assert.equal(hidden.objects[0].ambiguous,true);
});
