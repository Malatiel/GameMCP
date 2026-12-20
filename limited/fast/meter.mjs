// Node 24. Count response records in [start, end). No message text is reported.
import { createReadStream } from "node:fs";
import { glob, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

function time(value) {
  const ms = /^\d+$/.test(value) ? Number(value)
    : /^\d{4}-\d\d-\d\dT.*(?:Z|[+-]\d\d:\d\d)$/.test(value) ? Date.parse(value) : NaN;
  if (!Number.isSafeInteger(ms) || ms < 0 || ms > 8.64e15) throw Error("Invalid timestamp");
  return ms;
}

async function threadLog() {
  const id = process.env.CODEX_THREAD_ID;
  if (!/^[\da-f-]{36}$/i.test(id)) throw Error("Missing thread ID");
  const cwd = join(process.env.CODEX_HOME || join(homedir(), ".codex"), "sessions");
  const matches = [];
  for await (const name of glob(`????/??/??/*${id}.jsonl`, { cwd })) matches.push(join(cwd, name));
  if (matches.length !== 1) throw Error("Expected one thread log");
  return matches[0];
}

export async function measure(lines, from, until) {
  const start = time(from), end = time(until);
  if (start >= end) throw Error("Invalid interval");
  const seen = new Map();
  let input = 0, cached = 0, output = 0;
  for await (const line of lines) {
    // Codex puts the record type before its payload. Skip screenshots and chat messages.
    if (!/"type"\s*:\s*"token_usage_record"/.test(line.slice(0, 256))) continue;
    const record = JSON.parse(line);
    if (record.type !== "token_usage_record") continue;
    const ts = time(record.timestamp);
    if (ts < start || ts >= end) continue;
    const { response_id: id, usage } = record.payload;
    const { input_tokens: i, cached_input_tokens: c, output_tokens: o } = usage;
    if (typeof id !== "string" || !id || ![i,c,o].every(n => Number.isSafeInteger(n) && n >= 0) || c > i)
      throw Error("Invalid token usage record");
    const signature = [i,c,o].join(",");
    if (seen.has(id)) {
      if (seen.get(id) !== signature) throw Error("Conflicting usage for one response");
      continue;
    }
    seen.set(id, signature);
    input += i;
    cached += c;
    output += o;
  }
  return { start: new Date(start).toISOString(), end: new Date(end).toISOString(),
    durationMs: end - start, calls: seen.size, input, cached, uncached: input - cached, output };
}

// Called only by the local client. The game server never reads a Codex log.
// Ignore partial records, tool contents, and messages. Expand the tail if
// needed to reach the start of the active turn or an explicit benchmark.
export async function currentUsage({start,end=Date.now(),path}={}) {
  path??=await threadLog();
  const until=time(end);
  const size=(await stat(path)).size;
  for(let bytes=4<<20;;bytes*=2){
    const offset=Math.max(0,size-bytes);
    if(!size)throw Error("Empty usage log");
    const stream=createReadStream(path,{start:offset,end:size-1,highWaterMark:1<<20});
    const lines=createInterface({input:stream,crlfDelay:Infinity});
    let from=start==null?null:time(start),first=null,skip=!!offset;
    const usage=[];
    try {
      for await(const line of lines){
        if(skip){skip=false;continue}
        const head=line.slice(0,320);
        const token=/"type"\s*:\s*"token_usage_record"/.test(head);
        if(!token&&!(/"type"\s*:\s*"event_msg"/.test(head)&&head.includes('"task_started"'))) continue;
        if(!line.endsWith("}"))continue;
        const r=JSON.parse(line);
        const ts=time(r.timestamp);
        if(ts>=until)continue;
        first??=ts;
        if(r.type==="event_msg"&&r.payload?.type==="task_started"&&start==null)from=ts;
        if(r.type==="token_usage_record")usage.push(line);
      }
    } finally {lines.close();stream.destroy()}
    if(from!=null&&(!offset||first!=null&&first<=from))return measure(usage,from,until);
    if(!offset)throw Error("No task boundary");
  }
}

if (import.meta.main) {
  try {
    const str = { type: "string" };
    const { values } = parseArgs({ options: { start: str, end: str, log: str, current:{type:"boolean"} } });
    const path = values.log ?? await threadLog();
    if(values.current){
      console.log(JSON.stringify(await currentUsage({start:values.start,end:values.end,path})));
    }else{
      const lines = createInterface({ input: createReadStream(path, { highWaterMark: 1 << 20 }), crlfDelay: Infinity });
      try { console.log(JSON.stringify(await measure(lines, values.start, values.end))); }
      finally { lines.close(); }
    }
  } catch {
    // Errors from JSON.parse and file opens can contain private text and paths.
    console.error("Check the session log and usage records. Usage: node meter.mjs [--current] [--start ISO|epochMs --end ISO|epochMs] [--log path]");
    process.exitCode = 1;
  }
}
