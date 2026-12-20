// Test-only bundling target. Staged outside out/ and run only in the AppContainer.
import sharp from "sharp";
import {createRequire} from "node:module";
import {runOcr, clusterOcrWords, ocrWordsToLines} from "./dist/engine/ocr-bridge.js";
import {nativeWin32} from "./dist/engine/native-engine.js";
import {readFileSync} from "node:fs";
import assert from "node:assert/strict";
const engine=createRequire(import.meta.url)("../../desktop-touch-engine.win32-x64-msvc.node");
const exports=Object.keys(engine).filter(k=>typeof engine[k]==="function");
assert.equal(typeof nativeWin32?.win32WgcCaptureWindow,"function");
assert.equal(typeof engine.win32LimitedTap,"function");
assert.equal(typeof engine.win32LimitedOcr,"function");
assert.ok(!exports.some(k=>/uia|clipboard|excel|shell|flash|console|hook|l1|vision|captureScreenRegion/i.test(k)));
assert.equal(engine.win32LimitedTap(0n,0,'i',0,0),false);
assert.equal(engine.win32LimitedTap(0n,0,'mouse-left',0,0),false);
process.stderr.write("Components check: "+exports.length+" native exports\n");
const input=JSON.parse(readFileSync(0,'utf8'));
const bytes=Buffer.from(input.png,'base64');
const {width,height}=await sharp(bytes).metadata();
assert.deepEqual([width,height],[560,128]);
const cropped=await sharp(bytes).extract({left:10,top:10,width:400,height:100}).png().toBuffer();
const real=clusterOcrWords(input.words);
assert.match(real.map(w=>w.text).join(' '),/ИСКРА\s*1277/);
assert.ok(real[0].clickAt.x>0);
console.log(JSON.stringify({exports,labels:real}));
try {
 const res=await runOcr(cropped.toString('base64'),'ru-RU');
 const text=ocrWordsToLines(res.words);
 assert.match(text,/ИСКРА\s*1277/);
 console.log(JSON.stringify({inProcessOCR:text}));
} catch(e) {console.error("OCR subprocess: "+e.message);process.exitCode=2}
