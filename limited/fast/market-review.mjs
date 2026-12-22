import {retryCard,cardPreview} from "./card-retry.mjs";
import {analyzeDecision} from "./decision.mjs";

// A crop is evidence for one captured offer. Never take the cheapest price or
// the union / maximum of stats across different cards.
const terms=["id","name","base","slot","level","ex","chaos","alch","gold","choir"];
const stats=["cast","light","spell","str","dex","int","all","life","fireRes","coldRes","lightRes",
  "critBonus","spellLevel","more","crit","extraLight","extraCold","extraFire","extraChaos","regen",
  "reqStr","reqDex","reqInt"];
const critical=new Set([...terms,"header","currency","sellerKey","identity"]);
const maxReads=16,maxImages=8;
const value=(item,k)=>Object.hasOwn(item,k)?item[k]:0;
const differs=(a,b,keys)=>keys.filter(k=>value(a,k)!==value(b,k));
const variant=item=>JSON.stringify([stats.map(k=>value(item,k)),item.issues??[]]);
const clean=item=>item&&!item.issues?.length;
const hardMismatch=(a,b)=>differs(a,b,terms).length>0||
  (a.sellerKey&&b.sellerKey&&a.sellerKey!==b.sellerKey);
const publicStats=item=>Object.fromEntries([...stats,"ex","chaos","alch","gold","level"]
  .filter(k=>Number.isFinite(item[k])&&item[k]!==0).map(k=>[k,item[k]]));

export function sameListing(a,b){
  return clean(a)&&clean(b)&&!hardMismatch(a,b)&&a.sellerKey===b.sellerKey&&!differs(a,b,stats).length;
}

function groupsOf(pages){
  const groups=new Map();
  for(const {page,items,png} of pages)for(const [index,item] of items.entries()){
    if(!groups.has(item.id))groups.set(item.id,{id:item.id,base:item,refs:[],fields:new Set(),reasons:new Set(),sellers:new Set()});
    const g=groups.get(item.id);
    g.refs.push({item,page,row:index+1,png});
    for(const k of [...differs(g.base,item,[...terms,...stats]),...(item.issues??[])])g.fields.add(k);
    if(item.sellerKey)g.sellers.add(item.sellerKey);
    if(g.sellers.size>1)g.fields.add("sellerKey");
    if(item.slot==="ring"&&/жемчужное кольцо/i.test(item.base??"")&&value(item,"cast")<=10)
      g.fields.add("cast");
  }
  for(const g of groups.values()){
    g.source=g.refs.at(-1);
    if(g.fields.size)g.reasons.add("dispute");
    else g.accepted=g.source.item;
  }
  return groups;
}

// A hint for the order of local rereads only. Evaluate small disputes using
// entire observed cards. Hypothetical results never enter the accepted list.
async function rereadPriority(groups,rank,io){
  const all=[...groups.values()];
  if(all.length>maxReads||all.filter(g=>g.fields.size).length<2)return [];
  const choices=[],options=[];
  for(const g of all){
    if([...g.fields].some(k=>critical.has(k))||
      g.refs.some(r=>!clean(r.item)||r.item.sellerKey!==g.base.sellerKey))return [];
    const items=[...new Map(g.refs.map(({item})=>[variant(item),item])).values()];
    if(g.fields.size&&(items.length<2||items.length>3))return [];
    // Keep raw text and seller information out of the decision model.
    options.push({id:String(choices.length),variants:items.map((_,index)=>({index}))});
    choices.push(items);
  }
  let invalid=false;
  const result=await analyzeDecision({options,maxScenarios:8},async rows=>{
    io.check?.();
    const {best,rejected}=await rank(rows.map(({values},i)=>choices[i][values.index]));
    io.check?.();
    if(rejected?.invalid||rejected?.conflict)invalid=true;
    return best?JSON.stringify([best.ids,best.order]):null;
  });
  return invalid?[]:result.review.map(r=>all[r.id].id);
}

// Call only inside one game_flow request. Frame buffers are never written to a
// profile, indexed by a model-supplied path, or put in the text response.
export async function reviewMarket(pages,rank,io){
  const groups=groupsOf(pages);
  const reread=io.reread??retryCard,preview=io.preview??cardPreview;
  let retries=0;
  async function read(g,ref,contrast){
    if(retries>=maxReads||!ref.png)return null;
    retries++;
    io.check?.();
    let item;
    try{item=await reread(ref.png,ref.item,{...io,contrast})}
    catch(e){if(!(e instanceof RangeError))throw e}
    io.check?.();
    if(!item)return null;
    for(const key of [...differs(g.base,item,[...terms,...stats]),...(item.issues??[])])g.fields.add(key);
    if(hardMismatch(ref.item,item)||item.sellerKey&&g.sellers.size&&!g.sellers.has(item.sellerKey))
      g.fields.add("identity");
    if(g.fields.size)g.reasons.add("dispute");
    return clean(item)?item:null;
  }
  async function verify(g){
    if(g.checked)return;
    g.checked=true;
    g.accepted=undefined;
    const locked=()=>[...g.fields].some(k=>critical.has(k));
    if(locked())return;
    // Reread each disagreeing version. Repeated identical rows alone are not
    // independent evidence. A failed parse never casts a deciding vote.
    const distinct=[...new Map(g.refs.map(ref=>[variant(ref.item),ref])).values()].sort((a,b)=>a.page-b.page);
    if(distinct.length>3)return;
    const verified=[];
    for(const ref of distinct){
      let crop=await read(g,ref,false);
      if(locked())return;
      if(!crop||variant(crop)!==variant(ref.item)){
        const other=await read(g,ref,true);
        if(locked()||!other)return;
        // A contrast pass can restore a line missed by either segmentation.
        // Require two matching complete readings and never synthesize stats.
        if(![crop,ref.item,...g.refs.map(r=>r.item)].some(x=>clean(x)&&variant(x)===variant(other)))return;
        crop=other;
      }
      if(!crop)return;
      verified.push({crop,ref});
    }
    const {crop,ref}=verified.at(-1);
    if(distinct.length>1&&!distinct.some(v=>variant(v.item)===variant(crop)))return;
    if(verified.some(v=>variant(v.crop)!==variant(crop)))return;
    g.accepted=crop;
    g.source=ref;
  }
  // Leave capacity for leaders even when the list is very noisy.
  const prioritized=await rereadPriority(groups,rank,io);
  for(const id of new Set([...prioritized,...groups.keys()])){
    const g=groups.get(id);
    if(g.fields.size&&retries<maxReads-4)await verify(g);
  }
  let ranking,items;
  for(;;){
    items=[...groups.values()].flatMap(g=>g.accepted?[g.accepted]:[]);
    ranking=await rank(items);
    const leaders=new Set((ranking.top??[]).slice(0,2).flatMap(v=>v.ids));
    const next=[...leaders].map(id=>groups.get(id)).filter(g=>g&&!g.checked);
    if(!next.length||retries>=maxReads)break;
    for(const g of next){
      g.reasons.add("finalist");
      await verify(g);
    }
  }
  const finalists=new Set((ranking.top??[]).slice(0,2).flatMap(v=>v.ids));
  for(const id of finalists)groups.get(id)?.reasons.add("finalist");
  const priority=[...new Set([...finalists,...[...groups.values()].filter(g=>g.reasons.size).map(g=>g.id)])];
  const cards=[],images=[],missing=[],unresolved=[];
  for(const g of groups.values()){
    if(!g.accepted||finalists.has(g.id)&&!g.checked)unresolved.push(g.id);
  }
  for(const id of priority){
    const g=groups.get(id);
    const {item,page,row,png}=g.source;
    if(!png||images.length>=maxImages){missing.push(id);continue}
    io.check?.();
    let clip;
    try{clip=await preview(png,item,io)}
    catch(e){if(!(e instanceof RangeError))throw e}
    io.check?.();
    if(!clip?.length){missing.push(id);continue}
    images.push(clip);
    const fields=[...g.fields];
    cards.push({index:images.length,id,page,row,name:item.name,slot:item.slot,reasons:[...g.reasons],fields,
      blocked:fields.some(k=>critical.has(k)),confirmedByOcr:!!g.accepted&&!!g.checked,values:publicStats(g.accepted??item)});
  }
  const visual={required:priority.length>0,cards,missing,unresolved,retries,
    ...(prioritized.length?{prioritized}:{}),
    instruction:"Inspect crops in index order. Check names, total cast speed, damage, requirements and footer price. Never infer seller or fee. Do not rank blocked cards. Re-rank corrected stats with game_rank. Report any gaps."};
  return {ranking,visual,images,items};
}
