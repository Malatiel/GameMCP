// Offline comparison of the *pre-click* visual gate. Older schema-1 tapes
// omitted grid geometry and per-cell OCR decisions. Supply them in a private,
// digest-bound aim.json sidecar. No commands, paths or executable overrides.
import {lstatSync,readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {parseArgs} from "node:util";
import {z} from "./.work/source/node_modules/zod/index.js";
import {readTape,sessionPath} from "./session-tape.mjs";
import {openFrameReader} from "./session-frames.mjs";
import {transferGestures} from "./flow.mjs";
import {hashRegion,scanGrid} from "./inventory-scan.mjs";
import {resolveFootprints} from "./inventory-shapes.mjs";
import {sameHighlightedItem} from "./inventory-aim.mjs";
import {hoverCandidate} from "./inventory-triage.mjs";
import {highlightEvidence} from "./inventory-highlight.mjs";
import {aimMemory} from "./inventory-recovery.mjs";
import {checkSpace,routeSpace,spaceSchema,validateSpace} from "./inventory-space.mjs";
import {pixels} from "./preview.mjs";

const rpc=z.int().positive(),cell=rpc.max(256),spec=spaceSchema(z);
const annotations=z.object({
  session:z.string().regex(/^[a-f0-9]{64}$/),grid:spec.shape.grid,
  inspect:rpc.optional(),survey:rpc,trusted:z.array(cell).max(256),
  runs:z.array(rpc).min(1).max(64),
  detectFootprints:z.boolean().default(true),empty:cell.optional(),
  footprints:z.array(z.object({cell,width:cell,height:cell}).strict()).max(64).default([]),
  strip:z.object({x:z.int().nonnegative(),y:z.int().nonnegative(),width:rpc,height:rpc}).strict().optional(),
  space:z.array(z.object({rpc,spec}).strict()).max(16).default([])
}).strict();
function check(test){if(!test)throw Error("Invalid aim replay annotations or timeline")}

function geometry({grid,footprints,trusted}){
  const {x,y,pitch,columns,rows}=grid,count=rows*columns,parts=new Map();
  check(count<=256&&new Set(trusted).size===trusted.length&&trusted.every(n=>n<=count));
  const col=n=>(n-1)%columns,row=n=>Math.floor((n-1)/columns);
  for(const {cell,width,height} of footprints){
    check(col(cell)+width<=columns&&row(cell)+height<=rows);
    const slots=Array.from({length:width*height},(_,i)=>cell+i%width+Math.floor(i/width)*columns);
    for(const n of slots){
      check(!parts.has(n));
      parts.set(n,slots);
    }
  }
  function at(p){
    if(!Number.isSafeInteger(p.x)||!Number.isSafeInteger(p.y))return;
    const c=Math.floor((p.x-x)/pitch),r=Math.floor((p.y-y)/pitch);
    if(c>=0&&c<columns&&r>=0&&r<rows)return 1+c+r*columns;
  }
  const slots=n=>parts.get(n)??[n];
  const regions=n=>slots(n).map(k=>hashRegion(grid,col(k)+1,row(k)+1));
  return {at,slots,regions};
}

// Only serialized calls can be attributed unambiguously on schema 1.
function calls(events){
  const map=new Map();
  let call;
  for(const e of events){
    if(e.type==="call"){
      check(!call);
      call={start:e,log:[]};
    }else if(e.type==="result"){
      check(call?.start.rpc===e.rpc);
      map.set(e.rpc,{...call,end:e});
      call=undefined;
    }else if(call)call.log.push(e);
  }
  return (rpc,modes)=>{
    const c=map.get(rpc);
    check(c?.start.name==="game_inventory"&&modes.includes(c.start.mode)&&!c.end.failed);
    return c;
  };
}

// Associate each hover only with frames captured before the next action.
// In the old fallback a same-position tap followed accepted observations.
function attempts({log},at){
  const items=[];
  let before,current;
  for(const e of log){
    if(e.type==="frame"){
      before=e.id;
      if(current)current.frames.push(e);
    }
    if(e.type!=="action")continue;
    const n=at(e);
    if(current)current.tapped=e.ok&&transferGestures.includes(e.action)&&e.x===current.point.x&&e.y===current.point.y;
    current=undefined;
    if(e.action==="hover"&&n){
      check(e.ok&&before!==undefined);
      current={n,point:e,before,frames:[],tapped:false,firstInRun:!items.length};
      items.push(current);
    }
    before=undefined;
  }
  check(items.length>0&&items.length<=256);
  return items;
}

// Compare the occupancy of each rectangular shape independently. There is
// no simulation of where a game would place an item after a different move.
async function capacity(config,call,at,load){
  if(!config.space.length)return [];
  const pages=config.space.map(({rpc,spec})=>{
    const c=call(rpc,["execute","run"]);
    return {c,spec,first:attempts(c,at)[0]};
  });
  const box=pages.flatMap(p=>p.c.log).find(e=>e.type==="transfer")?.destination;
  check(box);
  validateSpace(pages.map(p=>p.spec),pages.map(p=>({id:p.spec.tab})),box);
  const shapes=new Map();
  for(const {width,height} of [{width:1,height:1},...config.footprints])
    shapes.set(width+"x"+height,{width,height});
  const view=frame=>{
    const r=config.strip;
    check(r&&r.x+r.width<=frame.width&&r.y+r.height<=frame.height&&r.width*r.height<=2097152);
    return {frame,strip:pixels(frame,r)};
  };
  const result=[];
  for(const {c,spec,first} of pages){
    const frame=load(first.before),room={},pins=new Map(),route={};
    check(box.x+box.width<=frame.width&&box.y+box.height<=frame.height);
    for(const [key,size] of shapes)room[key]=await checkSpace(frame,box,spec,size,pins);
    if(spec.fallback){
      const other=pages.find(p=>p.spec.tab===spec.fallback);
      const now=view(frame),spare=view(load(other.first.before));
      const tabs=[{id:spec.tab,strip:now.strip},{id:other.spec.tab,strip:spare.strip}];
      for(const [key,footprint] of shapes){
        const next=await routeSpace({space:[spec,other.spec],tabs,destination:box,tab:tabs[0],
          now,footprint,references:pins,select:async()=>spare});
        route[key]={rpc:next.tab.id===spec.tab?c.start.rpc:other.c.start.rpc,room:next.room};
      }
    }
    result.push({rpc:c.start.rpc,room,route,uncertain:c.end.uncertain===true,firstCell:first.n});
  }
  return result;
}

// Optional upper bound. Hold untested occupied slots, preserve shape
// conflicts, and never turn a missing reading into a successful one.
async function reachability(config,frame,moves,readings,rows){
  const {grid,empty,footprints}=config,{columns,rows:height}=grid;
  check(config.detectFootprints&&empty<=columns*height);
  const scan=await scanGrid(frame,{...grid,empty:{col:1+(empty-1)%columns,row:1+Math.floor((empty-1)/columns)}});
  const cells=scan.map((c,i)=>({...c,id:i+1})),tested=new Set(moves.flatMap(m=>m.slots));
  check(!tested.has(empty)&&[...tested].every(n=>cells[n-1].occupied));
  const skip=cells.filter(c=>c.occupied&&!tested.has(c.id)).map(c=>c.id);
  const singletons=moves.filter(m=>m.slots.length===1&&!footprints.some(f=>f.cell===m.id))
    .map(({id})=>({cell:id,width:1,height:1}));
  const unread=moves.filter(m=>m.slots.some(n=>!config.trusted.includes(n))).map(m=>m.id);
  const covered=shapes=>{
    const ids=new Set();
    for(const {cell,width,height} of shapes)
      for(let y=0;y<height;y++)for(let x=0;x<width;x++)ids.add(cell+y*columns+x);
    return ids;
  };
  function evaluate(shapes){
    const found=resolveFootprints({grid,cells,readings,footprints:shapes,skip});
    // A newly merged rectangle does not correspond to the recorded attempts.
    const held=new Set([...found.ambiguous,...covered(found.detected)]),explicit=covered(shapes);
    for(const r of readings)if(r.ambiguousHighlight&&!explicit.has(r.id))held.add(r.id);
    const shapeHeld=[],eligible=[];
    for(const [i,m] of moves.entries()){
      if(unread.includes(m.id))continue;
      if(m.slots.some(n=>held.has(n)||cells[n-1].state!=="occupied"))shapeHeld.push(m.id);
      else eligible.push(rows[i]);
    }
    return {shapeHeld,eligible:eligible.length,baseline:eligible.filter(r=>r.baseline).length,
      candidate:eligible.filter(r=>r.candidate).length};
  }
  return {occupied:cells.filter(c=>c.state==="occupied").length,unread,configured:evaluate(footprints),
    reviewedSingles:evaluate([...footprints,...singletons])};
}

export async function compareAim(tape,load,options){
  const config=annotations.parse(options);
  check(config.session===tape.digest);
  const {at,slots,regions}=geometry(config),call=calls(tape.events);
  const {grid,footprints}=config,{rows,columns}=grid;
  const read=id=>{
    const f=load(id);
    check(grid.x+Math.round(grid.pitch*columns)<=f.width&&grid.y+Math.round(grid.pitch*rows)<=f.height);
    return f;
  };
  const survey=call(config.survey,["sort","triage"]);
  const start=config.inspect?call(config.inspect,["inspect"]).start:survey.start;
  check(start.seq<=survey.start.seq&&config.trusted.length<=survey.end.verified);
  const cards=new Map();
  for(const e of survey.log)if(e.type==="tooltip"&&e.expected){
    const n=at(e.point);
    check(n&&!cards.has(n));
    cards.set(n,e);
  }
  check(config.trusted.every(n=>cards.has(n)));
  const items=config.runs.flatMap((id,i)=>{
    check(id>(config.runs[i-1]??config.survey));
    return attempts(call(id,["run","execute"]),at);
  });
  check(new Set(items.flatMap(t=>slots(t.n))).size===items.reduce((s,t)=>s+slots(t.n).length,0));
  // The annotated inventory and footprint assignments are held constant in
  // both arms. No game state, categories or decisions are inferred from OCR.
  const cells=Array.from({length:rows*columns},(_,i)=>({id:i+1,col:1+i%columns,
    row:1+Math.floor(i/columns),state:config.trusted.includes(i+1)?"occupied":"uncertain"}));
  const snapshot={at:start.ms,scope:tape.digest,cache:{layout:grid},grid,cells};
  const moves=items.map(({n})=>({id:slots(n)[0],slots:slots(n)}));
  const timing={surveyMs:0,baselineMs:0,candidateMs:0};
  const wanted=new Set(moves.flatMap(m=>m.slots));
  const readings=new Map([...wanted].map(id=>[id,{id,state:config.trusted.includes(id)?"review":"unread"}]));
  for(const [n,e] of cards)if(wanted.has(n)){
    const sample={before:read(e.before),first:read(e.first),last:read(e.last),card:e.expected,grid};
    const then=performance.now();
    const highlight=config.detectFootprints?highlightEvidence({...sample,cell:n})??null:undefined;
    Object.assign(readings.get(n),{highlight,hidden:highlight?.hidden,ambiguousHighlight:highlight===null});
    if(!slots(n).every(k=>config.trusted.includes(k)))continue;
    const proof=hoverCandidate({...sample,id:n,footprints,highlight});
    timing.surveyMs+=performance.now()-then;
    if(proof?.aimProof)Object.assign(cells[n-1],proof);
  }
  let now=survey.end.ms;
  const memory=aimMemory(()=>now);
  try{
    memory.start(snapshot,moves);
    const result=compareVisual({memory,moves,snapshot,setTime:t=>now=t,items,at,regions,tape,
      survey,load:read,timing});
    if(config.empty)result.reachability=await reachability(config,read(survey.log.find(e=>e.type==="frame").id),
      moves,[...readings.values()],result.rows);
    return {...result,space:await capacity(config,call,at,load)};
  }finally{memory.clear()}
}

function compareVisual({memory,moves,snapshot,setTime,items,at,regions,tape,survey,load,timing}){
  const comparisons=[],touched=new Set(),rows=[],alternateSurvey=[],restored=[];
  const planned=moves.map(m=>memory.choose(snapshot,m)?.cell.id);
  let index=survey.end.seq+1,sourceMutations=0,unexpectedMatches=0;
  for(const [i,{n,point,before,frames,tapped,firstInRun}] of items.entries()){
    check(frames.length===2);
    const move=moves[i];
    while(index<point.seq){
      const e=tape.events[index++];
      if(e.type==="action"&&e.action!=="hover"&&at(e)){
        touched.add(at(e));
        memory.discard({id:at(e)});
      }
    }
    const sample={before:load(before),first:load(frames[0].id),last:load(frames[1].id),regions:regions(n)};
    const age=frames[1].ms-snapshot.at,priorTap=move.slots.some(k=>touched.has(k));
    setTime(frames[1].ms);
    let then=performance.now();
    const baseline=sameHighlightedItem(sample);
    timing.baselineMs+=performance.now()-then;
    then=performance.now();
    if(firstInRun)restored.push(memory.restore(snapshot,sample.before));
    const choice=memory.choose(snapshot,move);
    // Alternate points have no independent second observation on this tape.
    // Report them separately and never credit an unrecorded move.
    const proof=choice?.cell.id===n&&choice;
    // Missing proof retains the strict baseline. A rejected second
    // observation or a prior tap cannot fall through to a weaker check.
    const candidate=!priorTap&&(proof?proof.verify(sample):sameHighlightedItem(sample));
    timing.candidateMs+=performance.now()-then;
    if(planned[i]&&planned[i]!==n)alternateSurvey.push({cell:n,point:planned[i],priorTap,
      available:choice?.cell.id===planned[i]});
    rows.push({cell:n,tapped,baseline,candidate,priorTap,ageMs:Math.round(age),proof:!!proof});
    // Independent negative controls. Check the full neutral/hover pairs
    // without positional binding, and change a counter pixel in the same slot.
    const digest=f=>sample.regions.map(r=>pixels(f,r)).join("");
    const r=sample.regions,shape=[r.at(-1).x-r[0].x,r.at(-1).y-r[0].y].join(",");
    comparisons.push([digest(sample.before),digest(sample.last),shape]);
    if(candidate&&proof){
      const {x,y}=sample.regions.at(-1),f=sample.before;
      const changed={...sample,before:{...f,data:Buffer.from(f.data)}};
      changed.before.data[4*(y*f.width+x)]^=1;
      sourceMutations++;
      if(proof.verify(changed))unexpectedMatches++;
    }
  }
  let otherPairs=0,collisions=0;
  for(const a of comparisons)for(const b of comparisons)if(a!==b&&a[2]===b[2]){
    otherPairs++;
    if(a[0]===b[0]&&a[1]===b[1])collisions++;
  }
  const count=fn=>rows.filter(fn).length;
  return {session:tape.digest,attempts:rows.length,recordedTaps:count(r=>r.tapped),
    baseline:count(r=>r.baseline),disagreements:count(r=>r.baseline!==r.tapped),
    candidate:count(r=>r.candidate),added:count(r=>!r.baseline&&r.candidate),lost:count(r=>r.baseline&&!r.candidate),
    priorTaps:count(r=>r.priorTap),negative:{otherPairs,collisions,sourceMutations,unexpectedMatches},
    alternateSurvey,restored,timing,rows};
}

export async function replayAim(directory){
  const path=join(directory,"aim.json"),file=lstatSync(path);
  check(file.isFile()&&file.size<=65536);
  const options=JSON.parse(readFileSync(path,"utf8")),tape=readTape(directory);
  const reader=openFrameReader(join(directory,"frames.bin"));
  try{return await compareAim(tape,id=>reader.read(tape.frames[id]),options)}
  finally{reader.close()}
}

if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{
    const {values}=parseArgs({options:{id:{type:"string"}}});
    const report=await replayAim(sessionPath(values.id));
    console.log(JSON.stringify(report));
    if(report.disagreements||report.negative.unexpectedMatches)process.exitCode=2;
  }catch{
    console.error("Aim replay unavailable. Check --id, recording integrity and the local aim.json annotations.");
    process.exitCode=1;
  }
}
