// No native handles here. Every step uses the registered MCP handlers.
import {planRoute,uniqueLabel,matchesLabel} from "./routes.mjs";
const rect=(x,y,width,height)=>({x,y,width,height});
const flat=s=>s.toLowerCase().replace(/[\s.,:]/gu,"").replaceAll("ё","е");
const ensure=(test,why)=>{if(!test)throw Error(why)};
const marketForm=rect(9,148,850,985);
const blocking=/купить|выкупить|продать|удалить|подтвердить|обменять|уничтожить|принять|buy|sell|destroy|delete|accept|confirm|purchase/i;

// The native backend supports one pointer button with an optional modifier.
// The game and layout determine which combination actually means transfer.
export const transferGestures=Object.freeze(["ctrl","shift","mouse"].flatMap(modifier=>
  ["left","right"].map(button=>modifier+"-"+button)));
// Only a directly requested, visually verified move can teach a shortcut.
// The caller supplies the scheme and first candidate from the game's UI.
export async function runShortcut(arg,io){
  const {api}=io;
  const scope={scheme:arg.scheme,context:arg.context,action:arg.action};
  const known=api.binding({...scope,mode:"lookup"},io);
  if(arg.mode==="lookup")return known;
  ensure(arg.mode==="transfer"&&/^keyboard-mouse(?:\.|$)/.test(arg.scheme),"Mouse input scheme required");
  ensure(["unknown","observed","confirmed"].includes(known.state),"Shortcut memory unavailable");
  const gesture=arg.gesture??(known.state==="confirmed"?known.gesture:undefined);
  ensure(transferGestures.includes(gesture),"Explicit supported gesture required until confirmed");
  const before=await io.frame();
  ensure(io.hash(before.source)===io.sourceHash,"Cell changed since game_view");
  ensure(io.hash(before.tab)===arg.tabHash,"Selected tab changed");
  ensure(await api.occupied(before,io),"Expected an occupied cell");
  for(const [i,{prefix}] of arg.heads.entries()){
    const labels=await io.labels(before.heads[i]);
    ensure(!blocking.test(prefix)&&!labels.some(s=>blocking.test(s))&&
      labels.filter(s=>flat(s).startsWith(flat(prefix))&&flat(prefix).length>=3).length===1,"Unexpected panel");
  }
  async function sameScreen(f){
    const areas=x=>[x.tab,x.controls,...x.heads];
    const other=areas(f);
    const matches=await Promise.all(areas(before).map((png,i)=>api.stable({before:png,after:other[i]},io)));
    ensure(matches.every(Boolean),"Tab, controls or panel changed");
  }
  io.check();
  io.hover();
  await io.wait(85);
  const aimed=await io.frame();
  await sameScreen(aimed);
  ensure(await api.occupied(aimed,io),"Source no longer occupied");
  io.check();
  let proof;
  try{
    io.tap(gesture);
    await io.wait(70);
    io.check();
    io.park();
    await io.wait(205);
    const after=await io.frame();
    await sameScreen(after);
    proof=await api.transferEvidence({sourceBefore:before.source,sourceAfter:after.source,
      destinationBefore:before.destination,destinationAfter:after.destination,empty:before.empty},io);
    io.check();
  }catch(error){
    // Even if focus was lost, invalidate only the original profile's hint.
    // Never use an interrupted action as positive evidence or repeat the click.
    api.binding({...scope,mode:"observe",gesture,success:false},{profiles:io.profiles,patch:io.patch});
    throw error;
  }
  const binding=api.binding({...scope,mode:"observe",gesture,success:proof.ok},io);
  return {...proof,binding};
}

// Sources of action and expected labels are the caller's plan. Never consume a
// new action from a profile, the OCR text, or the game window.
async function navigate({language="ru-RU",steps,checkpoint,route,verifyTransition},io){
  ensure(steps?.length>0&&steps.length<=8,"Expected 1–8 guarded steps");
  for(const s of steps){
    ensure(!blocking.test(s.label),"Transaction label refused");
    ensure(/^[a-z][a-z._-]{0,39}$/.test(s.action),"Invalid action slug");
  }
  if(checkpoint)uniqueLabel(await io.read(checkpoint.region,language),checkpoint.expected);
  const done=[];
  for(const {region,label,watch=region,expect,action,target,expected,anchor,anchorHash} of steps){
    io.phase(action);
    const before=await io.fast("study",{region:watch,language});
    const base=await io.fast("events",{region:watch,language});
    if(route?.adaptive||verifyTransition){
      const prior=await io.read(watch,language,expect);
      ensure(expected?!prior.some(row=>matchesLabel(row[2],expected)):!prior.some(row=>row[2]===expect),
        "Destination already visible. Choose a unique destination label.");
    }
    const fields=await io.read(region,language,anchor?undefined:label);
    if(anchorHash)uniqueLabel(fields,anchorHash);
    if(anchor)ensure(fields.filter(f=>f[2]===anchor).length===1,"Context label missing or ambiguous");
    const live=target?uniqueLabel(fields,target):label;
    ensure(!blocking.test(live)&&fields.filter(f=>f[2]===live).length===1,"Missing or ambiguous target");
    await io.input({action:"label",label:live});
    const ev=await io.fast("events",{region:watch,after:base.hash,language,waitMs:3200,intervalMs:85});
    ensure(ev.state==="changed","Expected screen change not observed");
    const observed=await io.read(watch,language,expect);
    if(expected)uniqueLabel(observed,expected);
    else ensure(observed.length===1&&observed[0][2]===expect,"Unexpected destination");
    const after=await io.fast("study",{region:watch,language,after:before.hash,query:action});
    done.push({action,effect:after.profile?.feedback?.effect,known:before.profile?.state==="known"});
    io.completed();
  }
  return {state:"complete",steps:done};
}

// A small version-specific adapter. No point action in the listings except
// wheel. Search fields and their accepted contents are not user coordinates.
async function marketFilters(io,filter,currency,build){
  const ring=filter==="rings";
  ensure(ring||filter==="staves","Unknown search");
  const amount=build[currency];
  ensure(Number.isSafeInteger(amount)&&amount>0&&amount<=99999&&build.gold>0,"Invalid budget");
  const heading=async()=>{
    const hud=await io.fast("hud");
    ensure(hud.panels.includes("market"),"Market not open");
  };
  const rows=async region=>{
    const groups=[];
    for(const word of await io.call("filter_words",region)){
      const {x,y}=word;
      const row=groups.find(g=>Math.abs(g.y-y)<9);
      if(row)row.words.push(word);
      else groups.push({y:Math.round(y),words:[word]});
    }
    return groups.sort((a,b)=>a.y-b.y).map(({y,words})=>({y,words,
      s:flat(words.sort((a,b)=>a.x-b.x).map(w=>w.text).join(""))}));
  };
  const check=async(region,needle)=>{
    const data=await rows(region);
    return data.some(({s})=>s.includes(flat(needle)));
  };
  const point=async(x,y,value)=>{
    ensure(x>=28&&x<850&&y>=180&&y<=1114,"Point outside search panel");
    await heading();
    await io.at("mouse-left",x,y);
    if(value!==undefined)await io.at("text",x,y,{text:String(value),replace:true});
  };
  const confirm=async(region,needle)=>{
    if(!await check(region,needle)){
      const ev=await io.fast("events",{region,text:needle,waitMs:1200,intervalMs:75});
      ensure(ev.state==="matched","Expected field not observed: "+needle);
    }
    io.completed();
  };
  const select=async(x,y,query,part,index=0)=>{
    io.phase("select "+query);
    await point(x,y,query);
    const list=rect(14,y+16,837,Math.min(340,1425-y));
    const matches=(await rows(list)).filter(e=>e.s.includes(flat(part)));
    ensure(matches[index]&&matches[index].y>=y+17&&matches[index].y<1070,"Suggestion not found");
    await point(250,matches[index].y);
  };
  const numeric=async(x,y,n)=>{
    io.phase("number "+x+" "+y);
    await point(x,y,n);
    const field=x===667?rect(14,y-19,700,39):x===793?rect(480,y-19,360,39):rect(x-59,y-23,137,48);
    const match=async box=> (await rows(box)).some(v=>flat(v.words.filter(w=>w.x>=x-45)
      .map(w=>w.text).join("")).replace(/[|_]+$/,"").replaceAll("з","3").replaceAll("о","0")===String(n));
    const narrow=rect(x-40,y-15,83,30);
    let ok=await match(field);
    if(!ok){
      // The caret can touch the last digit. Retry on its next blink, once
      // with the adjacent label and once with the numeric field alone.
      const base=await io.fast("events",{region:narrow});
      for(let i=0;i<3&&!ok;i++){
        const event=await io.fast("events",{region:narrow,after:base.hash,waitMs:600,intervalMs:65,stableFrames:1});
        base.hash=event.hash;
        ok=await match(field)||await match(narrow);
      }
    }
    ensure(ok,"Numeric value not confirmed");
    io.completed();
  };
  io.phase("verify search");
  await heading();
  await confirm(rect(252,1080,366,48),"Искать");
  await confirm(rect(18,230,530,43),"Фильтр по типу");
  const before=await io.fast("study",{region:marketForm});
  io.phase("reset search");
  await point(778,1104);
  await confirm(rect(18,637,820,44),"добавить фильтр");
  if(ring){
    await select(158,195,"Жемчужное кольцо","Жемчужное кольцо");
    await confirm(rect(15,172,510,48),"Жемчужное кольцо");
  }
  const specs=ring?[
    ["повышение скорости сотворения чар","скорости сотворения чар",15],
    ["увеличение урона от молнии","увеличение урона от молнии"],
    ["к силе","всего",Math.max(1,build.minStr-build.str+(build.slots.left.all??0)+(build.slots.left.str??0))]
  ]:[
    ["уровню всех камней умений чар","умений чар молнии",3],
    ["больше урона от чар","больше урона от чар",40],
    ["повышение скорости сотворения чар","скорости сотворения чар",25],
    ["шанса критического удара для чар","шанса критического удара для чар",50]
  ];
  for(const [i,[q,match,value]] of specs.entries()){
    const y=660+41*i;
    await select(250,y,q,match);
    await confirm(rect(14,y-19,609,39),match);
    if(value)await numeric(667,y,value);
  }
  io.phase("open trade");
  await point(150,565);
  await confirm(rect(30,670,370,50),"Плата золотом");
  io.phase("open requirements");
  await point(153,426);
  await confirm(rect(30,450,225,42),"Уровень");
  await numeric(377,469,build.level);
  await numeric(377,775,build.gold);
  await numeric(793,817,amount);
  io.phase("currency");
  await point(640,816);
  const target={ex:"Сфера возвышения",chaos:"Сфера хаоса",alch:"Сфера алхимии"}[currency];
  const options=await rows(rect(479,831,198,327));
  const choice=options.find(e=>e.s===flat(target));
  ensure(choice,"Currency not found");
  await point(550,choice.y);
  await confirm(rect(481,798,185,39),target.slice(0,10));
  await confirm(rect(252,1080,366,48),"Искать");
  const learned=await io.fast("study",{region:marketForm,after:before.hash,query:ring?"filter.rings":"filter.staves"});
  io.phase("submit search");
  const region=rect(1754,130,720,316);
  const base=await io.fast("events",{region});
  await point(425,1104);
  const ev=await io.fast("events",{region,after:base.hash,waitMs:4300,intervalMs:95});
  // A stale page cannot count as a new search, even if it is affordable.
  ensure(ev.state==="changed","No fresh market response");
  io.completed();
  return learned.profile?.feedback?.effect;
}

async function market({mode,build,filter="visible",filters,currency="ex",pages=1,detail=false},io) {
  ensure(Number.isInteger(pages)&&pages>=1&&pages<=10,"Page limit");
  const jobs=mode==="batch"?filters:[filter];
  ensure(Array.isArray(jobs)&&jobs.length>0&&jobs.length<=2&&new Set(jobs).size===jobs.length&&
    jobs.every(v=>v==="rings"||v==="staves"||v==="visible"&&jobs.length===1),"Invalid filter plan");
  ensure(pages*jobs.length<=10,"Batch page limit");
  const current={...build,upgrades:true};
  const rank=items=>io.call("game_rank",{build:current,items});
  await rank([]);
  const all=[],source=new Map(),seen=new Set(),stats=[],frames=[];
  const parts=[];
  let stop,last,effect;
  for(const kind of jobs){
    effect=kind==="visible"?undefined:await marketFilters(io,kind,currency,current);
    const ids=new Set(),start=stats.length;
    let hash;
    last=undefined;
    stop="page-limit";
    seen.clear();
    for(let iPage=1;iPage<=pages;iPage++){
      const page=stats.length+1;
      io.phase(kind+" page "+iPage);
      if(iPage>1){
        ensure((await io.fast("hud")).panels.includes("market"),"Market changed");
        if(iPage===2)await io.at("hover",2475,817);
        await io.at("wheel",2475,817,{steps:-5});
      }
      const result=await io.fast("scan",{build:current,detail:true,after:hash,waitMs:iPage>1?2200:7300});
      if(result.state!=="ready"){
        if(result.state==="wrong-panel")throw Error("Market closed");
        stop=result.empty?"no-results":result.state;
        break;
      }
      if(seen.has(result.hash)){stop="repeat";break}
      seen.add(result.hash);
      hash=result.hash;
      last=result;
      if(io.review)frames.push({page,png:result.frame,items:result.items});
      for(const [i,item] of result.items.entries()){
        ids.add(item.id);
        source.set(item.id,{page,row:i+1});
        all.push(item);
      }
      stats.push({page,count:result.count,flagged:result.flagged?.length??0,shown:result.shown});
      io.completed();
      if(result.shown&&ids.size>=result.shown){stop="all-shown";break}
    }
    const complete=stop==="no-results"&&!ids.size||stop==="all-shown"&&ids.size===last?.shown&&
      stats.slice(start).every(p=>p.shown==null||p.shown===last.shown);
    parts.push({filter:kind,from:start+1,pages:stats.length-start,stop,unique:ids.size,shown:last?.shown,complete});
    if(!["page-limit","all-shown","no-results","unchanged"].includes(stop))break;
  }
  if(io.review&&frames.length)io.phase("review");
  const checked=io.review&&frames.length?await io.review(frames,rank):undefined;
  frames.length=0;
  const {best,top,compared,rejected}=checked?.ranking??await rank(all);
  const items=checked?.items??all;
  const visual=checked?.visual;
  const ids=new Set(best?.ids);
  const candidates=[...source].filter(([id])=>ids.has(id)).map(([id,pos])=>{
    const {lines,...c}=items.find(a=>a.id===id);
    return {...c,...pos,onLastPage:!!last&&pos.page===stats.length};
  });
  let verified=[];
  if(candidates.some(c=>c.onLastPage)){
    io.phase("recheck");
    const fresh=await io.fast("scan",{build:current,detail:true,waitMs:1600,refresh:true});
    if(fresh.state==="wrong-panel")throw Error("Market closed");
    const match=io.sameListing??((c,n)=>n.id===c.id&&!n.issues.length&&n.sellerKey===c.sellerKey&&
      [...new Set([...Object.keys(n),...Object.keys(c)])].filter(k=>!["row","page","top","bottom"].includes(k))
        .every(k=>!(typeof n[k]==="number"||typeof c[k]==="number")||n[k]===c[k]));
    if(fresh.state==="ready"&&(!visual||fresh.shown===last.shown)){
      verified=candidates.filter(c=>c.onLastPage&&fresh.items.filter(n=>n.id===c.id).length===1&&
        fresh.items.some(n=>match(c,n))).map(c=>c.id);
    }
    if(visual)visual.stale=candidates.filter(c=>c.onLastPage&&!verified.includes(c.id)).map(c=>c.id);
  }
  const covered=parts.length===jobs.length&&parts.every(p=>p.complete);
  if(visual)visual.coverage=covered?"all-shown":"partial";
  const incomplete=(mode==="batch"&&!covered)||visual&&(visual.unresolved.length||visual.missing.length||visual.stale?.length||
    rejected.invalid||visual.coverage!=="all-shown");
  const state=!stats.length?"no-page":incomplete?"review":"complete";
  return {state,...(mode==="batch"?{parts}:{filter,effect}),stop,stats,unique:source.size,compared,rejected,
    best:incomplete?null:best,...(incomplete?{provisionalBest:best}:{}),candidates,verified,shown:last?.shown,matched:last?.matched,
    ...(checked?{visual,images:checked.images}:{}),
    ...(detail?{top,items:items.map(({lines,...a})=>a)}:{})};
}

// Persist only a fixed category. Error details may contain private UI data.
function failureReason(message){
  if(/focus|foreground|target changed/i.test(message))return "focus";
  if(/timeout|timed out|screen change not observed/i.test(message))return "timeout";
  if(/ambiguous|destination|label/i.test(message))return "mismatch";
  return "stopped";
}

export async function runFlow(args,invoke,reviewOptions={}) {
  const started=Date.now(),start=performance.now();
  const metrics={started,calls:{},inputs:0,polls:0,cacheHits:0,cacheChecks:0,completed:0};
  const costs={};
  let phase="initial";
  const call=async(name,arg)=>{
    metrics.calls[name]=(metrics.calls[name]??0)+1;
    const tag=name==="game_fast"?arg.mode:name;
    const t=performance.now();
    let r;
    try { r=await invoke(name,arg); }
    finally { costs[tag]=(costs[tag]??0)+performance.now()-t; }
    if(name==="game_input")metrics.inputs++;
    if(r.polls)metrics.polls+=r.polls;
    if(typeof r.cached==="boolean"){metrics.cacheChecks++;if(r.cached)metrics.cacheHits++}
    return r;
  };
  const input=input=>call("game_input",{input});
  const io={call,input,review:reviewOptions.review,sameListing:reviewOptions.sameListing,
    phase:s=>phase=s,completed:()=>metrics.completed++,
    fast:(mode,arg={})=>call("game_fast",{mode,...arg}),
    read:async(region,language="ru-RU",find)=>{
      const data=await call("game_read",{compact:true,language,region,find});
      ensure(!data.truncated,"Too many labels. Narrow the region.");
      return data.lines;
    },
    at:async(action,x,y,extra={})=>{
      const r=await call("game_view",{region:rect(x-20,y-16,40,32)});
      ensure(r.width===3440&&r.height===1440,"Window resized");
      await input({action,x,y,...extra});
    }};
  let result,route;
  try {
    ensure(["navigate","plan","path","market","batch"].includes(args.mode),"Unknown flow");
    ensure(args.mode==="batch"?!args.filter&&!args.steps:!args.filters,"Conflicting workflow fields");
    route=planRoute(args,reviewOptions);
    result=route.inspection??await (args.mode==="navigate"?navigate(route.args,io):market(route.args,io));
    if(result.state==="complete"&&route.success)result.route=route.success(Math.round(performance.now()-start));
  }catch(error){
    result={state:"stopped",phase,reason:String(error.message).slice(0,160)};
    route?.failure?.(Math.round(performance.now()-start),failureReason(result.reason));
  }
  metrics.ms=Math.round(performance.now()-start);
  metrics.localMs=Object.fromEntries(Object.entries(costs).map(([k,n])=>[k,Math.round(n)]));
  metrics.cachePct=metrics.cacheChecks?Math.round(metrics.cacheHits*1000/metrics.cacheChecks)/10:null;
  if(args.brief&&!args.detail&&result.visual){
    // Keep every dispute and its indexed crop. Drop redundant prose and raw lines.
    const {instruction,...visual}=result.visual;
    const rejected=Object.fromEntries(Object.entries(result.rejected).filter(([,n])=>n));
    return {...result,stats:undefined,candidates:result.candidates.map(c=>({id:c.id,page:c.page,row:c.row,onLastPage:c.onLastPage})),
      rejected,visual,metrics:{ms:metrics.ms,inputs:metrics.inputs,completed:metrics.completed,polls:metrics.polls}};
  }
  return {...result,metrics};
}
