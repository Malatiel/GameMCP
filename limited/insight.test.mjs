import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createInsight} from "./insight.mjs";

const scope="private-identity-and-layout";
const key=s=>createHash("sha256").update(s).digest("hex");
const op=(name,expression,result)=>({op:name,key:key(expression),pure:true,result});
const sample=n=>[op("extract","private-input",n),op("extract","private-input",n)];
const steps=trace=>trace.map(({result,...step})=>step);
const reopen=memory=>createInsight(JSON.parse(JSON.stringify(memory.snapshot())));
const reuse=[{index:1,from:0}];

test("declared changes invalidate missing dependents transitively until a fresh observation",()=>{
  const memory=createInsight();
  const dependsOn={total:["part"],part:["source"]};
  const first=memory.observe(scope,{dependsOn,values:{total:9,source:2,part:3}});
  assert.deepEqual(first.changed,[]);
  assert.deepEqual(first.refresh,[]);
  assert.equal(first.relations.length,2);
  assert.ok(first.relations.every(r=>r.kind==="declared"&&r.state==="candidate"&&!r.hits&&!r.misses));
  const second=memory.observe(scope,{values:{source:0}});
  assert.deepEqual(second.changed,["source"]);
  assert.deepEqual(second.refresh.sort(),["part","total"]);
  assert.deepEqual(memory.observe(scope,{values:{part:3}}).refresh,["total"]);
  const again=reopen(memory);
  const observed=again.observe(scope,{dependsOn,values:{source:0,part:3,total:9}});
  assert.deepEqual(observed.refresh,[]);
  assert.deepEqual(observed.relations.find(r=>r.from==="source"),{
    from:"source",to:"part",kind:"declared",state:"contradicted",hits:0,misses:1});
  // A change can leave a derived value unchanged. The declared edge is still binding.
  assert.deepEqual(again.observe(scope,{values:{source:1}}).refresh.sort(),["part","total"]);
  assert.deepEqual(again.observe(scope,{values:{source:2,total:12,part:4}}).refresh,[]);
});

test("co-change is a revocable correlation, only joint transitions count as evidence",()=>{
  const memory=createInsight(),read=values=>memory.observe(scope,{values});
  assert.deepEqual(read({a:10,b:50,c:false}).relations,[]);
  const candidate=read({a:11,b:55,c:false}).relations;
  assert.deepEqual(candidate,[{from:"a",to:"b",kind:"correlation",state:"candidate",hits:1,misses:0}]);
  assert.deepEqual(read({a:11,b:55,c:false}).relations,candidate);
  assert.deepEqual(read({a:12}).refresh,[]);
  assert.deepEqual(read({b:60}).relations,candidate);
  const supported=read({a:12,b:60,c:false}).relations;
  assert.deepEqual(supported,[{...candidate[0],state:"supported",hits:2}]);
  assert.deepEqual(read({b:65}).refresh,["a"]);
  const miss=read({a:12,b:65,c:false});
  assert.deepEqual(miss.refresh,[]);
  assert.deepEqual(miss.relations,[{...candidate[0],state:"contradicted",hits:2,misses:1}]);
  assert.deepEqual(read({a:13}).refresh,[]);
});

test("unknown readings break comparison and invalidate dependent fields without inventing changes",()=>{
  const memory=createInsight(),dependsOn={target:["source"]};
  memory.observe(scope,{dependsOn,values:{source:1,target:2}});
  const missing=memory.observe(scope,{values:{source:null}});
  assert.deepEqual(missing.refresh.sort(),["source","target"]);
  assert.deepEqual(missing.changed,[]);
  const fresh=memory.observe(scope,{values:{source:0,target:false}});
  assert.deepEqual(fresh.changed,["target"]);
  assert.deepEqual(fresh.refresh,[]);
  assert.deepEqual(fresh.relations,[{from:"source",to:"target",kind:"declared",state:"candidate",hits:0,misses:0}]);
  assert.deepEqual(memory.observe("other",{values:{source:5}}),{changed:[],refresh:[],relations:[]});
});

test("replay uses two complete independent successes, matches exact expressions and never crosses a barrier",()=>{
  const memory=createInsight();
  const trace=n=>[
    ...sample(n),op("derive","private-input",n),op("derive","private-input",n),
    {op:"capture"},op("derive","private-input",n),{op:"check"},op("derive","private-input",n),
    ...["click","wait","assert","read","unknown"].flatMap(name=>[op(name,"unsafe",n),op(name,"unsafe",n)]),
    op("decide","a",true),op("decide","b",true),op("decide","a",true)
  ];
  const plan=steps(trace(1));
  assert.deepEqual(memory.plan(scope,plan),{reuse:[],checked:0});
  memory.observe(scope,{trace:trace(1)});
  assert.deepEqual(memory.plan(scope,plan),{reuse:[],checked:1});
  memory.observe(scope,{trace:trace(20)});
  const restored=reopen(memory);
  assert.deepEqual(restored.plan(scope,plan),{reuse:[...reuse,{index:3,from:2},{index:20,from:18}],checked:2});
  assert.deepEqual(restored.plan("new-patch",plan),{reuse:[],checked:0});
  for(const change of [{key:key("changed")},{pure:false},{op:"check"},{key:undefined}]){
    const altered=plan.map((step,i)=>i===1?{...step,...change}:step);
    assert.deepEqual(restored.plan(scope,altered),{reuse:[],checked:0});
  }
});

test("each retained trace vetoes mismatches, including a failed periodic recheck",()=>{
  let memory=createInsight();
  const full=(n,bad=false)=>memory.observe(scope,{trace:[...sample(n),op("extract","private-input",bad?n+1:n)]});
  const plan=()=>memory.plan(scope,steps([...sample(0),sample(0)[0]]));
  full(1);
  full(2);
  for(let i=0;i<7;i++){
    assert.deepEqual(plan().reuse,[...reuse,{index:2,from:0}]);
    memory.observe(scope,{values:{current:i}});
    memory=reopen(memory);
  }
  assert.deepEqual(plan(),{reuse:[],checked:2});
  assert.deepEqual(plan(),{reuse:[],checked:2});
  full(3,true);
  assert.deepEqual(plan(),{reuse:[],checked:3});
  for(let i=4;i<=6;i++){
    full(i);
    assert.deepEqual(plan().reuse,[]);
  }
  full(7);
  assert.deepEqual(plan().reuse,[...reuse,{index:2,from:0}]);
});

test("partial, copied and failed traces cannot authorize a substitution",()=>{
  for(const invalid of [{trace:steps(sample(3))},{trace:sample(3).map(s=>({...s,reused:true}))},
    {trace:sample(null)},{trace:sample(NaN)},{trace:sample(Infinity)},
    {success:false,trace:sample(3)},{trace:[{op:"wait"}]}]){
    const memory=createInsight();
    memory.observe(scope,{trace:sample(1)});
    memory.observe(scope,{trace:sample(2)});
    memory.observe(scope,invalid);
    assert.deepEqual(memory.plan(scope,steps(sample(4))),{reuse:[],checked:0});
  }
});

test("review revokes optimization while retaining partial readings and refresh requests",()=>{
  const memory=createInsight();
  for(const n of [1,2])memory.observe(scope,{values:{a:n,b:n},trace:sample(n)});
  assert.deepEqual(memory.plan(scope,steps(sample(3))).reuse,reuse);
  const review=memory.observe(scope,{reset:true,values:{a:3,b:null},trace:sample(3)});
  assert.deepEqual(review.changed,["a"]);
  assert.deepEqual(review.refresh,["b"]);
  const restored=reopen(memory);
  assert.deepEqual(restored.plan(scope,steps(sample(4))),{reuse:[],checked:0});
  assert.deepEqual(restored.observe(scope,{values:{a:3,b:4}}).changed,[]);
});

test("a snapshot contains no raw identifiers, expressions, op names, results or readings",()=>{
  const memory=createInsight();
  const dependsOn={output:["private-alias"]};
  const values={"private-alias":"private-reading",output:42};
  for(let i=0;i<2;i++)memory.observe(scope,{values,dependsOn,trace:sample("private-result")});
  const data=memory.snapshot(),body=JSON.stringify(data);
  assert.doesNotMatch(body,/private|output|extract/);
  assert.ok(!body.includes(key("private-input")));
  const restored=createInsight(data);
  data.scopes[0].fields[0].value=null;
  assert.equal(JSON.stringify(restored.snapshot()),body);
  assert.equal(JSON.stringify(memory.snapshot()),body);
  assert.deepEqual(restored.observe(scope,{values:{"private-alias":"next"},dependsOn}).refresh,["output"]);
  assert.deepEqual(restored.plan(scope,steps(sample(4))).reuse,reuse);
});

test("invalid or unknown snapshots fail closed and bad requests leave evidence untouched",()=>{
  const memory=createInsight();
  memory.observe(scope,{values:{a:1},trace:sample(5)});
  memory.observe(scope,{values:{a:2},trace:sample(6)});
  const before=memory.snapshot(),{scopes:[s]}=before;
  for(const bad of [false,{schema:2,scopes:[s]},...[
    {...s,action:"click"},{...s,frames:[["raw-value"]]},{...s,runs:{...s.runs,rows:[["raw"]]}},
    {...s,fields:[{...s.fields[0],deps:[0]}]}
  ].map(row=>({schema:1,scopes:[row]}))]){
    const restored=createInsight(bad);
    assert.deepEqual(restored.snapshot(),{schema:1,scopes:[]});
    assert.deepEqual(restored.plan(scope,steps(sample(1))).reuse,[]);
  }
  for(const invalid of [{dependsOn:{a:["b"],b:["a"]}},{values:{a:4},trace:Array(65).fill(sample(8)[0])},
    {values:Object.fromEntries(Array.from({length:65},(_,i)=>["v"+i,i]))}]){
    assert.throws(()=>memory.observe(scope,invalid),/Invalid/);
    assert.deepEqual(memory.snapshot(),before);
  }
});

test("bounded frames, runs and dense dependency graphs fit a memory-store snapshot",()=>{
  const memory=createInsight(),names=Array.from({length:64},(_,i)=>"f"+i);
  const dependsOn=Object.fromEntries(names.map((name,i)=>[name,names.slice(0,i)]));
  for(let i=0;i<9;i++)for(let n=0;n<13;n++){
    const values=Object.fromEntries(names.map(k=>[k,n]));
    memory.observe(scope+i,{values,dependsOn,trace:Array(64).fill(sample(n)[0])});
  }
  const snapshot=memory.snapshot();
  assert.equal(snapshot.scopes.length,8);
  assert.ok(snapshot.scopes.every(s=>s.frames.length===12&&s.runs.rows.length===4));
  assert.ok(Buffer.byteLength(JSON.stringify(snapshot))<1024*1024);
  assert.deepEqual(reopen(memory).observe(scope+0,{values:{f0:20}}).changed,[]);
});
