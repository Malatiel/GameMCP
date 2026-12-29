// Run with the pinned Node after building out-fast. The preloaded fixture
// rejects desktop bindings. The child has no input or profile permissions.
import assert from "node:assert/strict";
import {join} from "node:path";
import {Client} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js";
import {StdioClientTransport} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js";

const root=import.meta.dirname;
const client=new Client({name:"views-bench",version:"1"});
const transport=new StdioClientTransport({command:process.execPath,cwd:join(root,"out-fast"),
  args:["--permission","--allow-fs-read="+root,"--allow-addons","--disable-proto=throw",
    "--preserve-symlinks","--preserve-symlinks-main",
    "--import",new URL("./fixtures/director-window.mjs",import.meta.url).href,"server.mjs"],
  env:{GAME_EXE:"",GAME_FAST:"1",GAME_INPUT:"0",GAME_MEMORY:"0",GAME_SKILLS:"0",
    GAME_ADAPTER:"generic",GAME_PATCH:"synthetic"}});

// Split the virtual button at (16,24). Its four corners make even equal-sized
// crops distinguishable, so a response that mixes up two slots will fail.
const regions=[8,24].flatMap(y=>[0,16].map(x=>({x,y,width:16,height:16})));
const indices=regions.map((_,i)=>i);
const readings=5,pairs=20;
const round=n=>Math.round(n*1000)/1000;

async function trial(batch){
  const replies=[];
  let since;
  const call=async args=>{
    const reply=await client.callTool({name:"game_view",arguments:args});
    assert.ok(!reply.isError,reply.content[0]?.text);
    replies.push(reply.content);
    return JSON.parse(reply.content[0].text);
  };
  const start=performance.now();
  for(let step=0;step<readings;step++){
    if(batch){
      const meta=await call(step?{regions,since}:{regions,onlyChanges:true});
      assert.ok(typeof meta.cursor==="string"&&meta.cursor.length);
      since=meta.cursor;
    }else{
      for(const region of regions)await call({region});
    }
  }
  const ms=performance.now()-start;
  const contentBytes=replies.reduce((sum,c)=>sum+Buffer.byteLength(JSON.stringify(c)),0);
  return {replies,metrics:{ms,calls:replies.length,contentBytes}};
}

function png(block){
  assert.equal(block.type,"image");
  assert.equal(block.mimeType,"image/png");
  const bytes=Buffer.from(block.data,"base64");
  assert.equal(bytes.toString("hex",0,8),"89504e470d0a1a0a");
  assert.equal(bytes.readUInt32BE(16),16);
  assert.equal(bytes.readUInt32BE(20),16);
  return block.data;
}

function verify(single,batch){
  assert.equal(single.length,readings*regions.length);
  assert.equal(batch.length,readings);
  const panel=[];
  for(const [step,[text,...images]] of batch.entries()){
    assert.equal(text.type,"text");
    const {input,changed}=JSON.parse(text.text);
    assert.equal(input,false);
    assert.deepEqual(changed,step?[]:indices);
    assert.equal(images.length,changed.length);
    changed.forEach((slot,i)=>{panel[slot]=png(images[i])});
    const expected=regions.map((region,i)=>{
      const content=single[step*regions.length+i];
      assert.equal(content.length,2);
      assert.deepEqual(JSON.parse(content[0].text).region,region);
      return png(content[1]);
    });
    assert.equal(new Set(expected).size,regions.length);
    assert.deepEqual(panel,expected,"Reconstructed panel differs at reading "+(step+1));
  }
}

async function pair(batchFirst){
  const arms={};
  for(const name of batchFirst?["batch","single"]:["single","batch"])
    arms[name]=await trial(name==="batch");
  verify(arms.single.replies,arms.batch.replies);
  return {batchFirst,single:arms.single.metrics,batch:arms.batch.metrics};
}

function summarize(rows){
  const result={};
  for(const key of ["ms","calls","contentBytes"]){
    const xs=rows.map(row=>row[key]).sort((a,b)=>a-b);
    result[key]={median:round((xs[Math.floor((xs.length-1)/2)]+xs[Math.floor(xs.length/2)])/2),
      p90:round(xs[Math.ceil(xs.length*.9)-1])};
  }
  return result;
}

try{
  await client.connect(transport);
  const first=await client.callTool({name:"game_window",arguments:{}});
  const status=JSON.parse(first.content[0].text);
  assert.equal(status.input,false);
  assert.deepEqual(status.matching,[{pid:417701,foreground:true}]);
  await pair(false);
  const runs=[];
  for(let i=0;i<pairs;i++)runs.push(await pair(i%2===0));
  console.log(JSON.stringify({
    scope:"Static virtual window over MCP stdio. No desktop capture, model, input or persistent profile.",
    method:"One warmup pair excluded. Alternating order. Times include tool RPCs and metadata parsing. Verification and byte accounting excluded. Nearest-rank p90.",
    payload:"UTF-8 bytes of response content JSON, including base64. Excludes RPC envelopes and requests.",
    node:process.version,regions,readings,pairs,verifiedPanels:pairs*readings,
    single:summarize(runs.map(r=>r.single)),batch:summarize(runs.map(r=>r.batch)),runs
  },(_,value)=>typeof value==="number"?round(value):value,2));
}finally{await client.close()}
