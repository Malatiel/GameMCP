import test from "node:test";
import assert from "node:assert/strict";
import {visualKey,visualHint} from "./inventory-visual.mjs";
import {cellRegion,hashRegion,scanGrid} from "./inventory-scan.mjs";

const grid={x:5,y:7,columns:3,rows:1,pitch:70,empty:{col:3,row:1}};
function frame(){
  const width=220,height=84;
  return {width,height,data:Buffer.alloc(width*height*4,Buffer.from([16,12,25,255]))};
}
function draw(f,r,{background=[23,14,34],ink=[236,141,38],count=1,shape="ring",dx=0}={}){
  for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){
    const u=(x+.5-dx)/r.width-.5,v=(y+.5)/r.height-.5,rr=u*u+v*v;
    const mark=shape==="ring"?rr>.034&&rr<.134:shape==="cross"?
      Math.min(Math.abs(u),Math.abs(v))<.12&&Math.max(Math.abs(u),Math.abs(v))<.4:false;
    const digit=y<r.height*.16&&x<r.width*.2&&(x+count*y)%4<2;
    const p=4*((y+r.y)*f.width+r.x+x);
    for(let c=0;c<3;c++)f.data[p+c]=digit?240:mark?ink[c]:background[c]+(x*3+y*5)%4;
  }
}
function key(changes,side=48){
  const f=frame(),r={x:72,y:11,width:side,height:side};
  draw(f,r,changes);
  return visualKey(f,r);
}
const sample=(visual,category="supplies")=>({visual,category});

test("changed stacks can suggest a category while exact digests stay distinct",async()=>{
  const f=frame(),a=cellRegion(grid,1,1),b=cellRegion(grid,2,1);
  draw(f,a);
  draw(f,b,{background:[9,56,52],count:7});
  const cells=await scanGrid(f,grid);
  assert.notEqual(cells[0].hash,cells[1].hash);
  assert.notEqual(cells[0].icon,cells[1].icon);
  for(const crop of [cellRegion,hashRegion]){
    const stored=visualKey(f,crop(grid,1,1)),query=visualKey(f,crop(grid,2,1));
    assert.match(stored,/^v1-[A-Za-z0-9_-]{32}$/);
    assert.equal(visualHint(query,[sample(stored)]),"supplies");
  }
  assert.deepEqual(await scanGrid(f,grid),cells);
});

test("corner counters, small shifts and scale can vary but shape and colour still matter",()=>{
  const original=key(),examples=[sample(original)];
  assert.equal(key({count:2}),original);
  for(const variant of [key({dx:1}),key({},36),key({},60),key({ink:[248,149,55]})])
    assert.equal(visualHint(variant,examples),"supplies");
  for(const other of [key({shape:"cross"}),key({ink:[38,141,236]})]){
    assert.ok(other);
    assert.equal(visualHint(other,examples),undefined);
  }
});

test("one conflicting near match defeats any number of duplicate votes",()=>{
  const original=key(),near=key({dx:1});
  assert.notEqual(original,near);
  const many=Array(255).fill(sample(original));
  assert.equal(visualHint(original,[...many,sample(near)]),"supplies");
  for(const conflict of [sample(original,"other"),sample(near,"other")]){
    assert.equal(visualHint(original,[...many,conflict]),undefined);
    assert.equal(visualHint(original,[conflict,...many]),undefined);
  }
  assert.equal(visualHint(original,[...many,...many]),undefined);
  assert.equal(visualHint(original,[{category:"old"},sample(original),sample(key({shape:"cross"}),"other")]),"supplies");
});

test("the persisted v1 descriptor and the wider conflict band are stable",()=>{
  const original=key();
  assert.equal(original,"v1-lWq6gMtCxFs5XtOipobm1i0R6Y-Ec-27");
  function peer(n){
    const bytes=Buffer.from(original.slice(3),"base64url");
    for(let i=0;i<n;i++)bytes[i>>3]^=1<<(i&7);
    return sample("v1-"+bytes.toString("base64url"),"other");
  }
  assert.equal(visualHint(original,[peer(20)]),"other");
  assert.equal(visualHint(original,[peer(21)]),undefined);
  assert.equal(visualHint(original,[sample(original),peer(36)]),undefined);
  assert.equal(visualHint(original,[sample(original),peer(37)]),"supplies");
});

test("flat crops, gradients, faint noise, counters alone and transparent icons supply no hint",()=>{
  const f=frame(),r=cellRegion(grid,1,1);
  assert.equal(visualKey(f,r),undefined);
  assert.equal(key({shape:"none"}),undefined);
  assert.equal(key({ink:[28,22,44]}),undefined);
  for(let y=0;y<r.height;y++)for(let x=0;x<r.width;x++){
    const p=4*((y+r.y)*f.width+r.x+x);
    for(let c=0;c<3;c++)f.data[p+c]+=2*y;
  }
  assert.equal(visualKey(f,r),undefined);
  draw(f,r);
  for(let i=3;i<f.data.length;i+=4)f.data[i]=0;
  assert.equal(visualKey(f,r),undefined);
});

test("invalid inputs and malformed profiles cannot create candidates",()=>{
  const f=frame(),r=cellRegion(grid,2,1);
  draw(f,r);
  const valid=visualKey(f,r);
  for(const region of [null,{}, {...r,x:-1},{...r,y:.7},{...r,width:11},{...r,height:NaN},
    {...r,y:f.height-1},{...r,x:f.width-r.width+1}])
    assert.equal(visualKey(f,region),undefined);
  for(const bad of [null,{...f,width:0},{...f,data:f.data.subarray(1)}])
    assert.equal(visualKey(bad,r),undefined);
  for(const bad of [null,undefined,123,"",valid+"\n",valid.slice(1),"v1-"+"A".repeat(32),"v2-"+valid.slice(3)]){
    assert.equal(visualHint(bad,[sample(bad)]),undefined);
    assert.equal(visualHint(valid,[sample(bad)]),undefined);
  }
  for(const entries of [null,{},[],[null],[sample(valid,"")],[sample(valid,"constructor")],[sample(valid,"x y")]])
    assert.equal(visualHint(valid,entries),undefined);
});
