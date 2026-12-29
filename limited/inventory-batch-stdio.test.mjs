import test from "node:test";
import {testTape} from "./fixtures/test-tape.mjs";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {copyFileSync,mkdtempSync,mkdirSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {cellRegion} from "./inventory-scan.mjs";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const root=import.meta.dirname;
const rect=(x,y,width,height)=>({x,y,width,height});
const layout={name:"cargo",binding:{context:"freight",action:"load"},
  grid:{x:152,y:48,pitch:48,columns:6,rows:1},tab:rect(0,24,112,20),controls:rect(152,24,64,16),
  destination:rect(0,48,128,56),heads:[{prefix:"Storage",region:rect(0,0,32,16)},
    {prefix:"Cargo",region:rect(152,0,40,16)}]};

const fixtures={plain:"plain",streaming:"streaming",manual:"plain","manual-spare":"already-covered",
  "manual-covered":"all-covered","manual-stale":"already-covered","manual-unpinned":"already-covered",highlight:"highlight",
  replacement:"replacement","all-covered":"all-covered",defer:"replacement","late-change":"late-change"};
// Keep recording overhead out of the original timing fixtures.
const trials=[...Object.keys(fixtures),...["streaming","all-covered","manual-spare","highlight","defer"].map(mode=>"record "+mode)];
for(const trial of trials)test("compiled inventory batch "+trial,{timeout:20000},async t=>{
  const mode=trial.replace(/^record /,""),fixture=fixtures[mode];
  const tape=mode===trial?undefined:testTape(t);
  const cwd=mkdtempSync(join(root,".work","batch-stdio-")),directory=join(cwd,"profiles");
  mkdirSync(directory);
  t.after(()=>{
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
    for(const name of readdirSync(cwd))unlinkSync(join(cwd,name));
    rmdirSync(cwd);
  });
  for(const name of ["profile-store.mjs","memory-store.mjs","skill-store.mjs","skill-library.mjs","routes.mjs"])
    copyFileSync(join(root,"out-fast",name),join(cwd,name));
  const client=new Client({name:"inventory-batch-test",version:"1"});
  const transport=new StdioClientTransport({command:process.execPath,cwd,stderr:"pipe",
    args:["--permission","--allow-fs-read="+root,"--allow-fs-write="+directory,"--allow-addons",
      "--disable-proto=throw","--preserve-symlinks","--preserve-symlinks-main",
      ...(tape?.permissions??[]),"--import",new URL("./fixtures/inventory-batch-window.mjs",import.meta.url).href,
      join(root,"out-fast","server.mjs")],
    env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"1",GAME_MEMORY:"1",GAME_SKILLS:"1",
      GAME_ADAPTER:"generic",GAME_PATCH:"batch-test",GAME_BATCH_FIXTURE:fixture,GAME_RECORD:tape?.option??""}
  });
  let diagnostics="",calls=0,verificationSamples;
  transport.stderr.on("data",chunk=>{diagnostics+=chunk});
  const counters=()=>JSON.parse(diagnostics.split("\n").findLast(line=>line.startsWith("batch:")&&line.endsWith("}")).slice(6));
  const invoke=(args,name)=>{
    calls++;
    return client.callTool({name,arguments:args},undefined,{timeout:12000});
  };
  const call=async(args,name="game_inventory")=>{
    const reply=await invoke(args,name);
    assert.ok(!reply.isError,reply.content[0].text);
    const pngHashes=reply.content.slice(1).map(image=>createHash("sha256").update(Buffer.from(image.data,"base64")).digest("hex"));
    return {...JSON.parse(reply.content[0].text),pngHashes};
  };
  try{
    await client.connect(transport);
    const seen=await call({mode:"inspect",layout,empty:5,confirmEmpty:[5,6]});
    assert.deepEqual(seen.review,[1,2,3,4]);
    const surveyed=await call({mode:"survey",ticket:seen.ticket,tabs:[{id:"s",x:16,y:36}]});
    // Both paths start with identical visible markers and a reviewed plan.
    // The marker read is redundant for run, but equalises the calibration.
    const {grid,tab,controls,heads,destination}=layout;
    const empty=cellRegion(grid,5,1),spare=cellRegion(grid,6,1);
    const markers=await call({regions:[tab,controls,empty,spare],includeHashes:true},"game_view");
    assert.deepEqual(markers.hashes,markers.pngHashes);
    assert.equal(markers.hashes.length,4);
    const [tabHash,controlsHash,emptyHash,spareHash]=markers.hashes;
    assert.notEqual(emptyHash,spareHash);
    const plan=await call({mode:"plan",ticket:surveyed.ticket,labels:[{category:"goods",cells:seen.review}],
      routes:[{category:"goods",tab:"s"}]});
    assert.equal(plan.state,"planned");
    assert.deepEqual(plan.groups.s,[1,2,3,4]);
    const before=counters(),initial=calls,start=performance.now();
    const report=out=>{
      const roundTripMs=Math.round(performance.now()-start),after=counters();
      t.diagnostic(JSON.stringify({mode:trial,calls:calls-initial,roundTripMs,elapsedMs:out.elapsedMs,frames:after.frames-before.frames,
        ocr:after.ocr-before.ocr,moves:after.moves-before.moves,taps:after.taps}));
      return after;
    };
    if(mode.startsWith("manual")){
      const proof={tab,tabHash,controls,controlsHash,empty,destination,heads};
      if(mode!=="manual"){
        if(mode!=="manual-unpinned")proof.emptyHash=emptyHash;
        // A visible spare with someone else's calibration is not proof.
        proof.emptyAlternates=[{region:spare,hash:mode==="manual-stale"?emptyHash:spareHash}];
      }
      for(const id of plan.groups.s){
        const region=cellRegion(grid,id,1);
        const view=await call({region},"game_view");
        assert.equal(view.hash,view.pngHashes[0]);
        const input={action:"hover",x:region.x+region.width/2,y:region.y+region.height/2};
        const aimed=await call({input,observe:{region}},"game_input");
        assert.ok(aimed.observedAgain);
        const args={mode:"transfer",...layout.binding,scheme:"keyboard-mouse",gesture:"shift-right",proof};
        if(mode!=="manual"&&mode!=="manual-spare"){
          const denied=await invoke(args,"game_shortcut");
          assert.equal(denied.isError,true);
          assert.match(denied.content[0].text,mode==="manual-unpinned"?
            /Expected independent vacancy hashes/:/No confirmed empty reference visible/);
          assert.deepEqual(report({}).taps,[]);
          assert.equal(calls-initial,3);
          return;
        }
        const moved=await call(args,"game_shortcut");
        assert.equal(moved.ok,true,moved.reason);
      }
      const final=await call({mode:"inspect",name:layout.name});
      const after=report(final);
      assert.equal(calls-initial,13);
      assert.deepEqual(after.taps,plan.groups.s);
      assert.equal(final.occupied,0);
      return;
    }
    const out=await call({mode:"run",ticket:plan.ticket,gesture:"shift-right",...(mode==="defer"?{deferUnverified:true}:{})});
    verificationSamples=out.metrics.samples;
    const after=report(out);
    assert.equal(calls-initial,1);
    if(mode==="defer"){
      assert.equal(out.state,"partial",out.reason);
      assert.deepEqual(out.deferred,[2]);
      assert.deepEqual(out.remaining,[2]);
      assert.deepEqual(out.done,[1,3,4]);
      assert.deepEqual(after.taps,out.done);
    }else if(mode==="late-change"){
      assert.equal(out.state,"stopped");
      assert.match(out.reason,/Inventory changed before hover/);
      assert.equal(out.uncertain,false);
      assert.deepEqual(out.done,[1]);
      assert.deepEqual(after.taps,[1]);
      assert.equal(after.moves-before.moves,2);
    }else if(mode==="all-covered"){
      assert.equal(out.state,"stopped");
      assert.equal(out.uncertain,false);
      assert.deepEqual(out.done,[]);
      assert.deepEqual(after.taps,[]);
    }else if(mode==="replacement"){
      assert.equal(out.state,"stopped");
      assert.equal(out.uncertain,false);
      assert.equal(out.cell,2);
      assert.deepEqual(out.done,[1]);
      assert.deepEqual(after.taps,[1]);
      const observed=await call({mode:"inspect",name:layout.name});
      assert.equal(observed.occupied,3);
    }else{
      assert.equal(out.state,"complete",out.reason);
      assert.deepEqual(out.done,[1,2,3,4]);
      assert.deepEqual(after.taps,out.done);
      assert.deepEqual(out.remaining,[]);
      if(mode==="plain"){
        assert.equal(after.frames-before.frames,13); // preflight + three per source
        assert.equal(after.ocr-before.ocr,2);
      }
      if(mode==="streaming"){
        // Same transfers as plain. Only the private stream has advisory
        // raw samples. None may replace a final proof or turn into an RPC.
        const reads=after.stream-before.stream,base=1+3*out.items;
        assert.ok(reads>base&&reads<=base+2*out.items);
        assert.equal(reads,after.frames-before.frames);
        assert.equal(out.metrics.samples,out.items);
        assert.equal(after.ocr-before.ocr,2);
      }
      if(mode==="highlight"){
        assert.equal(out.metrics.aimVerified,4);
        assert.equal(out.metrics.referenceWaits,1);
        assert.ok(out.metrics.samples>out.done.length);
      }
    }
  }catch(error){t.diagnostic(diagnostics.split("\n").filter(line=>!line.startsWith("batch:")).join("\n"));throw error}
  finally{
    await client.close();
    if(tape){
      const report=await tape.check();
      assert.equal(report.live.rpc,calls);
      assert.equal(report.live.frames,counters().frames);
      const {byType,single,batch}=report.offline;
      assert.equal(byType.tooltip,0);
      if(["highlight","defer"].includes(mode)){
        assert.equal(byType.aim,4);
        assert.equal(single.rejectedAim,mode==="defer"?1:0);
        assert.equal(batch.rejectedAim,single.rejectedAim);
      }
      assert.equal(byType.transfer,verificationSamples??4);
      assert.equal(byType.crop,mode==="manual-spare"?13:5); // header, markers, manual before/after
      assert.ok(byType.reference>0);
      assert.equal(single.lostReferences,mode==="all-covered"?1:0);
      assert.equal(batch.lostReferences,single.lostReferences);
      assert.equal(report.timeline.filter(e=>e.action==="shift-right").length,
        mode==="all-covered"?0:mode==="defer"?3:4);
    }
  }
});
