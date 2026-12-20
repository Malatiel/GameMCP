// Successful paths are data. Never retain UI text, coordinates of clicks,
// search values or item prices. A caller must supply the original plan digest.
import {createHash} from "node:crypto";

const key=x=>createHash("sha256").update(JSON.stringify(x)).digest("hex").slice(0,24);
const token=s=>typeof s==="string"&&/^[a-f0-9]{24}$/.test(s);
const slug=s=>typeof s==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(s);
const area=r=>[r.x,r.y,r.width,r.height];
const box=([x,y,width,height])=>({x,y,width,height});
const safeBox=b=>Array.isArray(b)&&b.length===4&&b.every((v,i)=>Number.isInteger(v)&&v>=(i<2?0:1)&&v<32768);
const filters=l=>Array.isArray(l)&&l.length>=1&&l.length<=2&&new Set(l).size===l.length&&
  l.every(n=>n==="rings"||n==="staves"||(n==="visible"&&l.length===1));
const digest=({id,list,edge})=>key(edge?[id,list,edge]:[id,list]);
const valid=r=>r&&token(r.id)&&token(r.proof)&&Number.isSafeInteger(r.at)&&r.at>0&&
  (r.edge===undefined||r.type==="navigate"&&slug(r.edge?.name)&&token(r.edge.from)&&
    token(r.edge.to)&&r.edge.from!==r.edge.to)&&
  (r.type==="batch"?filters(r.list):r.type==="navigate"&&Array.isArray(r.list)&&r.list.length>0&&r.list.length<=8&&
    r.list.every(s=>s&&safeBox(s.area)&&safeBox(s.watch)&&token(s.target)&&token(s.expected)&&slug(s.action)&&
      (s.anchor===undefined||token(s.anchor))));
const ttl=30*86400000;

// Dijkstra over the bounded route cache. A leg costs as many clicks as its
// verified steps. Prefer fewer round trips on ties, then stable alias order.
// The returned plan never authorizes or sends any input.
function shortest(edges,from,to){
  if(!edges.some(r=>r.edge.from===from||r.edge.to===from))return {state:"unknown"};
  const queue=[{node:from,cost:0,path:[]}],done=new Set();
  while(queue.length){
    queue.sort((a,b)=>a.cost-b.cost||a.path.length-b.path.length);
    const {node,cost,path}=queue.shift();
    if(node===to)return {state:"known",cost,path};
    if(done.has(node))continue;
    done.add(node);
    for(const {edge,proof,list} of edges){
      if(edge.from!==node||done.has(edge.to))continue;
      const leg={name:edge.name,proof,actions:list.map(s=>s.action)};
      queue.push({node:edge.to,cost:cost+list.length,path:[...path,leg]});
    }
  }
  return {state:"unknown"};
}

// A portable plan uses relative search regions, never scaled click points.
// The new window must supply a unique live target and an optional context label.
function fit([x,y,w,h],fromW,fromH,toW,toH){
  if(![fromW,fromH,toW,toH].every(n=>Number.isSafeInteger(n)&&n>0)||
     !safeBox([x,y,w,h])||x+w>fromW||y+h>fromH)throw Error("Invalid route region");
  const a=Math.round(x*toW/fromW),b=Math.round(y*toH/fromH);
  const next=[a,b,Math.round((x+w)*toW/fromW)-a,Math.round((y+h)*toH/fromH)-b];
  if(!safeBox(next))throw Error("Route region too small");
  return next;
}

export function planRoute(args,io){
  const {route,language="ru-RU"}=args;
  const path=args.mode==="path",inspect=path||args.mode==="plan",mode=inspect?"navigate":args.mode;
  const {profiles,patch,width,height}=io;
  if(inspect&&(!route||route.extend||args.steps||args.filters||args.filter||args.build||args.pages||args.currency))
    throw Error("Expected route lookup only");
  if(path&&(route.proof!==undefined||route.name!==undefined))throw Error("Expected path endpoints only");
  if(mode==="navigate"&&args.steps)args={...args,steps:args.steps.map(s=>{
    const region=s.region??{x:0,y:0,width,height};
    if(!safeBox(area(region)))throw Error("Missing viewport");
    return {...s,region};
  })};
  if(!route)return {args};
  if(!profiles||!patch||(!path&&!slug(route.name))||!slug(route.scheme)||!["navigate","batch"].includes(mode))
    throw Error("Invalid route scope");
  const portable=route.adaptive===true;
  if(mode!=="navigate"&&(portable||route.extend))throw Error("Adaptive mode requires navigation");
  const scope=portable?["relative",1]:[width,height];
  const namespace=[profiles.game,patch,...scope,route.scheme,language,mode];
  const routeId=name=>key([...namespace,name]);
  const screen=name=>key([...namespace,"screen",name]);
  const linked=route.from!==undefined||route.to!==undefined;
  if((path||linked)&&(mode!=="navigate"||!slug(route.from)||!slug(route.to)||(!path&&route.from===route.to)))
    throw Error("Expected two navigation screen aliases");
  const pack=r=>portable?fit(area(r),width,height,10000,10000):area(r);
  const unpack=a=>box(portable?fit(a,10000,10000,width,height):a);
  function read(){
    const snap=profiles.read();
    const data=snap.data??{schema:1,screens:[]},rows=data.routes??[];
    if(snap.warning||data.schema!==1||!Array.isArray(data.screens)||!Array.isArray(rows)||
       rows.length>24||!rows.every(valid)||new Set(rows.map(r=>r.id)).size!==rows.length)
      throw Error("Route profile unavailable");
    return {snap,data,rows:rows.filter(r=>r.at<=Date.now()&&Date.now()-r.at<ttl)};
  }
  const {rows}=read();
  if(path){
    const edges=rows.filter(r=>r.edge&&r.id===routeId(r.edge.name)).filter(r=>{
      if(digest(r)!==r.proof)throw Error("Invalid navigation edge");
      // Exclude relative regions that have become too small at this size.
      try {for(const s of r.list){unpack(s.area);unpack(s.watch)}return true}
      catch{return false}
    }).sort((a,b)=>a.edge.name.localeCompare(b.edge.name,"en"));
    return {inspection:shortest(edges,screen(route.from),screen(route.to))};
  }
  const id=routeId(route.name);
  const prior=rows.find(r=>r.id===id);
  if(prior&&(prior.type!==mode||digest(prior)!==prior.proof||prior.edge&&prior.edge.name!==route.name))
    throw Error("Supply a fresh plan for this game, version and scheme");
  // Only short, caller-assigned route/action aliases are exposed. Screen
  // identities are hashed in the game, build, input and layout namespace.
  let edge=linked?{name:route.name,from:screen(route.from),to:screen(route.to)}:undefined;
  if(edge&&(inspect||route.proof&&!route.extend)&&
     (prior?.edge?.from!==edge.from||prior?.edge?.to!==edge.to))
    throw Error("Route endpoints do not match");
  if(inspect)return {inspection:prior?{state:"known",proof:prior.proof,actions:prior.list.map(s=>s.action),
    ageMs:Date.now()-prior.at}:{state:"unknown"}};
  let list;
  const replay=route.proof!==undefined&&!route.extend;
  if(replay){
    if(args.steps||args.filters||!prior||prior.proof!==route.proof)
      throw Error("Supply a fresh plan for this game, version and scheme");
    edge=prior.edge;
    list=prior.list;
    args=mode==="batch"?{...args,filters:list}:{...args,steps:list.map(s=>({
      region:unpack(s.area),watch:unpack(s.watch),action:s.action,target:s.target,expected:s.expected,anchorHash:s.anchor
    }))};
  }else if(mode==="navigate"){
    if(!Array.isArray(args.steps))throw Error("Missing navigation steps");
    list=args.steps.map(s=>({area:pack(s.region),watch:pack(s.watch??s.region),target:key(s.label),
      expected:key(s.expect),action:s.action,...(s.anchor?{anchor:key(s.anchor)}:{})}));
    if(route.extend){
      if(!prior||prior.proof!==route.proof||prior.list.length+list.length>8)
        throw Error("Missing or stale route prefix");
      if(prior.edge?.from!==edge?.from)throw Error("Expected original source and new destination");
      const end=prior.list.at(-1);
      args={...args,checkpoint:{region:unpack(end.watch),expected:end.expected}};
      list=[...prior.list,...list];
    }
  }else list=args.filters;
  if(edge)args={...args,verifyTransition:true};
  const proof=digest({id,list,edge});
  const row={id,proof,type:mode,list,at:Date.now(),...(edge?{edge}:{})};
  if(!valid(row))throw Error("Invalid route steps");
  return {args,success(){
    io.check?.();
    const {snap,data,rows}=read();
    if(rows.find(r=>r.id===id)?.proof!==prior?.proof)return {state:"conflict"};
    const next=[{...row,at:Date.now()},...rows.filter(r=>r.id!==id)].slice(0,24);
    const saved=profiles.commit(snap.revision,{...data,routes:next});
    return saved.ok?{state:replay?"reused":route.extend?"extended":"learned",proof}:{state:"unavailable"};
  }};
}

export const matchesLabel=(label,digest)=>typeof label==="string"&&key(label)===digest;
export function uniqueLabel(lines,digest){
  const found=lines.filter(row=>matchesLabel(row[2],digest));
  if(found.length!==1)throw Error("Route label missing or ambiguous");
  return found[0][2];
}
