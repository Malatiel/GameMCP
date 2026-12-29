import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,mkdtempSync,readFileSync,rmdirSync,statSync,unlinkSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {createFrameWriter,openFrameReader} from "./session-frames.mjs";

function fixture(t){
  const folder=mkdtempSync(join(tmpdir(),"gamemcp-frames-")),file=join(folder,"frames");
  const handles=[];
  t.after(()=>{
    for(const handle of handles)handle.close();
    if(existsSync(file))unlinkSync(file);
    rmdirSync(folder);
  });
  const track=handle=>{handles.push(handle);return handle};
  return {folder,file,writer:budget=>track(createFrameWriter(file,budget)),reader:()=>track(openFrameReader(file))};
}
const image=()=>({width:640,height:360,data:Buffer.alloc(640*360*4,Buffer.from([20,192,42,255]))});

test("frame file round trips reused capture buffers, JSON descriptors and random access",t=>{
  const {file,writer,reader}=fixture(t),w=writer(),frame=image();
  const first=w.write(frame);
  assert.deepEqual(w.write(image()),first);
  frame.data[112]=0;
  const next=w.write(frame);
  assert.equal(first.offset,0);
  assert.equal(next.offset,first.length);
  assert.notEqual(first.hash,next.hash);
  w.close();
  assert.equal(statSync(file).size,first.length+next.length);
  assert.throws(()=>writer(),{code:"EEXIST"});
  assert.throws(()=>w.write(frame),/closed/);
  const r=reader();
  assert.deepEqual(r.read(JSON.parse(JSON.stringify(next))),frame);
  const saved=r.read(first);
  assert.deepEqual(saved,image());
  saved.data.fill(0);
  assert.deepEqual(r.read(first),image());
  r.close();
  assert.throws(()=>r.read(first),/closed/);
});

test("frame writer rejects invalid dimensions, malformed buffers and quota overflow before appending",t=>{
  const {file,writer,folder}=fixture(t);
  assert.throws(()=>openFrameReader(folder),/regular frame file/);
  assert.throws(()=>writer({maxBytes:Infinity}),/budget/);
  assert.throws(()=>writer({maxBytes:8*1024**3+1}),/budget/);
  const w=writer({maxBytes:1});
  for(const height of [-1,0,1.5,NaN,33554433])
    assert.throws(()=>w.write({width:1,height,data:Buffer.alloc(0)}),/dimensions/);
  assert.throws(()=>w.write({width:1,height:1,data:Buffer.alloc(3)}),/RGBA/);
  assert.throws(()=>w.write(image()),/budget/);
  assert.equal(statSync(file).size,0);
});

test("frame reader rejects invalid descriptors, excess input, truncated data and altered pixels",t=>{
  const {writer,reader,file}=fixture(t),w=writer();
  const first=w.write(image());
  const other=image();
  other.data.fill(0);
  w.write(other);
  w.close();
  const r=reader();
  for(const edit of [{offset:-1},{offset:0.1},{offset:Number.MAX_SAFE_INTEGER},{length:0},
    {length:2**31},{length:first.length-1},{length:first.length+1},{hash:"a".repeat(64)},
    {hash:null},{width:1},{width:33554433},{width:first.height,height:first.width}])
    assert.throws(()=>r.read({...first,...edit}));
  r.close();
  const bytes=readFileSync(file);
  bytes[first.length-1]^=1;
  writeFileSync(file,bytes);
  assert.throws(()=>reader().read(first));
  writeFileSync(file,bytes.subarray(0,first.length-1));
  assert.throws(()=>reader().read(first),/descriptor/);
});

test("deltas use one fixed key and preserve reusable, unaligned RGBA buffers in either order",t=>{
  const {writer,reader}=fixture(t),w=writer();
  const frame={width:64,height:41,data:Buffer.alloc(64*41*4+1,19).subarray(1)};
  const entries=[];
  for(let n=0;n<27;n++){
    frame.data[0]=n;
    entries.push(w.write(frame));
  }
  const [first,second]=entries;
  assert.equal(first.base,undefined);
  assert.deepEqual(second.base,first);
  assert.deepEqual(entries[23].base,first);
  assert.equal(entries[24].base,undefined);
  assert.deepEqual(entries[25].base,entries[24]);
  frame.data.fill(50);
  const noisy=w.write(frame);
  assert.equal(noisy.base,undefined);
  assert.equal(w.write({...frame,width:41,height:64}).base,undefined);
  w.close();
  const r=reader();
  for(const n of [26,0,9,10,24,1,25]){
    const saved=r.read(JSON.parse(JSON.stringify(entries[n])));
    assert.equal(saved.data[0],n);
    assert.ok(saved.data.subarray(1).equals(Buffer.alloc(frame.data.length-1,19)));
    saved.data.fill(0);
  }
});

test("deltas reject missing, nested, overlapping and forged key descriptors even after a cache hit",t=>{
  const {writer,reader}=fixture(t),w=writer(),frame=image();
  const first=w.write(frame);
  frame.data[4]^=1;
  const second=w.write(frame);
  frame.data[8]^=1;
  const third=w.write(frame);
  w.close();
  const r=reader();
  assert.deepEqual(r.read(third),frame);
  for(const base of [null,second,{...first,base:null},{...first,offset:third.offset},
    {...first,length:first.length+1},{...first,width:first.width+1},{...first,hash:"0".repeat(64)}])
    assert.throws(()=>r.read({...third,base}));
  const {base,...orphan}=third;
  assert.deepEqual(base,first);
  assert.throws(()=>r.read(orphan),/integrity/);
});

test("delta files respect the full byte budget and can be disabled",t=>{
  const source=fixture(t),w=source.writer(),frame=image();
  const first=w.write(frame);
  frame.data[32]^=1;
  const second=w.write(frame);
  w.close();
  const capped=fixture(t),bounded=capped.writer({maxBytes:first.length+second.length-1});
  bounded.write(image());
  assert.throws(()=>bounded.write(frame),/budget/);
  bounded.close();
  assert.equal(statSync(capped.file).size,first.length);
  const direct=fixture(t),off=direct.writer({delta:false});
  off.write(image());
  const entry=off.write(frame);
  assert.equal(entry.base,undefined);
  off.close();
  assert.deepEqual(direct.reader().read(entry),frame);
});

test("starting a cold replay pass revalidates the compressed base of a delta",t=>{
  const {writer,reader,file}=fixture(t),w=writer(),frame=image();
  const base=w.write(frame);
  frame.data[12]^=1;
  const next=w.write(frame);
  assert.equal(next.base,base);
  w.close();
  const r=reader();
  assert.deepEqual(r.read(next),frame);
  const bytes=readFileSync(file);
  bytes[base.length-1]^=1;
  writeFileSync(file,bytes);
  r.resetKey();
  assert.throws(()=>r.read(next));
});
