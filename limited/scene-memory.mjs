// Bind caller-defined aliases to a verified layout. The persisted catalogue
// contains no scene IDs, OCR text, readings, images or instructions for input.
import {createHash} from "node:crypto";

const maxViews=16,maxBindings=48,ttl=30*86400000;
const kinds=new Set(["panel","field","button","tab","resource","text","stat"]);
const directions=["left","right","above","below","inside"];
const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
const hash=v=>typeof v==="string"&&/^[a-f0-9]{64}$/.test(v);
const slug=v=>typeof v==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(v)&&
  v!=="constructor"&&v!=="prototype";
const objectId=v=>typeof v==="string"&&/^[a-z][a-f0-9]{12,24}$/.test(v);
const natural=n=>Number.isSafeInteger(n)&&n>=0;
const unique=list=>new Set(list).size===list.length;
const record=v=>v!==null&&typeof v==="object"&&!Array.isArray(v);
const shape=(v,keys)=>record(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const assert=(ok,why="Invalid scene memory")=>{if(!ok)throw Error(why)};
const box=({x,y,width,height})=>({x,y,width,height});
const coords=r=>[r.x,r.y,r.width,r.height];
const inside=(r,b)=>record(r)&&coords(r).every(natural)&&r.width>0&&r.height>0&&
  r.x>=b.x&&r.y>=b.y&&r.x+r.width<=b.x+b.width&&r.y+r.height<=b.y+b.height;
const same=(a,b)=>a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;
const empty=state=>({state,bindings:[],missing:[]});

function scopeKey(game,{scope,patch,width,height,language,scheme},name,region){
  assert(slug(name)&&typeof scope==="string"&&scope&&typeof patch==="string"&&patch&&
    ["ru-RU","en-US"].includes(language)&&slug(scheme)&&/^(keyboard-mouse|gamepad)(\.[a-z0-9_-]+)*$/.test(scheme)&&
    natural(width)&&natural(height)&&width<=32768&&height<=32768&&width*height<=33554432&&
    inside(region,{x:0,y:0,width,height}),"Invalid scene scope");
  // The host folds the process identity into patch if no build marker exists.
  return digest([game,patch,width,height,language,scheme,...coords(region)]);
}

function validateViews(data){
  assert(shape(data,["schema","views"])&&data.schema===1&&Array.isArray(data.views)&&data.views.length<=maxViews);
  for(const view of data.views){
    assert(shape(view,["scope","name","at","entries"])&&hash(view.scope)&&slug(view.name)&&natural(view.at)&&
      Array.isArray(view.entries)&&view.entries.length>0&&view.entries.length<=maxBindings);
    const aliases=view.entries.map(e=>e.alias);
    assert(unique(aliases)&&unique(view.entries.map(e=>e.fingerprint)));
    for(const entry of view.entries){
      assert(shape(entry,["alias","kind","fingerprint","rect","near"])&&slug(entry.alias)&&
        kinds.has(entry.kind)&&hash(entry.fingerprint)&&shape(entry.rect,["x","y","width","height"])&&
        inside(entry.rect,{x:0,y:0,width:32768,height:32768})&&record(entry.near)&&
        Object.entries(entry.near).every(([d,a])=>directions.includes(d)&&aliases.includes(a)&&a!==entry.alias));
    }
  }
  assert(unique(data.views.map(view=>view.scope+"/"+view.name)));
}

// Index only observations in the current crop. Even a single exact-position
// candidate is ambiguous if its label occurs on two controls of the same kind.
function index(game,objects,region){
  assert(Array.isArray(objects)&&objects.length<=256,"Invalid scene objects");
  const byId=new Map(),byLabel=new Map();
  for(const o of objects){
    assert(objectId(o.id)&&!byId.has(o.id)&&kinds.has(o.kind)&&inside(o,region)&&
      typeof o.label==="string"&&o.label.length<=160&&o.label.trim()&&!/\p{C}/u.test(o.label)&&
      (o.ambiguous===undefined||typeof o.ambiguous==="boolean"),"Invalid scene object");
    const text=o.label.normalize("NFKC").trim().replace(/\s+/gu," ").toLowerCase();
    const fingerprint=digest([game,o.kind,text]);
    byId.set(o.id,{o,fingerprint});
    byLabel.set(fingerprint,o.ambiguous||byLabel.has(fingerprint)?null:o);
  }
  for(const {o} of byId.values())if(o.near!==undefined){
    assert(record(o.near)&&Object.entries(o.near).every(([d,id])=>
      directions.includes(d)&&byId.has(id)&&id!==o.id),"Invalid scene relationship");
  }
  return {byId,byLabel};
}

// Only edges between named objects survive the frame. Unrelated text can change.
function links(o,aliases){
  const near={};
  for(const d of directions){
    const alias=aliases.get(o.near?.[d]);
    if(alias)near[d]=alias;
  }
  return near;
}

export function sceneMemory({game,store,clock=Date.now}){
  assert(hash(game)&&store&&typeof clock==="function","Scene memory unavailable");
  // One subject per game leaves the existing snapshot quota and cleanup intact.
  const subject=digest(["scene-v1",game]).slice(0,24);
  function open(){
    const {revision,data}=store.load(subject),now=clock();
    assert(natural(revision)&&natural(now)&&(revision?data!==null:data===null));
    if(data===null)return {revision,now,views:[]};
    validateViews(data);
    return {revision,now,views:data.views.filter(v=>v.at<=now&&now-v.at<ttl)};
  }
  function learn({live,name,region,objects,bindings,check}){
    check();
    const scope=scopeKey(game,live,name,region);
    const {byId,byLabel}=index(game,objects,region);
    assert(Array.isArray(bindings)&&bindings.length>0&&bindings.length<=maxBindings&&
      bindings.every(b=>shape(b,["alias","id"])&&slug(b.alias)&&byId.has(b.id))&&
      unique(bindings.map(b=>b.alias))&&unique(bindings.map(b=>b.id)),"Invalid scene bindings");
    const aliases=new Map(bindings.map(b=>[b.id,b.alias]));
    const entries=bindings.map(({alias,id})=>{
      const {o,fingerprint}=byId.get(id);
      assert(byLabel.get(fingerprint)===o,"Ambiguous scene binding");
      return {alias,kind:o.kind,fingerprint,rect:box(o),near:links(o,aliases)};
    });
    const {revision,views,now}=open();
    const next=[{scope,name,at:now,entries},...views.filter(v=>v.scope!==scope||v.name!==name)].slice(0,maxViews);
    check();
    const saved=store.commit(subject,revision,{schema:1,views:next});
    assert(saved.ok,"Scene memory changed or unavailable. Observe again.");
    return {state:"learned",bindings:bindings.map(({id,alias})=>({alias,id})),missing:[]};
  }
  // Pixels do not identify a lesson. Another connection can replace or
  // forget it, and individual views can expire between identical samples.
  function lookup({live,name,region,check}){
    check();
    const scope=scopeKey(game,live,name,region);
    let view;
    try{view=open().views.find(v=>v.scope===scope&&v.name===name)}
    catch{check();return {match:()=>empty("stale")}}
    check();
    if(!view)return {key:"unknown",match:()=>empty("unknown")};
    return {key:digest(view),match:objects=>match(view,objects,region,check)};
  }
  function match(view,objects,region,check){
    const stale=()=>({...empty("stale"),missing:view.entries.map(e=>e.alias)});
    let current;
    try{current=index(game,objects,region)}catch{return stale()}
    const aliases=new Map();
    for(const e of view.entries){
      const o=current.byLabel.get(e.fingerprint);
      if(!o||o.kind!==e.kind||!same(o,e.rect))return stale();
      aliases.set(o.id,e.alias);
    }
    for(const e of view.entries){
      const near=links(current.byLabel.get(e.fingerprint),aliases);
      if(directions.some(d=>near[d]!==e.near[d]))return stale();
    }
    check();
    return {state:"matched",bindings:Array.from(aliases,([id,alias])=>({alias,id})),missing:[]};
  }
  return {learn,lookup,recall:args=>lookup(args).match(args.objects)};
}
