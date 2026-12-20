import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {syntheticListings} from "../fixtures/synthetic-listings.mjs";
import {readCards} from "./cards.mjs";
import {cardPreview,retryCard} from "./card-retry.mjs";

const server=new URL("../out-fast/server.mjs",import.meta.url);
const windows=process.platform==="win32"&&existsSync(server);

// Simulate an OCR omission at both scales. The remaining words, coordinates,
// cropping, reprojection and price checks use the real implementation.
function omitLine(words,y,scale){
  return words.filter(({bbox:b})=>Math.abs((b.y+b.height/2)/scale-y)>11);
}

test("isolating the listing recovers a cast roll missed on the full page",{skip:!windows},async()=>{
  const require=createRequire(server);
  const sharp=require("sharp");
  const {win32LimitedOcr}=require("./desktop-touch-engine.win32-x64-msvc.node");
  const ocr=async png=>JSON.parse(await win32LimitedOcr(png,"ru-RU")).words;
  const png=await syntheticListings(sharp);
  const missSecondRoll=async page=>{
    const {width}=await sharp(page).metadata();
    return omitLine(await ocr(page),650,width/1160);
  };
  const [first,ring]=await readCards(png,{sharp,ocr:missSecondRoll},{extended:true});
  assert.deepEqual([ring.cast,ring.light,ring.ex,ring.gold],[6,25,4,2200]);
  const fresh=await retryCard(png,ring,{sharp,ocr});
  assert.deepEqual([fresh.cast,fresh.light,fresh.ex,fresh.gold,fresh.issues],[18,25,4,2200,[]]);
  assert.deepEqual([fresh.id,fresh.top,fresh.bottom,fresh.sellerKey],[ring.id,ring.top,ring.bottom,ring.sellerKey]);
  assert.equal(ring.cast,6);
  assert.equal(await retryCard(png,{...ring,id:first.id},{sharp,ocr}),null);
  assert.equal(await retryCard(png,{...ring,sellerKey:"other"},{sharp,ocr}),null);
  const conflict=await retryCard(png,{...ring,ex:2,gold:1100},{sharp,ocr});
  assert.deepEqual([conflict.ex,conflict.gold],[4,2200]);
  assert.ok(conflict.issues.includes("ex")&&conflict.issues.includes("gold"));
  assert.equal(await retryCard(png,{...ring,top:first.top},{sharp,ocr}),null);
});

test("the optional contrast pass recovers a roll lost in a native crop",{skip:!windows},async()=>{
  const require=createRequire(server);
  const sharp=require("sharp");
  const {win32LimitedOcr}=require("./desktop-touch-engine.win32-x64-msvc.node");
  const ocr=async png=>JSON.parse(await win32LimitedOcr(png,"ru-RU")).words;
  const png=await syntheticListings(sharp);
  const [ring]=await readCards(png,{sharp,ocr},{extended:true});
  // The missing text is readable only on the contrast-adjusted native
  // image. Always omit the same line on the larger OCR pass.
  const noisyOcr=async crop=>{
    const words=await ocr(crop);
    const {width}=await sharp(crop).metadata();
    const [r,g,b]=await sharp(crop).extract({left:0,top:0,width:1,height:1}).raw().toBuffer();
    if(width===1160&&r===g&&g===b&&r>0)return words;
    return omitLine(words,250-ring.top,width/1160);
  };
  const native=await retryCard(png,ring,{sharp,ocr:noisyOcr});
  const enhanced=await retryCard(png,ring,{sharp,ocr:noisyOcr,contrast:true});
  assert.deepEqual([ring.cast,native.cast,enhanced.cast],[16,5,16]);
  assert.deepEqual([enhanced.id,enhanced.sellerKey,enhanced.light,enhanced.ex,enhanced.gold,enhanced.issues],
    [ring.id,ring.sellerKey,20,2,1100,[]]);
});

test("the model sees exactly one listing and none of the seller column",{skip:!existsSync(server)},async()=>{
  const sharp=createRequire(server)("sharp");
  const png=await syntheticListings(sharp);
  const clip=await cardPreview(png,{top:412,bottom:768},{sharp});
  const {data,info}=await sharp(clip).raw().toBuffer({resolveWithObject:true});
  assert.deepEqual([info.width,info.height],[805,356]);
  const page=await sharp(png).raw().toBuffer();
  for(let y=0;y<356;y++){
    const from=(412+y)*1160*info.channels;
    const size=805*info.channels;
    assert.ok(data.subarray(y*size,(y+1)*size).equals(page.subarray(from,from+size)));
  }
  await assert.rejects(cardPreview(clip,{top:0,bottom:200},{sharp}),RangeError);
});

test("invalid boundaries and cancellation prevent recognition",async()=>{
  const png=Buffer.alloc(0);
  for(const [top,bottom] of [[-1,300],[90.5,300],[200,200],[230,110],[1200,1291],[0,1290]]){
    await assert.rejects(cardPreview(png,{top,bottom},{}),RangeError);
  }
  const check=()=>{throw Error("cancelled")};
  await assert.rejects(retryCard(png,{top:110,bottom:385},{check}),/cancelled/);
});
