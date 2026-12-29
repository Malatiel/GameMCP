import test from "node:test";
import assert from "node:assert/strict";
import {createHoverProof,isHoverUnobstructed,matchesHoverProof,matchesProofSource} from "./inventory-proof.mjs";
import {hashRegion} from "./inventory-scan.mjs";

const clone=f=>({...f,data:Buffer.from(f.data)});
function fixture(){
  const grid={columns:3,rows:1,x:0,y:0,pitch:32},width=96,height=48;
  const before={width,height,data:Buffer.alloc(width*height*4,Buffer.from([25,30,40,255]))};
  const first=clone(before),regions=[hashRegion(grid,1,1),hashRegion(grid,2,1)];
  for(const r of regions)for(let y=r.y;y<r.y+r.height;y++)for(let x=r.x;x<r.x+r.width;x++){
    const i=4*(width*y+x);
    if(x>=10&&x<=14)before.data[i]=first.data[i]=150;
    else first.data[i+1]+=24;
  }
  return {before,first,last:clone(first),regions,card:{x:65,y:0,width:16,height:46}};
}
const corner=({before,regions})=>4*(before.width*regions[1].y+regions[1].x);

test("proof binds the neutral and stable hovered full footprint, independently of other pixels",()=>{
  const initial=fixture(),proof=createHoverProof(initial);
  assert.ok(proof);
  const live=fixture();
  for(const frame of [initial.before,initial.first,initial.last])frame.data.fill(0);
  live.last.data[0]++;
  assert.equal(matchesProofSource(proof,live),true);
  assert.equal(matchesHoverProof(proof,live),true);
  // A changed stack count in the second cell is outside both centre crops.
  const i=corner(live);
  live.before.data[i]++;
  assert.equal(matchesProofSource(proof,live),false);
  assert.equal(matchesHoverProof(proof,live),false);
  live.before.data[i]--;
  live.first.data[i]++;
  assert.equal(createHoverProof(live),null);
  assert.equal(matchesHoverProof(proof,live),false);
  live.last.data[i]++;
  assert.ok(createHoverProof(live));
  assert.equal(matchesHoverProof(proof,live),false);
  assert.equal(matchesProofSource(proof,live),true);
});

test("a repeated obstruction, a covered corner or an unlit cell cannot supply evidence",()=>{
  const proof=createHoverProof(fixture());
  for(const kind of ["overlay","card","blank","unlit","unstable","alpha","speck"]){
    const input=fixture(),i=corner(input);
    if(kind==="card")input.card.x=input.regions[1].x+input.regions[1].width-1;
    if(kind==="unstable")input.last.data[i]++;
    for(const f of [input.first,input.last]){
      if(kind==="overlay")f.data[i]+=97;
      if(kind==="alpha")f.data[i+3]=0;
      if(kind==="unlit"||kind==="speck"){
        const r=input.regions[1];
        for(let y=0;y<r.height;y++){
          const a=i+y*f.width*4;
          input.before.data.copy(f.data,a,a,a+4*r.width);
        }
        if(kind==="speck")f.data[i]+=20;
      }
      if(kind==="blank")f.data.fill(Buffer.from([25,54,40,255]));
    }
    if(kind==="blank")input.before.data.fill(Buffer.from([25,30,40,255]));
    assert.equal(isHoverUnobstructed(input),!["overlay","card","unstable"].includes(kind),kind);
    assert.equal(createHoverProof(input),null,kind);
    assert.equal(matchesHoverProof(proof,input),false,kind);
  }
});

test("the legacy overlay veto never promotes a flat or translucent sample to a proof",()=>{
  const a=fixture();
  for(const frame of [a.before,a.first,a.last])frame.data.fill(frame===a.before?30:100);
  assert.equal(isHoverUnobstructed(a),true);
  assert.equal(createHoverProof(a),null);
  a.last.data[corner(a)+3]++;
  assert.equal(isHoverUnobstructed(a),false);
});

test("a proof cannot shift to an identical layout at different coordinates or resolution",()=>{
  const a=fixture(),r=a.regions[0],proof=createHoverProof(a);
  for(const f of [a.before,a.first,a.last])for(let y=0;y<r.height;y++){
    const i=4*(f.width*(r.y+y)+r.x);
    f.data.copy(f.data,i+64*4,i,i+4*r.width);
  }
  const moved={...a,card:undefined,regions:[{...r,x:r.x+64},a.regions[1]]};
  assert.ok(createHoverProof(moved));
  const bigger=f=>({...f,height:f.height+1,data:Buffer.concat([f.data,Buffer.alloc(4*f.width)])});
  const resized={...a,before:bigger(a.before),first:bigger(a.first),last:bigger(a.last)};
  for(const sample of [moved,resized,{...a,regions:[r]},{...a,regions:a.regions.toReversed()}]){
    assert.equal(matchesProofSource(proof,sample),false);
    assert.equal(matchesHoverProof(proof,sample),false);
  }
});

test("invalid observations, untrusted proofs and overlapping frame storage fail closed",()=>{
  const a=fixture(),r=a.regions[0],proof=createHoverProof(a);
  const shared=Buffer.alloc(a.first.data.length+1);
  for(const change of [{before:null},{first:a.last},{before:a.last},{before:a.first},
    {first:{...a.first,data:shared.subarray(0,-1)},last:{...a.last,data:shared.subarray(1)}},
    {before:{...a.before,width:Infinity}},{last:{...a.last,data:Buffer.alloc(5)}},
    {regions:[]},{regions:[r,r]},{regions:[{...r,x:-1}]},{regions:[{...r,y:2.5}]},
    {regions:[{...r,height:65}]},{regions:[undefined]},{card:null},{card:{...a.card,y:-1}}]){
    assert.equal(createHoverProof({...a,...change}),null);
    assert.equal(isHoverUnobstructed({...a,...change}),false);
    assert.equal(matchesHoverProof(proof,{...a,...change}),false);
  }
  for(const sample of [undefined,null,{}]){
    assert.equal(createHoverProof(sample),null);
    assert.equal(matchesProofSource(proof,sample),false);
    assert.equal(matchesHoverProof(proof,sample),false);
  }
  for(const copy of [undefined,null,{},JSON.parse(JSON.stringify(proof))]){
    assert.equal(matchesProofSource(copy,a),false);
    assert.equal(matchesHoverProof(copy,a),false);
  }
});
