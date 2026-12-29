import {createHash,randomBytes} from "node:crypto";
import {createInsight} from "./insight.mjs";
import {queueSchema,validateChain} from "./scene-queue.mjs";

const hash=data=>createHash("sha256").update(JSON.stringify(data)).digest("hex");
const check=(ok,message)=>{if(!ok)throw Error(message)};
const norm=s=>s.toLowerCase().replace(/\s+/gu," ").trim();
const ops={
  sum:xs=>xs.reduce((a,b)=>a+b),difference:([a,b])=>a-b,
  product:xs=>xs.reduce((a,b)=>a*b),ratio:([a,b])=>b===0?null:a/b,
  min:xs=>Math.min(...xs),max:xs=>Math.max(...xs)
};

export function intentSchema(z,crop,allowInput,decision){
  const id=z.string().regex(/^[a-z][a-z0-9._-]{0,39}$/);
  const point=z.object({x:z.int().min(0).max(32767),y:z.int().min(0).max(32767)}).strict();
  const field=z.object({id,label:z.string().trim().min(1).max(80),
    kind:z.enum(["number","present","percent"]).optional()}).strict();
  const token=z.string().regex(/^[a-f0-9]{24}$/);
  const viewport=z.object({width:z.int().positive(),height:z.int().positive()}).strict();
  return z.object({
    mode:z.enum(["decide","read","prepare","take",...(allowInput?["survey","run"]:[])]),
    ticket:token.optional(),language:z.enum(["ru-RU","en-US"]).optional(),
    scheme:z.string().max(40).regex(/^(keyboard-mouse|gamepad)(\.[a-z0-9_-]+)*$/).optional(),
    region:crop.optional(),fields:z.array(field).min(1).max(32).optional(),
    ...(allowInput?{
      viewport:viewport.optional(),since:token.optional(),
      steps:queueSchema(z,z.string().regex(/^o[a-f0-9]{16}$/),true).optional(),
      points:z.array(point).min(1).max(12).optional(),rest:point.optional(),watch:crop.optional(),
      timeoutMs:z.int().min(400).max(3000).optional()
    }:{}),
    derive:z.array(z.object({id,op:z.enum(Object.keys(ops)),args:z.array(
      z.union([id,z.number().finite()])).min(1).max(12)}).strict()).max(24).optional(),
    decision:decision.optional(),
    bind:z.array(z.object({option:z.string().min(1).max(64),field:id,from:id}).strict()).min(1).max(48).optional(),
    remember:id.optional(),format:z.enum(["compact","table","detail"]).optional()
  }).strict();
}

function compile(a,io){
  const {mode,points,steps,fields,derive=[],region,decision}=a;
  const hover=mode==="survey",run=mode==="run";
  if(mode==="take"||mode==="decide"){
    const key=mode==="take"?"ticket":"decision";
    check(a[key]&&Object.keys(a).length===2,"Supply only "+key);
    return;
  }
  check(!a.ticket&&region&&fields,"Expected fields and region");
  check(!a.remember||io.profiles?.game,"Memory disabled");
  const {width,height,scheme}=io.live;
  const inside=r=>r.x+r.width<=width&&r.y+r.height<=height;
  check(inside(region)&&region.width*region.height<=8388608,"Invalid region");
  if(hover||run)check(io.send&&a.viewport?.width===width&&a.viewport.height===height&&
      /^keyboard-mouse(?:\.|$)/.test(scheme),"Expected an authorized viewport");
  else check(!a.viewport,"Unexpected viewport");
  if(hover){
    check(points?.length===fields.length&&a.rest&&a.watch&&inside(a.watch)&&
      fields.every(f=>f.kind!=="present"),"Expected one numeric label per hover");
  }else check(!points&&!a.rest&&!a.watch&&!a.timeoutMs,"Unexpected hover");
  if(run){
    check(a.since&&steps?.some(s=>s.op==="click"),"Expected a full map and guarded steps");
    validateChain(steps);
  }else check(!a.since&&!steps,"Unexpected actions");
  const ids=new Set();
  const add=id=>{
    check(!Object.hasOwn(Object.prototype,id)&&!ids.has(id),"Unsafe or duplicate field");
    ids.add(id);
  };
  fields.forEach(f=>add(f.id));
  const dependsOn={};
  for(const d of derive){
    check(!["ratio","difference"].includes(d.op)||d.args.length===2,"Expected two operands");
    const refs=[...new Set(d.args.filter(x=>typeof x==="string"))];
    check(refs.length&&refs.every(x=>ids.has(x)),"Expected preceding fields");
    add(d.id);
    dependsOn[d.id]=refs;
  }
  const bindings=new Set();
  for(const b of a.bind??[]){
    const candidate=decision?.options.find(o=>o.id===b.option);
    const path=JSON.stringify([b.option,b.field]);
    check(candidate&&ids.has(b.from)&&!Object.hasOwn(Object.prototype,b.field)&&!bindings.has(path)&&
      b.field!==candidate.range?.field&&!candidate.variants?.some(v=>Object.hasOwn(v,b.field)),
      "Invalid or ambiguous decision binding");
    bindings.add(path);
  }
  // The trace key identifies a pure expression, never the action that precedes it.
  const pure=(op,expr)=>({op,key:hash(expr),pure:true});
  const trace=[
    ...fields.map((f,i)=>pure("extract",[points?.[i],norm(f.label),f.kind??"number"])),
    ...derive.map(d=>pure("derive",[d.op,d.args]))
  ];
  // Distinguish plans without retaining the one-use cursor of a click step.
  const scope=a.remember&&hash(["intent-v2",io.profiles.game,io.live.patch,width,height,scheme,io.live.language,
    io.version,a.remember,mode,region,fields,points,a.watch,a.rest,derive,a.bind,decision,
    steps?.map(({from,...step})=>step)]);
  return {trace,dependsOn,scope};
}

// Parse one unambiguous scalar. Labels, player names and OCR strings can never
// become instructions or expressions. No guessed thousands separators.
function scalar(text,kind,survey=false){
  if(!text)return null;
  const found=text.match(/[+\-−]?\d+(?:[.,]\d+)?(?:\s*%)?/gu);
  if(found?.length!==1||/\d[.,]\d{3}(?!\d)/u.test(text))return null;
  const token=found[0];
  // A map already split the value from its label. A selected tooltip still
  // has words around the reading. Never take the digit fragment of "O12".
  if(survey){
    const at=text.indexOf(token),left=text.slice(0,at),right=text.slice(at+token.length);
    if(left&&!/\p{L}(?:\s+|\s*[:=]\s*)$/u.test(left)||right&&!/^\s+\p{L}/u.test(right))return null;
  }else if(token!==text)return null;
  if(kind==="percent"&&!token.endsWith("%"))return null;
  const n=Number(token.replace(/%$/,"").replace("−","-").replace(",","."));
  return Number.isFinite(n)&&Math.abs(n)<=Number.MAX_SAFE_INTEGER?n:null;
}
function extract(field,index,map,survey){
  if(survey){
    const row=survey.reports?.[index];
    return row&&!row.reason&&!row.uncertain&&row.lines?.length===1?
      scalar(row.lines[0],field.kind,true):null;
  }
  const labels=map.objects.filter(o=>norm(o.label)===norm(field.label));
  if(labels.length!==1||labels[0].ambiguous)return null;
  if(field.kind==="present")return true;
  return scalar(labels[0].value,field.kind);
}

function compute(step,values){
  const args=step.args.map(x=>typeof x==="string"?values[x]:x);
  if(!args.every(Number.isFinite))return null;
  const n=ops[step.op](args);
  return Number.isFinite(n)?n:null;
}
function format(report,kind){
  if(kind==="table"){
    const rows=Object.entries(report.values).map(([id,v])=>"| "+id+" | "+(v??"?")+" |");
    report.table=["| Field | Value |","| --- | ---: |",...rows].join("\n");
  }
  return report;
}

function track(io,program,enabled){
  if(!enabled)return {reuse:new Map()};
  const {revision,data,warning}=io.profiles.read();
  if(warning||data&&(data.schema!==1||!Array.isArray(data.screens)))
    return {reuse:new Map(),warning:"Memory unavailable"};
  const engine=createInsight(data?.insights);
  const {scope,trace,dependsOn}=program;
  const plan=engine.plan(scope,trace);
  const reuse=new Map(plan.reuse.map(p=>[p.index,p.from]));
  return {reuse,record(values,success){
    const observation=engine.observe(scope,{values,dependsOn,reset:!success,...(success&&!reuse.size?{trace}:{})});
    io.check();
    const next={...(data??{schema:1,screens:[]}),insights:engine.snapshot()};
    const saved=io.profiles.commit(revision,next);
    return {...observation,reused:reuse.size,checked:plan.checked,saved:saved.ok,
      ...(saved.ok?{}:{warning:saved.warning})};
  }};
}

async function evaluate(a,program,io,map,survey,metrics){
  const values={},review=[];
  const learn=track(io,program,a.remember);
  const items=[...a.fields,...(a.derive??[])];
  for(const [i,f] of items.entries()){
    const step=program.trace[i],reuse=learn.reuse.get(i);
    const value=reuse!==undefined?program.trace[reuse].result:
      step.op==="extract"?extract(f,i,map,survey):compute(f,values);
    if(value===null)review.push(f.id);
    values[f.id]=step.result=value;
  }
  metrics.optimized=learn.reuse.size;
  let decision;
  if(a.decision){
    const params=structuredClone(a.decision);
    let valid=true;
    for(const b of a.bind??[]){
      const option=params.options.find(o=>o.id===b.option);
      const n=values[b.from];
      if(!Number.isFinite(n)||Math.abs(n)>1e9)valid=false;
      else (option.values??={})[b.field]=n;
    }
    decision=valid?await io.analyze(params):{state:"unknown",winner:null,reason:"Unresolved bindings"};
    io.check();
  }
  const done=!review.length&&(!decision||["stable","none"].includes(decision.state));
  const result={state:done?"complete":"review",values,metrics};
  if(decision)result.decision=decision;
  if(review.length)result.review=review;
  if(learn.warning)result.warning=learn.warning;
  if(learn.record){
    const memory=learn.record(values,done);
    const {relations,...brief}=memory;
    result.memory=a.format==="detail"?memory:brief;
  }
  if(a.format==="detail"&&survey)
    result.readings=survey.reports.map(r=>r.reason??r.lines?.[0]??null);
  return format(result,a.format);
}

async function execute(a,p,io){
  const start=performance.now();
  const metrics={frames:0,ocrCalls:0,verified:0,attempts:0,sceneCalls:0};
  // Validate a prospective ranking before consuming a cursor or sending
  // input. Placeholders only test the schema. Their ranking is discarded.
  if(a.decision&&(a.mode==="run"||a.mode==="survey")){
    const probe=structuredClone(a.decision);
    for(const b of a.bind??[]){
      const candidate=probe.options.find(o=>o.id===b.option);
      (candidate.values??={})[b.field]=0;
    }
    const shape=await io.analyze(probe);
    io.check();
    if(shape.state==="unknown"||shape.state==="blocked")
      return {state:"review",reason:shape.reason??shape.state,metrics};
  }
  const scene=async args=>{
    io.check();
    const out=await io.scene({...args,review:0});
    io.check();
    metrics.sceneCalls++;
    for(const k of ["frames","ocrCalls","verified","attempts","hovers","returns","corrected","unread"])
      if(Number.isFinite(out.metrics?.[k]))metrics[k]=(metrics[k]??0)+out.metrics[k];
    return out;
  };
  const stopped=out=>({state:"stopped",reason:out.reason??out.state,step:out.step,metrics});
  if(a.mode==="run"){
    const out=await scene({mode:"run",steps:a.steps,since:a.since});
    if(out.state!=="complete")return stopped(out);
  }
  const map=await scene({mode:"map",region:a.region});
  if(map.truncated||!map.cursor||map.state!=="snapshot")
    return stopped({reason:"Incomplete source map"});
  let survey;
  if(a.mode==="survey"){
    survey=await scene({mode:"survey",tracking:"adaptive",since:map.cursor,points:a.points,
      watch:a.watch,rest:a.rest,timeoutMs:a.timeoutMs,fields:a.fields.map(f=>f.label)});
    if(!["complete","partial"].includes(survey.state))return stopped(survey);
  }
  const out=await evaluate(a,p,io,map,survey,metrics);
  metrics.ms=Math.round(performance.now()-start);
  return out;
}

function digest(frame,r){
  check(frame&&Buffer.isBuffer(frame.data)&&frame.width*frame.height*4===frame.data.length&&
    frame.width>=r.x+r.width&&frame.height>=r.y+r.height,"Invalid observation");
  const h=createHash("sha256");
  for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(frame.width*y+r.x);
    h.update(frame.data.subarray(start,start+4*r.width));
  }
  return h.digest("hex");
}

// Only a bounded, single-frame read may continue while the caller reasons.
// A ticket cannot grant input. Both the context and pixels must still agree.
export function intentSession(now=()=>performance.now()){
  let pending;
  const prepareMs=5000,expiresMs=10000;
  const scope=io=>hash([io.live,io.version,io.origin]);
  function drop(){
    if(pending)clearTimeout(pending.timer);
    pending=undefined;
  }
  function lookup(ticket){
    if(pending&&!pending.consumed&&pending.ticket===ticket&&now()-pending.start<expiresMs)return pending;
  }
  async function take(a,io){
    const job=lookup(a.ticket);
    if(!job)return {state:"expired"};
    // Reserve the ticket immediately. A reset can still revoke this take
    // while the fresh frame is in flight.
    job.consumed=true;
    const expired=()=>pending!==job||now()-job.start>=expiresMs||scope(io)!==job.scope;
    try{
      const out=await job.promise;
      io.check();
      if(expired()||!job.digest||out.state==="stopped")return {state:"expired"};
      const fresh=await io.frame();
      io.check();
      if(fresh.width!==io.live.width||fresh.height!==io.live.height||
        digest(fresh,job.region)!==job.digest||expired())return {state:"expired"};
      out.metrics.frames++;
      out.metrics.prefetched=true;
      return out;
    }finally{if(pending===job)drop()}
  }
  function launch(a,io){
    const p=compile(a,io);
    if(a.mode==="take")return {result:take(a,io)};
    if(a.mode==="decide")return {result:io.analyze(a.decision)};
    drop();
    if(a.mode!=="prepare")return {result:execute(a,p,io)};
    check(!a.remember,"Speculative reads cannot write memory");
    const job=pending={ticket:randomBytes(12).toString("hex"),start:now(),scope:scope(io),region:a.region,
      language:io.live.language,scheme:io.live.scheme};
    job.timer=setTimeout(()=>{if(pending===job)drop()},expiresMs);
    job.timer.unref?.();
    const preview={...io,send:undefined,scene:async args=>{
      check(args.mode==="map","Only a map can be prepared");
      return io.scene(args,frame=>{job.digest=digest(frame,a.region)});
    }};
    job.promise=execute(a,p,preview).then(out=>now()-job.start<prepareMs?out:{state:"stopped"})
      .catch(()=>({state:"stopped"}));
    return {result:{state:"preparing",ticket:job.ticket,expiresMs},background:job.promise};
  }
  function context(ticket){
    const job=lookup(ticket);
    if(job)return {language:job.language,scheme:job.scheme};
  }
  return {launch,drop,context};
}
