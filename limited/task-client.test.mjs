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
const tools=["game_window","game_view","game_inventory","game_memory"].map(name=>({name,inputSchema:{type:"object"}}));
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
  return async (requests,keepOpen=false)=>{
    const child=spawn(process.execPath,["--import",sdk,join(folder,"task-client.mjs"),
      "--game","demo","--task","scan"],{cwd:tmpdir(),windowsHide:true,
      env:{...process.env,GAME_EXE:"Fixture.exe",GAME_INPUT:"",GAME_SKILLS:"0",TEST_SECRET:"private",
        NODE_OPTIONS:"",NODE_PATH:"",CODEX_THREAD_ID:""},timeout:6000});
    let output="",errors="";
    child.stdout.on("data",chunk=>output+=chunk);
    child.stderr.on("data",chunk=>errors+=chunk);
    for(const r of requests)child.stdin.write((typeof r==="string"?r:JSON.stringify(r))+"\n");
    if(!keepOpen)child.stdin.end();
    const [exit]=await once(child,"close");
    assert.equal(exit,0,errors);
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
