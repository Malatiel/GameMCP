import test from "node:test";
import assert from "node:assert/strict";
import {cellRegion,scanGrid} from "./inventory-scan.mjs";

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
  for(const [x,y] of [[78,14],[134,14],[78,70],[134,70]]){
    fill(f,{x,y,width:4,height:4},[237,223,174,255]);
    const next=await scanGrid(f,grid);
    assert.notEqual(next[1].hash,initial[1].hash);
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
  assert.ok(unchecked.every(c=>c.occupied));
  assert.deepEqual(unchecked.map(c=>c.hash),cells.map(c=>c.hash));
});

test("occupancy needs visible contrast across at least one tenth of the interior",async()=>{
  const g={x:0,y:0,columns:2,rows:1,pitch:30,empty:{col:1,row:1}};
  const r=cellRegion(g,2,1);
  assert.equal(r.width,20);
  for(const [cols,value,alpha,expected] of [[1,255,255,false],[2,15,255,false],[2,16,255,true],[20,255,0,false]]){
    const f=frame(60,30);
    fill(f,{...r,width:cols},[0,value,0,alpha]);
    assert.equal((await scanGrid(f,g))[1].occupied,expected);
  }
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
