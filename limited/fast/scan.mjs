import {createHash} from "node:crypto";
import {watch} from "./observe.mjs";
import {rankSpark} from "./rank.mjs";
import {rememberCards} from "./memory.mjs";

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex").slice(0,24);
const cursorPattern=/^[a-f0-9]{24}$/;
const compact=({lines,...item})=>item;

// Keep only hashes, never OCR text or prices. Legacy IDs contain both, so
// their removals use old row numbers instead of echoing the original ID.
// The polling hash ignores some pixels. Only compare fully parsed CURRENT
// results here, including all prices, sellers, issues, positions and totals.
function report(result,items,{build,detail,since,key},io){
  const {store}=io;
  const now=performance.now();
  const {state,hash,polls,cached,ms,review,top,options,items:all,...summary}=result;
  if(summary.picked)summary.picked=summary.picked.map(compact);
  const current=items.map(compact);
  const rows=current.map(item=>({id:build.upgrades?item.id:digest(item.id),stamp:digest(item)}));
  const full=since&&!detail?{...result,items:current}:result;
  if(!store||!io.scope)return full;
  io.check?.();
  const previous=store.get(key);
  store.delete(key);
  // Two visible cards sharing an ID cannot be patched unambiguously.
  const ids=new Set(rows.map(r=>r.id));
  if(rows.length>100||ids.size!==rows.length||rows.some(r=>!cursorPattern.test(r.id)))return full;
  const fields=Object.fromEntries(Object.entries(summary).map(([k,v])=>[k,digest(v??null)]));
  const baseline=digest(build);
  const cursor=digest([key,baseline,rows,fields]);
  store.set(key,{cursor,rows,fields,baseline,seen:now});
  while(store.size>24)store.delete(store.keys().next().value);
  if(!since||detail||previous?.cursor!==since||previous.baseline!==baseline||now-previous.seen>15*60*1000)
    return {...full,cursor};
  const meta={cursor,hash,polls,cached,ms};
  if(cursor===since)return {state:"unchanged",...meta};
  const changed=rows.flatMap((r,i)=>previous.rows[i]?.stamp===r.stamp?[]:[{row:i+1,item:current[i]}]);
  const missing=previous.rows.flatMap((r,i)=>ids.has(r.id)?[]:[build.upgrades?r.id:i+1]);
  const changes={};
  for(const field of new Set([...Object.keys(previous.fields),...Object.keys(fields)]))
    if(fields[field]!==previous.fields[field])changes[field]=summary[field]??null;
  return {state:"delta",...meta,changed,...(build.upgrades?{removed:missing}:{removedRows:missing}),summary:changes};
}

// A result names only the visible page. Never merge stale listings by position
// or retain a previous best when an item disappears or the budget changes.
export async function scan({build,detail=false,refresh=false,since,...arg},io) {
  if(since!==undefined){
    if(typeof since!=="string"||!cursorPattern.test(since))throw Error("Invalid scan cursor");
    if(arg.after!==undefined)throw Error("Use either since or after");
  }
  rankSpark(build,[]); // reject an invalid baseline before taking any screenshots
  const start=performance.now();
  let cached=false;
  const extended=build.upgrades===true;
  const key=digest(["scan-delta",io.scope,io.width,io.height,io.version,io.profiles?.game,io.patch,arg.language??"ru-RU"]);
  const page=await watch({...arg,mode:"market",detail},{
    ...io,extended,readListings:async(png,parse)=>{
      if(refresh)return parse();
      const result=await rememberCards(png,extended?{...io,scope:io.scope&&io.scope+":upgrades"}:io,parse);
      cached=result.cached;
      return result.cards;
    }
  });
  if(page.state!=="ready"){
    io.check?.();
    io.store?.delete(key);
    return page;
  }
  const {review,hash,polls,shown,matched}=page;
  // Interpolation can drop digits. The first workflow read must ask for
  // independent per-card OCR and include crops even for apparently clean
  // items. A later fresh verification still needs to match all values.
  const items=page.projection&&io.height!==1440&&io.onMarketFrame&&!refresh
    ?page.items.map(item=>({...item,issues:[...item.issues,"scaled-preview"]})):page.items;
  const ranked=rankSpark(build,items);
  const emit=result=>report(page.projection?{...result,projection:page.projection}:result,
    items,{build,detail,since,key},io);
  if(extended) {
    const ids=new Set(ranked.best?.ids);
    const picked=items.filter(c=>ids.has(c.id));
    const flagged=items.flatMap((c,i)=>c.issues.length?[{row:i+1,issues:c.issues}]:[]);
    return emit({state:"ready",hash,polls,cached,shown,matched,count:items.length,flagged,
      compared:ranked.compared,rejected:ranked.rejected,best:ranked.best,picked,
      ...(detail?{items,review,top:ranked.top}:{}),ms:Math.round(performance.now()-start)});
  }
  const position=id=>items.findIndex(i=>i.id===id)+1;
  const describe=choice=>{
    if(!choice)return null;
    const slots=Object.fromEntries(Object.entries(choice.slots).map(([slot,id])=>{
      const row=position(id);
      const {name,ex,gold,top,bottom}=items[row-1];
      return [slot,{row,name,ex,gold,top,bottom}];
    }));
    return {...choice,slots};
  };
  const flagged=items.flatMap((item,i)=>item.issues.length?[{row:i+1,issues:item.issues}]:[]);
  return emit({state:"ready",hash,polls,cached,shown,matched,count:items.length,flagged,
    compared:ranked.compared,rejected:ranked.rejected,best:describe(ranked.best),
    ...(ranked.keepChoir!==ranked.best?{keepChoir:describe(ranked.keepChoir)}:{}),
    ...(detail?{items,review,options:ranked.options}:{}),
    ms:Math.round(performance.now()-start)});
}
