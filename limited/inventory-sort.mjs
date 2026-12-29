// The task lives only inside one inventorySession. Persist confirmed visual
// hints and short-lived diagnostics, never the atlas, OCR or input authority.
import {reviewAtlas} from "./inventory-atlas.mjs";
import {visualKey,visualHint} from "./inventory-visual.mjs";
import {lessonAdvice,noteLesson} from "./inventory-lessons.mjs";

export function startSort(s,frame,arg,policy){
  const exact=new Map(s.cache.items.map(item=>[item.hash,item.category]));
  const hints=new Map();
  for(const c of s.cells){
    if(c.state!=="occupied"||policy.skip.includes(c.id))continue;
    c.visual=visualKey(frame,c.region);
    const category=exact.get(c.hash)??c.hint??(c.visual&&visualHint(c.visual,s.cache.items));
    if(category)hints.set(c.id,{category,kind:exact.has(c.hash)?"exact":c.hint?"center":"visual"});
  }
  return {rules:arg.rules,watch:arg.watch,timeoutMs:arg.timeoutMs,routes:arg.routes??[],preview:arg.preview!==false,
    base:policy,hints,round:0,crops:new Map(),readings:[],conflictingShapes:[],retry:[]};
}

// Only observations explicitly requested again are replaced. Reclassify the
// entire combined set, including old neighbours, before compiling a move.
export function mergeReview(job,out){
  const rows=new Map(job.readings.map(r=>[r.id,r]));
  job.retained=job.round?rows.size-out.readings.length:0;
  const crops=job.crops;
  for(const r of out.readings){
    const prior=rows.get(r.id),a=prior?.highlight,b=r.highlight;
    // Disappearing tint cannot disprove a previously observed rectangle.
    // Feed both claims to the resolver so it holds every overlapping cell.
    if(a&&(!b||a.cell!==b.cell||a.width!==b.width||a.height!==b.height))
      job.conflictingShapes.push({id:r.id,state:prior.state,highlight:a,hidden:prior.hidden});
    if(prior?.ambiguousHighlight&&!b)r.ambiguousHighlight=true;
    rows.set(r.id,r);
    crops.delete(r.id);
  }
  let bytes=0;
  for(const png of crops.values())bytes+=png.length;
  for(const [id,png] of out.headerCrops??[]){
    if(bytes+png.length>2*1024*1024)continue;
    crops.set(id,png);
    bytes+=png.length;
  }
  job.readings=[...rows.values()];
  job.round++;
}

export function moveKey(s,m){
  const shape=s.footprints?.find(f=>f.cell===m.id);
  return {cell:m.id,tab:m.tab,width:shape?.width??1,height:shape?.height??1};
}

// Prior failures change order only inside a single destination. They cannot
// supply a gesture, a destination or an exception to a guard.
export function orderMoves(s,moves,now){
  const warnings=[];
  const rank=new Map(s.cache.tabs.map(({id},index)=>[id,index]));
  for(const m of moves){
    const advice=lessonAdvice(s.cache,moveKey(s,m),now);
    if(advice){
      warnings.push({id:m.id,...advice});
      m.recheck=true;
    }
  }
  if(warnings.length)moves.sort((a,b)=>rank.get(a.tab)-rank.get(b.tab)||Number(!!a.recheck)-Number(!!b.recheck));
  return warnings;
}

// When a tooltip never stabilized, use just the icon from the last verified
// neutral frame. A tile is presentation only, including after a resumed scan.
async function iconTile(frame,r,io){
  const {width,height}=r,stride=width*4,data=Buffer.alloc(height*stride);
  for(let y=0;y<height;y++){
    const start=4*((y+r.y)*frame.width+r.x);
    frame.data.copy(data,y*stride,start,start+stride);
  }
  return io.sharp(data,{raw:{width,height,channels:4}}).resize({width:72,height:72,
    fit:"inside",withoutEnlargement:true}).png({compressionLevel:1}).toBuffer();
}

export async function sortReport(s,io,compiled,info,sources,now,frame){
  const job=s.job;
  const omit=new Set(info.protected);
  for(const slots of sources)if(slots.some(id=>omit.has(id)))for(const id of slots)omit.add(id);
  for(const id of omit)job.crops.delete(id);
  const ids=[...new Set([...compiled.review,...info.unread,...(info.ambiguous??[])])];
  const crops=job.preview?new Map(job.crops):new Map();
  for(const id of ids)if(job.preview&&io.sharp&&!omit.has(id)&&!crops.has(id)){
    io.check();
    crops.set(id,await iconTile(frame,s.cells[id-1].region,io));
  }
  const evidence=await reviewAtlas({ids,crops,readings:job.readings,
    omit,ambiguous:info.ambiguous},io);
  for(const row of evidence.atlas){
    if(row.tile&&!job.crops.has(row.id))row.iconOnly=true;
    const hint=job.hints.get(row.id);
    if(hint)row.hint=hint;
  }
  job.retry=evidence.atlas.map(r=>r.id);
  const warnings=orderMoves(s,compiled.moves,now);
  const groups={};
  for(const m of compiled.moves)(groups[m.tab]??=[]).push(m.id);
  const memory={hoverProofs:job.readings.filter(r=>s.cells[r.id-1].hoverHash).length,
    hints:evidence.atlas.filter(r=>r.hint).length,retained:job.retained};
  return {state:"triaged",ticket:s.ticket,groups,held:compiled.held,review:compiled.review,
    ...info,...evidence,memory,...(warnings.length?{warnings}:{})};
}

export function lesson(s,m,reason,now){
  if(!s.job)return;
  s.dirty=noteLesson(s.cache,{...moveKey(s,m),reason},now)||s.dirty;
}

export function confirmedItem(s,m,now){
  lesson(s,m,"verified",now);
  // A fragment, an override or conflicting observations of the same pixels
  // must not teach the persistent catalogue a new identity.
  if(!s.job||m.override||m.slots?.length>1)return;
  const {hash,icon,visual}=s.cells[m.id-1];
  if(s.job.conflicts.has(hash))return;
  const item={hash,icon,category:m.category,at:now,...(visual?{visual}:{})};
  s.cache.items=[item,...s.cache.items.filter(i=>i.hash!==hash)].slice(0,256);
  s.dirty=true;
}
