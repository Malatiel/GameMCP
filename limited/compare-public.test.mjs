import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,rmdir,unlink,writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createRequire} from "node:module";
import {comparePublic,localFrames,readLine} from "./compare-public.mjs";

test("the reference evaluator distinguishes ambiguity from a partial or missing label",()=>{
  assert.equal(readLine("Fueling 400\nFuel  123","fuel"),"Fuel 123");
  assert.equal(readLine("Fueling 400","fuel"),undefined);
  assert.equal(readLine("Fuel 250\nFuel 500","Fuel"),null);
  assert.equal(readLine("Fuel Fuel","fuel"),null);
  assert.equal(readLine("Золото 205\nСеребро 125","золото"),"Золото 205");
  assert.throws(()=>readLine("Fuel 100","   "),/query/);
});

test("in-memory scenarios invoke real Windows OCR, including changes, exact repeats and ambiguous reads",async()=>{
  const result=await comparePublic({runs:1});
  assert.deepEqual(result.errors,[]);
  assert.equal(result.all.samples,12);
  assert.equal(result.warmupSamples,12);
  assert.equal(result.all.gameMcp.correct,12);
  assert.equal(result.all.upstream.correct,12);
  assert.equal(result.all.upstream.ocrCalls,12);
  assert.equal(result.byKind.repeat.gameMcp.ocrCalls,0);
  assert.ok(result.byKind.changed.gameMcp.ocrCalls>=3);
  assert.equal(result.byKind.first.gameMcp.imageBytes,0);
  assert.equal(result.byKind.duplicate.gameMcp.imageBytes,result.byKind.duplicate.pngBytes);
  assert.ok(result.all.gameMcp.payloadBytes>result.all.gameMcp.imageBytes);
  await assert.rejects(comparePublic({runs:0}),/runs/);
});

test("local manifest rejects escaping paths and reports failures without printing text",async t=>{
  const dir=await mkdtemp(join(tmpdir(),"game-compare-"));
  const file=join(dir,"crop.jpg"),manifest=join(dir,"case.json");
  t.after(async()=>{
    for(const name of [file,manifest])await unlink(name).catch(e=>{if(e.code!=="ENOENT") throw e});
    await rmdir(dir);
  });
  const scene={query:"Fuel",expected:"Fuel 405",image:"../crop.jpg"};
  await writeFile(manifest,JSON.stringify([scene]));
  await assert.rejects(localFrames(manifest),/Invalid crop/);
  const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
  await sharp({create:{width:260,height:96,channels:3,background:"#242424"}}).jpeg().toFile(file);
  await writeFile(manifest,JSON.stringify([{...scene,image:"crop.jpg"}]));
  const report=await comparePublic({runs:1,manifest});
  assert.equal(report.valid,false);
  assert.equal(report.all.samples,2);
  assert.equal(report.all.gameMcp.correct,0);
  assert.equal(report.all.upstream.correct,0);
  assert.doesNotMatch(JSON.stringify(report),/Fuel|crop\.jpg|case\.json/);
});
