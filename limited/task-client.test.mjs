import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync,mkdirSync,mkdtempSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Use the real client and SDK in a private directory. The child only speaks
// the stdio protocol. No native bindings, real profiles or desktop are loaded.
const backend=`
import {createInterface} from "node:readline";
let calls=0;
const tools=["game_window","game_view","game_inventory","game_memory","game_director","game_scene"].map(name=>({name,inputSchema:{type:"object"}}));
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  if(id===undefined)continue;
  let result;
  if(method==="initialize")result={protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:"fixture",version:"1"}};
  else if(method==="tools/list")result={tools};
  else if(method==="tools/call"){
    const {name,arguments:args}=params;
    calls++;
    const text=data=>({type:"text",text:JSON.stringify(data)});
    if(name==="game_window")result={content:[text({calls,input:process.env.GAME_INPUT,skills:process.env.GAME_SKILLS,
      exe:process.env.GAME_EXE,secret:process.env.TEST_SECRET,permission:process.permission.has("fs.write","../task-client.mjs")})]};
    if(name==="game_view")result={content:[text({width:42}),{type:"image",mimeType:"image/png",data:"YWJj"}]};
    if(name==="game_director"||name==="game_scene")result={content:[text({metrics:{frames:9,verified:2}})]};
    if(name==="game_scene"&&args.mode==="survey")result={content:[text({
      state:"stopped",metrics:{frames:10,hovers:3,verified:2}
    })]};
    if(name==="game_inventory")result={content:[text(args.mode==="run"?{state:"complete",items:4}:{state:"observed",occupied:11})]};
    if(name==="game_memory")result={isError:true,content:[{type:"text",text:"Stale observation"}]};
  }
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
}
`;

function setup(t){
  const folder=mkdtempSync(join(tmpdir(),"task-client-"));
  const files=["task-client.mjs","task-meter.mjs","fast/meter.mjs","profile-store.mjs"];
  t.after(()=>{
    const dir=join(folder,".work","task-metrics");
    for(const f of readdirSync(dir))unlinkSync(join(dir,f));
    for(const f of [...files,"out-fast/server.mjs"])unlinkSync(join(folder,f));
    for(const d of [dir,join(folder,".work"),join(folder,"fast"),join(folder,"out-fast"),folder])rmdirSync(d);
  });
  mkdirSync(join(folder,".work","task-metrics"),{recursive:true});
  for(const d of ["fast","out-fast"])mkdirSync(join(folder,d));
  for(const f of files)copyFileSync(join(import.meta.dirname,f),join(folder,f));
  writeFileSync(join(folder,"out-fast","server.mjs"),backend);
  const sdk="data:text/javascript,"+encodeURIComponent(`
    import {registerHooks} from "node:module";
    registerHooks({resolve(name,context,next){
      return next(name.startsWith("./.work/source/node_modules/")?new URL(name,${JSON.stringify(import.meta.url)}).href:name,context)
    }});
  `);
  return async (requests,keepOpen=false,argv=[],expectedExit=0)=>{
    const child=spawn(process.execPath,["--import",sdk,join(folder,"task-client.mjs"),
      "--game","demo","--task","scan",...argv],{cwd:tmpdir(),windowsHide:true,
      env:{...process.env,GAME_EXE:"Fixture.exe",GAME_INPUT:"",GAME_SKILLS:"0",TEST_SECRET:"private",
        NODE_OPTIONS:"",NODE_PATH:"",CODEX_THREAD_ID:""},timeout:6000});
    let output="",errors="";
    child.stdout.on("data",chunk=>output+=chunk);
    child.stderr.on("data",chunk=>errors+=chunk);
    for(const r of requests)child.stdin.write((typeof r==="string"?r:JSON.stringify(r))+"\n");
    if(!keepOpen)child.stdin.end();
    const [exit]=await once(child,"close");
    assert.equal(exit,expectedExit,errors);
    return output.trim().split("\n").map(line=>JSON.parse(line));
  };
}

test("JSONL requests share a restricted server and finish closes it even with stdin open",async t=>{
  const run=setup(t);
  const result=await run([{name:"game_window",args:{}},{name:"game_view",args:{}},
    {name:"game_inventory",args:{mode:"inspect"}},{name:"game_inventory",args:{mode:"run"}},
    {name:"game_inventory",args:{mode:"run"}},{name:"game_window",args:{}},
    {finish:true,completed:true},{name:"game_window",args:{}}],true);
  assert.equal(result.length,7);
  assert.deepEqual(result[0].result,{calls:1,input:"0",skills:"1",exe:"Fixture.exe",permission:false});
  assert.deepEqual(result[1],{result:{width:42},images:["YWJj"]});
  assert.equal(result[5].result.calls,6);
  const {current:a,previous}=result[6].metrics;
  assert.equal(previous,null);
  assert.deepEqual([a.mcpCalls,a.items,a.operations,a.observations,a.completed,a.llmCalls],[6,8,8,4,true,null]);
  assert.deepEqual([a.mcpObservations,a.mcpInputs],[4,2]);
  const [last]=await run([{finish:true,completed:true,items:3,operations:7,observations:2}]);
  assert.equal(last.metrics.delta.items,-5);
  assert.equal(last.metrics.delta.observations,-2);
});

test("director observations count requests separately from frames and verified inputs",async t=>{
  const run=setup(t);
  const requests=["sample","changes","watch","start","poll","stop","run"].map(mode=>({name:"game_director",args:{mode}}));
  const result=await run([...requests,{finish:true,completed:true}]);
  const m=result.at(-1).metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpObservations,m.observations,m.mcpInputs,m.operations],[7,5,5,1,2]);
});

test("one scene queue counts as one observation regardless of the number of frames",async t=>{
  const run=setup(t);
  const requests=[undefined,"image","ascii","map","delta","queue","learn","run"].map(mode=>({name:"game_scene",args:{mode}}));
  const result=await run([...requests,{finish:true,completed:true}]);
  const m=result.at(-1).metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpObservations,m.observations,m.mcpInputs,m.operations],[8,6,6,1,2]);
});

test("a stopped survey counts one observation and one input RPC, and only confirmed tooltips",async t=>{
  const run=setup(t);
  const [,last]=await run([{name:"game_scene",args:{mode:"survey",since:"a".repeat(24)}},
    {finish:true,completed:false}]);
  const m=last.metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpObservations,m.observations,m.mcpInputs,m.operations,m.items],
    [1,1,1,1,2,0]);
});

test("a local usage log requires launcher opt-in and cannot be selected by a finish message",async t=>{
  const run=setup(t);
  const directory=mkdtempSync(join(tmpdir(),"local-usage-"));
  const log=join(directory,"private.jsonl");
  writeFileSync(log,JSON.stringify({type:"token_usage_record",timestamp:1,payload:{
    response_id:"outside",usage:{input_tokens:50,cached_input_tokens:20,output_tokens:8}
  }}));
  t.after(()=>{unlinkSync(log);rmdirSync(directory)});
  const [denied]=await run([],false,["--log",log],1);
  assert.match(denied.error,/--usage/);
  const finish={finish:true,completed:true};
  const [invalid,off]=await run([{...finish,usage:true,path:log},finish]);
  assert.match(invalid.error,/Invalid task request/);
  assert.equal(off.metrics.current.usageState,"disabled");
  const [recorded]=await run([finish],false,["--usage","--log",log]);
  assert.equal(recorded.metrics.current.usageState,"recorded");
  assert.equal(recorded.metrics.current.llmCalls,0);
  assert.doesNotMatch(JSON.stringify(recorded),/private\.jsonl|outside/);
});

test("invalid arguments stay local, server failures are counted and EOF marks the task incomplete",async t=>{
  const run=setup(t);
  const replies=await run(["{bad",{name:"game_window",args:{},env:{GAME_INPUT:"1"}},
    {name:"unknown",args:{}},{finish:true,completed:true,items:-2},
    {name:"game_memory",args:{}},{name:"game_window",args:{}}]);
  assert.equal(replies.length,7);
  assert.ok(replies.slice(0,5).every(r=>typeof r.error==="string"));
  assert.match(replies[4].error,/Stale observation/);
  assert.equal(replies[5].result.calls,2);
  const a=replies[6].metrics.current;
  assert.equal(a.completed,false);
  assert.equal(a.mcpCalls,2);
  assert.equal(a.mcpErrors,1);
  assert.equal((await run([{finish:true,completed:true}]))[0].metrics.previous,null);
});
