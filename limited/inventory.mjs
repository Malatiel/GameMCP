// A snapshot can suggest categories. Only an explicit, reviewed plan on the
// current connection can issue transfers. All input uses the host handlers.
import {createHash,randomBytes} from "node:crypto";
import {cellRegion,scanGrid} from "./inventory-scan.mjs";

const hash=b=>createHash("sha256").update(b).digest("hex");
const token=()=>randomBytes(12).toString("hex");
const fresh=(at,now)=>Number.isSafeInteger(at)&&at<=now&&now-at<30*86400000;
const slug=s=>typeof s==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(s)&&
  !["constructor","prototype","__proto__"].includes(s);
const ensure=(ok,why)=>{if(!ok)throw Error(why)};
const flat=s=>s.toLowerCase().replace(/[\s.,:]/gu,"").replaceAll("ё","е");
const identity=({patch,width,height,scheme,language})=>hash(JSON.stringify([patch,width,height,scheme,language]));
const area=({grid:g})=>({x:g.x,y:g.y,width:Math.round(g.pitch*g.columns),height:Math.round(g.pitch*g.rows)});
const within=(b,x,y)=>x>=b.x&&x<b.x+b.width&&y>=b.y&&y<b.y+b.height;
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const group=(entries,key)=>Object.fromEntries([...new Set(entries.map(key))].map(k=>[k,entries.filter(r=>key(r)===k).map(r=>r.id)]));
const unique=list=>new Set(list).size===list.length;
const catalogLimit=256;
export function inventorySchema(z,crop,input,gestures){
  const name=z.string().refine(slug),short=z.number().int().min(0).max(32767);
  const number=z.number().int().min(1).max(256);
  const header=z.object({region:crop,prefix:z.string().trim().min(3).max(50)}).strict();
  const grid=z.object({x:short,y:short,columns:number,rows:number,pitch:z.number().min(18).max(180)}).strict();
  const layout=z.object({name,binding:z.object({context:name,action:name}).strict(),
    grid,heads:z.tuple([header,header]),tab:crop,controls:crop,destination:crop}).strict();
  const marker=z.object({id:name,x:short,y:short}).strict();
  const routes=z.array(z.object({category:name,tab:name}).strict()).max(64);
  const digest=z.string().regex(/^[a-f0-9]{64}$/);
  const tab=marker.extend({strip:digest});
  const sample=z.object({hash:z.string().regex(/^[a-f0-9]{24}$/),icon:z.string().regex(/^[a-f0-9]{24}$/),
    category:name,at:z.number().int().nonnegative()}).strict();
  const stored=z.object({schema:z.literal(1),scope:digest,layout,at:z.number().int().nonnegative(),
    controls:digest,tabs:z.array(tab).max(16),items:z.array(sample).max(catalogLimit),
    routes:routes.optional(),emptyHash:z.string().regex(/^[a-f0-9]{24}$/).optional()}).strict();
  const batch=z.array(number).min(1).max(256);
  const request=z.object({mode:z.enum(input?["inspect","survey","plan","run"]:["inspect","plan"]),
    layout:layout.optional(),name:name.optional(),empty:number.optional(),preview:z.boolean().optional(),
    ticket:z.string().regex(/^[a-f0-9]{24}$/).optional(),
    scheme:z.string().regex(/^(keyboard-mouse|gamepad)(?:\.[a-z0-9_-]+)*$/).max(40).optional(),
    language:z.enum(["ru-RU","en-US"]).optional(),
    tabs:z.array(marker).min(1).max(16).optional(),
    labels:z.array(z.object({category:name,cells:batch}).strict()).max(64).optional(),
    keep:z.array(name).max(64).optional(),skip:batch.optional(),
    footprints:z.array(z.object({cell:number,width:number,height:number}).strict()).max(64).optional(),
    routes:routes.optional(),
    gesture:(gestures?z.enum(gestures):name).optional()
  }).strict();
  return {request,stored};
}

function validate(layout,live,tabs=[]){
  const {grid,heads,tab,controls,destination}=layout;
  ensure(grid.columns*grid.rows<=256&&area(layout).width*area(layout).height<=2097152,"Grid too large");
  const boxes=[area(layout),tab,controls,destination,...heads.map(h=>h.region)];
  ensure(boxes.every((b,i)=>b.x+b.width<=live.width&&b.y+b.height<=live.height&&
    b.width*b.height<=4194304&&boxes.slice(i+1).every(other=>!overlap(b,other))),"Invalid or overlapping inventory regions");
  ensure(tab.width*tab.height<=65536&&heads.every(h=>h.region.width*h.region.height<=131072)&&
    controls.width*controls.height<=131072,"Marker too large");
  ensure(tabs.every(t=>within(tab,t.x,t.y))&&unique(tabs.map(t=>t.id))&&
    unique(tabs.map(t=>t.x+","+t.y)),"Duplicate or misplaced tab");
}
function emptyCell(layout,empty){
  const g=layout.grid;
  return empty?{col:(empty-1)%g.columns+1,row:Math.floor((empty-1)/g.columns)+1}:null;
}

// The client selects a category and tab policy for this task. A centre-only
// match is deliberately absent from the trusted list of exact item matches.
export function planCells(cells,{labels=[],routes=[],keep=[],skip=[],footprints=[]},tabs){
  const byId=new Map(cells.filter(c=>c.occupied).map(c=>[c.id,c]));
  const assigned=new Map(),route=new Map(routes.map(r=>[r.category,r.tab]));
  const kept=new Set(keep),hidden=new Set(skip),lessons=new Map();
  ensure(unique(skip)&&skip.every(n=>byId.has(n))&&unique(keep)&&route.size===routes.length&&
    routes.every(r=>!kept.has(r.category)&&tabs.some(t=>t.id===r.tab)),"Invalid keep list or unknown tab");
  for(const {category,cells:indices} of labels)for(const id of indices){
    const c=byId.get(id);
    ensure(c&&!assigned.has(id)&&!hidden.has(id)&&(!c.category||!kept.has(c.category)||kept.has(category)),
      "Invalid, duplicate or protected cell");
    ensure(!lessons.has(c.hash)||lessons.get(c.hash).category===category,"Conflicting category for identical cells");
    assigned.set(id,category);
    lessons.set(c.hash,{hash:c.hash,icon:c.icon,category});
  }
  // Only an explicitly marked top-left cell can cover other slots. Never
  // infer a footprint from neighbouring pixels or allow it to cover a keep.
  const covered=new Set(),parts=new Map();
  for(const {cell,width,height} of footprints){
    const top=byId.get(cell);
    ensure(top&&width*height<=cells.length&&!parts.has(cell)&&!hidden.has(cell),"Invalid footprint");
    const slots=[];
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const part=cells.find(c=>c.col===top.col+x&&c.row===top.row+y);
      ensure(part&&!covered.has(part.id)&&!hidden.has(part.id)&&!kept.has(part.category)&&
        (part===top||!assigned.has(part.id)),"Overlapping or protected footprint");
      slots.push(part.id);
      covered.add(part.id);
    }
    parts.set(cell,slots);
  }
  const moves=[],review=[],held=[];
  for(const c of byId.values()){
    if(covered.has(c.id)&&!parts.has(c.id))continue;
    const category=assigned.get(c.id)??c.category;
    if(hidden.has(c.id)||kept.has(category)){held.push(c.id);continue}
    const tab=route.get(category);
    if(!tab){review.push(c.id);continue}
    moves.push({id:c.id,tab,category,...(parts.has(c.id)?{slots:parts.get(c.id)}:{})});
  }
  const ordered=tabs.flatMap(t=>moves.filter(m=>m.tab===t.id));
  return {moves:ordered,review,held,lessons:[...lessons.values()]};
}

export function inventorySession({game,store,stored,clock=Date.now}){
  const subject=hash("inventory-v1/"+game).slice(0,24);
  let snapshot,plan;
  function load(live,name){
    const {revision,data}=store.load(subject);
    if(!data)return {revision,views:[]};
    ensure(data.schema===1&&Array.isArray(data.views)&&data.views.length<=8,"Invalid inventory catalogue");
    const views=data.views.map(v=>stored.parse(v)).filter(v=>fresh(v.at,clock()));
    const cache=views.find(v=>v.scope===identity(live)&&(!name||name===v.layout.name));
    if(!cache)return {revision,views};
    validate(cache.layout,live,cache.tabs);
    ensure(unique(cache.tabs.map(t=>t.strip))&&unique(cache.items.map(i=>i.hash)),"Ambiguous catalogue");
    return {revision,cache,views};
  }
  function brief(live){
    const {cache}=load(live);
    if(!cache)return;
    return {name:cache.layout.name,grid:cache.layout.grid,tabs:cache.tabs.map(t=>t.id),
      items:cache.items.filter(i=>fresh(i.at,clock())).length};
  }
  function save(s,io){
    io.check();
    const views=[stored.parse(s.cache),...s.views.filter(v=>v.scope!==s.cache.scope||v.layout.name!==s.cache.layout.name)].slice(0,8);
    const res=store.commit(subject,s.revision,{schema:1,views});
    ensure(res.ok,"Catalogue changed or unavailable. Inspect again.");
    s.revision=res.revision;
  }
  async function capture(io,layout,checkText,reuse){
    const frame=reuse??await io.frame();
    ensure(frame.width===io.live.width&&frame.height===io.live.height,"Frame dimensions changed");
    const clip=box=>io.clip(frame,box);
    if(checkText)for(const h of layout.heads){
      const lines=await io.labels(await clip(h.region));
      ensure(lines.filter(s=>flat(s).startsWith(flat(h.prefix))).length===1,"Panel heading not confirmed");
    }
    const [bar,control]=await Promise.all([clip(layout.tab),clip(layout.controls)]);
    io.check();
    return {frame,strip:hash(bar),controls:hash(control),bar};
  }
  async function checkGrid(s,io,checkText=true){
    const now=await capture(io,s.cache.layout,checkText);
    ensure(now.strip===s.strip&&now.controls===s.cache.controls,"Tab strip or controls changed");
    const cells=await scanGrid(now.frame,s.grid);
    ensure(cells.every((c,i)=>c.hash===s.cells[i].hash),"Inventory changed. Inspect again.");
    return now;
  }
  async function select(s,io,tab){
    const {layout}=s.cache;
    if(tab.strip===s.strip)return;
    await checkGrid(s,io);
    const marker=await io.call("game_view",{region:layout.tab});
    ensure(marker.hash===s.strip,"Tab strip changed");
    await io.call("game_input",{input:{action:"mouse-left",x:tab.x,y:tab.y}});
    await io.wait(290);
    const park=layout.heads[0].region;
    await io.call("game_view",{region:park});
    await io.call("game_input",{input:{action:"hover",x:park.x+Math.floor(park.width/2),y:park.y+Math.floor(park.height/2)}});
    await io.wait(170);
    const frame=await capture(io,layout,true);
    ensure(frame.controls===s.cache.controls&&(!tab.strip||frame.strip===tab.strip),"Selected tab unconfirmed");
    s.strip=frame.strip;
    await checkGrid(s,io,false);
    return frame.bar;
  }
  async function inspect(arg,io){
    ensure(!arg.name||!arg.layout||arg.name===arg.layout.name,"Conflicting layout selection");
    const live=io.live,{revision,cache,views}=load(live,arg.name??arg.layout?.name);
    const layout=arg.layout??cache?.layout;
    if(!layout)return {state:"review",reason:"layout_required"};
    validate(layout,live);
    const first=await capture(io,layout,true);
    const same=cache&&JSON.stringify(layout)===JSON.stringify(cache.layout)&&cache.controls===first.controls;
    const known=same?cache.items.filter(i=>fresh(i.at,clock())):[];
    const byHash=new Map(known.map(i=>[i.hash,i.category]));
    const icons=new Map();
    for(const i of known)icons.set(i.icon,!icons.has(i.icon)||icons.get(i.icon)===i.category?i.category:null);
    const grid={...layout.grid,empty:emptyCell(layout,arg.empty)};
    let scanned=await scanGrid(first.frame,grid);
    if(!grid.empty&&same&&cache.emptyHash){
      const match=scanned.find(c=>c.hash===cache.emptyHash);
      if(match){
        grid.empty={col:match.col,row:match.row};
        scanned=await scanGrid(first.frame,grid);
      }
    }
    const cells=scanned.map((c,i)=>({...c,id:i+1,
      category:byHash.get(c.hash),hint:icons.get(c.icon)}));
    const occupied=cells.filter(c=>c.occupied);
    const cached=same?cache.tabs:[];
    const tabs=cached.some(t=>t.strip===first.strip)?cached:[];
    const ticket=token();
    const data={schema:1,scope:identity(live),layout,at:same?cache.at:clock(),controls:first.controls,tabs,items:known};
    if(tabs.length&&cache?.routes)data.routes=cache.routes;
    if(grid.empty)data.emptyHash=cells.find(c=>c.row===grid.empty.row&&c.col===grid.empty.col).hash;
    snapshot={ticket,cache:data,views,revision,cells,grid,strip:first.strip,scope:live.scope,at:clock()};
    const unknown=occupied.filter(c=>!c.category);
    return {state:"observed",name:layout.name,ticket,empty:grid.empty,occupied:occupied.length,known:group(occupied.filter(c=>c.category),c=>c.category),
      review:unknown.map(c=>c.id),suggestions:group(unknown.filter(c=>c.hint),c=>c.hint),
      routeHints:data.routes,
      tabs:tabs.map(t=>t.id),active:tabs.find(t=>t.strip===first.strip)?.id,
      ...(arg.preview?{images:[await io.clip(first.frame,area(layout)),first.bar]}:{})};
  }
  async function request(arg,io){
    const fields={inspect:["layout","name","empty","preview"],survey:["ticket","tabs"],
      plan:["ticket","labels","routes","keep","skip","footprints"],run:["ticket","gesture"]};
    const {mode}=arg;
    ensure(Object.hasOwn(fields,mode)&&Object.keys(arg).every(k=>["mode","language","scheme",...fields[mode]].includes(k)),
      "Invalid inventory arguments");
    if(mode!=="run")plan=undefined;
    if(mode==="inspect"){snapshot=undefined;return inspect(arg,io)}
    const s=snapshot;
    ensure(s&&s.scope===io.live.scope&&s.cache.scope===identity(io.live)&&
      clock()>=s.at&&clock()-s.at<180000,"Inspect the inventory again");
    const {layout}=s.cache;
    if(mode!=="plan")ensure(io.input&&/^keyboard-mouse(?:\.|$)/.test(io.live.scheme),"Keyboard and mouse input required");
    if(mode!=="run")ensure(arg.ticket===s.ticket,"Observation ticket mismatch");
    ensure(store.load(subject).revision===s.revision,"Catalogue changed. Inspect again.");
    if(mode==="survey"){
      ensure(arg.tabs?.length,"Supply visible tab positions");
      validate(layout,io.live,arg.tabs);
      const tabs=[],images=[];
      snapshot=undefined;
      for(const tab of arg.tabs){
        const bar=await select(s,io,tab);
        ensure(!tabs.some(t=>t.strip===s.strip),"Tab selection ambiguous");
        tabs.push({...tab,strip:s.strip});
        images.push(bar);
      }
      s.cache.tabs=tabs;
      delete s.cache.routes;
      s.cache.at=clock();
      s.ticket=token();
      snapshot=s;
      return {state:"surveyed",ticket:s.ticket,tabs:tabs.map(t=>t.id),images};
    }
    if(mode==="plan"){
      await checkGrid(s,io);
      const {moves,review,held,lessons}=planCells(s.cells,arg,s.cache.tabs);
      if(arg.routes?.length){
        const routes=new Map((s.cache.routes??[]).map(r=>[r.category,r]));
        for(const r of arg.routes)routes.set(r.category,r);
        s.cache.routes=[...routes.values()].slice(-64);
      }
      if(lessons.length||s.cache.tabs.length){
        const additions=lessons.map(i=>({...i,at:clock()}));
        s.cache.items=[...additions,...s.cache.items.filter(i=>!lessons.some(j=>j.hash===i.hash))].slice(0,catalogLimit);
        save(s,io);
      }
      const summary={groups:group(moves,m=>m.tab),held,review,learned:lessons.length,
        ...(arg.footprints?.length?{footprints:arg.footprints}:{})};
      if(review.length||!moves.length||!s.grid.empty)
        return {...summary,state:review.length?"review":!moves.length?"empty":"need_empty"};
      ensure(moves.length<=64,"Limit one plan to 64 occupied cells");
      plan={moves,at:clock(),ticket:token()};
      return {...summary,state:"planned",ticket:plan.ticket};
    }
    const selected=plan;
    plan=snapshot=undefined;
    ensure(selected&&selected.ticket===arg.ticket&&clock()>=selected.at&&clock()-selected.at<60000,"Plan expired or already used");
    const done=[],started=clock(),timings=[];
    const report=()=>({done,items:done.length,elapsedMs:clock()-started,transferMs:timings.reduce((n,t)=>n+t,0)});
    const scope={scheme:io.live.scheme,action:layout.binding.action,
      context:"ui."+hash(JSON.stringify([s.cache.scope,layout,s.cache.controls])).slice(0,28)};
    let current,attempt=false;
    try{
      let bound=await io.call("game_shortcut",{mode:"lookup",...scope});
      ensure(bound.state==="confirmed"||arg.gesture,"Confirm the displayed shortcut first");
      ensure(!arg.gesture||!bound.gesture||arg.gesture===bound.gesture,"Shortcut conflict");
      const empty=cellRegion(s.grid,s.grid.empty.col,s.grid.empty.row);
      await checkGrid(s,io);
      for(const m of selected.moves){
        current=m.id;
        io.check();
        const tab=s.cache.tabs.find(t=>t.id===m.tab);
        await select(s,io,tab);
        const c=s.cells[m.id-1],before=clock();
        const proof={empty,heads:layout.heads,destination:layout.destination,controls:layout.controls,controlsHash:s.cache.controls,
          tab:layout.tab,tabHash:tab.strip,language:io.live.language};
        const now=await checkGrid(s,io,false);
        const png=await io.clip(now.frame,c.region);
        if(io.observe)io.observe(c.region,png);
        else{
          const source=await io.call("game_view",{region:c.region});
          ensure(source.hash===hash(png),"Source changed");
        }
        attempt=true;
        const out=await io.call("game_shortcut",{mode:"transfer",...scope,proof,
          ...(bound.state==="confirmed"?{}:{gesture:arg.gesture})});
        ensure(out.ok,out.reason??"Transfer unconfirmed");
        bound=out.binding;
        done.push(m.id);
        timings.push(clock()-before);
        attempt=false;
        const after=await capture(io,layout,false,io.after?.());
        ensure(after.strip===s.strip&&after.controls===s.cache.controls,"Destination changed");
        const cells=await scanGrid(after.frame,s.grid);
        const slots=m.slots??[m.id];
        ensure(cells.every((v,i)=>slots.includes(i+1)?!v.occupied:s.cells[i].hash===v.hash),
          "Unexpected inventory change");
        for(const slot of slots)s.cells[slot-1]=cells[slot-1];
      }
      return {state:"complete",...report()};
    }catch(error){
      return {state:"stopped",...report(),cell:current,uncertain:attempt,reason:String(error.message).slice(0,140)};
    }
  }
  return {request,brief};
}
