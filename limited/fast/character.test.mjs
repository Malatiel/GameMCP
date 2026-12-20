import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync,mkdtempSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {character} from "./character.mjs";
import {binding} from "./knowledge.mjs";
import {openProfiles} from "../profile-store.mjs";

const server=new URL("../out-fast/server.mjs",import.meta.url);
const req=createRequire(server);
const sharp=existsSync(new URL("./node_modules/sharp/package.json",server))&&req("sharp");
const run=(name,body)=>test(name,{skip:!sharp},body);
const id="player-one",panel="skills",main={id,panel};
const make=(key,y,props)=>({key,region:{x:14,y,width:120,height:24},...props});
const dps=make("spark.dps",8,{label:"УВС"}),ice=make("ice",40,{value:true});
const row=(text,x=3,y=6)=>({text,bbox:{x,y,width:18,height:20}});

function fixture(t){
  const directory=mkdtempSync(join(tmpdir(),"character-"));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const open=(game="Test",profile="")=>openProfiles(game,{profile,directory});
  const frame=Buffer.alloc(200*100*3,63),captured=[];
  const io={sharp,width:200,height:100,scope:"private-session",patch:"0011223344556677",profiles:open(),
    read:async({x:left,y:top,width,height})=>{
      captured.push([left,top,width,height]);
      return sharp(frame,{raw:{width:200,height:100,channels:3}})
        .extract({left,top,width,height}).png().toBuffer();
    },ocr:async()=>[row("250,75",70),row("УВС:"),row("14",32)]};
  const invoke=(c=main,options={},host={})=>character({mode:"character",character:c,...options},{...io,...host});
  return {io,open,invoke,captured,change:y=>frame[(y*200+19)*3]++};
}

run("one capture, unchanged patches avoid OCR and only changed values are returned",async t=>{
  const {io,invoke,change,captured}=fixture(t);
  const first=await invoke({...main,fields:[dps,ice]});
  assert.equal(first.state,"ready");
  assert.deepEqual(first.changed,{"spark.dps":14250.75,ice:true});
  assert.deepEqual(first.agent,["ice"]);
  assert.deepEqual(first.stats,{fields:2,hits:0,ocr:2});
  assert.deepEqual(captured,[[14,8,120,56]]);
  const initial=io.profiles.read();
  assert.doesNotMatch(JSON.stringify(initial.data),/player-one|private-session|УВС|250,75|iVBOR/);
  change(35); // between fields
  const same=await invoke();
  assert.equal(same.state,"unchanged");
  assert.deepEqual(same.stats,{fields:2,hits:2,ocr:0});
  assert.deepEqual(same.changed,{});
  assert.equal(same.values,undefined);
  assert.equal(io.profiles.read().revision,initial.revision);
  change(10);
  io.ocr=async()=>[row("УВС: 15 000")];
  const delta=await invoke();
  assert.equal(delta.state,"delta");
  assert.deepEqual(delta.changed,{"spark.dps":15000});
  assert.deepEqual(delta.stats,{fields:2,hits:1,ocr:2});
  assert.deepEqual((await invoke(main,{detail:true})).values,{"spark.dps":15000,ice:true});
  change(45);
  const unknown=await invoke();
  assert.equal(unknown.state,"review");
  assert.deepEqual(unknown.removed,["ice"]);
  assert.deepEqual(unknown.visual,["ice"]);
  assert.equal((await sharp(unknown.review[0]).metadata()).width,120);
  const next=await invoke({...main,fields:[{...ice,value:false}]},{detail:true});
  assert.deepEqual(next.changed,{ice:false});
  assert.deepEqual(next.values,{"spark.dps":15000,ice:false});
  assert.equal(next.stats.ocr,0);
});

run("wrong panel, mixed rows, extra counters and contradictory OCR invalidate the old value",async t=>{
  const {io,invoke}=fixture(t);
  const seed={...main,fields:[dps]};
  let alt=true;
  for(const sample of [
    ()=>[row("Мана 412")],()=>[row("УВС"),row("43",25,40)],()=>[row("УВС 100/210")],
    ()=>[row("УВС: 1 32")],()=>[],()=>[row((alt=!alt)?"УВС 20":"УВС 21")]
  ]){
    assert.equal((await invoke(seed,{refresh:true})).changed["spark.dps"],14250.75);
    const failed=await invoke(main,{refresh:true},{ocr:async()=>sample()});
    assert.deepEqual(failed.unresolved,["spark.dps"]);
    assert.deepEqual(failed.removed,["spark.dps"]);
    assert.deepEqual((await invoke({id})).panels[0].values,{});
  }
  const many=Array.from({length:6},(_,i)=>({...dps,key:"test."+i}));
  const failed=await invoke({...main,fields:many},{},{ocr:async()=>[]});
  assert.equal(failed.unresolved.length,7);
  assert.equal(failed.review.length,4);
  assert.equal(failed.visual.length,4);
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data),/Мана/);
});

run("persistent panels isolate games, patch, alias and profile, flag restarts and require relearning on resize",async t=>{
  const {io,invoke,open,captured}=fixture(t);
  await invoke({...main,fields:[dps,ice]});
  await invoke({id,panel:"stats",fields:[make("chaos",35,{label:"Хаос"})]}, {},
    {ocr:async()=>[row("Хаос −7 %")]});
  for(const host of [{profiles:open("Other")},{patch:"different"},{profiles:open("Test","other")}])
    assert.equal((await invoke({id},{},host)).state,"unknown");
  assert.equal((await invoke({id:"other"})).state,"unknown");
  const stored=await invoke({id},{},{profiles:open()});
  assert.equal(stored.state,"cached");
  assert.deepEqual(stored.panels.map(p=>[p.panel,p.values,p.stale]),
    [["stats",{chaos:-7},false],["skills",{"spark.dps":14250.75,ice:true},false]]);
  const restart={profiles:open(),scope:"new"};
  assert.ok((await invoke({id},{},restart)).panels.every(p=>p.stale));
  assert.equal((await invoke(main,{},{width:300})).state,"relearn");
  assert.equal((await invoke(main,{language:"en-US"})).state,"relearn");
  assert.equal(captured.length,2);
  const fresh=await invoke(main,{},restart);
  assert.deepEqual(fresh.stats,{fields:2,hits:0,ocr:2});
  assert.deepEqual(fresh.removed,["ice"]);
  const {revision,data}=io.profiles.read();
  data.characters[0].panels[0].at-=6*60000;
  assert.ok(io.profiles.commit(revision,data).ok);
  assert.equal((await invoke({id},{},restart)).panels[0].stale,true);
  assert.equal((await invoke(main,{},restart)).stats.ocr,2);
});

run("field validation precedes capture and cancelled input or a conflicting observation cannot write",async t=>{
  const {io,invoke,captured}=fixture(t);
  for(const fields of [[],[ice,ice],[{...ice,key:"constructor"}],[{...dps,value:23}],
      [{...ice,value:Infinity}],[{...dps,label:"123"}],[make("past",98,{value:0})],
      Array.from({length:25},(_,i)=>({...ice,key:"v"+i}))])
    await assert.rejects(invoke({...main,fields}),/field|character|label/i);
  const seed={...main,fields:[dps]};
  await assert.rejects(invoke(seed,{},{check(){throw Error("superseded")}}),/superseded/);
  assert.equal(captured.length,0);
  assert.equal(io.profiles.read().data,null);
  const gesture={mode:"observe",scheme:"keyboard-mouse",context:"stash",action:"transfer",gesture:"ctrl-left",success:true};
  const conflict=await invoke(seed,{},{ocr:async()=>{
    binding(gesture,io);
    return [row("УВС 0")];
  }});
  assert.equal(conflict.state,"unavailable");
  assert.match(conflict.warning,/conflict/);
  assert.equal(io.profiles.read().data.characters,undefined);
  await invoke(seed);
  assert.equal(binding({...gesture,mode:"lookup"},io).count,2);
  binding(gesture,io);
  assert.equal((await invoke({id})).panels[0].values["spark.dps"],14250.75);
});

run("bounded cache expires individual panels and malformed data suspends updates",async t=>{
  const {io,invoke}=fixture(t);
  const put=(alias,name)=>invoke({id:alias,panel:name,fields:[ice]});
  for(let n=0;n<9;n++)await put("alt"+n,panel);
  assert.equal((await invoke({id:"alt0"})).state,"unknown");
  for(let n=0;n<13;n++)await put(id,"panel"+n);
  assert.equal((await invoke({id})).panels.length,12);
  assert.equal((await invoke({id,panel:"panel0"})).state,"unknown");
  const {profiles}=io,{revision,data}=profiles.read();
  assert.equal(data.characters.length,8);
  data.characters[0].panels[0].at-=31*86400000;
  const aged=profiles.commit(revision,data);
  assert.ok(aged.ok);
  assert.equal((await invoke({id,panel:"panel12"})).state,"unknown");
  data.characters[0].panels[0].fields[0].value="not-a-number";
  const bad=profiles.commit(aged.revision,data);
  assert.ok(bad.ok);
  assert.equal((await put(id,panel)).state,"unavailable");
  assert.equal(profiles.read().revision,bad.revision);
});

const archived=new URL("../fixtures/desktop-meter/before.png",import.meta.url);
test("native OCR reads an isolated light digit without ever obtaining digits from its context",
  {skip:!sharp||process.platform!=="win32"},async t=>{
    const {invoke}=fixture(t);
    const {win32LimitedOcr}=req("./dist/index.js").default;
    const sample=async digit=>sharp(Buffer.from(`<svg width="40" height="28"><rect width="40" height="28" fill="black"/><text x="12" y="23" font-size="23" fill="white">${digit}</text></svg>`)).png().toBuffer();
    const fields=[{key:"stack",region:{x:0,y:0,width:40,height:28},label:"#"}];
    const read=digit=>invoke({...main,fields},{refresh:true},{read:()=>sample(digit),
      ocr:async(png,lang)=>JSON.parse(await win32LimitedOcr(png,lang)).words});
    assert.equal((await read("8")).changed.stack,8);
    assert.equal((await read("")).state,"review");
  });
run("numeric-only cells must be explicit, unambiguous and consistent",async t=>{
  const {invoke}=fixture(t);
  const read=(label,text)=>invoke({...main,fields:[make("funds",8,{label})]},{refresh:true},{ocr:async()=>[row(text)]});
  assert.equal((await read("#","20 500")).changed.funds,20500);
  for(const s of ["Gold 40","2/3","2 14","-","31:20"])assert.equal((await read("#",s)).state,"review");
  assert.equal((await read("Gold","100")).state,"review");
});
test("native Russian OCR on a real archived numeric label, including the repeat path",
  {skip:!sharp||process.platform!=="win32"||!existsSync(archived)},async t=>{
    const {invoke}=fixture(t);
    const {win32LimitedOcr}=req("./desktop-touch-engine.win32-x64-msvc.node");
    const {fileURLToPath}=await import("node:url");
    const host={width:560,height:378,read:async({x:left,y:top,width,height})=>
      sharp(fileURLToPath(archived)).extract({left,top,width,height}).png().toBuffer(),
      ocr:async(png,lang)=>JSON.parse(await win32LimitedOcr(png,lang)).words};
    const fields=[{key:"budget",region:{x:40,y:149,width:175,height:35},label:"Бюджет в экзах"}];
    const first=await invoke({...main,fields},{},host);
    assert.deepEqual(first.changed,{budget:10});
    assert.equal(first.stats.ocr,2);
    assert.equal((await invoke(main,{},host)).stats.ocr,0);
  });
