// Compare the image pipeline in isolation on two saved RGBA frames.
import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {createRequire} from "node:module";
import {viewSeries} from "./preview.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const width=560,height=378,runs=30;
async function load(name){
  const png=await readFile(new URL("./fixtures/desktop-meter/"+name+".png",import.meta.url));
  const {data,info}=await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height,info.channels],[width,height,4]);
  return {data,width,height};
}
const frames={A:await load("before"),B:await load("after")};
const target={hwnd:1n,pid:1,started:1,rect:{x:0,y:0,width,height}};
const layouts={
  strips:[[0,31],[31,63],[94,38],[132,246]].map(([y,h])=>({x:0,y,width,height:h})),
  quadrants:[0,189].flatMap(y=>[0,280].map(x=>({x,y,width:280,height:189})))
};
const methods=["single","batch","delta"];
const check=()=>{};

async function clipFrame({data,width,height},rect){
  if(rect.x+rect.width>width||rect.y+rect.height>height)throw Error("Crop exceeds window");
  return sharp(data,{raw:{width,height,channels:4}})
    .extract({left:rect.x,top:rect.y,width:rect.width,height:rect.height}).png().toBuffer();
}

async function trial(method,regions,sequence){
  const series=viewSeries(),replies=[],all=regions.map((_,i)=>i);
  let since;
  const start=performance.now();
  for(const key of sequence){
    if(method==="single"){
      const images=[];
      for(const r of regions)images.push(await clipFrame(frames[key],r));
      replies.push({changed:all,images});
    }else{
      const args=method==="batch"?{regions}:since?{regions,since}:{regions,onlyChanges:true};
      const reply=await series.read(frames[key],target,args,clipFrame,check);
      since=reply.cursor;
      replies.push(reply);
    }
  }
  return {ms:performance.now()-start,replies};
}

function verify(method,replies,reference){
  const panel=[];
  let pngs=0,pngBytes=0;
  for(const [step,{images,changed,cursor}] of replies.entries()){
    const expected=reference[step].images;
    if(method==="delta")assert.match(cursor,/^[a-f0-9]{24}$/);
    else assert.equal(cursor,undefined);
    const indices=expected.flatMap((png,i)=>method==="delta"&&panel[i]?.equals(png)?[]:[i]);
    assert.deepEqual(changed,indices);
    assert.equal(images.length,indices.length);
    for(const [index,png] of images.entries()){
      panel[indices[index]]=png;
      pngs++;
      pngBytes+=png.length;
    }
    assert.deepEqual(panel,expected);
  }
  return {pngs,pngBytes};
}

const round=ms=>Number(ms.toFixed(3));
async function scenario(layout,regions,sequence){
  const times={single:[],batch:[],delta:[]},sizes={};
  let reference;
  for(let n=0;n<=runs;n++){
    const result={};
    for(let i=0;i<methods.length;i++){
      const method=methods[(i+n)%methods.length];
      result[method]=await trial(method,regions,sequence);
    }
    reference??=result.single.replies;
    for(const method of methods){
      const {replies,ms}=result[method];
      const size=verify(method,replies,reference);
      if(n===0)sizes[method]=size;
      else{
        assert.deepEqual(size,sizes[method]);
        times[method].push(ms);
      }
    }
  }
  const summary={layout,sequence};
  for(const method of methods){
    const sorted=times[method].sort((a,b)=>a-b);
    summary[method]={p50Ms:round((sorted[runs/2-1]+sorted[runs/2])/2),
      p90Ms:round(sorted[Math.ceil(runs*.9)-1]),...sizes[method]};
  }
  return summary;
}

const results=[];
for(const [layout,regions] of Object.entries(layouts))
  for(const sequence of ["AABBA","ABABA"])results.push(await scenario(layout,regions,sequence));
console.log(JSON.stringify({
  scope:"Encoding and change detection over five saved frames. Excludes capture, RPC, model and verification.",
  method:"One warmup, rotating order. Median and nearest-rank p90. PNG bytes exclude transport.",
  node:process.version,sharp:sharp.versions.sharp,vips:sharp.versions.vips,runs,
  verifiedCrops:results.reduce((n,r)=>n+layouts[r.layout].length*r.sequence.length*methods.length*runs,0),
  results
},null,2));
