import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {memory} from "./memory.mjs";
const sharp=createRequire(new URL("../out-fast/server.mjs",import.meta.url))("sharp");
function game(){
  const io={sharp,scope:"example.exe:session",version:"v1",patch:"aa",width:550,height:200,
    store:new Map(),calls:0,label:"Reactor",value:"750",duplicate:false,shade:0,
    read:async()=>sharp({create:{width:550,height:200,channels:3,
      background:{r:io.shade,g:40,b:50}}}).png().toBuffer(),
    ocr:async()=>{
      io.calls++;
      const word=(text,x,y)=>({text,bbox:{x,y,width:75,height:19}});
      return [word(io.label,22,55),word(io.value,110,55),...(io.duplicate?[word(io.label,22,120)]:[])];
    }};
  return io;
}
const arg={mode:"auto",language:"en-US",text:"Reactor"};
test("a word lookup cannot replace the first real layout measurement on identical pixels",async()=>{
  const io=game();
  const original=io.sharp;
  const rendered=await io.read();
  io.read=async()=>rendered;
  let processed=0;
  io.sharp=(...args)=>{processed++;return original(...args)};
  assert.equal((await memory(arg,io)).line,"Reactor 750");
  assert.equal(processed,0);
  const layout=await memory({mode:"layout",language:"en-US"},io);
  assert.equal(layout.cached,false);
  assert.ok(processed>0);
  assert.equal((await memory(arg,io)).via,"memory");
});
test("small coloured text can be separated from an equal-luminance panel and reuses a single fallback",async()=>{
  const io=game();
  const frame=await sharp(Buffer.from('<svg width="550" height="200"><rect width="550" height="200" fill="#556077"/><text x="50" y="115" font-size="32" fill="#dd1010">Reactor 750</text></svg>')).png().toBuffer();
  io.read=async()=>frame;
  const native=createRequire(new URL("../out-fast/server.mjs",import.meta.url))("./dist/index.js").default;
  io.ocr=async(png,lang)=>{
    io.calls++;
    // Simulate an OCR backend that drops the input until contrast is sufficient.
    const {channels}=await sharp(png).greyscale().png().toBuffer().then(p=>sharp(p).stats());
    if(channels[0].max-channels[0].min<165)return [];
    return JSON.parse(await native.win32LimitedOcr(png,lang)).words;
  };
  const r=await memory(arg,io);
  assert.equal(r.line,"Reactor 750");
  assert.equal(io.calls,3);
  assert.equal((await memory(arg,io)).via,"memory");
  assert.equal(io.calls,3);
});
test("text is exact, no secondary model, game and patch isolate short-lived evidence",async()=>{
  const io=game();
  const r=await memory(arg,io);
  assert.equal(r.via,"ocr");
  assert.equal(r.line,"Reactor 750");
  assert.ok(!r.review);
  assert.equal((await memory(arg,io)).via,"memory");
  assert.equal(io.calls,1);
  io.patch="bb";
  assert.equal((await memory(arg,io)).via,"ocr");
  io.scope="another.exe:session";
  await memory(arg,io);
  assert.equal(io.calls,3);
  io.shade=10;io.value="920";
  assert.equal((await memory(arg,io)).line,"Reactor 920");
  assert.equal((await memory({...arg,refresh:true},io)).via,"ocr");
  assert.equal(io.calls,5);
});
test("missing, partial, duplicated, and explicit detail need one current preview",async()=>{
  const io=game();
  for(const text of ["Fuel","React"]){
    const r=await memory({...arg,text},io);
    assert.deepEqual([r.via,r.reason,r.review.length],["vision","missing",1]);
    assert.ok(r.review[0].equals(await io.read()));
  }
  io.shade=20;io.duplicate=true;
  const r=await memory(arg,io);
  assert.equal(r.reason,"ambiguous");
  assert.equal(r.line,undefined);
  assert.equal((await memory({...arg,detail:true},io)).reason,"requested");
});

test("refits a different game's panel and rejects missing or conflicting landmarks",async()=>{
  const io=game();
  const args={mode:"auto",language:"en-US",landmarks:[{label:"Power"},{label:"Shield"},{label:"Hull"}]};
  let scale=1,dy=0;
  io.ocr=async()=>args.landmarks.map(({label},i)=>({text:label,bbox:{
    x:(i+1)*70*scale-22,y:40*scale-9+(i===2?dy:0),width:44,height:18}}));
  const r=await memory(args,io);
  assert.equal(r.state,"located");
  const landmarks=r.located.map(({label,seen})=>({label,ref:seen}));
  const track={...args,landmarks,areas:[{x:64,y:9,width:64,height:50}]};
  io.shade=10;scale=2;
  const shifted=await memory(track,io);
  assert.equal(shifted.scale,2);
  assert.deepEqual(shifted.areas,[{x:128,y:18,width:128,height:100}]);
  io.shade=20;dy=33;
  const mismatch=await memory(track,io);
  assert.equal(mismatch.reason,"unverified-landmarks");
  assert.equal(mismatch.areas,undefined);
  assert.equal((await memory({...args,landmarks:[{label:"Missing"}]},io)).via,"vision");
});

test("one enlarged OCR fallback repairs a clipped label and is reused only for identical pixels",async()=>{
  const io=game();
  io.ocr=async png=>{
    const zoom=(await sharp(png).metadata()).width/io.width;
    io.calls++;
    return [{text:zoom===1?"eactor":"Reactor",bbox:{x:10*zoom,y:20*zoom,width:80*zoom,height:22*zoom}}];
  };
  const first=await memory(arg,io);
  assert.deepEqual([first.line,first.retry,first.cached],["Reactor",true,false]);
  assert.equal((await memory(arg,io)).via,"memory");
  assert.equal(io.calls,2);
  io.shade=10;
  assert.equal((await memory(arg,io)).cached,false);
  assert.equal(io.calls,4);
});
