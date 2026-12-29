import assert from "node:assert/strict";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

test("compiled scene rechecks an object by ID after hover and confirms the effect twice",{timeout:15000},async t=>{
  const client=new Client({name:"scene-action-check",version:"1"});
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:import.meta.dirname,stderr:"pipe",
    args:["--permission","--allow-fs-read=.","--allow-addons","--disable-proto=throw",
      "--preserve-symlinks","--preserve-symlinks-main","--import","./fixtures/director-window.mjs","out-fast/server.mjs"],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"0",GAME_SKILLS:"0",
      GAME_ADAPTER:"generic",GAME_SCENE_FIXTURE:"1"}
  });
  t.after(()=>client.close());
  await client.connect(transport);
  const call=async(args,name="game_scene")=>{
    const r=await client.callTool({name,arguments:args});
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  assert.deepEqual((await call({},"game_window")).matching,[{pid:417701,foreground:true,readiness:"ready"}]);
  const first=await call({mode:"map",review:0});
  const button=first.objects.find(o=>o.label==="Play");
  assert.deepEqual(button.actions,["click"]);
  const req={mode:"run",since:first.cursor,review:0,steps:[
    {op:"click",id:button.id,label:"Play",expect:{label:"Ready"}}]};
  await call({control:"cancel"},"game_window");
  assert.equal((await call(req)).state,"expired");
  const renewed=await call({mode:"map",review:0});
  req.since=renewed.cursor;
  req.steps[0].id=renewed.objects.find(o=>o.label==="Play").id;
  const result=await call(req);
  assert.equal(result.state,"complete",result.reason);
  const {attempts,verified,frames,ocrCalls}=result.metrics;
  assert.deepEqual([attempts,verified,frames,ocrCalls],[1,1,4,4]);
  assert.equal(result.reports[0].objects[0].label,"Ready");
  assert.equal((await call(req)).state,"expired");
});

test("compiled director watches across requests, cancels and verifies a virtual click over stdio",{timeout:20000},async t=>{
  const client=new Client({name:"director-check",version:"1"});
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:import.meta.dirname,stderr:"pipe",
    args:["--permission","--allow-fs-read=.","--allow-addons","--disable-proto=throw",
      "--preserve-symlinks","--preserve-symlinks-main","--import","./fixtures/director-window.mjs","out-fast/server.mjs"],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"0",GAME_ADAPTER:"generic"}
  });
  t.after(()=>client.close());
  await client.connect(transport);
  async function call(args,name="game_director"){
    const result=await client.callTool({name,arguments:args},undefined,{timeout:5000});
    assert.ok(!result.isError,result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  // Never send an input plan unless the fixture is the only configured target.
  assert.deepEqual((await call({},"game_window")).matching,[{pid:417701,foreground:true,readiness:"ready"}]);
  const region={x:12,y:20,width:8,height:8};
  const probes=[{id:"ready",kind:"color",region,rgb:[255,0,0],tolerance:0},
    {id:"done",kind:"color",region,rgb:[0,255,0],tolerance:0}];
  const preview=await call({region,previewWidth:160},"game_view");
  assert.equal(preview.input,false);
  assert.deepEqual(preview.preview,{width:8,height:8});
  const baseline=await call({mode:"events",region,waitMs:0},"game_fast");
  assert.equal(baseline.state,"baseline");
  const first=await call({mode:"changes",probes:[...probes,
    {id:"border",kind:"signature",region:{...region,x:0}}]});
  assert.equal(first.state,"snapshot");
  assert.equal(first.values.ready,100);
  const still=await call({mode:"changes",since:first.cursor});
  assert.equal(still.state,"unchanged");
  assert.deepEqual(still.values,{});
  assert.equal(still.metrics.reused,3);
  const poll=async predicate=>{
    for(let n=0;n<80;n++){
      const current=await call({mode:"poll"});
      if(predicate(current))return current;
      await delay(25);
    }
    assert.fail("Director did not reach expected state");
  };
  assert.equal((await call({mode:"start",probes,durationMs:6000,intervalMs:80})).state,"started");
  const watch=await poll(r=>r.state==="watching"&&r.metrics.frames>=2);
  assert.deepEqual(watch.values,{ready:100,done:0});
  assert.equal(watch.metrics.attempts,0);
  assert.equal((await call({mode:"stop"})).state,"cancelling");
  const stopped=await poll(r=>r.state==="stopped");
  assert.equal(stopped.reason,"Cancelled");
  // An unrelated input must not borrow a workflow's frame or cancel the watch.
  await call({mode:"start",probes,durationMs:6000,intervalMs:80});
  await poll(r=>r.state==="watching");
  const blocked=await client.callTool({name:"game_input",arguments:{input:{action:"hover",x:16,y:24}}});
  assert.ok(blocked.isError);
  assert.match(blocked.content[0].text,/workflow is already active/i);
  const control=control=>call({control},"game_window");
  assert.equal((await control("status")).workflow,"running");
  assert.equal((await control("cancel")).workflow,"cancelling");
  await poll(r=>r.state==="stopped");
  assert.equal((await control("status")).workflow,"idle");
  await call({region},"game_view");
  assert.equal((await control("cancel")).workflow,"idle");
  const stale=await client.callTool({name:"game_input",arguments:{input:{action:"hover",x:16,y:24}}});
  assert.ok(stale.isError);
  assert.match(stale.content[0].text,/observe with game_view/i);
  const guard=[{probe:"ready",op:"eq",value:100}];
  const step={input:{action:"mouse-left",x:16,y:24},guard,expect:[{probe:"done",op:"eq",value:100}]};
  const choose=options=>call({mode:"run",probes,viewport:{width:80,height:64},intervalMs:80,
    tasks:[{id:"press",priority:50,when:guard,steps:[{choose:options,waitMs:500}]}]});
  const press={id:"red",when:guard,...step};
  const unsafe=await choose([press,{...press,id:"duplicate"}]);
  assert.equal(unsafe.state,"stopped");
  assert.equal(unsafe.blocked.phase,"choose");
  assert.equal(unsafe.metrics.hovers,0);
  assert.equal(unsafe.metrics.attempts,0);
  const run=await choose([press,{...press,id:"green",when:step.expect,guard:step.expect,expect:guard}]);
  assert.equal(run.state,"complete",run.reason);
  assert.equal(run.events.find(e=>e.type==="verified").choice,"red");
  assert.deepEqual(run.values,{ready:0,done:100});
  assert.deepEqual([run.metrics.hovers,run.metrics.attempts,run.metrics.verified],[1,1,1]);
  assert.ok(run.metrics.frames>=3);
  const change=await call({mode:"changes",since:still.cursor});
  assert.equal(change.state,"delta");
  assert.deepEqual(change.values,{ready:0,done:100});
  const window=await call({mode:"changes",since:still.cursor,events:{stable:2,limit:1},
    durationMs:2000,intervalMs:80});
  assert.equal(window.state,"delta");
  assert.equal(window.metrics.frames,2);
  assert.deepEqual(window.events.map(row=>row.values),[change.values]);
  assert.equal((await call({mode:"changes",since:window.cursor})).state,"unchanged");
  const event=await call({mode:"events",region,after:baseline.hash,waitMs:0,stableFrames:1},"game_fast");
  assert.equal(event.state,"changed");
  assert.deepEqual((await call({mode:"poll"})).tasks,[{id:"press",state:"complete",verified:1}]);
});
