import test from "node:test";
import assert from "node:assert/strict";
import {fileURLToPath} from "node:url";
import {readFileSync} from "node:fs";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

test("executables with a double suffix do not inherit another game's pack",{timeout:20000},async t=>{
  const client=new Client({name:"pack-check",version:"1"});
  const script=fileURLToPath(new URL("../Start-GameMCP.ps1",import.meta.url));
  const transport=new StdioClientTransport({command:"pwsh.exe",
    args:["-NoProfile","-NonInteractive","-File",script,"-GameExe","FlightDeck.exe.exe","-NoMemory"],stderr:"pipe"});
  t.after(()=>client.close());
  await client.connect(transport);
  const reply=await client.callTool({name:"game_fast",arguments:{mode:"status"}});
  assert.ok(!reply.isError);
  assert.equal(JSON.parse(reply.content[0].text).adapter,"generic");
});

test("public PowerShell launcher ignores ambient input and serves a real stdio client",{timeout:20000},async t=>{
  const client=new Client({name:"read-only-check",version:"1"});
  const script=fileURLToPath(new URL("../Start-GameMCP.ps1",import.meta.url));
  const transport=new StdioClientTransport({
    command:"pwsh.exe",args:["-NoProfile","-NonInteractive","-File",script,"-GameExe","FlightDeck.exe","-NoMemory"],
    env:{GAME_INPUT:"1",GAME_EXE:"Invalid.exe",GAME_ADAPTER:"poe2"},stderr:"pipe"
  });
  t.after(()=>client.close());
  await client.connect(transport);
  const json=path=>JSON.parse(readFileSync(new URL(path,import.meta.url),"utf8"));
  const {version}=json("../package.json");
  const lock=json("../package-lock.json");
  assert.equal(lock.version,version);
  assert.equal(lock.packages[""].version,version);
  assert.equal(client.getServerVersion().version,version);
  const names=(await client.listTools()).tools.map(t=>t.name);
  assert.deepEqual(names.sort(),["game_director","game_fast","game_flow","game_intent","game_read","game_scene","game_view","game_window"]);
  const call=(name,args)=>client.callTool({name,arguments:args},undefined,{timeout:5000});
  const status=await call("game_window",{control:"status"});
  assert.deepEqual(JSON.parse(status.content[0].text),
    {version,configured:true,input:false,memory:"process",workflow:"idle"});
  const idle=await call("game_director",{mode:"poll"});
  assert.deepEqual(JSON.parse(idle.content[0].text),{state:"idle"});
  const run=await call("game_director",{mode:"run"});
  assert.equal(run.isError,true);
  assert.match(run.content[0].text,/invalid|allowed|read-only/i);
  const result=await call("game_fast",{mode:"status"});
  assert.ok(!result.isError);
  const state=JSON.parse(result.content[0].text);
  assert.equal(state.serverVersion,version);
  assert.equal(state.input,false);
  assert.equal(state.adapter,"flight-deck");
  assert.equal(state.memory,"process");
  assert.equal(state.warning,undefined);
  const denied=await call("game_flow",{mode:"navigate",steps:[{action:"open.systems",label:"Systems",expect:"Thrusters"}]});
  assert.equal(denied.isError,true);
  assert.match(denied.content[0].text,/invalid|allowed|read-only/i);
});
