import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {existsSync} from "node:fs";
import {createRequire} from "node:module";
import {runShortcut} from "./flow.mjs";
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
  return {move,read:()=>runShortcut(lookup,io),events,before,otherTab:await png("#995511",100,14)};
}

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
  await assert.rejects(move(explicit,{},{sourceHash:hash(empty)}),/cell/i);
  await assert.rejects(move(explicit,{before:{source:empty}},{sourceHash:hash(empty)}),/occupied/i);
  assert.deepEqual(events,[]);
  await assert.rejects(move(explicit,{hover:{tab:otherTab}}),/tab/i);
  await assert.rejects(move(explicit,{hover:{controls:empty}}),/controls/i);
  await assert.rejects(move(explicit,{hover:{source:empty}}),/occupied/i);
  assert.ok(events.every(event=>event==="hover"||event==="park"));
  assert.deepEqual(await read(),unknown);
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
