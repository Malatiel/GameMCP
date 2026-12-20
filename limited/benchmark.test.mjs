import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,unlink,rmdir} from "node:fs/promises";
import {existsSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {snapshot,encodeMark,decodeMark,hostLoad,score,live} from "./benchmark.mjs";
import {archived,summary,history,reference} from "./benchmark-replay.mjs";

const synthetic={...snapshot(),busy:100,idle:200,at:1,cores:4,ram:1048576};
const mark=at=>encodeMark({...synthetic,at,busy:100+2*at,idle:200+3*at});
const range=(start,end)=>mark(start)+","+mark(end);

test("host counters use deltas, GPU samples stay separate, bad marks fail",()=>{
  const end={...synthetic,at:2,busy:130,idle:270,ram:3145728,gpu:[[0,53,1024]]};
  assert.deepEqual(hostLoad(synthetic,decodeMark(encodeMark(end))),{
    cpuPct:30,ramUsedMiB:[1,3],gpuSamples:[null,[[0,53,1024]]]
  });
  assert.equal(hostLoad(synthetic,{...synthetic,at:2}).cpuPct,null);
  assert.throws(()=>hostLoad(end,synthetic));
  assert.throws(()=>hostLoad(synthetic,{...end,cores:8}));
  assert.throws(()=>hostLoad(synthetic,{...end,busy:90}));
  for(const record of [{thread:"foreign"},{at:Date.now()+10000},{gpu:[[0,103,10]]}])
    assert.throws(()=>decodeMark(encodeMark({...end,...record})));
});

test("accuracy needs an independent reference, unresolved reviews do not count as correct",()=>{
  assert.equal(score(),null);
  assert.equal(score("1,2.50,-3","1,2.5,-3").correct,true);
  assert.equal(score("1,2","1,2,3").correct,false);
  assert.equal(score("1,2","review").correct,false);
  assert.throws(()=>score("1,2",undefined));
  assert.throws(()=>score("1,,2","1,0,2"));
  assert.throws(()=>score("1","NaN"));
});

const token=(ms,id)=>JSON.stringify({type:"token_usage_record",timestamp:new Date(ms).toISOString(),
  payload:{response_id:id,usage:{input_tokens:30,cached_input_tokens:27,output_tokens:5}}});
async function fixture(t){
  const folder=await mkdtemp(join(tmpdir(),"game-benchmark-")),log=join(folder,"usage.jsonl");
  await writeFile(log,[token(9,"before"),token(10,"x"),token(11,"x"),token(20,"gap"),
    token(30,"y"),token(31,"z"),token(40,"after")].join("\n"));
  t.after(async()=>{await unlink(log);await rmdir(folder)});
  return {live:range(10,20),other:range(30,40),log};
}

test("live pairs count same-thread recorded responses once and retain failed cases",async t=>{
  const options=await fixture(t);
  const r=await live({...options,expected:"42,43",answer:"review",second:"42,43"});
  assert.equal(r.bothVerified,false);
  assert.equal(r.a.accuracy.correct,false);
  assert.equal(r.b.accuracy.correct,true);
  assert.deepEqual([r.a.durationMs,r.a.host.cpuPct,r.a.llmCalls,r.b.llmCalls],[10,40,1,2]);
  assert.deepEqual([r.b.total,r.b.cached,r.b.uncached,r.b.output,r.b.net,r.bMinusA.net],[70,54,6,10,16,8]);
  const single=await live({...options,other:undefined});
  assert.deepEqual([single.a.total,single.a.accuracy,single.a.net],[35,null,8]);
  await assert.rejects(live({...options,other:range(15,35)}),/Overlapping/);
  await assert.rejects(live({...options,live:range(10,11),other:range(11,20)}),/Duplicate/);
});

test("historical rows validate counters and never attribute speed to incorrect choices",()=>{
  const row={start:new Date(1).toISOString(),end:new Date(11).toISOString(),ms:10,calls:1,input:30,
    output:5,cached:27,total:35,net:8,answer:"[2]"};
  const observations=archived([row,{...row,ms:20,end:new Date(21).toISOString(),answer:"[3]"}],[2]);
  assert.equal(summary(observations).medians.durationMs,15);
  assert.equal(summary(observations).medianCorrectMs,10);
  assert.equal(summary(observations.slice(1)).medianCorrectMs,null);
  assert.equal(summary(observations).medians.processCpuMs,null);
  assert.throws(()=>archived([{...row,total:34}],[2]));
  assert.throws(()=>archived([{...row,usage:[]}],[2]));
});

test("market replay requires a locally supplied reference and a capture fingerprint",()=>{
  const example={listingResult:[2,1000,1100,10],listingRow:1,fixtureSha256:"a".repeat(64)};
  assert.deepEqual(reference({...example,build:{}}),example);
  for(const invalid of [{listingRow:0},{listingRow:4},{listingResult:[]},{listingResult:[1,2,null,4]},
    {listingResult:[1.5,2,3,4]},{fixtureSha256:undefined},{fixtureSha256:"0".repeat(63)}])
    assert.throws(()=>reference({...example,...invalid}),/Invalid private market reference/);
});

test("archive reproduces the six-ring comparison, keeping view_image separate",{
  skip:!["ab-live/results","paired-flow6/usage","paired-flow6/replay"].every(name=>existsSync(new URL("./.work/"+name+".json",import.meta.url)))
},async()=>{
  const {historicalLiveSixRings:r,historicalCropThreeRings:crop}=await history();
  assert.deepEqual([r.all.computerUse.correct,r.all.previousMCP.correct],[5,0]);
  assert.equal(r.noHarnessErrors.previousMCP.medianCorrectMs,null);
  assert.deepEqual([r.noHarnessErrors.computerUse.medians.net,r.noHarnessErrors.previousMCP.medians.net],[9648,896]);
  assert.equal(crop.viewImage.runs,1);
  assert.equal(crop.updated.medians.llmCalls,2);
});
