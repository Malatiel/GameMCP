// Compare two paths over the same virtual desktop through the compiled MCP
// server. The fixture blocks the native desktop binding and any real clicks.
import assert from "node:assert/strict";
import {join} from "node:path";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const root=import.meta.dirname;
const client=new Client({name:"survey-bench",version:"1"});
const transport=new StdioClientTransport({command:process.execPath,cwd:join(root,"out-fast"),
  args:["--permission","--allow-fs-read="+root,"--allow-addons","--disable-proto=throw",
    "--preserve-symlinks","--preserve-symlinks-main",
    "--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,"server.mjs"],
  env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"0",GAME_SKILLS:"0",
    GAME_ADAPTER:"generic",GAME_PATCH:"synthetic",GAME_SURVEY_FIXTURE:"bench"}});
const region={x:0,y:0,width:25,height:64},watch={x:40,y:20,width:27,height:14};
const points=Array.from({length:8},(_,i)=>({x:12,y:4+8*i}));
const expected=points.map((_,i)=>["Power",String(i+1)]);
async function trial(batch){
  let calls=0,contentBytes=0;
  const call=async(name,args)=>{
    const reply=await client.callTool({name,arguments:args});
    calls++;
    contentBytes+=Buffer.byteLength(JSON.stringify(reply.content));
    assert.ok(!reply.isError,reply.content[0].text);
    return JSON.parse(reply.content[0].text);
  };
  const start=performance.now();
  const readings=[];
  if(batch){
    const {cursor}=await call("game_scene",{mode:"map",region,review:0});
    const series=await call("game_scene",{mode:"survey",since:cursor,points,watch});
    assert.equal(series.state,"complete",series.reason);
    assert.equal(series.metrics.attempts,0);
    for(const entry of series.reports)readings.push(...entry.lines);
  }else{
    for(const {x,y} of points){
      await call("game_view",{region:{x:x-3,y:y-3,width:7,height:7}});
      await call("game_input",{input:{action:"hover",x,y}});
      const {reports}=await call("game_scene",{region:watch,
        steps:[{op:"sample",delayMs:50},{op:"sample",delayMs:100}]});
      assert.equal(reports[1].state,"unchanged");
      for(const row of reports[0].objects)readings.push(row.slice(1));
    }
  }
  const ms=performance.now()-start;
  assert.deepEqual(readings,expected);
  return {ms:Math.round(ms),calls,contentBytes};
}

try{
  await client.connect(transport);
  const first=await client.callTool({name:"game_window",arguments:{}});
  assert.deepEqual(JSON.parse(first.content[0].text).matching,
    [{pid:417701,foreground:true,readiness:"virtual-window"}]);
  // Alternate which method runs first. Exclude one warmup of each.
  await trial(false);await trial(true);
  const result={single:[],survey:[]};
  for(let i=0;i<5;i++)for(const batch of i%2?[true,false]:[false,true])
    result[batch?"survey":"single"].push(await trial(batch));
  console.log(JSON.stringify({fixture:"virtual",points:points.length,runs:result},null,2));
}finally{await client.close()}
