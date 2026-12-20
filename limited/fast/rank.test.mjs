import {test} from "node:test";
import assert from "node:assert/strict";
import {rankSpark} from "./rank.mjs";

// Synthetic jewellery. Two rings share a display name but have different IDs.
const build={
  level:70,dps:5000,ex:7,gold:10000,gemLevel:16,
  lightShare:0.8,lightFactor:500,castFactor:200,critChance:20,critBonus:150,
  str:40,dex:60,int:160,minStr:35,minDex:20,minInt:145,
  fireRes:35,coldRes:50,lightRes:60,
  slots:{left:{light:20,all:10,lightRes:20},right:{cast:15,fireRes:10},
    amulet:{choir:true,dex:10,lightRes:50}}
};
const one={id:"one",slot:"ring",name:"Test ring A",level:30,ex:1,gold:2000,cast:20,light:20,coldRes:10};
const two={id:"two",slot:"ring",name:"Test ring B",level:40,ex:2,gold:4000,cast:30,light:30,str:20};
const three={id:"three",slot:"ring",name:"Test ring A",level:50,ex:4,gold:6000,cast:35,light:40,int:15};
const amulet={id:"amulet",slot:"amulet",name:"Test amulet A",level:35,ex:4,gold:3000,
  spellLevel:2,critBonus:20,dex:15};
const listings=[one,two,three,amulet];

test("jewellery uses different cold and lightning pools for spell damage",()=>{
  const current={...build,dps:6500,gold:7000,int:175,fireRes:25,
    lightShare:0.75,lightFactor:540,castFactor:220,coldFactor:300,slots:{...build.slots,right:three}};
  const pearl={id:"medal",slot:"amulet",name:"Test amulet B",level:40,ex:1,
    gold:3000,spell:30,spellLevel:2,cast:10,fireRes:5,lightRes:5,coldRes:5,life:20};
  const single=rankSpark(current,[pearl]).best;
  assert.deepEqual([single.dps,single.gainPct,single.lightRes],[9239,42.14,15]);
  const r=rankSpark(current,[two,three,pearl]);
  assert.deepEqual([r.best.dps,r.best.gainPct,r.best.gold,r.best.lightRes,r.keepChoir.dps],
    [10580.07,62.77,7000,-5,7488.95]);
  assert.equal(rankSpark({...current,gold:6999},[two,pearl]).best.dps,single.dps);
});

test("gold-constrained optimum preserves a separate trigger alternative",()=>{
  const r=rankSpark(build,listings);
  assert.deepEqual(r,rankSpark(build,[...listings].reverse()));
  assert.deepEqual(r.keepChoir,{
    dps:6750,gainPct:35,ex:6,gold:10000,slots:{right:"three",left:"two"},
    order:["right","left"],str:50,dex:50,int:165,fireRes:25,coldRes:50,lightRes:40,
    lifeDelta:0,losesChoir:false
  });
  assert.deepEqual(r.best,{
    dps:8089.23,gainPct:61.78,ex:7,gold:9000,slots:{right:"one",left:"two",amulet:"amulet"},
    order:["right","left","amulet"],str:50,dex:55,int:150,fireRes:25,coldRes:60,
    lightRes:-10,lifeDelta:0,losesChoir:true
  });
  assert.equal(r.options.length,3);
  assert.equal(rankSpark(build,[two]).best.dps,5842);
  assert.equal(rankSpark(build,[three]).best.dps,5852);
  assert.equal(rankSpark({...build,ex:3,gold:6000},listings).best.dps,6157);
  assert.equal(rankSpark({...build,gold:5999},[one,two]).best.dps,5842);
});

test("different crit chance only changes the value of a crit bonus, recalibrated equipment is subtracted",()=>{
  const fresh={...build,dps:6000,critChance:40};
  assert.equal(rankSpark(fresh,listings).keepChoir.gainPct,35);
  assert.ok(rankSpark(fresh,listings).best.gainPct>61.78);
  const changed={...fresh,str:50,dex:50,int:165,lightRes:40,fireRes:25,
    slots:{left:two,right:three,amulet:build.slots.amulet},lightFactor:550,castFactor:250};
  assert.equal(rankSpark(changed,[two,three,one]).best,null);
  const newer={...three,id:"new",light:45,cast:40,life:75};
  const upgrade=rankSpark(changed,[newer]).best;
  assert.equal(upgrade.dps,+(6000*(1+5*build.lightShare/550)*255/250).toFixed(2));
  assert.equal(upgrade.lifeDelta,75);
  assert.deepEqual(upgrade.slots,{right:"new"});
});

test("rejects missing data, contradictory duplicates, invalid or ambiguous prices and levels",()=>{
  assert.throws(()=>rankSpark({...build,critChance:0.1/0},listings),TypeError);
  assert.throws(()=>rankSpark({...build,lightFactor:0},listings),TypeError);
  assert.throws(()=>rankSpark({...build,castFactor:14},listings),TypeError);
  assert.throws(()=>rankSpark({...build,gemLevel:null},listings),TypeError);
  assert.throws(()=>rankSpark({...build,slots:{}},listings),TypeError);
  assert.throws(()=>rankSpark({...build,slots:{...build.slots,left:one,right:one}},listings),TypeError);
  assert.throws(()=>rankSpark({...build,gold:undefined},listings),TypeError);
  for (const bad of [{gold:null},{gold:undefined},{gold:1.2},{gold:build.gold+1},{ex:0},{ex:build.ex+1},{ex:"1"},
    {ex:NaN},{level:undefined},{level:build.level+1},{id:" "},{issues:["uncertain"]},{cast:null},{str:"20"}]) {
    assert.equal(rankSpark(build,[{...two,...bad}]).best,null);
  }
  const r=rankSpark(build,[two,{...two,lines:["different metadata only"]}]);
  assert.equal(r.rejected.duplicate,1);
  assert.deepEqual(r.best.slots,{left:"two"});
  assert.equal(rankSpark(build,[two,{...two,ex:8},two]).best,null);
  assert.equal(rankSpark(build,[{...two,gold:null},two]).best,null);
  assert.equal(rankSpark(build,[{...one,lightRes:-90}]).keepChoir,null);
  assert.equal(rankSpark({...build,gemLevel:24},[amulet]).rejected.gem,1);
});

test("requires a feasible route, including the intermediate attribute requirements",()=>{
  const req={...build,str:30,int:30,minStr:30,minInt:30,
    slots:{left:{str:5},right:{int:5},amulet:{}}};
  // Neither ring can be removed first without losing a requirement.
  const onBoth=[{...one,int:2,str:3},{...two,int:3,str:2}];
  assert.equal(rankSpark(req,onBoth).best,null);
  // An all-attributes amulet can bridge the gap.
  const upgrade=rankSpark(req,[...onBoth,{...amulet,all:3}]).best;
  assert.equal(upgrade.order[0],"amulet");
  assert.equal(upgrade.str,33);
  assert.equal(upgrade.int,33);
  // Same attribute totals with either layout, only one layout can be equipped.
  const swapped=rankSpark(req,[{...one,str:4,int:5},{...two,str:2,int:2}]).best;
  assert.deepEqual(swapped.slots,{right:"one",left:"two"});
  assert.deepEqual(swapped.order,["right","left"]);
});
