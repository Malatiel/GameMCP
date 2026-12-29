import test from "node:test";
import assert from "node:assert/strict";
import {z} from "../.work/source/node_modules/zod/index.js";
import {analyzeDecision,decisionSchema} from "./decision.mjs";

const schema=decisionSchema(z);
const fixed={id:"base",values:{power:8,cost:2}};
const option={id:"new",values:{cost:3},range:{field:"power",min:8,max:10}};
const args={options:[fixed,option],weights:{power:1,cost:-1}};
const decide=extra=>analyzeDecision(schema.parse({...args,...extra}));

test("weighted choices distinguish losing, tied and winning values, including the end points",async()=>{
  const result=await decide();
  assert.equal(result.state,"sensitive");
  assert.equal(result.winner,null);
  assert.equal(result.scenarios,3);
  assert.equal(result.tied,1);
  assert.deepEqual(result.possible,["base","new"]);
  assert.deepEqual(result.review,[{id:"new",fields:["power"],contexts:1,changes:1,thresholds:[9,10]}]);
  const tie=await decide({tieMargin:1});
  assert.equal(tie.state,"tie");
  assert.equal(tie.winner,null);
  assert.equal(tie.tied,3);
  assert.deepEqual(tie.review,[]);
});

test("constraints and the minimum score are inclusive, infeasible options stay out",async()=>{
  const constraints=[{field:"cost",min:1,max:2}];
  const stable=await decide({constraints,minScore:6});
  assert.equal(stable.winner,"base");
  assert.equal(stable.state,"stable");
  assert.deepEqual(stable.review,[]);
  assert.equal((await decide({constraints,minScore:7})).state,"none");
  const mixed=await decide({minScore:7});
  assert.equal(mixed.state,"sensitive");
  assert.equal(mixed.none,2);
  assert.deepEqual(mixed.review[0].thresholds,[10]);
});

test("decimal rounding at an inclusive limit cannot break a tie or disqualify an option",async()=>{
  const options=[{id:"a",values:{x:1.1}},{id:"b",values:{x:1}}];
  assert.equal((await decide({options,weights:{x:1},tieMargin:0.1})).state,"tie");
  assert.equal((await decide({options,weights:{x:1},tieMargin:0.099})).winner,"a");
  const equal=[{id:"a",values:{x:3,y:0}},{id:"b",values:{x:0,y:1}}];
  assert.equal((await decide({options:equal,weights:{x:0.1,y:0.3}})).state,"tie");
  const boundary={id:"a",values:{power:0.3,cost:0.1}};
  assert.equal((await decide({options:[boundary],minScore:0.2})).winner,"a");
  const weights=Object.fromEntries(Array.from({length:32},(_,i)=>["f"+i,0.9]));
  const values=Object.fromEntries(Object.keys(weights).map(k=>[k,1]));
  assert.equal((await decide({options:[{id:"a",values}],weights,minScore:28.8})).winner,"a");
});

test("large integer scores preserve unit differences, ties and range thresholds",async()=>{
  const weights={x:1e9,y:1};
  const a={id:"a",values:{x:1e9,y:1}},b={id:"b",values:{x:1e9,y:2}};
  const options=[a,b];
  assert.equal((await decide({options,weights})).winner,"b");
  assert.equal((await decide({options,weights,tieMargin:0.99})).winner,"b");
  assert.equal((await decide({options,weights,tieMargin:1})).state,"tie");
  const sweep=await decide({options:[a,{id:"b",values:{x:1e9},range:{field:"y",min:0,max:2}}],weights});
  assert.equal(sweep.state,"sensitive");
  assert.deepEqual(sweep.review[0].thresholds,[1,2]);
  assert.equal((await decide({options:[{id:"a",values:{x:1e9,y:-1}}],weights,minScore:1e18})).state,"none");
});

test("correlated variants stay intact and are evaluated against every other option",async()=>{
  // Neither variant beats base. Combining cheap and powerful would.
  const coupled={id:"pair",variants:[{power:6,cost:1},{power:10,cost:5}]};
  const options=[fixed,option,coupled];
  const response=await decide({options});
  assert.equal(response.scenarios,6);
  assert.deepEqual(response.review,[{id:"new",fields:["power"],changes:2,contexts:2,thresholds:[9,10]}]);
  const sensitive=await decide({options:[fixed,{...coupled,variants:[{power:6,cost:1},{power:10,cost:3}]}]});
  assert.deepEqual(sensitive.review,[{id:"pair",fields:["cost","power"],changes:1,contexts:1}]);
});

test("a threshold can depend on another choice, and a middle value can be decisive",async()=>{
  const options=["a","b"].map(id=>({id,range:{field:"n",min:1,max:3}}));
  const result=await analyzeDecision({options},async ([a,b])=>
    a.values.n===2&&b.values.n===3?"match":null);
  assert.equal(result.state,"sensitive");
  assert.equal(result.none,8);
  assert.deepEqual(result.review,[
    {id:"a",fields:["n"],changes:1,contexts:3,thresholds:[2,3]},
    {id:"b",fields:["n"],changes:1,contexts:3,thresholds:[3]}]);
});

test("unknown, blocked and oversized inputs cannot silently produce a winner",async()=>{
  for(const opt of [{id:"missing",values:{cost:2}},{...option,values:{cost:null}}]){
    const r=await decide({options:[fixed,opt]});
    assert.equal(r.state,"unknown");
    assert.equal(r.winner,null);
    assert.equal(r.scenarios,0);
    assert.equal(r.missing[0].id,opt.id);
  }
  const blocked=await decide({options:[fixed,{...option,blocked:true}]});
  assert.equal(blocked.state,"blocked");
  assert.equal(blocked.winner,null);
  assert.equal(blocked.scenarios,0);
  const options=[{id:"a",range:{field:"x",min:1,max:1000000000}}];
  const r=await analyzeDecision({options},()=>assert.fail("refuse before invoking the ranker"));
  assert.equal(r.state,"unknown");
  assert.equal(r.reason,"scenario-limit");
  assert.equal(r.scenarios,0);
  assert.equal((await decide({maxScenarios:2})).state,"unknown");
  assert.equal((await decide({maxScenarios:3})).state,"sensitive");
});

test("invalid models, partial variants and code-like extra fields are refused",async()=>{
  for(const invalid of [{weights:{}},{weights:{power:0}},{options:[fixed,fixed]},
    {options:[{...option,variants:[{power:5}]}]},
    {options:[{id:"partial",variants:[{power:5},{cost:8}]}]},
    {options:[{...option,range:{field:"power",min:10,max:1}}]},
    {constraints:[{field:"power"}]},{constraints:[{field:"power",min:5,max:2}]},
    {tieMargin:-1},{maxScenarios:4097},{rank:"return 1"},{options:[{...fixed,script:"click"}]},
    {weights:{constructor:1}},{weights:{power:Infinity}}])
    await assert.rejects(async()=>decide(invalid));
  await assert.rejects(analyzeDecision({options:[fixed]},async()=>undefined));
});
