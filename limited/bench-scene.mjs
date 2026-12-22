// Offline comparison on the same ordered PNG sequence. Run from limited after
// building out-fast, e.g. node bench-scene.mjs --language ru-RU --runs 5
// fixtures/desktop-meter/before.png fixtures/desktop-meter/after.png
// --output NAME optionally saves private responses under .work/NAME.
import {lstat,mkdir,readFile,realpath,writeFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {basename,dirname,isAbsolute,join,relative,resolve,sep} from "node:path";
import {parseArgs} from "node:util";
import {discover} from "./fast/layout.mjs";
import {sceneSession} from "./scene.mjs";
import engine from "./out-fast/dist/index.js";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const root=resolve(import.meta.dirname,".work");
const arms="ABCD";
const bytes=s=>Buffer.byteLength(s,"utf8");
const round=ms=>Math.round(ms*1000)/1000;
const check=(condition,message)=>{if(!condition)throw Error(message)};

async function loadFrames(paths){
  check(paths.length>=2&&paths.length<=8,"Expected 2 to 8 ordered local PNG files");
  const frames=[];
  for(const path of paths){
    const file=resolve(path);
    check(!/^[\\/]{2}/u.test(file),"Expected local frames");
    const stat=await lstat(file);
    check(stat.isFile()&&stat.size<=64*1024*1024,"Expected a local PNG up to 64 MiB");
    const image=sharp(await readFile(file),{limitInputPixels:33554432});
    const {width,height,format,pages}=await image.metadata();
    check(format==="png"&&(pages??1)===1&&width<=32768&&height<=32768,"Expected a single PNG frame");
    check(!frames.length||frames[0].width===width&&frames[0].height===height,"Frame dimensions differ");
    const data=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer();
    check(data.length===width*height*4,"Invalid RGBA frame");
    frames.push({width,height,data});
  }
  return frames;
}

async function outputFolder(path){
  const destination=basename(path)===path?resolve(root,path):resolve(path);
  const local=relative(root,destination);
  check(local&&!isAbsolute(local)&&local.split(sep).every(part=>
    !/[<>:"|?*\p{C}]|[. ]$/u.test(part)&&part!==".."),"Expected a new folder under limited/.work");
  // Require ordinary existing parents. Never follow a junction out of .work.
  for(let dir=dirname(destination);;dir=dirname(dir)){
    check((await lstat(dir)).isDirectory()&&relative(dir,await realpath(dir))==="","Invalid output parent");
    if(relative(root,dir)==="")break;
  }
  await mkdir(destination,{mode:0o700});
  for(const arm of arms)await mkdir(join(destination,arm),{mode:0o700});
  return destination;
}

function requests(arm,frames){
  if(arm==="D")return [{mode:"queue",steps:frames.map(()=>({op:"sample"})),review:0,compact:true}];
  return frames.map(()=>arm==="A"?{mode:"image"}:arm==="B"?{mode:"ascii",columns:180}:
    {mode:"map",review:0,compact:true});
}

// Compare the values reconstructed from each queue step to the independent
// full map for that frame. Agreement checks deltas, not OCR correctness.
function reconstruct(reports){
  const objects=new Map();
  return reports.map(report=>{
    if(report.state==="snapshot")objects.clear();
    for(const id of report.removed??[])objects.delete(id);
    for(const item of report.objects??[])objects.set(item[0],item);
    return JSON.stringify([!!report.truncated,[...objects.values()].sort()]);
  });
}

async function replay(arm,frames,language,folder){
  const {width,height}=frames[0],session=sceneSession(),args=requests(arm,frames);
  let index=0,ocrCalls=0;
  const io={live:{scope:"fixture",patch:"fixture",width,height,language,scheme:"keyboard-mouse"},
    origin:[0,0],sharp,discover,check(){},wait:async()=>{},
    frame:async()=>{
      check(index<frames.length,"Unexpected recapture");
      return frames[index++];
    },
    ocr:async(png,lang)=>{
      ocrCalls++;
      const read=JSON.parse(await engine.win32LimitedOcr(png,lang));
      check(!read.error&&Array.isArray(read.words),"Windows OCR failed. Check installed language packs.");
      return read.words;
    }};
  const replies=[];
  // Include processing inside sceneSession only. Decoding the input sequence,
  // serializing replies, transport, disk writes and model time are excluded.
  const start=performance.now();
  for(const arg of args)replies.push(await session.request(arg,io));
  const ms=performance.now()-start;
  check(index===frames.length&&replies.every(r=>r.state!=="stopped"),"Incomplete scene replay");
  check(replies.reduce((n,r)=>n+r.metrics.frames,0)===index&&
    replies.reduce((n,r)=>n+r.metrics.ocrCalls,0)===ocrCalls,"Scene counters differ from measured calls");
  const requestBytes=args.reduce((n,arg)=>n+bytes(JSON.stringify(arg)),0);
  let jsonBytes=0,imageBytes=0;
  for(const [i,{images=[],...report}] of replies.entries()){
    const body=JSON.stringify(report);
    jsonBytes+=bytes(body);
    const save=(extension,data)=>writeFile(join(folder,arm,(i+1)+extension),data,{flag:"wx",mode:0o600});
    if(folder)await save(".json",body);
    for(const [j,png] of images.entries()){
      check(Buffer.isBuffer(png)&&png.length>0,"Invalid image response");
      imageBytes+=png.length;
      if(folder)await save(j?"."+(j+1)+".png":".png",png);
    }
  }
  const payloadBytes=jsonBytes+imageBytes;
  const maps=arm==="C"?reconstruct(replies):arm==="D"?reconstruct(replies[0].reports):[];
  return {maps,ms,calls:args.length,ocrCalls,requestBytes,jsonBytes,imageBytes,payloadBytes,totalBytes:payloadBytes+requestBytes};
}

async function main(){
  const {values,positionals}=parseArgs({allowPositionals:true,options:{
    language:{type:"string",default:"en-US"},runs:{type:"string",default:"5"},output:{type:"string"}
  }});
  check(["en-US","ru-RU"].includes(values.language),"Expected en-US or ru-RU");
  const runs=Number(values.runs);
  check(Number.isInteger(runs)&&runs>=1&&runs<=20,"Expected 1 to 20 runs");
  const frames=await loadFrames(positionals);
  const folder=values.output===undefined?undefined:await outputFolder(values.output);
  const rows={A:[],B:[],C:[],D:[]};
  for(const arm of arms)await replay(arm,frames,values.language); // one untimed sample per arm
  // Counterbalance each block of four runs. Every arm occupies each position.
  const orders=["ABDC","BCAD","CDBA","DACB"];
  let matchedMapFrames=0;
  for(let i=0;i<runs;i++){
    const observed={};
    for(const arm of orders[i%4]){
      const {maps,...timing}=await replay(arm,frames,values.language,i===runs-1?folder:undefined);
      rows[arm].push(timing);
      observed[arm]=maps;
    }
    check(observed.C.length===frames.length&&observed.D.length===frames.length,"Missing map reports");
    matchedMapFrames+=observed.C.filter((map,j)=>map===observed.D[j]).length;
  }
  const {width,height}=frames[0],out={frames:frames.length,width,height,runs,matchedMapFrames,comparedMapFrames:frames.length*runs};
  for(const arm of arms){
    // Byte counts match the final measured replies, including timing fields.
    // Payload is UTF-8 JSON plus binary images before base64 or framing.
    const {ms,...counts}=rows[arm].at(-1);
    const times=rows[arm].map(r=>r.ms),sorted=times.toSorted((a,b)=>a-b);
    const medianMs=round((sorted[Math.floor((runs-1)/2)]+sorted[Math.floor(runs/2)])/2);
    out[arm]={...counts,medianMs,samplesMs:times.map(round)};
  }
  console.log(JSON.stringify(out,null,2));
}

if(import.meta.main)await main();
