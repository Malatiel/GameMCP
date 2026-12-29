import assert from "node:assert/strict";
import test from "node:test";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

// The preload refuses the desktop addon. The virtual window reports actual
// move and tap attempts independently of the server's return value.
for(const [state,readiness,action,moves,taps] of [
  ["held","modifier_or_mouse_held","hover",0,0],
  ["captured","mouse_captured","mouse-left",0,0],
  ["missing",undefined,"hover",0,0],
  ["after","ready","mouse-left",1,0],
  ["after","ready","hover",1,0],
  ["ready","ready","hover",1,0],
  ["ready","ready","mouse-left",1,1]
])test(`compiled ${action} checks pointer readiness in state ${state}`,{timeout:15000},async t=>{
  const client=new Client({name:"pointer-check",version:"1"});
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:import.meta.dirname,stderr:"pipe",
    args:["--permission","--allow-fs-read=.","--allow-addons","--disable-proto=throw",
      "--preserve-symlinks","--preserve-symlinks-main","--import","./fixtures/director-window.mjs","out-fast/server.mjs"],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"0",GAME_SKILLS:"0",
      GAME_ADAPTER:"generic",GAME_POINTER_FIXTURE:state}
  });
  t.after(()=>client.close());
  await client.connect(transport);
  const send=(name,args)=>client.callTool({name,arguments:args},undefined,{timeout:5000});
  const call=async(name,args)=>{
    const r=await send(name,args);
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  };
  assert.deepEqual((await call("game_window",{})).matching,
    [{pid:417701,foreground:true,...(readiness?{readiness}:{})}]);
  await call("game_view",{region:{x:12,y:20,width:8,height:8}});
  const command={input:{action,x:16,y:24}};
  const reply=await send("game_input",command);
  if(state==="ready"){
    assert.ok(!reply.isError,reply.content[0].text);
    assert.equal(JSON.parse(reply.content[0].text).action,action);
  }else{
    assert.ok(reply.isError);
    assert.match(reply.content[0].text,/pointer not ready/i);
  }
  const stale=await send("game_input",command);
  assert.ok(stale.isError);
  assert.match(stale.content[0].text,/observe with game_view/i);
  const {lines}=await call("game_read",{compact:true,language:"en-US"});
  assert.deepEqual(lines.map(line=>line[2]),[`moves=${moves},taps=${taps}`]);
});
