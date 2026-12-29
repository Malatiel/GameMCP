// Run with Node after build-fields.ps1 on Windows. No desktop capture or input.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {runDirector} from "./director.mjs";
import engine from "./out-fast/dist/index.js";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const width=1280,height=720,intervalMs=80;
const probes=["health","mana","score"].map((id,i)=>({
  id,kind:"number",region:{x:24+160*i,y:24,width:124,height:48}
}));
const expected=[1200,1350,1470,1800].flatMap(score=>
  Array.from({length:3},()=>({health:2840,mana:7563,score})));
const request={mode:"watch",probes,intervalMs,durationMs:expected.length*intervalMs};
const frames=[];
for(const [i,values] of expected.entries()){
  // Independent frames with motion outside the counters, even when all are stable.
  const svg=`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">
    <rect width="100%" height="100%" fill="#132230"/>
    <circle cx="${120+i*60}" cy="340" r="44" fill="#148490"/>
    ${probes.map(({id,region:r})=>`<text x="${r.x+16}" y="${r.y+35}"
      font-family="Segoe UI" font-size="32" fill="#fff">${values[id]}</text>`).join("")}
  </svg>`;
  const data=await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
  frames.push({width,height,data});
}

assert.equal(typeof engine.win32LimitedRegionsChanged,"function","Rebuild out-fast with build-fields.ps1 -Fast");
async function labels(frame,r){
  const png=await sharp(frame.data,{raw:{width,height,channels:4}})
    .extract({left:r.x,top:r.y,width:r.width,height:r.height})
    .resize(r.width*2,r.height*2).png().toBuffer();
  const result=JSON.parse(await engine.win32LimitedOcr(png,"en-US"));
  if(result.error)throw Error(result.error);
  return result.words.map(word=>word.text);
}
async function replay(optimized){
  let time=0,index=0,ocrCalls=0;
  const readings=[],callsByFrame=[];
  const io={
    width,height,check(){},now:()=>time,wait:async ms=>{time+=ms},
    frame:async()=>frames[index++],
    update({values}){
      readings.push({...values});
      callsByFrame.push(ocrCalls);
    },
    regionsChanged:optimized?engine.win32LimitedRegionsChanged:undefined,
    labels:(frame,r)=>{ocrCalls++;return labels(frame,r)}
  };
  // Only the polling schedule is virtual. The timer includes cropping, encoding
  // and actual Windows OCR on both paths through the same watch loop.
  const start=performance.now();
  const {state,reason,metrics}=await runDirector(request,io);
  const ms=performance.now()-start;
  assert.equal(state,"timeout",reason);
  assert.equal(metrics.frames,frames.length);
  assert.deepEqual(readings,expected);
  let required=0;
  for(const [i,values] of expected.entries()){
    required+=probes.filter(({id})=>!optimized||values[id]!==expected[i-1]?.[id]).length;
    assert.equal(callsByFrame[i],required,`OCR count through frame ${i+1}`);
  }
  if(optimized){
    assert.equal(metrics.ocrCalls,ocrCalls);
    assert.equal(metrics.reused,frames.length*probes.length-ocrCalls);
  }
  return {ms,ocrCalls};
}

const baseline=[],watch=[];
for(const optimized of [false,true])await replay(optimized); // warm both paths
for(let i=0;i<5;i++){
  for(const optimized of i%2?[true,false]:[false,true]){
    (optimized?watch:baseline).push(await replay(optimized));
  }
}
const summarize=runs=>{
  const samplesMs=runs.map(r=>Math.round(r.ms*100)/100);
  const medianMs=samplesMs.toSorted((a,b)=>a-b)[Math.floor(runs.length/2)];
  return {ocrCalls:runs[0].ocrCalls,medianMs,samplesMs};
};
const before=summarize(baseline),after=summarize(watch);

// Compare the client-visible arguments and reports needed to track all changes
// without a preselected alert condition. No protocol framing or model usage.
async function traffic(mode){
  let time=0,index=0,cursor,calls=0,requestBytes=0,reportBytes=0,ocrCalls=0;
  const io={width,height,scope:"fixture",history:new Map(),changesHistory:new Map(),
    regionsChanged:engine.win32LimitedRegionsChanged,check(){},now:()=>time,wait:async ms=>{time+=ms},
    frame:async()=>frames[index++],labels:(frame,r)=>{ocrCalls++;return labels(frame,r)}};
  const values={};
  while(index<frames.length){
    const start=index;
    const args=mode==="events"?{mode:"changes",probes,events:{stable:2},intervalMs,durationMs:frames.length*intervalMs}:
      cursor?{mode,since:cursor,intervalMs,durationMs:(frames.length-index)*intervalMs}:{mode,probes};
    const report=await runDirector(args,io);
    assert.ok(index>start);
    if(args.events){
      assert.equal(index,frames.length);
      assert.equal(report.state,"snapshot");
      assert.deepEqual(report.events,[
        {ms:4*intervalMs,values:{score:1350},delta:{score:150}},
        {ms:7*intervalMs,values:{score:1470},delta:{score:120}},
        {ms:10*intervalMs,values:{score:1800},delta:{score:330}}
      ]);
    }else for(let i=start;i<index-1;i++)assert.deepEqual(values,expected[i]);
    Object.assign(values,report.values);
    assert.deepEqual(values,expected[index-1]);
    calls++;
    cursor=report.cursor;
    requestBytes+=Buffer.byteLength(JSON.stringify(args));
    reportBytes+=Buffer.byteLength(JSON.stringify(report));
    time=index*intervalMs;
  }
  return {calls,ocrCalls,requestBytes,reportBytes,totalBytes:requestBytes+reportBytes};
}
const sample=await traffic("sample"),changes=await traffic("changes"),events=await traffic("events");
assert.deepEqual([sample.calls,changes.calls,events.calls],[12,5,1]);
assert.equal(events.ocrCalls,6);
console.log(JSON.stringify({frames:frames.length,width,height,probes:probes.length,
  baseline:before,watch:after,speedup:Number((before.medianMs/after.medianMs).toFixed(2)),
  directorJSON:{sample,changes,events}},null,2));
