// Real bundled MCP, Node permissions and SQLite. A synthetic window and an
// isolated profile directory replace the desktop and any user data.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {copyFileSync,mkdtempSync,mkdirSync,unlinkSync,rmdirSync} from "node:fs";
import {join} from "node:path";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import {openProfiles} from "./profile-store.mjs";
import {openSkillStore} from "./skill-store.mjs";
import {planRoute} from "./routes.mjs";

test("compiled game_skills recalls a verified route over read-only stdio and refuses input",{timeout:20000},async t=>{
  const root=import.meta.dirname;
  const cwd=mkdtempSync(join(root,".work","skill-stdio-"));
  const directory=join(cwd,"profiles");
  const parts=["profile-store.mjs","skill-store.mjs","skill-library.mjs","routes.mjs","memory-store.mjs"];
  mkdirSync(directory);
  for(const name of parts)copyFileSync(join(root,"out-fast",name),join(cwd,name));
  const profiles=openProfiles("GameMCP.Virtual.Director.exe",{directory});
  const skills=openSkillStore(profiles.game,{directory});
  const patch=createHash("sha256").update(JSON.stringify(["1111222233334444",""])).digest("hex").slice(0,16);
  const scheme="keyboard-mouse",skill="inspect_unit";
  const route={scheme,from:"start",to:"units",name:"select.unit",skill};
  let saved;
  try{
    saved=planRoute({mode:"navigate",language:"en-US",route,steps:[
      {label:"Units",expect:"Capacity",action:"view.units"}]},{profiles,skills,patch,width:80,height:64}).success(48);
  }finally{skills.close()}
  const client=new Client({name:"skill-check",version:"1"});
  t.after(async()=>{
    await client.close();
    for(const name of parts)unlinkSync(join(cwd,name));
    unlinkSync(join(directory,"skills.sqlite"));
    unlinkSync(join(directory,"memory.sqlite"));
    rmdirSync(directory);
    rmdirSync(cwd);
  });
  const transport=new StdioClientTransport({command:process.execPath,cwd,stderr:"pipe",
    args:["--permission","--allow-fs-read="+root,"--allow-fs-write="+directory,"--allow-addons",
      "--disable-proto=throw","--preserve-symlinks","--preserve-symlinks-main",
      "--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,join(root,"out-fast","server.mjs")],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"0",GAME_MEMORY:"1",GAME_SKILLS:"1",GAME_ADAPTER:"generic"}
  });
  let diagnostics="";
  transport.stderr.on("data",chunk=>{diagnostics+=chunk});
  try{await client.connect(transport)}catch(e){t.diagnostic(diagnostics);throw e}
  const names=(await client.listTools()).tools.map(t=>t.name);
  assert.ok(names.includes("game_skills")&&!names.includes("game_input"));
  const send=(name,args)=>client.callTool({name,arguments:args},undefined,{timeout:5000});
  async function call(args,name="game_skills"){
    const r=await send(name,args);
    assert.ok(!r.isError,r.content[0].text);
    return JSON.parse(r.content[0].text);
  }
  assert.equal((await call({mode:"status"})).active,1);
  assert.equal((await call({mode:"suggest",genre:"rts",limit:1})).suggestions[0].skill,skill);
  assert.deepEqual(await call({},"game_window"),{configured:true,input:false,matching:[{pid:417701,foreground:true}]});
  const q={mode:"recall",scheme,skill};
  const found=await call(q);
  assert.equal(found.available,1);
  assert.equal(found.routes[0].proof,saved.proof);
  assert.equal((await call({...q,language:"ru-RU"})).available,0);
  const plan=await call({mode:"path",route:{scheme,from:"start",to:"units"}},"game_flow");
  assert.equal(plan.path[0].proof,saved.proof);
  assert.equal(plan.metrics.inputs,0);
  assert.ok((await send("game_flow",{mode:"navigate",route:{...route,proof:saved.proof}})).isError);
  for(const bad of [{mode:"forget"},{...q,skill:"run.script"},{...q,code:"extra"},{mode:"status",limit:1}])
    assert.ok((await send("game_skills",bad)).isError);
});
