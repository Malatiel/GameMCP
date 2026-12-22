import assert from "node:assert/strict";
import {createRequire} from "node:module";
import test from "node:test";
import {preview} from "./preview.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const width=3440,height=1440;
const full={x:0,y:0,width,height};
const panel={x:2377,y:287,width:960,height:832};

function scene(){
  const data=Buffer.alloc(width*height*4);
  // A textured background, a grid with bright edges and a translucent overlay.
  let state=42;
  for(let y=0,i=0;y<height;y++)for(let x=0;x<width;x++,i+=4){
    state=(Math.imul(state,1664525)+1013904223)>>>0;
    const dx=x-panel.x,dy=y-panel.y;
    const inside=dx>=0&&dx<panel.width&&dy>=0&&dy<panel.height;
    const edge=inside&&(dx%80<2||dy%64<2);
    const grain=state>>>28;
    data[i]=edge?242:(x>>5)+grain;
    data[i+1]=edge?197:(y>>4)+grain;
    data[i+2]=edge?67:((x^y)>>5)+grain;
    data[i+3]=inside&&dy<128?(dx%256):255;
  }
  return {data,width,height};
}

async function baseline(frame,rect,size){
  const png=await sharp(frame.data,{raw:{width,height,channels:4}})
    .extract({left:rect.x,top:rect.y,width:rect.width,height:rect.height}).png().toBuffer();
  return sharp(png).resize(size,1400,{fit:"inside",withoutEnlargement:true})
    .png().toBuffer({resolveWithObject:true});
}

test("direct previews preserve the original crop, PNG geometry and RGBA pixels",async t=>{
  const frame=scene();
  for(const [rect,size,w,h] of [[full,1032,1032,432],[panel,480,480,416],
    [{...panel,width:51,height:35},160,51,35],[{...full,width:720},1400,700,1400]]){
    const old=()=>baseline(frame,rect,size);
    const direct=()=>preview(frame,rect,size,sharp);
    const before=await old(),after=await direct();
    assert.deepEqual([after.info.format,after.info.width,after.info.height,after.info.channels],["png",w,h,4]);
    const pixels=async result=>sharp(result.data).raw().toBuffer();
    const expected=await pixels(before),actual=await pixels(after);
    assert.ok(actual.equals(expected),"the decoded RGBA pixels must match the two-pass preview");
    if(rect!==full&&rect!==panel)continue;
    // Measure the image pipeline alone. Alternate the order after warming both paths.
    const times=[[],[]],methods=[old,direct];
    for(let i=0;i<5;i++)for(const j of [i%2,1-i%2]){
      const start=performance.now();
      await methods[j]();
      times[j].push(performance.now()-start);
    }
    const [a,b]=times.map(row=>row.sort((x,y)=>x-y)[2]);
    t.diagnostic(`Synthetic ${rect.width}x${rect.height} to ${w}x${h}, median of 5 after warmup, `+
      `PNG round trip ${a.toFixed(2)} ms, direct ${b.toFixed(2)} ms. Capture and transport excluded.`);
  }
});

test("previews reject malformed frames and out-of-window crops",async()=>{
  const tiny={x:0,y:0,width:1,height:1};
  await assert.rejects(preview({...tiny,data:Buffer.alloc(3)},tiny,160,sharp),/RGBA/);
  await assert.rejects(preview({...tiny,data:Buffer.alloc(4)},{...tiny,x:1},160,sharp),/exceeds window/);
});
