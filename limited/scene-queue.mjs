// A caller supplies every action and its expected visible effect in this call.
// Neither an alias nor a persisted position can supply an input target.
export function queueSchema(z,id,allowInput){
  const label=z.string().trim().min(1).max(160);
  const match=z.object({label,value:label.optional(),id:id.optional()}).strict();
  const delayMs=z.number().int().min(0).max(3000).optional();
  const timeoutMs=z.number().int().min(200).max(5000).optional();
  const variants=[
    z.object({op:z.literal("sample"),delayMs}).strict(),
    z.object({op:z.literal("inspect"),id,delayMs}).strict(),
    z.object({op:z.literal("wait"),expect:match,timeoutMs}).strict()
  ];
  if(allowInput)variants.push(
    z.object({op:z.literal("click"),id,label,expect:match,
      from:z.string().regex(/^[a-f0-9]{24}$/).optional(),timeoutMs}).strict(),
    z.object({op:z.literal("clickNext"),label,expect:match,timeoutMs}).strict()
  );
  return z.array(z.discriminatedUnion("op",variants)).min(1).max(8);
}

// Validate the whole plan before consuming any cursors or moving the pointer.
// The caller names the next control twice. No observed text creates a step.
export function validateChain(steps){
  const labels=new Set(),ids=new Set();
  for(const [index,step] of steps.entries()){
    if(step.op!=="click"&&step.op!=="clickNext")continue;
    const previous=steps[index-1];
    if(step.op==="clickNext"&&
       (!["click","clickNext"].includes(previous?.op)||previous.expect.label!==step.label))
      throw Error("clickNext requires the preceding click's exact expected label");
    const id=step.op==="click"?step.id:previous.expect.id;
    const key=step.label.normalize("NFKC").toLowerCase();
    if(labels.has(key)||ids.has(id))throw Error("Duplicate action target");
    labels.add(key);
    if(id)ids.add(id);
  }
  return true;
}

function hit(view,condition){
  if(view.truncated)return;
  const matches=view.objects.filter(o=>o.label===condition.label);
  if(matches.length===1&&!matches[0].ambiguous&&
     (!condition.id||matches[0].id===condition.id)&&
     (condition.value===undefined||matches[0].value===condition.value))return matches[0];
}

const clickable=o=>o&&!o.ambiguous&&["button","tab"].includes(o.kind)&&o.actions.includes("click")&&
  o.width<=360&&o.height<=180&&o.width*o.height<=32768;
const sameTarget=(a,b)=>a.id===b.id&&a.kind===b.kind&&a.label===b.label&&a.value===b.value&&
  a.x===b.x&&a.y===b.y&&a.width===b.width&&a.height===b.height;

export async function executeSceneQueue(steps,ops){
  const {check,now,wait,read,report,send,canTarget,metrics}=ops;
  const reports=[],attempted=new Set();
  let current,target,context,confirmed;
  const stop=reason=>({state:"stopped",reason,reports,step:reports.length+1,current,target});
  async function observe(op){
    check();
    current=await read(op);
    check();
    return current;
  }
  async function until(step,afterInput){
    const end=now()+(step.timeoutMs??2000);
    let previous;
    do{
      // Leave room for both confirmations even at the 200 ms deadline.
      if(afterInput)await wait(Math.min(100,Math.floor((step.timeoutMs??2000)/4)));
      if(now()>=end)return false;
      await observe();
      if(now()>=end)return false;
      const match=hit(current,step.expect);
      if(match&&(!afterInput||previous))return {previous,match};
      previous=match;
      if(!afterInput)await wait(100);
    }while(now()<end);
    return false;
  }
  // No retry after an attempt, including a failed transport or effect timeout.
  try{
    for(const step of steps){
      target=undefined;
      if(step.delayMs)await wait(step.delayMs);
      if(step.op==="sample"){
        reports.push(await report(await observe(step.op)));
      }else if(step.op==="inspect"){
        await observe();
        const object=current.objects.find(o=>o.id===step.id);
        if(!object||object.ambiguous||current.truncated)return stop("Object unavailable");
        reports.push({state:"inspected",object});
      }else if(step.op==="wait"){
        if(!await until(step,false))return stop("Condition timeout");
        context=step.expect;
        reports.push(await report(current));
      }else if((step.op==="click"||step.op==="clickNext")&&send){
        const chained=step.op==="clickNext";
        const follow=steps[reports.length+1]?.op==="clickNext";
        const id=chained?confirmed.id:step.id;
        for(const action of ["hover","mouse-left"]){
          await observe();
          target=current.objects.find(o=>o.id===id);
          if(!clickable(target)||target.label!==step.label||current.truncated||attempted.has(id)||
            !(chained?sameTarget(confirmed,target):canTarget(target,step)))
            return stop("Target missing, moved or ambiguous");
          if(context&&!hit(current,context))return stop("Previous condition changed");
          // Never interpret disappearance, unreadable text or a pre-existing
          // condition as confirmation of input.
          if(current.objects.some(o=>follow?o.label.toLowerCase()===step.expect.label.toLowerCase():
            o.label===step.expect.label&&
            (step.expect.value===undefined||o.value===step.expect.value)))
            return stop("Effect already visible");
          check();
          if(now()-current.seen>500)return stop("Stale target");
          if(action==="mouse-left"){attempted.add(id);metrics.attempts++}
          await send({action,x:target.x+Math.floor(target.width/2),
            y:target.y+Math.floor(target.height/2)},current.frame);
          check();
          if(action==="hover")await wait(100);
        }
        const effect=await until(step,true);
        if(!effect)return stop("Effect unconfirmed");
        metrics.verified++;
        context=step.expect;
        reports.push(await report(current));
        if(follow){
          // Both effect frames supply the full target identity and position.
          // Check them again before hover and before the next click.
          const {previous,match}=effect;
          target=match;
          if(!clickable(previous)||!clickable(match)||!sameTarget(previous,match))
            return stop("Next target unstable or unavailable");
          confirmed=match;
        }
      }else throw Error("Unsupported queue step");
    }
    return {state:"complete",reports};
  }catch(error){
    if(!metrics.attempts)throw error;
    // Do not return an image from a stale or unfocused window.
    return {state:"stopped",reason:metrics.attempts>metrics.verified?"Input unconfirmed":"Queue interrupted",
      reports:[],step:reports.length+1};
  }
}
