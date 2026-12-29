import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import {lessonAdvice,lessonSchema,noteLesson} from "./inventory-lessons.mjs";

const schema=lessonSchema(z);
const move={cell:9,tab:"equipment",width:2,height:1};
const aim={...move,reason:"aim_unverified"};
const full={...move,reason:"source_not_empty"};
const success={...move,reason:"verified"};

test("advice follows the source or destination and exact footprint, never a different view",()=>{
  const cache={routes:[{tab:"equipment",category:"tools"}]};
  assert.equal(lessonAdvice(cache,move,0),undefined);
  assert.equal(noteLesson(cache,success,0),false);
  assert.equal(noteLesson(cache,aim,1),true);
  assert.equal(noteLesson(cache,{...aim,tab:"other"},2),true);
  assert.deepEqual(lessonAdvice(cache,move,2),{reason:"aim_unverified",hint:"recheck_hover",count:2});
  assert.equal(lessonAdvice(cache,{...move,cell:10},2),undefined);
  assert.equal(noteLesson(cache,full,3),true);
  assert.deepEqual(lessonAdvice(cache,{...move,cell:1},3),{reason:"source_not_empty",hint:"check_space",count:1});
  assert.equal(lessonAdvice(cache,{...move,tab:"other"},3).hint,"recheck_hover");
  assert.equal(lessonAdvice(cache,{...move,width:1,height:2},3),undefined);
  assert.equal(lessonAdvice({},move,3),undefined);
  assert.equal(noteLesson(cache,{...success,cell:10},4),true);
  assert.equal(lessonAdvice(cache,move,4).hint,"recheck_hover");
  assert.equal(noteLesson(cache,success,5),true);
  assert.deepEqual(cache,{routes:[{tab:"equipment",category:"tools"}]});
});

test("expiry differs for hover, panel and space checks and future records never apply",()=>{
  for(const [reason,ttl] of [["guard_failed",300000],["source_not_empty",600000],["space_full",600000],
                            ["source_unchanged",600000],["aim_unverified",86400000]]){
    const cache={};
    noteLesson(cache,{...move,reason},100);
    assert.equal(lessonAdvice(cache,move,99),undefined);
    assert.equal(lessonAdvice(cache,move,99+ttl).reason,reason);
    assert.equal(lessonAdvice(cache,move,100+ttl),undefined);
    assert.equal(noteLesson(cache,{...success,cell:1,tab:"other"},100+ttl),true);
    assert.deepEqual(cache,{});
  }
});

test("a new reason replaces the previous one for this scope, counts saturate and the newest 64 survive",()=>{
  const cache={};
  for(let cell=1;cell<=64;cell++)noteLesson(cache,{...aim,cell},cell);
  noteLesson(cache,{...aim,cell:1,reason:"guard_failed"},65);
  noteLesson(cache,{...aim,cell:65},66);
  assert.equal(cache.lessons.length,64);
  assert.equal(lessonAdvice(cache,{...move,cell:2},66),undefined);
  assert.deepEqual(lessonAdvice(cache,{...move,cell:1},66),{hint:"recheck_panel",reason:"guard_failed",count:1});
  for(let i=0;i<300;i++)noteLesson(cache,aim,67);
  assert.equal(lessonAdvice(cache,move,67).count,255);
  assert.equal(noteLesson(cache,aim,67),false);
  assert.deepEqual(schema.parse(cache.lessons),cache.lessons);
});

test("only fixed fields survive JSON and schema validation, never labels, screenshots or raw tab names",()=>{
  const cache={};
  noteLesson(cache,{...full,tooltip:"secret",frame:Buffer.from("image"),input:"click"},1);
  const body=JSON.stringify(cache);
  assert.doesNotMatch(body,/equipment|secret|image|click|tooltip|frame|input/);
  const lessons=schema.parse(JSON.parse(body).lessons);
  assert.deepEqual(lessonAdvice({lessons},move,2),{reason:"source_not_empty",hint:"check_space",count:1});
  const row=lessons[0];
  for(const bad of [{reason:"unknown"},{key:"label"},{count:0},{count:256},{at:-1},
                    {at:Number.MAX_SAFE_INTEGER+1},{details:"secret"}])
    assert.equal(schema.safeParse([{...row,...bad}]).success,false);
  assert.equal(schema.safeParse([row,row]).success,false);
  assert.equal(schema.safeParse(Array.from({length:65},(_,i)=>({...row,key:String(i).padStart(24,"0")}))).success,false);
});

test("unknown errors and invalid coordinates or clocks cannot enter the catalogue",()=>{
  const cache={};
  for(const invalid of [{reason:"aborted"},{reason:"toString"},{reason:42},{cell:0},{cell:257},
                        {width:0},{width:1.5},{height:256},{tab:"invalid tab"},{tab:"constructor"}])
    assert.equal(noteLesson(cache,{...aim,...invalid},1),false);
  assert.equal(noteLesson(cache,aim,NaN),false);
  assert.deepEqual(cache,{});
  assert.equal(noteLesson(cache,{reason:"source_unchanged",tab:"small",cell:1},5),true);
  assert.equal(lessonAdvice(cache,{tab:"small",cell:2,width:1,height:1},6).reason,"source_unchanged");
});
