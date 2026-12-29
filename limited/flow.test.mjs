import test from "node:test";
import assert from "node:assert/strict";
import {runFlow} from "./flow.mjs";
import {rankSpark} from "./fast/rank.mjs";
const step={region:{x:50,y:50,width:300,height:200},label:"Вкладки",expect:"Предметы",action:"open.tabs"};
function visitor({duplicate=false,changed=true,unexpected=false}={}){
  const calls=[];
  const invoke=async(n,a)=>{
    calls.push([n,a]);
    if(n==="game_fast"&&a.mode==="study")return {hash:"study",cached:!!a.after,profile:{state:"known",feedback:{effect:"scene"}}};
    if(n==="game_fast"&&a.mode==="events")return a.after?{polls:3,state:changed?"changed":"timeout"}:{hash:"base"};
    if(n==="game_read"){
      const line=[55,56,a.find];
      if(unexpected&&a.find===step.expect)return {lines:[]};
      return {lines:duplicate?[line,line]:[line]};
    }
    assert.equal(n,"game_input");assert.deepEqual(a.input,{action:"label",label:"Вкладки"});
    return {};
  };
  return {invoke,calls};
}
test("verified UI label changes, reaction feedback and task counters",async()=>{
  const io=visitor();
  const result=await runFlow({mode:"navigate",steps:[step,step]},io.invoke);
  assert.equal(result.state,"complete");
  assert.deepEqual(result.steps.map(x=>x.effect),["scene","scene"]);
  assert.equal(result.metrics.inputs,2);
  assert.equal(result.metrics.polls,6);
  assert.equal(result.metrics.cachePct,50);
  assert.equal(io.calls.filter(([n,a])=>n==="game_fast"&&a.after==="study"&&a.query===step.action).length,2);
});
test("no continuation on mismatch, timeout, ambiguity, transaction label or focus loss",async()=>{
  for(const [opts,count] of [[{duplicate:true},0],[{changed:false},1],[{unexpected:true},1]]){
    const r=await runFlow({mode:"navigate",steps:[step,step]},visitor(opts).invoke);
    assert.equal(r.state,"stopped");
    assert.equal(r.metrics.inputs,count);
    assert.equal(r.metrics.completed,0);
  }
  const bad=await runFlow({mode:"navigate",steps:[step,{...step,label:"Купить"}]},visitor().invoke);
  assert.equal(bad.metrics.inputs,0);
  const closed=await runFlow({mode:"navigate",steps:[step]},()=>{throw Error("Target changed")});
  assert.equal(closed.reason,"Target changed");
});

// Model the compact read boundary, including the server's post-filter limit.
function panels({before,after,blank=false}={}){
  let page=0,reads=0;
  const clicks=[];
  return {clicks,invoke:async(n,a)=>{
    if(n==="game_fast"&&a.mode==="study")return {hash:"study"};
    if(n==="game_fast"&&a.mode==="events")return a.after?{state:"changed"}:{hash:"base"};
    if(n==="game_read"){
      const labels=blank&&reads++===0?[]:page===0&&before?before:page>0&&after?after:
        ["Menu","Open "+page,"Page "+page];
      const found=labels.filter(s=>a.find===undefined||[a.find].flat().includes(s));
      return {lines:found.slice(0,200).map((text,i)=>[100,i+50,text]),truncated:found.length>200};
    }
    assert.equal(n,"game_input");
    clicks.push(a.input.label);
    page++;
    return {};
  }};
}
function navigation(count=1){
  let data;
  const profiles={game:"demo",read:()=>({revision:0,data}),commit:(_,d)=>{data=d;return {ok:true}}};
  const io={profiles,width:800,height:600,patch:"0123456789abcdef"};
  const route={name:"panels",scheme:"keyboard-mouse",adaptive:true};
  const steps=Array.from({length:count},(_,i)=>({region:step.region,watch:{...step.region},
    action:"open",label:"Open "+i,expect:"Page "+(i+1),...(i%2?{anchor:"Menu"}:{})}));
  const task={mode:"navigate",language:"en-US",steps,route};
  return {io,task};
}
test("one preflight read per shared area on both new and saved navigation steps",async()=>{
  const {io,task}=navigation(8);
  let args=task;
  for(const state of ["learned","reused"]){
    const ui=panels();
    const r=await runFlow(args,ui.invoke,io);
    assert.equal(r.state,"complete",r.reason);
    assert.equal(r.route.state,state);
    assert.deepEqual(ui.clicks,task.steps.map(s=>s.label));
    assert.equal(r.metrics.calls.game_read,16);
    assert.equal(r.metrics.completed,8);
    args={...task,steps:undefined,route:{...task.route,proof:r.route.proof}};
  }
});
test("shared reads refuse ambiguous, missing or already visible labels including after a blank frame",async()=>{
  for(const opts of [{before:["Open 0","Open 0"]},{before:["Other"]},{before:["Open 0","Page 1"]},
    {blank:true,before:["Open 0","Page 1"]},{after:["Page 1","Page 1"]}]){
    const {io,task}=navigation();
    const ui=panels(opts);
    const r=await runFlow(task,ui.invoke,io);
    assert.equal(r.state,"stopped");
    assert.equal(r.metrics.completed,0);
    assert.deepEqual(ui.clicks,opts.after?["Open 0"]:[]);
  }
});
test("different crops require separate reads and truncated labels cannot authorize input",async()=>{
  const {task,io}=navigation();
  const watch={...step.region,x:step.region.x+1};
  const split=await runFlow({...task,steps:[{...task.steps[0],watch}]},panels().invoke,io);
  assert.equal(split.state,"complete");
  assert.equal(split.metrics.calls.game_read,3);
  const dense=["Open 0",...Array(200).fill("Other")];
  const r=await runFlow(task,panels({before:dense}).invoke,io);
  assert.equal(r.state,"complete",r.reason);
  assert.equal(r.metrics.calls.game_read,2,"both exact matches must come from the same observation");
  const replay={...task,steps:undefined,route:{...task.route,proof:r.route.proof}};
  for(const [args,before] of [[task,[...dense,"Page 1"]],[task,[...dense,"Open 0"]],[replay,dense]]){
    const ui=panels({before});
    const stopped=await runFlow(args,ui.invoke,io);
    assert.equal(stopped.state,"stopped");
    assert.deepEqual(ui.clicks,[]);
  }
});

// Round, invented values for a mixed-currency staff and ring upgrade.
const build={level:70,dps:5000,gemLevel:14,lightShare:0.8,lightFactor:500,coldFactor:400,
  castFactor:200,critChance:20,critBonus:150,str:40,dex:60,int:170,minStr:25,minDex:20,minInt:120,
  fireRes:70,coldRes:75,lightRes:90,slots:{left:{light:10,all:5,lightRes:10},right:{light:25,cast:20,int:10},
  amulet:{choir:true,dex:10,lightRes:40},staff:{spell:50,extraLight:20,extraCold:20,crit:55,more:30,cast:20}},
  ex:4,chaos:8,alch:10,gold:30000};
const staff={id:"a",name:"Test staff",slot:"staff",crit:60,cast:30,more:60,extraLight:40,spellLevel:3,int:10,
  chaos:4,gold:10000,level:50,issues:[]};
const ring={id:"b",name:"Test ring",slot:"ring",level:40,cast:20,light:35,all:10,ex:1,gold:5000,issues:[]};
function market(frames) {
  let i=0;
  return async(n,a)=>{
    if(n==="game_rank")return rankSpark(a.build,a.items);
    if(n==="game_fast"&&a.mode==="hud")return {panels:["market"]};
    if(n==="game_view")return {width:3440,height:1440};
    if(n==="game_input"){
      assert.ok(["hover","wheel"].includes(a.input.action));return {};
    }
    assert.equal(a.mode,"scan");
    const items=frames[i++];
    return {state:"ready",hash:String(i),shown:5,items,count:items.length,flagged:[],cached:false};
  };
}
test("multi-page totals, stable item identity, no stale confirmation on repricing",async()=>{
  const run=async last=>runFlow({mode:"market",pages:2,build},market([[ring],[ring,staff],last]));
  const r=await run([ring,staff]);
  assert.equal(r.state,"complete");assert.equal(r.unique,2);assert.equal(r.metrics.inputs,2);
  assert.deepEqual(r.best.cost,{gold:15000,ex:1,chaos:4,alch:0});
  assert.equal(r.rejected.duplicate,1);assert.equal(r.best.dps,9098.19);
  assert.deepEqual(r.verified.sort(),["a","b"]);
  assert.deepEqual((await run([{...staff,chaos:6}])).verified,[]);
  assert.deepEqual((await run([{...staff,more:33}])).verified,[]);
});
test("failed search guard and missing budget send no input",async()=>{
  for(const amount of [0,2]){
    const r=await runFlow({mode:"market",filter:"rings",build:{...build,ex:amount}},async(n,a)=>{
      if(n==="game_rank")return rankSpark(a.build,a.items);
      if(n==="game_fast")return {panels:["inventory"]};
      throw Error("Unexpected input");
    });
    assert.equal(r.state,"stopped");
    assert.match(r.reason,/Market not open|Invalid budget/);
    assert.equal(r.metrics.inputs,0);
  }
});

// The simulated interface recognizes only the expected panel and crops.
// Clicking a listing, entering a number in the wrong field, or continuing
// after the game changes a value invalidates the run.
test("full filter plans use only the search column and stop on wrong price",async()=>{
  for(const [filter,currency,wrong] of [["rings","ex",false],["staves","chaos",false],["rings","alch",true],
      ["batch","ex",false],["batch","alch",true]]){
    const actions=[];
    let value="",field,selected=false;
    const target={ex:"Сфера возвышения",chaos:"Сфера хаоса",alch:"Сфера алхимии"}[currency];
    const next=market([[ring],[ring]]);
    const batch=filter==="batch";
    let queries=0;
    const task=batch?{mode:"batch",filters:["rings","staves"],currency,build:{...build,ex:10,chaos:0,alch:wrong?7:0}}:
      {mode:"market",filter,currency,build};
    const result=await runFlow(task,async(n,a)=>{
      if(batch&&n==="game_fast"&&a.mode==="scan"){
        const items=queries===1?[ring]:[{...staff,chaos:0,ex:9}];
        return {state:"ready",shown:1,items,hash:"same per search",count:1};
      }
      if(n==="game_fast"&&a.mode==="study")return {hash:"abc",profile:{feedback:{effect:"fields"}}};
      if(n==="game_fast"&&a.mode==="events")return a.after?{state:"changed"}:{state:"baseline",hash:"start"};
      if(n==="game_input"){
        const {action,x,y,text}=a.input;
        actions.push([action,x,y,text]);
        if(x===425&&y===1104)queries++;
        assert.ok(x<850);
        if(action==="text"){value=text;field=x;selected=false}
        else if(y>=830&&x===550)selected=true;
        return {};
      }
      if(n==="filter_words"){
        const {x,y,height}=a;
        const label=new Map([[1080,"Искать"],[230,"Фильтр по типу"],[637,"добавить фильтр"],
          [670,"Плата золотом"],[450,"Уровень"],[831,target]]);
        const word=(text,x1=x+10)=>[{text,x:x1,y:y+14}];
        if(label.has(y))return word(label.get(y));
        if(height===48||x===480||a.width===700)return word(wrong&&x===480?"0":value,field-15);
        if(x===481&&selected)return word(target);
        if(value==="к силе")return word("Псевдо Всего +# к силе");
        return word(value+" молнии");
      }
      return next(n,a);
    });
    assert.equal(result.state,wrong?"stopped":"complete",JSON.stringify(result));
    assert.equal(actions.some(([,x,y])=>x===425&&y===1104),!wrong);
    if(wrong)assert.equal(result.reason,"Numeric value not confirmed");
    else if(batch){
      assert.equal(queries,2);
      assert.deepEqual(result.best.cost,{gold:15000,ex:10,chaos:0,alch:0});
      assert.equal(result.best.dps,9098.19);
      assert.deepEqual(result.parts.map(p=>[p.filter,p.complete]),[["rings",true],["staves",true]]);
      assert.deepEqual(result.verified,["a"]);
    }else assert.equal(result.effect,"fields");
  }
});
