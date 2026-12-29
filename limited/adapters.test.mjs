import test from "node:test";
import assert from "node:assert/strict";
import {mkdtempSync,writeFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {adapterFor,observe} from "./adapters.mjs";
import {execFileSync} from "node:child_process";

test("data-only game selection never grants an alternate process the market code",async t=>{
  assert.equal(adapterFor("pathofexilesteam").market,true);
  assert.equal(adapterFor("PathOfExileSteam.exe","generic").market,false);
  assert.equal(adapterFor("unlisted.exe").id,"generic");
  assert.equal(adapterFor("AoMRT_s.exe").language,"ru-RU");
  assert.throws(()=>adapterFor("Example","poe2"),/incompatible/);
  const dir=mkdtempSync(join(tmpdir(),"pack-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const pack={id:"poe2",executables:["Other.exe"],language:"ru-RU",panels:[]};
  const save=p=>writeFileSync(join(dir,p.id+".json"),JSON.stringify(p));
  save(pack);
  const p=adapterFor("Other",undefined,dir);
  assert.equal(p.market,false);
  await assert.rejects(observe(p,{mode:"scan",language:"ru-RU"},{},{}),/supported market/);
  save({...pack,id:"second"});
  assert.throws(()=>adapterFor("other",undefined,dir),/Ambiguous/);
  assert.equal(adapterFor("other","second",dir).id,"second");
  save({...pack,execute:"buy"});
  assert.throws(()=>adapterFor("other",undefined,dir),/Invalid game/);
});

test("HUD pack checks exact labels, refuses duplicates and falls back outside the pack language",async()=>{
  const a=adapterFor("flightdeck"),head={mode:"hud",language:"en-US"};
  let labels=["Bridge","Cargo hold","Thrusters","THRUSTERS"];
  const io={width:300,height:50,read:async region=>{assert.equal(region.width,300);return Buffer.from("sample")},
    ocr:async()=>labels.map(text=>({text}))};
  const x=await observe(a,head,{},io);
  assert.deepEqual(x,{state:"review",adapter:"flight-deck",panels:["bridge"],ambiguous:["systems"]});
  labels=["Cargo"];
  assert.equal((await observe(a,head,{},io)).state,"ready");
  labels=[];
  assert.equal((await observe(a,head,{},io)).state,"unknown");
  const raw={memory:arg=>arg.mode};
  assert.equal(await observe(a,{...head,language:"ru-RU"},raw,io),"layout");
});

test("packs require unique executable names and valid UTF-8 labels",t=>{
  const dir=mkdtempSync(join(tmpdir(),"pack-test-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=join(dir,"sample.json");
  const pack={id:"sample",executables:["Sample.exe"],language:"en-US",panels:[{id:"start",label:"Start"}]};
  const data=Buffer.from(JSON.stringify(pack));
  writeFileSync(file,Buffer.concat([Buffer.from([0xef,0xbb,0xbf]),data]));
  assert.equal(adapterFor("SAMPLE.EXE",undefined,dir).id,"sample");
  assert.equal(adapterFor("Sample.exe.exe",undefined,dir).id,"generic");
  writeFileSync(file,JSON.stringify({...pack,executables:["Sample.exe","sample.EXE"]}));
  assert.throws(()=>adapterFor("Sample",undefined,dir),/Invalid game adapter/);
  data[data.indexOf("Start")]=0xff;
  writeFileSync(file,data);
  assert.throws(()=>adapterFor("Sample",undefined,dir),/utf-8/i);
});

test("a fresh MCP client starts unconfigured, with scoped read-only and explicit input as separate cases",()=>{
  const status=env=>JSON.parse(execFileSync(process.execPath,["flow-client.mjs","--status"],{
    cwd:import.meta.dirname,windowsHide:true,encoding:"utf8",stdio:["ignore","pipe","pipe"],
    env:{...process.env,GAME_EXE:"",GAME_PROFILE:"",GAME_ADAPTER:"",GAME_INPUT:"",...env}}));
  const idle=status({});
  assert.equal(idle.game.configured,false);
  assert.equal(idle.usage,undefined);
  assert.equal(idle.game.input,false);
  const read=status({GAME_EXE:"FlightDeck.exe"});
  assert.equal(read.server.adapter,"flight-deck");
  assert.equal(read.game.input,false);
  assert.deepEqual(read.tools.toSorted(),["game_director","game_fast","game_flow","game_intent","game_read","game_scene","game_view","game_window"]);
  const write=status({GAME_EXE:"UninstalledGameMcpTest.exe",GAME_INPUT:"1"});
  assert.ok(write.tools.includes("game_shortcut")&&write.tools.includes("game_input"));
  assert.equal(write.tools.includes("game_rank"),false);
});
