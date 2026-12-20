// Client-side only. No desktop calls, file writes, game input or inference.
import {execFile} from "node:child_process";
import {createHash} from "node:crypto";
import {cpus,freemem,totalmem} from "node:os";
import {join} from "node:path";
import {parseArgs,promisify} from "node:util";
import {compareWindows} from "./flow-profiler.mjs";
import {currentUsage} from "./fast/meter.mjs";

const scope=()=>createHash("sha256").update(process.env.CODEX_THREAD_ID??"standalone").digest("hex").slice(0,16);
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const rounded=n=>Math.round(n*100)/100;
const mib=n=>rounded(n/1048576);

// Query an installed NVIDIA driver only when requested. A failed query is not 0% load.
export async function gpuSnapshot(){
  if(process.platform!=="win32"||!process.env.SystemRoot)return null;
  try{
    const binary=join(process.env.SystemRoot,"System32","nvidia-smi.exe");
    const {stdout}=await promisify(execFile)(binary,[
      "--query-gpu=index,utilization.gpu,memory.used","--format=csv,noheader,nounits"
    ],{windowsHide:true,timeout:1800,maxBuffer:16384});
    const rows=stdout.trim().split(/\r?\n/).map(line=>line.split(",").map(Number));
    return validGpu(rows)?rows:null;
  }catch{return null}
}
const validGpu=rows=>Array.isArray(rows)&&rows.length>0&&rows.length<=32&&rows.every(row=>
  Array.isArray(row)&&row.length===3&&row.every(integer)&&row[1]<=100);

export function snapshot(gpu=null){
  const cores=cpus();
  let busy=0,idle=0;
  for(const {times:t} of cores){
    busy+=t.sys+t.user+t.nice+t.irq;
    idle+=t.idle;
  }
  return {at:Date.now(),thread:scope(),cores:cores.length,busy,idle,ram:totalmem()-freemem(),gpu};
}

export const encodeMark=s=>"m1."+Buffer.from(JSON.stringify(s)).toString("base64url");
export function decodeMark(text){
  if(!/^m1\.[a-zA-Z0-9_-]{1,2048}$/.test(text))throw Error("Invalid mark");
  const m=JSON.parse(Buffer.from(text.slice(3),"base64url"));
  if(m.thread!==scope()||![m.at,m.busy,m.idle,m.ram,m.cores].every(integer)||m.at>Date.now()||
    (m.gpu!==null&&!validGpu(m.gpu)))throw Error("Invalid counters or thread");
  return m;
}

export function hostLoad(a,b){
  if(a.at>=b.at||a.cores!==b.cores||b.busy<a.busy||b.idle<a.idle)throw Error("Invalid snapshot order");
  const busy=b.busy-a.busy,total=busy+b.idle-a.idle;
  return {cpuPct:total?rounded(100*busy/total):null,
    ramUsedMiB:[mib(a.ram),mib(b.ram)],
    gpuSamples:[a.gpu,b.gpu]};
}

function bounds(pair){
  const marks=pair.split(",").map(decodeMark);
  if(marks.length!==2)throw Error("Expected two snapshots");
  return {start:marks[0].at,end:marks[1].at,load:hostLoad(...marks)};
}

function numbers(input){
  if(typeof input!=="string"||input.length>1024||!/^[-\d.,]+$/.test(input))throw Error("Numeric fields required");
  const fields=input.split(",");
  if(fields.length>64||fields.some(n=>!/^[-]?\d+(?:\.\d+)?$/.test(n)||!Number.isFinite(Number(n))))
    throw Error("Invalid numeric field");
  return fields.map(Number);
}
export function score(expected,answer){
  if(expected===undefined&&answer===undefined)return null;
  const reference=numbers(expected);
  if(answer==="review")return {expected:reference,actual:null,correct:false};
  const actual=numbers(answer);
  return {expected:reference,actual,correct:reference.length===actual.length&&reference.every((n,i)=>n===actual[i])};
}

function observation(window,usage,accuracy){
  const {input,cached,output}=usage;
  const llmCalls=usage.llmCalls??usage.calls;
  return {start:usage.start,end:usage.end,durationMs:usage.durationMs,host:window.load,accuracy,
    llmCalls,input,cached,uncached:input-cached,output,total:input+output,net:input-cached+output};
}

export async function live({live,other,log:path,expected,answer,second}){
  const a=bounds(live);
  const scoreA=score(expected,answer);
  if(other===undefined){
    if(second!==undefined)throw Error("Missing second interval");
    const usage=await currentUsage({start:a.start,end:a.end,path});
    return {scope:"thread-recorded-responses",a:observation(a,usage,scoreA)};
  }
  const b=bounds(other),scoreB=score(expected,second);
  const range=w=>w.start+","+w.end;
  const pair=await compareWindows(range(a),range(b),{path});
  const A=observation(a,pair.a,scoreA),B=observation(b,pair.b,scoreB);
  return {scope:pair.scope,a:A,b:B,bMinusA:{...pair.bMinusA,net:B.net-A.net},
    bothVerified:scoreA===null?null:scoreA.correct&&scoreB.correct};
}

async function run(v){
  const only=keys=>Object.keys(v).every(key=>keys.includes(key));
  if(v.live&&only(["live","other","expected","answer","second","log"]))return live(v);
  if(v.history&&only(["history"]))return (await import("./benchmark-replay.mjs")).history();
  if(v.offline&&only(["offline","runs","gpu"])){
    const runs=Number(v.runs??3);
    if(!integer(runs)||runs<1||runs>10)throw Error("Run count from 1 to 10");
    return (await import("./benchmark-replay.mjs")).replay(runs,v.gpu);
  }
  throw Error("Invalid mode");
}

async function main(){
  try{
    const flag={type:"boolean"},arg={type:"string"};
    const {values:v}=parseArgs({options:{mark:flag,gpu:flag,live:arg,other:arg,
      expected:arg,answer:arg,second:arg,log:arg,offline:flag,runs:arg,history:flag}});
    if(v.mark&&Object.keys(v).every(k=>["gpu","mark"].includes(k))){
      console.log(encodeMark(snapshot(v.gpu?await gpuSnapshot():null)));
    }else{
      const report=await run(v);
      console.log(JSON.stringify(report));
      if(v.offline&&report.runs.some(r=>!r.correct))process.exitCode=2;
    }
  }catch{
    console.error("Check mode, marks, session or fixtures. --history and --offline need private archives. For public fixtures run node compare-public.mjs --runs 5.");
    process.exitCode=1;
  }
}
if(import.meta.main)void main();
