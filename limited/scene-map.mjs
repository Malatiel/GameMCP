// All rectangles are in window pixels. Object IDs identify observations only.
// The caller must independently verify a control before sending any input.
import {createHash} from "node:crypto";

const kinds=new Set(["button","tab","field","panel","resource","text","stat"]);
const right=r=>r.x+r.width,bottom=r=>r.y+r.height;
const cx=r=>r.x+r.width/2,cy=r=>r.y+r.height/2;
const clean=s=>typeof s==="string"?s.normalize("NFKC").replace(/[\p{C}\s]+/gu," ").trim():"";
const lower=s=>s.toLowerCase();
const clipped=(b,r)=>b.x<r.x||b.y<r.y||right(b)>right(r)||bottom(b)>bottom(r);
const byPosition=(a,b)=>a.y-b.y||a.x-b.x||a.width-b.width||a.height-b.height||
  (a.label<b.label?-1:a.label>b.label?1:0);
const merged=(a,b)=>({x:Math.min(a.x,b.x),y:Math.min(a.y,b.y),
  width:Math.max(right(a),right(b))-Math.min(a.x,b.x),
  height:Math.max(bottom(a),bottom(b))-Math.min(a.y,b.y),
  ...(a.ambiguous||b.ambiguous?{ambiguous:true}:{})});

function clip(b,r){
  if(!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||b.width<=0||b.height<=0)return;
  const x=Math.max(r.x,Math.floor(b.x)),y=Math.max(r.y,Math.floor(b.y));
  const width=Math.min(right(r),Math.ceil(right(b)))-x,height=Math.min(bottom(r),Math.ceil(bottom(b)))-y;
  if(width>0&&height>0)return {x,y,width,height};
}

// Keep nested text inside panels. Suppress the OCR words that already
// produced a control or reading, and a field's separate caption to its left.
function covered(p,known){
  let found=false;
  for(const e of known){
    if(cx(p)<e.x||cx(p)>=right(e)||cy(p)<e.y||cy(p)>=bottom(e))continue;
    if(e.kind==="panel"&&!lower(e.label).includes(lower(p.label)))continue;
    if(!p.ambiguous)return true;
    // The layout classifier can already have clipped this word or removed
    // control characters. Keep that uncertainty on every covering control.
    e.ambiguous=true;
    found=true;
  }
  return found;
}
function caption(p,known){
  return known.some(e=>e.kind==="field"&&right(p)<=e.x&&e.x-right(p)<=6*p.height&&
    Math.abs(cy(e)-cy(p))<0.7*p.height&&lower(p.label).replace(/:$/,"")===lower(e.label).replace(/:$/,""));
}

const scalar=/[+−-]?\s*\d+(?:[,. ]\d{3})*(?:[,.]\d+)?(?:\s*\/\s*\d+(?:[,. ]\d{3})*(?:[,.]\d+)?)?\s*%?/u.source;
const number=new RegExp("^"+scalar+"$","u");
const suffix=new RegExp("^(.+?)\\s+("+scalar+")$","u");
const prefix=new RegExp("^("+scalar+")\\s+([^\\d]+)$","u");

// Preserve the printed number and units. Locale-dependent separators and
// the semantic meaning of an unfamiliar field are for the reader to resolve.
function describe(p){
  const pair=p.label.match(/^(.+?)\s*[:=]\s*(.+)$/u)??p.label.match(suffix);
  const reversed=pair?null:p.label.match(prefix);
  const label=(pair?.[1]??reversed?.[2])?.trim();
  if(label&&/\p{L}/u.test(label)){
    const value=(pair?.[2]??reversed[1]).trim();
    return {...p,kind:"stat",label,value};
  }
  return {...p,kind:"text"};
}

function groupWords(tokens,known){
  const rows=[];
  // Use the taller glyphs to locate baselines before assigning punctuation.
  // Small marks reported by OCR should not break a phrase into extra rows.
  for(const p of tokens.sort((a,b)=>b.height-a.height||byPosition(a,b))){
    const row=rows.find(r=>Math.abs(cy(p)-r.mid)<=0.45*r.h);
    if(row)row.parts.push(p);
    else rows.push({mid:cy(p),h:p.height,parts:[p]});
  }
  const result=[];
  for(const row of rows)row.parts.sort((a,b)=>a.x-b.x||byPosition(a,b));
  for(const {parts} of rows.sort((a,b)=>a.mid-b.mid)){
    const phrases=[];
    for(const word of parts){
      const prev=phrases.at(-1);
      if(prev&&prev.label.length+1+word.label.length<=160&&
          word.x-right(prev)<=1.1*Math.max(word.height,prev.height)){
        Object.assign(prev,merged(prev,word),{label:prev.label+" "+word.label});
      }else phrases.push({...word});
    }
    for(let i=0;i<phrases.length;i++){
      const p=phrases[i],next=phrases[i+1];
      if(caption(p,known)||!/[\p{L}\p{N}]/u.test(p.label))continue;
      // Separate columns such as a label and a right-aligned numeric value.
      // In a two-column table the number may be flush with the far edge.
      // Require matching left and right margins on another row for wide gaps.
      const aligned=next&&phrases.length===2&&rows.some(row=>row.parts[0]!==parts[0]&&
        row.parts.length>1&&Math.abs(row.parts[0].x-p.x)<=p.height&&
        Math.abs(right(row.parts.at(-1))-right(next))<=next.height&&number.test(row.parts.at(-1).label));
      if(next&&(next.x-right(p)<=10*Math.max(p.height,next.height)||aligned)&&
          /\p{L}/u.test(p.label)&&(/[:=]$/u.test(p.label)||
          (number.test(next.label)&&describe(p).kind==="text"))){
        result.push({...merged(p,next),kind:"stat",label:p.label.replace(/\s*[:=]$/u,""),value:next.label});
        i++;
      }else result.push(describe(p));
    }
  }
  return result;
}

function neighbours(p,objects){
  const near={},dist={};
  function offer(key,other,d){
    if(dist[key]===undefined||d<dist[key]){
      dist[key]=d;
      near[key]=other.id;
    }else if(d===dist[key])delete near[key];
  }
  for(const q of objects){
    if(q===p)continue;
    if(q.x<=p.x&&q.y<=p.y&&right(q)>=right(p)&&bottom(q)>=bottom(p)&&
       q.width*q.height>p.width*p.height)offer("inside",q,q.width*q.height);
    if(Math.min(bottom(q),bottom(p))-Math.max(q.y,p.y)>=Math.min(p.height,q.height)/2){
      const offset=Math.abs(cy(q)-cy(p))/2;
      if(right(q)<=p.x)offer("left",q,p.x-right(q)+offset);
      if(q.x>=right(p))offer("right",q,q.x-right(p)+offset);
    }
    if(Math.min(right(q),right(p))-Math.max(q.x,p.x)>=Math.min(p.width,q.width)/2){
      const offset=Math.abs(cx(q)-cx(p))/2;
      if(bottom(q)<=p.y)offer("above",q,p.y-bottom(q)+offset);
      if(q.y>=bottom(p))offer("below",q,q.y-bottom(p)+offset);
    }
  }
  return near;
}

export function sceneMap({elements=[],words=[],region:r,limit=96}){
  if(!r||![r.x,r.y,r.width,r.height].every(Number.isSafeInteger)||r.x<0||r.y<0||
      r.width<1||r.height<1||right(r)>32768||bottom(r)>32768)throw Error("Invalid scene region");
  if(!Number.isInteger(limit)||limit<1||limit>256)throw Error("Invalid scene limit");
  if(!Array.isArray(elements)||!Array.isArray(words))throw Error("Expected scene elements and OCR words");
  const known=[],tokens=[];
  let truncated=elements.length>256||words.length>2048;
  for(const e of elements.slice(0,256)){
    const b=clip(e,r),label=clean(e?.label);
    if(!b||!label||!kinds.has(e.kind))continue;
    if(label.length>160){truncated=true;continue}
    const value=Number.isFinite(e.value)?String(e.value):clean(e.value);
    if(value.length>160){truncated=true;continue}
    const ambiguous=e.ambiguous||/\p{C}/u.test(e.label)||clipped(e,r);
    known.push({...b,kind:e.kind,label,...(value?{value}:{}),...(ambiguous?{ambiguous:true}:{})});
  }
  for(const w of words.slice(0,2048)){
    const b=clip(w?.bbox,r),label=clean(w?.text);
    if(!b||!label||/^[•·|]+$/u.test(label))continue;
    if(label.length>160){truncated=true;continue}
    const p={...b,label};
    if(/\p{C}/u.test(w.text)||clipped(w.bbox,r))p.ambiguous=true;
    if(!covered(p,known))tokens.push(p);
  }
  const all=[...known.sort(byPosition),...groupWords(tokens,known)];
  if(all.length>limit)truncated=true;
  // Count duplicates before applying the output cap. Equal labels may identify
  // different controls, including when one of the occurrences was omitted.
  const counts=new Map();
  for(const o of all){
    const key=lower(o.label);
    counts.set(key,(counts.get(key)??0)+1);
  }
  const occurrence=new Map(),objects=all.slice(0,limit).sort(byPosition);
  for(const o of objects){
    const key=lower(o.label);
    const duplicate=counts.get(key)>1;
    if(duplicate)o.ambiguous=true;
    const index=(occurrence.get(key)??0)+1;
    occurrence.set(key,index);
    // Unique observations keep their ID when values or layout positions change.
    const identity=JSON.stringify([o.kind,key,duplicate?index:0]);
    o.id="o"+createHash("sha256").update(identity).digest("hex").slice(0,16);
    o.actions=!o.ambiguous&&!truncated&&(o.kind==="button"||o.kind==="tab")?["click"]:["inspect"];
  }
  for(const o of objects)o.near=neighbours(o,objects);
  return {objects,truncated};
}
