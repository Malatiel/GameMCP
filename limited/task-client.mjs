// One local server and one timed task per JSONL connection. Only the trusted
// launcher chooses the executable, profile, input capability and usage opt-in.
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import {once} from "node:events";
import {createInterface} from "node:readline";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {openTaskMeter,isObservation,countsVerified} from "./task-meter.mjs";

const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const counters=["items","operations","observations"];
const allowed=(obj,keys)=>Object.keys(obj).every(k=>keys.includes(k));
async function send(data){
  if(!process.stdout.write(JSON.stringify(data)+"\n"))await once(process.stdout,"drain");
}

function request(line,tools){
  if(Buffer.byteLength(line)>1024*1024)return null;
  let obj;
  try{obj=JSON.parse(line)}catch{return null}
  if(!object(obj))return null;
  if(obj.finish===true){
    if(!allowed(obj,["finish","completed",...counters])||typeof obj.completed!=="boolean"||
       counters.some(k=>Object.hasOwn(obj,k)&&!count(obj[k])))return null;
    return obj;
  }
  if(!allowed(obj,["name","args"])||!tools.has(obj.name)||!object(obj.args))return null;
  return obj;
}

function account(stats,{name,args},result){
  if(isObservation(name,args.mode))stats.observations++;
  if(name==="game_inventory"&&args.mode==="run"&&count(result.items)){
    stats.items+=result.items;
    stats.operations+=result.items;
  }
  if(name==="game_shortcut"&&args.mode==="transfer"&&result.ok===true){
    stats.items++;
    stats.operations++;
  }
  if(name==="game_input"&&args.input?.action!=="hover")stats.operations++;
  if(countsVerified(name,args.mode)&&count(result.metrics?.verified))
    stats.operations+=result.metrics.verified;
}

async function execute(client,meter,stats,req){
  const {name,args}=req;
  const timeout=name==="game_inventory"||args.mode==="batch"?125000:65000;
  const reply=await meter.call(name,()=>client.callTool({name,arguments:args},undefined,{timeout}),args.mode);
  const [first,...parts]=reply.content;
  if(reply.isError)return {error:first?.text?.slice(0,320)||"Tool failed"};
  const result=JSON.parse(first.text);
  const images=parts.map(part=>{
    if(part.type!=="image"||part.mimeType!=="image/png"||typeof part.data!=="string")
      throw Error("Unexpected preview");
    return part.data;
  });
  account(stats,req,result);
  return {result,...(images.length?{images}:{})};
}

async function run(){
  const {values}=parseArgs({options:{game:{type:"string"},task:{type:"string"},usage:{type:"boolean"},log:{type:"string"}}});
  const {game,task,usage,log}=values;
  if(log!==undefined&&(!usage||!log.trim())){
    await send({error:"--log requires --usage and a local session log path."});
    process.exitCode=1;
    return;
  }
  const meter=openTaskMeter({game,task,usage,path:log});
  const env={GAME_EXE:process.env.GAME_EXE??"",GAME_INPUT:process.env.GAME_INPUT==="1"?"1":"0",
    GAME_FAST:"1",GAME_MEMORY:"1",GAME_SKILLS:"1",NODE_OPTIONS:"",NODE_PATH:""};
  for(const name of ["GAME_PATCH","GAME_PROFILE","GAME_ADAPTER"])
    if(process.env[name])env[name]=process.env[name];
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:fileURLToPath(new URL("out-fast/",import.meta.url)),
    args:["--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw","--permission",
      "--allow-addons","--allow-fs-read=.","--allow-fs-write=./profiles","server.mjs"],
    env,stderr:"ignore"
  });
  const client=new Client({name:"local-game-task",version:"1"});
  const stats={items:0,operations:0,observations:0};
  let completed=false;
  try{
    await client.connect(transport);
    const tools=new Set((await client.listTools()).tools.map(t=>t.name).filter(s=>/^game_[a-z_]+$/.test(s)));
    const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
    for await(const line of lines){
      const req=request(line,tools);
      if(!req){await send({error:"Invalid task request or unavailable tool"});continue}
      if(req.finish){
        completed=req.completed;
        for(const key of counters)if(req[key]!==undefined)stats[key]=req[key];
        break;
      }
      let output;
      try{output=await execute(client,meter,stats,req)}
      catch{output={error:"Request failed. Check the game before continuing."}}
      await send(output);
    }
  }finally{
    process.stdin.destroy();
    await client.close();
  }
  await send({metrics:await meter.finish({completed,...stats})});
}

try{await run()}
catch{
  await send({error:"Task unavailable. Check --game, --task, the local build and measurement storage."});
  process.exitCode=1;
}
