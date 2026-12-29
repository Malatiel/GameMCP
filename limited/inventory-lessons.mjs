import {createHash} from "node:crypto";

// Each catalogue view already scopes its records to a game, patch, layout,
// language and input scheme. Keep only a bounded, opaque index inside it.
// A failed transfer can suggest inspecting space. It cannot prove a full tab.
const limit=64,maxCount=255,minute=60000;
const kinds={
  aim_unverified:{scope:"source",hint:"recheck_hover",ttl:24*60*minute},
  guard_failed:{scope:"source",hint:"recheck_panel",ttl:5*minute},
  space_full:{scope:"destination",hint:"check_space",ttl:10*minute},
  source_not_empty:{scope:"destination",hint:"check_space",ttl:10*minute},
  source_unchanged:{scope:"destination",hint:"check_space",ttl:10*minute}
};

export function lessonSchema(z){
  return z.array(z.object({
    key:z.string().regex(/^[a-f0-9]{24}$/),reason:z.enum(Object.keys(kinds)),
    at:z.number().int().min(0).max(Number.MAX_SAFE_INTEGER),
    count:z.number().int().min(1).max(maxCount)
  }).strict()).max(limit).refine(rows=>new Set(rows.map(r=>r.key)).size===rows.length);
}

const index=(scope,id,w,h)=>createHash("sha256").update([scope,id,w,h].join(":")).digest("hex").slice(0,24);
const stamp=t=>Number.isSafeInteger(t)&&t>=0;
const size=n=>Number.isInteger(n)&&n>=1&&n<=256;
function keys({tab,cell,width=1,height=1},now){
  if(!stamp(now)||!size(cell)||!size(width)||!size(height)||width*height>256||
     typeof tab!=="string"||!/^[a-z][a-z0-9._-]{0,39}$/.test(tab)||
     ["constructor","prototype","__proto__"].includes(tab))return;
  return {source:index("source",cell,width,height),destination:index("destination",tab,width,height)};
}
const fresh=(r,now)=>now>=r.at&&now-r.at<kinds[r.reason].ttl;

// Records enter here only after catalogue validation. A verified result clears
// the corresponding source and tab for this shape, even if the item changed.
export function noteLesson(cache,event,now){
  const {reason}=event;
  if(reason!=="verified"&&(typeof reason!=="string"||!Object.hasOwn(kinds,reason)))return false;
  const match=keys(event,now);
  if(!match)return false;
  const prev=cache.lessons??[];
  if(!prev.length&&reason==="verified")return false;
  const rows=prev.filter(r=>fresh(r,now));
  if(reason==="verified"){
    const remaining=rows.filter(r=>match[kinds[r.reason].scope]!==r.key);
    if(remaining.length===prev.length)return false;
    if(remaining.length)cache.lessons=remaining;
    else delete cache.lessons;
    return true;
  }
  const key=match[kinds[reason].scope],old=rows.find(r=>r.key===key);
  const count=old?.reason===reason?Math.min(maxCount,old.count+1):1;
  if(rows.length===prev.length&&old===prev[0]&&old?.at===now&&old.count===count)return false;
  cache.lessons=[{key,reason,at:now,count},...rows.filter(r=>r.key!==key)].slice(0,limit);
  return true;
}

// Newest matching observation first. This result is an advisory only and
// never carries a destination, gesture, permission, retry or exclusion.
export function lessonAdvice(cache,move,now){
  if(!cache.lessons?.length)return;
  const match=keys(move,now);
  if(!match)return;
  const row=cache.lessons.find(r=>fresh(r,now)&&match[kinds[r.reason].scope]===r.key);
  if(row)return {reason:row.reason,hint:kinds[row.reason].hint,count:row.count};
}
