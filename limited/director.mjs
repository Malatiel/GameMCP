// One foreground window, one request-owned pointer. Only the current request
// can supply steps. Observations and persisted presets cannot create input.
import {setTimeout as delay} from "node:timers/promises";
import {createHash} from "node:crypto";
import {probeSchema,validateProbes,readSignals} from "./signals.mjs";
import {readChanges,unchangedFields} from "./changes.mjs";
import {watchProfile} from "./watch-profiles.mjs";

const ensure=(test,why)=>{if(!test)throw Error(why)};
const idPattern=/^[a-z][a-z0-9._-]{0,39}$/;
const named=new Set(["save","load"]);

export function directorSchemas(z,crop,allowInput){
  const id=z.string().regex(idPattern);
  const tests=z.array(z.object({
    probe:id,op:z.enum(["eq","lt","lte","gt","gte","changed"]),value:z.number().optional()
  }).strict()).min(1).max(8);
  const trigger={id,priority:z.number().int().min(0).max(100),when:tests,
    stable:z.number().int().min(1).max(8).optional()};
  const probes=z.array(probeSchema(z,crop)).min(1).max(48);
  const rules=z.array(z.object(trigger).strict()).max(24);
  const preset=z.object({probes,rules}).strict();
  const pixel=z.number().int().min(0).max(32767);
  const step=z.object({
    input:z.object({action:z.enum(["mouse-left","mouse-right"]),x:pixel,y:pixel}).strict(),
    guard:tests,expect:tests,settle:z.number().int().min(1).max(8).optional(),
    timeoutMs:z.number().int().min(150).max(5000).optional()
  }).strict();
  const choice=z.object({
    choose:z.array(step.extend({id,when:tests})).min(1).max(4),
    waitMs:z.number().int().min(0).max(5000).optional()
  }).strict();
  const tasks=z.array(z.object({...trigger,require:tests.optional(),
    steps:z.array(z.union([step,choice])).min(1).max(8)}).strict()).min(1).max(24);
  const modes=["sample","changes","watch","start","poll","stop","save","load"];
  if(allowInput)modes.push("run");
  const request=z.object({
    mode:z.enum(modes),language:z.enum(["en-US","ru-RU"]).optional(),name:id.optional(),scheme:id.optional(),
    probes:z.array(probeSchema(z,crop,true)).min(1).max(48).optional(),
    since:z.string().regex(/^[a-f0-9]{24}$/).optional(),
    events:z.object({
      limit:z.number().int().min(1).max(16).optional(),
      stable:z.number().int().min(1).max(8).optional(),
      previous:z.record(id,z.number().int().min(0).max(Number.MAX_SAFE_INTEGER))
        .refine(v=>Object.keys(v).length<=4).optional()
    }).strict().optional(),
    rules:rules.optional(),proof:z.string().regex(/^[a-f0-9]{24}$/).optional(),
    intervalMs:z.number().int().min(80).max(2000).optional(),
    durationMs:z.number().int().min(150).max(30000).optional(),
    ...(allowInput?{tasks:tasks.optional(),viewport:z.object({width:pixel.min(1),height:pixel.min(1)}).strict().optional()}: {})
  }).strict();
  return {request,parsePreset:args=>preset.parse(args)};
}

// Validate the declared crop first, then the actual target on each input frame.
function coversTarget({guard,input:{x,y}},byId,targets){
  return guard.some(c=>{
    const {region,kind}=byId.get(c.probe);
    if(region.width>320||region.height>180||region.width*region.height>32768)return false;
    const r=targets?targets.get(c.probe):region;
    if(!r||x<r.x||y<r.y||x>=r.x+r.width||y>=r.y+r.height)return false;
    if(kind==="label")return c.op==="eq"&&c.value===1;
    return kind==="color"&&(c.op==="gt"&&c.value>=0||
      (c.op==="eq"||c.op==="gte")&&c.value>0);
  });
}

function validate({probes,rules,tasks=[]},io){
  validateProbes(probes,io.width,io.height);
  const byId=new Map(probes.map(p=>[p.id,p]));
  const ids=new Set();
  function conditions(tests,change){
    for(const c of tests){
      ensure(byId.has(c.probe),"Unknown probe: "+c.probe);
      ensure(c.op==="changed"?change&&c.value===undefined:Number.isFinite(c.value),"Invalid comparison");
    }
  }
  let count=0;
  for(const entry of [...rules,...tasks]){
    ensure(!ids.has(entry.id),"Duplicate rule or task");
    ids.add(entry.id);
    conditions(entry.when,true);
    if(entry.require)conditions(entry.require,false);
    for(const step of entry.steps??[]){
      const options=new Set();
      for(const s of step.choose??[step]){
        ensure(++count<=48,"Too many steps");
        if(step.choose){
          ensure(!options.has(s.id),"Duplicate choice");
          options.add(s.id);
          conditions(s.when,true);
        }
        conditions(s.guard,false);
        conditions(s.expect,true);
        ensure(coversTarget(s,byId),"A positive guard must cover the pointer target");
      }
    }
  }
}

export function prepareDirector(arg,io){
  const {mode,probes,rules=[],tasks,viewport,name,scheme,language}=arg;
  ensure(!["stop","poll"].includes(mode),"Control request cannot execute");
  ensure(mode==="changes"||arg.since===undefined,"since requires changes");
  ensure(mode==="changes"||arg.events===undefined,"events requires changes");
  ensure(mode==="run"?!!tasks&&!!io.send:!tasks&&!viewport,"Input plan requires run and input permission");
  if(mode==="changes"){
    ensure(!arg.rules,"Changes does not accept rules");
    ensure(!arg.events||arg.durationMs,"events requires durationMs");
    ensure(!arg.events?.previous||arg.since,"events.previous requires since");
    if(!name){
      ensure(!scheme&&!arg.proof,"Supply a name for a watch preset");
      ensure(probes||arg.since,"Supply probes or a changes cursor");
      if(probes)validateProbes(probes,io.width,io.height,true);
      return {config:arg};
    }
  }
  if(mode==="run")ensure(viewport?.width===io.width&&viewport.height===io.height,"Viewport mismatch");
  if(named.has(mode)||name){
    ensure(name&&scheme&&language,"Specify name, scheme and language");
    if(named.has(mode))ensure(!arg.durationMs&&!arg.intervalMs&&!arg.proof,"Unexpected preset options");
    ensure(mode==="save"?!!probes:!probes&&!arg.rules,"Unexpected preset fields");
    const parsePreset=value=>{
      const parsed=io.parsePreset(value);
      validate(parsed,io);
      return parsed;
    };
    const stored=watchProfile({name,scheme,language,...(mode==="save"?
      {mode,probes,rules}:{mode:"load"})},{...io,parsePreset});
    const proof=createHash("sha256").update(JSON.stringify([io.profiles.game,io.patch,io.width,
      io.height,scheme,language,name,stored.probes,stored.rules])).digest("hex").slice(0,24);
    if(named.has(mode))return {saved:{...stored,proof}};
    if(mode==="run"||mode==="changes"||arg.proof)ensure(arg.proof===proof,"Missing or stale watch proof");
    // Named reads reuse the checked layout. Saved alert rules belong to watches.
    if(mode==="changes")return {config:{...arg,probes:stored.probes}};
    if(mode==="run")ensure(/^keyboard-mouse(?:\.|$)/.test(scheme),"Mouse scheme required");
    validate({...stored,tasks},io);
    return {config:{...arg,probes:stored.probes,rules:stored.rules}};
  }
  ensure(!scheme&&!arg.proof&&probes,"Supply explicit probes for this observation");
  validate({probes,rules,tasks},io);
  return {config:arg};
}

// Unknown is never equivalent to zero. A missing baseline cannot prove a change.
function matches(tests,values,base){
  return tests.every(({probe,op,value})=>{
    const v=values[probe];
    if(!Number.isFinite(v))return false;
    switch(op){
      case "eq":return v===value;
      case "gt":return v>value;
      case "gte":return v>=value;
      case "lt":return v<value;
      case "lte":return v<=value;
      case "changed":return Number.isFinite(base[probe])&&v!==base[probe];
      default:return false;
    }
  });
}

// Keep only recent numeric state. Never reuse these values for a condition.
const historyMs=60000;
function history(arg,io,now){
  const {scope,origin,width,height,patch,history}=io;
  if(!history||!scope)return new Map();
  const key=createHash("sha256").update(JSON.stringify([scope,origin,width,height,patch,
    arg.language,arg.scheme,arg.probes])).digest("hex");
  for(const [k,v] of history)if(now-v.at>=historyMs)history.delete(k);
  const items=history.get(key)?.items??new Map();
  for(const [id,item] of items)if(now-item.at>=historyMs)items.delete(id);
  history.delete(key);
  history.set(key,{at:now,items});
  if(history.size>8)history.delete(history.keys().next().value);
  return items;
}

export async function runDirector(request,io){
  const {saved,config:arg}=prepareDirector(request,io);
  if(saved)return saved;
  const {mode,probes,rules=[],tasks=[],durationMs=6000,intervalMs=120}=arg;
  const clock=io.now??(()=>performance.now());
  const wait=io.wait??(ms=>delay(ms,undefined,{signal:io.signal}));
  if(mode==="changes")return readChanges(arg,io,clock,wait);
  const start=clock(),end=start+durationMs;
  const recent=history(arg,io,start);
  const initial=new Map(recent);
  const entries=[...rules,...tasks].map(plan=>({plan,step:0,hits:0,state:"waiting"}))
    .sort((a,b)=>b.plan.priority-a.plan.priority);
  const queue=entries.filter(e=>e.plan.steps);
  const byId=queue.length?new Map(probes.map(p=>[p.id,p])):undefined;
  const elapsed=()=>Math.round(clock()-start);
  const metrics={frames:0,hovers:0,attempts:0,verified:0,preemptions:0};
  const watch=(mode==="watch"||mode==="start")&&!!io.regionsChanged;
  if(watch)Object.assign(metrics,{ocrCalls:0,reused:0});
  let previousFrame;
  const events=[];
  const base={};
  let values={},active,pending,armed,interrupted=false;
  function report(state,reason){
    const stale={},previous={},now=clock();
    const blocked=active&&["stopped","interrupted"].includes(state)?{
      task:active.plan.id,step:active.step+1,phase:pending?"verify":armed?"recheck":
        active.plan.steps[active.step].choose&&!active.choice?"choose":"guard",
      ...(active.choice?{choice:active.choice}:{})
    }:undefined;
    for(const [id,value] of Object.entries(values)){
      const item=value===null?recent.get(id):initial.get(id);
      if(!item||now-item.at>=historyMs)continue;
      if(value===null)stale[id]={last:item.value,ageMs:Math.round(now-item.at)};
      else if(value!==item.value)previous[id]=item.value;
    }
    return {state,reason,values,...(blocked?{blocked}:{}),...(Object.keys(stale).length?{stale}:{}),
      ...(Object.keys(previous).length?{previous}:{}),
      ...(queue.length?{tasks:queue.map(e=>({id:e.plan.id,state:e.state,verified:e.step}))}:{}),
      events:events.slice(),metrics:{...metrics,ms:elapsed()}};
  }
  function note(type,entry){
    events.push({ms:elapsed(),type,id:entry.plan.id,step:entry.step+1,
      ...(entry.choice?{choice:entry.choice}:{})});
  }
  function stop(reason){
    if(active)active.state=pending?"unconfirmed":"stopped";
    return report("stopped",reason);
  }
  function expired(){
    if(active)return stop(pending?"Unconfirmed input at deadline":"Deadline before input");
    return report(interrupted?"interrupted":"timeout","Observation deadline");
  }
  async function tick(){
    io.check();
    const at=clock();
    const frame=await io.frame();
    io.check();
    ensure(frame.width===io.width&&frame.height===io.height,"Viewport changed");
    const targets=byId?new Map():undefined;
    if(watch){
      // Reuse is local to this read-only observation. Input always reads anew.
      const skip=unchangedFields(probes,previousFrame,frame,io,id=>Number.isFinite(values[id]));
      const fresh=await readSignals(probes,frame,io,{skip,metrics});
      values={...values,...fresh};
      previousFrame=frame;
    }else values=await readSignals(probes,frame,io,{targets});
    io.check();
    const now=clock();
    metrics.frames++;
    if(queue.length)ensure(now-at<=500,"Stale observation");
    for(const [id,value] of Object.entries(values))
      if(Number.isFinite(value)){
        if(!Object.hasOwn(base,id))base[id]=value;
        recent.set(id,{value,at});
      }
    if(now>=end)return expired();
    if(pending){
      if(now>pending.until)return stop("Effect timeout");
      if(active.plan.require&&!matches(active.plan.require,values,base))return stop("Task context changed");
      pending.hits=matches(pending.expect,values,pending.before)?pending.hits+1:0;
      if(pending.hits>=pending.settle){
        note("verified",active);
        metrics.verified++;
        active.step++;
        active.choice=undefined;
        pending=undefined;
        if(active.step===active.plan.steps.length){
          active.state="complete";
          active=undefined;
        }
      }
    }
    if(interrupted&&!active)return report("interrupted","Replan remaining steps");
    let best;
    for(const entry of entries){
      if(entry.state!=="waiting")continue;
      entry.hits=matches(entry.plan.when,values,base)?entry.hits+1:0;
      if(entry.hits>=(entry.plan.stable??1))best??=entry;
    }
    if(best&&(!active||best.plan.priority>active.plan.priority||
        !best.plan.steps&&best.plan.priority===active.plan.priority)){
      if(active){
        // Never resume an old sequence after another task may change selection.
        note(pending?"interrupted-unconfirmed":"interrupted",active);
        active.state=pending?"unconfirmed":"interrupted";
        interrupted=true;
        metrics.preemptions++;
        if(pending){
          note("alert",best);
          return report("interrupted","Previous click unconfirmed. Recheck before "+best.plan.id);
        }
        pending=armed=undefined;
        active=undefined;
      }
      if(!best.plan.steps){
        note("alert",best);
        return report("alert",best.plan.id);
      }
      active=best;
      active.state="active";
    }
    if(mode==="sample")return report("sampled");
    if(!active){
      if(queue.length&&queue.every(e=>e.state==="complete"))return report("complete");
      return;
    }
    if(pending)return;
    if(active.step===0&&!matches(active.plan.when,values,base))return stop("Trigger changed");
    if(active.plan.require&&!matches(active.plan.require,values,base))return stop("Task context changed");
    let s=active.plan.steps[active.step];
    if(s.choose){
      // An unread alternative is not evidence that the other path is unique.
      // Waiting is for pre-hover observations only. Never fall through to a
      // different input when the choice, a guard or an effect check fails.
      const hits=s.choose.filter(option=>matches(option.when,values,base));
      const unknown=s.choose.some(option=>option.when.some(c=>!Number.isFinite(values[c.probe])));
      if(hits.length>1)return stop("Ambiguous choice");
      if(armed&&(unknown||hits[0]!==armed))return stop("Choice changed");
      if(active.waitUntil!==undefined&&now>active.waitUntil)return stop("Choice timeout");
      if(unknown||!hits.length){
        if(!s.waitMs)return stop(unknown?"Choice unknown":"No matching choice");
        if(active.waitUntil===undefined){
          active.waitUntil=now+s.waitMs;
          note("waiting",active);
        }
        if(now>=active.waitUntil)return stop("Choice timeout");
        return;
      }
      active.waitUntil=undefined;
      s=hits[0];
      active.choice=s.id;
    }
    if(!matches(s.guard,values,base)||!coversTarget(s,byId,targets))return stop("Guard failed");
    if(s.expect.some(c=>!Number.isFinite(values[c.probe])))return stop("Effect baseline unknown");
    if(matches(s.expect,values,values))return stop("Effect already present");
    io.check();
    const sendAt=clock(),settle=s.settle??1,timeout=s.timeoutMs??1600;
    ensure(sendAt-at<=500,"Stale observation");
    // Reserve a fresh tick after hover and one per required effect sample.
    if(intervalMs*settle>timeout||sendAt+intervalMs*(settle+(armed?0:1))>=end)
      return stop("Insufficient time for verification");
    if(!armed){
      // Let hover settle. The next frame rechecks the plan and all guards.
      await io.send({...s.input,action:"hover"},frame);
      metrics.hovers++;
      armed=s;
      io.check();
      return;
    }
    armed=false;
    pending={before:values,expect:s.expect,until:sendAt+timeout,hits:0,settle};
    metrics.attempts++;
    note("attempt",active);
    await io.send(s.input,frame);
    io.check();
  }
  try{
    while(clock()<end){
      const before=clock();
      const done=await tick();
      if(done)return done;
      if(io.update)io.update(report("watching"));
      const next=before+intervalMs,deadline=Math.min(end,pending?.until??end,active?.waitUntil??end);
      await wait(Math.max(1,Math.min(deadline,next)-clock()));
      if(pending&&(next>pending.until||clock()>pending.until)){
        io.check();
        return stop("Effect timeout");
      }
      if(active?.waitUntil!==undefined&&(next>active.waitUntil||clock()>active.waitUntil)){
        io.check();
        return stop("Choice timeout");
      }
    }
    io.check();
    return expired();
  }catch(error){
    // A superseded or failed observation cannot describe the current screen.
    values={};
    return stop(io.signal?.aborted?"Cancelled":String(error.message).slice(0,160));
  }
}
