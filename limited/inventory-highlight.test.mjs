import test from "node:test";
import assert from "node:assert/strict";
import {detectHighlight,highlightEvidence} from "./inventory-highlight.mjs";

const grid={x:7,y:8,columns:5,rows:4,pitch:25.5};
const region=(cell,w=1,h=1,g=grid)=>{
  const c=(cell-1)%g.columns,r=Math.floor((cell-1)/g.columns);
  const x=g.x+Math.round(c*g.pitch),y=g.y+Math.round(r*g.pitch);
  return {x,y,width:g.x+Math.round((c+w)*g.pitch)-x,height:g.y+Math.round((r+h)*g.pitch)-y};
};
function paint(frame,box,color){
  const pixel=Buffer.from(color);
  for(let y=box.y;y<box.y+box.height;y++){
    const start=4*(y*frame.width+box.x);
    frame.data.fill(pixel,start,start+box.width*4);
  }
}
function example(cell=8,g=grid){
  const width=g.x+Math.round(g.pitch*g.columns),height=g.y+Math.round(g.pitch*g.rows);
  const frame=()=>({width,height,data:Buffer.alloc(width*height*4,Buffer.from([32,23,56,255]))});
  return {cell,grid:g,before:frame(),first:frame(),last:frame()};
}
function mark(input,box,color=[14,64,14,255]){
  for(const frame of [input.first,input.last])paint(frame,box,color);
}

test("the same rectangular highlight yields one top-left cell from every hovered part",()=>{
  const input=example();
  mark(input,region(4,2,4));
  // The opaque icon can cover a stripe across several slots.
  for(const frame of [input.before,input.first,input.last])
    paint(frame,{x:103,y:9,width:12,height:95},[208,180,146,255]);
  for(const cell of [4,5,9,10,14,15,19,20])
    assert.deepEqual(detectHighlight({...input,cell}),{cell:4,width:2,height:4});
  assert.equal(detectHighlight(input),undefined);
});

test("a single slot can darken, brighten or tint at different grid pitches",()=>{
  for(const pitch of [18,31.25,85,180]){
    const g={...grid,pitch},input=example(8,g);
    const box=region(8,1,1,g);
    for(const color of [[230,217,120,255],[3,3,3,255],[80,23,56,255]]){
      mark(input,box,color);
      paint(input.last,box,[color[0]+1,...color.slice(1)]);
      assert.deepEqual(detectHighlight(input),{cell:8,width:1,height:1});
    }
  }
});

test("the tooltip is masked and an obscured boundary is not guessed",()=>{
  const input=example();
  mark(input,region(8,2,2));
  input.card=region(1,2,2);
  mark(input,input.card,[225,170,155,255]);
  assert.deepEqual(detectHighlight(input),{cell:8,width:2,height:2});
  input.card=region(1,2,3);
  mark(input,input.card);
  assert.equal(detectHighlight(input),undefined);
  input.card=region(8);
  assert.equal(detectHighlight(input),undefined);
});

test("a faint but distributed tint survives an opaque icon in either hover frame",()=>{
  const g={...grid,pitch:64},input=example(8,g);
  const pair=region(8,2,1,g);
  paint(input.first,pair,[29,32,49,255]);
  paint(input.last,pair,[28,33,49,255]);
  // Only a narrow strip at the perimeter and all four corners are visible.
  for(const frame of [input.before,input.first,input.last]){
    const icon={x:pair.x+10,y:pair.y+10,width:pair.width-20,height:pair.height-20};
    paint(frame,icon,[221,194,163,255]);
  }
  for(const cell of [8,9])
    assert.deepEqual(detectHighlight({...input,cell}),{cell:8,width:2,height:1});
  // An isolated change in the centre has a similar area but no edge support.
  const pointer=example(8,g);
  mark(pointer,{x:pair.x+17,y:pair.y+17,width:30,height:30},[29,32,49,255]);
  assert.equal(detectHighlight(pointer),undefined);
});

test("a dissimilar distant animation or menu cannot veto independent local evidence",()=>{
  const input=example();
  mark(input,region(8));
  mark(input,region(16),[240,194,145,255]);
  paint(input.first,region(20),[240,194,145,255]);
  assert.deepEqual(detectHighlight(input),{cell:8,width:1,height:1});
  for(const neighbour of [3,7,9,13]){
    const local=example();
    mark(local,region(8));
    mark(local,region(neighbour),[240,194,145,255]);
    assert.equal(detectHighlight(local),undefined);
  }
});

test("a partially visible side is usable only with consistent stable evidence",()=>{
  const g={...grid,pitch:60},input=example(8,g),box=region(9,1,1,g);
  mark(input,region(8,1,1,g));
  input.card={...box,x:box.x+26,width:box.width-26};
  mark(input,input.card,[170,130,91,255]);
  assert.deepEqual(detectHighlight(input),{cell:8,width:1,height:1});
  mark(input,{...box,width:26});
  assert.deepEqual(detectHighlight(input),{cell:8,width:2,height:1});
  paint(input.last,{...box,width:18},[150,9,0,255]);
  assert.equal(detectHighlight(input),undefined);
});

test("a much weaker adjacent colour in the same direction is ambiguous",()=>{
  const input=example();
  mark(input,region(8),[16,107,39,255]);
  mark(input,region(9),[28,43,52,255]);
  assert.equal(detectHighlight(input),undefined);
});

test("a second panel with new stable text can obscure part of a neighbour",()=>{
  const g={...grid,pitch:40},input=example(8,g),neighbour=region(9,1,1,g);
  mark(input,region(8,1,1,g));
  input.card=region(1,1,2,g);
  mark(input,input.card,[173,134,148,255]);
  const panel={x:neighbour.x+14,y:neighbour.y+18,width:62,height:45};
  mark(input,panel,[9,8,7,255]);
  // A solid coloured patch is insufficient to identify an overlay.
  assert.equal(detectHighlight(input),undefined);
  for(let y=panel.y+5;y<panel.y+42;y+=14)for(let x=panel.x+5;x<panel.x+54;x+=7)
    mark(input,{x,y,width:3,height:8},[190,173,158,255]);
  assert.deepEqual(detectHighlight(input),{cell:8,width:1,height:1});
  // Contradictory evidence on the exposed side still blocks the claim.
  mark(input,{...neighbour,width:12},[230,130,148,255]);
  assert.equal(highlightEvidence(input),undefined);
});

test("a fully hidden side is reported for separate corroboration, never assumed clear",()=>{
  const input=example();
  mark(input,region(8,2,2));
  input.card=region(1,2,3);
  mark(input,input.card,[210,143,97,255]);
  assert.deepEqual(highlightEvidence(input),{cell:8,width:2,height:2,hidden:["left"]});
  assert.equal(detectHighlight(input),undefined);
  mark(input,region(10),[220,91,178,255]);
  assert.equal(highlightEvidence(input),undefined);
  const blank=example();
  paint(blank.before,region(9),[0,0,0,0]);
  mark(blank,region(9),[190,170,166,0]);
  mark(blank,region(8));
  assert.equal(highlightEvidence(blank),undefined);
});

test("a wide last shortcut line does not conceal cells beside its shorter first line",()=>{
  const g={...grid,pitch:70},input=example(8,g),box=region(8,1,1,g);
  mark(input,box);
  for(const [dy,w] of [[30,78],[65,200],[100,185]]){
    const x=box.x-100,y=box.y+dy;
    mark(input,{x,y,width:w,height:26},[11,11,11,255]);
    for(let i=5;i<w-3;i+=7)
      mark(input,{x:x+i,y:y+8,width:3,height:10},[199,170,113,255]);
  }
  assert.deepEqual(highlightEvidence(input),{cell:8,width:1,height:1,hidden:["bottom"]});
  assert.equal(detectHighlight(input),undefined);
  // An unrelated exposed tint touching the cell still vetoes the observation.
  mark(input,{...region(7,1,1,g),height:21},[196,90,120,255]);
  assert.equal(highlightEvidence(input),undefined);
});

test("a full tinted strip under a stepped panel needs a coherent rectangular witness",()=>{
  const g={...grid,pitch:70},input=example(13,g),box=region(8,2,2,g);
  mark(input,box);
  for(const [dy,w] of [[36,102],[70,109],[104,195],[138,180]]){
    const x=box.x+11,y=box.y+dy;
    mark(input,{x,y,width:w,height:26},[11,11,11,255]);
    for(let i=5;i<w-3;i+=7)
      mark(input,{x:x+i,y:y+8,width:3,height:10},[199,170,113,255]);
  }
  assert.deepEqual(highlightEvidence(input),{cell:8,width:2,height:2,hidden:[]});
  assert.equal(detectHighlight(input),undefined);
  const visible={x:box.x,y:box.y+70,width:10,height:70};
  mark(input,visible,[14,104,14,255]);
  assert.equal(highlightEvidence(input),undefined);
  mark(input,visible);
  paint(input.last,visible,[14,118,20,255]);
  assert.equal(highlightEvidence(input),undefined);
});

test("one obscured corner needs independent evidence from the other hovered cells",()=>{
  const g={...grid,pitch:40},input=example(8,g),box=region(14,1,1,g);
  mark(input,region(8,2,2,g));
  const panel={...box,width:63,height:55};
  mark(input,panel,[9,8,7,255]);
  // A disturbed corner with no evidence of text cannot be masked.
  assert.equal(highlightEvidence(input),undefined);
  for(let y=panel.y+4;y<panel.y+42;y+=14)for(let x=panel.x+4;x<panel.x+55;x+=7)
    mark(input,{x,y,width:3,height:8},[190,173,158,255]);
  assert.deepEqual(highlightEvidence(input),{cell:8,width:2,height:2,hidden:[]});
  assert.equal(detectHighlight(input),undefined);
  assert.equal(highlightEvidence({...input,cell:14}),undefined);
  for(const frame of [input.first,input.last])
    for(let y=panel.y;y<panel.y+panel.height;y++)for(let x=panel.x;x<panel.x+panel.width;x++)
      frame.data[(y*frame.width+x)*4+3]=0;
  assert.equal(highlightEvidence(input),undefined,"transparent text is not a panel");
});

test("a narrow exposed corner must corroborate its neighbours, never contradict them",()=>{
  const g={...grid,pitch:40},input=example(8,g),box=region(14,1,1,g);
  mark(input,region(8,2,2,g));
  const panel={...box,x:box.x+12,width:60,height:50};
  mark(input,panel,[9,8,7,255]);
  for(let y=panel.y+4;y<panel.y+42;y+=14)for(let x=panel.x+4;x<panel.x+55;x+=7)
    mark(input,{x,y,width:3,height:8},[190,173,158,255]);
  assert.deepEqual(highlightEvidence(input),{cell:8,width:2,height:2,hidden:[]});
  assert.equal(detectHighlight(input),undefined);
  mark(input,{...box,width:12},[230,130,148,255]);
  assert.equal(highlightEvidence(input),undefined);
});

test("reject weak, transparent, moving and pointer-sized changes",()=>{
  const input=example(),box=region(8);
  assert.equal(detectHighlight(input),undefined);
  mark(input,box,[33,22,55,255]);
  assert.equal(detectHighlight(input),undefined);
  mark(input,{x:box.x+7,y:box.y+8,width:10,height:9});
  assert.equal(detectHighlight(input),undefined);
  mark(input,box);
  paint(input.last,box,[90,3,6,255]);
  assert.equal(detectHighlight(input),undefined);
  paint(input.before,box,[10,20,30,0]);
  mark(input,box,[200,210,220,0]);
  assert.equal(detectHighlight(input),undefined);
});

test("both hover frames must independently have enough contrast",()=>{
  const input=example(),box=region(8);
  paint(input.first,box,[47,23,56,255]);
  paint(input.last,box,[42,23,56,255]);
  assert.equal(detectHighlight(input),undefined);
  assert.equal(detectHighlight({...input,first:input.last,last:input.first}),undefined);
});

test("transparent hidden colours, alpha changes and a moving neighbour cannot extend the footprint",()=>{
  const input=example(),box=region(9);
  mark(input,region(8));
  paint(input.before,box,[1,2,3,0]);
  mark(input,box,[201,100,206,0]);
  assert.equal(detectHighlight(input),undefined);
  paint(input.before,box,[1,2,3,255]);
  assert.equal(detectHighlight(input),undefined);
  mark(input,box,[1,2,3,255]);
  paint(input.last,{...box,width:8},[1,21,3,255]);
  assert.equal(detectHighlight(input),undefined);
});

test("non-overlapping views of the same slab are independent frames",()=>{
  const input=example(),size=input.before.data.length,storage=Buffer.alloc(size*3);
  mark(input,region(8));
  for(const [i,frame] of [input.before,input.first,input.last].entries()){
    frame.data.copy(storage,size*i);
    frame.data=storage.subarray(size*i,size*(i+1));
  }
  assert.deepEqual(detectHighlight(input),{cell:8,width:1,height:1});
});

test("disjoint changes, a hole, a different neighbouring tint and a panel-wide overlay are ambiguous",()=>{
  for(const mode of ["disjoint","hole","adjacent","overlay","fading"]){
    const input=example();
    mark(input,region(8));
    if(mode==="disjoint")mark(input,region(16));
    if(mode==="hole"){mark(input,region(9));mark(input,region(13))}
    if(mode==="adjacent")mark(input,region(9),[234,34,200,255]);
    if(mode==="overlay")mark(input,region(1,5,4));
    if(mode==="fading")paint(input.last,region(9),[14,64,14,255]);
    assert.equal(detectHighlight(input),undefined,mode);
  }
});

test("reject invalid frames, recycled storage, crops and oversized or invalid grids",()=>{
  const input=example();
  mark(input,region(8));
  for(const change of [{cell:0},{cell:1.5},{cell:21},{before:null},{last:input.first},
    {first:{...input.first,data:input.last.data.subarray(0)}},
    {last:{...input.last,width:30}},{last:{...input.last,data:Buffer.alloc(10)}},
    {card:{...region(2),height:-1}},{card:{...region(2),x:1e6}}])
    assert.equal(detectHighlight({...input,...change}),undefined);
  for(const change of [{x:-1},{x:7.1},{y:10},{columns:2.5},{rows:0},{pitch:NaN},{pitch:0}]){
    assert.equal(detectHighlight({...input,grid:{...grid,...change}}),undefined);
  }
  const large=example(8,{...grid,columns:17,rows:16});
  mark(large,region(8));
  assert.equal(detectHighlight(large),undefined);
});
