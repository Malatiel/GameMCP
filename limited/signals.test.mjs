import test from "node:test";
import assert from "node:assert/strict";
import {z} from "./.work/source/node_modules/zod/index.js";
import {probeSchema,readSignals,validateProbes} from "./signals.mjs";

const pixel=z.number().int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const schema=probeSchema(z,crop);
const region={x:1,y:1,width:3,height:2};
const color={id:"red",kind:"color",region,rgb:[200,80,25],tolerance:2};
const signature={id:"panel.1",kind:"signature",region};
const number={id:"stock",kind:"number",region};
const label={id:"status",kind:"label",region,text:"Unit Ready"};
const frame=()=>({width:4,height:3,data:Buffer.alloc(48)});
const guard={check(){}};
const repeat=(count,probe)=>Array.from({length:count},(_,i)=>({...probe,id:"p"+i}));

test("strict probe schema rejects cross-kind fields, invalid ids and malformed color or text",()=>{
  for(const p of [color,signature,number,label])assert.deepEqual(schema.parse(p),p);
  for(const p of [
    {...signature,id:"__proto__"},{...number,id:"a".repeat(41)},{...number,rgb:[0,1,2]},
    {...color,rgb:[0,1]},{...color,rgb:[0,256,1]},{...color,rgb:[0,1,2.1]},
    {...color,tolerance:-1},{...color,tolerance:101},{...signature,kind:"click"},
    {...label,text:" "},{...label,text:"a".repeat(257)},{...label,region:{...region,width:0}}
  ])assert.equal(schema.safeParse(p).success,false);
});

test("bounds and work budgets apply to the entire set before OCR",async()=>{
  const big={...signature,region:{x:0,y:0,width:512,height:512}};
  assert.doesNotThrow(()=>validateProbes(repeat(4,{...big,kind:"number"}),512,512));
  assert.doesNotThrow(()=>validateProbes(repeat(48,color),4,3));
  assert.throws(()=>validateProbes([...repeat(4,big),color],512,512),/pixel budget/);
  assert.throws(()=>validateProbes([{...number,region:{...big.region,width:513}}],513,512),/OCR/);
  assert.throws(()=>validateProbes([signature],8192,4097),/dimensions/);
  let calls=0;
  const io={...guard,labels:async()=>{calls++;return ["9"]}};
  for(const list of [
    [],repeat(49,color),[...repeat(4,number),label],[number,number],
    [number,{...color,region:{...region,y:2}}],[number,{...color,region:{...region,x:-1}}],
    [number,{...label,id:"__proto__"}],[number,{...color,rgb:[0,0,500]}]
  ])await assert.rejects(readSignals(list,frame(),io),/probe/i);
  for(const n of [47,49])await assert.rejects(readSignals([number],{...frame(),data:Buffer.alloc(n)},io),/RGBA/);
  assert.equal(calls,0);
});

test("RGBA coverage uses row stride, inclusive channel tolerance and fresh pixels",async()=>{
  const f=frame();
  f.data.set([200,80,25,255],16); // outside the crop
  f.data.set([200,80,25,255,203,80,25,255,200,77,25,255],20);
  f.data.set([200,80,28,255,25,80,200,255,198,82,27,64],36);
  const read=()=>readSignals([color,{...color,id:"exact",tolerance:0},signature],f,guard);
  const a=await read();
  assert.equal(a.red,33.3);
  assert.equal(a.exact,16.7);
  assert.ok(Number.isInteger(a["panel.1"])&&a["panel.1"]>=0&&a["panel.1"]<=0xffffffff);
  f.data[32]=255;
  assert.deepEqual(await read(),a);
  f.data[46]=28;
  const b=await read();
  assert.equal(b.red,16.7);
  assert.notEqual(b["panel.1"],a["panel.1"]);
  f.data[46]=27;
  assert.deepEqual(await read(),a);
});

test("one frame supports 48 changing fields without OCR",async()=>{
  const f={width:16,height:3,data:Buffer.alloc(16*3*4)};
  const list=repeat(48,color).map((p,i)=>({...p,region:{x:i%16,y:Math.floor(i/16),width:1,height:1}}));
  for(let i=0;i<48;i+=2)f.data.set([...color.rgb,255],i*4);
  const a=await readSignals(list,f,guard);
  assert.deepEqual(Object.values(a),list.map((_,i)=>i%2?0:100));
  f.data.fill(0);
  assert.deepEqual(Object.values(await readSignals(list,f,guard)),Array(48).fill(0));
});

test("colour bounds use window coordinates and ignore matches outside the guard",async()=>{
  const f=frame(),targets=new Map();
  for(const offset of [16,40,44])f.data.set([...color.rgb,255],offset);
  const values=await readSignals([color,signature],f,guard,{targets});
  assert.equal(values.red,33.3);
  assert.deepEqual([...targets],[["red",{x:2,y:2,width:2,height:1}]]);
});

test("OCR requires a unique label or a single safe integer and never returns raw text",async()=>{
  const f=frame();
  for(const [p,lines,expected] of [
    [number,["0"],0],[number,["007"],7],[number,["42"],42],[number,["12","13"],null],
    [number,["9 / 10"],null],[number,["42 "],null],[number,["1e3"],null],
    [number,["9007199254740992"],null],[number,["-1"],null],[number,[],null],
    [label,["Other","Unit Ready"],1],[label,["Unit Ready","Unit Ready"],null],
    [label,["unit ready"],0],[label,["Unit Ready!"],0],[label,[" "],null],
    [label,[],null],[label,undefined,null]
  ]){
    const values=await readSignals([p],f,{...guard,labels:async(img,box)=>{
      assert.equal(img,f);assert.deepEqual(box,p.region);return lines;
    }});
    assert.deepEqual(values,{[p.id]:expected});
  }
});

test("a lost target invalidates the entire observation before or during OCR",async()=>{
  const f=frame();
  let lost=true,calls=0;
  const io={check(){if(lost)throw Error("Focus lost")},labels:async()=>{
    calls++;lost=true;return ["42"];
  }};
  await assert.rejects(readSignals([color],f,io),/Focus lost/);
  assert.equal(calls,0);
  lost=false;
  await assert.rejects(readSignals([color,number,label],f,io),/Focus lost/);
  assert.equal(calls,1);
});
