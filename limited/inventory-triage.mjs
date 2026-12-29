import {adaptiveSurvey} from "./scene-adaptive.mjs";
import {createHash} from "node:crypto";
import {channel} from "node:diagnostics_channel";
import {pixels} from "./scene.mjs";
import {classifyLines} from "./inventory-rules.mjs";
import {highlightEvidence} from "./inventory-highlight.mjs";
import {hashRegion} from "./inventory-scan.mjs";
import {createHoverProof,isHoverUnobstructed} from "./inventory-proof.mjs";

const center=r=>({x:r.x+Math.floor(r.width/2),y:r.y+Math.floor(r.height/2)});
const maxTitles=64,maxTitleBytes=2*1024*1024;
const replay=channel("gamemcp.replay");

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

// Tighten only the optional presentation crop. Trim empty rows outside
// visible strokes, retaining margins and the full width of the card.
// Neither the classifier nor a transfer check consumes these pixels.
function trimBand({data,raw}){
  const {width,height}=raw,stride=width*4;
  let first=height,last=-1;
  for(let y=0;y<height;y++){
    let edges=0;
    for(let i=y*stride+4;i<(y+1)*stride;i+=4){
      if(Math.abs(data[i]-data[i-4])+Math.abs(data[i+1]-data[i-3])+
        Math.abs(data[i+2]-data[i-2])<84)continue;
      if(++edges<4)continue;
      first=Math.min(first,y);
      last=y;
      break;
    }
  }
  if(last-first<5)return {data,raw};
  const start=Math.max(0,first-5),end=Math.min(height,last+6);
  return {data:data.subarray(stride*start,stride*end),raw:{...raw,height:end-start}};
}

function describe(reading,row){
  if(reading.state==="unread"){
    reading.issue=row.reason==="No stable tooltip"?"no_card":row.reason==="Unconfirmed card"?"unconfirmed":
      !row.lines?.length?"no_text":"uncertain";
  }else if(reading.state==="matched"&&row.lines?.length){
    reading.title=Array.from(row.lines[0]).slice(0,64).join("");
  }
}

function classify(id,row,rules){
  const evidence=classifyLines(row.lines,rules);
  if(evidence.state==="protected")return {id,state:"protected"};
  if(row.reason||row.uncertain?.length||!row.lines?.length||
    evidence.state==="review"&&!evidence.title)return {id,state:"unread"};
  return {id,...evidence};
}

// Record the full proposed rectangle at each possible aim point. The caller
// still has to resolve the shape and verify all its readings before use.
export function hoverCandidate({grid,id,footprints=[],highlight,before,first,last,card}){
  if(!grid)return;
  const {columns}=grid;
  const reviewed=footprints.find(({cell,width,height})=>{
    const dx=(id-1)%columns-(cell-1)%columns;
    const dy=Math.floor((id-1)/columns)-Math.floor((cell-1)/columns);
    return dx>=0&&dx<width&&dy>=0&&dy<height;
  });
  if(highlight===null&&!reviewed)return;
  if(reviewed&&highlight&&["cell","width","height"].some(key=>reviewed[key]!==highlight[key]))return;
  const {cell,width,height}=reviewed??highlight??{cell:id,width:1,height:1};
  const aimSlots=[];
  for(let y=0;y<height;y++)for(let x=0;x<width;x++)aimSlots.push(cell+y*columns+x);
  const regions=aimSlots.map(n=>hashRegion(grid,1+(n-1)%columns,1+Math.floor((n-1)/columns)));
  const observation={before,first,last,regions,card};
  const aimProof=createHoverProof(observation);
  if(aimProof)return {aimProof,aimSlots};
  // Flat icons can use the original exact digest only when every occupied
  // slot is unobstructed. A repeated overlay must never qualify as a tint.
  if(isHoverUnobstructed(observation))return {};
}

// Use the checked grid and storage header, never coordinates inferred from text.
// Only hover is available here. Discard each group of raw readings after use.
export async function inspectCards({cells,region,restRegion,watch,timeoutMs,rules,initial,
    grid,detectFootprints=false,footprints=[],prior=[],collectTitles=false,collectAtlas=false,preview=true},io){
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
  const headerCrops=(collectAtlas?preview:collectTitles)?new Map():undefined;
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
  for(const cell of targets){
    delete cell.hoverHash;
    delete cell.aimProof;
    delete cell.aimSlots;
  }
  for(let offset=0;offset<targets.length;offset+=12){
    const group=targets.slice(offset,offset+12);
    const points=group.map(c=>center(c.region));
    // Some games illuminate the cell under the pointer. Retain a digest
    // only for the exact, visible highlight repeated in both card frames.
    // It is private to this inspected grid and never supplied by a client.
    // Undefined means no observed change. Null records a change or occlusion
    // without enough evidence for the object's extent.
    const highlights=[],bands=[],candidates=[];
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
      const observed=hoverCandidate({grid,id:cell.id,footprints,highlight:highlights[index],before,first,last,card});
      if(observed){
        if(observed.aimProof&&replay.hasSubscribers){
          const regions=observed.aimSlots.map(n=>hashRegion(grid,1+(n-1)%grid.columns,1+Math.floor((n-1)/grid.columns)));
          replay.publish({type:"aimSource",proof:observed.aimProof,before,first,last,regions,card});
        }
        observed.hoverHash=createHash("sha256").update(await io.clip(last,r)).digest("hex");
        candidates[index]=observed;
      }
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
      if(collectAtlas)describe(reading,row);
      // An unread card can still identify neighbours that need protection.
      if((reading.state==="matched"||reading.state==="review")&&candidates[i])
        Object.assign(cell,candidates[i]);
      if(highlights[i]===null)reading.ambiguousHighlight=true;
      else if(highlights[i]){
        const {hidden,...shape}=highlights[i];
        reading.highlight=shape;
        if(hidden.length)reading.hidden=hidden;
      }
      done.set(cell.id,reading);
      if(!stopped&&bands[i]&&reading.state!=="protected"&&Array.isArray(row.lines)&&
          headerCrops.size<maxTitles&&titleBytes<maxTitleBytes){
        const {data,raw}=collectAtlas?trimBand(bands[i]):bands[i];
        const encode=(width,height)=>io.sharp(data,{raw}).resize({width,height,fit:"inside",withoutEnlargement:true})
          .png({compressionLevel:1}).toBuffer();
        let png=await encode(400,72);
        io.check();
        // Leave room for later entries even if the first cards are noisy.
        // A 200 x 36 RGBA tile fits in the smallest 32 KiB share.
        const remaining=Math.min(maxTitles-headerCrops.size,targets.length-offset-i);
        if(collectAtlas&&png.length*remaining>maxTitleBytes-titleBytes){
          png=await encode(200,36);
          io.check();
        }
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
