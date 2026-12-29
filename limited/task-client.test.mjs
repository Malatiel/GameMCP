import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readdirSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createInterface} from "node:readline";

// Use the real client and SDK in a private directory. The child only speaks
// the stdio protocol. No native bindings, real profiles or desktop are loaded.
const backend=`
import {createInterface} from "node:readline";
const recording=process.env.GAME_RECORD?(await import("./session-record.mjs")).startRecording(process.env.GAME_RECORD,"1.0.0"):null;
const trace={send(){}};
recording?.attach(trace);
let calls=0,active;
const respond=(id,result)=>{
  trace.send({id,result});
  console.log(JSON.stringify({jsonrpc:"2.0",id,result}));
};
const tools=["game_window","game_view","game_inventory","game_shortcut","game_memory","game_director","game_scene","game_input"].map(name=>({name,inputSchema:{type:"object"}}));
for await(const line of createInterface({input:process.stdin})){
  const {id,method,params}=JSON.parse(line);
  trace.onmessage?.({id,method,params});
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
    if(name==="game_window"&&args.control){
      const cancel=args.control==="cancel";
      result={content:[text({calls,workflow:active?(cancel?"cancelling":"running"):"idle"})]};
      if(cancel&&active){
        clearTimeout(active.timer);
        if(active.finishFirst){
          active.end("complete");
          setTimeout(respond,20,id,{isError:true,content:[{type:"text",text:"Control unavailable"}]});
          continue;
        }
        // The control reply arrives first. The workflow still owns its final report.
        setTimeout(active.end,20,"stopped");
        active=undefined;
      }
    }
    if(name==="game_view"){
      recording?.frame({width:2,height:2,data:Buffer.alloc(16)});
      result={content:[text({width:42}),{type:"image",mimeType:"image/png",data:"YWJj"}]};
    }
    if(name==="game_input")result={content:[text({ok:true})]};
    if(name==="game_input"&&args.observe){
      const {action}=args.input;
      result=action==="hover"?{content:[text({observedAgain:true,action,view:{width:42}}),
        {type:"image",mimeType:"image/png",data:"YWJj"}]}:
        {content:[text({observedAgain:false,action,observationFailed:true})]};
    }
    if(name==="game_director"||name==="game_scene")result={content:[text({metrics:{frames:9,verified:2}})]};
    if(name==="game_director"&&args.hold){
      const end=state=>{
        active=undefined;
        respond(id,{content:[text({state,metrics:{verified:1}})]});
      };
      active={end,timer:setTimeout(end,700,"complete"),finishFirst:args.finishFirst};
      continue;
    }
    if(name==="game_scene"&&args.mode==="survey")result={content:[text({
      state:"stopped",metrics:{frames:10,hovers:3,verified:2}
    })]};
    if(name==="game_inventory")result={content:[text(args.mode==="triage"?{state:"triaged",metrics:{verified:9}}:
      args.mode==="run"?{state:"complete",items:4}:{state:"observed",occupied:11})]};
    if(name==="game_inventory"&&args.mode==="triage"&&args.resume)result={content:[text({
      state:"triaged",resumed:true,metrics:{verified:14,reused:12,hovers:4}
    })]};
    if(name==="game_inventory"&&args.mode==="run"&&args.stop)result={content:[text({
      state:"stopped",items:1,resume:"private-resume",reason:"private ocr",
      diagnostics:{stage:"transfer",reason:"source_not_empty",cell:6,samples:3,elapsedMs:24,diffPpm:111}
    })]};
    if(name==="game_inventory"&&args.mode==="run"&&args.resume)result={content:[text({
      state:"complete",items:2,resumed:true,metrics:{samples:4,recovered:1,verificationMs:17,peakDiffPpm:200}
    })]};
    if(name==="game_inventory"&&args.mode==="sort")result={content:[text({
      state:"triaged",metrics:{verified:5}
    })]};
    if(name==="game_inventory"&&args.mode==="review")result={content:[text({
      state:"triaged",resumed:true,metrics:{verified:7,reused:5}
    })]};
    if(name==="game_inventory"&&args.mode==="execute")result={content:[text(args.blocked?
      {state:"review",items:7}:
      args.resume?{state:"partial",items:3,resumed:true,deferred:[5,9],metrics:{deferred:1,samples:3}}:
      {state:"paused",items:2,resume:"private",deferred:[5],metrics:{deferred:1,samples:2}}
    )]};
    if(name==="game_inventory"&&args.mode==="sort"&&args.preview===false)
      result={content:[text({state:"triaged",ticket:"a".repeat(24),groups:{s:[1,2]},held:[3],review:[4],
        unread:[],protected:[3],atlas:[{id:4,reason:"review",title:"Parcel"}],metrics:{verified:4}})]};
    if(name==="game_inventory"&&args.readyOnly&&args.ticket==="a".repeat(24)&&args.maxItems===1)
      result={content:[text({state:"paused",items:1,done:[1],pending:1,resume:"b".repeat(24),unresolved:[4]})]};
    if(name==="game_inventory"&&args.mode==="execute"&&args.resume==="b".repeat(24))
      result={content:[text({state:"partial",items:1,done:[2],resumed:true,unresolved:[4],remaining:[3,4]})]};
    if(name==="game_shortcut")result={content:[text({
      ok:false,reason:"private source path",diagnostics:{stage:"transfer",samples:1,elapsedMs:9,diffPpm:70}
    })]};
    if(name==="game_memory")result={isError:true,content:[{type:"text",text:"Stale observation"}]};
  }
  respond(id,result);
}
`;

function setup(t){
  const folder=mkdtempSync(join(tmpdir(),"task-client-"));
  const files=["task-client.mjs","task-meter.mjs","fast/meter.mjs","profile-store.mjs","session-tape.mjs"];
  const extras=["session-record.mjs","session-frames.mjs"];
  t.after(()=>{
    const dir=join(folder,".work","task-metrics");
    const sessions=join(folder,".work","sessions");
    if(existsSync(sessions)){
      for(const id of readdirSync(sessions)){
        for(const name of ["events.jsonl","frames.bin"])unlinkSync(join(sessions,id,name));
        rmdirSync(join(sessions,id));
      }
      rmdirSync(sessions);
    }
    for(const f of extras)unlinkSync(join(folder,"out-fast",f));
    for(const f of readdirSync(dir))unlinkSync(join(dir,f));
    for(const f of [...files,"out-fast/server.mjs"])unlinkSync(join(folder,f));
    for(const d of [dir,join(folder,".work"),join(folder,"fast"),join(folder,"out-fast"),folder])rmdirSync(d);
  });
  mkdirSync(join(folder,".work","task-metrics"),{recursive:true});
  for(const d of ["fast","out-fast"])mkdirSync(join(folder,d));
  for(const f of files)copyFileSync(join(import.meta.dirname,f),join(folder,f));
  for(const f of extras)copyFileSync(join(import.meta.dirname,f),join(folder,"out-fast",f));
  writeFileSync(join(folder,"out-fast","server.mjs"),backend);
  const sdk="data:text/javascript,"+encodeURIComponent(`
    import {registerHooks} from "node:module";
    registerHooks({resolve(name,context,next){
      return next(name.startsWith("./.work/source/node_modules/")||name==="./inventory-client.mjs"?
        new URL(name,${JSON.stringify(import.meta.url)}).href:name,context)
    }});
  `);
  return async (requests,keepOpen=false,argv=[],expectedExit=0,input=false)=>{
    const child=spawn(process.execPath,["--import",sdk,join(folder,"task-client.mjs"),
      "--game","demo","--task","scan",...argv],{cwd:tmpdir(),windowsHide:true,
      env:{...process.env,GAME_EXE:"Fixture.exe",GAME_INPUT:input?"1":"",GAME_SKILLS:"0",TEST_SECRET:"private",
        NODE_OPTIONS:"",NODE_PATH:"",CODEX_THREAD_ID:""},timeout:6000});
    let output="",errors="";
    child.stdout.on("data",chunk=>output+=chunk);
    child.stderr.on("data",chunk=>errors+=chunk);
    const closed=once(child,"close");
    const send=r=>child.stdin.write((typeof r==="string"?r:JSON.stringify(r))+"\n");
    if(typeof requests==="function"){
      const replies=createInterface({input:child.stdout})[Symbol.asyncIterator]();
      await requests(send,()=>replies.next());
    }else for(const r of requests)send(r);
    if(!keepOpen)child.stdin.end();
    const [exit]=await closed;
    assert.equal(exit,expectedExit,errors);
    return output.trim().split("\n").map(line=>JSON.parse(line));
  };
}

test("recording needs explicit opt-in and returns the completed tape ID with actual task RPCs",async t=>{
  const run=setup(t),calls=[{name:"game_view",args:{}},{finish:true,completed:true}];
  const normal=await run(calls);
  assert.equal(normal.at(-1).recording,undefined);
  const {metrics,recording}=(await run(calls,false,["--record","--record-mib","16"])).at(-1);
  assert.match(recording.id,/^[0-9a-f]{32}$/);
  assert.deepEqual([recording.complete,recording.frames,metrics.current.mcpCalls],[true,1,1]);
  for(const args of [["--record-mib","1"],["--record","--record-mib","8193"]]){
    const [reply]=await run([],false,args,1);
    assert.match(reply.error,/--record-mib/);
  }
});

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
  const view=a.rpcProfile.game_view;
  assert.deepEqual([view.calls,view.images,view.textBytes,view.imageBase64Bytes],[1,1,12,4]);
  const [last]=await run([{finish:true,completed:true,items:3,operations:7,observations:2}]);
  assert.equal(last.metrics.delta.items,-5);
  assert.equal(last.metrics.delta.observations,-2);
  assert.ok(last.metrics.comparisonNotes.includes("differentItemCounts"));
  assert.equal(last.metrics.perItem.delta.mcpCalls,-0.75);
});

test("the task report splits input RPCs by action while keeping arguments and skipped requests out",async t=>{
  const run=setup(t);
  const requests=["hover","hover","mouse-right","label","text","key","wheel","private-action"]
    .map(action=>({name:"game_input",args:{input:{action,text:"private-data"}}}));
  const replies=await run(["bad",...requests,{name:"game_memory",args:{}},{finish:true,completed:true}]);
  const {metrics}=replies.at(-1),m=metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpInputs,m.operations,m.mcpErrors],[9,8,6,1]);
  assert.deepEqual(Object.fromEntries(Object.entries(m.rpcProfile).map(([k,v])=>[k,v.calls])),{
    "game_input.hover":2,"game_input.mouse-right":1,"game_input.label":1,"game_input.text":1,
    "game_input.key":1,"game_input.wheel":1,"game_input.other":1,game_memory:1
  });
  assert.equal(m.rpcProfile.game_memory.errors,1);
  assert.doesNotMatch(JSON.stringify(metrics),/private|Stale observation/);
});

test("input with a follow-up preview counts a single RPC and only successful observations",async t=>{
  const run=setup(t);
  const observe={region:{x:0,y:0,width:42,height:42}};
  const requests=["hover","mouse-left"].map(action=>({name:"game_input",args:{input:{action,x:1,y:2},observe}}));
  const [ok,failed,last]=await run([...requests,{finish:true,completed:true}]);
  assert.deepEqual(ok,{result:{observedAgain:true,action:"hover",view:{width:42}},images:["YWJj"]});
  assert.equal(failed.result.observationFailed,true);
  const m=last.metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpErrors,m.mcpInputs,m.operations,m.mcpObservations,m.observations],
    [2,0,2,1,1,1]);
  assert.deepEqual(Object.keys(m.rpcProfile).sort(),["game_input.hover","game_input.mouse-left"]);
  assert.equal(m.rpcProfile["game_input.hover"].images,1);
  assert.equal(m.rpcProfile["game_input.mouse-left"].images,0);
});

const held={name:"game_director",args:{mode:"run",hold:true}};
const cancel={name:"game_window",args:{control:"cancel"}};
const status={name:"game_window",args:{control:"status"}};
const transfer={name:"game_inventory",args:{mode:"run"}};

test("cancel interrupts an outstanding workflow, skips queued input and preserves reply order",async t=>{
  const run=setup(t);
  const replies=await run([held,transfer,"{bad",cancel,transfer,cancel,
    {finish:true,completed:false,observations:3},transfer],true);
  assert.equal(replies.length,7);
  const [job,before,invalid,control,after,overlap,last]=replies;
  assert.equal(job.result.state,"stopped");
  assert.match(invalid.error,/Invalid task request/);
  assert.deepEqual(control.result,{calls:2,workflow:"cancelling"});
  for(const skipped of [before,after,overlap])assert.match(skipped.error,/cancel/i);
  const m=last.metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpErrors,m.mcpInputs,m.mcpObservations,m.operations,m.items,m.observations,m.completed],
    [2,0,1,0,1,0,3,false]);
  assert.deepEqual(Object.keys(m.rpcProfile).sort(),["game_director","game_window"]);
  assert.equal(m.rpcProfile.game_director.ms+m.rpcProfile.game_window.ms,m.mcpMs);
});

test("the client accepts fresh requests after the workflow and cancellation replies drain",async t=>{
  const run=setup(t);
  const [job,control,next,window,last]=await run(async(send,read)=>{
    send(held);
    send(cancel);
    await read();
    await read();
    send(status);
    send({name:"game_window",args:{}});
  });
  assert.equal(job.result.state,"stopped");
  assert.equal(control.result.workflow,"cancelling");
  assert.deepEqual(next.result,{calls:3,workflow:"idle"});
  assert.equal(window.result.calls,4);
  const m=last.metrics.current;
  assert.deepEqual([m.completed,m.mcpCalls,m.mcpInputs,m.mcpObservations,m.observations],[false,4,1,1,1]);
});

test("a failed control preserves completed work and never releases queued input on EOF",async t=>{
  const run=setup(t);
  const [job,before,control,after,last]=await run([{...held,args:{...held.args,finishFirst:true}},
    transfer,cancel,transfer]);
  assert.equal(job.result.state,"complete");
  assert.match(control.error,/Control unavailable/);
  for(const skipped of [before,after])assert.match(skipped.error,/cancel/i);
  const m=last.metrics.current;
  assert.deepEqual([m.completed,m.mcpCalls,m.mcpInputs,m.mcpErrors,m.operations,m.items],[false,2,1,1,1,0]);
});

test("oversized lines and a full queue cannot hide cancellation or leak an unsent payload",async t=>{
  const run=setup(t);
  const oversized=JSON.stringify({...transfer,args:{mode:"run",note:"private"+"x".repeat(1024*1024)}});
  const backlog=Array(260).fill(transfer);
  const replies=await run([held,oversized+"\r",...backlog,cancel]);
  assert.equal(replies.length,backlog.length+4);
  assert.equal(replies[0].result.state,"stopped");
  assert.match(replies[1].error,/Invalid task request/);
  assert.ok(replies.slice(2,-2).every(r=>/cancel|queue full/i.test(r.error)));
  assert.match(replies.at(-3).error,/queue full/i);
  assert.deepEqual(replies.at(-2).result,{calls:2,workflow:"cancelling"});
  assert.equal(replies.at(-1).metrics.current.mcpCalls,2);
  assert.doesNotMatch(JSON.stringify(replies),/private/);
});

test("malformed controls never preempt a call and a finish boundary ignores later cancellation",async t=>{
  const run=setup(t);
  const replies=await run([held,{...cancel,env:{}},{...cancel,args:{...cancel.args,unexpected:true}},
    {...cancel,args:{control:["cancel"]}},status,transfer,{finish:true,completed:true,operations:7},cancel]);
  assert.equal(replies.length,7);
  assert.equal(replies[0].result.state,"complete");
  for(const r of replies.slice(1,4))assert.match(r.error,/Invalid task request/);
  assert.deepEqual(replies[4].result,{calls:2,workflow:"idle"});
  assert.equal(replies[5].result.items,4);
  const m=replies[6].metrics.current;
  assert.deepEqual([m.completed,m.mcpCalls,m.operations,m.items,m.observations],[true,3,7,4,0]);
});

test("director observations count requests separately from frames and verified inputs",async t=>{
  const run=setup(t);
  const requests=["sample","changes","watch","start","poll","stop","run"].map(mode=>({name:"game_director",args:{mode}}));
  const result=await run([...requests,{finish:true,completed:true}]);
  const m=result.at(-1).metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpObservations,m.observations,m.mcpInputs,m.operations],[7,5,5,1,2]);
});

test("one inventory triage counts its verified cards but no transfers",async t=>{
  const run=setup(t);
  const [,last]=await run([{name:"game_inventory",args:{mode:"triage"}},{finish:true,completed:true}]);
  const m=last.metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpObservations,m.observations,m.mcpInputs,m.operations,m.items],
    [1,1,1,1,9,0]);
  assert.equal(m.inventoryProfile.triage,1);
  const [,next]=await run([{name:"game_inventory",args:{mode:"triage",resume:"checkpoint"}},
    {finish:true,completed:true}]);
  const {operations,inventoryProfile}=next.metrics.current;
  assert.deepEqual([operations,inventoryProfile.reused,inventoryProfile.resumed],[2,12,1]);
});

test("sort and review count new readings only, execute counts just the current transfer chunk",async t=>{
  const run=setup(t);
  const calls=[{mode:"sort"},{mode:"review"},{mode:"execute",blocked:true},{mode:"execute"},
    {mode:"execute",resume:"private"}].map(args=>({name:"game_inventory",args}));
  const m=(await run([...calls,{finish:true,completed:true}])).at(-1).metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpInputs,m.observations,m.mcpObservations,m.operations,m.items],
    [5,5,2,2,12,5]);
  const p=m.inventoryProfile;
  assert.deepEqual([p.triage,p.run,p.resumed,p.reused,p.paused,p.partial,p.deferred,p.samples],
    [2,3,2,5,1,1,2,5]);
  assert.doesNotMatch(JSON.stringify(m),/private/);
});

const inventorySort={name:"inventory_sort",args:{name:"cargo",useRoutes:true,chunkSize:1,
  rules:{protect:["Locked"],classify:[{category:"food",phrases:["Fruit"]}]},watch:{x:1,y:2,width:40,height:30}}};
test("the local sort requires input and meters the underlying RPCs exactly once",async t=>{
  const run=setup(t),calls=[inventorySort,{finish:true,completed:true}];
  const [blocked,off]=await run(calls);
  assert.match(blocked.error,/unavailable/);
  assert.equal(off.metrics.current.mcpCalls,0);
  const [reply,{metrics,recording}]=await run(calls,false,["--record"],0,true);
  const r=reply.result,m=metrics.current;
  assert.deepEqual([r.state,r.items,r.held,r.unresolved,r.metrics.rpc,r.metrics.resumes],["partial",2,[3],[4],3,1]);
  assert.deepEqual([m.mcpCalls,m.items,m.operations,m.inventoryProfile.run,m.inventoryProfile.resumed],[3,2,6,2,1]);
  assert.deepEqual(Object.keys(m.rpcProfile),["game_inventory"]);
  assert.equal(recording.complete,true);
  assert.doesNotMatch(JSON.stringify(metrics),/Parcel|cargo|ticket|inventory_sort/);
});

test("a queued cancel prevents an automatic transfer even if the survey wins the race",async t=>{
  const run=setup(t);
  const [reply,control,last]=await run([inventorySort,cancel,{finish:true,completed:false}],false,[],0,true);
  assert.equal(reply.result.state,"stopped");
  assert.equal(reply.result.reason,"cancelled");
  assert.equal(control.result.workflow,"idle");
  assert.equal(last.metrics.current.items,0);
  assert.equal(last.metrics.current.inventoryProfile?.run??0,0);
});

test("the JSONL client returns checkpoints to the caller but only persists aggregate inventory diagnostics",async t=>{
  const run=setup(t);
  const finish={finish:true,completed:true};
  const [stop,resume,declined,last]=await run([{name:"game_inventory",args:{mode:"run",stop:true}},
    {name:"game_inventory",args:{mode:"run",resume:"private-resume"}},
    {name:"game_shortcut",args:{mode:"transfer"}},finish]);
  assert.equal(stop.result.resume,"private-resume");
  assert.equal(resume.result.resumed,true);
  assert.equal(declined.result.ok,false);
  const m=last.metrics.current;
  assert.deepEqual([m.mcpCalls,m.mcpErrors,m.operations,m.items],[3,0,3,3]);
  assert.deepEqual(m.inventoryProfile,{
    run:2,triage:0,transfer:1,stopped:2,paused:0,resumed:1,reused:0,recovered:1,
    samples:8,verificationMs:50,peakDiffPpm:200,
    stages:{transfer:2},reasons:{source_not_empty:1,other:1}
  });
  const [rejected,next]=await run([{...finish,inventoryProfile:m.inventoryProfile},finish]);
  assert.match(rejected.error,/Invalid task request/);
  assert.equal(next.metrics.current.inventoryProfile,null);
  assert.deepEqual(next.metrics.previous.inventoryProfile,m.inventoryProfile);
  assert.doesNotMatch(JSON.stringify([last,next]),/private|resume"|ocr|cell/);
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
  assert.equal(off.metrics.current.compactions,null);
  const [recorded]=await run([finish],false,["--usage","--log",log]);
  assert.equal(recorded.metrics.current.usageState,"recorded");
  assert.equal(recorded.metrics.current.llmCalls,0);
  assert.equal(recorded.metrics.current.compactions,0);
  assert.ok(recorded.metrics.comparisonNotes.includes("noRecordedResponses"));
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
  assert.ok(replies[6].metrics.comparisonNotes.includes("incompleteRun"));
  const next=(await run([{finish:true,completed:true}]))[0].metrics;
  assert.equal(next.previous,null);
  assert.ok(next.comparisonNotes.includes("noCompletedBaseline"));
});
