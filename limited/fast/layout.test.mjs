import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {readFile} from "node:fs/promises";
import {existsSync} from "node:fs";
import {discover} from "./layout.mjs";

const root=new URL("../out-fast/server.mjs",import.meta.url);
const archive=new URL("../fixtures/desktop-meter/",import.meta.url);
const windows=process.platform==="win32"&&existsSync(root);
function nativeIO(){
  const require=createRequire(root);
  const {win32LimitedOcr}=require("./desktop-touch-engine.win32-x64-msvc.node");
  return {sharp:require("sharp"),ocr:async(png,lang)=>{
    const result=JSON.parse(await win32LimitedOcr(png,lang));
    if(result.error)throw Error(result.error);
    return result.words;
  }};
}

// Test grouping and rejection of OCR noise independently of installed languages.
const width=800,height=350;
const grey=Buffer.alloc(width*height);
const sharp=()=>({metadata:async()=>({width,height}),removeAlpha(){return this;},
  greyscale(){return this;},raw(){return this;},toBuffer:async()=>grey});
const word=(text,x,y,w)=>({text,bbox:{x,y,width:w,height:15}});
test("groups unordered words, ignores item levels and clips values to the image",async()=>{
  const ocr=async()=>[word("100",772,40,52),word("Мана:",610,41,60),word("31",680,40,40),
    word("/",730,40,12),word("Уровень предмета: 70",10,70,200),
    word("Здоровье: 50%",10,45,165),word("Закрыть",NaN,120,96),word("Купить",801,0,44)];
  const {elements}=await discover(grey,{sharp,ocr});
  assert.deepEqual(elements.map(p=>[p.kind,p.label,p.value]),[
    ["resource","Мана","31/100"],["resource","Здоровье","50%"]]);
  assert.equal(elements[0].x+elements[0].width,width);
  const reduced=await discover(grey,{sharp,ocr,limit:1});
  assert.ok(reduced.truncated);
  assert.equal(reduced.elements.length,1);
});
test("no fabricated controls on blank images or invalid dimensions",async()=>{
  const io={sharp,ocr:async()=>[]};
  assert.deepEqual(await discover(grey,io),{elements:[],truncated:false});
  await assert.rejects(discover(grey,{...io,height:300}),/dimensions/);
  await assert.rejects(discover(grey,{...io,limit:0}),/limit/);
});
test("distinguishes a pair of tab names from a row of actions",async()=>{
  const ocr=async()=>[word("Inventory",30,10,75),word("Equipment",155,10,86),
    word("Buy",60,140,35),word("Sell",140,140,36),word("Cancel",220,140,62)];
  const {elements}=await discover(grey,{sharp,ocr});
  assert.deepEqual(elements.map(p=>p.kind),["tab","tab","button","button","button"]);
});

test("Windows OCR on both archived offline market states at two scales",{
  skip:!windows||!existsSync(new URL("before.png",archive))||!existsSync(new URL("after.png",archive))
},async()=>{
  const io=nativeIO();
  for(const name of ["before","after"]){
    const original=await readFile(new URL(name+".png",archive));
    for(const scale of [1,1.5]){
      const png=await io.sharp(original).resize(560*scale).png().toBuffer();
      const {elements}=await discover(png,io);
      assert.deepEqual(elements.filter(e=>e.kind==="tab").sort((a,b)=>a.x-b.x).map(e=>e.label),
        ["Поиск","Мои лоты","История"]);
      assert.deepEqual(elements.filter(e=>e.kind==="tab"&&e.value==="selected").map(e=>e.label),
        [name==="before"?"Поиск":"Мои лоты"]);
      assert.ok(elements.some(e=>e.kind==="panel"&&e.label==="Архив аукциона"));
      // Fees on each listing are not the player's available gold.
      assert.ok(!elements.some(e=>e.kind==="resource"));
      if(name==="before"){
        const field=elements.find(e=>e.kind==="field"&&e.label==="Бюджет в экзах");
        assert.equal(field?.value,"10");
        assert.ok(Math.abs((field.x+field.width/2)/scale-210)<3);
        const button=elements.find(e=>e.kind==="button"&&e.label==="Найти");
        assert.ok(Math.abs((button.x+button.width/2)/scale-317)<3);
      }else assert.ok(!elements.some(e=>["field","button"].includes(e.kind)));
    }
  }
});

test("Windows OCR resize maps the far-right button back to the original coordinates",{
  skip:!windows||!existsSync(new URL("before.png",archive))
},async()=>{
  const io=nativeIO();
  const original=await readFile(new URL("before.png",archive));
  const wide=await io.sharp({create:{width:4320,height:420,channels:3,background:"#132030"}})
    .composite([{input:original,left:3600,top:25}]).png().toBuffer();
  const {elements}=await discover(wide,{...io,width:4320,height:420});
  const p=elements.find(e=>e.kind==="button"&&e.label==="Найти");
  assert.ok(p.x>3840&&Math.abs(p.x+p.width/2-3917)<3&&Math.abs(p.y+p.height/2-192)<3);
});

// Independent, translated interface. No text labels or coordinates supplied to discover.
function hangar(sharp,scale,dx,dy){
  const svg='<svg width="'+800*scale+'" height="'+440*scale+'" viewBox="0 0 800 440" xmlns="http://www.w3.org/2000/svg">'+
    '<rect width="100%" height="100%" fill="#132030"/><g transform="translate('+dx+','+dy+')" font-family="Arial" font-size="21" fill="white">'+
    '<text x="36" y="52" font-size="40">Hangar</text>'+
    '<text x="50" y="115">Drones</text><text x="190" y="115">Crew</text><text x="320" y="115">Cargo bay</text>'+
    '<text x="50" y="180">Call sign:</text><rect x="203" y="149" width="172" height="44" fill="white"/>'+
    '<text x="218" y="178" fill="#232834">Falcon</text>'+
    '<text x="50" y="245">Budget</text><rect x="203" y="215" width="172" height="44" fill="white"/>'+
    '<rect x="451" y="215" width="168" height="44" fill="#347dda"/><text x="535" y="245" text-anchor="middle">Launch</text>'+
    '<text x="467" y="52">Fuel: 42 / 120</text><text x="50" y="350">Gold: 183</text></g></svg>';
  return sharp(Buffer.from(svg)).png().toBuffer();
}
test("Windows OCR on shifted English HUD, including empty input and unnamed action",{
  skip:!windows
},async()=>{
  const io=nativeIO();
  for(const [scale,x,y] of [[1,0,0],[2,51,32]]){
    const png=await hangar(io.sharp,scale,x,y);
    const {elements}=await discover(png,{...io,language:"en-US"});
    assert.deepEqual(elements.map(p=>[p.kind,p.label,p.value].join("/")).sort(),[
      "panel/Hangar/","tab/Drones/","tab/Crew/","tab/Cargo bay/","field/Call sign:/Falcon",
      "field/Budget/","button/Launch/","resource/Gold/183","resource/Fuel/42/120"].sort());
    const button=elements.find(e=>e.kind==="button");
    assert.ok(Math.abs(button.x/scale-x-451)<2&&Math.abs(button.y/scale-y-215)<2);
  }
});
