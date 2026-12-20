// Relative tooltip DPS for non-infused Spark. The measured DPS already includes the
// equipped items and current ascendancy. Choir's triggered spell is NOT in this DPS.
const rolls = [[5,93],[6,106],[6,120],[7,135],[8,153],[9,172],[10,193],
  [11,216],[13,242],[14,271],[16,303],[18,338]]; // levels 13–24, see ../staff.ts
const attrs = ["str","dex","int"];
const resists = ["fireRes","coldRes","lightRes"];
const modifiers = [...attrs,...resists,"all","life","cast","light","spell","critBonus","spellLevel"];
const slots = ["left","right","amulet"];
const extended = [...modifiers,"more","crit","extraLight","extraCold","extraFire","extraChaos","regen"];
const currencies = ["ex","chaos","alch"];
const requirements = ["reqStr","reqDex","reqInt"];
const validInt = (n,low=0,high=1e9) => Number.isSafeInteger(n) && n>=low && n<=high;
const validText = s => typeof s==="string" && s.trim()===s && s.length>0 && s.length<=160 && !/[\x00-\x1f]/.test(s);
const round = v => +v.toFixed(2);

function normalize(item, equippedSlot, upgrades) {
  if (!item || typeof item!=="object" || Array.isArray(item)) return;
  if (item.issues!==undefined && (!Array.isArray(item.issues) || item.issues.length)) return;
  if (item.choir!==undefined && typeof item.choir!=="boolean") return;
  const {id,slot,name,level,ex,gold}=item;
  if (equippedSlot) {
    if (slot!==undefined && slot!==(equippedSlot==="left"||equippedSlot==="right" ? "ring" : equippedSlot)) return;
  } else if (!validText(id) || !validText(name) || !(["ring","amulet"].includes(slot)||upgrades&&slot==="staff") ||
      !validInt(level,1,100) || (!upgrades&&!validInt(ex,1)) || !validInt(gold,1)) return;
  if (item.choir && (equippedSlot ?? slot)!=="amulet") return;
  const v={id,slot,name,level,ex,gold,choir:item.choir===true};
  if (upgrades && !equippedSlot) {
    for (const key of [...currencies,...requirements]) {
      v[key]=Object.hasOwn(item,key) ? item[key] : 0;
      if (!validInt(v[key])) return;
    }
    // One listing, one price. Never assume an exchange rate.
    if (currencies.filter(k=>v[k]>0).length!==1) return;
  }
  for (const key of upgrades ? extended : modifiers) {
    // Omitted means an absent modifier. Explicit null/invalid OCR is never zero.
    const n=Object.hasOwn(item,key) ? item[key] : 0;
    if (!validInt(n, resists.includes(key) ? -100 : 0, key==="spellLevel" ? 11 : 1000)) return;
    v[key]=n;
  }
  for (const stat of attrs) v[stat]+=v.all;
  return v;
}

function baseline(b,upgrades) {
  if (!b || !Number.isFinite(b.dps) || b.dps<=0 || !validInt(b.level,1,100) ||
      !validInt(b.ex) || !validInt(b.gold) || (b.gemLevel!==undefined && !validInt(b.gemLevel,13,24)) ||
      ![b.lightFactor,b.castFactor,b.lightShare,b.critChance,b.critBonus].every(Number.isFinite) ||
      b.lightFactor<=0 || b.castFactor<=0 || b.lightShare<0 || b.lightShare>1 ||
      (b.coldFactor!==undefined && (!Number.isFinite(b.coldFactor)||b.coldFactor<=0)) ||
      b.critChance<0 || b.critChance>100 || b.critBonus<0 ||
      !attrs.every(k=>validInt(b[k])) || !resists.every(k=>validInt(b[k],-1000,1000)) ||
      ![b.minStr,b.minDex,b.minInt].every(n=>validInt(n))) throw new TypeError("Invalid Spark baseline");
  const current={}, equippedIds=new Set();
  const keys=upgrades&&b.slots?.staff!==undefined ? [...slots,"staff"] : slots;
  for (const key of keys) {
    current[key]=normalize(b.slots?.[key],key,upgrades);
    if (!current[key]) throw new TypeError("Invalid equipped item: "+key);
    const {id}=current[key];
    if (id!==undefined) {
      if (!validText(id) || equippedIds.has(id)) throw new TypeError("Invalid equipped ID: "+key);
      equippedIds.add(id);
    }
  }
  const total=k=>keys.reduce((n,key)=>n+current[key][k],0);
  if (total("light")+total("spell")>=b.lightFactor || total("cast")>=b.castFactor ||
      total("spell")>=(b.coldFactor??366) ||
      total("critBonus")>b.critBonus || attrs.some(k=>total(k)>b[k]))
    throw new TypeError("Equipped modifiers exceed baseline");
  return current;
}

function delta(item, old, slot, upgrades) {
  const v={slot,id:item.id,ex:item.ex,gold:item.gold,losesChoir:old.choir && !item.choir};
  if (upgrades) {
    v.chaos=item.chaos;
    v.alch=item.alch;
    // A replacement may not supply its own prerequisite attributes.
    v.minStr=item.reqStr+item.str;
    v.minDex=item.reqDex+item.dex;
    v.minInt=item.reqInt+item.int;
  }
  for (const k of upgrades ? extended : modifiers) v[k]=item[k]-old[k];
  return v;
}

// Only keep sets that can actually be equipped in some order without breaking
// attribute requirements after any individual replacement.
function equipOrder(b, changes, str=b.str, dex=b.dex, int=b.int,
                    minStr=b.minStr, minDex=b.minDex, minInt=b.minInt) {
  if (!changes.length) return [];
  for (const change of changes) {
    const s=str+change.str, d=dex+change.dex, i=int+change.int;
    const ms=Math.max(minStr,change.minStr??0),md=Math.max(minDex,change.minDex??0),mi=Math.max(minInt,change.minInt??0);
    if (s<ms || d<md || i<mi) continue;
    const rest=equipOrder(b, changes.filter(v=>v!==change),s,d,i,ms,md,mi);
    if (rest) return [change.slot,...rest];
  }
}

function compare(a,b) {
  return b.dps-a.dps || a.ex-b.ex || a.gold-b.gold ||
    Number(a.losesChoir)-Number(b.losesChoir);
}

// Measured non-infused Spark only. Use the actual roll, sockets and modifiers
// on each staff. The baseline already includes the old weapon and its runes.
// Cold/fire/chaos collectively account for the measured non-lightning share.
// With no such component to calibrate against, estimate a new component using
// the corresponding increased-damage pool relative to lightning.
function damageModel(build,old) {
  const total=k=>Object.values(old).reduce((n,item)=>n+item[k],0);
  const {lightShare,lightFactor,critBase=15,coldFactor=366,fireFactor=coldFactor,chaosFactor=coldFactor}=build;
  if ([fireFactor,chaosFactor].some(n=>!Number.isFinite(n)||n<=total("spell")) ||
      !Number.isFinite(critBase)||critBase<=0||critBase>100 ||
      !validInt(build.chaos)||!validInt(build.alch) ||
      (build.keepChoir!==undefined && typeof build.keepChoir!=="boolean") ||
      (build.minRes!==undefined && (!build.minRes||typeof build.minRes!=="object"||Array.isArray(build.minRes)||
        Object.entries(build.minRes).some(([k,v])=>!resists.includes(k)||!validInt(v,-1000,1000)))))
    throw new TypeError("Invalid upgrade baseline");
  const light=100+total("extraLight"), more=100+total("more");
  const cold=total("extraCold"), fire=total("extraFire"), chaos=total("extraChaos");
  const other=cold*coldFactor+fire*fireFactor+chaos*chaosFactor;
  const scale=other ? (1-lightShare)/other : lightShare/(light*lightFactor);
  const residual=other ? 0 : 1-lightShare;
  const baseRoll=rolls[(build.gemLevel??15)-13];
  const baseCrit=1+build.critChance*build.critBonus/10000;
  return (sum,[a,b])=>{
    const spell=sum("spell");
    const lightning=lightShare*(1+sum("extraLight")/light)*(1+(spell+sum("light"))/lightFactor);
    const secondary=residual*(1+spell/coldFactor)+scale*(
      (cold+sum("extraCold"))*(coldFactor+spell)+(fire+sum("extraFire"))*(fireFactor+spell)+
      (chaos+sum("extraChaos"))*(chaosFactor+spell));
    const critChance=Math.max(0,Math.min(100,build.critChance+critBase*sum("crit")/100));
    const crit=(1+critChance*(build.critBonus+sum("critBonus"))/10000)/baseCrit;
    const ratio=(lightning+secondary)*(a+b)/(baseRoll[0]+baseRoll[1])*
      (1+sum("more")/more)*(1+sum("cast")/build.castFactor)*crit;
    return {ratio,critChance};
  };
}

function compareUpgrades(a,b) {
  // Tie-break deterministically, without valuing one currency in another.
  return b.dps-a.dps || a.ids.length-b.ids.length || a.gold-b.gold ||
    a.cost.chaos-b.cost.chaos || a.cost.ex-b.cost.ex || a.cost.alch-b.cost.alch;
}

// gemLevel includes equipment (15 for the original snapshot). lightShare is a
// fraction, critChance and critBonus are percentages. Factors include the base
// 100 and equipped modifiers. Resistances must be uncapped. lifeDelta is flat
// item life only. best ranks tooltip DPS even when the trigger or defence drops;
// keepChoir additionally preserves the amulet and nonnegative elemental resists.
export function rankSpark(build,items) {
  return build?.upgrades===true ? rankUpgrades(build,items) : rank(build,items,false);
}

// Opt-in for the multi-currency search. No staff candidates are compared
// without a verified current staff. Missing currency budgets are zero.
export function rankUpgrades(build,items) {
  return rank({ex:0,chaos:0,alch:0,...build},items,true);
}

function rank(build,items,upgrades) {
  const old=baseline(build,upgrades);
  const model=upgrades ? damageModel(build,old) : undefined;
  const equipped=new Set(Object.values(old).map(v=>v.id));
  if (!Array.isArray(items) || items.length>1000) throw new RangeError("Expected at most 1000 listings");
  const rejected={invalid:0,conflict:0,duplicate:0,level:0,budget:0,stats:0,gem:0,order:0};
  if (upgrades) Object.assign(rejected,{resists:0,choir:0,missingStaff:0});
  const ids=new Map();
  for (const row of items) {
    if (!validText(row?.id)) { rejected.invalid++; continue; }
    const item=normalize(row,undefined,upgrades);
    if (!ids.has(row.id)) ids.set(row.id,item);
    else if (JSON.stringify(ids.get(row.id))!==JSON.stringify(item)) {
      // A stale price or incomplete conflicting copy invalidates the whole ID.
      ids.set(row.id,undefined);
      rejected.conflict++;
    } else rejected.duplicate++;
  }
  const rings=[], amulets=[], staves=[];
  for (const id of [...ids.keys()].sort()) {
    const item=ids.get(id);
    if (!item || equipped.has(id)) { rejected.invalid++; continue; }
    if (item.level>build.level) { rejected.level++; continue; }
    if (item.ex>build.ex || item.gold>build.gold || upgrades&&(item.chaos>build.chaos||item.alch>build.alch)) {
      rejected.budget++; continue;
    }
    if (item.slot==="ring") rings.push(item);
    else if (item.slot==="staff") {
      if (!old.staff) { rejected.missingStaff++; continue; }
      staves.push(delta(item,old.staff,"staff",true));
    } else if (upgrades && old.amulet.choir && build.keepChoir!==false && !item.choir) rejected.choir++;
    else amulets.push(delta(item,old.amulet,"amulet",upgrades));
  }
  // Avoid silently truncating the candidate space on overly broad queries.
  if ((rings.length+1)**2*(amulets.length+1)*(staves.length+1)>5e6) throw new RangeError("Narrow the market filters");
  const options=[];
  let compared=0, keepChoir=null;
  const gem=build.gemLevel ?? 15;
  const [baseMin,baseMax]=rolls[gem-13];
  const crit=build.critChance/10000; // converts both crit percentages to fractions
  const maxResults=upgrades ? 5 : 3;
  const compareResults=upgrades ? compareUpgrades : compare;
  function consider(changes,altRight,altLeft) {
    const sum=k=>changes.reduce((total,j)=>total+j[k],0);
    const ex=sum("ex"), gold=sum("gold");
    if (ex>build.ex || gold>build.gold) { rejected.budget++; return; }
    const chaos=upgrades ? sum("chaos") : 0, alch=upgrades ? sum("alch") : 0;
    if (upgrades && (chaos>build.chaos || alch>build.alch)) { rejected.budget++; return; }
    const str=build.str+sum("str"), dex=build.dex+sum("dex"), int=build.int+sum("int");
    if (str<build.minStr || dex<build.minDex || int<build.minInt) { rejected.stats++; return; }
    if (upgrades && build.minRes && resists.some(k=>build[k]+sum(k)<build.minRes[k])) {
      rejected.resists++; return;
    }
    const gemLevel=gem+sum("spellLevel"), roll=rolls[gemLevel-13];
    if (!roll) { rejected.gem++; return; }
    let order=equipOrder(build,changes);
    if (!order && altRight && altLeft) {
      // Only a two-ring set has another possible assignment with the same totals.
      changes=[altRight,altLeft,...changes.slice(2)];
      order=equipOrder(build,changes);
    }
    if (!order) { rejected.order++; return; }
    compared++;
    let ratio,critChance;
    if (model) ({ratio,critChance}=model(sum,roll));
    else {
      // Reproduce the original jewellery calibration, including its 1.1
      // weight for the maximum lightning roll.
      const [a,b]=roll;
      const spell=sum("spell");
      const lightning=(a+1.1*b)/(baseMin+1.1*baseMax)*(1+(sum("light")+spell)/build.lightFactor);
      const cold=(a+b)/(baseMin+baseMax)*(1+spell/(build.coldFactor??366));
      ratio=(lightning*build.lightShare+cold*(1-build.lightShare))*
        (1+sum("cast")/build.castFactor)*(1+crit*(build.critBonus+sum("critBonus")))/
        (1+crit*build.critBonus);
    }
    const dps=round(build.dps*ratio);
    if (!(dps>round(build.dps)) || !Number.isFinite(dps)) return;
    if (upgrades && options.length===maxResults && dps<options.at(-1).dps) return;
    const result={dps,gainPct:round((ratio-1)*100),ex,gold,
      slots:Object.fromEntries(changes.map(v=>[v.slot,v.id])),order,str,dex,int,
      fireRes:build.fireRes+sum("fireRes"),coldRes:build.coldRes+sum("coldRes"),
      lightRes:build.lightRes+sum("lightRes"),lifeDelta:sum("life"),
      losesChoir:changes.some(v=>v.losesChoir)};
    if (upgrades) {
      const regenDelta=sum("regen"),castDelta=sum("cast");
      const warnings=[];
      if (gemLevel>gem || castDelta>0) warnings.push("check-sustain");
      if (regenDelta<0) warnings.push("lower-mana-regen");
      if (result.lifeDelta<0) warnings.push("lower-flat-life");
      if (critChance<build.critChance) warnings.push("lower-crit-chance");
      if (result.losesChoir) warnings.push("loses-choir");
      if (resists.some(key=>result[key]<build[key])) warnings.push("lower-resists");
      Object.assign(result,{ids:order.map(k=>result.slots[k]),cost:{ex,chaos,alch,gold},
        gemLevel,critChance:round(critChance),regenDelta,castDelta,warnings});
    } else if (!result.slots.amulet && resists.every(key=>result[key]>=0) &&
        (!keepChoir || compare(result,keepChoir)<0)) keepChoir=result;
    options.push(result);
    options.sort(compareResults);
    if (options.length>maxResults) options.pop();
  }

  const left=rings.map(v=>delta(v,old.left,"left",upgrades));
  const right=rings.map(v=>delta(v,old.right,"right",upgrades));
  for (const staff of [null,...staves]) for (const amulet of [null,...amulets]) {
    const extra=[staff,amulet].filter(Boolean);
    if (extra.length) consider(extra);
    for (let i=0;i<rings.length;i++) {
      consider([left[i],...extra]);
      consider([right[i],...extra]);
      for (let j=i+1;j<rings.length;j++) {
        const [l,r]=rings[i].str>=rings[j].str ? [i,j] : [j,i];
        consider([right[r],left[l],...extra],right[l],left[r]);
      }
    }
  }
  if (upgrades) return {best:options[0]??null,top:options,compared,rejected};
  return {best:options[0] ?? null,keepChoir,options,compared,rejected};
}
