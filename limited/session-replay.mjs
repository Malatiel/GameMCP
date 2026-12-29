// Offline entry. The only tools here live in an in-memory SDK pair. Actions
// are observations in a timeline and cannot become commands or imports.
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {readTape,sessionPath} from "./session-tape.mjs";
import {openFrameReader} from "./session-frames.mjs";
import {cacheBudget,compareCases} from "./session-analysis.mjs";
import {detectTooltip} from "./tooltip-vision.mjs";

// Offline candidate. Compare exact rows instead of encoding or hashing a
// witness. Skip the detector's integral image only for an unchanged watch.
function equalRows(before,after,r){
  for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(before.width*y+r.x),end=start+4*r.width;
    if(before.data.compare(after.data,start,end,start,end)!==0)return false;
  }
  return true;
}
const unchanged={
  detectTooltip(sample){
    const {before,first,last,watch}=sample;
    return equalRows(before,first,watch)&&equalRows(before,last,watch)?null:detectTooltip(sample);
  },
  reference({before,after,regions,primary}){
    const same=r=>equalRows(before,after,r);
    return primary?same(regions[0]):regions.some(same);
  }
};

// Verify every capture, including those that never reached a detector.
// Adjacent equal observations have one backing block and distinct timestamps.
export async function replay(directory,{runs=3,batchSize=16,candidate="unchanged",timeline=false,cacheMiB=64}={}){
  if(!["current","unchanged"].includes(candidate))throw Error("Invalid candidate");
  cacheBudget(cacheMiB);
  const tape=readTape(directory),reader=openFrameReader(join(directory,"frames.bin"));
  try{
    const start=performance.now();
    let previous;
    for(const frame of tape.frames){
      if(previous!==frame.offset)reader.read(frame);
      previous=frame.offset;
    }
    const verifyMs=Math.round(performance.now()-start);
    const offline=await compareCases(tape.cases,index=>reader.read(tape.frames[index]),{
      runs,batchSize,batch:candidate==="unchanged"?unchanged:{},cacheMiB,resetReader:reader.resetKey
    });
    const matched=[offline.single,offline.batch].every(arm=>arm.errors===0&&arm.mismatches===0);
    const report={session:tape.digest,live:tape.live,verifyMs,candidate,offline,
      agreement:offline.cases?matched:null};
    // Keep pixels and frame descriptors out of the report.
    if(timeline){
      let index=0;
      report.timeline=tape.events.map(({seq,ms,type,id,rpc,name,mode,action,ok,state,failed,reason,items,
        x,y,steps,uncertain,verified,observationFailed,expected,frame,before,first,last,after})=>({
          seq,ms,type,id,rpc,name,mode,action,ok,state,failed,reason,items,x,y,steps,uncertain,verified,observationFailed,
          frame,before,first,last,after,detected:type==="tooltip"?expected!==null:undefined,
          visible:type==="reference"?expected:undefined,accepted:type==="transfer"?expected.ok:type==="aim"?expected:undefined,
          case:["tooltip","transfer","crop","reference","aim"].includes(type)?index++:undefined}));
    }
    return report;
  }finally{reader.close()}
}

async function main(){
  const str={type:"string"};
  const {values}=parseArgs({options:{id:str,runs:str,"batch-size":str,"cache-mib":str,candidate:str,timeline:{type:"boolean"}}});
  const report=await replay(sessionPath(values.id),{runs:Number(values.runs??3),
    batchSize:Number(values["batch-size"]??16),candidate:values.candidate,timeline:values.timeline,
    cacheMiB:Number(values["cache-mib"]??64)});
  console.log(JSON.stringify(report));
  if(report.agreement===false)process.exitCode=2;
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{await main()}
  catch{
    console.error("Replay unavailable. Check --id, recording integrity and options (--runs 1..30, --batch-size 1..64, --cache-mib 0..256, --candidate current|unchanged).");
    process.exitCode=1;
  }
}
