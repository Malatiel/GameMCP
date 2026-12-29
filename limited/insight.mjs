// Only compare readings and independent runs. A profile never supplies an
// operation, a value, a condition or a previous run's result to the executor.
import {createHash} from "node:crypto";

const maxScopes=8,maxFields=64,maxSteps=64,maxFrames=12,maxRuns=4,recheck=8;
const pureOps=new Set(["extract","derive","decide"]);
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hash=s=>typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
const known=value=>value!=null&&(typeof value!=="number"||Number.isFinite(value));
const record=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const shape=(v,keys)=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const list=(v,max,test)=>Array.isArray(v)&&v.length<=max&&v.every(test);
const distinct=items=>new Set(items).size===items.length;
const ensure=ok=>{if(!ok)throw Error("Invalid insight data")};
const scopeId=scope=>{
  ensure(typeof scope==="string"&&scope.length>0);
  return digest(["insight-v1",scope]);
};

function ordered(fields){
  const active=new Set(),done=new Set();
  function visit(i){
    if(done.has(i))return;
    ensure(!active.has(i));
    active.add(i);
    for(const dep of fields[i].deps)visit(dep);
    active.delete(i);
    done.add(i);
  }
  fields.forEach((_,i)=>visit(i));
  return done;
}

// Keep the maximum size below the existing snapshot quota even with dense
// dependency graphs. Reject unknown versions and malformed evidence together.
function restore(data){
  try{
    ensure(shape(data,["schema","scopes"])&&data.schema===1&&list(data.scopes,maxScopes,s=>{
      if(!shape(s,["id","fields","frames","runs"])||!hash(s.id))return false;
      const {fields,frames,runs}=s;
      if(!list(fields,maxFields,f=>shape(f,["id","value","stale","deps"])&&hash(f.id)&&
        (hash(f.value)||f.value===null)&&typeof f.stale==="boolean"&&
        list(f.deps,maxFields,i=>Number.isInteger(i)&&i>=0&&i<fields.length)&&distinct(f.deps))||
        !distinct(fields.map(f=>f.id)))return false;
      ordered(fields);
      if(!list(frames,maxFrames,row=>list(row,fields.length,v=>v===null||v===false||hash(v))))return false;
      return runs===null||shape(runs,["id","rows","skips"])&&hash(runs.id)&&
        Number.isInteger(runs.skips)&&runs.skips>=0&&runs.skips<recheck&&
        list(runs.rows,maxRuns,row=>list(row,maxSteps,v=>v===null||hash(v)));
    })&&distinct(data.scopes.map(s=>s.id)));
    return structuredClone(data.scopes);
  }catch{return []}
}

// Compare joint observations. Omitted fields give no evidence. An explicitly
// unreadable field breaks the baseline. Unchanged pairs do not reinforce it.
function relation(frames,from,to,declared){
  let a,b,hits=0,misses=0,streak=0;
  for(const frame of frames){
    const x=frame[from],y=frame[to];
    if(x===false||y===false){a=b=undefined;continue}
    if(!x||!y)continue;
    if(a&&(a!==x||!declared&&b!==y)){
      if(a!==x&&b!==y){hits++;streak++}
      else{misses++;streak=0}
    }
    a=x;
    b=y;
  }
  const state=streak>=2?"supported":misses&&!streak?"contradicted":"candidate";
  return {kind:declared?"declared":"correlation",state,hits,misses};
}

function learn(s,names,values,dependsOn){
  ensure(record(values)&&record(dependsOn));
  const {fields,frames}=s;
  const indices=new Map(fields.map((f,i)=>[f.id,i]));
  function index(name){
    ensure(typeof name==="string"&&name.length>0&&name.length<=160);
    const id=digest([s.id,name]);
    if(!indices.has(id)){
      ensure(fields.length<maxFields);
      indices.set(id,fields.length);
      fields.push({id,value:null,stale:true,deps:[]});
    }
    const i=indices.get(id);
    names[i]=name;
    return i;
  }
  for(const [name,deps] of Object.entries(dependsOn)){
    ensure(Array.isArray(deps)&&deps.length<=maxFields&&distinct(deps));
    fields[index(name)].deps=deps.map(index);
  }
  const readings=Object.entries(values).map(([name,value])=>[index(name),value]);
  const order=ordered(fields),changed=new Set(),frame=Array(fields.length).fill(null);
  for(const [i,value] of readings){
    const f=fields[i];
    const next=known(value)?digest([s.id,f.id,value]):null;
    if(next&&f.value&&next!==f.value)changed.add(i);
    f.stale=next===null;
    f.value=next;
    frame[i]=next??false;
  }
  if(readings.length&&frame.some((v,i)=>v!==frames.at(-1)?.[i])){
    frames.push(frame);
    if(frames.length>maxFrames)frames.shift();
  }

  const relations=[];
  function compare(i,j,declared){
    const r=relation(frames,i,j,declared);
    if(!declared&&!r.hits)return;
    // A correlation may recommend a fresh observation in either direction.
    // It never becomes a declared dependency or a reason to reuse a value.
    if(!declared&&r.state==="supported"){
      if(changed.has(i)&&!frame[j])fields[j].stale=true;
      if(changed.has(j)&&!frame[i])fields[i].stale=true;
    }
    if(names[i]&&names[j])relations.push({from:names[i],to:names[j],...r});
  }
  for(const [i,f] of fields.entries()){
    for(const dep of f.deps)compare(dep,i,true);
    for(let j=0;j<i;j++)if(!f.deps.includes(j)&&!fields[j].deps.includes(i))compare(j,i,false);
  }
  for(const i of order){
    const f=fields[i];
    if(f.deps.some(d=>fields[d].stale||changed.has(d)&&!frame[i]))f.stale=true;
  }
  relations.sort((a,b)=>Number(b.kind==="declared")-Number(a.kind==="declared")||b.hits-a.hits);
  return {changed:Array.from(changed,i=>names[i]),refresh:names.filter((_,i)=>fields[i].stale),
    relations:relations.slice(0,maxFields)};
}

// Keys identify the complete expression, including its immutable input
// references. Every non-computation resets the set of available results.
function describe(steps){
  ensure(Array.isArray(steps)&&steps.length<=maxSteps);
  const first=new Map(),copies=[];
  const shape=steps.map(({op,key,pure},index)=>{
    ensure(typeof op==="string"&&op.length);
    const eligible=pure===true&&pureOps.has(op)&&hash(key);
    if(!eligible)first.clear();
    else{
      const id=op+"/"+key;
      if(first.has(id))copies.push({index,from:first.get(id)});
      else first.set(id,index);
    }
    return [op,key??null,eligible];
  });
  return {id:digest(shape),copies,shape};
}

function train(s,trace){
  const {id,shape,copies}=describe(trace);
  if(!copies.length){s.runs=null;return}
  const row=trace.map(({result},i)=>shape[i][2]&&known(result)?digest([s.id,shape[i],result]):null);
  if(trace.some((step,i)=>step.reused||shape[i][2]&&!row[i])){s.runs=null;return}
  const rows=s.runs?.id===id?s.runs.rows:[];
  s.runs={id,rows:[...rows,row].slice(-maxRuns),skips:0};
}

export function createInsight(snapshot=null){
  let scopes=restore(snapshot);
  // Only names supplied by this process can appear in a response. These maps
  // never enter a snapshot. Re-supplying the schema resolves aliases on reopen.
  const aliases=new Map();
  function observe(scope,{values={},dependsOn={},trace,success=true,reset=false}){
    const id=scopeId(scope);
    const s=structuredClone(scopes.find(v=>v.id===id)??{id,fields:[],frames:[],runs:null});
    const names=(aliases.get(id)??[]).slice();
    const report=success===true?learn(s,names,values,dependsOn):{changed:[],refresh:[],relations:[]};
    // Review may still supply fresh partial observations. Retain their
    // missing-field warnings, but require two new complete runs for reuse.
    if(success!==true||reset)s.runs=null;
    else if(trace!==undefined)train(s,trace);
    scopes=[s,...scopes.filter(v=>v.id!==id)];
    if(scopes.length>maxScopes)aliases.delete(scopes.pop().id);
    aliases.set(id,names);
    return report;
  }
  function plan(scope,steps){
    const id=scopeId(scope),runs=scopes.find(s=>s.id===id)?.runs;
    const current=describe(steps);
    if(!runs||runs.id!==current.id)return {reuse:[],checked:0};
    const checked=runs.rows.length;
    if(checked<2||runs.skips>=recheck-1)return {reuse:[],checked};
    // Replay substitutions on every retained complete trace. If a single
    // output differed, keep computing the entire affected group independently.
    const failed=new Set();
    for(const row of runs.rows){
      if(row.length!==steps.length)return {reuse:[],checked:0};
      for(const {index,from} of current.copies)if(!row[from]||row[index]!==row[from])failed.add(from);
    }
    const reuse=current.copies.filter(c=>!failed.has(c.from));
    if(reuse.length)runs.skips++;
    return {reuse,checked};
  }
  return {observe,plan,snapshot:()=>({schema:1,scopes:structuredClone(scopes)})};
}
