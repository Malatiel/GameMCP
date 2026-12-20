import assert from "node:assert/strict";
import test from "node:test";
import {setTimeout as delay} from "node:timers/promises";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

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
  assert.deepEqual((await call({},"game_window")).matching,[{pid:417701,foreground:true,readiness:"virtual-window"}]);
  const region={x:12,y:20,width:8,height:8};
  const probes=[{id:"ready",kind:"color",region,rgb:[255,0,0],tolerance:0},
    {id:"done",kind:"color",region,rgb:[0,255,0],tolerance:0}];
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
  const guard=[{probe:"ready",op:"eq",value:100}];
  const step={input:{action:"mouse-left",x:16,y:24},guard,expect:[{probe:"done",op:"eq",value:100}]};
  const run=await call({mode:"run",probes,viewport:{width:80,height:64},intervalMs:80,
    tasks:[{id:"press",priority:50,when:guard,steps:[step]}]});
  assert.equal(run.state,"complete",run.reason);
  assert.deepEqual(run.values,{ready:0,done:100});
  assert.deepEqual([run.metrics.hovers,run.metrics.attempts,run.metrics.verified],[1,1,1]);
  assert.ok(run.metrics.frames>=3);
  assert.deepEqual((await call({mode:"poll"})).tasks,[{id:"press",state:"complete",verified:1}]);
});
