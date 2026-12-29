import assert from "node:assert/strict";
import test from "node:test";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {compareCases} from "./session-analysis.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const source={x:1,y:2,width:14,height:14},empty={...source,x:16};
const destination={x:32,y:2,width:60,height:60};
const panel={x:42,y:16,width:48,height:44};
const width=96,height=72;
const blank=()=>({width,height,data:Buffer.alloc(4*width*height,Buffer.from([0,0,0,255]))});
function paint(frame,box,intensity){
  for(let y=box.y;y<box.y+box.height;y++)
    for(let x=box.x;x<box.x+box.width;x++){
      const shade=intensity(x,y);
      frame.data.writeUInt32LE((0xff000000+shade*65793)>>>0,(y*width+x)*4);
    }
  return frame;
}
const item=paint(blank(),source,()=>125);
const tooltip=paint(blank(),panel,(x,y)=>x>52&&x<80&&x%4<2&&y>24&&y<48?238:60);
const moved=paint(blank(),{x:40,y:12,width:12,height:12},()=>125);
const frames=[blank(),tooltip,tooltip,blank(),blank(),item,moved,item];
const load=id=>frames[id];
const card={type:"tooltip",before:0,first:1,last:2,watch:{x:0,y:0,width,height},
  point:{x:26,y:27},expected:panel};
const transfer={type:"transfer",before:5,after:6,source,destination,empty,
  expected:{ok:true,sourceChanged:true,sourceEmpty:true,destinationChanged:true,reason:null}};

test("offline tools process identical evidence for both schedules, including the final short batch",async()=>{
  const png=await sharp(Buffer.alloc(14*14*4,Buffer.from([125,125,125,255])),
    {raw:{width:14,height:14,channels:4}}).png().toBuffer();
  const expected=createHash("sha256").update(png).digest("hex");
  const probes=[card,{...card,first:3,last:4,expected:null},transfer,{...transfer,empty:null},
    {...transfer,after:7,expected:{ok:false,sourceChanged:false,sourceEmpty:false,
      destinationChanged:false,reason:"source_unchanged"}},{type:"crop",frame:7,region:source,expected}];
  const sequence=[];
  const report=await compareCases(probes,id=>{sequence.push(id);return load(id)},{runs:2,batchSize:4});
  assert.equal(report.transport,"in-memory");
  assert.equal(report.warmupRpc,1);
  assert.deepEqual(report.byType,{tooltip:2,transfer:3,crop:1,reference:0,aim:0});
  assert.deepEqual([report.cases,report.single.rpc,report.batch.rpc],[6,6,2]);
  const onePass=[0,1,2,0,3,4,5,6,5,6,5,7,7];
  assert.deepEqual(sequence,Array(4).fill(onePass).flat());
  for(const arm of [report.single,report.batch]){
    assert.deepEqual([arm.noTooltip,arm.rejectedTransfers,arm.errors,arm.mismatches],[1,1,0,0]);
    assert.equal(arm.samplesMs.length,2);
    assert.equal(arm.samplesComputeMs.length,2);
    assert.ok(arm.samplesComputeMs.every((t,i)=>t>0&&t<=arm.samplesMs[i]));
    assert.ok(Math.abs(arm.medianComputeMs-(arm.samplesComputeMs[0]+arm.samplesComputeMs[1])/2)<0.002);
    assert.ok(Math.abs(arm.medianMs-(arm.samplesMs[0]+arm.samplesMs[1])/2)<0.002);
  }
  assert.ok(!JSON.stringify(report).includes(expected));
});

test("candidate mistakes and exceptions are distinct and never expose pixels or exception text",async()=>{
  const probes=[...Array(10).fill(card),transfer,{...card,expected:null}];
  const {single,batch}=await compareCases(probes,load,{runs:2,batchSize:3,batch:{
    detectTooltip:({watch})=>{watch.width=0;return null},
    transferEvidence:()=>{throw Error("private frame contents")}
  }});
  assert.equal(card.watch.width,width);
  assert.deepEqual([single.errors,single.mismatches,single.firstMismatches],[0,1,[11]]);
  assert.deepEqual([batch.rpc,batch.errors,batch.mismatches,batch.noTooltip],[4,1,10,11]);
  assert.deepEqual(batch.firstMismatches,[0,1,2,3,4,5,6,7]);
  assert.deepEqual(batch.firstErrors,[10]);
  assert.ok(!JSON.stringify(batch).includes("private"));
});

test("aim comparison reports regressions independently from transfer results",async()=>{
  const c={type:"aim",before:0,first:1,last:2,regions:[source],expected:false};
  const {single,batch}=await compareCases([c],blank,{runs:1,batch:{sameHighlightedItem:()=>true}});
  assert.deepEqual([single.rejectedAim,single.mismatches,single.errors],[1,0,0]);
  assert.deepEqual([batch.rejectedAim,batch.mismatches,batch.rejectedTransfers],[0,1,0]);
  // Invalid survey evidence must surface as an error even for a rejected aim.
  const corrupt={...c,before:3,first:4,last:5,survey:{before:0,first:1,last:2,card:panel}};
  const failed=await compareCases([corrupt],blank,{runs:1});
  assert.deepEqual([failed.single.errors,failed.batch.errors,failed.batch.rejectedAim],[1,1,0]);
});

test("replay aborts on damaged frames and unsupported cases, before making misleading comparisons",async()=>{
  await assert.rejects(compareCases([card],()=>{throw Error("private path")}),/Offline replay frame/);
  await assert.rejects(compareCases([{type:"action"}],load),/Unknown replay case/);
  let first=true;
  await assert.rejects(compareCases([card],load,{runs:2,batch:{
    detectTooltip:()=>{if(first){first=false;return null}return {box:panel}}
  }}),/Inconsistent replay counters/);
  for(const options of [{runs:0},{runs:31},{batchSize:65},{batchSize:1.5}])
    await assert.rejects(compareCases([card],load,options),/batch size/);
  const {single,batch,warmupRpc}=await compareCases([],load);
  assert.deepEqual([warmupRpc,single.rpc,batch.rpc,single.medianMs,batch.medianComputeMs],[0,0,0,null,null]);
});

test("both arms reuse only their own pass and release each frame on its final read",async()=>{
  const probes=[card,card,{...card,first:3,last:4,expected:null},transfer,transfer];
  const reads=[];
  const report=await compareCases(probes,id=>{
    reads.at(-1).push(id);
    return load(id);
  },{runs:2,batchSize:3,cacheMiB:1,resetReader:()=>reads.push([])});
  assert.deepEqual(reads,Array(4).fill([0,1,2,3,4,5,6]));
  for(const arm of [report.single,report.batch]){
    assert.deepEqual(arm.frameCache,{limitBytes:1024**2,requests:13,reads:7,hits:6,evictions:0,
      peakBytes:3*width*height*4});
    assert.deepEqual([arm.noTooltip,arm.errors,arm.mismatches],[1,0,0]);
    assert.equal(arm.samplesLoadMs.length,2);
    assert.ok(arm.samplesLoadMs.every((t,i)=>t>=0&&t+arm.samplesComputeMs[i]<=arm.samplesMs[i]+0.002));
    assert.ok(Math.abs(arm.medianLoadMs-(arm.samplesLoadMs[0]+arm.samplesLoadMs[1])/2)<0.002);
  }
});

test("a modified probe buffer cannot corrupt any later cache hits",async()=>{
  // The reader hands each caller an owned buffer. A detector can scribble
  // on it even when the same frame will be needed again across an RPC.
  const fresh=id=>({...load(id),data:Buffer.from(load(id).data)});
  const seen=[];
  const mutate={detectTooltip({before,first,last}){
    seen.push([before.data.equals(frames[0].data),first.data.equals(frames[1].data),last.data.equals(frames[2].data)]);
    before.data.fill(42);first.data.fill(2);last.data.fill(0);
    return {box:panel};
  }};
  const {single,batch}=await compareCases([card,card,card],fresh,{cacheMiB:1,runs:1,batchSize:2,single:mutate,batch:mutate});
  assert.deepEqual(seen,Array(6).fill([true,true,true]));
  assert.equal(single.frameCache.hits,6);
  assert.deepEqual(single.frameCache,batch.frameCache);
});

test("bounded replay evicts old frames, bypasses oversized frames and still rejects read failures",async()=>{
  const probe=(before,after)=>({type:"reference",before,after,regions:[source],primary:true,png:false,expected:true});
  const probes=[probe(0,1),probe(0,2),probe(1,2)];
  const fresh=(height=768)=>({width:256,height,data:Buffer.alloc(4*256*height)});
  for(const [height,reads,hits,evictions,peakBytes] of [[768,5,1,2,786432],[1025,6,0,0,0]]){
    const report=await compareCases(probes,()=>fresh(height),{runs:1,cacheMiB:1});
    for(const arm of [report.single,report.batch]){
      assert.deepEqual(arm.frameCache,{limitBytes:1024**2,requests:6,reads,hits,evictions,peakBytes});
      assert.deepEqual([arm.errors,arm.mismatches],[0,0]);
    }
  }
  let count=0;
  await assert.rejects(compareCases(probes,()=>{
    if(++count===3)throw Error("broken frame after eviction");
    return fresh();
  },{cacheMiB:1}),/Offline replay frame/);
  for(const cacheMiB of [-1,0.5,257,Infinity])
    await assert.rejects(compareCases(probes,load,{cacheMiB}),/replay frame cache/);
});
