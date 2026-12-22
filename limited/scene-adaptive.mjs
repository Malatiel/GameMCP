import {createHash} from "node:crypto";
import {detectTooltip} from "./tooltip-vision.mjs";
import {readTooltip} from "./tooltip-ocr.mjs";

const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const norm=s=>s.toLowerCase().replace(/\s+/gu," ").trim();
const snapshot=({data,width,height})=>({width,height,data:Buffer.from(data)});
function validate({watch,points,rest,region,fields},live){
  const valid=p=>p&&Number.isSafeInteger(p.x)&&Number.isSafeInteger(p.y)&&
    p.x>=region.x&&p.x<region.x+region.width&&p.y>=region.y&&p.y<region.y+region.height;
  if(![watch.x,watch.y,watch.width,watch.height].every(Number.isSafeInteger)||watch.x<0||watch.y<0||
    watch.width<32||watch.height<20||watch.x+watch.width>live.width||watch.y+watch.height>live.height||
    watch.width*watch.height>8388608)throw Error("Expected an in-window tooltip area up to 8 Mpx");
  if(!points.length||points.length>12||![...points,rest].every(valid)||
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
  const {live,now,wait,send,capture,pixels,sharp,encode,metrics,digest,previous}=ops;
  const streaming=()=>ops.streaming?.()===true;
  // Each successful native event yields a new owned Buffer. Test providers
  // and single-frame backends may recycle their storage.
  const freeze=frame=>streaming()?frame:snapshot(frame);
  let interrupted=false;
  const check=()=>{
    if(interrupted)throw Error("Survey interrupted");
    try{ops.check()}catch(error){interrupted=true;throw error}
  };
  validate(args,live);
  Object.assign(metrics,{hovers:0,returns:0,unread:0,corrected:0,reconfirmed:0});
  const reports=[],images=[],proofs=[];
  const result=(state,extra)=>({state,reports,...images.length?{images}:{},...extra});
  const ocr=async(...params)=>{
    check();
    metrics.ocrCalls++;
    const words=await ops.ocr(...params);
    check();
    return words;
  };
  async function inspect(index,first,last,box){
    const point=index+1,prior=previous?.[index];
    if(!box)return {point,reason:"No stable tooltip"};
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

  let pending;
  async function flush(){
    if(!pending)return;
    const report=await pending;
    pending=undefined;
    reports.push(report);
    if(report.reason)metrics.unread++;
    else metrics.verified++;
  }
  async function move(view,p,returning=false){
    check();
    if(now()-view.seen>500)throw Error("Stale target");
    metrics.hovers++;
    if(returning)metrics.returns++;
    await send({action:"hover",x:p.x,y:p.y},view.frame);
    check();
  }
  let step=1;
  try{
    let source=await capture();
    if(pixels(source.frame,region)!==digest)return result("stopped",{step,reason:"Source changed"});
    const patch=restPatch(rest,region),anchor=pixels(source.frame,patch);
    for(const [index,point] of points.entries()){
      step=index+1;
      const before=freeze(source.frame);
      await move(source,point);
      const until=now()+timeoutMs;
      let first,current,found;
      do{
        // Event capture requires a strictly newer QPC timestamp per frame.
        // Allow one render cycle for the hover. A missed card keeps polling.
        await wait(streaming()?(first?8:18):(first?60:65));
        current=await capture();
        if(first&&now()<until){
          found=detectTooltip({before,first,last:current.frame,point,watch});
          if(found&&now()<until)break;
          found=undefined;
        }
        if(now()+(streaming()?8:60)>=until)break;
        first=freeze(current.frame);
      }while(true);
      await flush();
      check();
      if(now()-current.seen>500||pixels(current.frame,patch)!==anchor||!exposed(before,current.frame,region))
        return result("stopped",{step,reason:"Rest point obscured or stale"});
      const last=freeze(current.frame);
      await move(current,rest,true);
      // One outstanding OCR at most. Only immutable frames reach the reader.
      // Complete it before another OCR or the end of the request.
      pending=inspect(index,first,last,found?.box).catch(()=>({point:index+1,reason:"Reading failed"}));
      const clearBy=now()+timeoutMs;
      do{
        await wait(streaming()?12:35);
        source=await capture();
        if(pixels(source.frame,region)===digest)break;
        if(now()+(streaming()?12:35)>=clearBy){
          await flush();
          return result("stopped",{step,reason:"Source not restored"});
        }
      }while(true);
    }
    await flush();
    check();
    return result(metrics.unread?"partial":"complete",{proofs});
  }catch(error){
    if(!metrics.hovers)throw error;
    await flush();
    return result("stopped",{step,reason:"Survey interrupted"});
  }
}
