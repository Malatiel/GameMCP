// A snapshot can suggest categories. Only an explicit, reviewed plan on the
// current connection can issue transfers. All input uses the host handlers.
import {createHash,randomBytes} from "node:crypto";
import {channel} from "node:diagnostics_channel";
import {cellRegion,scanGrid,findEmpty,rememberEmpty,emptySignature,templateState,hashRegion,referenceGuard,changedCells} from "./inventory-scan.mjs";
import {sameHighlightedItem} from "./inventory-aim.mjs";
import {aimMemory,pendingTransfers} from "./inventory-recovery.mjs";
import {resolveFootprints} from "./inventory-shapes.mjs";
import {inventoryFocus} from "./inventory-focus.mjs";
import {ruleSchema,taskRules} from "./inventory-rules.mjs";
import {inspectCards} from "./inventory-triage.mjs";
import {lessonSchema} from "./inventory-lessons.mjs";
import {spaceSchema,validateSpace,routeSpace} from "./inventory-space.mjs";
import {startSort,mergeReview,moveKey,orderMoves,sortReport,lesson,confirmedItem} from "./inventory-sort.mjs";

const hash=b=>createHash("sha256").update(b).digest("hex");
const token=()=>randomBytes(12).toString("hex");
const fresh=(at,now)=>Number.isSafeInteger(at)&&at<=now&&now-at<30*86400000;
const slug=s=>typeof s==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(s)&&
  !["constructor","prototype","__proto__"].includes(s);
const ensure=(ok,why)=>{if(!ok)throw Error(why)};
function mismatch(message,code,details={}){
  throw Object.assign(Error(message),{diagnostics:{code,...details}});
}
const flat=s=>s.toLowerCase().replace(/[\s.,:]/gu,"").replaceAll("ё","е");
const identity=({patch,width,height,scheme,language})=>hash(JSON.stringify([patch,width,height,scheme,language]));
const area=({grid:g})=>({x:g.x,y:g.y,width:Math.round(g.pitch*g.columns),height:Math.round(g.pitch*g.rows)});
const within=(b,x,y)=>x>=b.x&&x<b.x+b.width&&y>=b.y&&y<b.y+b.height;
const overlap=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const group=(entries,key)=>Object.fromEntries([...new Set(entries.map(key))].map(k=>[k,entries.filter(r=>key(r)===k).map(r=>r.id)]));
const unique=list=>new Set(list).size===list.length;
const catalogLimit=256;
const replay=channel("gamemcp.replay");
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
    category:name,at:z.number().int().nonnegative(),visual:z.string().regex(/^v1-[A-Za-z0-9_-]{32}$/).optional()}).strict();
  const cellHash=z.string().regex(/^[a-f0-9]{24}$/);
  const stored=z.object({schema:z.literal(1),scope:digest,layout,at:z.number().int().nonnegative(),
    controls:digest,tabs:z.array(tab).max(16),items:z.array(sample).max(catalogLimit),
    routes:routes.optional(),lessons:lessonSchema(z).optional(),emptyHash:cellHash.optional(),
    emptyHashes:z.array(cellHash.nullable()).max(256).optional(),
    emptySignatures:z.array(z.string().regex(/^[A-Za-z0-9+/]{20}$/).nullable()).max(256).optional()
  }).strict().refine(v=>[v.emptyHashes,v.emptySignatures].every(a=>!a||a.length===v.layout.grid.columns*v.layout.grid.rows)&&
    (!v.emptySignatures||v.emptySignatures.every((value,i)=>!value||v.emptyHashes?.[i])));
  const batch=z.array(number).min(1).max(256);
  const request=z.object({mode:z.enum(input?["inspect","survey","triage","plan","run","sort","review","execute"]:["inspect","plan"]),
    layout:layout.optional(),name:name.optional(),empty:number.optional(),preview:z.boolean().optional(),
    compact:z.boolean().optional(),emptyRegion:crop.optional(),confirmEmpty:batch.optional(),
    exceptionsOnly:z.boolean().optional(),useRoutes:z.boolean().optional(),readyOnly:z.boolean().optional(),
    ...(input?{rules:ruleSchema(z).optional(),watch:crop.optional(),cells:batch.optional(),
      space:z.array(spaceSchema(z)).min(1).max(16).optional(),
      resume:cellHash.optional(),maxItems:number.max(64).optional(),detectFootprints:z.boolean().optional(),
      deferUnverified:z.boolean().optional(),reviewTitles:z.boolean().optional(),
      timeoutMs:z.number().int().min(400).max(1200).optional()}:{}),
    ticket:z.string().regex(/^[a-f0-9]{24}$/).optional(),
    scheme:z.string().regex(/^(keyboard-mouse|gamepad)(?:\.[a-z0-9_-]+)*$/).max(40).optional(),
    language:z.enum(["ru-RU","en-US"]).optional(),
    tabs:z.array(marker).min(1).max(16).optional(),
    labels:z.array(z.object({category:name,cells:batch}).strict()).max(64).optional(),
    keep:z.array(name).max(64).optional(),skip:batch.optional(),
    footprints:z.array(z.object({cell:number,width:number,height:number}).strict()).max(64).optional(),
    overrides:z.array(z.object({tab:name,cells:batch}).strict()).max(64).optional(),
    routes:routes.optional(),
    ...(input?{alternates:z.array(header.extend({index:z.union([z.literal(0),z.literal(1)])})).min(1).max(2).optional()}:{}),
    gesture:(gestures?z.enum(gestures):name).optional()
  }).strict();
  return {request,stored};
}

function validate(layout,live,tabs=[],alternates=[],external){
  const {grid,heads,tab,controls,destination}=layout;
  ensure(grid.columns*grid.rows<=256&&area(layout).width*area(layout).height<=2097152,"Grid too large");
  ensure(unique(alternates.map(a=>a.index)),"Duplicate alternate heading");
  const markers=[...heads,...alternates];
  const boxes=[area(layout),tab,controls,destination,...markers.map(h=>h.region)];
  if(external){
    const side=cellRegion(grid,1,1).width;
    ensure(external.width===side&&external.height===side,"Invalid empty reference size");
    boxes.push(external);
  }
  ensure(boxes.every((b,i)=>b.x+b.width<=live.width&&b.y+b.height<=live.height&&
    b.width*b.height<=4194304&&boxes.slice(i+1).every(other=>!overlap(b,other))),"Invalid or overlapping inventory regions");
  ensure(tab.width*tab.height<=65536&&markers.every(h=>h.region.width*h.region.height<=131072)&&
    controls.width*controls.height<=131072,"Marker too large");
  ensure(tabs.every(t=>within(tab,t.x,t.y))&&unique(tabs.map(t=>t.id))&&
    unique(tabs.map(t=>t.x+","+t.y)),"Duplicate or misplaced tab");
}
function emptyCell(layout,empty){
  const g=layout.grid;
  return empty?{col:(empty-1)%g.columns+1,row:Math.floor((empty-1)/g.columns)+1}:null;
}

// Only reviewed vacancies and cells actually cleared by a verified move
// become examples. No frame or spatial colour map is serialised.
function learnEmpty(cache,cells,indices,frame){
  if(!indices.length)return false;
  const hashes=rememberEmpty(cells,indices,cache.emptyHashes);
  const signatures=cache.emptySignatures?.slice()??Array(cells.length).fill(null);
  let changed=false;
  for(const id of indices){
    const c=cells[id-1];
    ensure(c.state==="empty","Unconfirmed empty cell");
    const signature=emptySignature(frame,c.region);
    if(hashes[id-1]!==cache.emptyHashes?.[id-1]||signature!==signatures[id-1])changed=true;
    signatures[id-1]=signature;
  }
  if(changed)Object.assign(cache,{emptyHashes:hashes,emptySignatures:signatures});
  return changed;
}

function sourcesFor(s,policy){
  const {parts,covered}=footprintMap(s.cells,policy.footprints);
  const sources=s.cells.filter(c=>c.occupied&&(!covered.has(c.id)||parts.has(c.id)))
    .map(c=>parts.get(c.id)??[c.id]);
  ensure(policy.skip.every(id=>s.cells[id-1]?.occupied),"Invalid skip list");
  const held=new Set(policy.skip);
  for(const slots of sources)if(slots.some(id=>held.has(id)||policy.keep.includes(s.cells[id-1].category)))
    for(const id of slots)held.add(id);
  return {parts,covered,sources,held};
}

async function previews(arg,io,frame,layout,cells,ids,bar){
  if(!arg.preview)return {};
  if(!arg.exceptionsOnly)return {images:[await io.clip(frame,area(layout)),...(bar?[bar]:[])]};
  const imageCells=[...new Set(ids)].slice(0,4);
  if(!imageCells.length)return {};
  return {imageCells,images:await Promise.all(imageCells.map(id=>io.clip(frame,cells[id-1].region)))};
}

// Return titles only on request, in the same response as the decision.
// The crops never enter a checkpoint, ticket or catalogue. A held member
// of a known protected footprint also prevents returning its siblings.
function titlePreview(crops,ids,excluded,sources){
  if(!crops?.size)return {};
  const omit=new Set(excluded);
  for(const slots of sources)if(slots.some(id=>omit.has(id)))for(const id of slots)omit.add(id);
  const titleCells=[...new Set(ids)].filter(id=>!omit.has(id)&&crops.has(id)).slice(0,16);
  return titleCells.length?{titleCells,images:titleCells.map(id=>crops.get(id))}:{};
}

// A footprint is reviewed or corroborated. Never infer one from adjacency, span an empty
// reference or silently split a previously reviewed item on a second plan.
function footprintMap(cells,footprints){
  const parts=new Map(),covered=new Set();
  for(const {cell,width,height} of footprints){
    const top=cells.find(c=>c.id===cell),slots=[];
    ensure(top&&width*height<=cells.length,"Invalid footprint");
    for(let y=0;y<height;y++)for(let x=0;x<width;x++){
      const part=cells.find(c=>c.col===top.col+x&&c.row===top.row+y);
      ensure(part?.occupied&&!covered.has(part.id),"Overlapping or empty footprint");
      slots.push(part.id);
      covered.add(part.id);
    }
    parts.set(cell,slots);
  }
  return {parts,covered};
}

function policyFor(s,arg){
  const {keep=[],skip=[],footprints=s.footprints??[]}=arg;
  ensure(unique(keep)&&unique(skip),"Invalid keep or skip list");
  ensure(!s.footprints||s.footprints.every(a=>footprints.some(b=>
    b.cell===a.cell&&b.width===a.width&&b.height===a.height)),"Changed footprint. Inspect again.");
  return {keep:[...new Set([...(s.keep??[]),...keep])],
    skip:[...new Set([...(s.skip??[]),...skip])],footprints};
}

function routeMap(routes=[],keep){
  const route=new Map(routes.map(r=>[r.category,r.tab]));
  ensure(route.size===routes.length&&routes.every(r=>!keep.includes(r.category)),"Invalid route or keep list");
  return route;
}

function overrideMap(overrides=[],allowed){
  const once=new Map();
  for(const {tab,cells} of overrides)for(const id of cells){
    ensure(!once.has(id)&&allowed(id,tab),"Invalid or protected destination override");
    once.set(id,tab);
  }
  return once;
}

// Inspect each occupied part. One restriction or unreadable part holds the
// entire item. Only a unanimous reading can route its top-left cell directly.
function classifySources(s,policy,sources,held,readings){
  const rows=new Map(readings.map(row=>[row.id,row]));
  const matched=[],review=[],titles={};
  const unread=readings.filter(r=>r.state==="unread").map(r=>r.id);
  const protectedIds=readings.filter(r=>r.state==="protected"||policy.keep.includes(r.category)).map(r=>r.id);
  // Even a conflicting highlight must invalidate remembered labels for a
  // protected source. Geometry conflicts must not erase the reason for a hold.
  const rejected=new Set(protectedIds.map(id=>s.cells[id-1].hash));
  for(const slots of sources){
    if(held.has(slots[0]))continue;
    const item=slots.map(id=>rows.get(id));
    const top=s.cells[slots[0]-1];
    for(const id of slots)delete s.cells[id-1].category;
    const restricted=item.filter(r=>r.state==="protected"||policy.keep.includes(r.category));
    const missing=item.filter(r=>r.state==="unread");
    if(restricted.length||missing.length){
      for(const id of slots)held.add(id);
      if(restricted.length)for(const id of slots)rejected.add(s.cells[id-1].hash);
    }else if(item.every(r=>r.state==="matched"&&r.category===item[0].category)){
      top.category=item[0].category;
      matched.push(top);
    }else{
      review.push(top.id);
      const title=item.find(r=>r.title)?.title;
      if(title)titles[top.id]=title;
    }
  }
  if(rejected.size){
    s.cache.items=s.cache.items.filter(i=>!rejected.has(i.hash));
    s.dirty=true;
  }
  policy.skip=s.cells.filter(c=>held.has(c.id)).map(c=>c.id);
  return {matched:group(matched,c=>c.category),review,titles,unread,protected:protectedIds};
}

// The client selects a category and tab policy for this task. A centre-only
// match is deliberately absent from the trusted list of exact item matches.
export function planCells(cells,{labels=[],routes=[],keep=[],skip=[],footprints=[],overrides=[]},tabs){
  const byId=new Map(cells.filter(c=>c.occupied).map(c=>[c.id,c]));
  const assigned=new Map(),route=routeMap(routes,keep);
  const kept=new Set(keep),hidden=new Set(skip),lessons=new Map();
  const {parts,covered}=footprintMap(cells,footprints);
  for(const c of byId.values())if(c.state==="uncertain")hidden.add(c.id);
  for(const slots of parts.values())if(slots.some(id=>hidden.has(id)))
    for(const id of slots)hidden.add(id);
  ensure(unique(skip)&&skip.every(n=>byId.has(n))&&unique(keep)&&
    routes.every(r=>tabs.some(t=>t.id===r.tab)),"Invalid skip, keep list or unknown tab");
  for(const {category,cells:indices} of labels)for(const id of indices){
    const c=byId.get(id);
    ensure(c&&!assigned.has(id)&&!hidden.has(id)&&(!c.category||!kept.has(c.category)||kept.has(category)),
      "Invalid, duplicate or protected cell");
    assigned.set(id,category);
    // A single fragment cannot identify a large item. An identical image
    // elsewhere may hide a restriction that belongs only to that instance.
    if(parts.get(id)?.length>1||cells.some(p=>p.hash===c.hash&&hidden.has(p.id)))continue;
    ensure(!lessons.has(c.hash)||lessons.get(c.hash).category===category,"Conflicting category for identical cells");
    lessons.set(c.hash,{hash:c.hash,icon:c.icon,category});
  }
  const categoryOf=id=>assigned.get(id)??byId.get(id)?.category;
  const protectedCell=id=>hidden.has(id)||kept.has(categoryOf(id));
  for(const [top,slots] of parts){
    const held=protectedCell(top);
    for(const id of slots){
      ensure(id===top||!assigned.has(id),"Label only the first cell of a footprint");
      if(held)hidden.add(id);
      else ensure(!protectedCell(id)&&(!categoryOf(id)||categoryOf(id)===categoryOf(top)),
        "Conflicting or protected footprint");
    }
  }
  // An override changes only the destination of this reviewed source. It
  // cannot authorize an unknown item, erase a hold or update route hints.
  const once=overrideMap(overrides,(id,tab)=>tabs.some(t=>t.id===tab)&&byId.has(id)&&
    !protectedCell(id)&&(!covered.has(id)||parts.has(id)));
  const moves=[],review=[],held=[];
  for(const c of byId.values()){
    if(protectedCell(c.id)){held.push(c.id);continue}
    if(covered.has(c.id)&&!parts.has(c.id))continue;
    const category=categoryOf(c.id);
    const tab=category&&(once.get(c.id)??route.get(category));
    if(!tab){review.push(c.id);continue}
    moves.push({id:c.id,tab,category,...(once.has(c.id)?{override:true}:{}),
      ...(parts.has(c.id)?{slots:parts.get(c.id)}:{})});
  }
  const ordered=tabs.flatMap(t=>moves.filter(m=>m.tab===t.id));
  return {moves:ordered,review,held,lessons:[...lessons.values()]};
}

export function inventorySession({game,store,stored,clock=Date.now}){
  const subject=hash("inventory-v1/"+game).slice(0,24);
  const aims=aimMemory(clock),blockedMoves=pendingTransfers();
  let snapshot,plan,pending,expiry,generation=0;
  function reset(){generation++;clearTimeout(expiry);aims.clear();blockedMoves.clear();snapshot=plan=pending=undefined}
  // An idle connection should also discard the transient atlas and OCR when
  // the original observation expires. A review never renews its lifetime.
  function expireSort(s){
    clearTimeout(expiry);
    const deadline=s.at+180000;
    expiry=setTimeout(()=>{
      if(snapshot===s)snapshot=undefined;
      if(pending?.s===s)pending=undefined;
    },Math.max(1,deadline-clock())).unref();
  }
  function checkpoint(s,arg,progress){
    const resume=token();
    pending={resume,s,arg,...progress};
    return {resume};
  }
  function current(s,io){
    io.assertActive();
    const now=clock();
    ensure(s&&s.scope===io.live.scope&&s.origin===JSON.stringify(io.origin)&&
      s.cache.scope===identity(io.live),"Inspect the inventory again");
    ensure(now>=s.at&&now-s.at<180000&&(!s.executing||
      now>=s.executing.at&&now-s.executing.at<60000),"Inventory ticket expired. Inspect again.");
    ensure(store.load(subject).revision===s.revision,"Catalogue changed. Inspect again.");
  }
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
    aims.committed(s,res.revision);
    s.revision=res.revision;
    s.views=views;
    s.dirty=false;
  }
  async function capture(io,layout,checkText,reuse){
    let frame=reuse;
    if(!frame)try{frame=await io.frame()}
    catch(error){
      if(error instanceof Error&&!error.code&&error.name==="Error")
        throw Object.assign(new Error("Inventory capture interrupted",{cause:error}),{code:"INVENTORY_CAPTURE"});
      throw error;
    }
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
  async function validateGrid(s,io,now){
    if(now.strip!==s.strip||now.controls!==s.cache.controls)mismatch("Tab strip or controls changed","panel_changed");
    if(s.external&&hash(await io.clip(now.frame,s.external))!==s.externalHash)
      mismatch("Empty reference changed","reference_changed");
    const changed=changedCells(now.frame,s.grid,s.cells);
    if(changed.length)mismatch("Inventory changed. Inspect again.","source_changed",
      {changedCells:changed.length,firstChanged:changed[0]});
    return now;
  }
  async function readGrid(s,io,checkText=true){
    return validateGrid(s,io,await capture(io,s.cache.layout,checkText));
  }
  async function revalidate(s,io){
    current(s,io);
    const now=await readGrid(s,io,true);
    io.check();
    return now;
  }
  async function checkGrid(s,io,checkText=true){
    return io.focus.read(()=>readGrid(s,io,checkText),()=>revalidate(s,io));
  }
  async function select(s,io,tab,checked){
    const {layout}=s.cache;
    if(tab.strip===s.strip)return checked;
    const neutral=checked??await checkGrid(s,io);
    if(io.observe)io.observe(layout.tab,neutral.bar);
    else{
      const readTab=()=>io.call("game_view",{region:layout.tab});
      const marker=await io.focus.read(readTab,async()=>{await revalidate(s,io);return readTab()});
      ensure(marker.hash===s.strip,"Tab strip changed");
    }
    current(s,io);
    await io.call("game_input",{input:{action:"mouse-left",x:tab.x,y:tab.y}});
    await io.wait(290);
    const park=layout.heads[0].region;
    // The click has already been sent. Wait only for its known result.
    // An unknown tab during a first survey cannot be recovered here.
    const readPark=()=>io.call("game_view",{region:park});
    await io.focus.read(readPark,async()=>{
      ensure(tab.strip,"Interrupted tab survey. Inspect again.");
      await revalidate({...s,strip:tab.strip},io);
      return readPark();
    });
    current(s,io);
    await io.call("game_input",{input:{action:"hover",x:park.x+Math.floor(park.width/2),y:park.y+Math.floor(park.height/2)}});
    await io.wait(170);
    const frame=await io.focus.read(()=>capture(io,layout,true),()=>{
      ensure(tab.strip,"Interrupted tab survey. Inspect again.");
      return revalidate({...s,strip:tab.strip},io);
    });
    ensure(frame.controls===s.cache.controls&&(!tab.strip||frame.strip===tab.strip),"Selected tab unconfirmed");
    s.strip=frame.strip;
    return validateGrid(s,io,frame);
  }
  async function inspect(arg,io){
    ensure(!arg.name||!arg.layout||arg.name===arg.layout.name,"Conflicting layout selection");
    const live=io.live,{revision,cache,views}=load(live,arg.name??arg.layout?.name);
    const layout=arg.layout??cache?.layout;
    if(!layout)return {state:"review",reason:"layout_required"};
    validate(layout,live,[],[],arg.emptyRegion);
    ensure(!arg.emptyRegion||!arg.empty,"Choose one empty reference");
    const confirmed=[...new Set([...(arg.empty?[arg.empty]:[]),...(arg.confirmEmpty??[])])];
    ensure(confirmed.every(id=>id<=layout.grid.rows*layout.grid.columns),"Empty cell outside grid");
    const first=await io.focus.read(()=>capture(io,layout,true));
    const same=cache&&JSON.stringify(layout)===JSON.stringify(cache.layout)&&cache.controls===first.controls;
    const known=same?cache.items.filter(i=>fresh(i.at,clock())):[];
    const byHash=new Map(known.map(i=>[i.hash,i.category]));
    const icons=new Map();
    for(const i of known)icons.set(i.icon,!icons.has(i.icon)||icons.get(i.icon)===i.category?i.category:null);
    const grid={...layout.grid,empty:null};
    if(same&&cache.emptyHashes)Object.assign(grid,{emptyHashes:cache.emptyHashes,emptySignatures:cache.emptySignatures});
    let scanned=await scanGrid(first.frame,grid);
    const match=findEmpty(scanned,grid.emptyHashes);
    // A caller can point at the dark part of a large item. Never let a new
    // example replace an existing, contradictory reference for that slot.
    if(confirmed.some(id=>byHash.has(scanned[id-1].hash)||
      grid.emptyHashes?.[id-1]&&grid.emptyHashes[id-1]!==scanned[id-1].hash))
      return {state:"review",reason:"empty_conflict",review:confirmed};
    // The old layout-wide emptyHash has no position. A formerly mistaken
    // example must not silently become the reference for a later inventory.
    grid.empty=arg.emptyRegion??match??emptyCell(layout,confirmed[0]);
    if(grid.empty)scanned=await scanGrid(first.frame,grid);
    if(confirmed.some(id=>scanned[id-1].state!=="empty"))
      return {state:"review",reason:"empty_conflict",review:confirmed};
    const cells=scanned.map((c,i)=>({...c,id:i+1,
      category:c.state==="occupied"?byHash.get(c.hash):undefined,hint:icons.get(c.icon)}));
    const occupied=cells.filter(c=>c.occupied),uncertain=occupied.filter(c=>c.state==="uncertain").map(c=>c.id);
    const cached=same?cache.tabs:[];
    const tabs=cached.some(t=>t.strip===first.strip)?cached:[];
    const ticket=token();
    const data={schema:1,scope:identity(live),layout,at:same?cache.at:clock(),controls:first.controls,tabs,items:known};
    if(tabs.length&&cache?.routes)data.routes=cache.routes;
    if(tabs.length&&cache?.lessons)data.lessons=cache.lessons;
    if(grid.emptyHashes)Object.assign(data,{emptyHashes:grid.emptyHashes,emptySignatures:grid.emptySignatures});
    const dirty=learnEmpty(data,cells,confirmed,first.frame);
    const external=arg.emptyRegion,externalHash=external?hash(await io.clip(first.frame,external)):undefined;
    const unknown=occupied.filter(c=>!c.category),review=unknown.map(c=>c.id);
    const preview=await previews(arg,io,first.frame,layout,cells,review,first.bar);
    io.assertActive();
    snapshot={ticket,cache:data,views,revision,cells,grid,strip:first.strip,scope:live.scope,at:clock(),
      origin:JSON.stringify(io.origin),skip:uncertain,dirty,external,externalHash};
    const restored=aims.restore(snapshot,first.frame);
    const pendingCells=blockedMoves.review(snapshot);
    snapshot.skip=[...new Set([...uncertain,...pendingCells])];
    snapshot.recovering=!!(restored||pendingCells.length);
    return {state:"observed",name:layout.name,ticket,empty:grid.empty,occupied:occupied.length,
      ...(pendingCells.length?{pendingCells}:{}),
      ...(restored?{restoredProofs:restored}:{}),
      ...(arg.exceptionsOnly?{recognized:occupied.length-review.length}:{known:group(occupied.filter(c=>c.category),c=>c.category)}),
      review,...(uncertain.length?{uncertain}:{}),...(!arg.compact&&!arg.exceptionsOnly?{
        suggestions:group(unknown.filter(c=>c.hint),c=>c.hint),routeHints:data.routes}:{}),
      ...(grid.emptyHashes?{templates:grid.emptyHashes.filter(Boolean).length}:{}),
      tabs:tabs.map(t=>t.id),active:tabs.find(t=>t.strip===first.strip)?.id,...preview};
  }
  async function request(arg,host){
    const startedIn=generation;
    const assertActive=()=>{
      if(startedIn!==generation)throw Object.assign(Error("Inventory operation cancelled. Inspect again."),{code:"ABORT_ERR"});
    };
    const io={...host,assertActive,check(){assertActive();host.check()},
      call(...args){assertActive();return host.call(...args)}};
    io.focus??=inventoryFocus(io,clock);
    const calibration=["empty","emptyRegion","confirmEmpty"];
    const routing=["routes","useRoutes","readyOnly","keep","skip","footprints","overrides"];
    const fields={inspect:["layout","name",...calibration,"preview","exceptionsOnly"],survey:["ticket","tabs"],
      triage:["ticket","name",...calibration,"rules","watch",...routing,"timeoutMs","preview","reviewTitles","detectFootprints","resume","exceptionsOnly"],
      sort:["ticket","name",...calibration,"rules","watch","routes","useRoutes","keep","skip","footprints","timeoutMs","resume","preview"],
      review:["ticket","cells","timeoutMs","watch"],
      execute:["ticket","labels","skip","overrides","readyOnly","space","gesture","alternates","maxItems","resume"],
      plan:["ticket","labels",...routing,"exceptionsOnly"],run:["ticket","gesture","alternates","resume","maxItems","deferUnverified"]};
    const {mode}=arg;
    ensure(Object.hasOwn(fields,mode)&&Object.keys(arg).every(k=>["mode","language","scheme","compact",...fields[mode]].includes(k)),
      "Invalid inventory arguments");
    const resume=arg.resume?pending:undefined;
    pending=undefined;
    if(arg.resume){
      ensure(resume&&resume.resume===arg.resume&&resume.arg.mode===mode&&
        Object.keys(arg).every(k=>["mode","resume","compact","scheme","language"].includes(k)),
        "Invalid continuation. Inspect again.");
      arg=resume.arg;
    }
    let selected=resume?.selected??plan;
    plan=undefined;
    if(mode==="inspect"){clearTimeout(expiry);snapshot=undefined;return inspect(arg,io)}
    const sorting=mode==="sort"||mode==="review";
    if((mode==="triage"||mode==="sort")&&!resume){
      aims.clear();
      ensure(arg.rules&&arg.watch,"Supply tooltip area and protection rules");
      if(!arg.ticket){
        ensure(arg.name,"Specify the reviewed layout name or inspection ticket");
        clearTimeout(expiry);
        snapshot=undefined;
        const fresh=await inspect({...arg,preview:false},io);
        if(fresh.state!=="observed")return fresh;
        arg={...arg,ticket:fresh.ticket};
      }else ensure(!arg.name&&calibration.every(k=>arg[k]===undefined),"Do not override a ticket's layout");
    }
    const s=resume?.s??snapshot;
    if(mode==="run")snapshot=undefined;
    current(s,io);
    const {layout}=s.cache;
    if(mode!=="plan")ensure(io.input&&/^keyboard-mouse(?:\.|$)/.test(io.live.scheme),"Keyboard and mouse input required");
    if(mode!=="run")ensure(arg.ticket===s.ticket,"Observation ticket mismatch");
    if(mode==="review"||mode==="execute")ensure(s.job,"Expected a current sort ticket");
    if(s.job&&!resume)ensure(mode==="review"||mode==="execute","Finish or inspect again before changing workflows");
    if(mode==="sort"&&!resume){
      arg={...arg,rules:taskRules(arg.rules),useRoutes:arg.useRoutes??!arg.routes};
    }
    if(arg.useRoutes&&!resume){
      ensure(!arg.routes,"Use either remembered or explicit routes");
      const keep=policyFor(s,arg).keep;
      arg={...arg,routes:(s.cache.routes??[]).filter(r=>!keep.includes(r.category))};
    }
    if(mode==="triage"||sorting){
      const revisiting=mode==="review";
      ensure(!s.triaged||revisiting,"Inspect again before a new survey");
      if(!s.grid.empty&&!s.grid.emptySignatures?.some(Boolean))return {state:"need_empty"};
      if(revisiting){
        const job=s.job,ids=arg.cells??job.retry;
        ensure(job.round<3&&ids.length&&unique(ids)&&ids.every(id=>job.retry.includes(id)),
          "Only unresolved cells can be reviewed, at most twice");
        const w=arg.watch??job.watch,old=job.watch;
        ensure(w.x<=old.x&&w.y<=old.y&&w.x+w.width>=old.x+old.width&&w.y+w.height>=old.y+old.height,
          "Cannot narrow the review area");
        arg={...arg,cells:ids,rules:job.rules,watch:w,timeoutMs:arg.timeoutMs??job.timeoutMs,routes:job.routes};
      }
      const policy=revisiting?{...s.job.base}:policyFor(s,arg);
      let {parts,covered,sources,held}=sourcesFor(s,policy);
      const route=routeMap(arg.routes,policy.keep);
      const once=overrideMap(arg.overrides,id=>s.cells[id-1]?.occupied&&!held.has(id)&&
        (!covered.has(id)||parts.has(id)));
      const destinations=[...new Set([...route.values(),...once.values()])];
      const missingTabs=destinations.filter(id=>!s.cache.tabs.some(t=>t.id===id));
      const targets=s.cells.filter(c=>c.occupied&&!held.has(c.id)&&(!revisiting||arg.cells.includes(c.id)));
      ensure(targets.length<=64,"Limit one survey to 64 cells");
      snapshot=undefined;
      const first=await checkGrid(s,io);
      current(s,io);
      if(sorting&&!s.job){
        s.job=startSort(s,first.frame,arg,{...policy});
        expireSort(s);
        s.job.missingTabs=missingTabs;
        s.job.routes=s.job.routes.filter(r=>!missingTabs.includes(r.tab));
      }
      const detectFootprints=arg.detectFootprints!==false;
      const out=await inspectCards({cells:targets,region:area(layout),restRegion:layout.heads[0].region,
        grid:s.grid,detectFootprints,footprints:policy.footprints,collectTitles:arg.reviewTitles,
        collectAtlas:sorting,preview:s.job?.preview,prior:resume?.prior,
        initial:first.frame,rules:arg.rules,watch:arg.watch,timeoutMs:arg.timeoutMs},io);
      const resumed=resume?{resumed:true}:{};
      if(out.state==="stopped"){
        const {readings,...report}=out;
        const safe=!revisiting&&readings.length&&startedIn===generation&&clock()-s.at<180000&&
          !["cancelled","source_changed","guard_failed"].includes(out.diagnostics.code);
        return {...report,...resumed,...(safe?checkpoint(s,arg,{prior:readings}):{})};
      }
      let last;
      try{last=await checkGrid(s,io)}
      catch(error){
        if(error.code!=="INVENTORY_CAPTURE")throw error;
        current(s,io);
        const prior=out.readings.filter(r=>r.state!=="unread");
        return {state:"stopped",reason:"Inventory capture interrupted",metrics:out.metrics,...resumed,
          diagnostics:{stage:"restore",code:"capture_failed",completed:prior.length,remaining:targets.length-prior.length},
          ...(!revisiting&&prior.length?checkpoint(s,arg,{prior}):{})};
      }
      current(s,io);
      if(sorting){
        mergeReview(s.job,out);
        out.readings=s.job.readings;
        s.job.watch=arg.watch;
      }
      let ambiguous=[];
      if(detectFootprints){
        const geometry=s.job?.conflictingShapes.length?[...s.job.conflictingShapes,...out.readings]:out.readings;
        const found=resolveFootprints({grid:s.grid,cells:s.cells,readings:geometry,footprints:policy.footprints,skip:[...held]});
        const unresolved=out.readings.filter(r=>r.ambiguousHighlight&&!covered.has(r.id)).map(r=>r.id);
        ambiguous=[...new Set([...found.ambiguous,...unresolved])].filter(id=>s.cells[id-1]?.occupied&&!held.has(id));
        policy.footprints=found.footprints;
        policy.skip=[...held,...ambiguous];
        ({parts,covered,sources,held}=sourcesFor(s,policy));
      }
      const {matched,review,titles,unread,protected:protectedIds}=classifySources(s,policy,sources,held,out.readings);
      const titleImages=ids=>titlePreview(out.headerCrops,ids,[...protectedIds,
        ...out.readings.filter(r=>policy.keep.includes(r.category)).map(r=>r.id)],sources);
      Object.assign(s,policy,{triaged:true});
      s.ticket=token();
      snapshot=s;
      const uncertain=s.cells.filter(c=>c.state==="uncertain").map(c=>c.id);
      const info={protected:protectedIds,unread,metrics:out.metrics,...resumed,...(uncertain.length?{uncertain}:{}),
        ...(ambiguous.length?{ambiguous}:{}),...(policy.footprints.length?{footprints:policy.footprints}:{})};
      if(sorting){
        if(protectedIds.length&&s.cache.tabs.length)save(s,io);
        const compiled=planCells(s.cells,{...policy,routes:s.job.routes},s.cache.tabs);
        const result=await sortReport(s,io,compiled,info,sources,clock(),last.frame);
        current(s,io);
        return {...result,...(s.job.missingTabs.length?{missingTabs:s.job.missingTabs}:{})};
      }
      const blocked=[...once.keys()].some(id=>held.has(id)||covered.has(id)&&!parts.has(id));
      if(destinations.length&&!missingTabs.length&&(!review.length&&!unread.length||arg.readyOnly)&&!blocked){
        const prepared=preparePlan(s,io,arg,policy,true);
        if(prepared)return {...prepared,...info,...(prepared.review.length?{titles}:{}),
          ...titleImages([...prepared.review,...unread,...ambiguous])};
      }
      if(protectedIds.length&&s.cache.tabs.length)save(s,io);
      const unrouted=Object.fromEntries(Object.entries(matched).filter(([category])=>!route.has(category))
        .map(([category,ids])=>[category,ids.filter(id=>!once.has(id))]).filter(([,ids])=>ids.length));
      const ids=[...review,...unread,...ambiguous];
      const headers=titleImages([...ids,...Object.values(unrouted).flat()]);
      const preview=await previews(arg,io,last.frame,layout,s.cells,ids.filter(id=>!headers.titleCells?.includes(id)));
      const images=[...(headers.images??[]),...(preview.images??[])];
      io.assertActive();
      return {state:"triaged",ticket:s.ticket,...(arg.exceptionsOnly?{recognized:Object.values(matched).flat().length}:{matched}),
        held:s.skip,review,titles,...info,...headers,...preview,...(images.length?{images}:{}),...(missingTabs.length?{missingTabs}:{}),
        ...(arg.exceptionsOnly&&Object.keys(unrouted).length?{unrouted}:{})};
    }
    if(mode==="survey"){
      aims.clear();
      ensure(arg.tabs?.length,"Supply visible tab positions");
      validate(layout,io.live,arg.tabs,[],s.external);
      const tabs=[],images=[];
      snapshot=undefined;
      for(const tab of arg.tabs){
        const {bar}=await select(s,io,tab);
        ensure(!tabs.some(t=>t.strip===s.strip),"Tab selection ambiguous");
        tabs.push({...tab,strip:s.strip});
        images.push(bar);
      }
      current(s,io);
      s.cache.tabs=tabs;
      delete s.cache.routes;
      delete s.cache.lessons;
      s.cache.at=clock();
      s.ticket=token();
      snapshot=s;
      return {state:"surveyed",ticket:s.ticket,tabs:tabs.map(t=>t.id),images};
    }
    if(mode==="plan"){
      await checkGrid(s,io);
      current(s,io);
      return preparePlan(s,io,arg,policyFor(s,arg));
    }
    if(mode==="execute"&&!resume){
      validate(layout,io.live,s.cache.tabs,arg.alternates,s.external);
      if(arg.space)validateSpace(arg.space,s.cache.tabs,layout.destination);
      const policy=policyFor(s,arg);
      const compiled=planCells(s.cells,{...arg,...policy,routes:s.job.routes},s.cache.tabs);
      const {moves,review,held}=compiled;
      const kept=new Set([...(arg.skip??[]),...(arg.labels??[]).filter(l=>policy.keep.includes(l.category)).flatMap(l=>l.cells)]);
      const blocked=s.job.retry.filter(id=>held.includes(id)&&!kept.has(id));
      if(((review.length||blocked.length)&&!arg.readyOnly)||!moves.length)
        return {state:review.length||blocked.length?"review":"empty",review,held,blocked,ticket:s.ticket};
      ensure(moves.length<=64,"Limit one plan to 64 occupied cells");
      // Reuse the validated survey, not an item dictionary supplied at dispatch.
      // Freeze the plan before any input. A consumed ticket cannot be replayed.
      snapshot=undefined;
      orderMoves(s,moves,clock());
      aims.start(s,moves);
      const same=new Map();
      s.job.conflicts=new Set(held.map(id=>s.cells[id-1].hash));
      for(const m of moves){
        const key=s.cells[m.id-1].hash;
        if(same.has(key)&&same.get(key)!==m.category)s.job.conflicts.add(key);
        same.set(key,m.category);
      }
      s.job.crops.clear();
      s.job.readings=[];
      s.job.hints.clear();
      selected={ticket:s.ticket,at:clock(),moves,unresolved:[...review,...blocked],
        references:new Map(),exceptions:[],rerouted:[]};
      arg={...arg,deferUnverified:true};
    }
    ensure(selected&&selected.ticket===arg.ticket&&clock()>=selected.at&&clock()-selected.at<60000,"Plan expired or already used");
    validate(layout,io.live,s.cache.tabs,arg.alternates,s.external);
    s.executing=selected;
    const done=[],started=clock(),timings=[],deferred=[...(resume?.deferred??[])];
    const advanced=()=>done.length+deferred.length-(resume?.deferred?.length??0);
    const metrics={samples:0,recovered:0,peakDiffPpm:0,verificationMs:0};
    const record=d=>{
      if(!d)return;
      metrics.samples+=d.samples??0;
      metrics.verificationMs+=d.elapsedMs??0;
      metrics.peakDiffPpm=Math.max(metrics.peakDiffPpm,d.firstDiffPpm??0,d.diffPpm??0);
      if(d.aimVerified)metrics.aimVerified=(metrics.aimVerified??0)+1;
      if(d.referenceWaits)metrics.referenceWaits=(metrics.referenceWaits??0)+d.referenceWaits;
      if(d.reason==="verified"&&d.firstReason&&d.firstReason!=="verified")metrics.recovered++;
    };
    const report=()=>({done,items:done.length,elapsedMs:clock()-started,metrics,...(deferred.length?{deferred}:{}),...(resume?{resumed:true}:{}),
      ...(selected.unresolved?.length?{unresolved:selected.unresolved}:{}),
      ...(selected.exceptions?.length?{exceptions:selected.exceptions}:{}),
      ...(selected.rerouted?.length?{rerouted:selected.rerouted}:{}),
      transferMs:timings.reduce((n,t)=>n+t,0),...io.focus.stats()});
    const defer=(m,reason)=>{
      deferred.push(m.id);
      metrics.deferred=(metrics.deferred??0)+1;
      selected.exceptions?.push({id:m.id,reason});
      lesson(s,m,reason,clock());
    };
    const scope={scheme:io.live.scheme,action:layout.binding.action,
      context:"ui."+hash(JSON.stringify([s.cache.scope,layout,s.cache.controls])).slice(0,28)};
    // Never extend a plan's original deadline, or put already dispatched
    // transfers back on the queue. A token contains no externally usable state.
    const carry=()=>checkpoint(s,arg,{deferred,selected:{...selected,moves:selected.moves.slice(advanced())}});
    let active,activeMove,attempt=false,dispatched=false,stage="binding",diagnostics,code;
    try{
      let bound=await io.focus.read(()=>io.call("game_shortcut",{mode:"lookup",...scope}));
      ensure(bound.state==="confirmed"||arg.gesture,"Confirm the displayed shortcut first");
      ensure(!arg.gesture||!bound.gesture||arg.gesture===bound.gesture,"Shortcut conflict");
      const reference=s.grid.empty?.col?s.cells.find(c=>c.row===s.grid.empty.row&&c.col===s.grid.empty.col):undefined;
      const beforeTransfer=()=>{io.check();current(s,io)};
      stage="grid";
      let checked=await checkGrid(s,io);
      current(s,io);
      if(s.job?.routes.length){
        const saved=new Map((s.cache.routes??[]).map(r=>[r.category,r]));
        for(const route of s.job.routes)saved.set(route.category,route);
        s.cache.routes=[...saved.values()].slice(-64);
        s.dirty=true;
      }
      for(const [index,planned] of selected.moves.entries()){
        let m=planned;
        activeMove=m;
        active=m.id;
        diagnostics=code=undefined;
        stage="tab";
        let tab=s.cache.tabs.find(t=>t.id===m.tab);
        const selectedFrame=await select(s,io,tab,checked);
        checked=undefined;
        stage="source";
        const aim=aims.choose(s,m);
        const c=aim?.cell??s.cells[m.id-1],before=clock();
        ensure(c.state==="occupied","Source occupancy unconfirmed");
        const slots=m.slots??[m.id];
        const footprint=slots.length>1?async frame=>{
          if(!dispatched)return;
          const current=await scanGrid(frame,s.grid);
          if(!slots.every(id=>current[id-1].state==="empty"))return false;
          return hash(slots.map(id=>current[id-1].hash).join(""));
        }:undefined;
        const template=!s.grid.empty?frame=>templateState(frame,s.grid,c.col,c.row,
          s.grid.emptyHashes[c.id-1],s.grid.emptySignatures[c.id-1]):undefined;
        const empty=reference?.region??s.external??c.region;
        let now=m.recheck?await checkGrid(s,io):selectedFrame??await checkGrid(s,io,false);
        const spec=arg.space?.find(r=>r.tab===m.tab);
        if(spec){
          const route=await routeSpace({space:arg.space,tabs:s.cache.tabs,destination:layout.destination,
            tab,now,footprint:moveKey(s,m),references:selected.references,select:async other=>{
              stage="tab";
              const next=await select(s,io,other);
              stage="source";
              return next;
            }});
          if(route.room!=="fits"){
            checked=await checkGrid(s,io);
            current(s,io);
            defer(m,"space_"+route.room);
            if(advanced()===arg.maxItems)break;
            continue;
          }
          if(route.tab.id!==tab.id){
            tab=route.tab;
            now=route.now;
            m={...m,tab:tab.id,override:true};
            activeMove=m;
          }
        }
        const proof={empty,heads:layout.heads,destination:layout.destination,controls:layout.controls,controlsHash:s.cache.controls,
          tab:layout.tab,tabHash:tab.strip,language:io.live.language,...(arg.alternates?{alternates:arg.alternates}:{})};
        const regions=slots.map(id=>{
          const part=s.cells[id-1];
          return hashRegion(s.grid,part.col,part.row);
        });
        const hooks={
          verifyNeutral:raw=>!changedCells(raw,s.grid,s.cells).length,
          reference:s.grid.empty?referenceGuard({frame:now.frame,grid:s.grid,cells:s.cells,hashes:s.cache.emptyHashes}):undefined,
          requireHover:!!aim,
          verifyHover:frames=>{
            if(aim&&!aim.current())return false;
            const expected=aim?aim.verify(frames):sameHighlightedItem({...frames,regions});
            if(replay.hasSubscribers)replay.publish({type:"aim",...frames,regions,expected,proof:aim?.proof});
            return expected;
          }
        };
        const png=await io.clip(now.frame,c.region);
        if(io.observe)io.observe(c.region,png);
        else{
          const source=await io.call("game_view",{region:c.region});
          ensure(source.hash===hash(png),"Source changed");
        }
        beforeTransfer();
        stage="transfer";
        attempt=true;
        dispatched=false;
        let out;
        try{
          out=await io.call("game_shortcut",{mode:"transfer",...scope,proof,
            ...(bound.state==="confirmed"?{}:{gesture:arg.gesture})},c.hoverHash,()=>{
              beforeTransfer();
              ensure(!aim||aim.current(),"Expired inventory proof. Inspect again.");
              aims.discard(m);
              dispatched=true;
            },template,footprint,hooks);
        }catch(error){
          if(!arg.deferUnverified||dispatched||!error.beforeTap||error.code!=="AIM_UNVERIFIED")throw error;
          // A refused hover can be left in place only after the pointer has
          // parked and the complete neutral screen has been revalidated.
          attempt=false;
          stage="grid";
          checked=await checkGrid(s,io);
          current(s,io);
          defer(m,"aim_unverified");
          if(advanced()===arg.maxItems)break;
          continue;
        }
        diagnostics=out.diagnostics;
        aims.discard(m);
        record(diagnostics);
        if(!out.ok)code=out.reason;
        // A refusal is not evidence that an item belongs in this tab.
        if(!out.ok&&!m.override&&out.reason==="source_unchanged"&&s.cache.items.some(i=>i.hash===c.hash)){
          s.cache.items=s.cache.items.filter(i=>i.hash!==c.hash);
          save(s,io);
        }
        ensure(out.ok,out.reason??"Transfer unconfirmed");
        stage="verify";
        bound=out.binding;
        const verified=io.after?.();
        const after=await capture(io,layout,false,verified);
        code="panel_changed";
        ensure(after.strip===s.strip&&after.controls===s.cache.controls,"Destination changed");
        const cells=await scanGrid(after.frame,s.grid);
        code="reference_changed";
        if(reference)ensure(cells[reference.id-1].hash===reference.hash,"Empty reference changed");
        if(s.external)ensure(hash(await io.clip(after.frame,s.external))===s.externalHash,"Empty reference changed");
        code="source_not_empty";
        ensure(slots.every(id=>cells[id-1].state==="empty"),"Source footprint not cleared");
        done.push(m.id);
        if(aim){
          const used=s.job?"surveyProofs":"restoredProofs";
          metrics[used]=(metrics[used]??0)+1;
          if(c.id!==m.id)metrics.alternatePoints=(metrics.alternatePoints??0)+1;
        }
        if(m.tab!==planned.tab)selected.rerouted.push({id:m.id,tab:m.tab});
        timings.push(clock()-before);
        attempt=false;
        code="source_changed";
        ensure(cells.every((v,i)=>slots.includes(i+1)||s.cells[i].hash===v.hash),
          "Unexpected inventory change");
        code=undefined;
        confirmedItem(s,m,clock());
        s.dirty=learnEmpty(s.cache,cells,slots,after.frame)||s.dirty;
        for(const slot of slots)s.cells[slot-1]={...cells[slot-1],id:slot};
        if(advanced()===arg.maxItems)break;
        // Reuse the verified result as the next same-tab baseline. The
        // shortcut still captures a fresh frame and verifies every cell
        // before aiming. Never carry this across a tab change or request.
        if(verified&&io.observe&&selected.moves[index+1]?.tab===m.tab)checked=after;
      }
      stage="catalogue";
      current(s,io);
      if(s.dirty)save(s,io);
      if(advanced()<selected.moves.length)
        return {state:"paused",pending:selected.moves.length-advanced(),...report(),...carry()};
      return {state:deferred.length||selected.unresolved?.length?"partial":"complete",
        remaining:s.cells.filter(c=>c.occupied).map(c=>c.id),...report()};
    }catch(error){
      if(error.diagnostics){diagnostics=error.diagnostics;record(diagnostics)}
      const uncertain=attempt&&(dispatched||!error.beforeTap);
      if(uncertain&&activeMove&&startedIn===generation){
        aims.discard(activeMove);
        if(s.job||s.recovering)blockedMoves.hold(s,activeMove);
      }
      // A failure in a tab click or a post-click check has no safe retry.
      // Only a private pre-dispatch failure may preserve the next source.
      const fallback=error.code==="GAME_MCP_BLUR"?"focus_lost":error.code==="INVENTORY_CAPTURE"?"capture_failed":
        startedIn!==generation||error.code==="ABORT_ERR"||error.name==="AbortError"?"cancelled":"guard_failed";
      if(s.job&&stage!=="catalogue"&&fallback==="guard_failed"){
        if(activeMove&&stage==="transfer")lesson(s,activeMove,code??fallback,clock());
        // Never let an unavailable catalogue erase the outcome of an input.
        if(s.dirty)try{current(s,io);save(s,io)}catch{metrics.memoryUnavailable=true}
      }
      const canResume=startedIn===generation&&!uncertain&&!error.diagnostics&&fallback!=="cancelled"&&
        (stage==="source"||stage==="transfer"&&error.beforeTap)&&clock()-selected.at<60000&&clock()-s.at<180000;
      return {state:"stopped",...report(),cell:active,uncertain,reason:String(error.message).slice(0,140),
        diagnostics:{...diagnostics,stage,cell:active,code:code??error.diagnostics?.code??error.diagnostics?.reason??fallback},
        ...(canResume?carry():{})};
    }
  }
  function preparePlan(s,io,arg,policy,automatic=false){
    const {moves,review,held,lessons}=planCells(s.cells,{...arg,...policy},s.cache.tabs);
    const incomplete=review.length&&!arg.readyOnly;
    const calibrated=!!s.grid.empty||s.grid.emptySignatures?.some(Boolean);
    if(automatic&&(incomplete||!moves.length))return;
    if(!incomplete&&calibrated)ensure(moves.length<=64,"Limit one plan to 64 occupied cells");
    if(arg.routes?.length){
      const routes=new Map((s.cache.routes??[]).map(r=>[r.category,r]));
      for(const r of arg.routes)routes.set(r.category,r);
      s.cache.routes=[...routes.values()].slice(-64);
    }
    if(lessons.length||s.cache.tabs.length||s.dirty){
      const additions=lessons.map(i=>({...i,at:clock()}));
      s.cache.items=[...additions,...s.cache.items.filter(i=>!lessons.some(j=>j.hash===i.hash))].slice(0,catalogLimit);
      save(s,io);
    }
    Object.assign(s,policy);
    for(const {category,cells} of arg.labels??[])for(const id of cells)s.cells[id-1].category=category;
    const summary={groups:group(moves,m=>m.tab),held,review,learned:lessons.length,
      ...(arg.useRoutes?{reusedRoutes:arg.routes.length}:{}),
      ...(arg.overrides?.length?{overrides:arg.overrides}:{}),
      ...(policy.footprints.length?{footprints:policy.footprints}:{})};
    if(!calibrated||incomplete||!moves.length)
      return {...summary,state:!calibrated?"need_empty":review.length?"review":"empty"};
    plan={moves,at:clock(),ticket:token()};
    return {...summary,state:"planned",ticket:plan.ticket};
  }
  return {request,brief,reset};
}
