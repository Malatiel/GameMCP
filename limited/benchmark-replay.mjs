// Existing local fixtures only. The session log and foreground window are never opened.
import {readFile} from "node:fs/promises";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {gpuSnapshot,hostLoad,snapshot} from "./benchmark.mjs";

const local=name=>new URL(name,import.meta.url);
const json=async name=>JSON.parse(await readFile(local(name),"utf8"));
const matches=(actual,expected)=>Array.isArray(actual)&&actual.length===expected.length&&
  actual.every((value,i)=>value===expected[i]);
const median=values=>{
  if(!values.length||values.some(n=>!Number.isFinite(n)))return null;
  const sorted=values.toSorted((a,b)=>a-b);
  const mid=Math.floor(values.length/2);
  return values.length%2?sorted[mid]:(sorted[mid-1]+sorted[mid])/2;
};
export function summary(rows){
  if(!rows.length)throw Error("Empty arm");
  const good=rows.filter(x=>x.correct);
  const medians={};
  for(const key of ["durationMs","llmCalls","input","cached","uncached","output","total","net",
    "compared","cpuPct","processCpuMs","processCpuPct","ocrCalls","imageBytes"])
    medians[key]=median(rows.map(r=>r[key]));
  return {runs:rows.length,correct:good.length,medians,medianCorrectMs:median(good.map(r=>r.durationMs))};
}

// Recalculate medians and exact matches from individual archived trials. Do not mix
// these counts with LLM-free replay, or assume a historical speedup on new code.
export function archived(rows,expected){
  if(!Array.isArray(expected)||!expected.length||!expected.every(Number.isFinite))throw Error("Missing reference");
  return rows.map(r=>{
    const durationMs=Date.parse(r.end)-Date.parse(r.start);
    if(durationMs!==(r.elapsedMs??r.ms)||durationMs<=0||
      ![r.input,r.output,r.calls,r.cached].every(n=>Number.isSafeInteger(n)&&n>=0)||
      r.input<r.cached||r.total!==r.input+r.output||r.net!==r.total-r.cached)
      throw Error("Inconsistent historical counters");
    if(r.usage){
      const sum=k=>r.usage.reduce((a,t)=>a+t[k],0);
      if(r.usage.length!==r.calls||sum("input_tokens")!==r.input||sum("cached_input_tokens")!==r.cached||
        sum("output_tokens")!==r.output)throw Error("Inconsistent response records");
    }
    return {durationMs,correct:matches(JSON.parse(r.answer),expected),llmCalls:r.calls,input:r.input,cached:r.cached,
      uncached:r.input-r.cached,output:r.output,total:r.total,net:r.net,compared:r.compared};
  });
}
// Keep expected market values and the capture fingerprint with the local archive.
export function reference({listingResult,listingRow,fixtureSha256}={}){
  if(!Array.isArray(listingResult)||listingResult.length!==4||!listingResult.every(Number.isFinite)||
    !listingResult.slice(0,2).every(n=>Number.isSafeInteger(n)&&n>0)||listingResult[2]<=0||
    !Number.isInteger(listingRow)||listingRow<1||listingRow>3||
    typeof fixtureSha256!=="string"||!/^[a-f0-9]{64}$/.test(fixtureSha256))
    throw Error("Invalid private market reference in replay.json");
  return {listingResult,listingRow,fixtureSha256};
}
export async function history(){
  const {results,expected}=await json(".work/ab-live/results.json");
  const {listingResult}=reference(await json(".work/paired-flow6/replay.json"));
  const crops=await json(".work/paired-flow6/usage.json");
  const clean=[];
  if(results.length%2!==0)throw Error("Unpaired sample");
  for(let i=0;i<results.length;i+=2){
    const pair=results.slice(i,i+2);
    if(pair.map(r=>r.arm).sort().join("")!=="AB")throw Error("Invalid pair");
    if(pair.every(r=>r.errors===0))clean.push(...pair);
  }
  const trials=rows=>Object.fromEntries(["A","B"].map(key=>[key==="A"?"computerUse":"previousMCP",
    summary(archived(rows.filter(r=>r.arm===key),expected))]));
  const crop=arm=>summary(archived(crops.filter(r=>r.arm===arm),listingResult));
  return {scope:"archived-measurements-no-live-actions",historicalLiveSixRings:{expected,
    all:trials(results),noHarnessErrors:trials(clean)},
    historicalCropThreeRings:{expected:listingResult,viewImage:crop("cu"),prior:crop("prior"),updated:crop("updated")}};
}

function host(root){
  const require=createRequire(local(root+"server.mjs"));
  const {api,version}=require("./hot.mjs").loadFast();
  const {runFlow}=require("./flow.mjs");
  const {win32LimitedOcr}=require("./dist/index.js").default;
  return {api,version,runFlow,sharp:require("sharp"),win32LimitedOcr};
}

async function trial({api,version,runFlow,sharp,win32LimitedOcr},arm,{build,header,png,expected},gpu){
  let ocrCalls=0;
  const word=(x,text)=>({text,bbox:{x,y:90,width:180,height:16}});
  const io={sharp,width:3440,height:1440,scope:"replay",store:new Map(),version,
    read:async region=>{
      if(region.width===3440&&region.height===184)return header;
      if(region.width===1160&&region.height===1290)return png;
      throw Error("Unknown fixture region");
    },
    ocr:async image=>{
      if((await sharp(image).metadata()).width===3440)
        return [word(415,"Рынок"),word(2090,"Показано результатов: 3")];
      ocrCalls++;
      return JSON.parse(await win32LimitedOcr(image,"ru-RU")).words;
    }};
  const invoke=async(name,args)=>{
    if(name==="game_rank")return api.rankSpark(args.build,args.items);
    if(name!=="game_fast"||args.mode!=="scan")throw Error("Unexpected call in read-only replay");
    let frame;
    const result=await api.scan(args,{...io,onMarketFrame:p=>{frame=p}});
    return {...result,frame};
  };
  const start=snapshot(gpu?await gpuSnapshot():null);
  const rss=process.memoryUsage.rss(),cpu=process.cpuUsage();
  const {images=[],...r}=await runFlow({mode:"market",filter:"visible",build,pages:1,brief:arm==="updated"},invoke,
    {sameListing:api.sameListing,review:(pages,rank)=>api.reviewMarket(pages,rank,io)});
  const used=process.cpuUsage(cpu);
  const end=snapshot();
  const processRssMiB=[rss,process.memoryUsage.rss()].map(bytes=>Math.round(bytes/1048576));
  if(gpu)end.gpu=await gpuSnapshot();
  const load=hostLoad(start,end);
  const b=r.best;
  const actual=b?[r.candidates?.find(c=>c.id===b.slots.left)?.row,b.ex,b.gold,b.dps,b.gainPct]:null;
  const correct=r.state==="complete"&&r.metrics.inputs===0&&r.unique===3&&
    matches(actual,expected)&&matches(r.verified,b.ids);
  const durationMs=end.at-start.at,processCpuMs=Math.round((used.user+used.system)/1000);
  return {arm,version,state:r.state,correct,actual,compared:r.compared,durationMs,
    ocrCalls,imageBytes:images.reduce((sum,b)=>sum+b.length,0),processRssMiB,
    processCpuMs,processCpuPct:start.cores?Math.round(10000*processCpuMs/(durationMs*start.cores))/100:null,...load};
}

export async function replay(count,gpu){
  const png=await readFile(local(".work/ocr-probe/test735.png"));
  const record=await json(".work/paired-flow6/replay.json");
  const {listingResult,listingRow,fixtureSha256}=reference(record);
  const expected=[listingRow,...listingResult];
  if(createHash("sha256").update(png).digest("hex")!==fixtureSha256)throw Error("Changed capture");
  const {build}=record;
  const hosts={prior:host(".work/paired-flow6/prior/"),updated:host("out-fast/")};
  const header=await hosts.updated.sharp({create:{width:3440,height:184,channels:3,background:"black"}}).png().toBuffer();
  const runs=[];
  for(let i=0;i<count;i++){
    const order=Object.keys(hosts);
    if(i%2)order.reverse();
    for(const arm of order)runs.push(await trial(hosts[arm],arm,{png,build,header,expected},gpu));
  }
  return {scope:"offline-real-market-crop-synthetic-header-no-llm",expected,runs,
    prior:summary(runs.filter(r=>r.arm==="prior")),updated:summary(runs.filter(r=>r.arm==="updated"))};
}
