import test from "node:test";
import assert from "node:assert/strict";
import engine from "./out-fast/dist/index.js";

const changed=engine.win32LimitedRegionsChanged;

test("native region counts respect row stride, overlap, edge pixels and optional alpha",()=>{
  const a=Buffer.alloc(4*3*4),b=Buffer.from(a);
  b.set([12,34,56,255],0);
  b.set([0,10,0,0],(4+2)*4);
  b.set([0,0,0,255],(8+1)*4);
  b.set([0,0,11,0],(8+3)*4);
  const rects=[1,1,3,2, 0,0,4,3, 3,2,1,1, 0,1,1,2];
  assert.deepEqual(changed(a,b,4,3,rects,0),[2,3,1,0]);
  assert.deepEqual(changed(a,b,4,3,rects,0,true),[3,4,1,0]);
  assert.deepEqual(changed(b,a,4,3,rects,10),[1,2,1,0]);
  assert.deepEqual(changed(b,a,4,3,rects,10,true),[2,3,1,0]);
  assert.deepEqual(changed(a,b,4,3,rects,255,true),[0,0,0,0]);
  assert.deepEqual(changed(a,a,4,3,rects,0),[0,0,0,0]);
});

test("native scans match per-channel counts on 64 varied rectangles and unaligned buffers",()=>{
  const width=67,height=43,size=4*width*height;
  const a=Buffer.alloc(size+1).subarray(1),b=Buffer.alloc(size+3).subarray(3);
  for(let i=0;i<size;i++){
    a[i]=(i*73+9)%256;
    b[i]=i%13===0?(i*41+12)%256:a[i];
  }
  const regions=Array.from({length:64},(_,i)=>{
    const x=i*7%width,y=i*31%height;
    return [x,y,1+i*29%(width-x),1+i*17%(height-y)];
  });
  for(const alpha of [false,true])for(const threshold of [0,1,13,64,127,254,255]){
    const expected=regions.map(([x,y,w,h])=>{
      let total=0;
      for(let j=y;j<y+h;j++)for(let i=x;i<x+w;i++){
        const p=4*(j*width+i);
        for(let c=0;c<(alpha?4:3);c++){
          if(Math.abs(a[p+c]-b[p+c])>threshold){total++;break}
        }
      }
      return total;
    });
    assert.deepEqual(changed(a,b,width,height,regions.flat(),threshold,alpha),expected);
  }
});

test("native scans reject malformed frames, nonintegral values and excessive work",()=>{
  const a=Buffer.alloc(4),rect=[0,0,1,1];
  for(const v of [-1,0.5,NaN,Infinity,2**32,"1",null]){
    assert.throws(()=>changed(a,a,v,1,rect,0));
    assert.throws(()=>changed(a,a,1,1,rect,v));
    assert.throws(()=>changed(a,a,1,1,[v,0,1,1],0));
  }
  for(const v of [[],[0,0,1],[0,0,0,1],[0,1,1,1],[1,0,1,1],[...rect,0,0,1,2],
    Array(4),Array(65).fill(rect).flat(),new Array(2**30),{}]){
    assert.throws(()=>changed(a,a,1,1,v,0));
  }
  assert.throws(()=>changed(a,a,1,1,rect,256));
  assert.throws(()=>changed(a,a,0,1,rect,0),/dimensions/);
  assert.throws(()=>changed(a,a,8192,4097,rect,0),/dimensions/);
  assert.throws(()=>changed(a,a,8192,4096,[0,0,8192,4096,...rect],0),/budget/);
  for(const bad of [{},Buffer.alloc(0),Buffer.alloc(3),Buffer.alloc(5)]){
    assert.throws(()=>changed(bad,a,1,1,rect,0));
    assert.throws(()=>changed(a,bad,1,1,rect,0));
  }
});

test("native scans reject a frame detached by a rectangle getter",()=>{
  const a=Buffer.alloc(4),b=Buffer.alloc(4),rect=[0,0,1,1];
  Object.defineProperty(rect,0,{get(){
    structuredClone(b.buffer,{transfer:[b.buffer]});
    return 0;
  }});
  assert.throws(()=>changed(a,b,1,1,rect,0),/RGBA frames/);
});
