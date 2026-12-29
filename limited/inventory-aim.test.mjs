import test from "node:test";
import assert from "node:assert/strict";
import {sameHighlightedItem} from "./inventory-aim.mjs";

const rect=(x,y,width,height)=>({x,y,width,height});
const clone=f=>({...f,data:Buffer.from(f.data)});
function fill(f,r,rgb){
  for(let y=r.y;y<r.y+r.height;y++){
    const start=(y*f.width+r.x)*4;
    f.data.fill(Buffer.from([...rgb,255]),start,start+4*r.width);
  }
}
function example({count=1,tint=[-5,24,-19],icon=true,side=32}={}){
  const width=side+8,height=4+(side+4)*count;
  const before={width,height,data:Buffer.alloc(width*height*4,Buffer.from([16,35,44,255]))};
  const first=clone(before),regions=[];
  for(let i=0;i<count;i++){
    const r=rect(4,4+i*(side+4),side,side);
    regions.push(r);
    // Opaque foreground remains fixed. Fractional coverage blends at the
    // edges of the icon. Neutral and hovered backgrounds have the same grain.
    for(let y=0;y<side;y++)for(let x=0;x<side;x++){
      const start=((r.y+y)*width+r.x+x)*4;
      const edge=Math.abs(x-.42*side+y*.06);
      const alpha=i||!icon?0:Math.min(1,Math.max(0,side*.18-edge));
      const grain=(x*3+y*7)%4;
      for(let c=0;c<3;c++){
        const bg=[41,36,56][c]+grain,fg=[108,150,84][c]+y%3*13;
        before.data[start+c]=Math.round(bg*(1-alpha)+fg*alpha);
        first.data[start+c]=Math.round((bg+tint[c])*(1-alpha)+fg*alpha);
      }
    }
  }
  return {before,first,last:clone(first),regions};
}

test("stable background colour shifts leave foreground texture and antialiased edges intact",()=>{
  for(const tint of [[0,27,-26],[-22,0,-31],[7,11,0],[0,-17,0],[34,21,30]]){
    for(const side of [12,26,64,140]){
      const input=example({side,tint});
      fill(input.last,rect(0,0,4,4),[244,243,216]);
      assert.equal(sameHighlightedItem(input),true,JSON.stringify({side,tint}));
    }
  }
});

test("a mostly opaque icon can leave just the corners of its background exposed",()=>{
  const input=example({icon:false}),r=input.regions[0];
  for(const frame of [input.before,input.first,input.last]){
    fill(frame,rect(r.x+3,r.y,26,32),[140,129,231]);
    fill(frame,rect(r.x,r.y+3,32,26),[170,109,245]);
  }
  assert.equal(sameHighlightedItem(input),true);
});

test("one sprite may span flat parts only with independent and consistent hover evidence",()=>{
  const parts=example({count:4});
  assert.equal(sameHighlightedItem(parts),true);
  assert.equal(sameHighlightedItem({...parts,regions:parts.regions.slice(1)}),false);
  for(const rgb of [[100,0,0],[60,36,50],[41,36,56]]){
    const input=example({count:3}),r=input.regions[2];
    for(const frame of [input.first,input.last])fill(frame,r,rgb);
    assert.equal(sameHighlightedItem(input),false);
  }
});

test("even one changed digit stroke or new glyph disallows a stable hover",()=>{
  for(const draw of ["missing","extra","new","aligned","moved"]){
    const input=example(),r=rect(32,4,2,7);
    for(const frame of [input.before,input.first,input.last])fill(frame,r,[235,220,218]);
    for(const frame of [input.first,input.last]){
      if(draw==="missing")fill(frame,rect(32,4,1,1),[36,60,37]);
      if(draw==="extra")fill(frame,rect(31,5,1,1),[235,220,218]);
      if(draw==="new")fill(frame,rect(29,6,2,5),[205,218,156]);
      // Same direction as the background tint, but an extra edge in a
      // previously uniform patch. A colour-direction check alone misses it.
      if(draw==="aligned")fill(frame,rect(21,8,2,5),[41,36,56]);
      if(draw==="moved"){
        fill(frame,r,[36,60,37]);
        fill(frame,rect(31,4,2,7),[235,220,218]);
      }
    }
    assert.equal(sameHighlightedItem(input),false,draw);
  }
});

test("a replacement, partial tooltip occlusion and changing hover cannot confirm the source",()=>{
  for(const kind of ["replacement","covered","moving","alpha","minor","small"]){
    const input=example({count:2});
    for(const frame of [input.first,input.last]){
      if(kind==="replacement")fill(frame,rect(11,10,7,9),[130,78,129]);
      if(kind==="covered")fill(frame,rect(11,40,25,11),[17,17,17]);
      if(kind==="alpha")frame.data[(43*frame.width+8)*4+3]=0;
      if(kind==="minor")fill(frame,rect(11,41,12,22),[39,60,80]);
      if(kind==="small"){
        input.before.data.copy(frame.data);
        fill(frame,rect(4,5,3,3),[36,60,37]);
      }
    }
    if(kind==="moving")input.last.data[(46*input.last.width+6)*4]++;
    assert.equal(sameHighlightedItem(input),false,kind);
  }
});

test("a recoloured textured foreground cannot pose as another piece of the exposed background",()=>{
  const input=example({tint:[0,23,-23]});
  for(let y=9;y<30;y++)for(let x=10;x<25;x++){
    const c=(x+y)%2?90:120;
    for(const frame of [input.before,input.first,input.last])
      fill(frame,rect(x,y,1,1),[c,c+30,c+10]);
  }
  assert.equal(sameHighlightedItem(input),true);
  for(const frame of [input.first,input.last]){
    for(let y=17;y<20;y++)for(let x=13;x<17;x++){
      const p=4*(y*frame.width+x);
      frame.data[p+1]+=23;
      frame.data[p+2]-=23;
    }
  }
  assert.equal(sameHighlightedItem(input),false);
});

test("reject invalid dimensions, overlapping regions, recycled buffers and uninformative input",()=>{
  const input=example(),r=input.regions[0];
  for(const change of [{before:null},{last:input.first},{first:{...input.first,data:input.last.data.subarray(0)}},
    {last:{...input.last,width:20}},{last:{...input.last,data:Buffer.alloc(1)}},{regions:[]},
    {regions:[r,r]},{regions:[{...r,x:4.5}]},{regions:[{...r,y:9}]},{regions:[null]}])
    assert.equal(sameHighlightedItem({...input,...change}),false);
  assert.equal(sameHighlightedItem(),false);
  assert.equal(sameHighlightedItem(example({icon:false})),false);
  assert.equal(sameHighlightedItem(example({tint:[1,0,0]})),false);
});
