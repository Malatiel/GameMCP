import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {events} from './events.mjs';

const root=['out-fields-v2','out-fast','out-fields'].map(dir=>new URL('../'+dir+'/server.mjs',import.meta.url))
  .find(path=>existsSync(new URL('node_modules/sharp/package.json',path)));
const sharp=root&&createRequire(root)('sharp');
const run=(name,fn)=>test(name,{skip:!sharp},fn);
const region={x:81,y:30,width:840,height:500}; // exceeds the detector's sampling budget
const {width,height}=region;
const mask={x:region.x,y:region.y,width:16,height:16};
const poll={region,intervalMs:60,waitMs:2000};

function frame(field,flash) {
  const data=Buffer.alloc(width*height*4,Buffer.from([16,32,48,180]));
  if(field)for(let y=42;y<54;y++)data.fill(255,4*(width*y+816),4*(width*y+830));
  if(flash)for(let y=0;y<16;y++)data.fill(255,4*width*y,4*(width*y+16));
  return {width,height,data};
}

function replay(raw,frames) {
  const counts={captures:0,png:0,ocr:0};
  function countedSharp(...args){
    const image=sharp(...args),encode=image.png;
    image.png=function(...opts){counts.png++;return encode.apply(this,opts);};
    return image;
  }
  const capture=async r=>{
    assert.deepEqual(r,region);
    assert.ok(counts.captures<frames.length,'unexpected recapture');
    return frames[counts.captures++];
  };
  const images=[];
  const io={sharp:countedSharp,width:1024,height:640,scope:'replay',version:'a',store:new Map(),
    readRaw:raw?capture:undefined,
    read:async r=>{
      assert.ok(!raw,'raw capture must never retry via PNG');
      const {data}=await capture(r);
      return countedSharp(data,{raw:{width,height,channels:4}}).png().toBuffer();
    },
    ocr:async png=>{
      counts.ocr++;
      const pixels=await sharp(png).ensureAlpha().raw().toBuffer();
      images.push(pixels);
      return pixels[4*(width*42+816)]===255?[{text:'Play',bbox:{x:816,y:42,width:14,height:12}}]:[];
    }};
  return {io,counts,images};
}

for(const ignore of [[],[mask]]) {
  const label=ignore.length?'masked':'unmasked';
  run(label+' raw replay matches PNG signatures and changed tiles without any encodes',async()=>{
    const frames=[frame(),frame(false,true),frame(),frame(true),frame(true)];
    const play=async raw=>{
      const {io,counts}=replay(raw,frames);
      const {hash}=await events({...poll,ignore},io);
      const {ms,...event}=await events({...poll,ignore,after:hash},io);
      assert.deepEqual(counts,{captures:5,png:raw?0:5,ocr:0});
      assert.equal(event.state,'changed');
      assert.ok(event.changed.x+event.changed.width>=region.x+830);
      return {hash,event};
    };
    assert.deepEqual(await play(true),await play(false));
  });

  run(label+' text and detail share one PNG and one OCR per distinct stable candidate',async()=>{
    const off=frame(),on=frame(true,true),copy=Buffer.from(on.data);
    const frames=[off,off,off,on,on];
    const play=async raw=>{
      const {io,counts,images}=replay(raw,frames);
      const {ms,layout:{ms:layoutMs,...layout},...event}=await events(
        {...poll,ignore,text:'play',language:'en-US',detail:true},io);
      assert.deepEqual(counts,{captures:5,png:raw?2:ignore.length?7:5,ocr:2});
      assert.equal(event.state,'matched');
      assert.equal(event.ocrCalls,2);
      assert.equal(layout.elements.length,1);
      assert.deepEqual([...images[1].subarray(0,4)],ignore.length?[0,0,0,255]:[255,255,255,255]);
      assert.equal(images[1][4*17+3],ignore.length?255:180);
      assert.ok(on.data.equals(copy),'masking must leave the capture intact');
      return {event,layout};
    };
    assert.deepEqual(await play(true),await play(false));
  });
}

run('detail alone encodes the sampled frame once and stale targets do not recapture',async()=>{
  const {io,counts}=replay(true,[frame(true)]);
  const result=await events({...poll,detail:true},io);
  assert.equal(result.layout.elements.length,1);
  const expired=await events({...poll,after:result.hash},{...io,scope:'other'});
  assert.equal(expired.state,'expired');
  assert.deepEqual(counts,{captures:1,png:1,ocr:1});
});

run('invalid raw crops, abort and focus loss fail closed without OCR or fallback',async()=>{
  const crop=frame(true);
  for(const bad of [null,{...crop,width:width-1},{...crop,height:height+1},
    {...crop,data:crop.data.subarray(4)},{...crop,data:new Uint8Array(crop.data.length)}]){
    const {io}=replay(true,[bad]);
    await assert.rejects(events(poll,io),/Frame size changed/);
  }
  const controller=new AbortController();
  const {io,counts}=replay(true,[crop]);
  await assert.rejects(events(poll,{...io,signal:controller.signal,
    readRaw:async()=>{controller.abort();return crop;}}),{name:'AbortError'});
  await assert.rejects(events({...poll,detail:true},{...io,check(){
    if(counts.png)throw Error('Target changed');
  }}),/Target changed/);
  assert.deepEqual(counts,{captures:1,png:1,ocr:0});
  assert.equal(io.store.get('events').refs.size,0);
});
