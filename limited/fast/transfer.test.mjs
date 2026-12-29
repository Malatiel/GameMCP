import test from "node:test";
import assert from "node:assert/strict";
import {existsSync} from "node:fs";
import {createRequire} from "node:module";
import {occupied as isOccupied,stable,transferEvidence} from "./transfer.mjs";

const root=["out-fast","out-fields-v2","out-fields"].map(dir=>new URL("../"+dir+"/server.mjs",import.meta.url))
  .find(path=>existsSync(new URL("node_modules/sharp/package.json",path)));
const sharp=root&&createRequire(root)("sharp");
const run=(name,fn)=>test(name,{skip:!sharp},fn);
const blank=[7,8,7],occupied=[6,8,36],ink=[235,230,212];
function png(width,height,background,rects=[]) {
  if(!sharp)return;
  const raw={width,height,channels:3};
  const pixels=Buffer.alloc(width*height*3,Buffer.from(background));
  for(const [x,y,w,h,colour] of rects)
    for(let row=y;row<y+h;row++)
      pixels.fill(Buffer.from(colour),3*(row*width+x),3*(row*width+x+w));
  return sharp(pixels,{raw}).png().toBuffer();
}

const empty=await png(52,52,blank);
const sourceBefore=await png(52,52,occupied,[[12,14,24,24,ink]]);
const sourceAfter=await png(52,52,[9,8,10]);
const grid=(...rects)=>png(832,825,blank,rects);
// A seven-segment 5 becomes a 6 with just one additional stroke.
const stack=[[365,219,52,52,occupied],[378,228,7,1,ink],[378,229,1,4,ink],
  [378,233,7,1,ink],[384,234,1,4,ink],[378,238,7,1,ink]];
const destinationBefore=await grid(...stack);
const destinationAfter=await grid(...stack,[378,234,1,4,ink]);
const check=override=>transferEvidence({sourceBefore,sourceAfter,destinationBefore,destinationAfter,empty,...override},{sharp});
const success={ok:true,sourceChanged:true,sourceEmpty:true,destinationChanged:true};

run("source preflight applies the same occupancy threshold as transfer evidence",async()=>{
  const reference=await png(100,10,blank);
  for(const [w,expected] of [[9,false],[10,true]]) {
    const source=await png(100,10,blank,[[0,0,w,10,[23,8,7]]]);
    assert.equal(await isOccupied({source,empty:reference},{sharp}),expected);
    assert.equal((await check({sourceBefore:source,sourceAfter:reference,empty:reference})).ok,expected);
  }
  assert.equal(await isOccupied({source:sourceBefore,empty},{sharp}),true);
  assert.equal(await isOccupied({source:sourceAfter,empty},{sharp}),false);
  assert.equal(await isOccupied({source:sourceBefore,empty:reference},{sharp}),false);
  assert.equal(await isOccupied({source:Buffer.from("broken"),empty},{sharp}),false);
});

run("panel guard accepts minor noise and rejects a different tab, resolution or bad capture",async()=>{
  const tab=[0,0,50,2,ink];
  const before=await png(100,10,blank,[tab]);
  const unchanged=after=>stable({before,after},{sharp});
  assert.equal(await unchanged(before),true);
  assert.equal(await unchanged(await png(100,10,[9,8,10],[tab,[60,7,3,1,[23,8,7]]])),true);
  assert.equal(await unchanged(await png(100,10,blank,[tab,[60,7,4,1,[23,8,7]]])),false);
  assert.equal(await unchanged(await png(100,10,blank,[[50,0,50,2,ink]])),false);
  assert.equal(await unchanged(await png(100,11,blank,[tab])),false);
  assert.equal(await unchanged(Buffer.from("broken")),false);
});

run("accepts a stack count change and a newly occupied cell without returning pixels",async()=>{
  assert.deepEqual(await check(),success);
  assert.deepEqual(await check({destinationAfter:await grid(...stack,[780,773,52,52,occupied],[810,801,12,12,ink])}),success);
});

run("requires a visibly occupied source to become empty",async()=>{
  assert.deepEqual(await check({sourceBefore:empty}),{...success,ok:false,sourceChanged:false,reason:"source_not_occupied"});
  assert.deepEqual(await check({sourceAfter:sourceBefore}),{...success,ok:false,sourceChanged:false,sourceEmpty:false,reason:"source_unchanged"});
  assert.deepEqual(await check({sourceAfter:await png(52,52,[42,7,8])}),{...success,ok:false,sourceEmpty:false,reason:"source_not_empty"});
  assert.equal((await check({sourceAfter:await png(52,52,[19,8,7])})).sourceEmpty,false);
});

run("optional residuals describe the exact threshold without changing it",async()=>{
  const common={empty:await png(100,10,blank),sourceBefore:await png(100,10,occupied),diagnostics:true};
  for(const [w,ok] of [[20,true],[21,false]]){
    const result=await check({...common,sourceAfter:await png(100,10,blank,[[0,0,w,1,[23,8,7]]])});
    assert.equal(result.ok,ok);
    assert.deepEqual(result.diagnostics,{diffPpm:w*1000,meanMilli:w*16});
  }
  for(const [level,ok] of [[7,true],[8,false]]){
    const result=await check({...common,sourceAfter:await png(100,10,[7+level,8,7])});
    assert.equal(result.ok,ok);
    assert.deepEqual(result.diagnostics,{diffPpm:0,meanMilli:level*1000});
  }
  assert.deepEqual(await check({diagnostics:false}),success);
});

run("rejects unchanged destination, small brightness drift and scattered noise",async()=>{
  const noise=Array.from({length:60},(_,i)=>[i*13,i*7,1,1,ink]);
  for(const after of [destinationBefore,await png(832,825,[11,12,12],stack),await grid(...stack,...noise)])
    assert.deepEqual(await check({destinationAfter:after}),{...success,ok:false,destinationChanged:false,reason:"destination_unconfirmed"});
});

run("rejects a panel transition or resized crops and fails closed on bad captures",async()=>{
  assert.deepEqual(await check({destinationAfter:await png(832,825,ink)}),{...success,ok:false,destinationChanged:false,reason:"destination_transition"});
  for(const [field,image,reason] of [
    ["destinationAfter",await png(825,832,blank),"destination_size_mismatch"],
    ["empty",await png(52,51,blank),"source_size_mismatch"],
    ["sourceBefore",Buffer.from("broken"),"invalid_image"],
    ["destinationBefore",undefined,"invalid_image"]
  ]) {
    assert.deepEqual(await check({[field]:image}),{ok:false,sourceChanged:false,sourceEmpty:false,destinationChanged:false,reason});
  }
});
