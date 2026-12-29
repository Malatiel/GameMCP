import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {createRequire} from "node:module";
import {runShortcut} from "./flow.mjs";
import {sameHighlightedItem} from "./inventory-aim.mjs";
import {createHoverProof,matchesHoverProof} from "./inventory-proof.mjs";
import {binding,occupied,stable,transferEvidence} from "./fast/api.mjs";

const root=["out-fast","out-fields-v2","out-fields"].map(dir=>new URL("./"+dir+"/server.mjs",import.meta.url))
  .find(path=>existsSync(new URL("node_modules/sharp/package.json",path)));
const sharp=root&&createRequire(root)("sharp");
const run=(name,fn)=>test(name,{skip:!sharp},fn);
const hash=png=>createHash("sha256").update(png).digest("hex").slice(0,16);
const lookup={mode:"lookup",scheme:"keyboard-mouse",context:"stash.inventory",action:"quick-transfer"};
const unknown={state:"unknown"};

async function fixture(){
  const png=(background,width=52,height=52)=>sharp({create:{width,height,channels:3,background}}).png().toBuffer();
  const source=await png("#234a8c"),empty=await png("#070809");
  const destination=await png("#070809",208,156);
  const transferred=await sharp(destination).composite([{input:source,left:52,top:52}]).png().toBuffer();
  const tab=await png("#644422",100,14),controls=await png("#ababab",75,12);
  const heads=[await png("#999911",100,20),await png("#339933",100,20)];
  const labels=new Map([[hash(heads[0]),["Stash"]],[hash(heads[1]),["Inventory"]]]);
  const before={source,empty,destination,tab,controls,heads};
  const after={...before,source:empty,destination:transferred};
  const transfer={...lookup,mode:"transfer",heads:[{prefix:"Stash"},{prefix:"Inventory"}],tabHash:hash(tab)};
  let data=null,revision=0;
  const profiles={
    game:"Fixture",
    read:()=>({data:structuredClone(data),revision}),
    commit(expected,value){
      assert.equal(expected,revision);
      data=structuredClone(value);
      return {ok:true,revision:++revision};
    }
  };
  const events=[];
  const io={api:{binding,occupied,stable,transferEvidence},sharp,profiles,patch:"0123456789abcdef",
    check(){},hash,sourceHash:hash(source),labels:async png=>labels.get(hash(png))??[],
    hover:()=>events.push("hover"),tap:g=>events.push(g),park:()=>events.push("park"),wait:async()=>{}};
  function move(args={},frames={},override={}){
    const captures=[{...before,...frames.before},{...before,...frames.hover},{...after,...frames.after}];
    let index=0;
    return runShortcut({...transfer,...args},{...io,frame:async()=>captures[Math.min(index++,2)],...override});
  }
  return {move,read:()=>runShortcut(lookup,io),events,before,after,labels,otherTab:await png("#995511",100,14)};
}

// A card opens against the top of a virtual window. Part of the source
// heading remains visible. OCR is the only substitute for screen reading.
async function cardFixture(){
  const {move,read,events,before,after,labels,otherTab}=await fixture();
  const rect=(x,y,width,height)=>({x,y,width,height});
  const width=640,height=360,source=rect(466,218,52,52);
  const heads=[{prefix:"Stash",region:rect(18,10,100,20)},{prefix:"Inventory",region:rect(386,10,100,20)}];
  const alternate={index:1,prefix:"Equipment",region:rect(510,10,100,20)};
  const card=rect(255,0,200,270);
  const tab=rect(18,50,100,14),controls=rect(510,50,75,12),destination=rect(8,147,208,156);
  const empty=rect(540,218,52,52);
  const proof={gesture:"ctrl-left",heads,alternates:[alternate],tab,controls,empty,destination};
  const clip=({data},{x:left,y:top,width:w,height:h})=>sharp(data,{raw:{width,height,channels:4}})
    .extract({left,top,width:w,height:h}).removeAlpha().png().toBuffer();
  const paint=(image,{x,y,width:w,height:h},pixel)=>{
    for(let row=0;row<h;row++)for(let col=0;col<w;col++){
      const p=((y+row)*width+x+col)*4,v=pixel(col,row);
      image.data[p]=image.data[p+1]=image.data[p+2]=v;
    }
  };
  const neutral={data:Buffer.alloc(width*height*4,Buffer.from([110,110,110,255])),width,height};
  paint(neutral,heads[1].region,()=>143);
  paint(neutral,alternate.region,()=>85);
  const motion=()=>({...neutral,data:Buffer.from(neutral.data)});
  const open=motion();
  paint(open,card,(x,y)=>x>10&&x<185&&y>9&&y%16<10&&x%8<3?240:14);
  labels.set(hash(await clip(neutral,alternate.region)),["Equipment"]);
  labels.set(hash(await clip(open,card)),["Blue crystal","Strength 15"]);
  const aimed={...before,raw:open,heads:[before.heads[0],await clip(open,heads[1].region)]};
  const withCard=async({args={},base={},hover={},second={},latest={},rest={},override={}}={})=>{
    const frames=[{...before,raw:neutral,...base},{...aimed,...hover},{...aimed,...hover,...second},
      {...aimed,...hover,...latest},{...after,...rest}];
    let index=0;
    return move({...proof,...args},{},{source,clip,frame:async()=>frames[Math.min(index++,4)],...override});
  };
  return {withCard,events,read,labels,alternate,clip,aimed,neutral,before,otherTab,card};
}

run("a partial heading occlusion at the window edge can use one independent visible label",async()=>{
  const {withCard,events}=await cardFixture();
  const result=await withCard();
  assert.equal(result.ok,true);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
});

run("visible headings do not authorize a substituted occupied item or empty reference",async()=>{
  const {move,events,before}=await fixture();
  const other=await sharp(before.source).linear(1,35).png().toBuffer();
  const gesture="ctrl-left";
  for(const [hover,override] of [
    [{source:other},{}],
    [{source:other},{hoverHash:hash(before.source)}],
    [{empty:other},{}]
  ]){
    await assert.rejects(move({gesture},{hover},override),e=>e.beforeTap===true);
    assert.ok(!events.includes(gesture));
  }
  const ok=await move({gesture},{hover:{source:other}},{hoverHash:hash(other)});
  assert.equal(ok.ok,true);
  assert.equal(events.filter(e=>e===gesture).length,1);
});

// Each render has its own buffer. The inventory comparator runs on full
// frames; source, reference, tab and panel guards still use actual PNGs.
const copyFrame=raw=>({...raw,data:Buffer.from(raw.data)});
async function aimedFixture(){
  const f=await fixture();
  const raw=(tint=false)=>{
    const data=Buffer.alloc(52*52*4,Buffer.from(tint?[22,61,37,255]:[22,30,62,255]));
    for(let y=14;y<38;y++)for(let x=14;x<38;x++)
      data.writeUInt32LE((x+y)%2?0xffaaaaff:0xff666644,4*(52*y+x));
    return {width:52,height:52,data};
  };
  const png=frame=>sharp(frame.data,{raw:{width:52,height:52,channels:4}}).png().toBuffer();
  const base=raw(),tinted=raw(true);
  const before={...f.before,raw:base,source:await png(base)};
  const first={...before,source:await png(tinted),raw:tinted};
  const last={...first,raw:copyFrame(first.raw)};
  const destination=await sharp(before.destination).composite([{input:before.source,left:52,top:52}]).png().toBuffer();
  const evidence=[];
  function verifyHover(frames){
    evidence.push(frames);
    return sameHighlightedItem({...frames,regions:[{x:0,y:0,width:52,height:52}]});
  }
  const go=async({hover={},second={},override={},args={},samples=[{}]}={})=>{
    const frames=[before,{...first,...hover},{...last,...second},...samples.map(v=>({...f.after,destination,...v}))];
    let ms=0;
    return f.move({gesture:"ctrl-left",...args},{},{verifyHover,sourceHash:hash(before.source),frame:async()=>{
      assert.ok(frames.length,"extra capture");
      return frames.shift();
    },now:()=>ms,wait:async delay=>{ms+=delay},...override});
  };
  return {...f,before,first,last,evidence,go,png};
}

run("a private comparator can confirm an unfamiliar tint only on two identical fresh hovers",async()=>{
  const f=await aimedFixture();
  const out=await f.go();
  assert.equal(out.ok,true);
  assert.equal(out.diagnostics.aimVerified,true);
  assert.equal(out.diagnostics.elapsedMs,160);
  assert.equal(f.evidence.length,1);
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
});

run("a changed foreground under two identical tinted backgrounds cannot transfer",async()=>{
  const f=await aimedFixture();
  const raw=copyFrame(f.first.raw);
  raw.data.writeUInt32LE(0xff44cd55,(52*20+20)*4);
  const source=await f.png(raw);
  await assert.rejects(f.go({hover:{source,raw},second:{source,raw:copyFrame(raw)}}),
    e=>e.beforeTap===true&&e.code==="AIM_UNVERIFIED");
  assert.equal(f.evidence.length,1);
  assert.deepEqual(f.events,["hover","park"]);
  assert.deepEqual(await f.read(),unknown);
});

run("a required footprint check cannot be bypassed by a neutral centre or matching PNG",async()=>{
  for(const neutral of [false,true]){
    const f=await aimedFixture();
    const sample=neutral?f.before:f.first;
    let checks=0;
    await assert.rejects(f.go({hover:sample,second:{...sample,raw:copyFrame(sample.raw)},
      override:{requireHover:true,hoverHash:hash(sample.source),verifyHover:()=>{checks++;return false}}}),
      e=>e.beforeTap===true);
    assert.equal(checks,neutral?0:1);
    assert.deepEqual(f.events,["hover","park"]);
  }
});

run("private aim evidence cannot replace another observed hash or authorize inconsistent frames",async()=>{
  const f=await aimedFixture();
  const {before,first,otherTab}=f;
  for(const opts of [
    {override:{verifyHover:undefined},args:{verifyHover:()=>true}},
    {override:{hoverHash:hash(before.source)}},
    {hover:{empty:before.source}},
    {hover:{source:before.empty}},
    {hover:{raw:undefined}},
    {second:{raw:first.raw}},
    {second:{raw:before.raw}},
    {second:{source:before.source}},
    {second:{empty:before.source}},
    {second:{templateState:"occupied"}},
    {second:{tab:otherTab}},
    {second:{controls:before.source}},
    {second:{heads:[before.empty,before.heads[1]]}}
  ])await assert.rejects(f.go(opts),error=>error.beforeTap===true);
  assert.equal(f.evidence.length,0);
  for(const verifyHover of [()=>false,async()=>({ok:true}),()=>{throw Error("focus lost")}])
    await assert.rejects(f.go({override:{verifyHover}}),error=>error.beforeTap===true);
  assert.ok(!f.events.includes("ctrl-left"));
  assert.deepEqual(await f.read(),unknown);
});

run("an exact source uses the private fast path without another hover or comparator call",async()=>{
  const f=await fixture();
  let captures=0,ms=0;
  const result=await f.move({gesture:"ctrl-left"},{},{
    verifyHover:()=>assert.fail("unnecessary comparison"),
    frame:async()=>++captures<=2?f.before:f.after,
    now:()=>ms,wait:async delay=>{ms+=delay}
  });
  assert.equal(result.ok,true);
  assert.equal(captures,3);
  assert.equal(result.diagnostics.aimVerified,undefined);
  assert.equal(result.diagnostics.elapsedMs,160);
});

run("a covered heading rechecks the highlight using the post-OCR frame",async()=>{
  const {withCard,events,before,aimed,neutral}=await cardFixture();
  const source=await sharp(before.source).linear(1,35).png().toBuffer();
  const second=copyFrame(aimed.raw),latest=copyFrame(aimed.raw);
  const delays=[];
  const opts={hover:{source},second:{raw:second},latest:{raw:latest},override:{
    wait:async ms=>delays.push(ms),
    verifyHover:f=>f.before===neutral&&
      (f.first===aimed.raw&&f.last===second||f.first===second&&f.last===latest)
  }};
  await assert.rejects(withCard({...opts,latest:{source:before.source}}),e=>e.beforeTap===true);
  assert.ok(!events.includes("ctrl-left"));
  events.length=delays.length=0;
  const ok=await withCard(opts);
  assert.equal(ok.ok,true);
  assert.equal(ok.diagnostics.aimVerified,true);
  assert.deepEqual(delays,[85,45,70,205]);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
});

run("a corner change during covered-heading OCR invalidates the last full proof before tap",async()=>{
  const f=await cardFixture(),regions=[{x:460,y:212,width:64,height:64}],before=f.neutral,first=f.aimed.raw;
  for(let y=212;y<276;y++)for(let x=460;x<524;x++){
    const i=4*(y*before.width+x);
    if(x>=472&&x<490&&y>224&&y<238)first.data[i]=before.data[i]=(x+y)%2?204:90;
    else first.data[i+1]+=35;
  }
  const last=copyFrame(first),latest=copyFrame(first),p=createHoverProof({before,first,last,regions,card:f.card});
  assert.ok(p);
  latest.data[4*(212*before.width+460)]++;
  const src={x:466,y:218,width:52,height:52},view=await f.clip(before,src),source=await f.clip(first,src);
  const go=raw=>f.withCard({base:{source:view},hover:{source},second:{raw:last},latest:{raw},
    override:{sourceHash:hash(view),requireHover:true,verifyHover:frames=>matchesHoverProof(p,{...frames,regions})}});
  await assert.rejects(go(latest),e=>e.beforeTap===true&&/Footprint changed/.test(e.message));
  assert.ok(!f.events.includes("ctrl-left"));
  assert.equal((await go(copyFrame(first))).ok,true);
});

run("a temporarily hidden live reference never proves transfer until the original reappears",async()=>{
  const f=await aimedFixture();
  const hidden={empty:f.before.source,restoringReference:true};
  const ok=await f.go({samples:[hidden,{},hidden,{},{}]});
  assert.equal(ok.ok,true);
  assert.equal(ok.diagnostics.firstReason,"reference_changed");
  assert.equal(ok.diagnostics.samples,5);
  assert.equal(ok.diagnostics.referenceWaits,2);
  const timed=await f.go({samples:Array(6).fill(hidden)});
  assert.equal(timed.ok,false);
  assert.equal(timed.reason,"reference_changed");
  assert.equal(timed.diagnostics.samples,6);
  assert.equal(timed.diagnostics.referenceWaits,6);
  assert.deepEqual(await f.read(),unknown);
  await assert.rejects(f.go({samples:[hidden,{empty:f.before.source}]}),
    e=>e.diagnostics?.reason==="reference_changed"&&e.diagnostics.samples===2);
  await assert.rejects(f.go({samples:[{...hidden,tab:f.otherTab}]}),
    e=>e.diagnostics?.reason==="panel_changed"&&e.diagnostics.samples===1);
  assert.deepEqual(f.events,Array(4).fill(["hover","ctrl-left","park"]).flat());
});

run("a rejected tint can signal a single-item hold only after a checked return to rest",async()=>{
  const f=await aimedFixture();
  for(const options of [{hoverHash:hash(f.before.source)},{verifyHover:()=>false}]){
    const waits=[];
    f.events.length=0;
    await assert.rejects(f.go({override:{...options,wait:ms=>waits.push(ms)}}),
      e=>e.beforeTap===true&&e.code==="AIM_UNVERIFIED");
    assert.deepEqual(f.events,["hover","park"]);
    assert.equal(waits.filter(ms=>ms===170).length,1);
    assert.equal(waits.at(-1),170);
  }
  assert.deepEqual(await f.read(),unknown);
});

run("an interrupted park or any other failed check cannot signal a skippable source",async()=>{
  const f=await aimedFixture();
  const reject={verifyHover:()=>false};
  for(const options of [
    {override:{...reject,park(){throw Error("Focus lost")}}},
    {override:{...reject,wait(ms){if(ms===170)throw Error("interrupted")}}},
    {override:{...reject,check(){if(f.events.includes("park"))throw Error("Focus lost")}}},
    {override:{...reject,verifyHover:()=>undefined}},
    {override:{...reject,verifyHover:()=>{throw Error("unexpected capture")}}},
    {override:{...reject,hoverHash:"other"},hover:{empty:f.before.source}},
    {override:reject,second:{tab:f.otherTab}},
    {override:reject,second:{source:f.before.source}},
    {override:reject,second:{empty:f.before.source}},
    {override:reject,hover:{source:f.before.empty}},
    {override:{verifyHover:undefined,hoverHash:"other"}},
  ]){
    f.events.length=0;
    await assert.rejects(f.go(options),e=>e.beforeTap===true&&e.code!=="AIM_UNVERIFIED");
    assert.ok(!f.events.includes("ctrl-left"));
  }
  const {withCard,before,events}=await cardFixture();
  const hover={source:await sharp(before.source).linear(1,35).png().toBuffer()};
  await assert.rejects(withCard({hover,override:{...reject,hoverHash:"other"}}),e=>e.code!=="AIM_UNVERIFIED");
  assert.deepEqual(events,["hover","park"]);
});

run("a validated spare cannot replace the original reference in another context",async()=>{
  const f=await fixture();
  const hidden={empty:f.before.source,restoringReference:true};
  await assert.rejects(replay(f,[hidden]),e=>e.diagnostics?.reason==="reference_changed");
  const privateMove=await aimedFixture();
  const destination=await sharp(f.before.destination).negate().png().toBuffer();
  const changed=await privateMove.go({samples:[{...hidden,destination}]});
  assert.equal(changed.reason,"destination_transition");
  assert.equal(changed.diagnostics.samples,1);
  assert.deepEqual(privateMove.events,["hover","ctrl-left","park"]);
});

run("a hover tint needs a previous observation of the exact highlight on this cell",async()=>{
  const {withCard,events,before}=await cardFixture();
  const hover={source:await sharp(before.source).linear(1,35).png().toBuffer()};
  await assert.rejects(withCard({hover}),/cell changed/i);
  assert.ok(!events.includes("ctrl-left"));
  const override={hoverHash:hash(hover.source)};
  await assert.rejects(withCard({hover,override,latest:{source:before.source}}),/cell changed/i);
  assert.ok(!events.includes("ctrl-left"));
  events.length=0;
  const ok=await withCard({hover,override});
  assert.equal(ok.ok,true);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
});

run("a covered heading without supporting evidence stops before input and only parks the pointer",async()=>{
  const {withCard,events,read,labels,alternate,clip,neutral,aimed,card}=await cardFixture();
  const stopped=async options=>{
    events.length=0;
    await assert.rejects(withCard(options),error=>error.beforeTap===true);
    assert.deepEqual(events,["hover","park"]);
    assert.deepEqual(await read(),unknown);
  };
  await stopped({args:{alternates:undefined}});
  await stopped({args:{destination:{x:260,y:150,width:50,height:25}}});
  await stopped({args:{alternates:[{...alternate,index:0}]}});
  await stopped({hover:{raw:neutral}});
  await stopped({second:{raw:neutral}});
  const modal=hash(await clip(aimed.raw,card));
  labels.set(modal,["Confirm purchase","Cancel"]);
  await stopped({});
  labels.set(modal,["Blue crystal"]);
  const id=hash(await clip(neutral,alternate.region));
  labels.set(id,["Equipment","Equipment"]);
  await stopped({});
  labels.set(id,["Unrelated"]);
  await stopped({});
  labels.set(id,["Equipment","Sell"]);
  await stopped({});
});

run("alternate evidence never waives source, other heading, tab, controls, focus or post-transfer checks",async()=>{
  const {withCard,events,read,before,otherTab,aimed}=await cardFixture();
  for(const changed of [{source:before.empty},{source:before.heads[1]},{tab:otherTab},
    {heads:[before.empty,aimed.heads[1]]},{controls:before.empty}]){
    for(const phase of ["hover","second","latest"]){
      await assert.rejects(withCard({[phase]:changed}));
      assert.equal(events.includes("ctrl-left"),false);
    }
  }
  const changedLabel={...aimed.raw,data:Buffer.from(aimed.raw.data)};
  changedLabel.data[(640*12+511)*4]=240;
  for(const phase of ["hover","second","latest"]){
    await assert.rejects(withCard({[phase]:{raw:changedLabel}}),/label/i);
    assert.equal(events.includes("ctrl-left"),false);
  }
  const exposed={...aimed.raw,data:Buffer.from(aimed.raw.data)};
  for(let y=10;y<30;y++)exposed.data.fill(0,(640*y+458)*4,(640*y+486)*4);
  for(const phase of ["hover","second","latest"]){
    await assert.rejects(withCard({[phase]:{raw:exposed}}),/heading|card/i);
    assert.equal(events.includes("ctrl-left"),false);
  }
  events.length=0;
  await assert.rejects(withCard({override:{check(){if(events.length)throw Error("Focus lost")}}}),/focus/i);
  assert.deepEqual(events,["hover"]);
  events.length=0;
  await assert.rejects(withCard({rest:{heads:aimed.heads}}),/panel/i);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
  assert.deepEqual(await read(),unknown);
});

run("only two verified transfers enable reuse and each request taps once",async()=>{
  for(const gesture of ["ctrl-left","shift-left","shift-right","ctrl-right","mouse-left","mouse-right"]){
    const {move,read,events}=await fixture();
    assert.deepEqual(await read(),unknown);
    await assert.rejects(move(),/gesture/i);
    for(let count=1;count<=3;count++){
      const result=await move(count<=2?{gesture}:{});
      assert.equal(result.ok,true);
      assert.deepEqual(result.binding,{state:count===1?"observed":"confirmed",count,gesture});
      assert.deepEqual(await read(),result.binding);
      if(count===1)await assert.rejects(move(),/gesture/i);
    }
    assert.deepEqual(events,Array(3).fill(["hover",gesture,"park"]).flat());
  }
});

run("a stale source, empty cell, wrong tab, control scheme or panel cannot trigger a click",async()=>{
  const {move,read,events,before,otherTab}=await fixture();
  const {source,empty,heads}=before;
  const explicit={gesture:"ctrl-left"};
  await assert.rejects(move({gesture:"win-left"}),/gesture/i);
  await assert.rejects(move({...explicit,scheme:"gamepad"}),/scheme/i);
  await assert.rejects(move(explicit,{before:{heads:[source,heads[1]]}}),/panel/i);
  await assert.rejects(move(explicit,{},{labels:async()=>["Stash","Sell"]}),/panel/i);
  await assert.rejects(move(explicit,{before:{tab:otherTab}}),/tab/i);
  await assert.rejects(move({...explicit,controlsHash:hash(empty)}),/control/i);
  await assert.rejects(move(explicit,{},{sourceHash:hash(empty)}),/cell/i);
  await assert.rejects(move(explicit,{before:{source:empty}},{sourceHash:hash(empty)}),/occupied/i);
  assert.deepEqual(events,[]);
  await assert.rejects(move(explicit,{hover:{tab:otherTab}}),/tab/i);
  await assert.rejects(move(explicit,{hover:{controls:empty}}),/controls/i);
  await assert.rejects(move(explicit,{hover:{source:empty}}),/occupied/i);
  assert.ok(events.every(event=>event==="hover"||event==="park"));
  assert.deepEqual(await read(),unknown);
});

run("a plan rejected before dispatch does not revoke a verified shortcut",async()=>{
  const {move,read,events}=await fixture();
  for(let n=0;n<2;n++)await move({gesture:"ctrl-left"});
  const known=await read();
  assert.equal(known.state,"confirmed");
  events.length=0;
  await assert.rejects(move({},{},{tap(){throw Object.assign(Error("Expired plan"),{beforeTap:true})}}),/expired/i);
  assert.deepEqual(events,["hover"]);
  assert.deepEqual(await read(),known);
});

run("unverified destination after a click revokes the learned shortcut without retrying",async()=>{
  const {move,read,events,before}=await fixture();
  for(let n=0;n<2;n++)assert.equal((await move({gesture:"ctrl-left"})).ok,true);
  events.length=0;
  const result=await move({},{after:{destination:before.destination}});
  assert.equal(result.ok,false);
  assert.deepEqual(result.binding,unknown);
  assert.deepEqual(await read(),unknown);
  await assert.rejects(move(),/gesture/i);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
});

run("a changed tab or interrupted capture after a click also revokes the hint",async()=>{
  const {move,read,events,otherTab}=await fixture();
  for(let n=0;n<2;n++)await move({gesture:"ctrl-left"});
  events.length=0;
  await assert.rejects(move({},{after:{tab:otherTab}}),/tab/i);
  assert.deepEqual(await read(),unknown);
  assert.deepEqual(events,["hover","ctrl-left","park"]);
  await move({gesture:"ctrl-left"});
  await assert.rejects(move({gesture:"ctrl-left"},{},{park(){throw Error("Focus lost")}}),/focus/i);
  assert.deepEqual(await read(),unknown);
});

// Only screen captures and the monotonic clock are scripted. Occupancy,
// verification and shortcut learning run against the actual PNGs.
async function replay({move,before,after},samples,{delay=0,stopAt}={}){
  let captures=0,clock=0;
  const result=await move({gesture:"ctrl-left"},{},{
    now:()=>clock,wait:async ms=>{clock+=ms},
    check(){if(stopAt!==undefined&&captures>=stopAt+2)throw Error("Focus lost")},
    frame:async()=>{
      const i=captures++-2;
      if(i<0)return before;
      clock+=delay;
      assert.ok(i<samples.length,"Read past end of verification sequence");
      return {...after,...samples[i]};
    }
  });
  assert.equal(result.diagnostics.samples,captures-2);
  assert.equal(result.diagnostics.elapsedMs,clock-85);
  return result;
}

run("one conclusive post-click frame incurs no polling",async()=>{
  const f=await fixture();
  const result=await replay(f,[{}]);
  assert.equal(result.ok,true);
  assert.deepEqual(result.diagnostics,{stage:"transfer",firstReason:"verified",reason:"verified",
    firstDiffPpm:0,firstMeanMilli:0,diffPpm:0,meanMilli:0,samples:1,elapsedMs:275});
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
});

// Replay WGC timing with actual PNG verification. A raw probe can save a
// wait, but the normal frame provider still has to establish the transfer.
async function streamingMove(f,{sequence=["after","after"],samples=[{}],delay=4,deny=false}={}){
  const region=(x,y,width,height)=>({x,y,width,height});
  const source=region(0,0,52,52),empty=region(52,0,52,52),destination=region(0,52,208,156);
  const tab=region(0,208,100,14),controls=region(100,208,75,12);
  const heads=[{region:region(0,222,100,20),prefix:"Stash"},{region:region(100,222,100,20),prefix:"Inventory"}];
  const raster=async state=>{
    const data=await sharp({create:{width:208,height:242,channels:4,background:"#000"}})
      .composite([source,empty,destination,tab,controls,...heads.map(h=>h.region)]
        .map(({x,y},i)=>({input:[state.source,state.empty,state.destination,state.tab,state.controls,...state.heads][i],
          left:x,top:y}))).raw().toBuffer();
    return {width:208,height:242,data};
  };
  const before=await raster(f.before),after=await raster(f.after);
  const raw={before,after,tab:await raster({...f.after,tab:f.otherTab}),
    covered:await raster({...f.after,heads:[f.before.heads[0],f.before.heads[0]]}),
    obscured:await raster({...f.after,empty:f.before.source}),
    shifted:await raster({...f.after,destination:await sharp(f.after.destination).flop().png().toBuffer()})};
  const tinted=await sharp(f.before.source).linear(1,35).png().toBuffer();
  const frames=[{...f.before,raw:before},...Array.from({length:deny?2:1},()=>({...f.before,
    source:deny?tinted:f.before.source,raw:copyFrame(before)})),...samples.map(sample=>({...f.after,...sample}))];
  let probes=0,clock=0;
  const run=()=>f.move({gesture:"ctrl-left",heads,tab,controls,empty,destination},{},{
    source,verifyHover:()=>false,now:()=>clock,wait:async ms=>{clock+=ms},
    frame:async()=>{assert.ok(frames.length);return frames.shift()},
    probe:async()=>{
      assert.equal(f.events.at(-1),"park");
      clock+=delay;
      const current=sequence[probes++];
      if(current==="lost")throw Error("Focus lost");
      if(current==="reused")return before;
      assert.ok(raw[current],"unexpected probe");
      return copyFrame(raw[current]);
    }
  });
  return {run,probes:()=>probes,elapsed:()=>clock};
}

run("a streaming inventory can settle early only after two stable reads and a fresh full proof",async()=>{
  const f=await fixture(),fast=await streamingMove(f);
  const result=await fast.run();
  assert.equal(result.ok,true);
  assert.equal(fast.probes(),2);
  assert.equal(result.diagnostics.samples,1);
  assert.equal(result.diagnostics.elapsedMs,116); // 70 + 24 + 14 + two 4 ms reads, formerly 160
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  const late=await streamingMove(f,{samples:Array(6).fill(f.before)});
  const unconfirmed=await late.run();
  assert.equal(unconfirmed.ok,false);
  assert.equal(unconfirmed.reason,"source_unchanged");
  assert.deepEqual(await f.read(),unknown);
  assert.equal(f.events.filter(a=>a==="ctrl-left").length,2);
});

run("an unready, changing or slow stream keeps the normal delay and cannot mask a focus or tab change",async()=>{
  for(const options of [{sequence:["before"]},{sequence:["after","shifted"]},
    {sequence:["covered"]},{sequence:["after","obscured"]},
    {delay:32,sequence:["after"]},{delay:88,sequence:["after"]}]){
    const f=await fixture(),slow=await streamingMove(f,options);
    const result=await slow.run();
    assert.equal(result.ok,true);
    assert.equal(slow.probes(),options.sequence.length);
    assert.ok(result.diagnostics.elapsedMs>=160);
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  }
  for(const stop of ["lost","tab","reused"]){
    const f=await fixture(),cancelled=await streamingMove(f,{sequence:["after",stop]});
    await assert.rejects(cancelled.run(),/Focus lost|Tab or controls changed|Invalid settling frame/);
    assert.equal(cancelled.probes(),2);
    assert.deepEqual(await f.read(),unknown);
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  }
});

run("a refused aim can return early only when two neutral probes agree, without dispatch",async()=>{
  for(const sequence of [["before","before"],["before","after"]]){
    const f=await fixture(),move=await streamingMove(f,{sequence,deny:true});
    await assert.rejects(move.run(),e=>e.beforeTap===true&&e.code==="AIM_UNVERIFIED");
    assert.equal(move.probes(),2);
    assert.equal(move.elapsed()-85-45,sequence[1]==="before"?46:170);
    assert.deepEqual(f.events,["hover","park"]);
    assert.deepEqual(await f.read(),unknown);
  }
});

run("after a delayed transfer only two consecutive matching proofs teach one observation",async()=>{
  const f=await fixture();
  const tinted=await sharp(f.before.empty).linear(1,35).png().toBuffer();
  const pending={destination:f.before.destination};
  const result=await replay(f,[{source:tinted},{},pending,{},{}]);
  assert.equal(result.ok,true);
  assert.deepEqual(result.binding,{state:"observed",gesture:"ctrl-left",count:1});
  assert.deepEqual(result.diagnostics,{stage:"transfer",firstReason:"source_not_empty",reason:"verified",
    firstDiffPpm:1000000,firstMeanMilli:35000,diffPpm:0,meanMilli:0,samples:5,elapsedMs:595});
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
});

run("moving destination, isolated last proof or late frame cannot confirm a transfer",async()=>{
  const f=await fixture();
  const shifted=await sharp(f.after.destination).flop().png().toBuffer();
  for(const [samples,delay] of [
    [[f.before,{},{destination:shifted},{},{destination:shifted},{}],0],
    [[...Array(5).fill(f.before),{}],0],
    [[f.before,{},{}],410],
    [[{}],1300]
  ]){
    f.events.length=0;
    const result=await replay(f,samples,{delay});
    assert.equal(result.ok,false);
    assert.equal(result.reason,"unstable");
    assert.equal(result.diagnostics.reason,"unstable");
    assert.deepEqual(await f.read(),unknown);
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  }
});

run("an ambiguous source never hides a destination transition",async()=>{
  const f=await fixture();
  const destination=await sharp(f.before.destination).negate().png().toBuffer();
  const result=await replay(f,[{...f.before,destination}]);
  assert.equal(result.ok,false);
  assert.equal(result.diagnostics.reason,"destination_transition");
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
});

run("each additional frame must preserve the screen, reference and focus",async()=>{
  const f=await fixture();
  for(const [frame,stopAt,reason] of [
    [{tab:f.otherTab},undefined,"panel_changed"],
    [{controls:f.before.empty},undefined,"panel_changed"],
    [{heads:[f.before.heads[0],f.before.empty]},undefined,"panel_changed"],
    [{empty:f.before.source},undefined,"reference_changed"],
    [{},2,"interrupted"]
  ]){
    await f.move({gesture:"ctrl-left"});
    f.events.length=0;
    await assert.rejects(replay(f,[f.before,frame],{stopAt}),e=>
      e.diagnostics?.reason===reason&&e.diagnostics.firstReason==="source_unchanged"&&
      e.diagnostics.samples===2);
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
    assert.deepEqual(await f.read(),unknown);
  }
});

run("cancellation during polling invalidates the shortcut before taking another frame",async()=>{
  const {move,read,events,before}=await fixture();
  const controller=new AbortController();
  const gesture="ctrl-left";
  await move({gesture});
  events.length=0;
  await assert.rejects(move({gesture},{after:before},{
    check:()=>controller.signal.throwIfAborted(),
    wait:async ms=>{if(ms===45)controller.abort()}
  }),e=>e.name==="AbortError"&&e.diagnostics?.reason==="interrupted"&&e.diagnostics.samples===1);
  assert.deepEqual(events,["hover",gesture,"park"]);
  assert.deepEqual(await read(),unknown);
});

async function fullGrid(){
  const f=await fixture();
  const before={...f.before,empty:f.before.source,templateState:"occupied"};
  const after={...f.after,empty:f.after.source,templateState:"empty"};
  return {...f,before,after};
}

run("a full grid needs two matching exact empty readings even on immediate success",async()=>{
  const f=await fullGrid();
  const result=await replay(f,[{},{}]);
  assert.equal(result.ok,true);
  assert.equal(result.binding.count,1);
  assert.equal(result.diagnostics.samples,2);
  assert.equal(result.diagnostics.elapsedMs,320);
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
});

run("full-grid occupancy is private and mandatory before and during hover",async()=>{
  const {move,events,before}=await fullGrid();
  const gesture="ctrl-left";
  for(const templateState of [undefined,"empty","uncertain","invalid"]){
    const changed={...before,templateState};
    await assert.rejects(move({gesture,templateState:"occupied"},{before:changed,hover:before}),/occupied/i);
    await assert.rejects(move({gesture},{before,hover:changed}),error=>error.beforeTap===true);
  }
  assert.ok(!events.includes(gesture));
});

run("a live reference cannot switch to a saved template during transfer",async()=>{
  const {move,events}=await fixture();
  const gesture="ctrl-left";
  await assert.rejects(move({gesture},{hover:{templateState:"occupied"}}),e=>e.beforeTap===true);
  assert.ok(!events.includes(gesture));
  await assert.rejects(move({gesture},{after:{templateState:"empty"}}),e=>
    e.diagnostics?.reason==="reference_changed"&&e.diagnostics.samples===1);
  assert.equal(events.filter(e=>e===gesture).length,1);
});

run("a verified highlight in a full grid still requires occupancy on each covered heading check",async()=>{
  const {withCard,before,events}=await cardFixture();
  const source=await sharp(before.source).linear(1,35).png().toBuffer();
  const options={base:{empty:before.source,templateState:"occupied"},
    hover:{source,empty:source,templateState:"occupied"},rest:{templateState:"empty"},
    override:{hoverHash:hash(source)}};
  for(const phase of ["second","latest"]){
    await assert.rejects(withCard({...options,[phase]:{templateState:"uncertain"}}),e=>e.beforeTap===true);
  }
  assert.ok(!events.includes("ctrl-left"));
  const result=await withCard(options);
  assert.equal(result.ok,true);
  assert.equal(result.diagnostics.samples,2);
  assert.equal(events.filter(e=>e==="ctrl-left").length,1);
});

run("an uncertain or occupied full-grid cell resets the consecutive proof requirement",async()=>{
  const f=await fullGrid();
  const uncertain={templateState:"uncertain"};
  const result=await replay(f,[f.before,{},uncertain,{},{}]);
  assert.equal(result.ok,true);
  assert.equal(result.diagnostics.samples,5);
  assert.equal(result.diagnostics.firstReason,"source_not_empty");
  assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  const pending=await replay(f,[{},...Array(5).fill(uncertain)]);
  assert.equal(pending.ok,false);
  assert.equal(pending.reason,"source_not_empty");
  assert.deepEqual(await f.read(),unknown);
});

run("full-grid verification cannot waive the source change, destination, or template state",async()=>{
  const f=await fullGrid();
  const unchanged={source:f.before.source,empty:f.before.source};
  const result=await replay(f,[unchanged]);
  assert.equal(result.ok,false);
  assert.equal(result.reason,"source_not_occupied");
  const missing=await replay(f,Array(6).fill({destination:f.before.destination}));
  assert.equal(missing.ok,false);
  assert.equal(missing.reason,"destination_unconfirmed");
  for(const templateState of [undefined,"unexpected"]){
    f.events.length=0;
    await assert.rejects(replay(f,[{},{templateState}]),e=>e.diagnostics?.reason==="reference_changed");
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  }
  assert.deepEqual(await f.read(),unknown);
});

run("a multi-cell item needs two matching whole-area readings even if its first cell is empty",async()=>{
  const first={footprint:"a".repeat(64)},second={footprint:"b".repeat(64)};
  for(const f of [await fixture(),await fullGrid()]){
    const result=await replay(f,[first,second,second]);
    assert.equal(result.ok,true);
    assert.equal(result.diagnostics.samples,3);
    assert.equal(JSON.stringify(result).includes(second.footprint),false);
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
    f.events.length=0;
    const unstable=await replay(f,[first,second,first,second,first,second]);
    assert.equal(unstable.ok,false);
    assert.equal(unstable.reason,"unstable");
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
    assert.deepEqual(await f.read(),unknown);
  }
});

run("a partial transfer resets the streak and cannot mask a destination transition",async()=>{
  const f=await fixture();
  const partial={footprint:false},complete={footprint:"f".repeat(64)};
  const result=await replay(f,[partial,complete,partial,complete,complete]);
  assert.equal(result.ok,true);
  assert.equal(result.diagnostics.firstReason,"source_not_empty");
  assert.equal(result.diagnostics.samples,5);
  const blocked=await replay(f,Array(6).fill(partial));
  assert.equal(blocked.ok,false);
  assert.equal(blocked.sourceEmpty,false);
  assert.equal(blocked.reason,"source_not_empty");
  const destination=await sharp(f.before.destination).negate().png().toBuffer();
  const changed=await replay(f,[{...partial,destination}]);
  assert.equal(changed.ok,false);
  assert.equal(changed.reason,"destination_transition");
  assert.deepEqual(f.events,Array(3).fill(["hover","ctrl-left","park"]).flat());
});

run("an invalid, missing or unexpected footprint cannot downgrade the proof",async()=>{
  const f=await fixture();
  const valid={footprint:"0".repeat(64)};
  for(const frames of [[valid,{}],[{footprint:false},{}],[f.before,valid],
    [{footprint:true}],[{footprint:"a".repeat(63)}],[{footprint:"g".repeat(64)}]]){
    f.events.length=0;
    await assert.rejects(replay(f,frames),error=>error.diagnostics?.reason==="reference_changed");
    assert.deepEqual(f.events,["hover","ctrl-left","park"]);
  }
});

run("a late error cannot classify a dispatched transfer as safe to repeat",async()=>{
  const {move,read,events}=await fixture();
  const gesture="ctrl-left";
  await move({gesture});
  events.length=0;
  const late=Object.freeze(Object.assign(Error("Expired plan"),{beforeTap:true}));
  await assert.rejects(move({gesture},{},{wait:async ms=>{if(ms===205)throw late}}),error=>
    error.beforeTap===false&&error.diagnostics?.reason==="interrupted"&&error.message===late.message);
  assert.deepEqual(events,["hover",gesture,"park"]);
  assert.deepEqual(await read(),unknown);
});
