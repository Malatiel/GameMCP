import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtempSync,existsSync,readFileSync,rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {openProfiles} from "../profile-store.mjs";
import {memory} from "./memory.mjs";
import {recall} from "./knowledge.mjs";

const root=new URL("../out-fast/server.mjs",import.meta.url);
const windows=existsSync(root)&&process.platform==="win32";
const run=(name,fn)=>test(name,{skip:!windows},fn);
function host(t) {
  const dir=mkdtempSync(join(tmpdir(),"game-knowledge-"));
  t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const req=createRequire(root);
  const sharp=req("sharp");
  const {win32LimitedOcr}=req("./dist/index.js").default;
  const io={sharp,scope:"window-1",store:new Map(),patch:"0123456789abcdef",version:"release-a",
    profiles:openProfiles("UnknownGame.exe",{directory:dir}),width:560,height:378,
    ocr:async(buf,lang)=>JSON.parse(await win32LimitedOcr(buf,lang)).words};
  return {dir,io,sharp};
}
const study={mode:"study"};
const before=new URL("../fixtures/desktop-meter/before.png",import.meta.url);
const after=new URL("../fixtures/desktop-meter/after.png",import.meta.url);
const lesson={name:"Лоты",facts:[{key:"валюта",value:"Лимит задаётся в сферах возвышения"}],
  anchors:[{name:"Фильтр",region:{x:260,y:146,width:114,height:43},readout:{x:170,y:147,width:80,height:42}}]};
const demo=(name,fn)=>test(name,{skip:!windows||!existsSync(before)||!existsSync(after)},fn);

demo("learn once, reuse across MCP restart and scaling, derive live readout, keep raw OCR out of storage",async t=>{
  const {io,dir,sharp}=host(t);
  const image=readFileSync(before);
  io.read=async()=>image;
  const first=await memory(study,io);
  assert.equal(first.profile.state,"new");
  assert.ok(first.review[0].length>0);
  assert.ok(!JSON.stringify(io.profiles.read()).includes("Бюджет"));
  const taught=await memory({mode:"learn",after:first.hash,lesson},io);
  assert.equal(taught.profile.state,"learned");
  assert.equal(taught.profile.anchors[0].text,"10");
  const profiles=openProfiles("unknowngame",{directory:dir});
  const disk=readFileSync(join(dir,profiles.game+".json"),"utf8");
  for(const s of ["Найти","Бюджет в экзах","Demon Weaver","iVBORw0"])assert.ok(!disk.includes(s));
  const otherProcess={...io,profiles,store:new Map(),scope:"window-2",version:"release-b"};
  const hit=await memory(study,otherProcess);
  assert.equal(hit.profile.name,lesson.name);
  assert.deepEqual(hit.profile.facts,lesson.facts);
  assert.equal(hit.profile.state,"known");
  assert.equal(hit.review,undefined);
  const large=await sharp(image).resize(840,567).png().toBuffer();
  const scaled=await memory(study,{...otherProcess,width:840,height:567,read:async()=>large});
  assert.equal(scaled.profile.id,first.profile.id);
  assert.equal(scaled.profile.anchors[0].region.x,390);
  assert.equal(scaled.profile.anchors[0].text,"10");
  const other=await memory(study,{...io,store:new Map(),profiles:openProfiles("Other",{directory:dir})});
  assert.equal(other.profile.state,"new");
  assert.ok(!other.profile.name&&!other.profile.facts);
});
demo("tab adjacency and per-patch revalidation never expose obsolete notes",async t=>{
  const {io}=host(t);
  io.read=async()=>readFileSync(before);
  const a=await memory(study,io);
  await memory({mode:"learn",after:a.hash,lesson},io);
  const b=await memory(study,{...io,read:async()=>readFileSync(after)});
  assert.equal(b.profile.state,"new");
  assert.ok(!b.profile.facts);
  const back=await memory(study,io);
  assert.equal(back.profile.observedNext[0].id,b.profile.id);
  const old=recall({query:"валюта"},io);
  assert.equal(old.count,1);
  assert.deepEqual(old.screens[0].topics,["валюта"]);
  assert.ok(!old.screens[0].unverifiedHints);
  assert.deepEqual(recall({query:"валюта",detail:true},io).screens[0].unverifiedHints,lesson.facts);
  const patched={...io,patch:"aaaaaaaaaaaaaaaa",store:new Map()};
  const next=await memory(study,patched);
  assert.equal(next.profile.state,"patch");
  assert.equal(next.profile.previous.id,a.profile.id);
  assert.ok(!next.profile.facts&&!next.profile.anchors&&next.review.length===1);
  const stale=recall({query:"валюта"},patched);
  assert.equal(stale.screens[0].status,"old-build");
  assert.ok(!stale.screens[0].topics);
  assert.ok(!stale.screens[0].region&&!stale.screens[0].unverifiedHints);
  assert.ok(!(await memory(study,patched)).profile.facts);
});
demo("old facts require a review even with an unchanged image and matching executable",async t=>{
  const {io}=host(t);
  io.read=async()=>readFileSync(before);
  const first=await memory(study,io);
  await memory({mode:"learn",lesson,after:first.hash},io);
  const {revision,data}=io.profiles.read();
  data.screens[0].taught-=31*86400000;
  assert.ok(io.profiles.commit(revision,data).ok);
  const check=await memory(study,io);
  assert.equal(check.profile.state,"review");
  assert.ok(check.cached&&check.review.length===1&&!check.profile.facts&&!check.profile.anchors);
  const hints=recall({query:"валюта",detail:true},io).screens[0];
  assert.ok(!hints.unverifiedHints&&!hints.topics);
  const again=await memory({mode:"learn",lesson:{name:"Лоты",facts:[{key:"новое",value:"Перепроверено"}]},after:check.hash},io);
  assert.deepEqual(again.profile.facts,[{key:"новое",value:"Перепроверено"}]);
  assert.ok(!again.profile.anchors);
});
demo("cancelled or stale lessons cannot teach another window or a different screen",async t=>{
  const {io}=host(t);
  io.read=async()=>readFileSync(before);
  const a=await memory(study,io);
  const learn={mode:"learn",after:a.hash,lesson};
  const rev=io.profiles.read().revision;
  await assert.rejects(memory(learn,{...io,read:async()=>readFileSync(after)}),/changed/);
  await assert.rejects(memory(learn,{...io,scope:"other"}),/again/);
  await assert.rejects(memory(learn,{...io,check:()=>{throw Error("superseded")}}),/superseded/);
  await assert.rejects(memory({...learn,lesson:{anchors:[{name:"outside",region:{x:550,y:250,width:40,height:30}}]}},io),/visible/);
  assert.equal(io.profiles.read().revision,rev);
  await memory(learn,io);
  const refreshed=await memory({...study,refresh:true},io);
  assert.ok(!refreshed.profile.facts&&!refreshed.profile.anchors);
  assert.equal(refreshed.profile.state,"refreshed");
  assert.equal(recall({query:"валюта"},io).count,0);
});
function scene(sharp,number,change=false) {
  const symbol=change?'<rect x="36" y="46" width="72" height="72" fill="red"/>':
    '<circle cx="72" cy="82" r="34" fill="cyan"/><path d="M56 70h32v24h-32z" fill="#222"/>';
  return sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200">'+
    '<rect width="100%" height="100%" fill="#132030"/>'+symbol+
    '<g fill="white" font-family="Arial" font-size="29"><text x="155" y="45">Outpost Monitor</text>'+
    '<text x="155" y="100">Flux '+number+'</text><text x="155" y="165">Generator online</text></g></svg>')).png().toBuffer();
}
run("two live studies learn an unknown meter, read a fresh crop across restarts and quarantine old patches",async t=>{
  const {io,dir,sharp}=host(t);
  let png=await scene(sharp,6543);
  const sizes=[],ocr=io.ocr;
  Object.assign(io,{width:500,height:200,read:async()=>png,ocr:async(buf,lang)=>{
    const {width,height}=await sharp(buf).metadata();
    sizes.push([width,height]);
    return ocr(buf,lang);
  }});
  const ask={...study,language:"en-US"};
  const first=await memory(ask,io);
  assert.equal(first.profile.hud.state,"learning");
  assert.deepEqual(first.profile.hud.fields,[]);
  const second=await memory(ask,io);
  assert.equal(second.profile.hud.state,"ready");
  assert.equal(second.profile.hud.fields.find(e=>e.label==="Flux").value,"6543");
  assert.deepEqual(sizes,[[500,200],[500,200]]);
  assert.ok((await memory(ask,io)).cached);
  assert.equal(sizes.length,2);
  const query="hud:"+first.profile.id;
  png=await scene(sharp,7891);
  const restarted={...io,profiles:openProfiles("UnknownGame",{directory:dir}),scope:"window-2",store:new Map()};
  const live=await memory({...ask,query},restarted);
  assert.equal(live.state,"hud");
  assert.equal(live.fields[0].value,"7891");
  assert.ok(live.fields[0].region.x>=150&&live.fields[0].region.y>65);
  assert.ok(sizes.at(-1)[0]<500&&sizes.at(-1)[1]<200);
  assert.equal(restarted.store.size,0);
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data),/Flux|Outpost|"6543"|"7891"/);
  await memory({mode:"learn",language:ask.language,after:second.hash,lesson:{name:"Stale"}},{...io,read:async()=>scene(sharp,6543)});
  const patched={...restarted,patch:"aaaaaaaaaaaaaaaa"};
  const patch=await memory({...ask,query},patched);
  assert.equal(patch.profile.state,"patch");
  assert.equal(patch.profile.hud.state,"learning");
  assert.doesNotMatch(JSON.stringify(patch.profile),/Stale/);
  assert.notEqual(patch.profile.id,first.profile.id);
  assert.deepEqual(sizes.at(-1),[500,200]);
  const learned=await memory(ask,patched);
  assert.equal(learned.profile.hud.state,"ready");
  assert.ok(!learned.profile.name&&!learned.profile.facts&&!learned.profile.actions);
  const refresh=await memory({...ask,refresh:true},patched);
  assert.equal(refresh.profile.hud.state,"learning");
  assert.equal(refresh.profile.hud.fields.length,0);
});

run("a moved or duplicated meter drops its match, re-trains twice and never authorizes stale coordinates",async t=>{
  const {io,sharp}=host(t);
  const png=await scene(sharp,1234);
  const ask={...study,language:"en-US"};
  const word=(text,x,y,width=50)=>({text,bbox:{x,y,width,height:18}});
  const pair=x=>[word("Power",x,72),word("200",x+56,72,30)];
  const labels=[word("Outpost",10,8),word("Monitor",65,8),word("Generator",10,120),word("Online",80,120)];
  let items=pair(100);
  Object.assign(io,{width:500,height:200,read:async()=>png,ocr:async buf=>{
    const meta=await sharp(buf).metadata();
    return meta.width===500?[...labels,...items]:[];
  }});
  const a=await memory(ask,io);
  const b=await memory(ask,io);
  assert.equal(b.profile.hud.state,"ready");
  const query="hud:"+a.profile.id;
  items=pair(116);
  const moved=await memory({...ask,query},io);
  assert.equal(moved.state,"study");
  assert.equal(moved.profile.id,a.profile.id);
  assert.equal(moved.profile.hud.state,"learning");
  assert.deepEqual(moved.profile.hud.fields,[]);
  const current=await memory(ask,io);
  assert.equal(current.profile.hud.fields[0].region.x,116);
  items=[...pair(116),...pair(310)];
  const duplicate=await memory({...ask,query},io);
  assert.equal(duplicate.state,"study");
  assert.equal(duplicate.profile.hud,undefined);
  const {data,revision}=io.profiles.read();
  assert.deepEqual(data.screens[0].hud.rows,[]);
  data.screens[0].hud.rows=[{id:"untrusted",kind:"reading",box:[0,0,1,1],confirmed:true}];
  assert.ok(io.profiles.commit(revision,data).ok);
  const malformed=await memory({...ask,query},io);
  assert.equal(malformed.profile.state,"unavailable");
});
run("titled rows disambiguate duplicate Cyrillic labels and split thousands without storing skill names",async t=>{
  const {io,sharp}=host(t);
  const png=await sharp(await scene(sharp,1234)).resize(757,287).png().toBuffer();
  const region={x:67,y:362,width:757,height:287};
  const word=(text,x,y,width)=>({text,bbox:{x,y,width,height:20}});
  const first=[word("Искра",153,34,65),word("Уровень:20",375,37,120),word("увс:12",558,33,66),
    word("345",631,33,39),word("<",682,33,14)];
  const second=[word("Сфера",107,232,69),word("бурь",182,232,52),word("Уровень:",373,236,99),
    word("19",477,236,25),word("увс•.9 500",551,231,112)];
  let words=[...second,...first].reverse();
  Object.assign(io,{width:3440,height:1440,read:async()=>png,ocr:async()=>words});
  const ask={...study,region};
  const a=await memory(ask,io);
  const b=await memory(ask,io);
  const values=report=>report.profile.hud.fields.map(({context,label,value})=>[context,label,value]);
  assert.equal(a.profile.hud.state,"learning");
  assert.deepEqual(values(b),[["Искра","Уровень","20"],["Искра","увс","12345"],
    ["Сфера бурь","Уровень","19"],["Сфера бурь","увс","9500"]]);
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data),/Искра|бурь|увс|Уровень|"12345"|"9500"/);
  const details=[word("увс:",558,33,45),word("12345.67",609,33,94)];
  words=[...first.slice(0,2),...details,...second];
  const updated=await memory(ask,{...io,store:new Map()});
  assert.deepEqual(values(updated)[1],["Искра","увс","12345.67"]);
  words=[...first.slice(1),...second.slice(2)];
  const anonymous=await memory(ask,{...io,store:new Map()});
  assert.equal(anonymous.profile.hud,undefined);
});
run("Windows OCR on two named skill rows retains context in a smaller live crop",async t=>{
  const {io,sharp}=host(t);
  const region={x:67,y:362,width:757,height:287};
  const row=(y,name,level,value)=>'<text x="128" y="'+y+'">'+name+'</text>'+
    '<text x="370" y="'+(y+3)+'">Уровень: '+level+'</text>'+
    '<text x="551" y="'+(y-3)+'">УВС: '+value+'</text>';
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="757" height="287">'+
    '<rect width="100%" height="100%" fill="#132030"/><g fill="white" font-family="Arial" font-size="21">'+
    row(52,"Искра",20,"12 345")+row(252,"Сфера бурь",19,"9 500")+'</g></svg>')).png().toBuffer();
  Object.assign(io,{width:3440,height:1440,read:async()=>png});
  const ask={...study,region};
  const first=await memory(ask,io);
  assert.equal(first.profile.hud.pending,4);
  const ready=await memory(ask,io);
  assert.equal(ready.profile.hud.state,"ready");
  const compact=await memory({...ask,query:"hud:"+first.profile.id},io);
  assert.equal(compact.state,"hud");
  assert.ok(compact.region.width<region.width&&compact.region.height<region.height);
  assert.deepEqual(compact.fields.map(f=>[f.context,f.value]),
    [["Искра","20"],["Искра","12345"],["Сфера бурь","19"],["Сфера бурь","9500"]]);
});
run("novel property without hard-coded roles, changing digits, no reuse of stale icon coordinates",async t=>{
  const {io,sharp}=host(t);
  let img=await scene(sharp,6543);
  Object.assign(io,{width:500,height:200,read:async()=>img});
  const ask={...study,language:"en-US"};
  const a=await memory(ask,io);
  const note={name:"Generator",facts:[{key:"unit",value:"Flux"}],anchors:[{name:"emitter",
    region:{x:30,y:40,width:84,height:84},readout:{x:150,y:60,width:280,height:54}}]};
  img=await scene(sharp,6542);
  const learned=await memory({...ask,mode:"learn",lesson:note,after:a.hash},io);
  assert.equal(learned.profile.state,"learned");
  img=await scene(sharp,7891);
  const result=await memory(ask,io);
  assert.equal(result.profile.state,"known");
  assert.match(result.profile.anchors[0].text,/7891/);
  assert.doesNotMatch(JSON.stringify(io.profiles.read().data.screens[0].facts),/6543|7891/);
  img=await scene(sharp,7891,true);
  const altered=await memory(ask,io);
  assert.ok(["review","new"].includes(altered.profile.state));
  assert.ok(!altered.profile.facts&&!altered.profile.anchors?.[0].region);
  assert.equal(altered.review.length,1);
});
run("visual-only screen can be learned and a blank cannot, malformed profiles fail closed",async t=>{
  const {io,sharp}=host(t);
  const frame=await scene(sharp,1111);
  Object.assign(io,{width:500,height:200,read:async()=>frame,ocr:async()=>[]});
  const a=await memory(study,io);
  assert.equal(a.profile.state,"new");
  await memory({mode:"learn",lesson:{name:"Schematic"},after:a.hash},io);
  const b=await memory(study,{...io,scope:"new",store:new Map()});
  assert.equal(b.profile.name,"Schematic");
  const blank=await sharp({create:{width:500,height:200,channels:3,background:"black"}}).png().toBuffer();
  assert.equal((await memory(study,{...io,read:async()=>blank})).profile.state,"insufficient");
  const stale=io.profiles.commit(io.profiles.read().revision,{schema:999,screens:[]});
  assert.equal((await memory(study,io)).profile.state,"unavailable");
  assert.equal(io.profiles.read().revision,stale.revision);
});
