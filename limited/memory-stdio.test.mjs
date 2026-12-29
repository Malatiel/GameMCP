// The compiled server uses its normal transport and SQLite stores. Only the
// native window binding and the location of the profiles change in this test.
import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync,mkdtempSync,mkdirSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

test("game_memory persists equipment and refreshed panels over stdio and detects a new build",
  {timeout:30000},async t=>{
  const root=import.meta.dirname,cwd=mkdtempSync(join(root,".work","memory-stdio-"));
  const directory=join(cwd,"profiles");
  mkdirSync(directory);
  t.after(()=>{
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
    for(const name of readdirSync(cwd))unlinkSync(join(cwd,name));
    rmdirSync(cwd);
  });
  for(const name of ["profile-store.mjs","memory-store.mjs","skill-store.mjs","skill-library.mjs","routes.mjs"])
    copyFileSync(join(root,"out-fast",name),join(cwd,name));

  async function session(patch,check,input=false){
    const client=new Client({name:"memory-check",version:"1"});
    const transport=new StdioClientTransport({command:process.execPath,cwd,stderr:"pipe",
      args:["--permission","--allow-fs-read="+root,"--allow-fs-write="+directory,"--allow-addons",
        "--disable-proto=throw","--preserve-symlinks","--preserve-symlinks-main",
        "--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,join(root,"out-fast","server.mjs")],
      env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:input?"1":"0",GAME_MEMORY:"1",GAME_SKILLS:"1",
        GAME_ADAPTER:"generic",GAME_PATCH:patch}
    });
    let diagnostics="";
    transport.stderr.on("data",chunk=>{diagnostics+=chunk});
    const send=(args,name="game_memory")=>client.callTool({name,arguments:args},undefined,{timeout:5000});
    async function call(args,name){
      const reply=await send(args,name);
      assert.ok(!reply.isError,reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    }
    try{
      await client.connect(transport);
      const names=(await client.listTools()).tools.map(tool=>tool.name);
      assert.ok(names.includes("game_memory")&&names.includes("game_inventory")&&names.includes("game_input")===input);
      if(!input)assert.deepEqual(await call({},"game_window"),{configured:true,input:false,matching:[{pid:417701,foreground:true}]});
      await check(call,send);
    }catch(error){t.diagnostic(diagnostics);throw error}
    finally{await client.close()}
  }

  const id="pilot",read={mode:"recall",id};
  const character={id,panel:"stats"},region={x:12,y:20,width:8,height:8};
  const equipment={kind:"equipment",key:"main",values:{power:5},region};
  const sample=value=>({mode:"character",character:{...character,fields:[{key:"health",region,value}]}});
  const locate=(snapshot,kind,key)=>snapshot.records.find(row=>row.kind===kind&&row.key===key);
  const box=(x,y,width,height)=>({x,y,width,height});
  const layout={name:"cargo",binding:{context:"freight",action:"load"},
    grid:{x:6,y:14,pitch:20,columns:2,rows:1},tab:box(0,38,43,9),controls:box(56,15,12,10),
    destination:box(50,37,29,25),heads:[{prefix:"Storage",region:box(0,0,25,11)},
      {prefix:"Inventory",region:box(40,0,26,11)}]};
  await session("season-one",async(call,send)=>{
    const inspect=await call({mode:"inspect",layout,empty:2},"game_inventory");
    assert.deepEqual(inspect.review,[1]);
    assert.equal((await send({mode:"survey",ticket:inspect.ticket,tabs:[{id:"s",x:4,y:41}]},"game_inventory")).isError,true);
    assert.equal((await send({mode:"triage",ticket:inspect.ticket,rules:{protect:["Locked"]},
      watch:box(40,20,40,44)},"game_inventory")).isError,true);
    assert.equal((await send({mode:"run",ticket:inspect.ticket},"game_inventory")).isError,true);
    const learned=await call({mode:"plan",ticket:inspect.ticket,labels:[{category:"food",cells:[1]}],keep:["food"]},"game_inventory");
    assert.deepEqual(learned.held,[1]);
    const fresh=await call({mode:"inspect",name:"cargo"},"game_inventory");
    assert.deepEqual(fresh.known,{food:[1]});
    assert.deepEqual(fresh.empty,{col:2,row:1});
    assert.equal((await call({},"game_window")).hints.inventory.name,"cargo");
    const initial=await call(read);
    assert.equal(initial.revision,0);
    assert.deepEqual(initial.records,[]);
    const write={mode:"record",id,revision:0,entries:[equipment]};
    const saved=await call(write);
    assert.equal(saved.state,"saved");
    assert.ok(saved.revision>0);
    const check=await call({mode:"verify",id,revision:saved.revision,refs:["equipment/main"]});
    assert.deepEqual(check.checks,[{ref:"equipment/main",state:"match"}]);
    assert.equal(check.revision,saved.revision);
    const outdated={...write,entries:[{...equipment,values:{power:99}}]};
    assert.equal((await call(outdated)).state,"conflict");
    const main=locate(await call(read),"equipment","main");
    assert.deepEqual(main.values,equipment.values);
    assert.equal(main.stale,false);
    assert.deepEqual((await call({...read,id:"other"})).records,[]);
    for(const invalid of [{mode:"run",id},{...read,path:"elsewhere"},
      {...write,revision:saved.revision,entries:[{kind:"panel",key:"stats",values:{health:99}}]},
      {...write,revision:saved.revision,entries:[{...equipment,script:"unexpected"}]}])
      assert.ok((await send(invalid)).isError);
    assert.equal((await call(read)).revision,saved.revision);

    await call(sample(80),"game_fast");
    const first=await call(read);
    assert.equal(locate(first,"panel","stats").values.health,80);
    const changed=await call(sample(73),"game_fast");
    assert.equal(changed.changed.health,73);
    const updated=await call(read);
    assert.ok(updated.revision>first.revision);
    assert.equal(locate(updated,"panel","stats").values.health,73);
    assert.equal(locate(updated,"panel","stats").source,"agent");
    assert.equal(locate(updated,"equipment","main").values.power,5);
    assert.ok((await call({mode:"history",id})).events.length>0);
  });
  assert.ok(readdirSync(directory).includes("memory.sqlite"));
  await session("season-one",async (call,send)=>{
    assert.equal((await call({},"game_window")).hints.inventory.items,1);
    const tool="game_inventory";
    const scan=await call({mode:"inspect",name:"cargo"},tool);
    assert.deepEqual(scan.known,{food:[1]});
    const surveyed=await call({mode:"survey",ticket:scan.ticket,tabs:[{id:"s",x:12,y:41}]},tool);
    const plan=await call({mode:"triage",ticket:surveyed.ticket,compact:true,watch:{x:40,y:20,width:40,height:44},
      rules:{protect:["Locked"],classify:[{category:"food",phrases:["Fruit"]}]},
      routes:[{category:"food",tab:"s"}]},tool);
    assert.equal(plan.state,"planned",JSON.stringify(plan));
    assert.equal(plan.metrics.verified,1);
    assert.equal(plan.localCalls,undefined);
    assert.deepEqual(plan.groups,{s:[1]});
    await call({control:"cancel"},"game_window");
    const invalid=await send({mode:"run",ticket:plan.ticket,gesture:"shift-right"},tool);
    assert.ok(invalid.isError);
    assert.match(invalid.content[0].text,/inspect the inventory/i);
    const next=await call({mode:"inspect",name:"cargo"},tool);
    assert.equal(next.occupied,1);
    const renewed=await call({mode:"plan",ticket:next.ticket,routes:[{category:"food",tab:"s"}]},tool);
    assert.equal(renewed.state,"planned");
    const run={mode:"run",ticket:renewed.ticket,gesture:"shift-right"};
    const done=await call(run,tool);
    assert.equal(done.state,"complete",done.reason);
    assert.deepEqual(done.done,[1]);
    assert.deepEqual(done.remaining,[]);
    assert.equal(done.localCalls.game_shortcut,2);
    assert.equal((await send(run,tool)).isError,true);
    assert.equal((await call({mode:"inspect",name:"cargo"},tool)).occupied,0);
  },true);
  await session("season-two",async call=>{
    assert.equal((await call({mode:"inspect",name:"cargo"},"game_inventory")).reason,"layout_required");
    const previous=await call(read);
    assert.equal(locate(previous,"panel","stats").stale,true);
    assert.equal(locate(previous,"equipment","main").stale,true);
    await call(sample(60),"game_fast");
    const refreshed=await call(read);
    const panel=locate(refreshed,"panel","stats");
    assert.equal(panel.values.health,60);
    assert.equal(panel.stale,false);
    assert.equal(locate(refreshed,"equipment","main").stale,true);
    const pad=sample(81);
    pad.character.scheme="gamepad";
    await call(pad,"game_fast");
    assert.equal(locate(await call(read),"panel","stats").reason,"layout");
    assert.equal(locate(await call({...read,scheme:"gamepad"}),"panel","stats").values.health,81);
    const original=await call({mode:"character",character,detail:true},"game_fast");
    assert.equal(original.values.health,60);
  });
  // The same fresh virtual window in both arms. Exclude tab calibration and
  // count JSON argument/result bytes only, without SDK framing or screenshots.
  const arms=[];
  for(const combined of [false,true])await session("sort-"+combined,async(call,send)=>{
    const tool="game_inventory";
    const initial=await call({mode:"inspect",layout,empty:2},tool);
    const surveyed=await call({mode:"survey",ticket:initial.ticket,tabs:[{id:"s",x:12,y:41}]},tool);
    await call({mode:"plan",ticket:surveyed.ticket,skip:[1]},tool);
    const arm={calls:0,bytes:0};
    const invoke=async args=>{
      const request={...args,compact:true};
      const reply=await send(request,tool);
      assert.ok(!reply.isError,reply.content[0].text);
      assert.equal(reply.content.length,1);
      arm.calls++;
      arm.bytes+=Buffer.byteLength(JSON.stringify(request))+Buffer.byteLength(reply.content[0].text);
      return JSON.parse(reply.content[0].text);
    };
    const routes=[{category:"food",tab:"s"}];
    const triage={mode:"triage",watch:box(40,20,40,44),
      rules:{protect:["Locked"],classify:[{category:"food",phrases:["Fruit"]}]}};
    let plan;
    if(combined)plan=await invoke({...triage,name:"cargo",routes,preview:true});
    else{
      const inspect=await invoke({mode:"inspect",name:"cargo"});
      const found=await invoke({...triage,ticket:inspect.ticket});
      assert.deepEqual(found.matched,{food:[1]});
      plan=await invoke({mode:"plan",ticket:found.ticket,routes});
    }
    assert.equal(plan.state,"planned");
    assert.deepEqual(plan.groups,{s:[1]});
    assert.deepEqual(plan.held,[]);
    const out=await invoke({mode:"run",ticket:plan.ticket,gesture:"shift-right"});
    assert.equal(out.state,"complete",out.reason);
    assert.deepEqual(out.done,[1]);
    assert.deepEqual(out.remaining,[]);
    if(!combined)assert.equal((await invoke({mode:"inspect",name:"cargo"})).occupied,0);
    arms.push(arm);
  },true);
  assert.deepEqual(arms.map(a=>a.calls),[5,2]);
  assert.ok(arms[1].bytes<arms[0].bytes);
  t.diagnostic("Inventory explicit vs combined "+JSON.stringify(arms));

  // A one-cell bag starts full in each restricted child. Calibrate once
  // from a separate live reference, then use the cleared source on restart.
  const tool="game_inventory",single={...layout,name:"single",grid:{...layout.grid,columns:1}};
  const tabs=[{id:"s",x:12,y:41}],routes=[{category:"food",tab:"s"}];
  await session("single-slot",async call=>{
    const seen=await call({mode:"inspect",layout:single,emptyRegion:box(29,17,14,14)},tool);
    const survey=await call({mode:"survey",ticket:seen.ticket,tabs},tool);
    const plan=await call({mode:"plan",ticket:survey.ticket,labels:[{category:"food",cells:[1]}],routes},tool);
    const done=await call({mode:"run",ticket:plan.ticket,gesture:"shift-right"},tool);
    assert.deepEqual([done.state,done.done,done.metrics.samples],["complete",[1],1]);
  },true);
  await session("single-slot",async call=>{
    const seen=await call({mode:"inspect",name:"single"},tool);
    assert.deepEqual([seen.empty,seen.templates,seen.occupied,seen.known],[null,1,1,{food:[1]}]);
    await call({mode:"survey",ticket:seen.ticket,tabs},tool);
    const fresh=await call({mode:"inspect",name:"single",exceptionsOnly:true,preview:true},tool);
    assert.deepEqual([fresh.recognized,fresh.review,fresh.localCalls],[1,[],undefined]);
    const plan=await call({mode:"plan",ticket:fresh.ticket,useRoutes:true},tool);
    assert.deepEqual([plan.state,plan.groups],["planned",{s:[1]}]);
    const done=await call({mode:"run",ticket:plan.ticket,gesture:"shift-right"},tool);
    assert.equal(done.state,"complete",done.reason);
    assert.deepEqual([done.done,done.remaining,done.metrics.samples,done.metrics.recovered],[[1],[],2,0]);
  },true);
});
