// Offline only. The tool accepts indices into a validated recording. Neither
// the task client's launcher nor the desktop engine is imported here.
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {isDeepStrictEqual} from "node:util";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {McpServer} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/server/mcp.js";
import {InMemoryTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/inMemory.js";
import {z} from "./.work/source/node_modules/zod/index.js";
import {detectTooltip} from "./tooltip-vision.mjs";
import {transferEvidence} from "./fast/transfer.mjs";
import {pixels} from "./preview.mjs";
import {sameHighlightedItem} from "./inventory-aim.mjs";
import {createHoverProof,matchesHoverProof} from "./inventory-proof.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const clipFrame=({data,width,height},r)=>sharp(data,{raw:{width,height,channels:4}})
  .extract({left:r.x,top:r.y,width:r.width,height:r.height}).png().toBuffer();

// Frame lookup and integrity errors abort the comparison. A candidate
// failure is local to that probe.
function inputs(c,load){
  if(c.type==="crop")return {frame:load(c.frame),region:{...c.region}};
  if(c.type==="aim"){
    const triple=t=>({before:load(t.before),first:load(t.first),last:load(t.last)});
    const survey=c.survey?{...triple(c.survey),card:{...c.survey.card}}:undefined;
    return {...triple(c),regions:c.regions.map(r=>({...r})),survey};
  }
  if(c.type==="tooltip")return {before:load(c.before),first:load(c.first),last:load(c.last),
    point:{...c.point},watch:{...c.watch}};
  if(c.type==="reference")return {before:load(c.before),after:load(c.after),
    regions:c.regions.map(r=>({...r})),primary:c.primary,png:c.png};
  return {before:load(c.before),after:load(c.after),source:{...c.source},
    destination:{...c.destination},empty:c.empty===null?null:{...c.empty}};
}

export function cacheBudget(cacheMiB){
  if(!Number.isInteger(cacheMiB)||cacheMiB<0||cacheMiB>256)
    throw Error("Expected a replay frame cache of 0 to 256 MiB");
  return cacheMiB*1024**2;
}

// Count future reads in exactly the order used by inputs(), independent of
// algorithm, batch boundaries and candidate failures. Cache only within one
// pass. Keep a private buffer until the final use, then hand it to the probe.
// Frame IDs stay distinct even for equal blocks captured at different times.
function passFrames(loadFrame,uses,limitBytes){
  const left=new Map(uses),cache=new Map();
  const stats={limitBytes,requests:0,reads:0,hits:0,evictions:0,peakBytes:0};
  let retained=0;
  function load(id){
    stats.requests++;
    const remaining=left.get(id)-1;
    left.set(id,remaining);
    const hit=cache.get(id);
    if(hit){
      stats.hits++;
      cache.delete(id);
      if(!remaining){
        retained-=hit.data.length;
        return hit;
      }
      cache.set(id,hit);
      return {...hit,data:Buffer.from(hit.data)};
    }
    stats.reads++;
    const frame=loadFrame(id);
    if(!remaining||!limitBytes||frame.data.length>limitBytes)return frame;
    const {width,height,data}=frame;
    // Bound both retained RGBA bytes and the number of tiny entries. A
    // subarray must never silently retain an entire larger backing buffer.
    while(cache.size>=256||retained+data.length>limitBytes){
      const oldest=cache.keys().next().value;
      retained-=cache.get(oldest).data.length;
      cache.delete(oldest);
      stats.evictions++;
    }
    const copy=Buffer.allocUnsafeSlow(data.length);
    data.copy(copy);
    cache.set(id,{width,height,data:copy});
    retained+=data.length;
    stats.peakBytes=Math.max(stats.peakBytes,retained);
    return frame;
  }
  return {load,stats};
}

// The first neutral check requires the primary. Subsequent samples can
// retain any surviving witness. The list is the original pre-check set.
async function reference({before,after,regions,primary,png},clip){
  if(png){
    const hash=async frame=>createHash("sha256").update(await clip(frame,regions[0])).digest("hex");
    return await hash(before)===await hash(after);
  }
  const same=r=>pixels(before,r).slice(0,24)===pixels(after,r).slice(0,24);
  return primary?same(regions[0]):regions.some(same);
}

async function evaluate(type,input,algorithm){
  if(type==="aim"){
    const {survey,...live}=input;
    if(!survey)return algorithm.sameHighlightedItem(live);
    const proof=algorithm.createHoverProof({...survey,regions:live.regions});
    if(!proof)throw Error("Survey proof unavailable");
    return algorithm.matchesHoverProof(proof,live);
  }
  if(type==="tooltip")return (await algorithm.detectTooltip(input))?.box??null;
  const clip=algorithm.clipFrame;
  if(type==="reference")return algorithm.reference(input,clip);
  if(type==="crop")return createHash("sha256").update(await clip(input.frame,input.region)).digest("hex");
  const {before,after,source,destination,empty}=input;
  const [sourceBefore,sourceAfter,destinationBefore,destinationAfter,reference]=await Promise.all([
    clip(before,source),clip(after,source),clip(before,destination),clip(after,destination),
    empty===null?null:clip(before,empty)
  ]);
  const {ok,sourceChanged,sourceEmpty,destinationChanged,reason}=await algorithm.transferEvidence({
    sourceBefore,sourceAfter,destinationBefore,destinationAfter,empty:reference??sourceAfter,diagnostics:true
  },{sharp});
  return {ok,sourceChanged,sourceEmpty,destinationChanged,reason:reason??null};
}

// The response never includes pixels, hashes, exception text or arbitrary
// output from an experimental implementation. Indices are zero-based.
async function review(cases,loadFrame,algorithm,start,count){
  const rows=[];
  let computeMs=0,loadMs=0;
  for(let i=start;i<start+count;i++){
    const loading=performance.now();
    const c=cases[i],input=inputs(c,loadFrame);
    const begin=performance.now();
    loadMs+=begin-loading;
    let actual;
    try{
      actual=await evaluate(c.type,input,algorithm);
    }catch{rows.push({error:true});continue}
    finally{computeMs+=performance.now()-begin}
    rows.push({mismatch:!isDeepStrictEqual(actual,c.expected),
      noTooltip:c.type==="tooltip"&&actual===null,
      lostReference:c.type==="reference"&&!actual,
      rejectedAim:c.type==="aim"&&actual===false,
      rejectedTransfer:c.type==="transfer"&&!actual.ok});
  }
  return {content:[{type:"text",text:JSON.stringify({rows,computeMs,loadMs})}]};
}

async function request(client,arm,start,count){
  const reply=await client.callTool({name:"replay_review",arguments:{arm,start,count}});
  if(reply.isError)throw Error("Offline replay frame or request failed");
  const result=JSON.parse(reply.content[0].text);
  if(result.rows.length!==count)throw Error("Incomplete comparison");
  return result;
}

async function trial(client,arm,length,size){
  const counts={rpc:0,errors:0,mismatches:0,noTooltip:0,lostReferences:0,rejectedAim:0,rejectedTransfers:0,firstErrors:[],firstMismatches:[]};
  const startTime=performance.now();
  let computeMs=0,loadMs=0;
  for(let start=0;start<length;start+=size){
    const count=Math.min(size,length-start);
    counts.rpc++;
    const result=await request(client,arm,start,count);
    computeMs+=result.computeMs;
    loadMs+=result.loadMs;
    for(const [offset,row] of result.rows.entries()){
      if(row.noTooltip)counts.noTooltip++;
      if(row.lostReference)counts.lostReferences++;
      if(row.rejectedAim)counts.rejectedAim++;
      if(row.rejectedTransfer)counts.rejectedTransfers++;
      if(row.error||row.mismatch){
        const first=row.error?counts.firstErrors:counts.firstMismatches;
        if(first.length<8)first.push(start+offset);
        counts[row.error?"errors":"mismatches"]++;
      }
    }
  }
  return {counts,ms:performance.now()-startTime,computeMs,loadMs};
}

const round=n=>Math.round(n*1000)/1000;
function median(values){
  if(!values.length)return null;
  const sorted=values.toSorted((a,b)=>a-b),mid=(sorted.length-1)/2;
  return round((sorted[Math.floor(mid)]+sorted[Math.ceil(mid)])/2);
}
function summary(rows){
  const counts=rows[0].counts;
  if(rows.some(r=>!isDeepStrictEqual(counts,r.counts)))throw Error("Inconsistent replay counters across runs");
  const wall=counts.rpc?rows.map(r=>r.ms):[],compute=counts.rpc?rows.map(r=>r.computeMs):[];
  const load=counts.rpc?rows.map(r=>r.loadMs):[];
  return {...counts,medianMs:median(wall),medianComputeMs:median(compute),medianLoadMs:median(load),
    samplesMs:wall.map(round),samplesComputeMs:compute.map(round),samplesLoadMs:load.map(round)};
}

// Options may supply pure function overrides in trusted JS tests. They do
// not come from a recording. Both arms use the current code by default.
export async function compareCases(cases,loadFrame,{runs=3,batchSize=16,single={},batch={},cacheMiB=0,resetReader}={}){
  if(!Number.isInteger(runs)||runs<1||runs>30||!Number.isInteger(batchSize)||batchSize<1||batchSize>64)
    throw Error("Expected 1 to 30 runs and a batch size of 1 to 64");
  const limit=cacheBudget(cacheMiB),uses=new Map();
  const byType={tooltip:0,transfer:0,crop:0,reference:0,aim:0};
  for(const c of cases){
    if(!Object.hasOwn(byType,c?.type))throw Error("Unknown replay case");
    byType[c.type]++;
    inputs(c,id=>{uses.set(id,(uses.get(id)??0)+1)});
  }
  const defaults={detectTooltip,transferEvidence,clipFrame,reference,sameHighlightedItem,createHoverProof,matchesHoverProof};
  const algorithms={single:{...defaults,...single},batch:{...defaults,...batch}};
  const server=new McpServer({name:"offline-analysis",version:"1"});
  const client=new Client({name:"offline-comparison",version:"1"});
  const [front,back]=InMemoryTransport.createLinkedPair();
  let pass;
  server.registerTool("replay_review",{inputSchema:z.object({
    arm:z.enum(["single","batch"]),start:z.int().nonnegative(),count:z.int().min(0).max(64)
  }).strict()},({arm,start,count})=>review(cases,pass?.load,algorithms[arm],start,count));
  const trials={single:[],batch:[]};
  try{
    await server.connect(back);
    await client.connect(front);
    // Prime the SDK once without reading any recorded frames. Alternate
    // starting positions. Counters describe one measured pass in either arm.
    if(cases.length)await request(client,"single",0,0);
    for(let i=0;i<runs;i++)for(const arm of i%2?["batch","single"]:["single","batch"]){
      resetReader?.();
      pass=passFrames(loadFrame,uses,limit);
      const result=await trial(client,arm,cases.length,arm==="single"?1:batchSize);
      result.counts.frameCache=pass.stats;
      trials[arm].push(result);
      pass=undefined;
    }
  }finally{
    await client.close();
    await server.close();
  }
  return {transport:"in-memory",warmupRpc:cases.length?1:0,cases:cases.length,runs,batchSize,byType,
    single:summary(trials.single),batch:summary(trials.batch)};
}
