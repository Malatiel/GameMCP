// Real stdio server with its SQLite store redirected into a private directory.
// The fixture refuses to load the native desktop binding, even for input tests.
import test from "node:test";
import assert from "node:assert/strict";
import {copyFileSync,mkdtempSync,mkdirSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

test("compiled scenes share a virtual window, persist aliases and grant no standalone input over stdio",
  {timeout:30000},async t=>{
  const root=import.meta.dirname,cwd=mkdtempSync(join(root,".work","scene-stdio-"));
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

  async function session(input,check){
    const client=new Client({name:"scene-check",version:"1"});
    const transport=new StdioClientTransport({command:process.execPath,cwd,stderr:"pipe",
      args:["--permission","--allow-fs-read="+root,"--allow-fs-write="+directory,"--allow-addons",
        "--disable-proto=throw","--preserve-symlinks","--preserve-symlinks-main",
        "--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,join(root,"out-fast","server.mjs")],
      env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:input?"1":"0",GAME_MEMORY:"1",GAME_SKILLS:"1",
        GAME_ADAPTER:"generic",GAME_PATCH:"synthetic",GAME_SURVEY_FIXTURE:"1"}
    });
    let diagnostics="";
    transport.stderr.on("data",chunk=>{diagnostics+=chunk});
    const send=(args,name="game_scene")=>client.callTool({name,arguments:args},undefined,{timeout:5000});
    async function call(args,name){
      const reply=await send(args,name);
      assert.ok(!reply.isError,reply.content[0].text);
      if(!name)assert.deepEqual(reply.content.map(c=>c.type),["text"]);
      return JSON.parse(reply.content[0].text);
    }
    try{
      await client.connect(transport);
      const {tools}=await client.listTools();
      const scene=tools.find(tool=>tool.name==="game_scene");
      assert.ok(scene,"Missing game_scene in compiled server");
      assert.equal(tools.some(tool=>tool.name==="game_input"),input);
      assert.equal(scene.inputSchema.properties.mode.enum.includes("run"),input);
      assert.equal(scene.inputSchema.properties.mode.enum.includes("survey"),input);
      assert.equal("points" in scene.inputSchema.properties,input);
      for(const field of ["tracking","rest","fields","compare"])
        assert.equal(field in scene.inputSchema.properties,input);
      // Verify the exact fixture identity before any observation or input request.
      assert.deepEqual((await call({},"game_window")).matching,
        [{pid:417701,foreground:true,...(input?{readiness:"virtual-window"}:{})}]);
      await check(call,send);
    }catch(error){t.diagnostic(diagnostics);throw error}
    finally{await client.close()}
  }

  const region={x:0,y:0,width:25,height:12},name="supply";
  const map={mode:"map",region,review:0};
  const survey={mode:"survey",points:[{x:12,y:5},{x:12,y:41}],watch:{x:40,y:20,width:27,height:14}};
  await session(false,async(call,send)=>{
    const planned={mode:"read",region,fields:[{id:"visible",label:"Storage",kind:"present"}],
      language:"en-US",scheme:"gamepad.sticks",format:"table"};
    const tool="game_intent";
    const table=await call(planned,tool);
    assert.equal(table.state,"complete");
    assert.equal(table.values.visible,true);
    assert.match(table.table,/visible \| true/);
    const prep=await call({...planned,mode:"prepare"},tool);
    assert.equal(prep.state,"preparing");
    const take={mode:"take",ticket:prep.ticket};
    const consumed=await call(take,tool);
    assert.deepEqual(consumed.values,table.values);
    assert.equal(consumed.metrics.prefetched,true);
    assert.equal((await call(take,tool)).state,"expired");
    assert.ok((await send({...planned,mode:"survey"},tool)).isError);
    assert.ok((await send({...planned,mode:"run",steps:[{op:"sample"}]},tool)).isError);
    assert.ok((await send({...planned,mode:"decide"},tool)).isError);
    const decide=await call({mode:"decide",decision:{weights:{cost:-1},options:[
      {id:"a",values:{cost:3}},{id:"b",range:{field:"cost",min:5,max:7}}
    ]}},tool);
    assert.equal(decide.winner,"a");
    const defaults=await call({region});
    assert.deepEqual(defaults.reports.map(r=>r.state),["snapshot","unchanged"]);
    assert.equal(defaults.reports[0].objects[0][1],"Storage");
    assert.deepEqual([defaults.metrics.frames,defaults.metrics.ocrCalls,defaults.metrics.attempts],[2,1,0]);
    const repeat=await call({since:defaults.cursor,steps:[{op:"sample"}]});
    assert.equal(repeat.reports[0].state,"unchanged");
    assert.equal(repeat.metrics.ocrCalls,0);
    const image=await send({mode:"image",region});
    assert.ok(!image.isError,image.content[0].text);
    const png=image.content.find(c=>c.type==="image");
    assert.equal(png.mimeType,"image/png");
    const buffer=Buffer.from(png.data,"base64");
    assert.deepEqual([buffer.readUInt32BE(16),buffer.readUInt32BE(20)],[25,12]);

    const {ascii}=await call({mode:"ascii"});
    const lines=ascii.split("\n");
    assert.equal(lines.length,32);
    assert.ok(lines.every(row=>row.length===80));
    assert.equal(lines[10].slice(12,20),"::::::::"); // virtual red square

    const first=await call(map);
    assert.equal((await send({...survey,since:first.cursor})).isError,true);
    assert.deepEqual(first.objects.map(o=>o.label),["Storage"]);
    assert.match(first.cursor,/^[a-f0-9]{24}$/);
    const id=first.objects[0].id;
    const delta=await call({mode:"delta",since:first.cursor,review:0});
    assert.equal(delta.state,"unchanged");
    assert.deepEqual(delta.region,region);
    assert.deepEqual([delta.metrics.frames,delta.metrics.ocrCalls,delta.metrics.reused],[1,0,1]);
    assert.match(delta.cursor,/^[a-f0-9]{24}$/);
    const bindings=[{id,alias:"store"}];
    const learned=await call({mode:"learn",since:delta.cursor,name,bindings});
    assert.equal(learned.state,"learned");
    assert.equal((await call({mode:"delta",since:delta.cursor,review:0})).state,"expired");
    const next=await call({...map,name});
    assert.equal(next.memory.state,"matched");
    assert.deepEqual(next.memory.bindings,bindings);
    const steps=[{op:"inspect",id},{op:"wait",expect:{id,label:"Storage"}},{op:"sample"}];
    const observed=await call({mode:"queue",since:next.cursor,steps,review:0,name});
    assert.equal(observed.state,"complete");
    assert.equal(observed.reports[0].object.id,id);
    assert.deepEqual(observed.reports.map(r=>r.state),["inspected","unchanged","unchanged"]);
    assert.equal(observed.metrics.attempts,0);
    const click={op:"click",id,label:"Storage",expect:{label:"Inventory"}};
    for(const mode of ["run","queue"])
      assert.equal((await send({mode,since:next.cursor,steps:[click]})).isError,true);
  });

  assert.ok(readdirSync(directory).includes("memory.sqlite"));
  await session(true,async(call,send)=>{
    const defaultView=await call({region});
    assert.equal(defaultView.metrics.attempts,0);
    assert.equal(defaultView.metrics.reused,1);
    assert.equal((await send({region,steps:[{op:"click",id:"o1234567890123456",label:"Storage",expect:{label:"Inventory"}}]})).isError,true);
    const reopened=await call({...map,name});
    assert.equal(reopened.memory.state,"matched");
    assert.deepEqual(reopened.memory.bindings,[{alias:"store",id:reopened.objects[0].id}]);
    const strip=await call({...map,region:{...region,height:50}});
    const batch=await call({...survey,since:strip.cursor});
    assert.equal(batch.state,"complete");
    assert.deepEqual(batch.reports.map(r=>r.lines),[[["Power","1"]],[["Power","2"]]]);
    assert.deepEqual([batch.metrics.attempts,batch.metrics.hovers,batch.metrics.verified],[0,2,2]);
    assert.equal((await call({...survey,since:strip.cursor})).state,"expired");
    for(const args of [{mode:"image",region},{mode:"ascii"},map,
        {mode:"delta",since:reopened.cursor,name,review:0},
        {mode:"queue",region,steps:[{op:"sample"}],review:0}]){
      await call({},"game_view");
      const reply=await send(args);
      assert.ok(!reply.isError,reply.content[0].text);
      const denied=await send({input:{action:"hover",x:16,y:24}},"game_input");
      assert.equal(denied.isError,true);
      assert.match(denied.content[0].text,/Observe with game_view first/);
    }
  });
});
