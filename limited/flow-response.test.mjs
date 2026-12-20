import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
import {parseReply,encodeReport} from "./flow-response.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const reply=(fields,parts=[])=>({content:[{type:"text",text:JSON.stringify(fields)},...parts]});
const fields={state:"review",visual:{required:true,cards:[{index:1,id:"first"},{index:2,id:"second"}],missing:["other"]}};
async function block(width,background){
  const png=await sharp({create:{width,height:200,channels:3,background}}).png().toBuffer();
  return {type:"image",mimeType:"image/png",data:png.toString("base64"),annotations:{priority:1}};
}
const first=await block(805,"black"),second=await block(805,"blue");

test("metadata preserves the review request and never includes image bytes by default",()=>{
  assert.deepEqual(parseReply(reply({state:"complete"})),{state:"complete"});
  const got=parseReply(reply(fields,[first,second]));
  assert.deepEqual(got,{...fields,visual:{...fields.visual,imageCount:2}});
  assert(!JSON.stringify(got).includes(first.data));
  assert(!JSON.stringify(got).includes(second.data));
});

test("explicit images match the indexed cards in order, preserving PNGs only",async()=>{
  const got=parseReply(reply(fields,[first,second]),true);
  assert.deepEqual(got.images,[first,second].map(({mimeType,data})=>({mimeType,data})));
  assert.deepEqual(JSON.parse(await encodeReport(got,true)),got);
  assert.deepEqual(got.visual.cards,fields.visual.cards);
});

test("missing, mislabelled or oversized images cannot be mistaken for reviewed cards",async()=>{
  for(const parts of [[first],[first,{...second,mimeType:"image/jpeg"}],
    [first,{...second,data:second.data.slice(0,40)}],[first,await block(1160,"black")]]){
    assert.throws(()=>parseReply(reply(fields,parts),true),/card/i);
  }
  const reversed={visual:{cards:[...fields.visual.cards].reverse()}};
  assert.throws(()=>parseReply(reply(reversed,[first,second]),true),/card/i);
  assert.throws(()=>parseReply(reply({images:[first]})),/report/i);
});

test("compact fallback fits the command pipe and keeps every card at original resolution",async()=>{
  const raw=Buffer.alloc(805*320*3);
  for(let i=0;i<raw.length;i++)raw[i]=(i*29^(i>>3)^(i>>12))&255;
  const data=(await sharp(raw,{raw:{width:805,height:320,channels:3}}).png({compressionLevel:0}).toBuffer()).toString("base64");
  const report=parseReply(reply(fields,[{...first,data},{...second,data}]),true);
  const exact=await encodeReport(report);
  assert(Buffer.byteLength(exact)>1048576);
  const compact=await encodeReport(report,true);
  assert(Buffer.byteLength(compact)<1048576);
  const decoded=JSON.parse(compact);
  assert.equal(decoded.images.length,2);
  assert.deepEqual(decoded.visual.cards,fields.visual.cards);
  for(const {data} of decoded.images){
    const meta=await sharp(Buffer.from(data,"base64")).metadata();
    assert.deepEqual([meta.width,meta.height,meta.format,meta.isPalette],[805,320,"png",true]);
  }
  assert.equal(report.images[0].data,data);
  await assert.rejects(encodeReport({message:"x".repeat(1048576)},true),/limit/i);
});

test("agent helper emits typed images once and keeps them out of text and return data",async()=>{
  const stdout=await encodeReport(parseReply(reply(fields,[first,second]),true),true);
  const calls=[],images=[],messages=[];
  const tools={
    exec_command:async({cmd})=>{calls.push(cmd);return {session_id:1,output:stdout.slice(0,200)}},
    write_stdin:async({session_id})=>{assert.equal(session_id,1);return {output:stdout.slice(200)}}
  };
  const run=runInNewContext(readFileSync(new URL("./flow-visual.js",import.meta.url),"utf8"),
    {tools,text:value=>messages.push(value),image:value=>images.push(value)});
  const query={mode:"market",filter:"visible",build:{label:"Кольцо ' и ’"}};
  const result=await run(query);
  assert.equal(calls.length,1);
  assert.deepEqual(JSON.parse(calls[0].match(/Stop; '([^']+)' \|/)[1]),query);
  assert.equal(result,messages[0]);
  assert(!("images" in result));
  assert.deepEqual(images.map(x=>x.data),[first.data,second.data]);
  await assert.rejects(run({mode:"navigate"}),/market request/);
  assert.equal(calls.length,1);
});
