// Persistent, game-scoped scene index. Only the host can choose the store.
// OCR/agent strings are data. There is deliberately no command, selector or
// input fallback here. A picture match is a cue to inspect the CURRENT frame.
import {createHash,randomBytes} from "node:crypto";
import {fingerprints,similarity,validPrint} from "./fingerprints.mjs";

const day=86400000, maxScreens=80, maxAnchors=12, maxFacts=12, maxTokens=64;
const key=s=>createHash("sha256").update(s).digest("hex").slice(0,16);
const token=s=>typeof s==="string"&&/^[0-9a-f]{16}$/.test(s);
const str=(s,n)=>typeof s==="string"&&s.length>0&&s.length<=n&&s.trim()===s&&!/[\p{C}]/u.test(s);
const list=(v,n,check)=>Array.isArray(v)&&v.length<=n&&v.every(check);
const rect=b=>Array.isArray(b)&&b.length===4&&b.every(v=>Number.isSafeInteger(v)&&v>=0&&v<=10000)
  && b[2]>0&&b[3]>0&&b[0]+b[2]<=10000&&b[1]+b[3]<=10000;
const fact=f=>str(f?.key,48)&&str(f.value,180);
const anchor=a=>str(a?.name,48)&&rect(a.box)&&validPrint(a.visual)&&(!a.readout||rect(a.readout));
const timestamp=t=>Number.isSafeInteger(t)&&t>=0;
const actionName=v=>typeof v==="string"&&/^[a-z][a-z._-]{0,39}$/.test(v);
const maxBindings=64;
const mouse=["ctrl","shift","mouse"].flatMap(m=>["left","right"].map(b=>m+"-"+b));
const pad=["pad-a","pad-b","pad-x","pad-y"];
const slug=v=>typeof v==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(v);
const validBinding=b=>token(b?.id)&&timestamp(b.at)&&Number.isInteger(b.count)&&b.count>0&&b.count<=255&&
  (mouse.includes(b.gesture)||pad.includes(b.gesture));
const hudKinds=["resource","field","reading","tab","panel","button"];
const validHud=h=>timestamp(h?.at)&&list(h.rows,maxAnchors,r=>token(r?.id)&&rect(r.box)&&
  (r.left===undefined||Number.isInteger(r.left)&&r.left>=0&&r.left<r.box[0])&&
  hudKinds.includes(r.kind)&&typeof r.confirmed==="boolean")&&new Set(h.rows.map(r=>r.id)).size===h.rows.length;
const reaction=r=>actionName(r?.action)&&token(r.to)&&timestamp(r.at)&&
  ["scene","fields","pixels","unchanged"].includes(r.effect)&&
  Number.isInteger(r.samples)&&r.samples>0&&r.samples<=255&&list(r.fields,8,token);
const validScreen=s=>token(s?.id)&&token(s.patch)&&str(s.lang,16)&&rect(s.area)&&
  (s.visual===""||validPrint(s.visual))&&(s.tab===""||token(s.tab))&&
  list(s.tokens,maxTokens,token)&&list(s.shapes,maxTokens,rect)&&s.tokens.length===s.shapes.length&&
  timestamp(s.used)&&timestamp(s.taught)&&[1,2].includes(s.seen)&&(s.review===undefined||typeof s.review==="boolean")&&
  (s.name===""||str(s.name,64))&&list(s.facts,maxFacts,fact)&&list(s.anchors,maxAnchors,anchor)&&list(s.next,8,token)&&
  (s.actions===undefined||list(s.actions,8,reaction))&&(s.hud===undefined||validHud(s.hud));
function load(profiles) {
  const snapshot=profiles.read();
  if(snapshot.warning)return snapshot;
  const data=snapshot.data??{schema:1,screens:[]};
  if(data.schema!==1||!list(data.screens,maxScreens,validScreen)||
    new Set(data.screens.map(s=>s.id)).size!==data.screens.length||
    (data.bindings!==undefined&&(!list(data.bindings,maxBindings,validBinding)||
      new Set(data.bindings.map(b=>b.id)).size!==data.bindings.length)))
    return {warning:"Unknown or malformed game memory. Writes suspended."};
  return {...snapshot,data};
}

function normalize({x,y,width,height},w,h){
  const u=(v,size)=>Math.max(0,Math.min(10000,Math.round(v*10000/size)));
  const left=u(x,w),top=u(y,h);
  return [left,top,u(x+width,w)-left,u(y+height,h)-top];
}
function absolute([x,y,w,h],r){
  const left=Math.round(x*r.width/10000),top=Math.round(y*r.height/10000);
  return {x:left+r.x,y:top+r.y,width:Math.round((x+w)*r.width/10000)-left,
    height:Math.round((y+h)*r.height/10000)-top};
}
const local=(b,r)=>({...b,x:b.x-r.x,y:b.y-r.y});
const close=(a,b,tol)=>a.every((v,i)=>Math.abs(v-b[i])<=tol);
const canonical=s=>s.normalize("NFKC").toLowerCase().replace(/\d+/gu," ").replace(/[^\p{L}]+/gu," ").trim();

// Fallback to unclassified OCR words, even for games with no known vocabulary.
// Hash only non-numeric labels. Resource values and field contents stay volatile.
export function describeFrame({layout,words,region,language,visual},io) {
  const tokens=[],shapes=[];
  const hash=s=>key(io.profiles.game+"\0"+s);
  const add=(text,b)=>{
    const label=canonical(text);
    if(label.length<2||tokens.length>=maxTokens)return;
    const id=hash(label),shape=normalize(b,region.width,region.height);
    if(!tokens.includes(id)&&rect(shape)){tokens.push(id);shapes.push(shape)}
  };
  let tab="";
  for(const e of layout.elements){
    add(e.label,local(e,region));
    if(e.kind==="tab"&&e.value==="selected")tab=hash(canonical(e.label));
  }
  for(const w of words)add(w.text,w.bbox);
  return {lang:language,area:normalize(region,io.width,io.height),visual,tokens,shapes,tab};
}

function compare(cur,old) {
  if(cur.lang!==old.lang||!close(cur.area,old.area,90))return;
  if((cur.tab||old.tab)&&cur.tab!==old.tab)return;
  const image=similarity(cur.visual,old.visual);
  let same=0,placed=0;
  for(const [i,t] of cur.tokens.entries()){
    const n=old.tokens.indexOf(t);
    if(n===-1)continue;
    same++;
    if(close(cur.shapes[i],old.shapes[n],480))placed++;
  }
  const total=old.tokens.length+cur.tokens.length;
  const labels=total?2*same/total:0,geometry=same?placed/same:0;
  // Do not mistake a different dialog on an identical background for this one.
  if(total&&(!same||labels<0.52))return;
  const strong=(image>=0.91&&(!total||geometry>=0.55))||
    (same>=2&&labels>=0.74&&geometry>=0.7&&image>=0.73)||
    (!cur.visual&&!old.visual&&same>=3&&labels>=0.85&&geometry>=0.8);
  if(!strong)return;
  return {score:total?0.48*image+0.32*labels+0.2*geometry:image,
    visual:+image.toFixed(2),labels:+labels.toFixed(2),placed};
}

function find(screens,desc,patch) {
  const candidates=screens.map(s=>({s,m:compare(desc,s)})).filter(c=>c.m);
  candidates.sort((a,b)=>Number(b.s.patch===patch)-Number(a.s.patch===patch)||b.m.score-a.m.score);
  const [first,second]=candidates;
  if(!first)return {};
  if(second&&first.s.patch===second.s.patch&&first.m.score-second.m.score<0.035)return {ambiguous:true};
  return first.s.patch===patch?{screen:first.s,evidence:first.m}:{previous:first.s};
}

const tags=s=>({id:s.id,...(s.name?{name:s.name}:{})});
const usable=(s,now)=>s.taught>0&&now>=s.taught&&now-s.taught<30*day;
const brief=(s,patch,now)=>({...tags(s),status:s.patch!==patch?"old-build":
  s.review||s.taught&&!usable(s,now)?"review":s.seen<2?"candidate":"known"});
function route(screens,s,now) {
  return s.next.map(id=>screens.find(a=>a.id===id&&a.patch===s.patch))
    .filter(Boolean).map(a=>brief(a,s.patch,now));
}

// Compare live values, but persist only game-scoped fingerprints of field
// names. The client can resolve them against this frame's elements/anchors.
function readings(layout,anchors,game){
  const out=new Map(),duplicates=new Set();
  function add(kind,label,value,ref){
    const id=key(game+"\0"+kind+"\0"+label);
    if(out.has(id))duplicates.add(id);
    out.set(id,{value,ref});
  }
  for(const e of layout.elements){
    if(!e.id||e.ambiguous||!["resource","field","tab"].includes(e.kind))continue;
    const label=canonical(e.label);
    if(label)add(e.kind,label,e.value??"",{element:e.id});
  }
  for(const a of anchors??[]){
    if(a.status==="matched"&&a.readout)add("anchor",a.name,a.text??"",{anchor:a.name});
  }
  for(const id of duplicates)out.delete(id);
  return out;
}
const fresh=(r,now)=>now>=r.at&&now-r.at<30*day;

// OCR can merge a label and value, or emit separate words for the colon,
// thousands groups and decimal fraction. Work in visual order on each row.
function meters(words,region){
  const rows=[],out=[];
  for(const {text,bbox:b} of words){
    if(b.width<1||b.height<1)continue;
    const cy=b.y+b.height/2;
    let row=rows.find(r=>Math.abs(r.cy-cy)<0.55*Math.max(r.h,b.height));
    if(!row)rows.push(row={cy,h:b.height,parts:[]});
    row.parts.push({...b,text:text.trim(),end:b.x+b.width});
  }
  for(const {parts} of rows.sort((a,b)=>a.cy-b.cy)){
    parts.sort((a,b)=>a.x-b.x);
    let prefix;
    for(let i=0;i<parts.length;i++){
      const b=parts[i],match=b.text.match(/^(\p{L}{2,24})[\s:：·•.;]*(\d[\d\s,.%]*)?\s*[<>]?$/u);
      if(!match)continue;
      let raw=match[2]??"",last=i;
      for(let j=i+1;j<parts.length;j++){
        const n=parts[j],gap=n.x-parts[j-1].end;
        if(gap< -2||gap>b.height*(raw?1:2))break;
        if(!raw&&/^[:：·•.;]+$/.test(n.text)){last=j;continue}
        if(!/^[\d\s,.%]+$/.test(n.text))break;
        raw+=(raw&&/\d$/.test(raw)&&/^\d/.test(n.text)?" ":"")+n.text;
        last=j;
      }
      if(!/^(?:\d{1,12}|\d{1,3}(?:\s+\d{3}){1,3})(?:[.,]\d{1,6})?%?$/.test(raw.trim()))continue;
      prefix??=parts.slice(0,i);
      const span=parts.slice(i,last+1);
      const x=Math.floor(b.x),y=Math.floor(Math.min(...span.map(w=>w.y)));
      const area={x:x+region.x,y:y+region.y,width:Math.ceil(parts[last].end)-x,
        height:Math.ceil(Math.max(...span.map(w=>w.y+w.height)))-y};
      out.push({kind:"reading",label:match[1],value:raw.replace(/\s+/g,""),region:area,prefix});
      i=last;
    }
  }
  // A repeated label is usable only with distinct same-row titles. Never
  // invent an identity based on row order, screen position, or a number.
  const groups=new Map();
  for(const item of out){
    const name=canonical(item.label);
    if(!groups.has(name))groups.set(name,[]);
    groups.get(name).push(item);
  }
  for(const group of groups.values()){
    if(group.length<2)continue;
    const names=group.map(({prefix})=>prefix.map(p=>p.text).join(" "));
    if(!names.every(s=>/^[\p{L}][\p{L} -]{1,39}$/u.test(s))||
       new Set(names.map(canonical)).size!==group.length)continue;
    group.forEach((v,i)=>{v.context=names[i]});
  }
  return out;
}

// Keep normalized geometry and keyed labels only. Reconstruct every returned
// coordinate and value from the live observation, including after a resize.
function hudFields({region,words=[],layout},game){
  if(layout.truncated)return [];
  const found=new Map(),duplicates=new Set(),classified=new Set();
  function add(kind,label,area,ref,start){
    const name=canonical(label);
    if(name.length<2||!inFrame(area,region))return;
    const id=key(game+"\0hud\0"+kind+"\0"+name+(ref.context?"\0"+canonical(ref.context):""));
    if(found.has(id))duplicates.add(id);
    const box=normalize(local(area,region),region.width,region.height);
    const left=ref.context?Math.max(0,Math.floor(10000*start/region.width)):undefined;
    if(rect(box)&&(left===undefined||left<box[0]))found.set(id,{id,box,kind,ref,...(left===undefined?{}:{left})});
  }
  for(const e of layout.elements){
    if(!hudKinds.includes(e.kind))continue;
    classified.add(canonical(e.label));
    if(e.ambiguous||!e.id)continue;
    add(e.kind,e.label,e,{element:e.id});
  }
  for(const {prefix,...item} of meters(words,region)){
    if(!classified.has(canonical(item.label)))add("reading",item.label,item.region,item,prefix[0]?.x);
  }
  return [...found.values()].filter(f=>!duplicates.has(f.id))
    .sort((a,b)=>hudKinds.indexOf(a.kind)-hudKinds.indexOf(b.kind)).slice(0,maxAnchors);
}

// Width can change as a counter gains digits, while its starting point
// and line height must remain stable.
function sameField(a,b){
  return close([a[0],a[1],a[3]],[b[0],b[1],b[3]],120)&&Math.abs(a[2]-b[2])<=Math.max(120,b[2]*0.4);
}
function studyHud(s,frame,game,now){
  const current=hudFields(frame,game);
  const old=s.hud&&fresh(s.hud,now)?s.hud.rows:[];
  const fields=[],rows=[];
  for(const {ref,id,box,kind,left} of current){
    const prior=old.find(r=>r.id===id&&r.kind===kind);
    const steady=prior&&sameField(box,prior.box);
    const confirmed=!!(steady&&(prior.confirmed||frame.fresh));
    rows.push({id,box:steady?prior.box:box,kind,confirmed,...(left===undefined?{}:{left})});
    if(confirmed)fields.push(ref);
  }
  const pending=rows.length-fields.length;
  const dirty=frame.fresh&&!!(rows.length||s.hud)&&
    (!s.hud||!fresh(s.hud,now)||now-s.hud.at>=day||JSON.stringify(rows)!==JSON.stringify(old));
  if(dirty)s.hud={rows,at:now};
  return {dirty,hud:rows.length?{state:pending?fields.length?"partial":"learning":"ready",pending,fields}:undefined};
}

// Reader hints are for one known, current-patch scene only. An explicit
// request may use a smaller crop for meters, never as an input observation.
export function meterPlan(screenId,region,language,io) {
  const now=Date.now(),{data}=load(io.profiles);
  const s=data?.screens.find(x=>x.id===screenId&&x.patch===io.patch&&x.lang===language);
  if(!s?.hud||s.tab||!validPrint(s.visual)||!fresh(s.hud,now)||!usableScene(s,now)||
     !close(s.area,normalize(region,io.width,io.height),20))return;
  const rows=s.hud.rows.filter(r=>r.confirmed&&["reading","resource"].includes(r.kind));
  if(!rows.length)return;
  const boxes=rows.map(r=>absolute(r.box,region));
  const x=Math.max(region.x,Math.min(...boxes.map((b,i)=>rows[i].left===undefined?b.x-b.height:
    region.x+Math.floor(rows[i].left*region.width/10000)-b.height)));
  const pad=rows.some(r=>r.left!==undefined)?0.5:1;
  const y=Math.max(region.y,Math.min(...boxes.map(b=>b.y-Math.ceil(b.height*pad))));
  const right=Math.min(region.x+region.width,Math.max(...boxes.map(b=>b.x+b.width+3*b.height)));
  const bottom=Math.min(region.y+region.height,Math.max(...boxes.map(b=>b.y+b.height+Math.ceil(b.height*pad))));
  const box={x,y,width:right-x,height:bottom-y};
  if(!inFrame(box,region)||box.width*box.height>=region.width*region.height*0.7)return;
  return {box,visual:s.visual,match(frame){
    const live=hudFields(frame,io.profiles.game);
    const fields=[];
    for(const row of rows){
      const current=live.find(f=>f.id===row.id);
      if(!current)return;
      const item=current.ref.element?frame.layout.elements.find(e=>e.id===current.ref.element):current.ref;
      const {x,y,width,height}=item.region??item;
      const area={x,y,width,height};
      const pos=normalize(local(area,region),region.width,region.height);
      // Avoid reading a plausible-looking prefix when a growing value is
      // clipped by the narrower crop. A full study can then relocate it.
      if(!item.value||!sameField(pos,row.box)||
         x<=box.x+1||y<=box.y+1||x+width>=right-1||y+height>=bottom-1)return;
      fields.push({kind:row.kind,label:item.label,value:item.value,region:area,...(item.context?{context:item.context}:{})});
    }
    return fields;
  }};
}

// Host-only evidence, never a command or an input target. The host verifies
// the outcome of each distinct interaction before supplying an observation.
export function binding({mode,scheme,context,action,gesture,success},io){
  if(![scheme,context,action].every(slug)||!["lookup","observe"].includes(mode))
    throw Error("Invalid binding scope or mode");
  const allowed=/^gamepad(?:\.|$)/.test(scheme)?pad:mouse;
  if(mode==="observe"&&(!allowed.includes(gesture)||typeof success!=="boolean"))
    throw Error("Invalid binding gesture or verification");
  const {profiles,patch}=io;
  if(!profiles||!token(patch))return {state:"disabled"};
  const {data,revision,warning}=load(profiles);
  if(warning)return {state:"unavailable",warning};
  const id=key([profiles.game,patch,scheme,context,action].join("\0")),now=Date.now();
  const rows=(data.bindings??[]).filter(b=>fresh(b,now));
  let row=rows.find(b=>b.id===id&&allowed.includes(b.gesture));
  if(mode==="observe"&&(success||row)){
    const bindings=rows.filter(b=>b.id!==id);
    const count=row?.gesture===gesture?Math.min(row.count+1,255):1;
    row=success?{id,gesture,count,at:now}:undefined;
    if(row)bindings.unshift(row);
    io.check?.();
    const saved=profiles.commit(revision,{...data,bindings:bindings.slice(0,maxBindings)});
    if(!saved.ok)return {state:"unavailable",warning:saved.warning};
    io.maintain?.();
  }
  return row?{state:row.count>=2?"confirmed":"observed",gesture:row.gesture,count:row.count}:{state:"unknown"};
}

const usableScene=(s,now)=>!s.review&&(!s.taught||usable(s,now));
function present(r,live){
  const {action,to,effect,samples}=r;
  const fields=r.fields.map(id=>live?.get(id)?.ref).filter(Boolean);
  return {action,to,effect,samples,confirmed:samples>=2&&(!live||fields.length===r.fields.length),
    ...(fields.length?{fields}:{})};
}
function actions(screens,s,now,live){
  if(!s.actions?.length||!usableScene(s,now))return [];
  return s.actions.filter(r=>fresh(r,now)&&screens.some(d=>d.id===r.to&&d.patch===s.patch&&
    d.lang===s.lang&&usableScene(d,now))).map(r=>present(r,live));
}

// Action names are supplied by the caller, never inferred from OCR. The
// observation is evidence about the result, not proof that input happened.
function observeAction(arg,source,screens,s,frame,live,io,now){
  if(arg.mode!=="study"||!actionName(arg.query)||arg.refresh||!source||
    arg.after!==source.hash||source.patch!==s.patch||now<source.at||now-source.at>=60000)return;
  const from=screens.find(t=>t.id===source.id&&t.patch===s.patch&&t.lang===s.lang);
  if(!from||!usableScene(from,now)||!usableScene(s,now))return;
  const fields=[];
  if(from===s&&source.hash!==frame.hash){
    const before=readings(source.layout,source.anchors,io.profiles.game);
    for(const [id,v] of live)if(before.has(id)&&before.get(id).value!==v.value)fields.push(id);
    fields.sort().splice(8);
  }
  const effect=from!==s?"scene":fields.length?"fields":source.hash===frame.hash?"unchanged":"pixels";
  const action=arg.query;
  const old=from.actions?.find(r=>r.action===action&&fresh(r,now));
  const same=old?.to===s.id&&old.effect===effect&&old.fields.join()===fields.join();
  const row={action,to:s.id,effect,fields,at:now,samples:same?Math.min(255,old.samples+1):1};
  from.actions=[row,...(from.actions??[]).filter(r=>r.action!==action&&fresh(r,now))].slice(0,8);
  from.used=now;
  return present(row,live);
}

export function recall({query="",limit=12,detail=false},io) {
  if(!io.profiles)return {state:"disabled"};
  const {data,warning}=load(io.profiles);
  if(warning)return {state:"unavailable",warning};
  const now=Date.now(),q=query.toLowerCase().trim();
  const current=s=>s.patch===io.patch?actions(data.screens,s,now):[];
  const candidates=data.screens.filter(s=>!q||[s.name,s.id,...s.facts.map(f=>f.key),...s.anchors.map(a=>a.name),...current(s).map(a=>a.action)]
    .some(term=>term.toLowerCase().includes(q)));
  candidates.sort((a,b)=>Number(b.patch===io.patch)-Number(a.patch===io.patch)||b.used-a.used);
  return {state:"index",count:candidates.length,screens:candidates.slice(0,Math.min(32,limit)).map(s=>({
    ...brief(s,io.patch,now),language:s.lang,
    ...(s.patch===io.patch?{region:absolute(s.area,{x:0,y:0,width:io.width,height:io.height}),
      next:route(data.screens,s,now),...(s.actions?.length?{actions:current(s)}:{}),...(usable(s,now)&&!s.review?{
      topics:s.facts.map(f=>f.key),anchors:s.anchors.map(a=>a.name),
      ...(detail&&q?{unverifiedHints:s.facts}:{})}:{})}:{})
  }))};
}

function merge(old,added,field,max){
  const map=new Map(old.map(o=>[o[field],o]));
  for(const item of added){ map.delete(item[field]);map.set(item[field],item) }
  return [...map.values()].slice(-max);
}
function inFrame(box,r) {
  return box&&[box.x,box.y,box.width,box.height].every(Number.isSafeInteger)&&
    box.x>=r.x&&box.y>=r.y&&box.width>=4&&box.height>=4&&
    box.x+box.width<=r.x+r.width&&box.y+box.height<=r.y+r.height;
}
function readValue(words,region,box) {
  const b=local(box,region);
  return words.filter(({bbox:v})=>{
    const x=v.x+v.width/2,y=v.y+v.height/2;
    return x>=b.x&&x<b.x+b.width&&y>=b.y&&y<b.y+b.height;
  }).map(w=>w.text).join(" ").slice(0,144);
}
async function inspect(s,png,region,words,io) {
  if(!s.anchors.length)return [];
  const boxes=s.anchors.map(a=>absolute(a.box,region));
  const {marks}=await fingerprints(png,{sharp:io.sharp,boxes:boxes.map(b=>local(b,region))});
  return s.anchors.map((a,i)=>{
    const score=similarity(a.visual,marks[i]);
    if(score<0.85)return {name:a.name,status:"recheck"};
    const readout=a.readout?absolute(a.readout,region):boxes[i];
    const value=readValue(words,region,readout);
    return {name:a.name,status:"matched",region:boxes[i],...(a.readout?{readout}:{}),...(value?{text:value}:{})};
  });
}
async function teach(lesson,s,frame,io,now) {
  const {name="",facts=[],anchors=[]}=lesson??{};
  if((!name&&!anchors.length&&!facts.length)||(name&&!str(name,64))||!list(facts,maxFacts,fact)||
    !list(anchors,maxAnchors,a=>str(a?.name,48)&&inFrame(a.region,frame.region)&&(!a.readout||inFrame(a.readout,frame.region))))
    throw Error("Expected a screen name, short facts or visible named regions");
  const boxes=anchors.map(a=>local(a.region,frame.region));
  const {marks}=boxes.length?await fingerprints(frame.png,{sharp:io.sharp,boxes}):{marks:[]};
  if(marks.some(v=>!validPrint(v)))throw Error("Blank landmark. Select a distinct visual region.");
  const coords=b=>normalize(b,frame.region.width,frame.region.height);
  const named=anchors.map(({name,readout},i)=>({name,visual:marks[i],box:coords(boxes[i]),
    ...(readout?{readout:coords(local(readout,frame.region))}:{})}));
  if(!usable(s,now)){s.facts=[];s.anchors=[]}
  if(name)s.name=name;
  s.facts=merge(s.facts,facts.map(({key,value})=>({key,value})),"key",maxFacts);
  s.anchors=merge(s.anchors,named,"name",maxAnchors);
  s.taught=now;
  s.seen=2;
}

// Observe in the same request as OCR. A lesson is valid only for a recent
// matching observation, in the same process, region, language and build.
export async function orient(arg,frame,io,prior,source){
  const {profiles,patch}=io,now=Date.now(),teaching=arg.mode==="learn";
  if(!profiles||!patch)return {state:"disabled"};
  if(teaching&&(!arg.after||arg.after!==prior?.hash||now-prior.at>120000||
     prior.patch!==patch||!prior.id))throw Error("Study this screen again before teaching");
  const snapshot=load(profiles);
  if(snapshot.warning)return {state:"unavailable",warning:snapshot.warning};
  const {screens}=snapshot.data;
  const desc=frame.description;
  if(!rect(desc.area)||(!desc.visual&&desc.tokens.length<3))return {state:"insufficient"};
  const {screen,evidence,previous,ambiguous}=find(screens,desc,patch);
  if(ambiguous)return {state:"ambiguous"};
  if(teaching) {
    // Counters can tick while the agent is writing the lesson. Require a
    // strong match against the original observed frame, not just its template.
    const same=arg.after===frame.hash;
    const proof=!same&&prior.description?compare(desc,prior.description):null;
    const stable=proof&&proof.placed>=3&&proof.labels>=0.9&&proof.visual>=0.92;
    if(!screen||prior.id!==screen.id||(!same&&!stable))
      throw Error("Screen changed. Study the current region before teaching");
  }
  if(arg.refresh&&arg.mode!=="study")throw Error("Refresh requires study mode");
  const s=screen??{...desc,id:randomBytes(8).toString("hex"),patch,seen:1,used:now,taught:0,name:"",facts:[],anchors:[],next:[]};
  let dirty=!screen||now-s.used>=day;
  if(!screen)screens.push(s);
  if(screen&&s.seen===1){s.seen=2;dirty=true}
  if(arg.refresh){
    Object.assign(s,desc,{taught:0,facts:[],anchors:[],seen:1,next:[],actions:[]});
    delete s.hud;
    for(const from of screens){
      if(from.patch!==patch)continue;
      from.next=from.next.filter(id=>id!==s.id);
      if(from.actions)from.actions=from.actions.filter(r=>r.to!==s.id);
    }
    dirty=true;
  }
  if(teaching){await teach(arg.lesson,s,frame,io,now);dirty=true}
  // These are observed adjacencies, never instructions to click or a statement
  // about the input which caused the transition.
  if(!arg.refresh&&prior?.id&&prior.id!==s.id&&prior.patch===patch&&now-prior.at<60000){
    const from=screens.find(t=>t.id===prior.id&&t.patch===patch);
    if(from&&!from.next.includes(s.id)){
      from.next=[s.id,...from.next].slice(0,8);
      dirty=true;
    }
  }
  s.used=now;
  const active=usable(s,now);
  const anchors=active?await inspect(s,frame.png,frame.region,frame.words,io):[];
  const review=anchors.some(a=>a.status==="recheck")||(s.taught>0&&!active);
  if(!!s.review!==review){s.review=review;dirty=true}
  const observed=arg.mode==="study"&&!review?studyHud(s,frame,profiles.game,now):undefined;
  if(observed?.dirty)dirty=true;
  const live=arg.mode==="study"?readings(frame.layout,anchors,profiles.game):undefined;
  const feedback=observeAction(arg,source,screens,s,frame,live,io,now);
  if(feedback)dirty=true;
  const hints=live?actions(screens,s,now,live):[];
  const result={state:teaching?"learned":arg.refresh?"refreshed":previous?"patch":review?"review":
      screen?"known":"new",...tags(s),...(previous?{previous:{id:previous.id}}:{}),
    ...(evidence?{evidence:{visual:evidence.visual,labels:evidence.labels,placed:evidence.placed}}:{}),
    ...(active&&anchors.length?{anchors}:{}),...(active&&!review&&s.facts.length?{facts:s.facts}:{}),
    ...(observed?.hud?{hud:observed.hud}:{}),
    ...(feedback?{feedback}:{}),...(hints.length?{actions:hints}:{}),
    ...(s.next.length?{observedNext:route(screens,s,now)}:{})};
  if(dirty) {
    const keep=screens.filter(q=>q.id!==s.id).sort((a,b)=>b.used-a.used).slice(0,maxScreens-1);
    if(!validScreen(s))throw Error("Invalid game memory");
    io.check?.();
    const saved=profiles.commit(snapshot.revision,{...snapshot.data,screens:[s,...keep]});
    if(!saved.ok)return {state:"unavailable",warning:saved.warning};
    io.maintain?.();
  }
  return result;
}
