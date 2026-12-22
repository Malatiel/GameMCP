// Offline Windows OCR replay. Run node bench-tooltips.mjs path/to/replay.json
// after building out-fast. Manifest paths are relative to its own directory:
// {language,region,rest,watch?,empty:["idle.png",...],
//  points:[{x,y,frames:["hover.png",...],field?:"label",expected:"substring",
//    repeat?:{frames:["changed.png",...],expected:"new substring"}},...]}.
// No connection to a game, desktop input, MCP transport or model.
import {lstat,readFile,realpath} from "node:fs/promises";
import {createRequire} from "node:module";
import {dirname,isAbsolute,relative,resolve,sep} from "node:path";
import {discover} from "./fast/layout.mjs";
import {sceneSession} from "./scene.mjs";
import engine from "./out-fast/dist/index.js";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const check=(condition,message)=>{if(!condition)throw Error(message)};
const key=({x,y})=>x+","+y;
const point=({x,y})=>({x,y});

async function localFile(file,limit){
  check(!/^[\\/]{2}/u.test(file)&&relative(file,await realpath(file))==="","Expected an ordinary local file");
  const stat=await lstat(file);
  check(stat.isFile()&&stat.size<=limit,"Invalid file or size");
  return readFile(file);
}

async function load(path){
  const file=resolve(path),base=dirname(file);
  const {language,region,rest,watch,empty,points}=JSON.parse(await localFile(file,1024*1024));
  check(["en-US","ru-RU"].includes(language)&&region&&rest&&Array.isArray(points)&&points.length,
    "Expected language, region, rest and points");
  const sequences=new Map(),repeat=new Map();
  let width,height,used=0;
  async function decode(frames){
    check(Array.isArray(frames)&&frames.length,"Missing PNG sequence");
    const sequence=[];
    for(const name of frames){
      check(typeof name==="string"&&/\.png$/iu.test(name)&&!isAbsolute(name),"Expected a relative PNG path");
      const source=resolve(base,name),rel=relative(base,source);
      check(!isAbsolute(rel)&&rel.split(sep)[0]!=="..","Frame outside the manifest directory");
      const image=sharp(await localFile(source,64*1024*1024),{limitInputPixels:33554432});
      const meta=await image.metadata();
      width??=meta.width;
      height??=meta.height;
      check(meta.format==="png"&&(meta.pages??1)===1&&meta.width===width&&meta.height===height,
        "Expected single PNG frames of equal dimensions");
      used+=width*height*4;
      check(used<=512*1024*1024,"Decoded frames exceed 512 MiB");
      const data=await image.toColourspace("srgb").ensureAlpha().raw().toBuffer();
      check(data.length===width*height*4,"Invalid RGBA frame");
      sequence.push({width,height,data});
    }
    return sequence;
  }
  for(const entry of [{...rest,frames:empty},...points]){
    const {x,y,frames,expected}=entry;
    check([x,y].every(Number.isSafeInteger)&&!sequences.has(key(entry)),"Invalid or duplicate point");
    check(!sequences.size||typeof expected==="string"&&expected.trim(),"Expected one nonempty substring per point");
    sequences.set(key(entry),await decode(frames));
    if(entry.repeat){
      check(typeof entry.repeat.expected==="string"&&entry.repeat.expected.trim(),"Expected repeat reference");
      repeat.set(key(entry),await decode(entry.repeat.frames));
    }
  }
  return {width,height,language,region,rest:point(rest),watch:watch??{x:0,y:0,width,height},
    points:points.map(point),fields:points.some(p=>p.field)?points.map(p=>p.field):undefined,
    expected:points.map(p=>p.expected),again:points.map(p=>p.repeat?.expected??p.expected),sequences,repeat};
}

async function replay({width,height,language,region,rest,watch,points,fields,expected,again,sequences,repeat}){
  const session=sceneSession();
  let active=sequences.get(key(rest)),index=0,time=0,calls=0,frames=0,ocrCalls=0,hovers=0,warm=false;
  const io={live:{scope:"fixture",patch:"fixture",width,height,language,scheme:"keyboard-mouse"},
    origin:[0,0],sharp,discover,check(){},now:()=>time,wait:async ms=>{time+=ms},
    frame:async()=>{frames++;return active[index++%active.length]},
    send:async input=>{
      check(input.action==="hover"&&sequences.has(key(input)),"Unexpected replay input");
      active=(warm&&repeat.get(key(input)))||sequences.get(key(input));
      index=warm&&active.length>=3?1:0;
      hovers++;
    },
    ocr:async(png,lang)=>{
      ocrCalls++;
      const read=JSON.parse(await engine.win32LimitedOcr(png,lang));
      check(!read.error&&Array.isArray(read.words),"Windows OCR failed. Check installed language packs.");
      return read.words;
    }};
  const result={points:points.length};
  async function call(phase,args){
    const before={frames,ocrCalls,hovers},start=performance.now();
    const reply=await session.request({language,review:0,...args},io);
    const wallMs=Math.round((performance.now()-start)*1000)/1000;
    calls++;
    const {state,metrics,reason}=reply;
    check(metrics.frames===frames-before.frames&&metrics.ocrCalls===ocrCalls-before.ocrCalls&&
      (metrics.hovers??0)===hovers-before.hovers&&metrics.attempts===0,"Scene counters differ from replay");
    result[phase]={state,reason,wallMs,metrics,bytes:Buffer.byteLength(JSON.stringify(reply))};
    return reply;
  }
  const map=await call("map",{mode:"map",region});
  check(map.state==="snapshot"&&!map.truncated&&map.cursor,"A complete source map is required");
  let since=map.cursor;
  const confirmed=new Set();
  for(const phase of ["cold","warm"]){
    if(!since)break;
    warm=phase==="warm";
    const want=warm?again:expected;
    const reply=await call(phase,{mode:"survey",tracking:"adaptive",since,points,fields,watch,rest,timeoutMs:800});
    const seen=new Set(),matched=new Set();
    let unchanged=0;
    for(const {point,lines,unchanged:same,reason} of reply.reports??[]){
      check(Number.isInteger(point)&&point>=1&&point<=points.length&&!seen.has(point),"Invalid report point");
      seen.add(point);
      if(reason)continue;
      if(same===true){
        unchanged++;
        if(warm&&confirmed.has(point)&&want[point-1]===expected[point-1])matched.add(point);
      }else if(lines?.some(line=>typeof line==="string"&&line.includes(want[point-1]))){
        matched.add(point);
        if(phase==="cold")confirmed.add(point);
      }
    }
    const missed=points.map((_,i)=>i+1).filter(id=>!matched.has(id));
    Object.assign(result[phase],{matched:matched.size,unchanged,missed});
    since=reply.cursor;
  }
  const ok=[result.cold,result.warm].every(r=>r?.state==="complete"&&!r.missed.length);
  return {...result,sceneCalls:calls,frames,ocrCalls,hovers,simulatedWaitMs:time,ok};
}

if(import.meta.main){
  check(process.argv.length===3,"Usage: node bench-tooltips.mjs <path-to-json>");
  const result=await replay(await load(process.argv[2]));
  console.log(JSON.stringify(result,null,2));
  if(!result.ok)process.exitCode=1;
}
