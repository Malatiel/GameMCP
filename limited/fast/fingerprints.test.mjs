import test from "node:test";
import assert from "node:assert/strict";
import {existsSync,readFileSync} from "node:fs";
import {createRequire} from "node:module";
import {fingerprints,similarity,validPrint} from "./fingerprints.mjs";

const root=["out-fast","out-fields-v2","out-fields"].map(dir=>new URL("../"+dir+"/server.mjs",import.meta.url))
  .find(path=>existsSync(new URL("node_modules/sharp/package.json",path)));
const sharp=root&&createRequire(root)("sharp");
const run=(name,fn)=>test(name,{skip:!sharp},fn);
const stamp=(png,boxes=[])=>fingerprints(png,{sharp,boxes});
const scene=async png=>(await stamp(await png)).scene;
const rect=(x,y,width,height)=>({x,y,width,height});
const archive=["before","after"].map(name=>new URL("../fixtures/desktop-meter/"+name+".png",import.meta.url));

test("valid signatures compare by the fraction of identical bits, missing data cannot match",()=>{
  const a="aa".repeat(32),b="55".repeat(32);
  assert.ok(validPrint(a));
  assert.equal(similarity(a,a),1);
  assert.equal(similarity(a,b),0);
  assert.equal(similarity(a,a.slice(0,32)+b.slice(32)),0.5);
  for(const entry of ["",null,undefined,123,[],a.toUpperCase(),a+"\n",a.slice(2),"g".repeat(64)]) {
    assert.equal(validPrint(entry),false);
    assert.equal(similarity(entry,entry),0);
    assert.equal(similarity(entry,a),0);
  }
});

const star='<path d="M24 5 L30 18 L44 20 L34 30 L36 44 L24 37 L11 44 L13 30 L3 20 L18 18 Z"/>';
const cross='<path d="M18 5 H30 V18 H43 V30 H30 V43 H18 V30 H5 V18 H18 Z"/>';
const disk='<circle cx="24" cy="24" r="18"/>';
function icon(shape,colour="#f0af25",size=48,dx=0) {
  const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+size+'" height="'+size+'" viewBox="0 0 48 48">'+
    '<rect width="100%" height="100%" fill="#132030"/><g transform="translate('+dx+' 0)" fill="'+colour+'">'+
    shape+'</g></svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}

run("a textless icon survives scaling and a one-pixel shift but changes with shape or colour",async()=>{
  const original=await scene(icon(star));
  assert.ok(validPrint(original));
  for(const alternate of [icon(star,undefined,24),icon(star,undefined,72),icon(star,undefined,48,1)]) {
    assert.ok(similarity(original,await scene(alternate))>=0.9);
  }
  for(const other of [icon(cross),icon(disk),icon(star,"#1dceec")]) {
    assert.ok(similarity(original,await scene(other))<0.82);
  }
});

run("marks keep request order and refer only to their own region, including edges",async()=>{
  const left=await icon(cross),right=await icon(star);
  const image=await sharp({create:{width:96,height:48,channels:3,background:"black"}})
    .composite([{input:left,left:0,top:0},{input:right,left:48,top:0}]).png().toBuffer();
  const a=rect(0,0,48,48),b=rect(48,0,48,48);
  const {scene:stampScene,marks}=await stamp(image,[b,a,b,rect(0,0,96,48)]);
  assert.deepEqual(marks,[await scene(right),await scene(left),await scene(right),stampScene]);
  assert.ok(marks.every(validPrint));
});

run("solid, nearly uniform or fully transparent areas do not become anchors",async()=>{
  const flat=await sharp({create:{width:128,height:72,channels:3,background:"#ceb292"}}).png().toBuffer();
  const noise=await sharp(flat).composite([{
    input:{create:{width:45,height:45,channels:3,background:"#cdb290"}},left:40,top:8
  }]).png().toBuffer();
  const invisible=await sharp(await icon(star)).removeAlpha().ensureAlpha(0).png().toBuffer();
  for(const image of [flat,noise,invisible]) {
    const result=await stamp(image,[rect(0,0,40,40)]);
    assert.deepEqual(result,{scene:"",marks:[""]});
    assert.equal(similarity(result.scene,result.marks[0]),0);
  }
});

run("invalid regions do not alias neighbouring pixels or displace subsequent marks",async()=>{
  const image=await icon(star);
  const boxes=[null,{},rect(0,0,0,48),rect(-1,0,48,48),rect(0,1,48,48),
    rect(0,0,49,48),rect(0.5,0,42,44),rect(0,0,NaN,24),rect(0,0,48,48)];
  const result=await stamp(image,boxes);
  assert.deepEqual(result.marks,[...Array(boxes.length-1).fill(""),result.scene]);
  await assert.rejects(stamp(image,Array(65)),/64 visual regions/);
  await assert.rejects(stamp(image,{}),/64 visual regions/);
});

run("64 regions on a wide frame require a single decoder",async()=>{
  const boxes=Array.from({length:64},(_,i)=>rect(20+(i%16)*210,100+Math.floor(i/16)*325,48,48));
  const gold=await icon(star),blue=await icon(star,"#1dceec");
  const png=await sharp({create:{width:3440,height:1440,channels:3,background:"#132030"}})
    .composite(boxes.map(({x,y},i)=>({input:i%2?gold:blue,left:x,top:y}))).png().toBuffer();
  let decodes=0;
  const result=await fingerprints(png,{boxes,sharp:(...args)=>{decodes++;return sharp(...args)}});
  assert.equal(decodes,1);
  assert.ok(validPrint(result.scene));
  const signatures=[await scene(blue),await scene(gold)];
  assert.deepEqual(result.marks,boxes.map((_,i)=>signatures[i%2]));
});

test("archived panels stay close when resized, while tab changes remain distinct",{
  skip:!sharp||!archive.every(path=>existsSync(path))
},async()=>{
  const [a,b]=archive.map(path=>readFileSync(path));
  const boxes=[rect(32,94,78,38),rect(110,94,101,38),rect(29,51,190,30)];
  const before=await stamp(a,boxes),after=await stamp(b,boxes);
  assert.ok(validPrint(before.scene)&&validPrint(after.scene));
  assert.ok(similarity(before.scene,after.scene)<0.85);
  for(const i of [0,1])assert.ok(similarity(before.marks[i],after.marks[i])<0.8);
  assert.equal(similarity(before.marks[2],after.marks[2]),1);
  for(const width of [420,596,840]) {
    const resized=await scene(sharp(a).resize(width).png().toBuffer());
    assert.ok(similarity(before.scene,resized)>0.9);
    assert.ok(similarity(after.scene,resized)<0.85);
  }
});
