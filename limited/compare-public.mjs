// Compare the observation components on the same captured bytes, without
// a game, an MCP transport, a user profile or model credentials.
import {createRequire} from "node:module";
import {fileURLToPath} from "node:url";
import {readFile,lstat} from "node:fs/promises";
import {resolve,dirname} from "node:path";
import {parseArgs} from "node:util";
import {memory} from "./fast/memory.mjs";
import engine from "./out-fast/dist/index.js";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");

// Isolate the two pure upstream exports. Directly importing ocr-bridge.js
// would also initialize unrelated desktop, capture and keyboard providers.
async function comparator(){
  const src=new URL("./.work/source/",import.meta.url);
  const {rolldown}=createRequire(src)("rolldown");
  const input="compare:ocr",bridge="./dist/engine/ocr-bridge.js";
  const bundle=await rolldown({input,cwd:fileURLToPath(src),platform:"node",
    treeshake:{moduleSideEffects:false},plugins:[{
      name:"upstream-ocr-only",
      resolveId(id,importer){
        if(id===input)return id;
        if(importer===input&&id===bridge)return fileURLToPath(new URL(bridge,src));
        return {id,external:true,moduleSideEffects:false};
      },
      load(id){
        if(id===input)return 'export {ocrWordsToLines,clusterOcrWords} from "./dist/engine/ocr-bridge.js"';
      }
    }]});
  try{
    const {output}=await bundle.generate({format:"esm"});
    const code=output[0].code;
    if(output.length!==1||/^\s*import\b/mu.test(code))throw Error("Unexpected upstream dependency");
    return await import("data:text/javascript;base64,"+Buffer.from(code).toString("base64"));
  }finally{await bundle.close()}
}

async function nativeRead(png,language){
  const read=JSON.parse(await engine.win32LimitedOcr(png,language));
  if(!Array.isArray(read.words))throw Error("Windows OCR failed. Check installed language packs.");
  return read;
}

// These are generated examples. Numbers, labels and layouts are declared
// before recognition, independently of any output from either arm.
async function synthetic(){
  const games=[
    ["ORBITAL CARGO","Fuel",275,425,"Gravity 22","Shields 95","Propulsion 80","#73ddf6"],
    ["COPPER WORKS","Power",360,580,"Coal 54","Storage 97","Furnaces 12","#f1bd76"],
    ["RIVER WARDEN","Health",745,920,"Armor 63","Energy 87","Experience 300","#c7aeff"]
  ];
  return Promise.all(games.map(async ([title,query,first,next,a,b,c,color],index)=>{
    const width=640+48*index,height=380;
    async function frame(value,tie=false){
      const rows=[a,b,c];
      rows.splice(index,0,query+" "+value);
      rows.push(tie?query+" "+first:"Inventory");
      const svg=`<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
        <rect width="100%" height="100%" fill="#101825"/>
        <rect x="22" y="23" width="7" height="32" fill="${color}"/>
        <g font-family="Segoe UI" font-size="29" fill="#ffffff">
          <text x="50" y="50" fill="${color}" font-weight="bold">${title}</text>
          ${rows.map((label,i)=>`<g transform="translate(24 ${76+i*58})">
            <rect width="${width-48}" height="50" rx="8" fill="#23374b"/>
            <text x="18" y="35">${label}</text>
            <rect x="${width-236}" width="160" y="21" height="9" rx="3" fill="#0e1624"/>
            <rect x="${width-236}" width="${51+(23*i+index*17)%90}" y="21" height="9" rx="3" fill="${color}"/>
          </g>`).join("")}
        </g></svg>`;
      return {png:await sharp(Buffer.from(svg)).png().toBuffer(),width,height,
        query,expected:tie?null:query+" "+value,language:"en-US"};
    }
    const start=await frame(first);
    return [["first",start],["repeat",start],["changed",await frame(next)],["duplicate",await frame(next,true)]];
  }));
}

export async function localFrames(path){
  const file=resolve(path);
  const stat=await lstat(file);
  if(!stat.isFile()||stat.size>65536)throw Error("Expected a small JSON manifest");
  const list=JSON.parse(await readFile(file,"utf8"));
  if(!Array.isArray(list)||!list.length||list.length>20)throw Error("Expected 1 to 20 local crops");
  const frames=[];
  for(const {image,query,expected,language="en-US"} of list){
    if(typeof image!=="string"||!/^[-\p{L}\p{N}_ .]{1,120}\.(?:png|jpe?g)$/iu.test(image)||
       typeof query!=="string"||!query.trim()||query.length>64||
       !(expected===null||typeof expected==="string"&&expected.trim()&&expected.length<=240)||
       !["en-US","ru-RU"].includes(language))throw Error("Invalid crop, ground truth or query");
    const source=resolve(dirname(file),image);
    const info=await lstat(source);
    if(!info.isFile()||info.size>8*1024*1024)throw Error("Invalid crop file");
    const data=await readFile(source);
    if(data.length<8||!data.subarray(0,8).equals(Buffer.from("89504e470d0a1a0a","hex"))&&data.readUInt16BE(0)!==0xffd8)
      throw Error("Expected PNG or JPEG");
    const img=sharp(data,{limitInputPixels:4000000});
    const {width,height}=await img.metadata();
    if(Math.max(width,height)>3840)throw Error("Crop exceeds shared resolution");
    const frame={width,height,query,expected,language,png:await img.png().toBuffer()};
    frames.push([[expected===null?"duplicate":"first",frame],["repeat",frame]]);
  }
  return frames;
}

// A common evaluator for the upstream text list. Neither grouping function
// implements querying, review decisions or caching by itself.
export function readLine(text,query){
  const needle=query.trim().toLowerCase().replace(/\s+/gu," ");
  if(!needle)throw Error("Expected a query");
  const matches=[];
  for(const row of text.split("\n")){
    const line=row.trim().replace(/\s+/gu," ");
    const lower=line.toLowerCase();
    for(let i=lower.indexOf(needle);i>=0;i=lower.indexOf(needle,i+needle.length)){
      const letter=/[\p{L}\p{N}]/u;
      if(!letter.test(lower[i-1]??"")&&!letter.test(lower[i+needle.length]??""))matches.push(line);
    }
  }
  return matches.length===1?matches[0]:matches.length?null:undefined;
}

async function timed(fn){
  const start=performance.now(),cpu=process.cpuUsage();
  const result=await fn();
  const usage=process.cpuUsage(cpu);
  return {result,ms:performance.now()-start,cpuMs:(usage.user+usage.system)/1000};
}

function measure(run,shared,calls,body,correct,images=[]){
  const imageBytes=sum(images.map(b=>b.length));
  const payloadBytes=Buffer.byteLength(JSON.stringify(body))+imageBytes;
  return {ms:run.ms+(calls?shared.ms:0),cpuMs:run.cpuMs+(calls?shared.cpuMs:0),calls,payloadBytes,imageBytes,correct};
}

async function compare(bridge,store,frame,reverse){
  const {png,width,height,query,language,expected}=frame;
  const shared=await timed(()=>nativeRead(png,language));
  const {words}=shared.result;
  const row={pngBytes:png.length,language:shared.result.language};
  async function baseline(){
    const t=await timed(()=>{
      const text=bridge.ocrWordsToLines(words);
      const items=bridge.clusterOcrWords(words).map(({text,clickAt})=>({label:text,...clickAt}));
      return {text,items};
    });
    row.upstream=measure(t,shared,1,t.result,readLine(t.result.text,query)===expected);
  }
  async function candidate(){
    let calls=0;
    const run=await timed(()=>memory({mode:"auto",language,text:query},{
      width,height,sharp,store,scope:"benchmark",version:"local",patch:"synthetic",
      read:async()=>png,ocr:async buffer=>{
        calls++;
        if(calls===1&&buffer===png)return words;
        if(calls===1)throw Error("Expected identical pixels for both observations");
        return (await nativeRead(buffer,language)).words;
      }
    }));
    const {review=[],...summary}=run.result;
    const correct=expected===null?
      summary.state==="review"&&summary.reason==="ambiguous"&&review.length===1:
      summary.state==="found"&&summary.line===expected&&!review.length;
    row.gameMcp=measure(run,shared,calls,summary,correct,review);
  }
  for(const handler of reverse?[candidate,baseline]:[baseline,candidate])await handler();
  return row;
}

const round=x=>Math.round(x*1000)/1000;
const sum=xs=>xs.reduce((a,b)=>a+b,0);
const median=xs=>{
  const sorted=[...xs].sort((a,b)=>a-b);
  return round((sorted[Math.floor((xs.length-1)/2)]+sorted[Math.floor(xs.length/2)])/2);
};
function summarize(rows){
  const out={samples:rows.length,pngBytes:sum(rows.map(r=>r.pngBytes))};
  for(const name of ["upstream","gameMcp"]){
    const arm=rows.map(r=>r[name]);
    out[name]={correct:arm.filter(x=>x.correct).length,
      ocrCalls:sum(arm.map(x=>x.calls)),payloadBytes:sum(arm.map(x=>x.payloadBytes)),imageBytes:sum(arm.map(x=>x.imageBytes)),
      totalMs:round(sum(arm.map(x=>x.ms))),medianMs:median(arm.map(x=>x.ms)),
      cpuMs:round(sum(arm.map(x=>x.cpuMs)))};
  }
  return out;
}

export async function comparePublic({runs=5,manifest}={}){
  if(!Number.isInteger(runs)||runs<1||runs>20)throw Error("Expected 1 to 20 runs");
  const bridge=await comparator();
  const sequences=manifest?await localFrames(manifest):await synthetic();
  const rows=[];
  const languages=new Set();
  for(let trial=0;trial<=runs;trial++){
    for(const [index,sequence] of sequences.entries()){
      const store=new Map();
      for(const [kind,frame] of sequence){
        const row=await compare(bridge,store,frame,(trial+index)%2===0);
        languages.add(row.language);
        rows.push({trial,scene:index+1,kind,...row});
      }
    }
  }
  const warmup=rows.filter(r=>r.trial===0),samples=rows.filter(r=>r.trial>0);
  const errors=rows.filter(r=>!r.upstream.correct||!r.gameMcp.correct).map(r=>({
    scene:r.scene,trial:r.trial,kind:r.kind,upstream:r.upstream.correct,gameMcp:r.gameMcp.correct
  }));
  return {
    scope:"Local component replay. No capture, model, input, MCP transport or persistent profile.",
    source:manifest?"local manifest":"generated English game panels",runs,scenes:sequences.length,
    languages:[...languages],node:process.version,
    method:"One timed Windows OCR sample per pair. Its cost is added only where used. Costs include any extra OCR. Arm order alternates. CPU is process time. Serialization excluded. CPU samples can be coarse on Windows.",
    payload:"UTF-8 JSON plus binary preview bytes, before base64 or framing. Upstream text and clustered items use the game_read shape. PNG is an image-only size reference.",
    check:"Warmup trial 0 excluded from timing. An ambiguous query requires duplicate upstream lines or a flagged GameMCP preview. Missing text fails.",
    valid:!errors.length,errors,warmupSamples:warmup.length,
    all:summarize(samples),
    byKind:Object.fromEntries([...new Set(samples.map(r=>r.kind))].map(kind=>[kind,summarize(samples.filter(r=>r.kind===kind))])),
    byScene:sequences.map((_,i)=>summarize(samples.filter(r=>r.scene===i+1)))
  };
}
if(import.meta.main){
  const {values}=parseArgs({options:{runs:{type:"string",default:"5"},manifest:{type:"string"}}});
  const result=await comparePublic({runs:Number(values.runs),manifest:values.manifest});
  console.log(JSON.stringify(result,null,2));
  if(!result.valid)process.exitCode=2;
}
