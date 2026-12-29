import test from "node:test";
import assert from "node:assert/strict";
import {cellRegion,scanGrid,findEmpty,rememberEmpty,emptySignature,templateState,
  referenceGuard,hashRegion,changedCells} from "./inventory-scan.mjs";

const grid={x:4,y:9,columns:3,rows:2,pitch:70,empty:{col:1,row:1}};
const frame=(width=214,height=149)=>({width,height,data:Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]))});
function fill({width,data},r,rgba=[32,57,120,255]){
  for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(y*width+r.x);
    data.fill(Buffer.from(rgba),start,start+4*r.width);
  }
}

test("one RGBA frame yields row-major cell regions and reusable centre signatures",async()=>{
  const f=frame();
  const a=cellRegion(grid,2,1),b=cellRegion(grid,3,2);
  assert.deepEqual(a,{x:85,y:20,width:48,height:48});
  fill(f,a);
  fill(f,b);
  const initial=await scanGrid(f,grid);
  assert.deepEqual(initial.map(c=>[c.col,c.row,c.occupied]),[
    [1,1,false],[2,1,true],[3,1,false],[1,2,false],[2,2,false],[3,2,true]
  ]);
  assert.deepEqual(initial[1].region,a);
  for(const field of ["hash","icon"]){
    assert.match(initial[1][field],/^[a-f0-9]{24}$/);
    assert.equal(initial[1][field],initial[5][field]);
    assert.notEqual(initial[1][field],initial[0][field]);
  }
  assert.deepEqual(await scanGrid(f,grid),initial);
  assert.deepEqual(changedCells(f,grid,initial),[]);
  assert.throws(()=>changedCells(f,grid,initial.slice(1)),/inventory cells/);
  assert.throws(()=>changedCells(frame(142),grid,initial),/bounds/);
  for(const [x,y] of [[78,14],[134,14],[78,70],[134,70]]){
    fill(f,{x,y,width:4,height:4},[237,223,174,255]);
    const next=await scanGrid(f,grid);
    assert.notEqual(next[1].hash,initial[1].hash);
    assert.deepEqual(changedCells(f,grid,initial),[2]);
    assert.equal(next[1].icon,initial[1].icon);
    assert.deepEqual(next[5],initial[5]);
  }
  fill(f,{x:109,y:44,width:1,height:1},[33,57,120,255]);
  const change=await scanGrid(f,grid);
  assert.notEqual(change[1].icon,initial[1].icon);
  assert.equal(change[1].occupied,true);
});

test("a neighbouring stack can change the cell border without changing the icon or counter",async()=>{
  const f=frame();
  fill(f,cellRegion(grid,2,1));
  const before=(await scanGrid(f,grid))[1];
  fill(f,{x:74,y:9,width:3,height:70},[25,26,27,255]);
  assert.deepEqual((await scanGrid(f,grid))[1],before);
  fill(f,{x:78,y:13,width:3,height:7},[255,255,255,255]);
  assert.notEqual((await scanGrid(f,grid))[1].hash,before.hash);
});

test("the neutral reference can be covered if one verified empty position survives every frame",async()=>{
  const parked=frame(),cells=await scanGrid(parked,grid);
  const hashes=rememberEmpty(cells,[1,3,6]);
  const guard=referenceGuard({frame:parked,grid,cells,hashes});
  assert.equal(guard(parked),true);
  const covered=frame();
  fill(covered,cells[0].region);
  fill(covered,cells[2].region);
  assert.equal(guard(covered),true); // only position 6 survives
  assert.equal(guard(parked),true);
  const moved=frame();
  fill(moved,{...hashRegion(grid,3,2),width:1,height:1});
  // The counter changed outside the centre crop. Positions 1 and 3
  // cannot re-enter once their contents changed during this transfer.
  assert.equal(guard(moved),false);
  assert.equal(guard(parked),false);
});

test("a missing or altered primary at dispatch preflight cannot be replaced by a backup",async()=>{
  const f=frame(),cells=await scanGrid(f,grid),hashes=rememberEmpty(cells,[1,2,3]);
  const guard=referenceGuard({frame:f,grid,cells,hashes});
  fill(f,cells[0].region);
  assert.equal(guard(f),false);
  assert.equal(guard(frame()),false);
  assert.throws(()=>referenceGuard({frame:f,grid,cells,hashes}),/reference/i);
  assert.throws(()=>referenceGuard({frame:f,grid:{...grid,empty:null},cells,hashes}),/reference/i);
  assert.throws(()=>referenceGuard({frame:f,grid,cells:cells.slice(1),hashes}),/cells/i);
  assert.throws(()=>referenceGuard({frame:f,grid,cells,hashes:[null]}),/hash/i);
});

test("occupied, unreviewed and stale positions never corroborate a covered reference",async()=>{
  const f=frame(),previous=await scanGrid(f,grid);
  const hashes=rememberEmpty(previous,[1,2,3,4]);
  fill(f,previous[1].region);
  fill(f,{...previous[2].region,width:2});
  fill(f,{...hashRegion(grid,1,2),width:1,height:1});
  const cells=await scanGrid(f,grid);
  assert.deepEqual(cells.slice(1,4).map(c=>c.state),["occupied","uncertain","empty"]);
  const guard=referenceGuard({frame:f,grid,cells,hashes});
  assert.equal(guard(f),true);
  fill(f,cells[0].region);
  assert.equal(guard(f),false);
});

test("an external reference works alone and can use confirmed backup positions",async()=>{
  const f=frame(300,160),empty={x:252,y:112,width:48,height:48};
  const external={...grid,empty},cells=await scanGrid(f,external);
  const solo=referenceGuard({frame:f,grid:external,cells});
  const backed=referenceGuard({frame:f,grid:external,cells,hashes:rememberEmpty(cells,[6])});
  assert.ok(solo(f)&&backed(f));
  fill(f,{...empty,width:1,height:1});
  assert.equal(solo(f),false);
  assert.equal(backed(f),true);
  assert.equal(backed(frame()),false);
  assert.equal(backed(f),false);
  assert.throws(()=>referenceGuard({frame:f,grid:{...grid,empty:cells[0].region},cells}),/reference/i);
});

test("bounded backup selection spreads witnesses over a fractional grid",async()=>{
  const g={x:0,y:0,columns:11,rows:6,pitch:35.5,empty:{col:1,row:1}};
  const f=frame(391,213),cells=await scanGrid(f,g);
  const hashes=rememberEmpty(cells,cells.map((_,i)=>i+1));
  const guard=referenceGuard({frame:f,grid:g,cells,hashes});
  assert.equal(guard(f),true);
  for(const c of cells.slice(0,-1))fill(f,c.region);
  assert.equal(guard(f),true);
  const last=hashRegion(g,11,6);
  assert.deepEqual(last,{x:357,y:179,width:32,height:32});
  fill(f,{...last,width:1,height:1});
  assert.equal(guard(f),false);
  assert.throws(()=>hashRegion(g,0,1),/outside/);
  fill(f,last,[0,0,0,255]);
  fill(f,cells.at(-1).region);
  const parked=frame(391,213);
  let witnesses=0;
  for(const c of cells){
    const check=referenceGuard({frame:parked,grid:g,cells,hashes});
    assert.equal(check(parked),true);
    fill(f,c.region,[0,0,0,255]);
    if(check(f))witnesses++;
    fill(f,c.region);
  }
  assert.equal(witnesses,9);
});

test("fractional pitch has no cumulative drift and the final scan stays inside the frame",async()=>{
  const g={x:12,y:15,columns:12,rows:5,pitch:70.25,empty:{col:7,row:1}};
  const f=frame(855,366);
  const r={x:796,y:307,width:48,height:48};
  assert.deepEqual(cellRegion(g,12,5),r);
  fill(f,r);
  const cells=await scanGrid(f,g);
  assert.equal(cells.length,60);
  assert.deepEqual(cells.filter(c=>c.occupied).map(c=>c.region),[r]);
  assert.ok(cells.every(c=>c.region.width===48&&c.region.height===48));
  await assert.rejects(scanGrid(frame(854,366),g),/bounds/);
  await assert.rejects(scanGrid(frame(855,365),g),/bounds/);
});

test("full grids support an external empty reference or explicit review of all cells",async()=>{
  const f=frame(300,160),empty={x:252,y:112,width:48,height:48};
  fill(f,cellRegion(grid,1,1));
  const cells=await scanGrid(f,{...grid,empty});
  assert.deepEqual(cells.map(c=>c.occupied),[true,false,false,false,false,false]);
  const unchecked=await scanGrid(f,{...grid,empty:null});
  assert.ok(unchecked.every(c=>c.occupied&&c.state==="uncertain"));
  assert.deepEqual(unchecked.map(c=>c.hash),cells.map(c=>c.hash));
  for(const c of cells)fill(f,c.region);
  const full=await scanGrid(f,{...grid,empty});
  assert.ok(full.every(c=>c.occupied&&c.state==="occupied"));
  assert.equal(findEmpty(full,rememberEmpty(full,[1,2,3,4,5,6])),null);
});

test("empty, uncertain and occupied agree with transfer thresholds after compositing",async()=>{
  const g={x:0,y:0,columns:2,rows:1,pitch:30,empty:{col:1,row:1}};
  const r=cellRegion(g,2,1);
  assert.equal(r.width,20);
  for(const [pixels,value,alpha,state] of [
    [8,255,255,"empty"],[9,255,255,"uncertain"],[20,255,255,"uncertain"],
    [39,16,255,"uncertain"],[40,16,255,"occupied"],[40,15,255,"empty"],
    [400,7,255,"empty"],[400,8,255,"uncertain"],[400,255,0,"empty"]
  ]){
    const f=frame(60,30);
    for(let i=0;i<pixels;i++)
      fill(f,{x:r.x+i%20,y:r.y+Math.floor(i/20),width:1,height:1},[0,value,0,alpha]);
    const c=(await scanGrid(f,g))[1];
    assert.equal(c.state,state);
    assert.equal(c.occupied,state!=="empty");
  }
  const f=frame(60,30);
  fill(f,cellRegion(g,1,1),[0,0,1,254]); // floor(1*254/255) = 0
  fill(f,r,[0,0,16,255]);
  assert.equal((await scanGrid(f,g))[1].state,"occupied");
});

test("only explicitly confirmed empty positions survive as exact hashes",async()=>{
  const f=frame();
  fill(f,{...cellRegion(grid,2,1),width:2}); // weak coverage of a larger item
  fill(f,cellRegion(grid,3,1));
  const cells=await scanGrid(f,grid);
  assert.deepEqual(cells.slice(0,3).map(c=>c.state),["empty","uncertain","occupied"]);
  const first=rememberEmpty(cells,[1,2,3]);
  assert.match(first[0],/^[a-f0-9]{24}$/);
  assert.deepEqual(first,[cells[0].hash,null,null,null,null,null]);
  const next=rememberEmpty(cells,[5],first);
  assert.equal(first[4],null);
  assert.deepEqual(next,[first[0],null,null,null,cells[4].hash,null]);
  const cached={...grid,empty:null,emptyHashes:JSON.parse(JSON.stringify(next))};
  const seen=await scanGrid(f,cached);
  assert.deepEqual(seen.map(c=>c.occupied),[false,true,true,true,false,true]);
  assert.deepEqual(findEmpty(seen,next),{col:1,row:1});

  // A corner changed, even though its icon and other blank cells still match.
  fill(f,{x:8,y:13,width:1,height:1});
  const changed=await scanGrid(f,cached);
  assert.equal(changed[0].icon,cells[0].icon);
  assert.equal(changed[0].state,"uncertain");
  assert.equal(findEmpty(changed,first),null);
  assert.deepEqual(findEmpty(changed,next),{col:2,row:2});
  fill(f,cellRegion(grid,2,2));
  const stale=await scanGrid(f,cached);
  assert.equal(findEmpty(stale,next),null);
  assert.ok(stale.every(c=>c.state==="uncertain"&&c.occupied));
  assert.equal((await scanGrid(f,{...grid,emptyHashes:next}))[4].state,"occupied");
});

test("invalid empty caches and out-of-range confirmations are rejected",async()=>{
  const f=frame(),cells=await scanGrid(f,grid);
  const valid=rememberEmpty(cells,[1]);
  for(const hashes of [[],valid.slice(1),[...valid,null],new Array(6),[null,null,null,null,null,1],
    [valid[0]+"0",...valid.slice(1)],["z".repeat(24),...valid.slice(1)]]){
    await assert.rejects(scanGrid(f,{...grid,empty:null,emptyHashes:hashes}),/hash/);
    assert.throws(()=>findEmpty(cells,hashes),/hash/);
    assert.throws(()=>rememberEmpty(cells,[2],hashes),/hash/);
  }
  for(const ids of [[0],[7],[-1],[1.5],["2"],null])
    assert.throws(()=>rememberEmpty(cells,ids),/indices/);
});

test("signatures store five zero-based rank values per channel after flattening",()=>{
  const f=frame(12,1);
  for(let i=0;i<12;i++)f.data.set([11-i,255,i*20,255],4*i);
  f.data[3]=0; // transparent pixel becomes black
  f.data[7]=254; // 10*254/255 becomes 9
  const s=emptySignature(f,{x:0,y:0,width:12,height:1});
  assert.match(s,/^[A-Za-z0-9+/]{20}$/);
  const bytes=Buffer.from(s,"base64");
  assert.equal(bytes.length,15);
  // floor(11 * q) = 0, 1, 5, 9, 11
  assert.deepEqual([...bytes],[0,0,4,8,9, 0,254,255,255,255, 0,19,100,180,220]);
});

test("a full grid can prove occupancy without a live blank cell",async()=>{
  const f=frame();
  const blank=await scanGrid(f,grid);
  const g={...grid,empty:null,emptyHashes:blank.map(c=>c.hash),
    emptySignatures:blank.map(c=>emptySignature(f,c.region))};
  for(const c of blank)fill(f,c.region);
  const full=await scanGrid(f,g);
  assert.ok(full.every(c=>c.state==="occupied"&&c.occupied));
  assert.equal(findEmpty(full,g.emptyHashes),null);
  for(const [i,c] of full.entries()){
    assert.equal(templateState(f,g,c.col,c.row,g.emptyHashes[i],g.emptySignatures[i]),"occupied");
  }
  fill(f,blank[0].region,[0,0,0,255]);
  assert.equal(templateState(f,g,1,1,g.emptyHashes[0],g.emptySignatures[0]),"empty");
  assert.equal((await scanGrid(f,g))[0].occupied,false);
  fill(f,{x:8,y:13,width:1,height:1}); // counter outside the histogram crop
  assert.equal(templateState(f,g,1,1,g.emptyHashes[0],g.emptySignatures[0]),"uncertain");
  g.emptySignatures[1]=null;
  assert.deepEqual((await scanGrid(f,g)).slice(0,3).map(c=>c.state),["uncertain","uncertain","occupied"]);
});

test("quantiles prove 10% at exactly 16 levels in either direction, never sum channels",async()=>{
  const g={x:0,y:0,columns:1,rows:1,pitch:30,empty:null};
  const r=cellRegion(g,1,1);
  for(const [before,after] of [[0,16],[16,0],[239,255],[255,239],[64,80],[80,64]]){
    const f=frame(30,30);
    fill(f,r,[before,before,before,255]);
    const [{hash}]=await scanGrid(f,g);
    const signature=emptySignature(f,r);
    const state=()=>templateState(f,g,1,1,hash,signature);
    fill(f,{...r,width:1},[after,after,after,255]);
    assert.equal(state(),"uncertain");
    fill(f,{...r,x:r.x+1,width:1,height:19},[before,before,after,255]);
    assert.equal(state(),"uncertain"); // 39/400
    fill(f,{...r,x:r.x+1,width:1},[before,before,after,255]);
    assert.equal(state(),"occupied"); // 40/400 in blue alone
    const noise=after-Math.sign(after-before);
    fill(f,r,[noise,noise,noise,255]);
    assert.equal(state(),"uncertain"); // 15 levels across the entire cell
  }
});

test("interior ranks use inclusive CDF counts even with repeated intensities",async()=>{
  const g={x:0,y:0,columns:1,rows:1,pitch:30,empty:null};
  const r=cellRegion(g,1,1);
  for(const k of [39,199,359])for(const direction of [-1,1]){
    const f=frame(30,30);
    const write=(i,v)=>{f.data[4*((r.y+Math.floor(i/20))*30+r.x+i%20)]=v;};
    // Rank k is the first or last copy of 128.
    for(let i=0;i<400;i++){
      const dark=direction<0?i<k:i===0&&k>39,light=direction<0?i===399:i>k;
      write(i,dark?0:light?255:128);
    }
    const [{hash}]=await scanGrid(f,g);
    const signature=emptySignature(f,r);
    for(let i=0;i<39;i++)write(k-direction*i,128+16*direction);
    assert.equal(templateState(f,g,1,1,hash,signature),"uncertain");
    write(k-direction*39,128+16*direction);
    assert.equal(templateState(f,g,1,1,hash,signature),"occupied");
  }
});

test("a live reference cannot override exact vacancies or erase changed positions",async()=>{
  const f=frame();
  const painted=cellRegion(grid,2,1);
  fill(f,painted);
  const cells=await scanGrid(f,grid);
  assert.equal(cells[1].state,"occupied");
  // This position has its own confirmed background, unlike cell 1.
  const cached={...grid,emptyHashes:[null,cells[1].hash,null,null,null,null]};
  assert.equal((await scanGrid(f,cached))[1].state,"empty");
  fill(f,painted,[0,0,0,255]);
  const changed=(await scanGrid(f,cached))[1];
  assert.equal(changed.state,"uncertain");
  assert.equal(changed.occupied,true);
  fill(f,painted,[255,255,255,255]);
  assert.equal((await scanGrid(f,cached))[1].state,"occupied");
});

test("equal histograms, shuffled pixels and small noise cannot prove empty or occupied",async()=>{
  const f=frame();
  const r=cellRegion(grid,1,1),left={...r,width:24},right={...r,x:r.x+24,width:24};
  fill(f,left);
  const [{hash}]=await scanGrid(f,grid);
  const signature=emptySignature(f,r);
  fill(f,left,[0,0,0,255]);
  fill(f,right);
  assert.equal(emptySignature(f,r),signature);
  assert.equal(templateState(f,grid,1,1,hash,signature),"uncertain");
  fill(f,left);
  fill(f,right,[0,0,1,255]);
  assert.equal(templateState(f,grid,1,1,hash,signature),"uncertain");
});

test("invalid signatures and regions fail closed, even on a matching hash",async()=>{
  const f=frame();
  const [{hash,region}]=await scanGrid(f,grid);
  const valid=emptySignature(f,region);
  const decreasing=Buffer.from(valid,"base64");
  decreasing[13]=1;
  for(const bad of [false,valid+"A",valid.slice(1),valid.slice(1)+"=",valid.slice(1)+"-",
    decreasing.toString("base64"),"A".repeat(120)]){
    assert.throws(()=>templateState(f,grid,1,1,hash,bad),/signature/);
    await assert.rejects(scanGrid(f,{...grid,empty:null,emptySignatures:[bad,null,null,null,null,null]}),/signature/);
  }
  for(const emptySignatures of [[],new Array(6),null,[valid]])
    await assert.rejects(scanGrid(f,{...grid,empty:null,emptySignatures}),/signature/);
  assert.throws(()=>templateState(f,grid,1,1,"bad",valid),/hash/);
  assert.throws(()=>templateState(f,grid,4,1,hash,valid),/outside/);
  assert.throws(()=>templateState(frame(40,40),grid,1,1,hash,valid),/bounds/);
  for(const r of [{...region,width:0},{...region,x:-1},{...region,height:3.1},{...region,y:130},null])
    assert.throws(()=>emptySignature(f,r),/region/);
  assert.throws(()=>emptySignature(frame(256,256),{x:0,y:0,width:256,height:256}),/region/);
});

test("bad dimensions, indices, missing bytes and ambiguous references stop the scan",async()=>{
  const f=frame();
  for(const bad of [{x:-1},{x:1.5},{y:Infinity},{columns:0},{rows:1.5},{columns:64,rows:64},
    {pitch:NaN},{pitch:11.99},{pitch:257},{columns:18,rows:18,pitch:256}]){
    assert.throws(()=>cellRegion({...grid,...bad},1,1),/grid/);
  }
  for(const [c,r] of [[0,1],[4,2],[1,3],[2,.5],[1,null]])
    assert.throws(()=>cellRegion(grid,c,r),/outside/);
  for(const empty of [undefined,{}, {col:0,row:1},{col:2,row:1,x:0},
    {x:0,y:0,width:47,height:48},{x:167,y:0,width:48,height:48}]){
    await assert.rejects(scanGrid(f,{...grid,empty}),/reference|outside/);
  }
  for(const bad of [null,{...f,width:0},{...f,height:151},{...f,data:f.data.subarray(1)}])
    await assert.rejects(scanGrid(bad,grid),/frame/);
});
