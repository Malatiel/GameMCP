import test from "node:test";
import assert from "node:assert/strict";
import {channel} from "node:diagnostics_channel";
import {readFileSync,writeFileSync,mkdtempSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {recordSession,startRecording} from "./session-record.mjs";
import {readTape,sessionPath} from "./session-tape.mjs";
import {replay} from "./session-replay.mjs";
import {createHoverProof} from "./inventory-proof.mjs";

const image=()=>({width:64,height:48,data:Buffer.alloc(64*48*4,127)});
function fixture(t,maxBytes){
  const dir=mkdtempSync(join(tmpdir(),"local-session-"));
  const log=join(dir,"events.jsonl"),frames=join(dir,"frames.bin");
  const recorder=recordSession(dir,{version:"0.11.0",maxBytes});
  const sent=[],transport={send:message=>sent.push(message)};
  recorder.attach(transport);
  t.after(()=>{
    recorder.close();
    unlinkSync(log);unlinkSync(frames);rmdirSync(dir);
  });
  return {dir,frames,log,recorder,sent,transport};
}

test("RPC pairs survive cancellation order, with no free text or reusable capabilities",async t=>{
  const {transport,log,dir,recorder,sent}=fixture(t);
  const request=(id,name,args)=>transport.onmessage({id,method:"tools/call",params:{name,arguments:args}});
  request("private-id","game_input",{input:{action:"text",text:"private phrase"},ticket:"secret"});
  recorder.action("text",true,8,7);
  recorder.frame(image());
  request(7,"game_window",{control:"cancel"});
  transport.send({id:7,result:{content:[{text:'{"state":"idle","resume":"secret"}'}]}});
  transport.send({id:"private-id",result:{isError:true,content:[{text:"private failure"}]}});
  recorder.close();
  assert.equal(sent.length,2);
  assert.doesNotMatch(readFileSync(log,"utf8"),/private|ticket|secret|resume/);
  const report=await replay(dir,{timeline:true});
  assert.deepEqual(report.timeline.filter(e=>e.type==="result").map(e=>e.rpc),[2,1]);
  assert.deepEqual([report.live.rpc,report.live.errors,report.live.actions],[2,1,1]);
  assert.equal(report.agreement,null);
  assert.equal(report.offline.batch.rpc,0);
});

test("quota failure stops recording without affecting an outstanding reply",t=>{
  const {recorder,transport,dir,sent}=fixture(t,1);
  transport.onmessage({method:"tools/call",id:2,params:{name:"game_inventory"}});
  recorder.frame(image());
  recorder.action("hover",true,1,1);
  transport.send({id:2,result:{content:[]}});
  assert.equal(sent.length,1);
  assert.throws(()=>readTape(dir),/Incomplete/);
});

test("a missing response invalidates the run and record IDs cannot select paths",t=>{
  const {recorder,transport,dir}=fixture(t);
  transport.onmessage({method:"tools/call",id:0,params:{}});
  recorder.close();
  assert.throws(()=>readTape(dir),/Incomplete/);
  for(const id of ["../","C:\\","..\\sessions","a".repeat(33),"G".repeat(32)]){
    assert.throws(()=>sessionPath(id),/Invalid session ID/);
    assert.throws(()=>startRecording(id+":1","1.0.0"),/recording option/);
  }
});

test("edited events and unreferenced damaged frame bytes both invalidate replay",async t=>{
  const {recorder,log,dir,frames}=fixture(t);
  recorder.frame(image());
  recorder.close();
  const original=readFileSync(log,"utf8");
  writeFileSync(log,original.replace("0.11.0","0.12.0"));
  await assert.rejects(replay(dir),/digest/);
  writeFileSync(log,original);
  const payload=readFileSync(frames);
  payload[0]^=1;
  writeFileSync(frames,payload);
  await assert.rejects(replay(dir));
});

test("a changed empty reference after a tap is distinguished from a rejected tap",async t=>{
  const {dir,recorder}=fixture(t),probe=channel("gamemcp.replay");
  const r={x:1,y:1,width:16,height:16},before={},after={};
  const a=image(),b=image();
  b.data.fill(31);
  recorder.frame(a);
  recorder.transfer(before,a,r,r,r);
  recorder.action("ctrl-left",true,3,3);
  recorder.frame(b);
  recorder.transfer(after,b,r,r,r);
  probe.publish({type:"pinned",before,after,ok:false});
  recorder.close();
  const {live,agreement,offline}=await replay(dir);
  assert.ok(agreement);
  assert.deepEqual([live.actions,live.refused,offline.single.lostReferences,offline.batch.lostReferences],[1,0,1,1]);
});

test("a detector regression is visible even with equal scheduling and identical frame content",async t=>{
  const {dir,recorder}=fixture(t);
  const [before,first,last]=[image(),image(),image()];
  for(const frame of [before,first,last])recorder.frame(frame);
  const watch={x:0,y:0,width:64,height:48},point={x:1,y:1};
  channel("gamemcp.replay").publish({type:"tooltip",before,first,last,watch,point,box:watch});
  recorder.close();
  const {agreement,offline}=await replay(dir,{batchSize:1});
  assert.equal(agreement,false);
  assert.deepEqual(offline.single.firstMismatches,[0]);
  assert.equal(offline.batch.noTooltip,1);
  assert.equal(offline.batch.mismatches,1);
});

function hover(recorder,{noise=0,shift=0}={}){
  const before=image();
  before.data.fill(Buffer.from([27,38,34,255]));
  const regions=[{x:2,y:4,width:18,height:18},{x:22,y:4,width:18,height:18}];
  const first={...before,data:Buffer.from(before.data)};
  for(const r of regions)for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
    const i=4*(before.width*y+x);
    if(x>=8&&x<15)before.data[i]=first.data[i]=170;
    else first.data[i+1]+=28;
  }
  // Perturb the tint model at one pixel while preserving the original icon.
  first.data[4*(before.width*6+23)+2]+=noise;
  before.data[4*(before.width*4+22)]+=shift;
  const last={...first,data:Buffer.from(first.data)};
  for(const f of [before,first,last])recorder.frame(f);
  return {before,first,last,regions};
}

test("pre-click comparisons replay both the fallback and exact survey evidence without OCR or input",async t=>{
  const {dir,recorder,log}=fixture(t),probe=channel("gamemcp.replay");
  const survey={...hover(recorder,{noise:5}),card:{x:45,y:4,width:12,height:36}};
  const proof=createHoverProof(survey);
  assert.ok(proof);
  Object.assign(proof,{note:"private"});
  probe.publish({type:"aimSource",proof,...survey});
  const plain=hover(recorder);
  probe.publish({type:"aim",...plain,expected:true});
  const aimed=hover(recorder,{noise:5});
  probe.publish({type:"aim",...aimed,expected:false});
  probe.publish({type:"aim",...aimed,proof,expected:true});
  probe.publish({type:"aim",...hover(recorder,{noise:5,shift:1}),proof,expected:false});
  recorder.close();
  assert.doesNotMatch(readFileSync(log,"utf8"),/private|aimSource/);
  const tape=readTape(dir);
  assert.deepEqual(tape.cases[2].survey,{before:0,first:1,last:2,card:survey.card});
  assert.equal(tape.cases[0].survey,undefined);
  for(const cacheMiB of [0,1]){
    const {agreement,offline,timeline}=await replay(dir,{runs:1,timeline:true,cacheMiB});
    assert.ok(agreement);
    assert.equal(offline.byType.aim,4);
    assert.deepEqual(timeline.filter(e=>e.type==="aim").map(e=>[e.case,e.accepted]),
      [[0,true],[1,false],[2,true],[3,false]]);
    for(const arm of [offline.single,offline.batch]){
      assert.equal(arm.rejectedAim,2);
      assert.equal(arm.frameCache.requests,18);
      assert.equal(arm.frameCache.reads,cacheMiB?12:18);
    }
  }
});

test("a missing survey identity cannot silently downgrade the recorded comparator",t=>{
  const {dir,recorder}=fixture(t);
  channel("gamemcp.replay").publish({type:"aim",...hover(recorder),proof:{},expected:false});
  recorder.close();
  assert.throws(()=>readTape(dir),/Incomplete/);
});

for(const bad of ["alias","overlap","chronology","decision"])test("invalid aim fails before replay: "+bad,t=>{
  const {dir,recorder}=fixture(t),probe=channel("gamemcp.replay");
  const sample=hover(recorder);
  const event={type:"aim",...sample,expected:false};
  if(bad==="alias")event.last=sample.first;
  if(bad==="overlap")event.regions=[sample.regions[0],sample.regions[0]];
  if(bad==="decision")event.expected=0;
  if(bad==="chronology"){
    const later={...hover(recorder),card:{x:45,y:4,width:12,height:36}};
    event.proof=createHoverProof(later);
    assert.ok(event.proof);
    probe.publish({type:"aimSource",proof:event.proof,...later});
  }
  probe.publish(event);
  recorder.close();
  assert.throws(()=>readTape(dir),/Invalid session/);
});
