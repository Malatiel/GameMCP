import test from "node:test";
import assert from "node:assert/strict";
import {mkdtemp,writeFile,unlink,rmdir} from "node:fs/promises";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {serializeMessage} from "./.work/source/node_modules/@modelcontextprotocol/sdk/dist/esm/shared/stdio.js";
import {profileTransport,compareWindows} from "./flow-profiler.mjs";

const size=messages=>messages.reduce((n,m)=>n+Buffer.byteLength(serializeMessage(m)),0);
const request=id=>({jsonrpc:"2.0",method:"tools/call",id,params:{name:"game_flow",arguments:{query:"Кольцо"}}});

test("profile follows concurrent IDs and preserves messages, counting only compact tool RPC bytes",async()=>{
  const sent=[],received=[];
  const raw={start(){},send:message=>sent.push(message),close(){this.onclose()}};
  const {transport,snapshot}=profileTransport(raw);
  let closed=false;
  transport.onmessage=m=>received.push(m);
  transport.onclose=()=>{closed=true};
  await transport.start();
  const init={...request(1),method:"initialize"},a=request(2),b=request(3);
  for(const m of [init,a,b])await transport.send(m);
  const x={jsonrpc:"2.0",id:2,result:{content:[
    {type:"text",text:"Продавец"},
    {type:"image",mimeType:"image/png",data:Buffer.from([1,2,3,4]).toString("base64")}
  ]}};
  const y={jsonrpc:"2.0",id:3,error:{code:-32603,message:"Refused"}};
  const incoming=[{...x,id:1},y,{method:"notifications/progress",params:{}},x];
  assert.equal(snapshot().unanswered,2);
  for(const m of incoming)raw.onmessage(m);
  await transport.close();
  assert.equal(closed,true);
  assert.deepEqual(sent,[init,a,b]);
  assert.deepEqual(received,incoming);
  const stats=snapshot();
  assert.equal(stats.unanswered,0);
  assert.equal(stats.errors,1);
  assert.equal(stats.mcpCalls,2);
  assert.equal(stats.requestBytes,size([a,b]));
  assert.equal(stats.responseBytes,size([x,y]));
  assert.equal(stats.imageCount,1);
  assert.equal(stats.imageBytes,4);
  assert.doesNotMatch(JSON.stringify(stats),/Кольцо|Продавец|AQIDBA/);
  assert.ok(stats.endedMs>=stats.startedMs&&stats.mcpMs>=0);
});

const token=(ms,id)=>JSON.stringify({type:"token_usage_record",timestamp:new Date(ms).toISOString(),
  payload:{response_id:id,usage:{input_tokens:40,cached_input_tokens:35,output_tokens:8}}});
async function fixture(t,lines){
  const dir=await mkdtemp(join(tmpdir(),"flow-profile-"));
  const path=join(dir,"session.jsonl");
  await writeFile(path,lines.join("\n"));
  t.after(async()=>{await unlink(path);await rmdir(dir)});
  return {path};
}

test("A/B counts unique recorded responses, excludes gap and end, supports reversed order",async t=>{
  const log=await fixture(t,[token(19,"earlier"),token(20,"a"),token(21,"a"),token(25,"gap"),
    token(31,"b"),token(32,"b2"),token(40,"excluded")]);
  const {a,b,bMinusA}=await compareWindows("20,25","31,40",log);
  assert.deepEqual([a.llmCalls,a.total,a.uncached,a.cached,a.output],[1,48,5,35,8]);
  assert.equal(b.llmCalls,2);
  assert.deepEqual(bMinusA,{durationMs:4,llmCalls:1,input:40,cached:35,uncached:5,output:8,total:48});
  const reverse=await compareWindows("31,40","20,25",log);
  assert.deepEqual(reverse.a,b);
  assert.deepEqual(reverse.b,a);
  assert.equal(reverse.bMinusA.llmCalls,-1);
});

test("ambiguous response assignment, overlapping windows and future marks fail closed",async t=>{
  const log=await fixture(t,[token(20,"a"),token(21,"a")]);
  await assert.rejects(compareWindows("20,21","21,22",log),/Duplicate/);
  await assert.rejects(compareWindows("20,24","22,29",log),/Overlapping/);
  await assert.rejects(compareWindows("20,24","24,"+(Date.now()+60000),log),/closed/);
  await assert.rejects(compareWindows("20,20","24,33",log),/closed/);
  await assert.rejects(compareWindows("20,24","24,33,45",log),/epoch/);
});
