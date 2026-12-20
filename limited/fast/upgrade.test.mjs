import {test} from "node:test";
import assert from "node:assert/strict";
import {rankSpark,rankUpgrades} from "./rank.mjs";

// Synthetic equipment. Changing the staff removes the only cold damage source.
const staff={id:"staff-a",name:"Test staff",slot:"staff",level:50,reqInt:100,chaos:8,gold:8000,
 spellLevel:4,extraLight:50,more:90,crit:60,cast:30,int:10};
const ring={id:"ring-a",name:"Test ring",slot:"ring",level:40,ex:2,gold:3000,cast:24,light:25,all:12};
const old={level:80,dps:8000,ex:4,chaos:12,alch:5,gold:12000,gemLevel:16,
 lightShare:0.9,lightFactor:600,coldFactor:400,castFactor:200,critChance:30,critBonus:200,
 str:40,dex:60,int:150,minStr:35,minDex:20,minInt:110,fireRes:50,coldRes:60,lightRes:75,
 slots:{left:{light:20,all:10,lightRes:20},right:{light:40,cast:30,int:20},
        amulet:{choir:true,dex:10,lightRes:50},
        staff:{extraLight:20,extraCold:20,spell:100,more:50,crit:80,cast:40,regen:40}}};

test("replay subtracts the old cold component, speed, crit and runes before adding new stats",()=>{
  const raw=rankUpgrades(old,[staff]).best;
  assert.deepEqual([raw.dps,raw.gainPct,raw.gemLevel,raw.critChance,raw.castDelta,raw.regenDelta],
    [13886.27,73.58,20,27,-10,-40]);
  assert.ok(raw.warnings.includes("check-sustain"));
  const market=[ring,staff];
  const combined=rankUpgrades(old,market);
  assert.deepEqual(combined,rankSpark({...old,upgrades:true},market.toReversed()));
  assert.deepEqual(combined.best.cost,{gold:11000,ex:2,chaos:8,alch:0});
  assert.deepEqual(combined.best.slots,{left:"ring-a",staff:"staff-a"});
  assert.deepEqual([combined.best.dps,combined.best.gainPct,combined.best.lightRes],[15796.72,97.46,55]);
  assert.equal(rankUpgrades(old,[ring,{...staff,spell:100}]).best.dps,18924.79);
  assert.equal(rankUpgrades({...old,gold:10999},market).best.dps,raw.dps);
  assert.equal(rankUpgrades({...old,minRes:{lightRes:56}},market).best.dps,raw.dps);
  assert.equal(rankUpgrades({...old,chaos:7},market).best.dps,9027.2);
});

test("a new, fully lightning baseline can add cold, and never re-applies worn staff bonuses",()=>{
  const current={...old,int:160,dps:13886.27,critChance:27,lightShare:1,
    castFactor:190,gemLevel:20,lightFactor:500,coldFactor:300,
    slots:{...old.slots,staff}};
  assert.equal(rankUpgrades(current,[staff,{...staff,id:"same"}]).best,null);
  const cold={...staff,id:"gain",extraCold:25};
  const result=rankUpgrades(current,[cold]).best;
  assert.equal(result.dps,+(current.dps*(1+25*300/(150*500))).toFixed(2));
  assert.equal(result.gemLevel,20);
  assert.equal(rankUpgrades(current,[ring]).best.dps,+(current.dps*505/500*214/190).toFixed(2));
  const {staff:removed,...slots}=old.slots;
  assert.equal(rankUpgrades({...old,slots},[staff]).rejected.missingStaff,1);
});

test("a distinct alchemy budget, finite gold and exactly one unambiguous price are required",()=>{
  const alch={...ring,cast:35,light:45,ex:0,alch:5};
  assert.deepEqual(rankUpgrades(old,[alch]).best.cost,{ex:0,chaos:0,alch:5,gold:3000});
  assert.equal(rankUpgrades({...old,alch:4,chaos:80},[alch]).best,null);
  const second={...alch,id:"other",cast:45};
  assert.equal(rankUpgrades(old,[alch,second]).best.ids.length,1);
  assert.equal(rankUpgrades({...old,alch:10},[alch,second]).best.ids.length,2);
  for (const bad of [{ex:1},{chaos:null},{chaos:2.5},{chaos:0},{chaos:NaN},{gold:null},
    {crit:undefined},{reqInt:"100"},{issues:["flag"]},{level:old.level+1}])
    assert.equal(rankUpgrades(old,[{...staff,...bad}]).best,null);
  assert.equal(rankUpgrades(old,[staff,{...staff,top:103}]).rejected.duplicate,1);
  assert.equal(rankUpgrades(old,[staff,{...staff,chaos:1}]).best,null);
  assert.equal(rankUpgrades(old,[staff,{...staff,issues:["price"]}]).best,null);
  assert.throws(()=>rankUpgrades({...old,minRes:{light:60}},[]),TypeError);
  assert.throws(()=>rankUpgrades({...old,alch:-1},[]),TypeError);
});

test("requirements survive later changes, and a staff cannot satisfy its own prerequisite",()=>{
  const high={...staff,reqInt:old.int+1};
  assert.equal(rankUpgrades(old,[high]).best,null);
  const both=rankUpgrades(old,[high,ring]).best;
  assert.deepEqual(both.order,["left","staff"]);
  const weak={...ring,all:0,str:30,light:35,cast:30};
  const restrictive={...staff,reqInt:old.int};
  // Equipping the staff first would then let the ring disable the weapon.
  assert.deepEqual(rankUpgrades(old,[restrictive,weak]).best.ids,["staff-a"]);
});

test("preserves Choir by default and bounds the sorted shortlist on broad searches",()=>{
  const replacement={...ring,slot:"amulet",id:"amulet",spellLevel:3};
  assert.equal(rankUpgrades(old,[replacement]).best,null);
  assert.equal(rankUpgrades({...old,keepChoir:false},[replacement]).best.losesChoir,true);
  const many=Array.from({length:100},(_,i)=>({...ring,id:"ring-"+i,light:i}));
  const list=rankUpgrades(old,many);
  assert.equal(list.top.length,5);
  assert.deepEqual(new Set(list.best.ids),new Set(["ring-99","ring-98"]));
  assert.equal(list.compared,5150);
  assert.deepEqual(list,rankUpgrades(old,many.toReversed()));
});
