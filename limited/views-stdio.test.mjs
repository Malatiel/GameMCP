import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const region={x:12,y:20,width:8,height:8};
const regions=[{...region,x:40},region];
const hover={action:"hover",x:16,y:24};
const click={...hover,action:"mouse-left"};
async function fixture(t,pointer){
  const client=new Client({name:"views-check",version:"1"});
  const transport=new StdioClientTransport({
    command:process.execPath,cwd:import.meta.dirname,stderr:"pipe",
    args:["--permission","--allow-fs-read=.","--allow-addons","--disable-proto=throw",
      "--preserve-symlinks","--preserve-symlinks-main","--import","./fixtures/director-window.mjs","out-fast/server.mjs"],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"0",GAME_SKILLS:"0",
      GAME_ADAPTER:"generic",GAME_SCENE_FIXTURE:"1",GAME_POINTER_FIXTURE:pointer??""}
  });
  t.after(()=>client.close());
  await client.connect(transport);
  const send=(name,args)=>client.callTool({name,arguments:args},undefined,{timeout:5000});
  const call=async(name,args)=>{
    const r=await send(name,args);
    assert.ok(!r.isError,r.content[0].text);
    return {...JSON.parse(r.content[0].text),images:r.content.slice(1).map(block=>block.data)};
  };
  const refused=async(name,args,pattern)=>{
    const r=await send(name,args);
    assert.ok(r.isError);
    assert.match(r.content[0].text,pattern);
  };
  assert.deepEqual((await call("game_window",{})).matching,[{pid:417701,foreground:true,readiness:"ready"}]);
  return {call,refused};
}

test("exact multi-label reads keep the same input restrictions as a single label",async t=>{
  const {call,refused}=await fixture(t);
  const read=find=>call("game_read",{find,language:"en-US"});
  const one=await read("Play");
  assert.equal(one.lines.length,1);
  assert.equal(one.lines[0][2],"Play");
  assert.deepEqual(await read(["Ready","Play","Play"]),one);
  assert.deepEqual((await read(["Ready","play"])).lines,[]);
  await refused("game_input",{input:{action:"label",label:"Play"}},/not observed/i);
  await refused("game_read",{find:Array(9).fill("Play")},/invalid|too big/i);
});

test("one post-input read can supply a fresh crop, multi-view can only report changed PNGs",async t=>{
  const {call,refused}=await fixture(t);
  const all=await call("game_view",{regions});
  assert.equal(all.cursor,undefined);
  assert.equal(all.hashes,undefined);
  const hashes=images=>images.map(img=>createHash("sha256").update(Buffer.from(img,"base64")).digest("hex"));
  const first=await call("game_view",{regions,onlyChanges:true,includeHashes:true});
  assert.deepEqual(first.hashes,hashes(all.images));
  assert.deepEqual(first.images,all.images);
  assert.deepEqual(first.changed,[0,1]);
  assert.equal(first.input,false);
  assert.equal(first.images.length,2);
  await refused("game_input",{input:hover,observe:{region}},/observe with game_view/i);
  const single=await call("game_view",{region});
  const afterHover=await call("game_input",{input:hover,observe:{region,delayMs:5}});
  assert.equal(afterHover.observedAgain,true);
  assert.equal(afterHover.view.changed,false);
  assert.equal(afterHover.view.hash,single.hash);
  assert.deepEqual(afterHover.images,single.images);
  const afterClick=await call("game_input",{input:click,observe:{region,previewWidth:160}});
  assert.equal(afterClick.view.input,false);
  assert.ok(!afterClick.view.hash);
  assert.notDeepEqual(afterClick.images,afterHover.images);
  await refused("game_input",{input:hover},/observe with game_view/i);
  const second=await call("game_view",{regions,since:first.cursor,includeHashes:true});
  assert.deepEqual(second.hashes,hashes(afterClick.images));
  assert.deepEqual(second.changed,[1]);
  assert.deepEqual(second.images,afterClick.images);
  const third=await call("game_view",{regions,since:second.cursor,includeHashes:true});
  assert.deepEqual(third.hashes,[]);
  assert.deepEqual([third.changed,third.images],[[],[]]);
  const moved=await call("game_view",{regions:[...regions].reverse(),since:third.cursor});
  assert.deepEqual(moved.changed,[0,1]);
  await call("game_window",{control:"cancel"});
  const reset=await call("game_view",{regions:[...regions].reverse(),since:moved.cursor});
  assert.deepEqual(reset.changed,[0,1]);
  await refused("game_view",{region,regions},/use regions/i);
  await refused("game_view",{region,includeHashes:true},/native regions/i);
  await refused("game_view",{regions,previewWidth:180,includeHashes:true},/native regions/i);
  await refused("game_view",{region,since:first.cursor},/use regions/i);
  await refused("game_view",{regions:[region,{...region,x:80}]},/exceeds window/i);
  await refused("game_input",{input:hover},/observe with game_view/i);
});

test("unchanged post-input crops may omit PNGs and a newer view supersedes a pending read",async t=>{
  const {call,refused}=await fixture(t,"ready");
  const before=await call("game_view",{region});
  const after=await call("game_input",{input:hover,observe:{region,onlyChanges:true}});
  assert.equal(after.observedAgain,true);
  assert.equal(after.view.changed,false);
  assert.equal(after.view.hash,before.hash);
  assert.deepEqual(after.images,[]);
  const pending=call("game_input",{input:hover,observe:{region,delayMs:300}});
  await call("game_view",{region});
  assert.equal((await pending).observationFailed,true);
  const other=await call("game_input",{input:hover,observe:{region:regions[0],onlyChanges:true}});
  assert.equal(other.observedAgain,true);
  assert.equal(other.view.changed,undefined);
  assert.equal(other.images.length,1);
  await refused("game_input",{input:click},/coordinates/i);
  const read=await call("game_read",{compact:true,language:"en-US"});
  assert.deepEqual(read.lines.map(line=>line[2]),["moves=3,taps=0"]);
});

test("invalid post-input crops prevent dispatch, cancellation never retries a sent click",async t=>{
  const {call,refused}=await fixture(t,"ready");
  await call("game_view",{region});
  await refused("game_input",{input:click,observe:{region:{...region,x:80}}},/exceeds window/i);
  await call("game_view",{region});
  const pending=call("game_input",{input:click,observe:{region,delayMs:500}});
  // The same stdio stream delivers cancellation after dispatch, during the delay.
  await call("game_window",{control:"cancel"});
  assert.deepEqual(await pending,{action:"mouse-left",observedAgain:false,observationFailed:true,images:[]});
  await refused("game_input",{input:hover},/observe with game_view/i);
  const read=await call("game_read",{compact:true,language:"en-US"});
  assert.deepEqual(read.lines.map(line=>line[2]),["moves=1,taps=1"]);
});
