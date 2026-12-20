// The host owns the volatile frame cache. Durable scene summaries have a
// separate identity independent of process lifetime. Neither authorizes input.
import {createHash} from "node:crypto";
import {discover} from "./layout.mjs";
import {describeFrame,orient,meterPlan} from "./knowledge.mjs";
import {fingerprints,similarity} from "./fingerprints.mjs";
import {anchorTransform} from "./geometry.mjs";

const digest=(...parts)=>parts.reduce((h,v)=>h.update(v),createHash("sha256")).digest("hex").slice(0,24);
const age=15*60*1000;
const cap=24;

function session(io,category) {
  const {scope,width,height,version,store}=io;
  const key=digest(JSON.stringify([scope,width,height,version,io.profiles?.game,io.patch,category]));
  if(!scope || !store)return {key,save(){}};
  const now=performance.now();
  for(const [k,v] of store) if(now-v.seen>age)store.delete(k);
  return {key,old:store.get(key),save(data){
    io.check?.();
    store.delete(key);
    store.set(key,{...data,seen:performance.now()});
    while(store.size>cap)store.delete(store.keys().next().value);
  }};
}

// Match only a current unique label of the same kind at a nearby position.
// Duplicate labels and disappearing controls must never become click targets.
function annotate(elements,previous,key) {
  const ids=elements.map(e=>digest(key,e.kind,"\0",e.label.normalize("NFKC").toLowerCase().replace(/\s+/gu," ").trim()));
  const seen=new Set(),duplicates=new Set();
  for(const id of ids) {
    if(seen.has(id))duplicates.add(id);
    seen.add(id);
  }
  return elements.map((e,i)=>{
    const id=ids[i].slice(0,12);
    if(duplicates.has(ids[i]))return {...e,ambiguous:true};
    const prior=previous?.find(p=>p.id===id);
    const near=prior && Math.abs(e.x-prior.x)<=Math.max(12,e.width/4) &&
      Math.abs(e.y-prior.y)<=Math.max(12,e.height/2);
    return {...e,id,...(near?{known:true}:{})};
  });
}

function diff(prev,next){
  if(!prev || prev.truncated || next.truncated ||
    [...prev.elements,...next.elements].some(e=>!e.id))return;
  const known=new Map(prev.elements.map(e=>[e.id,e]));
  const changed=[];
  for(const e of next.elements){
    const old=known.get(e.id);
    if(!old||["label","value","x","y","width","height"].some(key=>e[key]!==old[key]))
      changed.push(e);
    known.delete(e.id);
  }
  return {changed,removed:[...known.keys()]};
}

async function decodeLayout(png,r,io,language,limit,key,previous){
  let words=[];
  const ocr=async(buf,lang)=>{
    const read=await io.ocr(buf,lang);
    if(io.profiles||io.captureWords){
      const scale=Math.min(1,3840/Math.max(r.width,r.height));
      words=read.filter(w=>typeof w.text==="string"&&w.bbox).slice(0,768).map(({text,bbox:b})=>({
        text:text.slice(0,80),bbox:{x:b.x/scale,y:b.y/scale,width:b.width/scale,height:b.height/scale}
      }));
    }
    return read;
  };
  if(io.wordsOnly){
    await ocr(png,language);
    return {words,layout:{elements:[],truncated:false}};
  }
  const found=await discover(png,{...io,ocr,language,limit,width:r.width,height:r.height});
  const elements=found.elements.map(e=>({...e,x:e.x+r.x,y:e.y+r.y}));
  return {words,layout:{...found,elements:annotate(elements,previous,key)}};
}

// Resolve a set of single-word landmarks on the same panel, for any game.
// Relative coordinates come from the earlier observation, not an item list.
function fitPanel({landmarks,areas=[]},words,r,io){
  if(words.length>=768)return;
  const ids=new Set(),located=[];
  for(const {label,ref} of landmarks){
    const name=label.toLowerCase();
    const found=words.filter(w=>w.text.toLowerCase()===name);
    if(found.length!==1||ids.has(name))return;
    ids.add(name);
    const b=found[0].bbox;
    located.push({label,ref,seen:{x:Math.round(b.x+b.width/2)+r.x,y:Math.round(b.y+b.height/2)+r.y}});
  }
  if(landmarks.every(l=>!l.ref)&&!areas.length)return {located};
  if(landmarks.some(l=>!l.ref)||located.length<2)return;
  try{
    const fit=anchorTransform(io,located);
    return {located,scale:fit.scale,areas:areas.map(a=>fit.region(a))};
  }catch{return}
}

// Coloured lettering on a similarly bright background can vanish in grey.
// Only try a small, strongly chromatic foreground when both reads were empty.
async function colourText(png,io,r,language){
  const raw=await io.sharp(png).removeAlpha().toColourspace("srgb").raw().toBuffer();
  const size=r.width*r.height;
  if(raw.length!==size*3)return [];
  const hist=[0,0,0];
  for(let i=0;i<raw.length;i+=3){
    const sum=raw[i]+raw[i+1]+raw[i+2];
    for(let k=0;k<3;k++)if(3*raw[i+k]-sum>=190)hist[k]++;
  }
  const choices=hist.map((n,k)=>({n,k})).filter(({n})=>n>=Math.max(20,size/1000)&&n<size/4);
  if(choices.length!==1)return [];
  const row=[-.5,-.5,-.5];
  row[choices[0].k]=1;
  io.check?.();
  const text=await io.sharp(png).resize(r.width*3,r.height*3,{fit:"fill"})
    .recomb([row,row,row]).linear(2,-40).png().toBuffer();
  return io.ocr(text,language);
}

// Read-only choice between an exact observation, current text and a bounded
// preview. Never derive a click from a remembered position or from free text.
async function selectEvidence(arg,frame,profile,meta,io){
  const {region:r,png,words,layout}=frame;
  const query=arg.text?.trim().toLowerCase().replace(/\s+/gu," ");
  const base={...meta,region:r,...(profile?.id?{scene:profile.id}:{})};
  const unsafe=profile&&["review","patch","ambiguous","unavailable"].includes(profile.state);
  let why;
  if(arg.detail)why="requested";
  else if(unsafe)why=profile.state;
  else if(arg.landmarks){
    const projection=fitPanel(arg,words,r,io);
    if(projection)return {...base,state:"located",via:meta.cached?"memory":"ocr",...projection};
    why="unverified-landmarks";
  }else if(query){
    // Keep an exact requested phrase and the short current line containing it.
    // Multiple hits (including repeats on the same line) require inspection.
    const lines=[];
    for(const {text,bbox:b} of words){
      const cy=b.y+b.height/2;
      let row=lines.find(a=>Math.abs(a.cy-cy)<=Math.min(a.h,b.height)*0.45);
      if(!row){row={cy,h:b.height,parts:[]};lines.push(row)}
      row.parts.push({x:b.x,text});
    }
    const hits=[];
    for(const {parts} of lines){
      const line=parts.sort((a,b)=>a.x-b.x).map(p=>p.text).join(" ").replace(/\s+/gu," ");
      const normalized=line.toLowerCase();
      let i=normalized.indexOf(query);
      while(i!==-1){
        if(!/[\p{L}\p{N}]/u.test(normalized[i-1]??"")&&
           !/[\p{L}\p{N}]/u.test(normalized[i+query.length]??""))hits.push(line);
        i=normalized.indexOf(query,i+query.length);
      }
    }
    if(hits.length===1&&hits[0].length<=240&&words.length<768)
      return {...base,state:"found",via:meta.cached?"memory":"ocr",line:hits[0]};
    why=hits.length?"ambiguous":"missing";
  }else if(!layout.truncated&&layout.elements.length&&!layout.elements.some(e=>e.ambiguous)){
    const elements=layout.elements.map(({label,kind,value,x,y,width,height})=>({label,kind,value,x,y,width,height}));
    return {...base,state:"layout",via:meta.cached?"memory":"ocr",elements,
      ...(profile?.facts?{hints:profile.facts}:{}),...(profile?.hud?.fields?.length?{fields:profile.hud.fields}:{})};
  }else if(profile?.state==="known"&&profile.anchors?.length&&profile.anchors.every(a=>a.status==="matched")){
    return {...base,state:"anchors",via:"memory",anchors:profile.anchors,hints:profile.facts};
  }else why=layout.truncated?"truncated":layout.elements.length?"ambiguous":"unrecognized";
  const scale=Math.min(1,1200/r.width,900/r.height);
  const width=Math.max(1,Math.round(r.width*scale)),height=Math.max(1,Math.round(r.height*scale));
  const clip=scale===1?png:await io.sharp(png).resize(width,height,{fit:"fill"}).png().toBuffer();
  return {...base,state:"review",via:"vision",reason:why,preview:{width,height},review:[clip]};
}

export async function memory(arg,io) {
  const {region,language="ru-RU",limit=48,after,detail=false,mode}=arg;
  const start=performance.now();
  const r=region??{x:0,y:0,width:io.width,height:io.height};
  if(mode==="learn"&&!io.profiles)throw Error("Game profiles are disabled");
  const png=await io.read(r);
  // Avoid greyscale segmentation for direct text requests without persistent
  // scenes. Never reuse that partial observation as a measured UI layout.
  const wordsOnly=mode==="auto"&&!io.profiles&&!!(arg.text?.trim()||arg.landmarks?.length)&&Math.max(r.width,r.height)<=3840;
  const {key,old,save}=session(io,[wordsOnly?"words":"layout",language,limit,r.x,r.y,r.width,r.height,!!io.profiles]);
  const hash=digest(key,png);
  const meterId=mode==="study"&&io.profiles&&!detail&&!after&&!arg.refresh&&
    /^hud:([a-f0-9]{16})$/.exec(arg.query)?.[1];
  const plan=meterId&&meterPlan(meterId,r,language,io);
  let scene;
  if(plan){
    ({scene}=await fingerprints(png,io));
    if(similarity(scene,plan.visual)>=0.92){
      const {x,y,width,height}=plan.box;
      const crop=await io.sharp(png).extract({left:x-r.x,top:y-r.y,width,height}).png().toBuffer();
      const live=await decodeLayout(crop,plan.box,io,language,limit,key);
      const fields=plan.match({...live,region:plan.box});
      io.check?.();
      if(fields)return {state:"hud",id:meterId,fields,region:plan.box,ms:Math.round(performance.now()-start)};
    }
  }
  // The second sample must come from another capture and an independent
  // OCR pass. An exact cache hit can still serve subsequent observations.
  const auto=mode==="auto";
  const cached=old?.hash===hash&&!(mode==="study"&&(old.confirmHud||meterId||arg.refresh))&&
    !(auto&&(arg.refresh||!old.hasWords||old.confirmHud&&!arg.text));
  let layout=old?.layout,description=old?.description,words=old?.words??[];
  if(!cached) {
    ({layout,words}=await decodeLayout(png,r,auto?{...io,captureWords:true,wordsOnly}:io,language,limit,key,layout?.elements));
    if(io.profiles){
      scene??=(await fingerprints(png,io)).scene;
      description=describeFrame({layout,words,region:r,language,visual:scene},io);
    }
  }
  const frame={hash,png,description,region:r,words,layout,fresh:!cached};
  // Auto refreshes OCR only. It must not clear lessons like study/refresh.
  const profile=io.profiles?await orient(auto?{mode:"study"}:arg,frame,io,old?.prior,old?.source):undefined;
  const prior=profile?.id?{id:profile.id,hash,description,patch:io.patch,at:Date.now()}:undefined;
  // A detailed events poll may observe a destination before the caller
  // reports the action. Only a deliberate study/lesson opens a new source.
  // Do not count a replay of an unchanged before/after pair twice.
  let source=old?.source;
  if(mode==="study"||mode==="learn"||auto){
    const replay=mode==="study"&&arg.query&&after===hash;
    source=prior&&!replay&&profile.state!=="review"?
      {...prior,layout,anchors:profile.anchors}:undefined;
  }
  const confirmHud=mode==="study"||auto?!!profile?.hud?.pending:
    mode!=="learn"&&!!io.profiles&&(!cached||!!old?.confirmHud);
  const entry={hash,layout,description,words,prior,source,confirmHud,hasWords:!!io.profiles||auto||cached&&old.hasWords,
    alternate:cached?old.alternate:undefined};
  if(auto){
    let reply=await selectEvidence(arg,frame,profile,{hash,cached},io);
    // Textured labels sometimes lose the first letter. Try one higher-contrast
    // read of the same pixels. Never use a partial word or break a tie by retry.
    const absent=arg.landmarks&&arg.landmarks.some(a=>!words.some(w=>w.text.toLowerCase()===a.label.toLowerCase()));
    const duplicates=arg.landmarks?.some(a=>words.filter(w=>w.text.toLowerCase()===a.label.toLowerCase()).length>1);
    if((reply.reason==="missing"||reply.reason==="unverified-landmarks"&&absent&&!duplicates)&&
       r.width<=1280&&r.height<=720&&r.width*r.height<=350000){
      const reused=!!entry.alternate;
      if(!reused){
        const zoom=await io.sharp(png).resize(r.width*3,r.height*3,{fit:"fill"}).greyscale()
          .linear(2,-105).png().toBuffer();
        let second=await io.ocr(zoom,language);
        if(arg.text&&!words.length&&!second.length&&r.width*r.height<=120000)
          second=await colourText(png,io,r,language);
        entry.alternate=second.filter(w=>w.bbox&&typeof w.text==="string").slice(0,768).map(({text,bbox:b})=>({
          text:text.slice(0,80),bbox:{x:b.x/3,y:b.y/3,width:b.width/3,height:b.height/3}
        }));
      }
      reply=await selectEvidence(arg,{...frame,words:entry.alternate},profile,{hash,cached:reused,retry:true},io);
    }
    io.check?.();
    save(entry);
    return {...reply,ms:Math.round(performance.now()-start)};
  }
  save(entry);
  const summary={hash,cached,ms:Math.round(performance.now()-start),...(profile?{profile}:{})};
  if(mode==="study"||mode==="learn"){
    const unfamiliar=!profile||!["known","learned"].includes(profile.state);
    const preview=mode==="study"&&(unfamiliar||detail);
    const width=Math.min(r.width,1400),height=Math.max(1,Math.round(r.height*width/r.width));
    const review=preview?[await io.sharp(png).resize(width,height,{fit:"fill"}).png().toBuffer()]:[];
    return {state:mode,...summary,...layout,region:r,...(preview?{review,preview:{width,height}}:{}),
      ms:Math.round(performance.now()-start)};
  }
  if(hash===after)return {state:"unchanged",hash,cached,ms:summary.ms,
    ...(profile&&profile.state!=="known"?{profile}:{})};
  if(!detail && after && after===old?.hash) {
    const delta=diff(old.layout,layout);
    if(delta)return {state:"delta",...summary,...delta};
  }
  return {state:"layout",...summary,...layout};
}

export async function rememberCards(png,io,parse) {
  const {key,old,save}=session(io,"market-ru");
  // The downscaled polling hash is NOT safe for prices. Compare the original pixels.
  const hash=digest(key,png);
  const cached=old?.hash===hash;
  const cards=cached?old.cards:await parse();
  if(cards.length && cards.every(c=>!c.issues.length))save({hash,cards});
  return {cards,cached};
}
