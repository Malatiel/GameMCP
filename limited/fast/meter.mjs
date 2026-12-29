// Node 24. Count response records in [start, end). No message text is reported.
import { createReadStream } from "node:fs";
import { glob, open } from "node:fs/promises";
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

// Rollout records put their type before the payload. A compacted payload can
// contain an entire private conversation, including nested usage records.
function readRecord(line, live) {
  const head = line.slice(0, 512);
  const type = /"type"\s*:\s*"([^"]+)"/.exec(head)?.[1];
  if (type === "compacted") {
    const payload = /"payload"\s*:\s*/.exec(head);
    // The rollout ends with the payload. Check both closing braces before
    // dropping an object payload, even when the writer is between braces.
    const trimmed = line.trimEnd();
    const object = payload && line[payload.index + payload[0].length] === "{";
    if (!trimmed.endsWith("}") || object && !trimmed.slice(0,-1).trimEnd().endsWith("}")) {
      if (live) return;
      throw Error("Invalid usage record");
    }
    if (payload) line = head.slice(0, payload.index) + '"payload":null}';
  } else if (type !== "token_usage_record" &&
      !(type === "event_msg" && /"type"\s*:\s*"task_started"/.test(head))) return;
  if (line.length > 65536) throw Error("Oversized usage record");
  let record;
  try { record = JSON.parse(line); }
  catch { throw Error("Invalid usage record"); }
  if (record.type === type && (type !== "event_msg" || record.payload?.type === "task_started")) return record;
}

async function scan(lines, start, end, reverse = false) {
  if (start != null && start >= end) throw Error("Invalid interval");
  const seen = new Map(), markers = [];
  let from = start;
  for await (const line of lines) {
    if (reverse && !line.trimEnd().endsWith("}")) continue;
    const record = readRecord(line,reverse);
    if (!record) continue;
    const ts = time(record.timestamp);
    if (ts >= end) continue;
    if (record.type === "event_msg") {
      // Rollouts append task starts in order. Never stop at an older token
      // record alone, as responses can be logged out of timestamp order.
      if (from == null) { from = ts; break; }
      if (reverse && ts < from) break;
      continue;
    }
    if (from != null && ts < from) continue;
    // Count markers only. No token cost can be attributed to a marker alone.
    if (record.type === "compacted") {
      if (markers.length >= 65536) throw Error("Too many compaction markers");
      markers.push(ts);
      continue;
    }
    const { response_id: id, usage } = record.payload ?? {};
    const { input_tokens: i, cached_input_tokens: c, output_tokens: o } = usage ?? {};
    if (typeof id !== "string" || !id || id.length > 512 ||
        ![i,c,o].every(n => Number.isSafeInteger(n) && n >= 0) || c > i)
      throw Error("Invalid token usage record");
    const prior = seen.get(id);
    if (prior) {
      if (prior.i !== i || prior.c !== c || prior.o !== o) throw Error("Conflicting usage for one response");
      prior.ts = Math.max(prior.ts,ts);
      continue;
    }
    if (seen.size >= 65536) throw Error("Too many usage records");
    seen.set(id, {ts,i,c,o});
  }
  if (from == null) throw Error("No task boundary");
  // With an implicit start, a late row from a previous task may already
  // have been encountered. Apply the same time bounds in either direction.
  let calls = 0, input = 0, cached = 0, output = 0, compactions = 0;
  for (const ts of markers) if (ts >= from) compactions++;
  for (const {ts,i,c,o} of seen.values()) {
    if (ts < from) continue;
    calls++;
    input += i;
    cached += c;
    output += o;
    if (!Number.isSafeInteger(input + output)) throw Error("Invalid token totals");
  }
  return { start: new Date(from).toISOString(), end: new Date(end).toISOString(),
    durationMs: end - from, calls, input, cached, uncached: input - cached, output, compactions };
}

export async function measure(lines, from, until) {
  return scan(lines, time(from), time(until));
}

// Open lazily so an invalid interval cannot leave an unhandled stream error
// containing the log path. The full audit releases the stream on parse errors.
async function* logLines(path) {
  const stream=createReadStream(path,{highWaterMark:1<<20});
  const lines=createInterface({input:stream,crlfDelay:Infinity});
  try { yield* lines; } finally {lines.close();stream.destroy()}
}

async function readAt(file, position, buffer) {
  for (let i=0; i<buffer.length;) {
    const {bytesRead}=await file.read(buffer,i,buffer.length-i,position+i);
    if (!bytesRead) throw Error("Usage log truncated");
    i+=bytesRead;
  }
  return buffer;
}

// Decode only the type value. An event containing e.g. a user message with
// the literal text "task_started" must be skipped before decoding its body.
function typeIn(head,offset=0) {
  const key=head.indexOf('"type"',offset);
  if (key<0) return;
  const start=head.indexOf('"',key+6);
  if (start<0) return;
  const end=head.indexOf('"',start+1);
  if (end>start && end-start<=32) return head.toString("latin1",start+1,end);
}

function skipSpace(bytes,index,step) {
  while (bytes[index]===32 || bytes[index]===9 || bytes[index]===13) index+=step;
  return index;
}

// Walk the snapshot once, newest first. Even a multi-MiB message only needs
// two offsets. For a record crossing blocks re-read just its bounded metadata.
async function* recentLines(file, size) {
  const buffer=Buffer.allocUnsafe(Math.min(size,1<<20));
  let end=size;
  for (let stop=size; stop>0;) {
    const offset=Math.max(0,stop-buffer.length);
    const block=await readAt(file,offset,buffer.subarray(0,stop-offset));
    const range=(pos,n)=>pos+n<=stop ? block.subarray(pos-offset,pos-offset+n)
      : readAt(file,pos,Buffer.allocUnsafe(n));
    let cursor=block.length;
    while (cursor>=0) {
      cursor=cursor ? block.lastIndexOf(10,cursor-1) : -1;
      if (cursor<0 && offset) break;
      const start=offset+cursor+1, length=end-start;
      end=start-1;
      if (!length) continue;
      const head=await range(start,Math.min(length,512));
      const type=typeIn(head);
      if (type!=="compacted" && type!=="token_usage_record" && type!=="event_msg") continue;
      const payload=head.indexOf('"payload"');
      if (type==="compacted" && payload>=0) {
        // Keep only the envelope and closing braces, never decode the history.
        const n=Math.min(length,64), tail=await range(start+length-n,n);
        const open=skipSpace(head,head.indexOf(":",payload)+1,1);
        const close=skipSpace(tail,n-1,-1);
        if (tail[close]!==125 || head[open]===123 && tail[skipSpace(tail,close-1,-1)]!==125) continue;
        yield head.toString("utf8",0,payload)+'"payload":null}';
      } else if (type==="token_usage_record" ||
          type==="event_msg" && payload>=0 && typeIn(head,payload)==="task_started") {
        if (length>4*65536) throw Error("Oversized usage record");
        yield (await range(start,length)).toString();
      }
    }
    stop=offset;
  }
}

// Called only by the local client. The game server never reads a Codex log.
export async function currentUsage({start,end=Date.now(),path}={}) {
  path??=await threadLog();
  const from=start==null?null:time(start),until=time(end);
  const file=await open(path,"r");
  try {
    const {size}=await file.stat();
    if(!size)throw Error("Empty usage log");
    return await scan(recentLines(file,size),from,until,true);
  } finally {await file.close()}
}

if (import.meta.main) {
  try {
    const str = { type: "string" };
    const { values } = parseArgs({ options: { start: str, end: str, log: str, current:{type:"boolean"} } });
    const path = values.log ?? await threadLog();
    if(values.current){
      console.log(JSON.stringify(await currentUsage({start:values.start,end:values.end,path})));
    }else{
      console.log(JSON.stringify(await measure(logLines(path), values.start, values.end)));
    }
  } catch {
    // Errors from JSON.parse and file opens can contain private text and paths.
    console.error("Check the session log and usage records. Usage: node meter.mjs [--current] [--start ISO|epochMs --end ISO|epochMs] [--log path]");
    process.exitCode = 1;
  }
}
