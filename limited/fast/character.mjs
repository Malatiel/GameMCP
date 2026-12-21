// Per-character numeric observations, separate from reusable screen lessons.
// The caller chooses a local alias after checking the active character. The alias
// and OCR labels are hashed. No game names, raw OCR, screenshots or inputs here.
import {createHash} from "node:crypto";

const digest=value=>createHash("sha256").update(value).digest("hex").slice(0,24);
const slug=s=>typeof s==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(s)&&
  !["constructor","prototype"].includes(s);
const token=s=>typeof s==="string"&&/^[a-f0-9]{24}$/.test(s);
const number=n=>Number.isFinite(n)&&Math.abs(n)<1e12;
const scalar=v=>number(v)||typeof v==="boolean";
const language=s=>["ru-RU","en-US"].includes(s);
const size=n=>Number.isInteger(n)&&n>0&&n<=32767;
const rect=(b,w,h)=>Array.isArray(b)&&b.length===4&&
  b.slice(0,2).every(p=>Number.isInteger(p)&&p>=0)&&size(b[2])&&size(b[3])&&
  b[0]+b[2]<=w&&b[1]+b[3]<=h&&b[2]*b[3]<=524288;
const unique=(arr,limit,id,valid)=>Array.isArray(arr)&&arr.length<=limit&&arr.every(valid)&&
  new Set(arr.map(x=>x[id])).size===arr.length;
const maxChars=8,maxPanels=12,maxFields=24,ttl=30*86400000,fresh=300000;

function validPanel(p) {
  return slug(p?.panel)&&language(p.lang)&&token(p.session)&&size(p.width)&&size(p.height)&&
    Number.isSafeInteger(p.at)&&p.at>0&&p.fields?.length>0&&
    unique(p.fields,maxFields,"key",f=>slug(f?.key)&&rect(f.box,p.width,p.height)&&
      token(f.pixels)&&(f.label===""||token(f.label))&&
      (f.value===null||(f.label?number(f.value):scalar(f.value))));
}

function definition(field,io,salt) {
  const {key,region:r,label,value}=field??{};
  const box=[r?.x,r?.y,r?.width,r?.height];
  if(!slug(key)||!rect(box,io.width,io.height)||((label===undefined)===(value===undefined)))
    throw Error("Supply one character field label or value, with its current region");
  if(label===undefined){
    if(!scalar(value))throw Error("Invalid character value");
    return {key,box,label:"",value};
  }
  if(typeof label!=="string"||label.length>64||label!=="#"&&!/[\p{L}]/u.test(label)||/[\p{C}\d]/u.test(label))
    throw Error("Expected a stable, non-numeric label");
  return {key,box,label:labelId(salt,label)};
}

function labelId(salt,text){
  return digest(salt+"\0"+text.normalize("NFKC").toLowerCase().trim().replace(/[:：]+$/u,"").replace(/\s+/gu,""));
}

// Require a tight region containing one complete labelled row and one scalar.
// Reject ambiguous amounts and secondary counters instead of taking the first.
function parse(words,salt,label,lang){
  if(!words.length||words.length>32)return null;
  const parts=words.map(w=>({text:w.text,b:w.bbox??w})).sort((a,b)=>a.b.x-b.b.x);
  const mid=b=>b.y+b.height/2;
  const first=parts[0].b;
  if(parts.some(({b,text})=>typeof text!=="string"||text.length>128||
    !Number.isFinite(b.x)||!Number.isFinite(mid(b))||!(b.height>0)||
    Math.abs(mid(first)-mid(b))>0.6*Math.max(first.height,b.height)))return null;
  let row=parts.map(p=>p.text).join(" ").normalize("NFKC").trim().replace(/\s+/gu," ").replace(/−/g,"-");
  // "#" explicitly selects a numeric-only cell (e.g. a coin counter).
  if(label===labelId(salt,"#")){
    if(!/^[+\-]?\d/.test(row))return null;
    row="#"+row;
  }
  const match=/^([^\d+\-]+?)[ ]*([+\-]? *(?:\d{1,12}|\d{1,3}(?: \d{3}){1,3})(?:[.,]\d{1,6})?) *%?$/u.exec(row);
  if(!match||labelId(salt,match[1])!==label)return null;
  // The grouping and decimal marks of "1,234" in English are ambiguous.
  if(lang==="en-US"&&match[2].includes(","))return null;
  const value=Number(match[2].replace(/ /g,"").replace(",","."));
  return number(value)?value:null;
}

async function observe(crop,box,io,salt,label,lang,stats){
  if(box[2]>1536||box[3]>384)return null;
  // Windows OCR often drops small labels at native resolution. Two different
  // scales must agree before a changed value becomes available to the caller.
  let previous;
  for(const scale of [2,3]){
    io.check?.();
    const zoom=io.sharp(crop).resize(Math.min(3840,box[2]*scale));
    const counter=label===labelId(salt,"#")&&box[2]<=80&&box[3]<=52;
    let png,prefix;
    if(counter){
      // Some Windows OCR builds ignore isolated glyphs. Supply a constant,
      // digit-free context on the left. It never covers any source pixels.
      prefix=lang==="ru-RU"?"Итог":"Total";
      const height=Math.max(120,box[3]*scale+24),mid=height/2;
      const head=Buffer.from(`<svg width="155" height="${height}"><text x="5" y="${mid+15}" fill="white" font-size="46">${prefix}</text></svg>`);
      const cell=await zoom.greyscale().threshold(scale===2?125:150).png().toBuffer();
      png=await io.sharp({create:{width:190+box[2]*scale,height,channels:3,background:"black"}})
        .composite([{input:head,top:0,left:0},{input:cell,top:Math.floor(mid-box[3]*scale/2),left:155}])
        .png().toBuffer();
    }else png=await zoom.png().toBuffer();
    stats.ocr++;
    let words=await io.ocr(png,lang);
    if(counter){
      const first=words.filter(w=>w.bbox?.x<155);
      if(first.length!==1||first[0].text!==prefix)return null;
      words=words.filter(w=>w.bbox?.x>=155);
    }
    const value=parse(words,salt,label,lang);
    if(value===null||previous!==undefined&&value!==previous)return null;
    previous=value;
  }
  return previous;
}

function bounds(fields){
  const x=Math.min(...fields.map(f=>f.box[0])),y=Math.min(...fields.map(f=>f.box[1]));
  return {x,y,width:Math.max(...fields.map(f=>f.box[0]+f.box[2]))-x,
    height:Math.max(...fields.map(f=>f.box[1]+f.box[3]))-y};
}

function snapshot({fields}){
  const known=fields.filter(f=>f.value!==null);
  return {values:Object.fromEntries(known.map(f=>[f.key,f.value])),
    agent:known.filter(f=>!f.label).map(f=>f.key),unresolved:fields.filter(f=>f.value===null).map(f=>f.key)};
}

export async function character(arg,io){
  const {id,panel,fields,scheme="keyboard-mouse"}=arg.character??{};
  const {profiles,width,height,patch,scope}=io,lang=arg.language??"ru-RU";
  if(!profiles||!patch||!scope)return {state:"disabled"};
  if(!slug(id)||!slug(scheme)||!/^(keyboard-mouse|gamepad)(?:\.[a-z0-9_-]+)*$/.test(scheme)||
      !language(lang)||!size(width)||!size(height)||
      (panel===undefined?(fields!==undefined||arg.refresh):!slug(panel)))
    throw Error("Expected character alias and optional panel");
  // Preserve existing mouse profiles and keep controller layouts independent.
  const identity=[profiles.game,patch,id];
  if(scheme!=="keyboard-mouse")identity.push(scheme);
  const key=digest(JSON.stringify(identity)),session=digest(scope);
  const stamp=Date.now();
  const {data:raw,revision,warning}=profiles.read();
  const data=raw??{schema:1,screens:[]},chars=data.characters??[];
  if(warning||data.schema!==1||!Array.isArray(data.screens)||
    !unique(chars,maxChars,"id",c=>token(c?.id)&&unique(c.panels,maxPanels,"panel",validPanel)))
    return {state:"unavailable",warning:warning??"Malformed character profile"};
  const keep=chars.map(c=>({id:c.id,panels:c.panels.filter(p=>stamp>=p.at&&stamp-p.at<ttl)}))
    .filter(c=>c.panels.length);
  const panels=keep.find(c=>c.id===key)?.panels??[];
  const matches=p=>p.width===width&&p.height===height&&p.lang===lang;
  const stale=p=>!matches(p)||session!==p.session||stamp-p.at>=fresh;
  if(!panel)return panels.length?{state:"cached",panels:panels.map(p=>({
    panel:p.panel,ageMs:stamp-p.at,stale:stale(p),...snapshot(p)}))}:{state:"unknown"};
  const old=panels.find(p=>p.panel===panel);
  if(!fields&&!old)return {state:"unknown"};
  if(!fields&&!matches(old))return {state:"relearn"};
  const defs=fields===undefined?[]:fields;
  if((fields!==undefined&&!defs.length)||!unique(defs,maxFields,"key",f=>slug(f?.key)))
    throw Error("Invalid or duplicate character fields");
  const same=old&&matches(old);
  const prior=new Map(old?.fields.map(f=>[f.key,f]));
  const plan=new Map();
  if(same)for(const {key,box,label} of old.fields)plan.set(key,{key,box,label});
  for(const f of defs)plan.set(f.key,definition(f,io,key));
  if(plan.size>maxFields)throw Error("Too many character fields for this panel");

  // A single frame keeps changing values consistent across the panel.
  const rows=[...plan.values()],area=bounds(rows);
  io.check?.();
  const png=await io.read(area);
  const {data:pixels,info}=await io.sharp(png).removeAlpha().raw().toBuffer({resolveWithObject:true});
  if(info.width!==area.width||info.height!==area.height)throw Error("Character frame size changed");
  const rawInfo={width:area.width,height:area.height,channels:info.channels};
  const next={panel,width,height,lang,at:stamp,session,fields:[]};
  const changed={},removed=[],visual=[],review=[],stats={fields:plan.size,hits:0,ocr:0};
  for(const field of rows){
    io.check?.();
    const {key:name,box,label}=field,prev=prior.get(name);
    const [x,y,w,h]=box;
    const crop=await io.sharp(pixels,{raw:rawInfo}).extract({left:x-area.x,top:y-area.y,width:w,height:h}).png().toBuffer();
    const hash=digest(crop);
    const hit=same&&!arg.refresh&&!stale(old)&&prev?.pixels===hash&&prev.label===label&&
      prev.value!==null&&box.every((v,i)=>v===prev.box[i]);
    let value;
    if(field.value!==undefined)value=field.value;
    else if(hit){value=prev.value;stats.hits++}
    else value=label?await observe(crop,box,io,key,label,lang,stats):null;
    next.fields.push({key:name,box,label,pixels:hash,value});
    if(value===null){
      if(review.length<4){visual.push(name);review.push(crop)}
      if(prev&&prev.value!==null)removed.push(name);
    }else if(!same||prev?.value!==value)changed[name]=value;
    prior.delete(name);
  }
  for(const f of prior.values())if(f.value!==null)removed.push(f.key);
  const {values,agent,unresolved}=snapshot(next);
  const state=unresolved.length?"review":!same?"ready":removed.length||Object.keys(changed).length?"delta":"unchanged";
  io.check?.();
  // Limit file churn on rapid polling. All fields are still checked live.
  if(!same||stale(old)||stamp-old.at>=30000||JSON.stringify(old.fields)!==JSON.stringify(next.fields)){
    const updated={id:key,panels:[next,...panels.filter(p=>p.panel!==panel)].slice(0,maxPanels)};
    const characters=[updated,...keep.filter(c=>c.id!==key)].slice(0,maxChars);
    const saved=profiles.commit(revision,{...data,characters});
    if(!saved.ok)return {state:"unavailable",warning:saved.warning};
    io.maintain?.();
  }
  return {state,panel,changed,removed,unresolved,agent,stats,visual,review,...(arg.detail?{values}:{})};
}
