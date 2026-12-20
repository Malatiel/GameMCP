import test from 'node:test';
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {existsSync} from 'node:fs';
import {events} from './events.mjs';

const root=['out-fields-v2','out-fast','out-fields'].map(dir=>new URL('../'+dir+'/server.mjs',import.meta.url))
  .find(path=>existsSync(new URL('node_modules/sharp/package.json',path)));
const req=root&&createRequire(root);
const sharp=req?.('sharp');
const run=(name,fn)=>test(name,{skip:!sharp},fn);
const region={x:120,y:50,width:128,height:64};
const poll={region,intervalMs:60,waitMs:1500};
const still={...poll,waitMs:0,stableFrames:1};
const field={left:34,top:18};
const spinner={left:73,top:52};
function frame(...boxes) {
  const image=sharp({create:{width:region.width,height:region.height,channels:3,background:'black'}});
  return image.composite(boxes.map(({left,top,background='white'})=>({
    left,top,input:{create:{width:3,height:4,channels:3,background}}
  }))).png().toBuffer();
}
function sequence(...frames) {
  let index=0;
  return {sharp,width:800,height:640,scope:'window#1',read:async crop=>{
    assert.deepEqual(crop,region);
    return frames[Math.min(index++,frames.length-1)];
  }};
}

run('first request samples once, unchanged frames time out, stale scopes never read',async()=>{
  const io=sequence(await frame());
  const first=await events(poll,io);
  assert.equal(first.state,'baseline');
  assert.match(first.hash,/^[a-f0-9]{24}$/);
  assert.equal(first.polls,1);
  const again=await events({...still,after:first.hash},io);
  assert.deepEqual([again.state,again.hash,again.polls],['timeout',first.hash,1]);
  const noRead={...io,read:()=>assert.fail('stale reference must not capture')};
  for(const [args,ctx] of [[{}, {scope:'window#2'}],[{}, {width:801}],
    [{region:{...region,y:51}},{}],[{ignore:[region]},{}]]) {
    const r=await events({...still,after:first.hash,...args},{...noRead,...ctx});
    assert.deepEqual([r.state,r.hash,r.polls],['expired',null,0]);
  }
});

run('a flash and weak noise are ignored, stable small field uses window coordinates',async()=>{
  const black=await frame(),flash=await frame(spinner),noise=await frame({...field,background:'#0d0d0d'});
  const white=await frame(field);
  const {hash}=await events(still,sequence(black));
  assert.equal((await events({...still,after:hash},sequence(noise))).state,'timeout');
  const changed=await events({...poll,after:hash},sequence(flash,black,white,white));
  assert.deepEqual([changed.state,changed.polls,changed.tiles],['changed',4,1]);
  assert.deepEqual(changed.changed,{x:152,y:66,width:8,height:8});
  assert.notEqual(changed.hash,hash);
  assert.equal((await events({...still,after:changed.hash},sequence(white))).state,'timeout');
});

run('host cache is isolated across processes and detector releases, stale changes are not consumed',async()=>{
  const io={...sequence(await frame()),store:new Map(),version:'A'};
  const {hash}=await events(still,io);
  const args={...poll,after:hash,waitMs:0};
  const updated={...io,...sequence(await frame(field))};
  const transient=await events(args,updated);
  assert.deepEqual([transient.state,transient.hash],['timeout',hash]);
  assert.equal((await events({...args,stableFrames:1},updated)).state,'changed');
  assert.equal((await events(args,{...updated,store:new Map()})).state,'expired');
  assert.equal((await events(args,{...updated,version:'B'})).state,'expired');
});

run('unstable tiles neither block events nor consume the next change',async()=>{
  const black=await frame(),white=await frame(field),both=await frame(field,spinner);
  const {hash}=await events(still,sequence(black));
  const first=await events({...poll,after:hash},sequence(white,both));
  assert.equal(first.tiles,1);
  const second=await events({...poll,after:first.hash},sequence(both));
  assert.deepEqual(second.changed,{x:192,y:98,width:8,height:8});
  assert.equal(second.tiles,1);
});

run('masked animations disappear from both signatures and text input',async()=>{
  const ignore=[{x:192,y:98,width:8,height:8}];
  const black=await frame(),flash=await frame(spinner);
  const {hash}=await events({...still,ignore},sequence(black));
  const r=await events({...still,after:hash,ignore},sequence(flash));
  assert.equal(r.state,'timeout');
  const filtered=await events({...still,ignore,text:'no match'},
    {...sequence(flash),ocr:async png=>{
      const pixels=await sharp(png).removeAlpha().raw().toBuffer();
      assert.ok(pixels.every(value=>value===0),'ignored bright pixels must be black');
      return [];
    }});
  assert.equal(filtered.ocrCalls,1);
  assert.equal(filtered.hash,null);
});

run('OCR runs once per stable frame and never returns unrelated text',async()=>{
  const black=await frame(),flash=await frame(spinner),white=await frame(field);
  const seen=[];
  const r=await events({...poll,text:'Искра  123'},
    {...sequence(black,black,black,flash,white,white),ocr:async (png,lang)=>{
      assert.equal(lang,'ru-RU');
      seen.push(png);
      return png===white?[{text:'ИСКРА'},{text:'123'},{text:'secret'}]:[];
    }});
  assert.deepEqual([r.state,r.polls,r.ocrCalls],['matched',6,2]);
  assert.deepEqual(seen,[black,white]);
  assert.ok(!JSON.stringify(r).includes('secret'));
  const same=await events({...still,text:'Искра',after:r.hash},sequence(white));
  assert.deepEqual([same.state,same.ocrCalls],['timeout',0]);
});

run('large window downsampling preserves a distinct price field near the right edge',async()=>{
  const width=3440,height=1440;
  const image=sharp({create:{width,height,channels:3,background:'black'}});
  const before=await image.clone().png().toBuffer();
  const after=await image.composite([{left:3425,top:1423,
    input:{create:{width:8,height:15,channels:3,background:'white'}}}]).png().toBuffer();
  const io={sharp,width,height,read:async()=>before};
  const {hash}=await events({},io);
  const r=await events({after:hash,stableFrames:1,waitMs:0},{...io,read:async()=>after});
  assert.equal(r.state,'changed');
  const box=r.changed;
  assert.ok(box.x>3350&&box.y>1360&&box.x<=3425&&box.y<=1423);
  assert.ok(box.x+box.width<=width&&box.y+box.height<=height);
});

run('cancel during polling delay stops reads and propagates lost-target errors',async()=>{
  const abort=new AbortController();
  const png=await frame();
  let calls=0;
  const io={...sequence(png),signal:abort.signal,read:async()=>{
    calls++;
    setTimeout(()=>abort.abort(),25);
    return png;
  }};
  await assert.rejects(events({...poll,text:'wait',intervalMs:500},io),{name:'AbortError'});
  await assert.rejects(events(poll,io),{name:'AbortError'});
  assert.equal(calls,1);
  await assert.rejects(events(poll,{...io,signal:undefined,read(){throw Error('Target changed');}}),/Target changed/);
});

test('invalid input fails before capture',async()=>{
  for(const bad of [{waitMs:15001},{intervalMs:59},{stableFrames:0},{threshold:256},
    {ignore:Array(9).fill(region)},{text:' '},{language:'xx'},{after:'garbage'},
    {region:{...region,x:799}}])await assert.rejects(events({...poll,...bad},sequence()),/Invalid/);
});

test('Windows OCR matches text in a generated image without live capture',{
  skip:!root||process.platform!=='win32'||!existsSync(new URL('desktop-touch-engine.win32-x64-msvc.node',root))
},async()=>{
  const {win32LimitedOcr}=req('./desktop-touch-engine.win32-x64-msvc.node');
  const png=await sharp(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="420" height="100">'+
    '<rect width="100%" height="100%" fill="black"/><text x="52" y="60" font-family="Arial" '+
    'font-size="36" fill="white">MARKET READY</text></svg>')).png().toBuffer();
  const r=await events({text:'market ready',language:'en-US',intervalMs:60},{
    width:420,height:100,sharp,read:async()=>png,
    ocr:async (img,lang)=>JSON.parse(await win32LimitedOcr(img,lang)).words});
  assert.deepEqual([r.state,r.polls,r.ocrCalls],['matched',2,1]);
});
