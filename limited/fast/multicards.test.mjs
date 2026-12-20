import {test} from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {syntheticListings} from "../fixtures/synthetic-listings.mjs";
import {parseCards,readCards} from "./cards.mjs";

// Synthetic listings exercise noisy spellings, redaction and deduplication.
const staff=[
  [134,"Учебный образец"],[157,"Тестовый посох"],[196,"Уровень предмета: 70"],
  [220,"Требуется: Уровень: 50, 80 инт"],
  [261,"Дарует умение: Пример 1 0 уровня"],
  [302,"20 % повышение скорости сотворения чар"],
  [325,"+2 к уровню всех камней умений чар молнии"],
  [347,"30% повышение шанса критического удара для чар"],[372,"+10 к интеллекту"],
  [394,"На 60 % больше урона от чар"],
  [418,"Наносит 2596 урона в виде дополнительного урона от молнии"],
  [455,"-В/О 8 CHAOS"],[216,"8х",918],[259,"4800",1032],[299,"Seller*3210",955]
];
const asRows=(spec,dy=0)=>spec.map(([y,text,x=210])=>({text,y:y+dy,side:x>=805,words:[{text,x}]}));
const patch=(spec,changes)=>spec.map(([y,s,x])=>[y,changes[y]??s,x]);
const parse=(...passes)=>parseCards(passes.map(p=>asRows(p)),600,{extended:true})[0];

test("a staff separates flat attributes, prerequisites and extra lightning",()=>{
  const second=patch(staff,{220:"Требуется: Уровень: 50 80 Инт",394:"На 6096 больше урона от чар",
    418:"Наносит 25% урона в виде дополнительного урона от молнии",455:"-Blo 8 CHAOS"});
  const i=parse(staff,second);
  assert.deepEqual([i.name,i.slot,i.level,i.reqInt,i.int,i.chaos,i.ex,i.gold,i.issues],
    ["Учебный образец","staff",50,80,10,8,undefined,4800,[]]);
  assert.deepEqual([i.cast,i.crit,i.spellLevel,i.more,i.extraLight,i.light],[20,30,2,60,25,0]);
  assert.match(i.sellerKey,/^[a-f0-9]{24}$/);
  assert.doesNotMatch(JSON.stringify(i),/Seller/);
  const [moved]=parseCards([asRows(patch(staff,{455:"-В/О 4 CHAOS",216:"4х",259:"5200",299:"Seller#3210"}),73)],600,{extended:true});
  assert.equal(moved.id,i.id);
  assert.equal(moved.sellerKey,i.sellerKey);
  assert.deepEqual([moved.chaos,moved.gold,moved.top-i.top],[4,5200,73]);
});

test("inconsistent prices, conflicting stats or missing gold never become trusted",()=>{
  const conflicting=patch(staff,{455:"-В/О 8 ALCH",259:"4700",220:"Требуется: Уровень: 50, 85 Инт",
    418:"Наносит 20% урона в виде дополнительного урона от молнии"});
  const card=parse(staff,conflicting,staff);
  for(const key of ["currency","gold","reqInt","extraLight"])assert.ok(card.issues.includes(key),key);
  const wrongAmount=parse(patch(staff,{216:"4x"}));
  assert.ok(wrongAmount.issues.includes("chaos"));
  assert.equal(wrongAmount.chaos,null);
  assert.ok(parse(staff.filter(([y])=>y!==259)).issues.includes("gold"));
  assert.ok(parse(patch(staff,{455:"-В/О 8 DIVINE"})).issues.includes("currency"));
  assert.deepEqual(parseCards([asRows(staff)],461,{extended:true}),[]);
});

test("a single cast roll and an amulet without gem levels are eligible for independent budgets",()=>{
  const ring=patch(staff,{157:"Жемчужное кольцо",220:"Требуется: Уровень: 40",261:"20% увеличение урона от молнии",
    302:"1296 повышение скорости сотворения чар",325:"+10 ко всем характеристикам",
    347:"Всего +10 к силе",372:"Дарует 10 маны за каждого убитого врага",
    394:"Добавляет от 5 до 10 урона от молнии к атакам",418:"25% увеличение урона от молнии, если вы недавно наносили удар",
    455:"-В/О 8 ALCH"});
  const i=parse(ring);
  assert.deepEqual([i.slot,i.cast,i.light,i.all,i.str,i.alch,i.issues],["ring",12,20,10,0,8,[]]);
  assert.ok(parseCards([asRows(ring)],600)[0].issues.includes("ring-mods"));
  const a=parse(patch(ring,{157:"Алый амулет",455:"-В/О 8 ALCHEMY"}));
  assert.deepEqual([a.slot,a.spellLevel,a.alch,a.issues],["amulet",0,8,[]]);
});

test("an extra quality line and repeated modifiers work without treating unrelated effects as Spark bonuses",()=>{
  const quality=patch(staff,{220:"Требуется: Уровень: 50, 20 Сил, 15 Лов, 80 Инт",
    261:"Наносит 35% урона в виде дополнительного урона от холода",
    302:"15% повышение скорости регенерации маны",325:"+4 к уровню всех камней умений чар огня",
    347:"20% увеличение бонуса к критическому урону от чар",372:"На 20% больше урона от чар",
    394:"На 30% больше урона от чар",418:"Связаны: 40% увеличение урона от чар"})
    .map(([y,t,x])=>[y<190?y-23:x?y-12:y,t,x]);
  quality.push([173,"Качество: +10%"]);
  const i=parse(quality);
  assert.deepEqual([i.slot,i.reqStr,i.reqDex,i.reqInt,i.more,i.extraCold,i.regen,i.critBonus,i.issues],
    ["staff",20,15,80,50,35,15,20,[]]);
  assert.equal(i.spell,0);
  assert.equal(i.spellLevel,0);
});

const server=new URL("../out-fast/server.mjs",import.meta.url);
test("the Windows OCR integration separates synthetic listings and fees",{
  skip:process.platform!=="win32"||!existsSync(server)
},async()=>{
  const require=createRequire(server);
  const sharp=require("sharp");
  const {win32LimitedOcr}=require("./desktop-touch-engine.win32-x64-msvc.node");
  const ocr=async png=>JSON.parse(await win32LimitedOcr(png,"ru-RU")).words;
  const cards=await readCards(await syntheticListings(sharp),{sharp,ocr},{extended:true});
  assert.deepEqual(cards.map(i=>[i.level,i.ex,i.gold,i.cast,i.light,i.str,i.int,i.issues]),[
    [30,2,1100,16,20,0,0,[]],[40,4,2200,18,25,10,0,[]],[50,6,3300,20,30,0,10,[]]
  ]);
});
