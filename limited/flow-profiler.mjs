// Client-side only. Metrics retain neither the JSON-RPC payloads nor the log records.
// Place --mark calls around each complete, nonoverlapping search. Close the interval
// after the model receives the results. Only responses already recorded then count.
import {parseArgs} from "node:util";
import {currentUsage} from "./fast/meter.mjs";

// The local stdio SDK serializes one compact JSON-RPC message plus LF per line.
// Count tools/call only, before parseReply, filtering or optional image compression.
// Re-encode incoming messages in that same format. Image bytes are decoded sizes.
const lineBytes=msg=>Buffer.byteLength(JSON.stringify(msg))+1;
export function profileTransport(raw){
  const pending=new Map(),startedMs=Date.now();
  const stats={mcpCalls:0,mcpMs:0,requestBytes:0,responseBytes:0,imageCount:0,imageBytes:0,errors:0};
  const transport={
    start(){
      raw.onclose=()=>transport.onclose?.();
      raw.onerror=e=>transport.onerror?.(e);
      raw.onmessage=(msg,extra)=>{
        if(!msg.method&&pending.has(msg.id)){
          stats.mcpMs+=performance.now()-pending.get(msg.id);
          pending.delete(msg.id);
          stats.responseBytes+=lineBytes(msg);
          if(msg.error||msg.result?.isError)stats.errors++;
          if(Array.isArray(msg.result?.content)){
            for(const part of msg.result.content){
              if(part?.type!=="image"||typeof part.data!=="string")continue;
              stats.imageCount++;
              stats.imageBytes+=Buffer.byteLength(part.data,"base64");
            }
          }
        }
        transport.onmessage?.(msg,extra);
      };
      return raw.start();
    },
    close:()=>raw.close(),
    send(msg,options){
      if(msg.method==="tools/call"&&msg.id!=null){
        stats.requestBytes+=lineBytes(msg);
        stats.mcpCalls++;
        pending.set(msg.id,performance.now());
      }
      return raw.send(msg,options);
    }
  };
  return {transport,snapshot:()=>({
    startedMs,endedMs:Date.now(),...stats,mcpMs:Math.round(stats.mcpMs*100)/100,
    unanswered:pending.size
  })};
}

function interval(s){
  if(typeof s!=="string"||!/^\d{1,16},\d{1,16}$/.test(s))throw Error("Expected two epoch marks");
  const [start,end]=s.split(",").map(Number);
  if(start>=end||end>Date.now())throw Error("Expected closed interval");
  return {start,end};
}

export async function compareWindows(a,b,{path}={}){
  const A=interval(a),B=interval(b);
  const [first,second]=A.start<B.start?[A,B]:[B,A];
  if(first.end>second.start)throw Error("Overlapping search windows");
  const read=async bounds=>{
    const {calls,...usage}=await currentUsage({...bounds,path});
    return {...usage,llmCalls:calls,total:usage.input+usage.output};
  };
  const baseline=await read(A),candidate=await read(B);
  // measure() deduplicates inside each window. Reject an ID that also occurs
  // in another window (or the gap) instead of charging the same response twice.
  const span=await read({start:first.start,end:second.end});
  const gap=first.end===second.start?0:(await read({start:first.end,end:second.start})).llmCalls;
  if(span.llmCalls!==gap+baseline.llmCalls+candidate.llmCalls)
    throw Error("Duplicate model response across intervals");
  const bMinusA={};
  for(const key of ["durationMs","llmCalls","input","cached","uncached","output","total"])
    bMinusA[key]=candidate[key]-baseline[key];
  return {scope:"thread-recorded-responses",a:baseline,b:candidate,bMinusA};
}

if(import.meta.main){
  try{
    const pair={type:"string"};
    const {values}=parseArgs({options:{mark:{type:"boolean"},a:pair,b:pair}});
    if(values.mark&&values.a===undefined&&values.b===undefined)console.log(Date.now());
    else if(!values.mark)console.log(JSON.stringify(await compareWindows(values.a,values.b)));
    else throw Error();
  }catch{
    console.error("Expected --mark or --a START_MS,END_MS --b START_MS,END_MS. Check thread metering and closed, disjoint intervals.");
    process.exitCode=1;
  }
}
