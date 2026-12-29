import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { measure, currentUsage } from "./meter.mjs";
import {mkdtemp,writeFile,unlink,rmdir} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";

const start = "2001-01-01T00:00:00Z", ms = Date.parse(start);
const row = (dt, id, i = 50, c = 43, o = 7) => JSON.stringify({
  timestamp: new Date(ms + dt).toISOString(), ordinal: 1, type: "token_usage_record",
  payload: { response_id: id, usage: { input_tokens: i, cached_input_tokens: c, output_tokens: o },
    turn_token_usage: { input_tokens: 98765 } }
});
const compacted=dt=>JSON.stringify({timestamp:ms+dt,type:"compacted",
  payload:{message:"private summary",replacement_history:[JSON.parse(row(dt,"nested"))]}});
const boundary=n=>JSON.stringify({type:"event_msg",timestamp:new Date(ms+n).toISOString(),
  payload:{turn_id:n,type:"task_started"}});

async function logFixture(t,content) {
  const dir=await mkdtemp(join(tmpdir(),"limited-meter-"));
  const path=join(dir,"meter.jsonl");
  t.after(async()=>{await unlink(path);await rmdir(dir)});
  await writeFile(path,content);
  return path;
}

test("unique responses, [start, end), ISO and epoch ms, per-response usage only", async () => {
  const lines = [row(-1,"outside"), row(0,"one"), row(1,"one"), row(999,"two",15,0,9), row(1000,"end")];
  const stats = await measure(lines, start, String(ms + 1000));
  assert.deepEqual(stats, { start: "2001-01-01T00:00:00.000Z", end: "2001-01-01T00:00:01.000Z",
    durationMs: 1000, calls: 2, input: 65, cached: 43, uncached: 22, output: 16, compactions:0 });
  assert.deepEqual(await measure(lines, ms, "2001-01-01T00:00:01+00:00"), stats);
});

test("count only top-level compaction markers inside the interval, without altering recorded tokens",async()=>{
  const lines=[compacted(-1),compacted(0),row(1,"a"),compacted(2),row(3,"a"),row(4,"b",900,0,5),
    JSON.stringify({timestamp:ms+5,type:"response_item",payload:JSON.parse(compacted(5))}),
    JSON.stringify({timestamp:ms+6,type:"event_msg",payload:{type:"context_compacted"}}),compacted(7)];
  const stats=await measure(lines,ms,ms+7);
  assert.deepEqual([stats.compactions,stats.calls,stats.input,stats.cached,stats.uncached,stats.output],
    [2,2,950,43,907,12]);
  assert.doesNotMatch(JSON.stringify(stats),/private|nested/);
});

test("large compacted payloads are skipped and truncated markers do not count",async()=>{
  const marker=JSON.stringify({timestamp:ms,type:"compacted",payload:{message:"private".repeat(10000)}});
  const stats=await measure([marker],ms,ms+1);
  assert.equal(stats.compactions,1);
  assert.equal(stats.calls,0);
  for(const partial of [marker.slice(0,100),marker.slice(0,-1)])
    await assert.rejects(measure([partial],ms,ms+1),/^Error: Invalid usage record$/);
});

test("invalid CLI intervals and missing logs never expose the path in stream errors",()=>{
  const path=join(tmpdir(),"synthetic-private-log","missing.jsonl");
  for(const args of [[],["--start","10","--end","10"],["--start","10","--end","11"]]){
    const result=spawnSync(process.execPath,[join(import.meta.dirname,"meter.mjs"),"--log",path,...args],
      {encoding:"utf8",windowsHide:true});
    assert.equal(result.status,1);
    assert.equal(result.stdout,"");
    assert.match(result.stderr,/Check the session log/);
    assert.doesNotMatch(result.stderr,/synthetic-private-log|Unhandled/);
  }
});

test("unrelated log events and nested record names have no effect", async () => {
  async function* lines() {
    yield JSON.stringify({ type: "event_msg", payload: JSON.parse(row(0, "nested")) });
    yield JSON.stringify({ type: "response_item", payload: { text: row(0,"example") } });
  }
  const stats = await measure(lines(), ms, ms+1);
  assert.equal(stats.calls, 0);
  assert.equal(stats.uncached, 0);
});

test("client telemetry uses the last task boundary, or the specified search interval",async t=>{
  const filler=JSON.stringify({type:"response_item",payload:".".repeat(4200000)});
  const path=await logFixture(t,[boundary(-200),row(-100,"prior"),compacted(-50),boundary(0),filler,row(10,"before"),
    compacted(11),row(40,"first"),row(40,"first"),
    JSON.stringify({timestamp:ms+50,type:"event_msg",payload:{type:"other",nested:{type:"task_started"}}}),
    row(70,"second"),compacted(90),row(95,"outside"),compacted(88).slice(0,-1)].join("\n"));
  const stats=await currentUsage({path,end:ms+90});
  assert.deepEqual([stats.calls,stats.uncached,stats.cached,stats.output],[3,21,129,21]);
  const segment=await currentUsage({path,start:ms+12,end:ms+90});
  assert.deepEqual([segment.calls,segment.uncached,segment.durationMs],[2,14,78]);
  assert.deepEqual([stats.compactions,segment.compactions],[1,0]);
});

test("the turn start and usage can precede a compaction larger than the old 128 MiB tail",async t=>{
  async function* lines(){
    yield [boundary(-10),row(-1,"outside"),boundary(0),row(0,"first"),
      `{"timestamp":${ms+1},"type":"compacted","payload":{"message":"`].join("\r\n");
    const block=Buffer.alloc(1<<20,46);
    for(let i=0;i<129;i++)yield block;
    yield ['"}}',row(1,"first"),row(2,"second"),boundary(3),row(3,"outside")].join("\r\n");
  }
  const path=await logFixture(t,lines());
  const stats=await currentUsage({path,start:ms,end:ms+3});
  assert.deepEqual([stats.calls,stats.uncached,stats.compactions],[2,14,1]);
  assert.deepEqual(await currentUsage({path,end:ms+3}),stats);
});

test("split UTF-8 usage rows, partial last lines, duplicate IDs and missing boundaries",async t=>{
  const first=row(0,"ответ");
  const header='{"type":"response_item","payload":"';
  const pad=(1<<20)-Buffer.byteLength(first.slice(first.indexOf("ответ")))-header.length-4;
  const path=await logFixture(t,[first,header+".".repeat(pad)+'"}',first.slice(0,1)].join("\n"));
  assert.equal((await currentUsage({path,start:ms,end:ms+1})).calls,1);
  await assert.rejects(currentUsage({path,end:ms+1}),/No task boundary/);
  await writeFile(path,[first,row(1,"ответ",65)].join("\n"));
  await assert.rejects(currentUsage({path,start:ms,end:ms+2}),/Conflicting/);
});

test("late records from a prior task do not affect the current interval",async t=>{
  const lines=[boundary(-10),row(-7,"old"),boundary(0),row(0,"first"),compacted(0),
    row(-1,"late"),row(-1,"first"),compacted(-1),row(1,"last"),row(2,"outside")];
  const path=await logFixture(t,lines.join("\n"));
  const stats=await measure(lines,ms,ms+2);
  assert.deepEqual(await currentUsage({path,end:ms+2}),stats);
  assert.deepEqual(await currentUsage({path,start:ms,end:ms+2}),stats);
});

test("large events mentioning a task type are not task boundaries or usage records",async t=>{
  const message=JSON.stringify({type:"event_msg",timestamp:ms,payload:{type:"user_message",
    message:"task_started",images:[".".repeat(300000)]}});
  const path=await logFixture(t,[boundary(0),row(0,"a"),message].join("\n"));
  assert.equal((await currentUsage({path,end:ms+1})).calls,1);
});

test("reject ambiguous timing and incomplete or conflicting data", async () => {
  await assert.rejects(measure([], ms, ms), /interval/);
  await assert.rejects(measure([], "2001-01-01T00:00:00", ms+1000), /timestamp/);
  await assert.rejects(measure([row(0,"a"), row(1,"a",49)], ms, ms+2), /Conflicting/);
  for (const bad of [row(0,""), row(0,"a",0,1), row(0,"a",1,1,-1), row(0,"a",1,null)])
    await assert.rejects(measure([bad], ms, ms+1), /Invalid token/);
  await assert.rejects(measure([row(0,"a",Number.MAX_SAFE_INTEGER,1,1)],ms,ms+1),/Invalid token/);
});
