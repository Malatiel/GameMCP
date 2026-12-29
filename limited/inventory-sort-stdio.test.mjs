// Real packaged stdio server + private SQLite catalogue. The preload forbids
// desktop add-ons and exposes the same one-item virtual window in each arm.
import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync,mkdtempSync,mkdirSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {testTape} from "./fixtures/test-tape.mjs";
import {sortInventory} from "./inventory-client.mjs";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const root=import.meta.dirname;
const rect=(x,y,width,height)=>({x,y,width,height});
const layout={name:"cargo",binding:{context:"freight",action:"load"},
  grid:{x:6,y:14,pitch:20,columns:2,rows:1},tab:rect(0,38,43,9),controls:rect(56,15,12,10),
  destination:rect(50,37,29,25),heads:[{prefix:"Storage",region:rect(0,0,25,11)},
    {prefix:"Inventory",region:rect(40,0,26,11)}]};
const routes=[{category:"food",tab:"s"}],labels=[{category:"food",cells:[1]}];
const inspect={mode:"inspect",name:layout.name},gesture="shift-right";
const read={watch:rect(40,20,40,44),rules:{protect:["Locked"]}};
const classify=[{category:"food",phrases:["Fruit"]}];
const sort={mode:"sort",name:layout.name,...read,useRoutes:true};
const execute=ticket=>({mode:"execute",ticket,gesture});

async function session(t,check,tape){
  const cwd=mkdtempSync(join(root,".work","sort-stdio-")),directory=join(cwd,"profiles");
  mkdirSync(directory);
  t.after(()=>{
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
    for(const name of readdirSync(cwd))unlinkSync(join(cwd,name));
    rmdirSync(cwd);
  });
  for(const name of ["profile-store.mjs","memory-store.mjs","skill-store.mjs","skill-library.mjs","routes.mjs"])
    copyFileSync(join(root,"out-fast",name),join(cwd,name));
  const client=new Client({name:"sort-check",version:"1"});
  const transport=new StdioClientTransport({command:process.execPath,cwd,stderr:"pipe",
    args:["--permission","--allow-fs-read="+root,"--allow-fs-write="+directory,"--allow-addons",
      "--disable-proto=throw","--preserve-symlinks","--preserve-symlinks-main",
      ...(tape?.permissions??[]),"--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,join(root,"out-fast","server.mjs")],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"1",GAME_SKILLS:"1",GAME_ADAPTER:"generic",GAME_PATCH:"sort-test",
      GAME_RECORD:tape?.option??""}
  });
  let diagnostics="",calls=0;
  transport.stderr.on("data",chunk=>{diagnostics+=chunk});
  const send=args=>{
    calls++;
    return client.callTool({name:"game_inventory",arguments:{compact:true,...args}},undefined,{timeout:10000});
  };
  const call=async args=>{
    const reply=await send(args);
    assert.ok(!reply.isError,reply.content[0].text);
    return {...JSON.parse(reply.content[0].text),images:reply.content.slice(1)};
  };
  try{
    await client.connect(transport);
    const initial=await call({mode:"inspect",layout,empty:2});
    assert.deepEqual(initial.review,[1]);
    const tab=await call({mode:"survey",ticket:initial.ticket,tabs:[{id:"s",x:12,y:41}]});
    // Same setup in every arm. Store routes but no example of the unknown item.
    await call({mode:"plan",ticket:tab.ticket,routes,skip:[1]});
    calls=0;
    await check({send,call,count:()=>calls});
  }catch(error){t.diagnostic(diagnostics);throw error}
  finally{await client.close()}
}

test("one client request uses the compiled server's text-only sort and current execute ticket",{timeout:20000},t=>
  session(t,async({call,count})=>{
    const calls=[],images=[];
    const invoke=async({name,args})=>{
      calls.push([name,args.mode]);
      const {images:parts,...result}=await call(args);
      images.push(...parts);
      return {result};
    };
    const config={name:layout.name,...read,useRoutes:true,gesture};
    const {result:held}=await sortInventory(invoke,config);
    assert.deepEqual([held.state,held.items,held.unresolved,held.atlas.map(r=>r.id)],["review",0,[1],[1]]);
    assert.equal(count(),1);
    assert.match(held.ticket,/^[a-f0-9]{24}$/);
    const {result:ok}=await sortInventory(invoke,{...config,rules:{...read.rules,classify}});
    assert.deepEqual([ok.state,ok.items,ok.metrics.rpc],["complete",1,2]);
    assert.equal(ok.ticket,undefined);
    assert.deepEqual(calls,["sort","sort","execute"].map(mode=>["game_inventory",mode]));
    assert.equal(count(),3);
    assert.deepEqual(images,[]);
    assert.equal((await call(inspect)).occupied,0);
  }));

test("compiled sort records a complete session and replays without a game",{timeout:20000},async t=>{
  const tape=testTape(t);
  await session(t,async({call,send})=>{
    const seen=await call(sort);
    const action={...execute(seen.ticket),labels};
    assert.deepEqual((await call(action)).done,[1]);
    assert.ok((await send(action)).isError);
    assert.equal((await call(inspect)).occupied,0);
  },tape);
  const report=await tape.check();
  assert.deepEqual([report.live.rpc,report.live.errors],[7,1]);
  assert.equal(report.timeline.filter(e=>e.action==="shift-right").length,1);
  assert.ok(report.offline.byType.tooltip>=1);
  assert.equal(report.offline.byType.transfer,1);
});

// These are API round trips, not model calls. Compare both old paths because
// triage already supported inspecting a named layout in a single request.
for(const [arm,rpc] of [["explicit",4],["named",3],["sort",2]]){
  test("compiled inventory unclassified item via "+arm,{timeout:20000},t=>session(t,async({call,count,send})=>{
    const start=performance.now();
    let action;
    if(arm==="sort"){
      const seen=await call(sort);
      assert.equal(seen.state,"triaged",JSON.stringify(seen));
      assert.deepEqual(seen.review,[1]);
      assert.deepEqual(seen.held,[]);
      assert.equal(seen.metrics.verified,1);
      assert.deepEqual(seen.atlas.map(row=>row.id),[1]);
      assert.equal(seen.images.length,1);
      assert.equal(seen.images[0].mimeType,"image/png");
      action={...execute(seen.ticket),labels};
    }else{
      const source=arm==="explicit"?{ticket:(await call(inspect)).ticket}:{name:layout.name};
      const seen=await call({mode:"triage",...source,...read,reviewTitles:true});
      assert.equal(seen.state,"triaged");
      assert.equal(seen.metrics.verified,1);
      assert.deepEqual(seen.review,[1]);
      assert.deepEqual(seen.titleCells,[1]);
      const plan=await call({mode:"plan",ticket:seen.ticket,useRoutes:true,labels});
      assert.equal(plan.state,"planned");
      assert.deepEqual(plan.groups,{s:[1]});
      action={mode:"run",ticket:plan.ticket,gesture};
    }
    const out=await call(action);
    assert.equal(out.state,"complete",out.reason);
    assert.deepEqual([out.items,out.done,out.remaining],[1,[1],[]]);
    assert.equal(count(),rpc);
    t.diagnostic(JSON.stringify({arm,rpc:count(),ms:Math.round(performance.now()-start)}));
    assert.equal((await send(action)).isError,true);
    assert.equal((await call(inspect)).occupied,0);
  }));
}

test("compiled inventory known title via legacy auto-plan already takes two calls",{timeout:20000},t=>session(t,async({call,count})=>{
  const ready=await call({...sort,mode:"triage",rules:{protect:["Locked"],classify}});
  assert.equal(ready.state,"planned");
  assert.deepEqual(ready.groups,{s:[1]});
  const moved=await call({mode:"run",ticket:ready.ticket,gesture});
  assert.deepEqual([moved.state,moved.done,moved.remaining],["complete",[1],[]]);
  assert.equal(count(),2);
}));

test("compiled sort distinguishes an undecided card from a protected source",{timeout:20000},t=>session(t,async({call,send,count})=>{
  const unknown=await call(sort);
  const missing=await call(execute(unknown.ticket));
  assert.equal(missing.state,"review");
  assert.deepEqual(missing.review,[1]);
  const updated=await call({mode:"review",ticket:missing.ticket,cells:[1]});
  assert.notEqual(updated.ticket,unknown.ticket);
  assert.deepEqual(updated.review,[1]);
  assert.equal(updated.metrics.verified,1);
  assert.equal((await send({...execute(unknown.ticket),labels})).isError,true);
  assert.equal((await call(inspect)).occupied,1);

  const held=await call({...sort,rules:{protect:["Fruit"],classify}});
  assert.deepEqual(held.protected,[1]);
  assert.deepEqual(held.held,[1]);
  assert.deepEqual(held.images,[]);
  assert.deepEqual(held.atlas??[],[]);
  assert.equal((await send({mode:"review",ticket:held.ticket,cells:[1]})).isError,true);
  assert.equal((await send({...execute(held.ticket),labels})).isError,true);
  assert.equal((await call(inspect)).occupied,1);

  const start=count(),ready=await call({...sort,rules:{protect:["Locked"],classify}});
  assert.deepEqual(ready.groups,{s:[1]});
  assert.deepEqual(ready.review,[]);
  assert.deepEqual(ready.images,[]);
  const moved=await call(execute(ready.ticket));
  assert.deepEqual([moved.state,moved.done,moved.remaining],["complete",[1],[]]);
  assert.equal(count()-start,2);
}));
