import test from "node:test";
import assert from "node:assert/strict";
import {resolveFootprints} from "./inventory-shapes.mjs";

const grid={columns:4,rows:3};
const cells=Array.from({length:12},(_,i)=>({id:i+1,col:i%4+1,row:Math.floor(i/4)+1,
  occupied:true,state:"occupied"}));
const shape=(cell,width,height)=>({cell,width,height});
const seen=(highlight,...ids)=>ids.map(id=>({id,state:"matched",category:"ore",title:"Dust",highlight}));
const resolve=(readings,options={})=>resolveFootprints({grid,cells,readings,...options});
const result=(ambiguous=[],detected=[],explicit=[])=>({ambiguous,detected,footprints:[...explicit,...detected]});
const square=shape(2,2,2),column=shape(4,1,3);

test("only reciprocal rectangles count, independently of order, titles and categories",()=>{
  const readings=[...seen(column,12,4,8),...seen(square,7,3,6,2),...seen(undefined,1,5,9)];
  readings[0].state="protected";
  readings[2].category="other";
  readings[3].state="review";
  readings[6].highlight={...square};
  const snapshot=structuredClone(readings);
  assert.deepEqual(resolve(readings),result([],[square,column]));
  assert.deepEqual(readings,snapshot);
  assert.deepEqual(resolve(readings.reverse()),result([],[square,column]));
});

test("ordinary cells and confirmed singletons never create a group by adjacency",()=>{
  assert.deepEqual(resolve([...seen(undefined,2,3,6),...seen(shape(7,1,1),7)]),result());
});

test("all rectangular placements in a non-square grid require each distinct witness",()=>{
  for(const start of cells)for(const end of cells){
    if(start.row>end.row||start.col>end.col||start===end)continue;
    const item=shape(start.id,end.col-start.col+1,end.row-start.row+1);
    const ids=cells.filter(c=>c.col>=start.col&&c.col<=end.col&&c.row>=start.row&&c.row<=end.row)
      .map(c=>c.id);
    assert.deepEqual(resolve(seen(item,...ids)),result([],[item]));
    for(const missing of ids)
      assert.deepEqual(resolve(seen(item,...ids.filter(id=>id!==missing))),result(ids));
  }
});

test("duplicate reports cannot supply extra witnesses or hide conflicting claims",()=>{
  const all=seen(square,2,3,6,7);
  assert.deepEqual(resolve([...all,all[0]]),result([2,3,6,7]));
  const conflict=[...all,...seen(shape(1,2,1),2)];
  assert.deepEqual(resolve(conflict),result([1,2,3,6,7]));
  assert.deepEqual(resolve(conflict.reverse()),result([1,2,3,6,7]));
});

test("even one absent observation, missing highlight or unread part holds the whole item",()=>{
  const partial=seen(square,2,3,6);
  for(const other of [[],seen(undefined,7),[{id:7,state:"unread",highlight:square}],seen(shape(7,1,1),7)])
    assert.deepEqual(resolve([...partial,...other,...seen(column,4,8,12)]),result([2,3,6,7],[column]));
});

test("all cells must be occupied, certain and eligible even with reciprocal hovers",()=>{
  const readings=seen(square,2,3,6,7),held=result([2,3,6,7]);
  assert.deepEqual(resolve(readings,{skip:[6]}),held);
  for(const part of [{state:"uncertain"},{occupied:false,state:"empty"}])
    assert.deepEqual(resolve(readings,{cells:cells.map(c=>c.id===6?{...c,...part}:c)}),held);
  assert.deepEqual(resolve(readings,{cells:cells.filter(c=>c.id!==3)}),held);
});

test("an explicit item allows missing highlights but never overrides contradictory geometry",()=>{
  const options={footprints:[square]},partial=[...seen(square,2),...seen(undefined,3,6,7)];
  assert.deepEqual(resolve([...partial,...seen(column,4,8,12)],options),result([],[column],[square]));
  assert.deepEqual(resolve(seen(square,2,3,6,7),options),result([],[],[square]));
  assert.deepEqual(resolve([...seen(undefined,2,3,6),...seen(shape(7,1,1),7)],options),
    result([2,3,6,7],[],[square]));
});

test("a conflict holds every linked rectangle, including explicit parts and disjoint reporters",()=>{
  const first=shape(1,2,1),bridge=shape(2,2,1),last=shape(3,2,1);
  const readings=[...seen(undefined,1),...seen(bridge,2),...seen(last,3,4),...seen(first,9)];
  assert.deepEqual(resolve(readings,{footprints:[first]}),result([1,2,3,4,9],[],[first]));
  assert.deepEqual(resolve([...seen(square,2,3,6,7),...seen(square,4),...seen(column,8,12)]),
    result([2,3,4,6,7,8,12]));
});

test("invalid highlights hold in-grid parts without wrapping into the next row",()=>{
  assert.deepEqual(resolve(seen(shape(4,2,2),4,8)),result([4,8]));
  assert.deepEqual(resolve(seen(shape(10,2,2),10,11)),result([10,11]));
  assert.deepEqual(resolve(seen(shape(8,Number.MAX_SAFE_INTEGER,1),8)),result([8]));
  assert.deepEqual(resolve(seen(shape(13,1,2),5)),result([5]));
  assert.deepEqual(resolve(seen(shape(5,0,1),6)),result([5,6]));
});

const partial=(rect,hidden,...ids)=>seen(rect,...ids).map(r=>({...r,hidden}));
const single=(id,...hidden)=>partial(shape(id,1,1),hidden,id);
const empty=id=>cells.map(c=>c.id===id?{...c,occupied:false,state:"empty"}:c);

test("each hidden side requires evidence, including for a single cell",()=>{
  for(const [side,opposite,id] of [["left","right",5],["right","left",7],["top","bottom",2],["bottom","top",10]]){
    const item=single(6,side);
    const held=result([6,id].sort((a,b)=>a-b));
    assert.deepEqual(resolve(item),held);
    assert.deepEqual(resolve([...item,...seen(undefined,id)]),held);
    assert.deepEqual(resolve([...item,...single(id,opposite)]),held);
    assert.deepEqual(resolve([...item,...single(id)]),result());
    assert.deepEqual(resolve(item,{cells:empty(id)}),result());
    assert.deepEqual(resolve(item,{cells:cells.map(c=>c.id===id?{...c,state:"uncertain"}:c)}),held);
    assert.deepEqual(resolve([...item,...single(id)],{skip:[id]}),held);
  }
});

test("one independent view inside the rectangle or across its side proves an edge",()=>{
  const item=partial(square,["right"],2,3,6,7);
  assert.deepEqual(resolve(item),result([2,3,4,6,7,8]));
  assert.deepEqual(resolve(item,{cells:empty(8)}),result([],[square]));
  assert.deepEqual(resolve([...item,...seen(column,4,8,12)]),result([],[square,column]));
  assert.deepEqual(resolve([...item,...seen(column,4,8)]),result([2,3,4,6,7,8,12]));
  assert.deepEqual(resolve([...item,...seen(column,4,8,12),...seen(shape(8,1,1),8)]),
    result([2,3,4,6,7,8,12]));
  assert.deepEqual(resolve(item,{footprints:[square]}),result([],[],[square]));
  const complement=[...partial(square,["bottom"],2),...item.slice(1)];
  assert.deepEqual(resolve(complement),result([],[square]));
  assert.deepEqual(resolve(complement.reverse()),result([],[square]));
  assert.deepEqual(resolve(complement.slice(1)),result([2,3,6,7]));
});

test("chains require independent anchors and cannot prove each other in a circle",()=>{
  const chain=[...single(10,"top"),...single(6,"top"),...single(2,"top")];
  assert.deepEqual(resolve(chain),result());
  assert.deepEqual(resolve(chain.reverse()),result());
  const ring=[...single(1,"right"),...single(2,"bottom"),...single(6,"left"),...single(5,"top")];
  assert.deepEqual(resolve(ring),result([1,2,5,6]));
  assert.deepEqual(resolve(ring.reverse()),result([1,2,5,6]));
  assert.deepEqual(resolve([...single(4,"right"),...single(5,"left"),...single(12,"bottom")]),result());
});

test("two reciprocally masked halves of a square cannot authorize separate moves",()=>{
  const top=partial(shape(2,2,1),["bottom"],2,3);
  const bottom=partial(shape(6,2,1),["top"],6,7);
  assert.deepEqual(resolve([...top,...bottom]),result([2,3,6,7]));
  assert.deepEqual(resolve([...top,...seen(square,6,7)]),result([2,3,6,7]));
});

test("invalid occlusion data cannot silently count as a visible side",()=>{
  for(const hidden of [null,"right",["diagonal"],["toString"],["left","left"]])
    assert.deepEqual(resolve(partial(shape(6,1,1),hidden,6)),result([6]));
});

test("an unread source with a hidden continuation cannot move through the neighbour",()=>{
  const [unread]=single(6,"bottom");
  unread.state="unread";
  assert.deepEqual(resolve([unread,...seen(undefined,10)]),result([6,10]));
  assert.deepEqual(resolve([unread,...single(10)]),result([6]));
});

test("independent neighbours prove two obscured sides across a dense rectangular grid",()=>{
  const hovers=cells.flatMap(({id,row,col})=>{
    const hidden=[];
    if(row>1)hidden.push("top");
    if(col<grid.columns)hidden.push("right");
    return single(id,...hidden);
  });
  assert.deepEqual(resolve(hovers),result());
  assert.deepEqual(resolve(hovers.reverse()),result());
  const noAnchor=hovers.filter(row=>row.id!==4);
  assert.deepEqual(resolve(noAnchor),result(cells.map(c=>c.id)));
});
