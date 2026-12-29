// One axis per option. Each observation on an axis is a complete alternative
// for the disputed fields. Never form a cross product *within* an observation.
const name=v=>typeof v==="string"&&/^[a-zA-Z0-9._-]{1,48}$/.test(v)&&
  !["constructor","prototype","__proto__"].includes(v);
const assert=(ok,why)=>{if(!ok)throw new TypeError(why)};
const valid=n=>Number.isFinite(n)&&Math.abs(n)<=1e9;
const limit=4096;

export function decisionSchema(z){
  const key=z.string().refine(name);
  const number=z.number().min(-1e9).max(1e9);
  const fields=z.record(key,number.nullable()).refine(v=>Object.keys(v).length<=32);
  const range=z.object({field:key,min:number.int(),max:number.int()}).strict();
  const option=z.object({id:key,values:fields.optional(),blocked:z.boolean().optional(),
    variants:z.array(fields).min(1).max(32).optional(),range:range.optional()}).strict();
  const constraint=z.object({field:key,min:number.optional(),max:number.optional()}).strict();
  return z.object({
    options:z.array(option).min(1).max(64),weights:z.record(key,number),
    constraints:z.array(constraint).max(32).optional(),minScore:z.number().optional(),
    tieMargin:z.number().nonnegative().optional(),maxScenarios:z.number().int().min(1).max(limit).optional()
  }).strict();
}

function keys(row){
  assert(row&&typeof row==="object"&&!Array.isArray(row)&&Object.keys(row).length<=32&&
    Object.entries(row).every(([k,n])=>name(k)&&(n===null||valid(n))),"Expected numeric fields");
  return Object.keys(row).sort();
}

function axis({id,values={},variants,range}){
  const fixed=keys(values);
  if(range){
    const {field,min,max}=range;
    assert(!variants&&name(field)&&[min,max].every(n=>valid(n)&&Number.isInteger(n))&&min<=max,
      "Expected a single ordered integer range");
    // Keep ranges lazy until the product of all dimensions is within budget.
    return {id,fields:[field],size:max-min+1,start:min,
      at:i=>({...values,[field]:min+i}),known:k=>k===field||valid(values[k])};
  }
  if(!variants)return {id,fields:fixed,size:1,at:()=>({...values}),known:k=>valid(values[k])};
  assert(Array.isArray(variants)&&variants.length&&variants.length<=32,"Invalid variant count");
  const fields=keys(variants[0]);
  assert(fields.length&&variants.every(v=>keys(v).join(",")===fields.join(",")),
    "Each variant must replace the same fields together");
  const rows=variants.map(v=>({...values,...v}));
  const changed=fields.filter(k=>rows.some(row=>row[k]!==rows[0][k]));
  return {id,fields:changed,size:rows.length,at:i=>({...rows[i]}),known:k=>rows.every(r=>valid(r[k]))};
}

function scoring({weights,constraints=[],minScore,tieMargin=0}){
  const fields=keys(weights);
  assert(fields.some(k=>weights[k]!==0)&&fields.every(k=>valid(weights[k]))&&
    Number.isFinite(tieMargin)&&tieMargin>=0&&(minScore===undefined||Number.isFinite(minScore)),
    "Expected nonzero weights and finite score limits");
  assert(Array.isArray(constraints)&&constraints.length<=32&&constraints.every(({field,min,max})=>
    name(field)&&(min!==undefined||max!==undefined)&&(min===undefined||valid(min))&&
    (max===undefined||valid(max))&&!(min>max)),"Expected numeric bounds");
  const scored=fields.filter(k=>weights[k]!==0);
  const required=new Set([...scored,...constraints.map(c=>c.field)]);
  const below=(a,b)=>a<b&&b-a>Math.max(Math.abs(a),Math.abs(b))*Number.EPSILON;
  function evaluate(id,values){
    if(constraints.some(({field,min,max})=>below(values[field],min)||below(max,values[field])))return;
    // Both integer factors fit in a Number, but a product can reach 10^18.
    // Convert before multiplication so even unit differences survive.
    if(scored.every(k=>Number.isInteger(weights[k])&&Number.isInteger(values[k]))){
      const score=scored.reduce((sum,k)=>sum+BigInt(weights[k])*BigInt(values[k]),0n);
      if(minScore!==undefined&&score<minScore)return;
      return {id,score,tolerance:0};
    }
    // Compensate for lost low bits across many decimal terms.
    let sum=0,correction=0,magnitude=0;
    for(const field of scored){
      const term=weights[field]*values[field],next=sum+term;
      correction+=Math.abs(sum)>=Math.abs(term)?(sum-next)+term:(term-next)+sum;
      sum=next;
      magnitude+=Math.abs(term);
    }
    const score=sum+correction,tolerance=magnitude*Number.EPSILON;
    if(minScore!==undefined&&score+tolerance<minScore)return;
    return {id,score,tolerance};
  }
  function choose(items){
    const scores=items.filter(Boolean);
    if(!scores.length)return [];
    const best=scores.reduce((a,b)=>a.score>b.score?a:b);
    return scores.filter(s=>typeof best.score==="bigint"&&typeof s.score==="bigint"?
      best.score-s.score<=tieMargin:
      Number(best.score)-Number(s.score)<=tieMargin+best.tolerance+s.tolerance).map(s=>s.id).sort();
  }
  return {required,evaluate,choose};
}

// Hold every other axis fixed. Count contexts in which this observation
// changes the outcome. Thresholds are the first integers after a change.
function influence(axes,outcomes){
  const review=[];
  for(const {id,fields,size,stride,start} of axes){
    if(size===1)continue;
    const thresholds=new Set();
    let changes=0;
    for(let block=0;block<outcomes.length;block+=stride*size){
      for(let offset=0;offset<stride;offset++){
        let changed=false;
        for(let v=1;v<size;v++){
          const i=block+offset+v*stride;
          if(outcomes[i]===outcomes[i-stride])continue;
          changed=true;
          if(start!==undefined)thresholds.add(start+v);
        }
        if(changed)changes++;
      }
    }
    if(changes)review.push({id,fields,changes,contexts:outcomes.length/size,
      ...(thresholds.size?{thresholds:[...thresholds].sort((a,b)=>a-b).slice(0,16)}:{}),
      ...(thresholds.size>16?{moreThresholds:thresholds.size-16}:{})});
  }
  return review.sort((a,b)=>b.changes/b.contexts-a.changes/a.contexts);
}

// rank is an optional trusted JS callback, never supplied through MCP. It
// returns a decision identifier (possibly a whole plan), or null for no plan.
export async function analyzeDecision(args,rank){
  const {options,maxScenarios=512}=args;
  assert(Array.isArray(options)&&options.length&&options.length<=64&&options.every(o=>name(o.id))&&
    new Set(options.map(o=>o.id)).size===options.length,"Expected distinct option IDs");
  assert(Number.isInteger(maxScenarios)&&maxScenarios>=1&&maxScenarios<=limit,"Invalid scenario limit");
  const empty={winner:null,scenarios:0,possible:[],review:[]};
  const blocked=options.filter(o=>o.blocked).map(o=>o.id);
  if(blocked.length)return {...empty,state:"blocked",blocked};
  const model=rank?null:scoring(args);
  const axes=options.map(axis);
  const missing=[];
  let scenarios=1;
  for(const a of axes){
    const fields=[...(model?.required??Object.keys(a.at(0)))].filter(k=>!a.known(k));
    if(fields.length)missing.push({id:a.id,fields});
    a.stride=scenarios;
    if(a.size>maxScenarios/scenarios)return {...empty,state:"unknown",reason:"scenario-limit"};
    scenarios*=a.size;
  }
  if(missing.length)return {...empty,state:"unknown",reason:"missing-fields",missing};
  // Each option depends only on its own axis. Score once per observation
  // after checking the scenario budget. Custom rankers still see fresh rows.
  if(model)for(const a of axes)a.scores=Array.from({length:a.size},(_,i)=>model.evaluate(a.id,a.at(i)));
  const outcomes=[],possible=new Set();
  let tied=0,none=0;
  for(let i=0;i<scenarios;i++){
    const index=a=>Math.floor(i/a.stride)%a.size;
    let chosen;
    if(rank){
      const rows=axes.map(a=>({id:a.id,values:a.at(index(a))}));
      const result=await rank(rows);
      assert(result===null||typeof result==="string"&&result.length>0,"Invalid decision result");
      chosen=result===null?[]:[result];
    }else chosen=model.choose(axes.map(a=>a.scores[index(a)]));
    if(chosen.length>1)tied++;
    if(!chosen.length)none++;
    for(const id of chosen)possible.add(id);
    outcomes.push(JSON.stringify(chosen));
  }
  const review=influence(axes,outcomes);
  const state=review.length?"sensitive":tied?"tie":none?"none":"stable";
  return {state,scenarios,winner:state==="stable"?[...possible][0]:null,possible:[...possible].sort(),
    tied,none,review};
}
