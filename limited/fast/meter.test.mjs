import { test } from "node:test";
import assert from "node:assert/strict";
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

test("unique responses, [start, end), ISO and epoch ms, per-response usage only", async () => {
  const lines = [row(-1,"outside"), row(0,"one"), row(1,"one"), row(999,"two",15,0,9), row(1000,"end")];
  const stats = await measure(lines, start, String(ms + 1000));
  assert.deepEqual(stats, { start: "2001-01-01T00:00:00.000Z", end: "2001-01-01T00:00:01.000Z",
    durationMs: 1000, calls: 2, input: 65, cached: 43, uncached: 22, output: 16 });
  assert.deepEqual(await measure(lines, ms, "2001-01-01T00:00:01+00:00"), stats);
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
  const dir=await mkdtemp(join(tmpdir(),"limited-meter-"));
  const path=join(dir,"meter.jsonl");
  t.after(async()=>{await unlink(path);await rmdir(dir)});
  const boundary=n=>JSON.stringify({type:"event_msg",timestamp:new Date(ms+n).toISOString(),payload:{type:"task_started"}});
  const filler=JSON.stringify({type:"response_item",payload:".".repeat(4200000)});
  await writeFile(path,[boundary(-200),row(-100,"prior"),boundary(0),filler,row(10,"before"),
    row(40,"first"),row(40,"first"),row(70,"second"),row(95,"outside"),'{"type":"token_usage_record",'].join("\n"));
  const stats=await currentUsage({path,end:ms+90});
  assert.deepEqual([stats.calls,stats.uncached,stats.cached,stats.output],[3,21,129,21]);
  const segment=await currentUsage({path,start:ms+12,end:ms+90});
  assert.deepEqual([segment.calls,segment.uncached,segment.durationMs],[2,14,78]);
});

test("reject ambiguous timing and incomplete or conflicting data", async () => {
  await assert.rejects(measure([], ms, ms), /interval/);
  await assert.rejects(measure([], "2001-01-01T00:00:00", ms+1000), /timestamp/);
  await assert.rejects(measure([row(0,"a"), row(1,"a",49)], ms, ms+2), /Conflicting/);
  for (const bad of [row(0,""), row(0,"a",0,1), row(0,"a",1,1,-1), row(0,"a",1,null)])
    await assert.rejects(measure([bad], ms, ms+1), /Invalid token/);
});
