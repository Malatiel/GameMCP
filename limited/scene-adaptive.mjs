import {createHash} from "node:crypto";
import {channel} from "node:diagnostics_channel";
import {detectTooltip,hasTooltipStrokes} from "./tooltip-vision.mjs";
import {readTooltip} from "./tooltip-ocr.mjs";

const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const norm=s=>s.toLowerCase().replace(/\s+/gu," ").trim();
const replay=channel("gamemcp.replay");
function snapshot(source){
  const {data,width,height}=source;
  const copy={width,height,data:Buffer.from(data)};
  // The recorder can link the immutable copy to its original capture.
  if(replay.hasSubscribers)replay.publish({type:"copy",source,copy});
  return copy;
}
// A provider can fail inside a concurrent OCR, not just during a move.
// Only these known signals may cross the provider boundary as stop codes.
function interruption(error){
  if(error?.code==="GAME_MCP_BLUR")return "focus_lost";
  if(error?.code==="ABORT_ERR"||error?.name==="AbortError"||error?.name==="TimeoutError")return "cancelled";
}
function validate({watch,points,rest,region,fields},live,restRegion){
  const valid=(p,r)=>p&&Number.isSafeInteger(p.x)&&Number.isSafeInteger(p.y)&&
    p.x>=r.x&&p.x<r.x+r.width&&p.y>=r.y&&p.y<r.y+r.height;
  if(![watch.x,watch.y,watch.width,watch.height].every(Number.isSafeInteger)||watch.x<0||watch.y<0||
    watch.width<32||watch.height<20||watch.x+watch.width>live.width||watch.y+watch.height>live.height||
    watch.width*watch.height>8388608)throw Error("Expected an in-window tooltip area up to 8 Mpx");
  if(!points.length||points.length>12||!points.every(p=>valid(p,region))||!valid(rest,restRegion)||
     new Set([...points,rest].map(p=>p.x+","+p.y)).size!==points.length+1)
    throw Error("Expected distinct survey and rest points inside the map");
  if(fields&&(fields.length!==points.length||fields.some(s=>!norm(s)||s.length>80)))
    throw Error("Expected one literal field selector per point");
}

// The rest point must still be exposed before moving back. A freshly
// restored *whole* source is required before every new item, even on a hit.
function restPatch(p,r){
  const x=Math.max(r.x,p.x-8),y=Math.max(r.y,p.y-8);
  return {x,y,width:Math.min(r.x+r.width,p.x+9)-x,height:Math.min(r.y+r.height,p.y+9)-y};
}
function exposed(a,b,r){
  // Sample distributed anchors to catch dismissal of the source panel,
  // even when a small patch of the background happens to stay identical.
  const dx=Math.max(1,Math.floor(r.width/24)),dy=Math.max(1,Math.floor(r.height/16));
  let n=0,matches=0;
  for(let y=r.y;y<r.y+r.height;y+=dy)for(let x=r.x;x<r.x+r.width;x+=dx){
    const p=(a.width*y+x)*4;
    n++;
    if(a.data.readUInt32LE(p)===b.data.readUInt32LE(p))matches++;
  }
  return matches*12>=n;
}

// A changing overlay can cross an entire card. Ignore a residual stroke
// only if a nearby horizontal edge was already moving between two neutral
// frames and pixels covered by the card have returned on both sides.
// This evidence is never consulted for card acquisition or source guards.
function movingOverlay(box,prior,before,first,last,current){
  const stride=before.width*4;
  const edge=(b,i)=>b[i]+b[i+1]+b[i+2]-b[i-4]-b[i-3]-b[i-2];
  const revealed=i=>{
    const pixel=before.data.readUInt32LE(i);
    return pixel===prior.data.readUInt32LE(i)&&pixel===current.data.readUInt32LE(i)&&
      pixel!==last.data.readUInt32LE(i);
  };
  const samePair=(f,p)=>f.data.readUInt32LE(p)===current.data.readUInt32LE(p)&&
    f.data.readUInt32LE(p-4)===current.data.readUInt32LE(p-4);
  let row=-1,left,right;
  return p=>{
    // A surviving, identical stroke vetoes the overlay exception even
    // when the rest of the panel has faded and motion was known nearby.
    if(samePair(first,p)||samePair(last,p))return false;
    const start=p-p%stride+box.x*4,end=start+box.width*4;
    if(row!==start){
      row=start;
      left=start;right=end-4;
      while(left<right&&(!revealed(left)||!revealed(left+4)))left+=4;
      while(right>left&&(!revealed(right)||!revealed(right-4)))right-=4;
    }
    if(p<=left+8||p>=right-4)return false;
    for(let i=Math.max(start+4,p-8*4);i<=Math.min(end-4,p+8*4);i+=4)
      if(Math.abs(edge(prior.data,i)-edge(before.data,i))>=90)return true;
    return false;
  };
}

// Fingerprint a complete horizontal band, including whitespace where a new
// digit or sign could appear. Restrict foreground reuse to high contrast
// light-on-dark readings. Other themes fall back to exact pixel matching.
// A band hit describes only this previously selected row, never the item.
function ink(frame,r,band){
  const bitmap=Buffer.alloc(r.width*r.height);
  let i=0,light=0,dark=0;
  for(let y=r.y;y<r.y+r.height;y++){
    let p=(frame.width*y+r.x)*4;
    for(let x=0;x<r.width;x++,p+=4){
      const a=frame.data[p],b=frame.data[p+1],c=frame.data[p+2],hi=Math.max(a,b,c);
      if(hi<80)dark++;
      if(hi>=170&&y>=band.y&&y<band.y+band.height)light++;
      // Also watch the rest of the panel for another occurrence of the
      // selected label. A changed heading is a conservative cache miss.
      bitmap[i++]=y>=band.y&&y<band.y+band.height?
        (hi>=108?1:0)|(hi>=170?2:0)|(hi>=224?4:0)|(a>=170?8:0)|(b>=170?16:0)|(c>=170?32:0):
        hi>=170?1:0;
    }
  }
  if(light<Math.max(20,band.height)||dark<i*0.55)return;
  return createHash("sha256").update(bitmap).digest("hex");
}
function fingerprint(first,last,box,band,pixels){
  if(band){
    const signature=ink(last,box,band);
    if(signature&&signature===ink(first,box,band))return {box,band,key:signature};
  }
  const key=pixels(last,box);
  if(pixels(first,box)===key)return {box,band,exact:true,key};
}
function matches(prior,first,last,box,pixels){
  if(!prior?.key||!same(box,prior.box))return false;
  const key=frame=>prior.exact?pixels(frame,box):ink(frame,box,prior.band);
  return key(first)===prior.key&&key(last)===prior.key;
}
const lineBand=(box,line)=>{
  const y=Math.max(box.y,Math.floor(line.y)-2);
  return {x:box.x,y,width:box.width,height:Math.min(box.y+box.height,Math.ceil(line.y+line.height)+2)-y};
};

export async function adaptiveSurvey(args,ops){
  const {watch,region,points,rest,timeoutMs=1000,fields,review}=args;
  const {live,now,wait,send,pixels,sharp,encode,metrics,digest,previous}=ops;
  const streaming=()=>ops.streaming?.()===true;
  // Each successful native event yields a new owned Buffer. Test providers
  // and single-frame backends may recycle their storage.
  const freeze=frame=>streaming()?frame:snapshot(frame);
  let interrupted;
  const check=()=>{
    if(interrupted)throw Error("Survey interrupted");
    try{ops.check()}catch(error){interrupted=interruption(error)??"guard_failed";throw error}
  };
  // Inventory's post-capture check shares the reader's interruption latch.
  const capture=()=>ops.capture(check);
  // Inventory can park on its independently validated storage header.
  // Normal scene surveys always use the source map for both checks.
  const restRegion=ops.restRegion??region;
  validate(args,live,restRegion);
  const blocker=frame=>pixels(frame,region)!==digest?"source":
    ops.restDigest&&pixels(frame,restRegion)!==ops.restDigest?"heading":undefined;
  for(const k of ["hovers","returns","unread","corrected","reconfirmed"])metrics[k]??=0;
  const startUnread=metrics.unread;
  const reports=[],images=[],proofs=[];
  const result=(state,extra)=>({state,reports,...images.length?{images}:{},...extra});
  let stage="baseline",step=1,completed=0;
  const stop=(reason,code,blockedBy)=>result("stopped",{step,reason,
    diagnostics:{stage,code,completed,...(blockedBy?{blockedBy}:{})}});
  const ocr=async(...params)=>{
    check();
    metrics.ocrCalls++;
    const words=await ops.ocr(...params);
    check();
    return words;
  };
  async function inspect(index,first,last,box,before){
    const point=index+1,prior=previous?.[index];
    if(!box)return {point,reason:"No stable tooltip"};
    if(ops.onCard&&await ops.onCard(index,first,last,box,before)===false)
      return {point,reason:"Unconfirmed card"};
    if(matches(prior,first,last,box,pixels)){
      metrics.reused++;
      proofs[index]=prior;
      return {point,unchanged:true};
    }
    const read=await readTooltip({frame:last,box,sharp,ocr,language:live.language,check});
    check();
    const {lines,lineBoxes,uncertain=[]}=read;
    metrics.corrected+=read.corrected??0;
    const indexes=lines.map((_,i)=>i);
    const chosen=fields?indexes.filter(i=>norm(lines[i]).includes(norm(fields[index]))):indexes;
    const selectionFailed=fields&&chosen.length!==1;
    const shown=chosen.length?chosen:indexes;
    const suspect=shown.filter(i=>uncertain.includes(i));
    const out={point,lines:shown.map(i=>lines[i])};
    if(!fields||selectionFailed||suspect.length)out.box=box;
    if(!lines.length)out.reason="Empty reading";
    else if(selectionFailed)out.reason=chosen.length?"Multiple matching fields":"Field not found";
    if(suspect.length){
      out.uncertain=suspect.map(i=>shown.indexOf(i)+1);
      if(fields&&!out.reason)out.reason="Uncertain field";
    }
    if(!out.reason&&!suspect.length){
      const band=fields&&lineBoxes[chosen[0]]?lineBand(box,lineBoxes[chosen[0]]):undefined;
      const text=createHash("sha256").update(JSON.stringify(out.lines)).digest("hex");
      proofs[index]={...fingerprint(first,last,box,band,pixels),text};
      if(prior?.text===text){
        metrics.reconfirmed++;
        return {point,unchanged:true};
      }
    }
    if((out.reason||suspect.length)&&images.length<review){
      const line=lineBoxes[suspect[0]];
      const r=line?lineBand(box,line):box;
      if(r.width*r.height<=1200000){
        const png=await encode(last,r);
        check();
        if(png.length<1024*1024){
          images.push(png);
          out.review={image:images.length,...r};
        }
      }
    }
    return out;
  }

  let pending,attempted=false;
  async function flush(){
    if(!pending)return;
    const report=await pending;
    pending=undefined;
    reports.push(report);
    if(report.reason)metrics.unread++;
    else metrics.verified++;
  }
  async function move(view,p,returning=false){
    stage=returning?"return":"hover";
    // Inventory prepares a target crop asynchronously. Recheck the original
    // frame age and the overlapping reader's guard before dispatching input.
    const fresh=()=>{
      check();
      if(now()-view.seen>500){interrupted="stale_target";throw Error("Stale target")}
    };
    fresh();
    attempted=true;
    await send({action:"hover",x:p.x,y:p.y},view.frame,fresh);
    metrics.hovers++;
    if(returning)metrics.returns++;
    check();
  }
  // Only an entirely unchanged hover can be retried. Never replay a
  // click or infer a new point. Reserve enough time for two fresh frames.
  function missedHover(before,first,last,until){
    if(now()+180>=until||blocker(first)||blocker(last))return;
    const key=pixels(before,watch);
    if(pixels(first,watch)===key&&pixels(last,watch)===key&&now()+180<until)return key;
  }
  try{
    let source=await capture(),previousNeutral;
    const initialBlock=blocker(source.frame);
    if(initialBlock)return stop("Source changed","source_changed",initialBlock);
    const patch=restPatch(rest,restRegion),anchor=pixels(source.frame,patch);
    for(const [index,point] of points.entries()){
      step=index+1;
      const before=freeze(source.frame);
      await move(source,point);
      stage="tooltip";
      const until=now()+timeoutMs;
      let retry=timeoutMs>=600&&!metrics.hoverRetries;
      let first,current,found;
      do{
        // Event capture requires a strictly newer QPC timestamp per frame.
        // Allow one render cycle for the hover. A missed card keeps polling.
        await wait(streaming()?(first?8:18):(first?60:65));
        current=await capture();
        if(first&&now()<until){
          found=detectTooltip({before,first,last:current.frame,point,watch});
          if(replay.hasSubscribers)replay.publish({type:"tooltip",before,first,last:current.frame,
            point,watch,box:found?.box??null});
          if(found&&now()<until)break;
          found=undefined;
        }
        // At most one extra hover per request, across inventory groups.
        if(first&&retry&&now()>=until-timeoutMs/3){
          retry=false;
          const neutral=missedHover(before,first,current.frame,until);
          if(neutral){
            await flush();
            await move(current,rest,true);
            stage="restore";
            await wait(streaming()?12:35);
            const parked=await capture();
            const changed=blocker(parked.frame)??(pixels(parked.frame,watch)!==neutral?"watch":undefined);
            if(changed)return stop("Source not restored","source_not_restored",changed);
            if(now()+130>=until)return stop("Insufficient time to retry hover","stale_target");
            await move(parked,point);
            metrics.hoverRetries=1;
            first=undefined;
            stage="tooltip";
            continue;
          }
        }
        if(now()+(streaming()?8:60)>=until)break;
        first=freeze(current.frame);
      }while(true);
      await flush();
      check();
      const stale=now()-current.seen>500;
      if(stale||pixels(current.frame,patch)!==anchor||!exposed(before,current.frame,region))
        return stop("Rest point obscured or stale",stale?"stale_target":"rest_obscured");
      const last=freeze(current.frame);
      await move(current,rest,true);
      // One outstanding OCR at most. Only immutable frames reach the reader.
      // Complete it before another OCR or the end of the request.
      pending=inspect(index,first,last,found?.box,before).catch(error=>{
        interrupted??=interruption(error);
        return {point:index+1,reason:"Reading failed"};
      });
      stage="restore";
      const clearBy=now()+timeoutMs;
      let motionFrames=0;
      do{
        await wait(streaming()?12:35);
        source=await capture();
        // A floating card may outlive the highlight and lie completely
        // outside the source. Never use its text as the next baseline.
        const blockedBy=blocker(source.frame);
        if(!blockedBy&&(!found||!hasTooltipStrokes(found.box,before,last,source.frame)))break;
        const onlyMotion=!blockedBy&&previousNeutral&&!hasTooltipStrokes(found.box,before,last,source.frame,false,
          movingOverlay(found.box,previousNeutral,before,first,last,source.frame));
        motionFrames=onlyMotion?motionFrames+1:0;
        if(motionFrames===3){
          metrics.motionClears=(metrics.motionClears??0)+1;
          break;
        }
        if(now()+(streaming()?12:35)>=clearBy){
          await flush();
          check();
          return stop("Source not restored","source_not_restored",blockedBy??"tooltip");
        }
      }while(true);
      // OCR may already have succeeded even if the neutral source did not
      // return. Only the restored prefix can enter a private checkpoint.
      completed=step;
      previousNeutral=before;
    }
    stage="read";
    await flush();
    check();
    return result(metrics.unread>startUnread?"partial":"complete",{proofs});
  }catch(error){
    if(!attempted&&!ops.onCard)throw error;
    await flush();
    const failed=stage==="hover"||stage==="return"?"input_failed":
      stage==="read"?"interrupted":"capture_failed";
    return stop("Survey interrupted",interrupted??interruption(error)??failed);
  }
}
