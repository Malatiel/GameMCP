import {createHash} from "node:crypto";
// Russian 3440×1440 market crop at (1744,115). All returned coordinates are crop-local.
// Group by baseline, not OCR line number: Windows sometimes joins the listing and seller.
function rows(words,scale) {
  const groups=[];
  for(const word of words) {
    const b=word.bbox??word, x=b.x/scale, y=(b.y+b.height/2)/scale;
    if(!Number.isFinite(y)||!Number.isFinite(x)||!word.text||x<45||x>=1130) continue;
    // Keep the entire price column separate, including the seller row. Never
    // include its raw text in a listing, log, identifier or returned lines.
    const side=x>=805;
    let group=groups.find(g=>g.side===side&&Math.abs(g.y-y)<9);
    if(!group) groups.push(group={side,y,words:[]});
    group.words.push({x,text:word.text});
  }
  return groups.sort((a,b)=>a.y-b.y).map(g=>{
    g.words.sort((a,b)=>a.x-b.x);
    return {...g,text:g.words.map(w=>w.text).join(" ").trim()};
  });
}

const compact=s=>s.toLowerCase().replace(/\s/g,"");
const levelRow=s=>/требу|уро.{0,3}ень[:.]\d/.test(compact(s));
const footer=s=>/^[~\-–—•]?[вb8][ј!\/\[l|][оo0]|[еe][хx].{1,3}[тt]/i.test(compact(s));
const exalted=s=>/[еe€\[][хx][аaм][\[.lгм-]*[тt][еeоo0]/i.test(compact(s));
function number(s,percent) {
  // Windows OCR sometimes renders "16 к" as "1 б к" and "20%" as "2096".
  // Apply the suffix repair only to percentage modifiers, never prices or fees.
  let raw=compact(s).replace(/^(наносит|на|[+•])/,"")
    .replace(/(?<=^\d)б(?=к)/,"6").replace(/(?<=^\d)з(?=к)/,"3");
  if(percent)raw=raw.replace(/^(\d{1,2})[оo](?=%)/,(_,n)=>n+"0")
    .replace(/^(\d{1,3})(?:96|[09]\/[06]|0,6)(?=[^\d%]|$)/,"$1%");
  const n=Number(raw.match(/^\d+/)?.[0]);
  return n>0&&n<=999?n:null;
}
function statKey(s,extended) {
  const v=compact(s);
  if(/к[aа]так|добавля|приспеш|убитого|всекун|приуда|вкачестве|^всего|^связан|условии|если|недавно|пока|закажд|снижение|уменьшение|снарядоватак/.test(v))return;
  if(extended){
    if(/^на[\d%/.,]+большеуронаотчар$/.test(v))return "more";
    if(/^наносит[\d%/.,]+уронаввидедополнительногоурона/.test(v)){
      if(/отмолнии$/.test(v))return "extraLight";
      if(/отхолода$/.test(v))return "extraCold";
      if(/отогня$/.test(v))return "extraFire";
      if(/хаосом$|отхаоса$/.test(v))return "extraChaos";
    }
    if(/шансакритическогоудара(длячар)?$/.test(v))return "crit";
    if(/скоростирегенерацииманы$/.test(v))return "regen";
  }
  if(/дополнительн|большеурона/.test(v))return;
  if(/увеличениеуронаотчар$/.test(v))return "spell";
  if(/скоростисо.{1,4}рениячар$/.test(v))return "cast";
  if(/увеличениеуронаотмолнии$/.test(v))return "light";
  if(/куро.{2,8}ехкамнейу.{1,3}ений(?:чар(?:молнии)?|молнии)$/.test(v))return "spellLevel";
  if(/бонусаккрит.{1,3}ескомуурону(?:отчар)?$/.test(v))return "critBonus";
  if(/ко?всемхарактеристик/.test(v))return "all";
  if(/ксиле$/.test(v))return "str";
  if(/кловкости$/.test(v))return "dex";
  if(/кинтеллекту$/.test(v))return "int";
  if(/кмаксимумуздоровья/.test(v))return "life";
  if(/сопротивлен/.test(v)){
    if(/огню/.test(v))return "fireRes";
    if(/холо/.test(v))return "coldRes";
    if(/молни/.test(v))return "lightRes";
    if(/стихи/.test(v))return "allRes";
  }
}
function amount(s) {
  return Number(s?.replace(/[Зз]/g,"3").replace(/б/g,"6").replace(/I/g,"1"))||null;
}
function field(rows,read,issues,key) {
  const values=[...new Set(rows.map(read).filter(n=>n>0))];
  if(values.length!==1){issues.push(key);return null}
  return values[0];
}

// Fingerprints are client-side deduplication hints, never authoritative trade IDs.
const fingerprint=(...parts)=>createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0,24);
function currency(s){
  if(exalted(s)||/возвышения/.test(s))return "ex";
  if(/[cс][hн][aа][oо0][sѕ]$|хаоса$/.test(s))return "chaos";
  if(/[aа][l1][cс][hн](?:[eе][mм][yу])?$|алхимии$/.test(s))return "alch";
}
function prices(lines,priceRows,issues,extended){
  const amounts=priceRows.map(g=>g.words.filter(w=>w.x>=830&&w.x<940)
    .map(w=>w.text).join("").match(/^(\d{1,3}|[ЗзбI])\s*[хx]$/i)?.[1]);
  const footers=lines.map(compact);
  const codes=new Set(footers.map(currency).filter(Boolean));
  const unsupported=footers.some(text=>/divine$|regal$|vaal$|annul$/.test(text));
  for(const g of priceRows){
    const code=currency(compact(g.text));
    if(code)codes.add(code);
  }
  const [code]=codes;
  if(codes.size!==1 || unsupported || !footers.some(currency) || (!extended&&code!=="ex"))
    issues.push("currency");
  const key=extended&&code?code:"ex";
  return {[key]:field([...amounts,...footers.map(s=>s.match(/[ј!\/\[l|][оo0](\d{1,3}|[зб])(?=[еe€\[cсaа])/)?.[1])],
    amount,issues,key)};
}
function requirements(lines,issues) {
  const result={};
  for(const [key,label] of [["reqStr","сил"],["reqDex","лов"],["reqInt","инт"]]) {
    const pattern=new RegExp("(?:^|[,;\\s])([0-9]{1,3})\\s*"+label,"i");
    if(lines.some(s=>s.toLowerCase().includes(label)))
      result[key]=field(lines,s=>amount(s.match(pattern)?.[1]),issues,key);
  }
  return result;
}

// Collapse the two OCR reads row by row. Disagreeing numeric values invalidate
// the listing instead of using the cheaper price or larger damage estimate.
export function parseCards(passes,height,{extended=false}={}) {
  const left=[],right=[];
  for(const pass of passes){
    for(const row of pass) {
      if(row.side){right.push(row);continue}
      const prev=left.find(g=>Math.abs(g.y-row.y)<9);
      if(!prev)left.push({y:row.y,v:[row.text]});
      else if(!prev.v.includes(row.text))prev.v.push(row.text);
    }
  }
  left.sort((a,b)=>a.y-b.y);
  const items=[];
  for(const anchor of left.filter(g=>g.v.some(levelRow))) {
    const {y}=anchor;
    // The title sits 60px above requirements. Rare items also have a name 85px up.
    const near=offset=>left.find(g=>Math.abs(g.y-y-offset)<10);
    // Quality on a weapon adds one line between the base and item level.
    const quality=extended&&near(-47)?.v.some(s=>/к.?честв/i.test(s));
    const shift=quality?23:0;
    const title=near(-63-shift), header=near(-86-shift);
    if(!title||title.y<12)continue;
    const end=left.find(g=>g.y>y+24&&(g.v.some(footer)||g.v.some(levelRow)));
    if(!end||!end.v.some(footer)||end.y>height-10)continue; // clipped row
    const base=title.v[0],name=(header??title).v[0],label=title.v.join(" ");
    const slot=/кольцо/i.test(label)?"ring":/амулет/i.test(label)?"amulet":
      extended&&/посох/i.test(label)&&!/боевой\s*посох/i.test(label)?"staff":undefined;
    const issues=[];
    if(!header&&(/^(жемчужное кольцо|амулет с .+)$/i.test(base)||title.y<29))issues.push("header");
    const level=field(anchor.v,s=>amount(s.match(/[:.]\s*(\d{1,2})(?=[,;\s]|$)/)?.[1]),issues,"level");
    const feeY=(y+end.y-shift)/2-(header?76:65);
    const nearRight=target=>right.filter(g=>Math.abs(g.y-target)<15);
    const price=prices(end.v,nearRight(feeY-46),issues,extended);
    const feeParts=nearRight(feeY).map(g=>g.words.filter(w=>w.x>=1010&&w.x<1120)
      .map(w=>w.text).join("").replace(/\s/g,""));
    const gold=field(feeParts,s=>amount(s.match(/^\d{3,7}$/)?.[0]),issues,"gold");
    const top=Math.max(0,Math.round((header??title).y-29)),bottom=Math.min(height,Math.round(end.y+16));
    const body=left.filter(g=>g.y>y+14&&g.y<end.y-12);
    const item={id:[slot??base,level,name,price.ex,gold].join("|"),slot,name,base,level,...price,gold,top,bottom,
      cast:0,light:0,spell:0,str:0,dex:0,int:0,all:0,life:0,fireRes:0,coldRes:0,lightRes:0,critBonus:0,spellLevel:0,
      lines:body.map(g=>g.v[0]),issues};
    if(extended){
      Object.assign(item,requirements(anchor.v,issues));
      const itemLevel=near(-23)?.v.map(s=>s.match(/[:.]\s*(\d{1,3})$/)?.[1]).find(Boolean);
      item.id=fingerprint(slot,compact(name),level,itemLevel);
      const seller=nearRight(feeY+40).flatMap(g=>g.words)
        .map(w=>compact(w.text).match(/^([\p{L}\p{N}_-]+)[#*](\d{4})$/u)).find(Boolean);
      if(seller)item.sellerKey=fingerprint(seller[1],seller[2]);
    }
    if(!slot)issues.push("base");
    let casts=0;
    for(const {v} of body){
      const keys=new Set(v.map(s=>statKey(s,extended)).filter(Boolean));
      if(keys.size>1)issues.push("stat-conflict");
      const [key]=keys;
      if(!key)continue;
      if(key==="cast")casts++;
      const percent=/Res$|^extra|^(cast|light|spell|critBonus|crit|more|regen)$/.test(key);
      const n=field(v,s=>{
        const num=number(s,percent);
        const limit=key==="spellLevel"?9:key==="life"?300:key==="cast"?60:
          ["spell","more","crit","regen"].includes(key)?300:100;
        return num<=limit?num:null;
      },issues,key);
      if(n==null) continue;
      // Searches target a double-digit explicit cast-speed roll. A missing
      // leading digit on that line must not silently lower its estimated DPS.
      if(!extended&&slot==="ring"&&key==="cast"&&casts===2&&n<10)issues.push("check-speed");
      if(key==="allRes")for(const k of ["fireRes","coldRes","lightRes"])item[k]+=n;
      else item[key]=(item[key]??0)+n;
    }
    // Searches used here include both cast-speed rolls and lightning on Pearl
    // Rings or a +levels roll on amulets. Missing a line cannot count as zero.
    if(!extended&&slot==="ring"&&(casts!==2||!item.light))issues.push("ring-mods");
    if(!extended&&slot==="amulet"&&!item.spellLevel)issues.push("spell-level");
    items.push(item);
  }
  return items;
}

export async function readCards(png,{sharp,ocr,extended=false},opts={extended}) {
  const {width,height}=await sharp(png).metadata();
  if(width<800||width>1170||height<100||height>1500)throw new Error("Unexpected market crop");
  const scaled=async scale=>{
    const pic=await sharp(png).resize(Math.round(width*scale)).greyscale().linear(2,-96).png().toBuffer();
    return rows(await ocr(pic),scale);
  };
  const [words,b]=await Promise.all([ocr(png),scaled(opts.extended?2:1.5)]);
  const passes=[rows(words,1),b];
  const result=parseCards(passes,height,opts);
  // A second scale often recovers digits lost against a blue background. Never
  // drop a disagreeing reading in favour of a majority, especially on price.
  if(opts.extended&&width>=1100&&result.some(item=>item.issues.length)){
    passes.push(await scaled(1.5));
    return parseCards(passes,height,opts);
  }
  return result;
}
