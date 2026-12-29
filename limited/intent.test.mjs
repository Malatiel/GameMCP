import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {z} from "./.work/source/node_modules/zod/index.js";
import {intentSchema,intentSession} from "./intent.mjs";
import {analyzeDecision,decisionSchema} from "./fast/decision.mjs";
import {discover} from "./fast/layout.mjs";
import {sceneSchema,sceneSession} from "./scene.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const pixel=z.int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const schema=intentSchema(z,crop,true,decisionSchema(z));
const readOnly=intentSchema(z,crop,false,decisionSchema(z));
const scene=sceneSchema(z,crop,true,false);
const viewport={width:192,height:98};
const region={x:7,y:4,width:160,height:84};
const fields=[{id:"power",label:"Power"}];
const read={mode:"read",fields,region};
const decision={options:[{id:"base",values:{score:10}},{id:"other"}],weights:{score:1}};
const bind=[{option:"other",field:"score",from:"total"}];
const word=(text,y=8)=>({text,bbox:{x:10,y,width:66,height:12}});

// Only the window, OCR engine, input device, clock and profile I/O are fake.
// Run actual map recognition, cursor checks, queue, scoring and trace replay.
function fixture(t){
  let time=0,revision=0,data=null;
  const now=()=>time,session=intentSession(now),scenes=sceneSession();
  t.after(session.drop);
  const live={...viewport,scope:"window",patch:"private-build",scheme:"keyboard-mouse",language:"en-US"};
  const pixels=Buffer.alloc(viewport.width*viewport.height*4,Buffer.from([20,40,80,255]));
  const io={live,version:"1",origin:[0,0],sharp,discover,now,analyze:analyzeDecision,
    words:[word("Power: 5")],sent:[],captures:0,reads:0,pixels,
    check(){if(io.lost)throw Error("Focus lost")},
    wait:async ms=>{time+=ms},
    frame:async()=>{
      io.captures++;
      io.onCapture?.();
      return {...viewport,data:Buffer.from(pixels)};
    },
    ocr:async()=>{io.reads++;return structuredClone(io.words)},
    send:async input=>{io.sent.push(input.action);io.onSend?.(input.action)},
    scene:(args,handler)=>scenes.request(scene.parse(args),{...io,frame:async()=>{
      const raw=await io.frame();
      handler?.(raw);
      return raw;
    }}),
    profiles:{
      game:"a".repeat(64),
      read:()=>({revision,data:structuredClone(data)}),
      commit(expected,next){
        if(io.conflict||revision!==expected)return {ok:false,warning:"conflict"};
        data=JSON.parse(JSON.stringify(next));
        return {ok:true,revision:++revision};
      }
    }
  };
  const launch=a=>session.launch(schema.parse(a),io);
  const call=async a=>launch(a).result;
  async function prepare(){
    const {result,background}=launch({...read,mode:"prepare"});
    assert.equal(result.state,"preparing");
    assert.match(result.ticket,/^[a-f0-9]{24}$/);
    await background;
    return {mode:"take",ticket:result.ticket};
  }
  return {io,launch,call,prepare,drop:session.drop};
}

test("offline decisions do not capture a frame and a fresh table binds computed values",async t=>{
  const {io,call}=fixture(t);
  const offline=await call({mode:"decide",decision:{...decision,
    options:[decision.options[0],{id:"other",range:{field:"score",min:9,max:11}}]}});
  assert.equal(offline.state,"sensitive");
  assert.deepEqual(offline.review[0].thresholds,[10,11]);
  assert.equal(io.captures,0);
  io.words=[word("Power: 4"),word("Bonus: +7,5%",35),word("Enabled",60)];
  const result=await call({...read,fields:[...fields,{id:"extra",label:"Bonus",kind:"percent"},
    {id:"enabled",label:"Enabled",kind:"present"}],
    derive:[{id:"total",op:"sum",args:["power","extra"]}],decision,bind,format:"table"});
  assert.equal(result.state,"complete");
  assert.deepEqual(result.values,{power:4,extra:7.5,enabled:true,total:11.5});
  assert.equal(result.decision.winner,"other");
  assert.equal(decision.options[1].values,undefined);
  assert.match(result.table,/\| total \| 11\.5 \|/);
  assert.deepEqual([io.captures,io.reads,io.profiles.read().revision],[1,1,0]);
  assert.deepEqual(io.sent,[]);
});

test("only current-frame pure duplicates are reused and review revokes the shortcut",async t=>{
  const {io,call}=fixture(t);
  const query={...read,fields:[...fields,{id:"duplicate",label:"POWER"}],remember:"private-plan",
    derive:["total","repeated"].map(id=>({id,op:"sum",args:["power",2]})),format:"detail"};
  for(const [index,n] of [2,3,7].entries()){
    io.words=[word("Power: "+n)];
    const answer=await call(query);
    assert.equal(answer.state,"complete");
    assert.deepEqual(answer.values,{power:n,duplicate:n,total:n+2,repeated:n+2});
    assert.equal(answer.memory.saved,true);
    assert.equal(answer.memory.checked,index);
    assert.equal(answer.memory.reused,index===2?2:0);
    assert.equal(answer.metrics.optimized,answer.memory.reused);
    assert.deepEqual([io.captures,io.reads],[index+1,index+1]);
    if(index===2){
      for(const [kind,target] of [["declared","total"],["correlation","duplicate"]])
        assert.ok(answer.memory.relations.some(r=>r.kind===kind&&r.state==="supported"&&
          [r.from,r.to].includes("power")&&[r.from,r.to].includes(target)));
    }
  }
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data),/private-|power|total|duplicate/i);
  io.words=[];
  const review=await call(query);
  assert.equal(review.state,"review");
  assert.deepEqual(review.memory.refresh.sort(),["duplicate","power","repeated","total"]);
  assert.equal(review.values.total,null);
  io.words=[word("Power: 0")];
  const retry=await call(query);
  assert.deepEqual([retry.memory.checked,retry.metrics.optimized,retry.values.total],[0,0,2]);
  io.live.patch="new-patch";
  const fresh=await call({...query,format:"compact"});
  assert.equal(fresh.memory.checked,0);
  assert.equal(fresh.memory.relations,undefined);
  io.conflict=true;
  const conflict=await call(query);
  assert.equal(conflict.memory.saved,false);
  assert.equal(conflict.memory.warning,"conflict");
  assert.equal(io.profiles.read().revision,6);
});

test("unknown, duplicate and ambiguous readings cannot resolve a decision binding",async t=>{
  const {io,call}=fixture(t);
  const query={...read,derive:[{id:"total",op:"ratio",args:[20,"power"]}],decision,bind};
  for(const words of [[],[word("Power: 5"),word("Power: 6",40)],
    [word("Power: 3/7")],[word("Power: 1,000")],[word("Power: - 2")],[word("Power: 0")]]){
    io.words=words;
    const result=await call(query);
    assert.equal(result.state,"review");
    assert.equal(result.values.total,null);
    assert.ok(result.review.includes("total"));
    assert.equal(result.decision.state,"unknown");
    assert.equal(result.decision.winner,null);
  }
  io.words=[word("Power: 21")];
  assert.equal((await call({...read,fields:[{...fields[0],kind:"percent"}]})).values.power,null);
  assert.deepEqual(io.sent,[]);
});

test("malformed numeric fragments never become a bound score",async t=>{
  const {io,call}=fixture(t);
  const query={...read,decision,bind:[{...bind[0],from:"power"}]};
  for(const amount of ["O12","12O","1k","<12","--12","12+","12/","12%%",".12","12."]){
    io.words=[word("Power: "+amount)];
    const result=await call(query);
    assert.equal(result.values.power,null,amount);
    assert.equal(result.decision.state,"unknown",amount);
    assert.equal(result.decision.winner,null,amount);
  }
  io.words=[word("Power: −12,5 %")];
  assert.equal((await call(query)).values.power,-12.5);
});

test("hover readings keep surrounding labels but reject incomplete amounts",async t=>{
  const {io,call}=fixture(t);
  const initial=Buffer.from(io.pixels);
  io.onSend=()=>{
    if(io.sent.length%2===0){initial.copy(io.pixels);return}
    for(let y=20;y<60;y++)for(let x=15;x<120;x++){
      const ink=y>28&&y<48&&x%8<3;
      io.pixels.writeUInt32LE(ink?0xffeeeeee:0xff080808,4*(y*viewport.width+x));
    }
  };
  const query={...read,mode:"survey",viewport,watch:region,points:[{x:140,y:40}],rest:{x:147,y:75}};
  for(const [text,expected] of [["Power: 23",23],["+7.5% extra Power",7.5],
    ["Power: O12",null],["Power: - 12",null],["Power: <12",null],["Power 12k",null]]){
    io.words=[word(text)];
    const result=await call(query);
    assert.equal(result.metrics.verified,1,text);
    assert.equal(result.values.power,expected,text);
    assert.equal(result.state,expected===null?"review":"complete");
  }
});

test("computed decimals at inclusive decision constraints survive roundoff",async t=>{
  const {io,call}=fixture(t);
  io.words=[word("Power: 0.1")];
  const query={...read,derive:[{id:"total",op:"sum",args:["power",0.2]}],bind,
    decision:{...decision,options:[decision.options[1]],constraints:[{field:"score",max:0.3}]}};
  assert.equal((await call(query)).decision.winner,"other");
  io.words=[word("Power: 0.1001")];
  assert.equal((await call(query)).decision.state,"none");
});

test("a different comparison starts independent evidence for the same remembered fields",async t=>{
  const {call}=fixture(t);
  const query={...read,fields:[...fields,{id:"duplicate",label:"Power"}],remember:"plan",
    decision,bind:[{...bind[0],from:"power"}]};
  await call(query);
  await call(query);
  const changed=await call({...query,decision:{...decision,weights:{score:-1}}});
  assert.equal(changed.decision.winner,"other");
  assert.deepEqual([changed.memory.checked,changed.memory.reused],[0,0]);
  assert.equal((await call(query)).memory.reused,1);
});

test("take checks a fresh frame, compares the exact crop and consumes a ticket once",async t=>{
  const {io,call,prepare}=fixture(t);
  const ticket=await prepare();
  io.pixels[0]++;
  const out=await call(ticket);
  assert.equal(out.state,"complete");
  assert.equal(out.values.power,5);
  assert.equal(out.metrics.prefetched,true);
  assert.deepEqual([out.metrics.frames,io.captures,io.reads],[2,2,1]);
  assert.deepEqual(await call(ticket),{state:"expired"});
  const changed=await prepare();
  const lastPixel=(region.y+region.height-1)*viewport.width+region.x+region.width-1;
  io.pixels[4*lastPixel+3]--;
  assert.deepEqual(await call(changed),{state:"expired"});
  assert.deepEqual([io.captures,io.reads,io.profiles.read().revision],[4,2,0]);
  assert.deepEqual(io.sent,[]);
});

test("take rejects a resized capture even if the exact crop still matches",async t=>{
  const {io,call,prepare}=fixture(t);
  const ticket=await prepare();
  const frame=io.frame;
  io.frame=async()=>{
    const fresh=await frame();
    return {...fresh,height:fresh.height-1,data:fresh.data.subarray(0,-4*fresh.width)};
  };
  assert.deepEqual(await call(ticket),{state:"expired"});
  assert.deepEqual(await call(ticket),{state:"expired"});
  assert.equal(io.captures,2);
});

test("overdue preparation and cancellation during fresh capture invalidate a ticket",async t=>{
  const {io,call,prepare,drop}=fixture(t);
  const ocr=io.ocr;
  io.ocr=async()=>{await io.wait(5000);return ocr()};
  const slow=await prepare();
  assert.deepEqual(await call(slow),{state:"expired"});
  assert.equal(io.captures,1);
  io.ocr=ocr;
  const cancelled=await prepare();
  io.onCapture=drop;
  assert.deepEqual(await call(cancelled),{state:"expired"});
  assert.equal(io.captures,3);
});

test("replacement, timeout and layout changes expire prepared data, even during final capture",async t=>{
  const {io,prepare,call}=fixture(t);
  const replaced=await prepare(),expired=await prepare();
  assert.deepEqual(await call(replaced),{state:"expired"});
  await io.wait(10000);
  assert.deepEqual(await call(expired),{state:"expired"});
  const moved=await prepare();
  io.origin[0]++;
  assert.deepEqual(await call(moved),{state:"expired"});
  assert.equal(io.captures,3);
  const slow=await prepare();
  await io.wait(9999);
  io.onCapture=()=>io.wait(1);
  assert.deepEqual(await call(slow),{state:"expired"});
  const lost=await prepare();
  io.onCapture=()=>{io.lost=true};
  await assert.rejects(call(lost),/Focus lost/);
  io.lost=false;
  assert.deepEqual(await call(lost),{state:"expired"});
});

test("invalid expressions, bindings and unauthorized actions are rejected before capture",async t=>{
  const {io,call}=fixture(t);
  const invalidStep={op:"click",label:"Play",id:"o"+"0".repeat(16),expect:{label:"Ready"}};
  const run={...read,mode:"run",viewport,steps:[invalidStep],since:"a".repeat(24)};
  assert.equal(readOnly.safeParse(run).success,false);
  const incomplete=await call({...run,decision});
  assert.equal(incomplete.reason,"missing-fields");
  assert.equal(incomplete.metrics.sceneCalls,0);
  await assert.rejects(call({...run,decision:{...decision,weights:{score:0}}}),/nonzero/);
  for(const bad of [{fields:[...fields,...fields]},{fields:[{id:"constructor",label:"Power"}]},
    {mode:"prepare",remember:"private"},{mode:"prepare",steps:[invalidStep]},
    {region:{...region,width:300}},{mode:"take",ticket:run.since},{mode:"decide",decision},
    {derive:[{id:"sum",op:"sum",args:["later",2]}]},{derive:[{id:"x",op:"ratio",args:["power"]}]},
    {derive:[{id:"x",op:"eval",args:["power"]}]},{decision,bind},
    {decision,bind:[{option:"other",field:"score",from:"power"},{option:"other",field:"score",from:"power"}]},
    {mode:"survey",viewport,points:[{x:10,y:15}]},{...run,viewport:{...viewport,width:1}},
    {...run,steps:[{op:"clickNext",label:"Play",expect:{label:"Ready"}}]}])
    await assert.rejects(call({...read,...bad}));
  io.send=undefined;
  await assert.rejects(call(run),/authorized/);
  io.profiles=undefined;
  await assert.rejects(call({...read,remember:"lesson"}),/Memory disabled/);
  assert.equal(io.captures,0);
  assert.deepEqual(io.sent,[]);
});

test("run requires a current map, an unchanged hover target and two confirmed effect frames",async t=>{
  for(const scenario of ["moved","unconfirmed","success"]){
    const {io,call}=fixture(t);
    io.words=[word("Play")];
    const map=await io.scene({mode:"map",review:0});
    const step={op:"click",label:"Play",id:map.objects[0].id,expect:{label:"Ready"},timeoutMs:400};
    io.onSend=action=>{
      if(action==="hover"&&scenario==="moved")io.words=[word("Cancel")];
      if(action==="mouse-left"&&scenario==="success")io.words=[word("Ready"),word("Power: 9",40)];
    };
    const args={...read,mode:"run",viewport,steps:[step],since:map.cursor,remember:"trial"};
    const result=await call(args);
    assert.deepEqual(io.sent,scenario==="moved"?["hover"]:["hover","mouse-left"]);
    assert.equal(result.metrics.attempts,scenario==="moved"?0:1);
    if(scenario==="success"){
      assert.equal(result.state,"complete");
      assert.equal(result.values.power,9);
      assert.deepEqual([result.metrics.verified,result.metrics.sceneCalls,result.metrics.frames],[1,2,5]);
      assert.equal(io.profiles.read().revision,1);
    }else{
      assert.equal(result.state,"stopped");
      assert.equal(result.values,undefined);
      assert.equal(result.metrics.verified,0);
      assert.equal(io.profiles.read().revision,0);
    }
    assert.equal((await call(args)).state,"stopped");
    assert.deepEqual(io.sent,scenario==="moved"?["hover"]:["hover","mouse-left"]);
  }
});
