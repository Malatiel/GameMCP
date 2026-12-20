import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {mkdtempSync,rmSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {icon} from "./icons.mjs";
import {openProfiles} from "../profile-store.mjs";

const sharp=createRequire(new URL("../out-fast/server.mjs",import.meta.url))("sharp");
const id="radar.arrow",rect=(x,y,n=40)=>({x,y,width:n,height:n}),box=rect(17,9);
const arrow='<path d="M4 20 L19 5 V14 H36 V26 H19 V35 Z"/>';
const plus='<path d="M14 5 H26 V14 H35 V26 H26 V35 H14 V26 H5 V14 H14 Z"/>';
const background="#131822";
const draw=(box,shape=arrow,fill="#f7ad2a")=>({left:box.x,top:box.y,input:Buffer.from(
  '<svg xmlns="http://www.w3.org/2000/svg" width="'+box.width+'" height="'+box.height+
  '" viewBox="0 0 40 40"><g fill="'+fill+'">'+shape+'</g></svg>')});

async function fixture(t) {
  const directory=mkdtempSync(join(tmpdir(),"icon-profile-"));
  t.after(()=>rmSync(directory,{recursive:true,force:true}));
  const open=(exe="Rocket")=>openProfiles(exe,{directory});
  const reads=[];
  let png;
  const io={sharp,width:276,height:144,patch:"one",profiles:open(),read:async region=>{
    reads.push(region);
    const {x:left,y:top,width,height}=region;
    return sharp(png).extract({left,top,width,height}).png().toBuffer();
  }};
  const set=async (...icons)=>{
    png=await sharp({create:{width:io.width,height:io.height,channels:3,background}})
      .composite(icons).png().toBuffer();
  };
  await set(draw(box));
  const run=(learn,region,changes={})=>icon({mode:"icon",icon:{id,learn},region},{...io,...changes});
  const learn=async()=>assert.equal((await run(true,box)).state,"learned");
  return {io,set,learn,run,reads,open};
}

test("icons persist without raw crops or aliases, isolate games and builds, search a fresh screen",async t=>{
  const {run,open,io,reads,set,learn}=await fixture(t);
  assert.equal((await run()).state,"unknown");
  assert.equal(reads.length,0);
  await learn();
  const first=io.profiles.read();
  assert.doesNotMatch(JSON.stringify(first.data),/radar|arrow|Rocket|iVBOR/);
  assert.ok(JSON.stringify(first.data.icons).length<500);
  for(const scope of [{profiles:open("Other")},{patch:"two"}])
    assert.equal((await run(false,undefined,scope)).state,"unknown");
  const target=rect(157,83);
  await set(draw(rect(5,3),plus),draw(target),draw(rect(83,13),arrow,"#14beef"));
  const result=await run(false,undefined,{profiles:open()});
  assert.equal(result.state,"located");
  assert.deepEqual(result.region,target);
  assert.deepEqual(reads.at(-1),target);
  assert.equal(io.profiles.read().revision,first.revision);
  await set(draw(rect(5,3),plus),draw(rect(83,13),arrow,"#14beef"));
  assert.equal((await run()).reason,"missing");
  first.data.icons[0].at-=31*86400000;
  assert.ok(io.profiles.commit(first.revision,first.data).ok);
  assert.equal((await run()).state,"unknown");
});

test("supports common HUD scales, clipped search areas, resizing and edge positions",async t=>{
  const {io,learn,set,run}=await fixture(t);
  await learn();
  for(const n of [20,30,40,50,60,80]){
    const target=rect(io.width-n,io.height-n,n);
    await set(draw(target));
    const r=await run(false,{x:91,y:10,width:185,height:134});
    assert.equal(r.state,"located","size "+n+" "+JSON.stringify(r));
    assert.deepEqual(r.region,target);
  }
  io.height*=1.375;
  const target=rect(123,97,55);
  await set(draw(target));
  assert.deepEqual((await run()).region,target);
});

test("a small icon stays recognizable when resized to the hash grid dimensions",async t=>{
  const {run,set}=await fixture(t);
  const original=rect(21,8,32),small=rect(98,97,16);
  await set(draw(original));
  assert.equal((await run(true,original)).state,"learned");
  await set(draw(small));
  assert.deepEqual((await run()).region,small);
  await set(draw(small),draw(original));
  assert.equal((await run()).reason,"ambiguous");
});

test("repeated icons require a narrower region, a changing match cannot be reused",async t=>{
  const {run,learn,set,io}=await fixture(t);
  await learn();
  const other=rect(153,81,60);
  await set(draw(other),draw(box));
  const ambiguous=await run();
  assert.equal(ambiguous.reason,"ambiguous");
  assert.equal(ambiguous.region,undefined);
  assert.deepEqual((await run(false,{x:110,y:38,width:134,height:105})).region,other);
  let frame=0;
  const alternating=()=>({read:async region=>{
    if(++frame%2===0)await set();
    return io.read(region);
  }});
  const change=await run(false,box,alternating());
  assert.equal(change.reason,"changed");
  assert.equal(change.region,undefined);
  const old=io.profiles.read().revision;
  await set(draw(box,plus));
  assert.equal((await run(true,box,alternating())).reason,"changed");
  assert.equal(io.profiles.read().revision,old);
});

test("full-window and candidate limits request a smaller area without silently dropping matches",async t=>{
  const {run,learn,set,io,reads}=await fixture(t);
  await learn();
  const count=reads.length;
  const large=await run(false,undefined,{width:5000,height:3000});
  assert.equal(large.reason,"narrow-search");
  assert.equal(reads.length,count);
  io.height=400;
  io.width=400;
  await set(...Array.from({length:81},(_,i)=>draw(rect(43*(i%9),43*Math.floor(i/9)))));
  const many=await run();
  assert.equal(many.reason,"narrow-search");
  assert.equal(many.region,undefined);
  assert.deepEqual((await run(false,rect(0,0))).region,rect(0,0));
});

test("empty, malformed, conflicting and low-detail templates fail closed before writes",async t=>{
  const {reads,io,run,set}=await fixture(t);
  for(const area of [undefined,rect(-1,4),rect(0,0,9),rect(0,0,257),rect(245,34)])
    await assert.rejects(run(true,area),/region/);
  await assert.rejects(run(false,rect(120,4),{check(){throw Error("cancelled")}}),/cancelled/);
  assert.equal(reads.length,0);
  const bad={profiles:{game:"g",read:()=>({data:{schema:1,screens:[],icons:[{}]}})}};
  assert.equal((await run(true,box,bad)).state,"unavailable");
  assert.equal((await run(true,box,{profiles:null})).state,"disabled");
  await set();
  assert.equal((await run(true,box)).reason,"low-detail");
  assert.equal(io.profiles.read().data,null);
  await set(draw(box));
  const conflict=await run(true,box,{read:async area=>{
    if(!io.profiles.read().data)assert.ok(io.profiles.commit("",{schema:1,screens:[],routes:[]}).ok);
    return io.read(area);
  }});
  assert.equal(conflict.state,"unavailable");
  assert.match(conflict.warning,/conflict/);
  assert.deepEqual(io.profiles.read().data,{schema:1,screens:[],routes:[]});
});
