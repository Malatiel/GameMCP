import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {syntheticListings} from "../fixtures/synthetic-listings.mjs";
import {existsSync} from "node:fs";
import {parseCards,readCards} from "./cards.mjs";

// Invented Russian labels and deliberate OCR errors in the 3440×1440 layout.
const card=[
  [41,"Образец Гамма"],[64,"Жемчужное кольцо"],[104,"Уровень предмета: 70"],
  [128,"Требуется: Уровень: 50"],[162,"7 % повышение скорости сотворения чар"],
  [197,"Добавляет от 10 до 20 урона от молнии к атакам"],
  [220,"30% увеличение урона от молнии"],[243,"+40 к максимуму маны"],
  [267,"1396 повышение скорости сотворения чар"],[290,"+2 б к интеллекту"],
  [314,"Дарует 30 здоровья за каждого убитого врага"],[349,"-В/О 6 EXALTED"],
  [117,"6Х",890],[162,"3300",1030],[202,"Seller#1234",985]
];
const rows=(data,dy=0)=>data.map(([y,text,x=250])=>({text,y:y+dy,side:x>=805,words:[{text,x}]}));

test("reads a complete card, crops out seller names and ignores attack damage",()=>{
  const [a]=parseCards([rows(card)],375);
  assert.deepEqual([a.name,a.base,a.slot,a.level,a.ex,a.gold,a.cast,a.light,a.int,a.life],
    ["Образец Гамма","Жемчужное кольцо","ring",50,6,3300,20,30,26,0]);
  assert.deepEqual(a.issues,[]);
  assert.doesNotMatch(JSON.stringify(a),/Seller/);
  assert.deepEqual([a.top,a.bottom],[12,365]);
});

test("a letter O immediately before percent is a zero, never repair fees this way",()=>{
  const pass=rows(card.map(([y,t,x])=>[y,y===162&&!x?"1 О % повышение скорости сотворения чар":
    t==="3300"?"330О":t,x]));
  const [item]=parseCards([pass],375,{extended:true});
  assert.equal(item.cast,23);
  assert.equal(item.gold,null);
  assert.ok(item.issues.includes("gold"));
});

test("inconsistent fee, price, level or damage is not a trusted reading",()=>{
  const other=rows(card.map(([y,t,x])=>[y,({128:"Требуется: Уровень: 40",
    162:x?"3301":t,220:"20% увеличение урона от молнии",117:"4х"})[y]??t,x]));
  const [item]=parseCards([rows(card),other],375);
  for(const key of ["level","gold","ex","light"])assert.ok(item.issues.includes(key),key);
  assert.equal(item.gold,null);
  assert.equal(item.ex,null);
  assert.equal(item.level,null);
});

test("a missing fee is not free, and a different currency is not an exalt",()=>{
  const input=rows(card.filter(([,t])=>t!=="3300").map(([y,t,x])=>[y,t.replace("EXALTED","DIVINE"),x]));
  const [item]=parseCards([input],375);
  assert.equal(item.gold,null);
  assert.ok(item.issues.includes("gold"));
  assert.ok(item.issues.includes("currency"));
});

test("clips incomplete listings and does not borrow the next listing's amount",()=>{
  const complete=rows(card,372);
  const clipped=rows(card,744).filter(({y})=>y<1000);
  const first=rows(card.filter(([y])=>y!==349));
  const items=parseCards([[...first,...complete,...clipped]],1000);
  assert.equal(items.length,1);
  assert.equal(items[0].top,384);
  assert.deepEqual(parseCards([rows(card)],352),[]);
  assert.ok(parseCards([rows(card).slice(1)],375)[0].issues.includes("header"));
});

test("reads unconditional spell damage separately from spell level and cast speed",()=>{
  const amulet=rows([[41,"Пример медальона"],[64,"Амулет с перламутром"],
    [128,"Требуется: Уровень: 35"],[162,"+10% к сопротивлению всем стихиям"],
    [197,"20% увеличение урона от чар"],[221,"+25 к максимуму здоровья"],
    [244,"+1 к уровню всех камней умений чар"],[269,"7% повышение скорости сотворения чар"],
    [294,"15% увеличение урона от чар, если вы недавно наносили критический удар"],
    [325,"-В/О 2 EXALTED"],[150,"1200",1034]]);
  const [a]=parseCards([amulet],370);
  assert.deepEqual([a.slot,a.ex,a.gold,a.spellLevel,a.cast,a.spell,a.fireRes,a.life],
    ["amulet",2,1200,1,7,20,10,25]);
});

test("distinguishes spell levels, critical bonus and attributes on an amulet",()=>{
  const amulet=rows([[41,"Пример застёжки"],[64,"Амулет с нефритом"],
    [128,"Требуется: Уровень: 35"],[162,"+15 к ловкости"],[197,"+30 к максимуму маны"],
    [221,"+1 к уровню всех камней умений чар"],[244,"10% увеличение бонуса к критическому урону"],
    [279,"-В/О 6 EXALTED"],[128,"2400",1034]]);
  const [a]=parseCards([amulet],319);
  assert.deepEqual([a.slot,a.ex,a.gold,a.spellLevel,a.critBonus,a.dex,a.issues],["amulet",6,2400,1,10,15,[]]);
});

const root=new URL("../out-fast/server.mjs",import.meta.url);
test("Windows OCR on three synthetic rings without fee labels",{
  skip:process.platform!=="win32"||!existsSync(root)
},async()=>{
  const require=createRequire(root);
  const sharp=require("sharp");
  const {win32LimitedOcr}=require("./desktop-touch-engine.win32-x64-msvc.node");
  const ocr=async png=>JSON.parse(await win32LimitedOcr(png,"ru-RU")).words;
  const items=await readCards(await syntheticListings(sharp,{fees:false}),{sharp,ocr});
  assert.deepEqual(items.map(i=>[i.level,i.ex,i.gold,i.cast,i.light,i.str,i.int]),[
    [30,2,null,16,20,0,0],[40,4,null,18,25,10,0],[50,6,null,20,30,0,10]
  ]);
  assert.deepEqual(items.map(i=>i.issues),[["gold"],["gold"],["gold"]]);
});
