// Typed local observations. No recalled value can be executed or authorize input.
import {createHash} from "node:crypto";

const minute=60000,day=1440*minute;
const lifetimes={
  offer:30000,resource:minute,inventory:5*minute,panel:5*minute,character:5*minute,
  equipment:15*minute,skill:15*minute,talent:15*minute,estimate:5*minute,
  mechanic:30*day,interface:30*day,procedure:30*day,decision:90*day,goal:30*day
};
const persistent=new Set(["mechanic","interface","procedure","decision","goal"]);
const visual=new Set(["panel","interface","procedure"]);
const slug=v=>typeof v==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(v)&&
  !["constructor","prototype","__proto__"].includes(v);
const kind=k=>typeof k==="string"&&Object.hasOwn(lifetimes,k);
const plain=v=>v!==null&&typeof v==="object"&&!Array.isArray(v)&&
  [Object.prototype,null].includes(Object.getPrototypeOf(v));
const integer=v=>Number.isSafeInteger(v)&&v>=0;
const digest=s=>createHash("sha256").update(s).digest("hex").slice(0,24);
const token=v=>typeof v==="string"&&/^[a-f0-9]{24}$/.test(v);
const ref=r=>r.kind+"/"+r.key;
const reference=s=>typeof s==="string"&&s.split("/").length===2&&kind(s.split("/")[0])&&slug(s.split("/")[1]);
const unique=(items,max,ok)=>Array.isArray(items)&&items.length<=max&&new Set(items).size===items.length&&items.every(ok);
const scalar=v=>typeof v==="boolean"||Number.isFinite(v)&&Math.abs(v)<1e15||
  typeof v==="string"&&v.length>0&&v.length<=160&&v.trim()===v&&!/[\p{C}\p{Zl}\p{Zp}]/u.test(v);
const values=v=>plain(v)&&Object.keys(v).length>0&&Object.keys(v).length<=32&&
  Object.entries(v).every(([k,n])=>slug(k)&&scalar(n));
const area=r=>plain(r)&&Object.keys(r).length===4&&[r.x,r.y,r.width,r.height].every(n=>integer(n)&&n<=32767)&&
  r.width*r.height>0&&r.width*r.height<=524288;
const source=r=>r.source==="agent"||(r.kind==="panel"?["panel","mixed"].includes(r.source):r.source==="historical");
const reason=s=>["changed","uncertain","invalidated","loadout"].includes(s);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
function ensure(v,message="Invalid local observation"){
  if(!v)throw Error(message);
}

// Deliberately keep panel writes internal. Only game_fast can populate them.
export function memorySchema(z,crop){
  const key=z.string().refine(slug),id=key;
  const revision=z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
  const type=z.enum(Object.keys(lifetimes));
  const refs=z.array(z.string().refine(reference)).min(1).max(32);
  const entry=z.object({kind:type.refine(v=>v!=="panel"),key,
    values:z.record(key,z.union([z.number(),z.string().max(160),z.boolean()])).refine(values),
    dependsOn:refs.optional(),region:crop.optional()}).strict();
  return z.object({mode:z.enum(["status","recall","record","invalidate","verify","history"]),
    id:id.optional(),revision:revision.optional(),kind:type.optional(),key:key.optional(),
    entries:z.array(entry).min(1).max(32).optional(),historical:z.boolean().optional(),
    refs:refs.optional(),since:revision.optional(),offset:revision.optional(),
    scheme:z.string().regex(/^(keyboard-mouse|gamepad)(?:\.[a-z0-9_-]+)*$/).max(40).optional(),
    language:z.enum(["ru-RU","en-US"]).optional(),
    limit:z.number().int().min(1).max(64).optional()
  }).strict();
}

function checkGrid(rows){
  const active=new Set(),done=new Set();
  function visit(k){
    if(done.has(k))return;
    ensure(rows.has(k),"Missing dependency");
    ensure(!active.has(k),"Circular memory dependency");
    active.add(k);
    for(const dep of rows.get(k).dependsOn)visit(dep);
    active.delete(k);
    done.add(k);
  }
  for(const name of rows.keys())visit(name);
  return done;
}
function decode(data){
  const s=data??{schema:1,tick:0,rows:[],events:[]};
  ensure(plain(s)&&s.schema===1&&integer(s.tick)&&Array.isArray(s.rows)&&s.rows.length<=256&&
    Array.isArray(s.events)&&s.events.length<=128&&
    Object.keys(s).every(k=>["schema","tick","reset","rows","events"].includes(k)),"Invalid local memory");
  const rows=new Map();
  for(const r of s.rows){
    ensure(plain(r)&&kind(r.kind)&&slug(r.key)&&!rows.has(ref(r))&&
      values(r.values)&&source(r)&&integer(r.at)&&integer(r.tick)&&r.tick>0&&r.tick<=s.tick&&
      token(r.patch)&&token(r.session)&&token(r.layout)&&unique(r.dependsOn,32,reference)&&
      (!Object.hasOwn(r,"problem")||reason(r.problem))&&
      (r.region===undefined?r.pixels===undefined:
        r.kind!=="panel"&&r.source!=="historical"&&area(r.region)&&token(r.pixels))&&
      Object.keys(r).every(k=>["kind","key","values","source","at","tick","patch","session","layout",
        "dependsOn","problem","region","pixels"].includes(k)));
    rows.set(ref(r),r);
  }
  checkGrid(rows);
  for(const e of s.events){
    ensure(plain(e)&&kind(e.kind)&&slug(e.key)&&source(e)&&integer(e.at)&&integer(e.tick)&&e.tick>0&&
      e.tick<=s.tick&&["create","update","recheck","invalidate"].includes(e.op)&&
      (e.before===undefined||values(e.before))&&(e.after===undefined||values(e.after))&&
      (e.reason===undefined||reason(e.reason))&&
      Object.keys(e).every(k=>["kind","key","source","at","tick","op","before","after","reason"].includes(k)));
  }
  ensure(s.reset===undefined||integer(s.reset)&&s.reset<=s.tick);
  return {rows,events:s.events,tick:s.tick,reset:s.reset??0};
}

function context(live){
  if(!live)return null;
  const {patch,scope,width,height,language,scheme}=live;
  ensure(typeof patch==="string"&&patch&&typeof scope==="string"&&scope&&
    integer(width)&&integer(height)&&width&&height&&["ru-RU","en-US"].includes(language)&&
    slug(scheme)&&/^(keyboard-mouse|gamepad)(?:\.[a-z0-9_-]+)*$/.test(scheme),"Missing game identity");
  return {patch:digest(patch),session:digest(scope),layout:digest(JSON.stringify([width,height,language,scheme]))};
}
function freshness(rows,ctx,now){
  const cache=new Map();
  function why(r){
    const name=ref(r);
    if(cache.has(name))return cache.get(name);
    let status;
    if(r.problem)status=r.problem;
    else if(r.source==="historical")status="historical";
    else if(!ctx)status="offline";
    else if(ctx.patch!==r.patch)status="patch";
    else if((visual.has(r.kind)||r.region)&&ctx.layout!==r.layout)status="layout";
    else if(!persistent.has(r.kind)&&ctx.session!==r.session)status="session";
    else if(r.at>now||now-r.at>=lifetimes[r.kind])status="expired";
    else for(const key of r.dependsOn){
      const dep=rows.get(key);
      if(dep.tick>r.tick||why(dep)){status="dependency";break}
    }
    cache.set(name,status);
    return status;
  }
  return why;
}

export function gameMemory(store,game,clock=Date.now){
  const subject=id=>{
    ensure(slug(id),"Supply a private character or scenario alias");
    return digest(JSON.stringify([game,id]));
  };
  function open(id){
    const hash=subject(id),{revision,data}=store.load(hash);
    ensure(integer(revision)&&(!revision?data===null:plain(data)),"Local memory unavailable");
    return {hash,revision,...decode(data)};
  }
  function read(s,arg,ctx,now){
    const {rows,events,tick,revision}=s;
    const {kind:type,key,limit=24,offset=0,since=0}=arg;
    ensure((!type||kind(type))&&(!key||type&&slug(key))&&integer(limit)&&limit>0&&limit<=64&&
      integer(since)&&integer(offset),"Invalid memory filter");
    const match=r=>(!type||type===r.kind)&&(!key||key===r.key);
    const page=(name,all)=>({[name]:all.slice(offset,offset+limit),
      ...(offset+limit<all.length?{next:offset+limit}:{})});
    const reset=since>0&&(since<s.reset||since>tick);
    const head={revision,cursor:tick,live:Boolean(ctx),...(reset?{reset:true}:{})};
    if(arg.mode==="history"){
      const list=events.filter(e=>match(e)&&e.at>now-90*day);
      return {...head,...page("events",list)};
    }
    const why=freshness(rows,ctx,now),refresh=[],records=[];
    for(const r of rows.values()){
      if(!match(r))continue;
      const cause=why(r);
      // Expiry and transitive invalidation can change without rewriting this row.
      if(cause)refresh.push({ref:ref(r),reason:cause});
      if(!reset&&r.tick<=since)continue;
      records.push({kind:r.kind,key:r.key,values:r.values,source:r.source,
        ageMs:Math.max(0,now-r.at),stale:!!cause,...(cause?{reason:cause}:{}),
        ...(r.dependsOn.length?{dependsOn:r.dependsOn}:{}),...(r.region?{region:r.region}:{})});
    }
    return {...head,...page("records",records),refresh};
  }

  function update(s,changes,now){
    const {hash,revision,rows}=s,tick=s.tick+1,events=[],changed=[];
    ensure(integer(now)&&integer(tick),"Invalid local memory");
    // Apply dependencies first, even if a single request supplies them last.
    const pending=new Map(changes.map(r=>[ref(r),r]));
    const ordered=checkGrid(new Map([...rows,...pending]));
    let write=false,loadout=false;
    for(const name of ordered){
      if(!pending.has(name))continue;
      const r=pending.get(name),prev=rows.get(name);
      const equal=prev&&same(r.values,prev.values)&&same(r.dependsOn,prev.dependsOn)&&
        r.dependsOn.every(dep=>rows.get(dep).tick<=prev.tick)&&
        r.at-prev.at<lifetimes[r.kind]&&(persistent.has(r.kind)||prev.session===r.session)&&
        r.problem===prev.problem&&r.source===prev.source&&r.patch===prev.patch&&
        (!visual.has(r.kind)&&!r.region||r.layout===prev.layout)&&
        same(r.region,prev.region)&&r.pixels===prev.pixels;
      if(equal&&r.session===prev.session&&r.at>=prev.at&&r.at-prev.at<Math.min(30000,lifetimes[r.kind]/3))continue;
      write=true;
      if(!equal){
        if(["equipment","skill","talent"].includes(r.kind)&&r.source!=="historical")loadout=true;
        changed.push(name);
        const op=r.problem?"invalidate":!prev?"create":same(r.values,prev.values)?"recheck":"update";
        events.push({op,kind:r.kind,key:r.key,at:now,source:r.source,tick,
          ...(prev&&op==="update"?{before:prev.values}:{}),
          ...(op==="create"||op==="update"?{after:r.values}:{}),...(r.problem?{reason:r.problem}:{})});
      }
      rows.set(name,{...r,tick:equal?prev.tick:tick});
    }
    if(!write){
      if(store.load(hash).revision!==revision)return {state:"conflict"};
      return {state:"unchanged",revision,cursor:s.tick,changed:[]};
    }
    if(loadout)for(const [name,r] of rows){
      if(r.kind!=="panel"||r.problem)continue;
      rows.set(name,{...r,tick,problem:"loadout"});
      changed.push(name);
      events.push({op:"invalidate",kind:r.kind,key:r.key,at:now,source:r.source,tick,reason:"loadout"});
    }
    // Listings turn over quickly. Reserve space for durable state and force a
    // full sync if a previous cursor would otherwise miss an evicted listing.
    let reset=s.reset;
    const referenced=new Set([...rows.values()].flatMap(r=>r.dependsOn));
    const offers=[...rows.values()].filter(r=>r.kind==="offer").sort((a,b)=>a.at-b.at);
    let excess=offers.length-48;
    for(const r of offers){
      if(excess<=0)break;
      if(referenced.has(ref(r))||pending.has(ref(r)))continue;
      rows.delete(ref(r));
      reset=tick;
      excess--;
    }
    ensure(excess<=0,"Offer memory full, reuse an unreferenced slot");
    ensure(rows.size<=256,"Memory record limit reached");
    checkGrid(rows);
    const cursor=changed.length?tick:s.tick;
    const log=[...events,...s.events.filter(e=>e.at>now-90*day)].slice(0,128);
    const data={schema:1,tick:cursor,reset,rows:[...rows.values()],events:log};
    // Keep room for the snapshot itself if the history contains large revisions.
    while(log.length&&Buffer.byteLength(JSON.stringify(data))>1024*1024)log.splice(Math.floor(log.length*.75));
    const saved=store.commit(hash,revision,data);
    if(!saved.ok)return {state:saved.reason==="conflict"?"conflict":"unavailable",reason:saved.reason};
    return {state:changed.length?"saved":"unchanged",revision:saved.revision,cursor,changed,
      ...(reset===tick?{reset:true}:{})};
  }
  async function request(arg,io={}){
    const {mode,id,revision,entries,refs,historical=false}=arg;
    const allowed={
      status:[],recall:["id","kind","key","since","offset","limit"],history:["id","kind","key","offset","limit"],
      record:["id","revision","entries","historical"],invalidate:["id","revision","refs"],verify:["id","revision","refs"]
    };
    if(["recall","record","verify"].includes(mode))allowed[mode].push("scheme","language");
    ensure(Object.hasOwn(allowed,mode)&&Object.keys(arg).every(k=>k==="mode"||allowed[mode].includes(k)),
      "Unexpected memory arguments");
    if(mode==="status")return {storage:"sqlite",...store.status()};
    const now=clock(),s=open(id),ctx=context(io.live);
    if(mode==="recall"||mode==="history")return read(s,arg,ctx,now);
    ensure(integer(revision),"Read memory first and supply its revision");
    if(s.revision!==revision)return {state:"conflict",revision:s.revision};
    ensure(ctx||historical||mode==="invalidate","Foreground game required for current observations");
    const changes=[],seen=new Set(),checks=[];
    let pixels=0;
    async function signature(r){
      ensure(area(r)&&r.x+r.width<=io.live.width&&r.y+r.height<=io.live.height&&
        (pixels+=r.width*r.height)<=1048576,"Invalid observation area");
      return digest(await io.read(r));
    }
    if(mode==="record"){
      ensure(Array.isArray(entries)&&entries.length>=1&&entries.length<=32);
      for(const row of entries){
        const {kind:type,key,values:v,dependsOn=[],region}=row;
        ensure(kind(type)&&type!=="panel"&&slug(key)&&values(v)&&unique(dependsOn,32,reference)&&
          !seen.has(ref(row))&&!(historical&&(region||s.rows.has(ref(row)))),"Invalid or duplicate record");
        seen.add(ref(row));
        const stamp=historical?{patch:digest("history"),session:digest("history"),layout:digest("history")}:ctx;
        changes.push({kind:type,key,values:Object.fromEntries(Object.entries(v).sort(([a],[b])=>a.localeCompare(b))),
          dependsOn:[...dependsOn].sort(),source:historical?"historical":"agent",at:now,...stamp,
          ...(region?{region,pixels:await signature(region)}:{})});
      }
    }else{
      ensure(unique(refs,32,reference)&&refs.length>0,"Supply observation references");
      for(const name of refs){
        const prev=s.rows.get(name);
        ensure(prev,"Unknown memory reference");
        if(mode==="invalidate"){
          if(!prev.problem)changes.push({...prev,problem:"invalidated"});
          continue;
        }
        ensure(prev.region,"Verify needs records with a region");
        // A matching icon cannot certify new stats after a restart or timeout.
        const stale=freshness(s.rows,ctx,now)(prev);
        if(stale){checks.push({ref:name,state:"review",reason:stale});continue}
        const equal=await signature(prev.region)===prev.pixels;
        checks.push({ref:name,state:equal?"match":"review"});
        if(!equal)changes.push({...prev,problem:"changed"});
      }
    }
    io.check?.();
    const out=update(s,changes,now);
    if(mode!=="verify"||!["unchanged","saved"].includes(out.state))return out;
    const why=freshness(s.rows,ctx,clock());
    for(const item of checks){
      const reason=why(s.rows.get(item.ref));
      if(reason)Object.assign(item,{state:"review",reason});
    }
    return {...out,checks};
  }

  // Capture the revision before awaiting OCR. A slower frame must not win a race.
  function beginPanel(id,key){
    const s=open(id);
    ensure(slug(key));
    return (report,live)=>{
      const ctx=context(live),now=clock(),prev=s.rows.get("panel/"+key);
      ensure(ctx,"Missing game identity");
      if(!["ready","unchanged","delta"].includes(report.state)||!values(report.values)){
        if(!prev)return {state:"unknown"};
        return update(s,[{...prev,problem:"uncertain"}],now);
      }
      const manual=report.agent?.length??0;
      const origin=manual===0?"panel":manual===Object.keys(report.values).length?"agent":"mixed";
      const row={...ctx,kind:"panel",key,values:report.values,source:origin,
        at:now,dependsOn:[]};
      return update(s,[row],now);
    };
  }
  return {request,beginPanel};
}
