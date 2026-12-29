import {adaptiveSurvey} from "./scene-adaptive.mjs";
import {createHash} from "node:crypto";
import {pixels} from "./scene.mjs";
import {classifyLines} from "./inventory-rules.mjs";
import {highlightEvidence} from "./inventory-highlight.mjs";

const center=r=>({x:r.x+Math.floor(r.width/2),y:r.y+Math.floor(r.height/2)});
const maxTitles=64,maxTitleBytes=2*1024*1024;

// Copy only the detected card's upper band while OCR
// finishes. A subarray would retain the whole desktop-sized frame.
function titleBand(frame,{x,y,width,height},source){
  if(width>4096)return;
  const rows=Math.min(144,Math.floor(height*.75),Math.max(32,Math.ceil(width*72/400)));
  if(x<source.x+source.width&&source.x<x+width&&y<source.y+source.height&&source.y<y+rows)return;
  const data=Buffer.alloc(width*rows*4);
  for(let i=0;i<rows;i++){
    const start=4*((i+y)*frame.width+x);
    frame.data.copy(data,4*i*width,start,start+width*4);
  }
  return {data,raw:{width,height:rows,channels:4}};
}

function classify(id,row,rules){
  const evidence=classifyLines(row.lines,rules);
  if(evidence.state==="protected")return {id,state:"protected"};
  if(row.reason||row.uncertain?.length||!row.lines?.length||
    evidence.state==="review"&&!evidence.title)return {id,state:"unread"};
  return {id,...evidence};
}

// Use the checked grid and storage header, never coordinates inferred from text.
// Only hover is available here. Discard each group of raw readings after use.
export async function inspectCards({cells,region,restRegion,watch,timeoutMs,rules,initial,
    grid,detectFootprints=false,prior=[],collectTitles=false},io){
  const now=io.now??(()=>performance.now()),start=now();
  // Only the owner of the independently revalidated grid supplies prior rows.
  // Reject ambiguous checkpoints rather than suppressing a required hover.
  const ids=new Set(cells.map(c=>c.id)),done=new Map();
  if(!Array.isArray(prior)||ids.size!==cells.length)throw Error("Invalid prior readings");
  for(const row of prior){
    if(!ids.has(row?.id)||done.has(row.id)||!["matched","protected","review"].includes(row.state))
      throw Error("Invalid prior readings");
    done.set(row.id,row);
  }
  const targets=cells.filter(c=>!done.has(c.id));
  const headerCrops=collectTitles?new Map():undefined;
  let titleBytes=0;
  const metrics={frames:0,ocrCalls:0,verified:0,reused:0,hovers:0,returns:0};
  const finish=state=>{
    const readings=cells.map(c=>done.get(c.id)).filter(r=>r&&(state==="read"||r.state!=="unread"));
    const verified=readings.filter(r=>r.state!=="unread").length;
    const {frames,ocrCalls,hovers,returns,hoverRetries,motionClears}=metrics;
    return {state,readings,metrics:{frames,ocrCalls,verified,hovers,returns,reused:prior.length,
      ...(hoverRetries?{hoverRetries}:{}),...(motionClears?{motionClears}:{})},
      ...(headerCrops&&state==="read"?{headerCrops}:{})};
  };
  const digest=pixels(initial,region),rest=center(restRegion);
  // Capture providers can reuse the same storage on the very next read.
  const restDigest=pixels(initial,restRegion),originals=targets.map(c=>pixels(initial,c.region));
  const capture=async check=>{
    const seen=now(),frame=await io.frame();
    check();
    if(frame.width!==io.live.width||frame.height!==io.live.height||!Buffer.isBuffer(frame.data)||
       frame.data.length!==4*frame.width*frame.height)throw Error("Invalid inventory frame");
    metrics.frames++;
    return {frame,seen};
  };
  const send=async(input,frame,fresh)=>{
    if(input.action!=="hover")throw Error("Expected hover");
    const point={x:input.x,y:input.y,width:1,height:1};
    if(io.observe){
      const crop=await io.clip(frame,point);
      fresh();
      io.observe(point,crop);
    }else{
      await io.call("game_view",{region:point});
      fresh();
    }
    await io.call("game_input",{input});
  };
  for(const cell of targets)delete cell.hoverHash;
  for(let offset=0;offset<targets.length;offset+=12){
    const group=targets.slice(offset,offset+12);
    const points=group.map(c=>center(c.region));
    // Some games illuminate the cell under the pointer. Retain a digest
    // only for the exact, visible highlight repeated in both card frames.
    // It is private to this inspected grid and never supplied by a client.
    // Undefined means no observed change. Null records a change or occlusion
    // without enough evidence for the object's extent.
    const highlights=[],hashes=[],bands=[];
    const onCard=async(index,first,last,card,before)=>{
      const cell=group[index],r=cell.region;
      // The visible title alone cannot rule out a restriction beyond the crop.
      const cropped=card.x===watch.x&&watch.x>0||card.y===watch.y&&watch.y>0||
         card.x+card.width===watch.x+watch.width&&watch.x+watch.width<last.width||
         card.y+card.height===watch.y+watch.height&&watch.y+watch.height<last.height;
      const covered=card.x<r.x+r.width&&r.x<card.x+card.width&&card.y<r.y+r.height&&r.y<card.y+card.height;
      // Only a boundary internal to the window truncates the observation.
      // The title may still be visible above a partially covered source.
      if(covered){
        if(detectFootprints)highlights[index]=null;
      }
      const key=pixels(last,r);
      const unstable=key!==pixels(first,r),changed=key!==originals[offset+index];
      if(cropped||!covered&&unstable){
        if(detectFootprints&&(changed||unstable))highlights[index]=null;
        return false;
      }
      if(headerCrops&&headerCrops.size<maxTitles&&titleBytes<maxTitleBytes)
        bands[index]=titleBand(last,card,r);
      if(covered||!changed)return;
      if(detectFootprints)highlights[index]=highlightEvidence({grid,cell:cell.id,before,first,last,card})??null;
      hashes[index]=createHash("sha256").update(await io.clip(last,r)).digest("hex");
    };
    const survey=await adaptiveSurvey({points,rest,region,watch,timeoutMs,review:0},{
      live:io.live,now,wait:io.wait,check:io.check,streaming:io.streaming,ocr:io.ocr,sharp:io.sharp,
      restRegion,restDigest,send,capture,pixels,digest,metrics,onCard
    });
    const stopped=survey.state==="stopped"||survey.reports.length!==group.length;
    const restored=stopped?survey.diagnostics?.completed??0:group.length;
    for(let i=0;i<Math.min(restored,survey.reports.length);i++){
      const cell=group[i],row=survey.reports[i];
      const reading=classify(cell.id,row,rules);
      // An unread card can still identify neighbours that need protection.
      if(reading.state!=="unread"&&hashes[i])cell.hoverHash=hashes[i];
      if(highlights[i]===null)reading.ambiguousHighlight=true;
      else if(highlights[i]){
        const {hidden,...shape}=highlights[i];
        reading.highlight=shape;
        if(hidden.length)reading.hidden=hidden;
      }
      done.set(cell.id,reading);
      if(!stopped&&bands[i]&&reading.state!=="protected"&&Array.isArray(row.lines)&&
          headerCrops.size<maxTitles&&titleBytes<maxTitleBytes){
        const {data,raw}=bands[i];
        const png=await io.sharp(data,{raw}).resize({width:400,height:72,fit:"inside",withoutEnlargement:true})
          .png({compressionLevel:1}).toBuffer();
        io.check();
        if(titleBytes+png.length<=maxTitleBytes){
          headerCrops.set(cell.id,png);
          titleBytes+=png.length;
        }
      }
    }
    if(stopped){
      const out=finish("stopped"),completed=out.readings.length;
      const {stage="read",code="incomplete",blockedBy}=survey.diagnostics??{};
      const cell=group[(survey.step??(restored+1))-1].id;
      return {...out,reason:survey.reason??"Incomplete survey",diagnostics:{stage,code,cell,completed,...(blockedBy?{blockedBy}:{}),
        remaining:cells.length-completed,elapsedMs:Math.max(0,Math.round(now()-start))}};
    }
  }
  return finish("read");
}
