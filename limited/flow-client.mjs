// Manual one-shot client for the project's restricted stdio MCP. No network.
// Start a new connection to load game_flow even when a chat still has the old schema.
// CLI defaults to metadata only. --images returns exact indexed PNGs in memory.
// For a functions.exec fallback, run with --images --compact and max_output_tokens:300000.
// Parse stdout in memory. Emit each image({type:"image",mimeType,data}) in order
// and text() only the remaining report. Do not print or store the raw response.
// --profile adds clientProfile for tools/call traffic. Use flow-profiler.mjs
// separately for two complete thread intervals, including model review.
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import {fileURLToPath} from "node:url";
import {currentUsage} from "./fast/meter.mjs";
import {parseReply,encodeReport} from "./flow-response.mjs";
import {profileTransport} from "./flow-profiler.mjs";
import {parseArgs} from "node:util";
import {text} from "node:stream/consumers";

const {values}=parseArgs({options:{
  status:{type:"boolean"},since:{type:"string"},images:{type:"boolean"},compact:{type:"boolean"},
  skills:{type:"boolean"},profile:{type:"boolean"},usage:{type:"boolean"},tool:{type:"string"},repeat:{type:"string"}
}});
const tool=values.tool??"game_flow";
if(!["game_flow","game_skills","game_memory","game_inventory","game_director","game_scene","game_intent","game_window","game_fast","game_view","game_read","game_rank","game_activate","game_shortcut"].includes(tool))
  throw Error("Unsupported one-shot tool");
if(["game_skills","game_memory","game_inventory"].includes(tool)&&!values.skills)throw Error("Supply --skills to enable SQLite memory");
const repeat=Number(values.repeat??1);
if(!Number.isInteger(repeat)||repeat<1||repeat>5||(repeat>1&&tool!=="game_fast"))throw Error("Only observations may repeat");
const args=values.status?null:JSON.parse(await text(process.stdin));
if(tool==="game_director"&&["start","poll","stop"].includes(args?.mode))
  throw Error("Use watch, or use a persistent MCP connection for start/poll/stop");
if(tool==="game_inventory"&&args.mode!=="inspect")throw Error("Use task-client.mjs for a persistent inventory session");
if(tool==="game_intent"&&["prepare","take","run"].includes(args?.mode))throw Error("Use a persistent intent session");
if(tool==="game_scene"&&(args?.since||["delta","learn","run","survey"].includes(args?.mode)))
  throw Error("Use task-client.mjs for a persistent scene session");
if(repeat>1&&!["auto","character","layout","hud","scan"].includes(args.mode))throw Error("Not a repeatable observation");
// Selection belongs to the trusted launcher. A request can never name an exe.
// An unconfigured client can inspect the tool list but can never capture or act.
const env={GAME_EXE:process.env.GAME_EXE??"",
  GAME_INPUT:process.env.GAME_INPUT==="1"?"1":"0",
  GAME_FAST:"1",GAME_MEMORY:"1",GAME_SKILLS:values.skills?"1":"0",NODE_OPTIONS:"",NODE_PATH:""};
for(const name of ["GAME_PATCH","GAME_PROFILE","GAME_ADAPTER"])if(process.env[name])env[name]=process.env[name];
const start=Date.now();
const transport=new StdioClientTransport({
  command:process.execPath,cwd:fileURLToPath(new URL("out-fast/",import.meta.url)),
  args:["--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw","--permission","--allow-addons",
    "--allow-fs-read=.","--allow-fs-write=./profiles","server.mjs"],
  env
});
const client=new Client({name:"local-game-flow",version:"1"});
const profiler=values.profile?profileTransport(transport):null;
const call=async(name,args)=>{
  const reply=await client.callTool({name,arguments:args},undefined,{timeout:args?.mode==="batch"?115000:65000});
  if((name==="game_fast"||name==="game_view"||name==="game_inventory"||name==="game_scene"||name==="game_intent")&&!reply.isError){
    const [part,...parts]=reply.content;
    const report=JSON.parse(part.text);
    if(parts.length){
      report.imageCount=parts.length;
      if(values.images)report.images=parts.map(({type,mimeType,data})=>{
        if(type!=="image"||mimeType!=="image/png")throw Error("Unexpected preview");
        return {mimeType,data};
      });
    }
    return report;
  }
  return parseReply(reply,values.images);
};
let report;
try{
  await client.connect(profiler?.transport??transport);
  if(values.status){
    const tools=(await client.listTools()).tools.map(t=>t.name);
    if(env.GAME_INPUT==="1"&&!tools.includes("game_flow"))throw Error("Missing workflow");
    report={tools,server:tools.includes("game_fast")?await call("game_fast",{mode:"status"}):{state:"unconfigured"},game:await call("game_window",{})};
  }else{
    if(repeat===1)report=await call(tool,args);
    else {
      report={observations:[]};
      for(let i=0;i<repeat;i++){
        const start=performance.now();
        const current=await call(tool,args);
        report.observations.push({...current,rpcMs:Math.round(performance.now()-start)});
        if(current.state==="review"||current.imageCount)break;
      }
    }
  }
}catch(e){
  report={state:"error",reason:String(e.message).slice(0,160)};
  process.exitCode=1;
}finally{await client.close()}
report.wallMs=Date.now()-start;
if(profiler)report.clientProfile=profiler.snapshot();
if(values.usage||values.since)try{
  report.usage=await currentUsage({start:values.since});
  report.usage.scope=values.since?"thread-since":"thread-current-turn";
}catch{report.usage={state:"unavailable"}}
if(tool==="game_intent"&&args?.format==="table"&&report.state==="complete"&&report.table&&!values.profile&&!values.usage&&!values.since&&!report.decision&&!report.warning&&!report.memory)console.log(report.table);
else try{console.log(["game_fast","game_view","game_inventory","game_scene","game_intent"].includes(tool)?JSON.stringify(report):await encodeReport(report,values.compact))}
catch(error){
  console.log(JSON.stringify({state:"error",reason:String(error.message).slice(0,160)}));
  process.exitCode=1;
}
