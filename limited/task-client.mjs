// One local server and one timed task per JSONL connection. Only the trusted
// launcher chooses the executable, profile, input capability and usage opt-in.
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";
import {once} from "node:events";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {openTaskMeter,isObservation,countsVerified,countsTransfers} from "./task-meter.mjs";

const object=x=>x!==null&&typeof x==="object"&&!Array.isArray(x);
const count=x=>Number.isSafeInteger(x)&&x>=0;
const counters=["items","operations","observations"];
const allowed=(obj,keys)=>Object.keys(obj).every(k=>keys.includes(k));
const maxLine=1024*1024;
async function send(data){
  if(!process.stdout.write(JSON.stringify(data)+"\n"))await once(process.stdout,"drain");
}

// Keep reading through an oversized line so the next control is still reachable.
async function* lines(){
  const buffer=Buffer.allocUnsafe(maxLine);
  let length=0,cr=false;
  const line=()=>length<=maxLine?buffer.toString("utf8",0,length):"";
  for await(const chunk of process.stdin){
    for(const byte of chunk){
      if(byte===13||byte===10){
        if(byte!==10||!cr)yield line();
        length=0;
      }else{
        if(length<maxLine)buffer[length]=byte;
        length++;
      }
      cr=byte===13;
    }
  }
  if(length)yield line();
}

function request(line,tools){
  if(!line)return null;
  let obj;
  try{obj=JSON.parse(line)}catch{return null}
  if(!object(obj))return null;
  if(obj.finish===true){
    if(!allowed(obj,["finish","completed",...counters])||typeof obj.completed!=="boolean"||
       counters.some(k=>Object.hasOwn(obj,k)&&!count(obj[k])))return null;
    return obj;
  }
  if(!allowed(obj,["name","args"])||!tools.has(obj.name)||!object(obj.args))return null;
  if(obj.name==="game_window"&&(!allowed(obj.args,["control"])||
      ![undefined,"status","cancel"].includes(obj.args.control)))return null;
  return obj;
}

// Only cancel can overlap a call. Keep its reply in line order, including any
// final report from the interrupted workflow, and never replay pending work.
async function session(tools,call){
  const queue=[];
  const skipped="Request not sent due to cancellation. Observe again.";
  let pending,finish,cancelling=false,bytes=0;
  // Coalesce overflow replies instead of blocking stdin ahead of a cancel.
  function reject(error){
    const tail=queue.at(-1);
    if(tail?.error===error)tail.count++;
    else queue.push({error,count:1});
  }
  async function dispatch(req){
    if(req.name!=="inventory_sort")return call(req);
    // The control reply cannot drain until this job returns. A cancel is
    // therefore visible to the helper between every pair of actual RPCs.
    try{
      const {sortInventory}=await import("./inventory-client.mjs");
      return await sortInventory(call,req.args,{cancelled:()=>cancelling});
    }catch{return {error:"Inventory workflow unavailable. Check current state before continuing."}}
  }
  async function drain(){
    while(queue.length){
      const job=queue.shift();
      if(job.error){
        for(let i=0;i<job.count;i++)await send({error:job.error});
      }else if(job.control){
        await send(await job.control);
        cancelling=false;
      }else{
        bytes-=job.size;
        await send(cancelling?{error:skipped}:await dispatch(job.req));
      }
    }
    pending=undefined;
  }
  for await(const line of lines()){
    const size=Buffer.byteLength(line);
    const req=size<=maxLine?request(line,tools):null;
    if(req?.finish){finish=req;break}
    if(cancelling)reject(skipped);
    else if(req?.name==="game_window"&&req.args.control==="cancel"){
      cancelling=true;
      queue.push({control:call(req)});
    }else if(queue.length>=128||bytes+size>4*maxLine)reject("Task queue full. Request not sent.");
    else if(!req)reject("Invalid task request or unavailable tool");
    else{
      bytes+=size;
      queue.push({req,size});
    }
    pending??=drain();
  }
  await pending;
  return finish;
}

function account(stats,{name,args},result,mode){
  if(isObservation(name,mode,result))stats.observations++;
  // items covers only this chunk. Ignore cumulative lists and preflight counts.
  if(countsTransfers(name,mode,result?.state)&&count(result.items)){
    stats.items+=result.items;
    stats.operations+=result.items;
  }
  if(name==="game_shortcut"&&args.mode==="transfer"&&result.ok===true){
    stats.items++;
    stats.operations++;
  }
  if(name==="game_input"&&args.input?.action!=="hover")stats.operations++;
  if(countsVerified(name,mode)&&count(result.metrics?.verified)){
    // A resumed inspection includes prior cards in verified. Count only new work.
    const {verified,reused}=result.metrics;
    stats.operations+=name==="game_inventory"&&count(reused)?Math.max(0,verified-reused):verified;
  }
}

function decode(reply){
  const [first,...parts]=reply.content;
  if(reply.isError)return {error:first?.text?.slice(0,320)||"Tool failed"};
  const result=JSON.parse(first.text);
  const images=parts.map(part=>{
    if(part.type!=="image"||part.mimeType!=="image/png"||typeof part.data!=="string")
      throw Error("Unexpected preview");
    return part.data;
  });
  return {result,...(images.length?{images}:{})};
}

async function execute(client,meter,stats,req){
  const {name,args}=req;
  const mode=name==="game_window"?args.control:name==="game_input"?args.input?.action:args.mode;
  const timeout=name==="game_inventory"||args.mode==="batch"?125000:65000;
  const reply=await meter.call(name,()=>client.callTool({name,arguments:args},undefined,{timeout}),mode,decode);
  if(!reply.error)account(stats,req,reply.result,mode);
  return reply;
}

async function run(){
  const {values}=parseArgs({options:{game:{type:"string"},task:{type:"string"},usage:{type:"boolean"},log:{type:"string"},
    record:{type:"boolean"},"record-mib":{type:"string"}}});
  const {game,task,usage,log}=values;
  if(log!==undefined&&(!usage||!log.trim())){
    await send({error:"--log requires --usage and a local session log path."});
    process.exitCode=1;
    return;
  }
  const meter=openTaskMeter({game,task,usage,path:log});
  const limit=values["record-mib"]??"1024";
  if((values["record-mib"]!==undefined&&!values.record)||!/^\d{1,4}$/.test(limit)||+limit<1||+limit>8192){
    await send({error:"--record-mib requires --record and a limit of 1 to 8192 MiB."});
    process.exitCode=1;
    return;
  }
  const tapes=values.record?await import("./session-tape.mjs"):undefined;
  const recording=tapes?.newSession();
  const env={GAME_EXE:process.env.GAME_EXE??"",GAME_INPUT:process.env.GAME_INPUT==="1"?"1":"0",
    GAME_FAST:"1",GAME_MEMORY:"1",GAME_SKILLS:"1",NODE_OPTIONS:"",NODE_PATH:"",
    GAME_RECORD:recording?recording.id+":"+limit:""};
  for(const name of ["GAME_PATCH","GAME_PROFILE","GAME_ADAPTER"])
    if(process.env[name])env[name]=process.env[name];
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:fileURLToPath(new URL("out-fast/",import.meta.url)),
    args:["--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw","--permission",
      "--allow-addons","--allow-fs-read=.","--allow-fs-write=./profiles",
      ...(recording?["--allow-fs-write="+recording.directory]:[]),"server.mjs"],
    env,stderr:"ignore"
  });
  const client=new Client({name:"local-game-task",version:"1"});
  const stats={items:0,operations:0,observations:0};
  let completed=false;
  try{
    await client.connect(transport);
    if(recording&&!tapes.recordingStarted(recording.directory))
      throw Error("The installed server did not start recording");
    const tools=new Set((await client.listTools()).tools.map(t=>t.name).filter(s=>/^game_[a-z_]+$/.test(s)));
    if(env.GAME_INPUT==="1"&&tools.has("game_inventory"))tools.add("inventory_sort");
    const finish=await session(tools,req=>execute(client,meter,stats,req)
      .catch(()=>({error:"Request failed. Check the game before continuing."})));
    if(finish){
      completed=finish.completed;
      for(const key of counters)if(finish[key]!==undefined)stats[key]=finish[key];
    }
  }finally{
    process.stdin.destroy();
    await client.close();
  }
  const metrics=await meter.finish({completed,...stats});
  if(!recording)return send({metrics});
  const {id,directory}=recording;
  try{
    const {live,cases}=tapes.readTape(directory);
    if(live.rpc!==metrics.current.mcpCalls)throw Error("Recording call count mismatch");
    await send({metrics,recording:{id,complete:true,frames:live.frames,cases:cases.length,bytes:live.frameBytes}});
  }catch{
    await send({metrics,recording:{id,complete:false,error:"Incomplete recording. Check space and recording limit. Do not retry inputs."}});
    process.exitCode=1;
  }
}

try{await run()}
catch{
  await send({error:"Task unavailable. Check --game, --task, the local build and measurement storage."});
  process.exitCode=1;
}
