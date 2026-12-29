// Client-only workflow over one live connection. Every actual RPC is sent
// through the task meter. Only the server can classify, guard and move items.
import {z} from "./.work/source/node_modules/zod/index.js";
import {inventorySchema} from "./inventory.mjs";
import {transferGestures} from "./flow.mjs";

const pixel=z.number().int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const {request}=inventorySchema(z,crop,true,transferGestures);
const input=request.pick({scheme:true,language:true,name:true,ticket:true,empty:true,emptyRegion:true,
  confirmEmpty:true,rules:true,watch:true,keep:true,skip:true,footprints:true,timeoutMs:true,
  routes:true,useRoutes:true,gesture:true,alternates:true,space:true})
  .required({rules:true,watch:true}).extend({chunkSize:request.shape.maxItems})
  .refine(a=>!!a.name!==!!a.ticket&&(!a.ticket||!(a.empty||a.emptyRegion||a.confirmEmpty))&&
    !(a.empty&&a.emptyRegion)&&(a.useRoutes?!a.routes:a.routes?.length>0));
const token=request.shape.ticket.unwrap(),tab=request.shape.name.unwrap();
const cell=z.number().int().min(1).max(256),ids=z.array(cell).max(256);
const survey=z.object({ticket:token,groups:z.record(tab,ids),held:ids,review:ids,unread:ids,
  protected:ids,uncertain:ids.optional(),ambiguous:ids.optional(),missingTabs:z.array(tab).optional(),
  atlas:z.array(z.object({id:cell,reason:z.string(),title:z.string().optional()})).max(64)});
const distinct=a=>new Set(a).size===a.length;
const present=fields=>Object.fromEntries(Object.entries(fields).filter(([,v])=>
  v!==undefined&&(!Array.isArray(v)||v.length)));

// chunkSize bounds each execute RPC. The original verified groups (at most
// 64 items) bound the entire operation, including all single-use resumes.
export async function sortInventory(call,args,{cancelled=()=>false}={}){
  const parsed=input.safeParse(args);
  if(!parsed.success)return {error:"Invalid inventory_sort arguments. Supply a layout name or ticket, watch, rules and routes or useRoutes."};
  const {scheme,language,space,gesture,alternates,chunkSize,...scan}=parsed.data;
  const common=present({scheme,language,compact:true});
  const start=performance.now(),metrics={rpc:0,resumes:0};
  const pending=new Set(),unresolved=new Set(),seen=new Set();
  let items=0,held,atlas,missingTabs,exceptions,rerouted;
  const finish=(state,extra={})=>({result:present({state,items,held,atlas,missingTabs,
    unresolved:[...new Set([...unresolved,...pending])],exceptions,rerouted,...extra,
    metrics:present({...metrics,elapsedMs:Math.round(performance.now()-start)})})});
  const stop=(reason,uncertain=false)=>finish("stopped",{reason,uncertain});
  async function send(fields){
    metrics.rpc++;
    if(fields.resume)metrics.resumes++;
    const reply=await call({name:"game_inventory",args:{...common,...fields}});
    if(reply?.error||!reply?.result)throw Error("Inventory call failed");
    return reply.result;
  }
  let executing=false;
  try{
    if(cancelled())return stop("cancelled");
    let read=await send({mode:"sort",...scan,preview:false});
    // At most one interrupted observation can reuse its verified prefix.
    // A transfer stop, even one offering a token, needs a human decision.
    if(read.state==="stopped"&&!read.uncertain&&read.diagnostics?.code==="capture_failed"&&
       ["baseline","tooltip","restore"].includes(read.diagnostics.stage)&&
       Number.isInteger(read.diagnostics.completed)&&read.diagnostics.completed>0&&
       token.safeParse(read.resume).success&&!cancelled()){
      seen.add(read.resume);
      read=await send({mode:"sort",resume:read.resume});
    }
    if(cancelled())return stop("cancelled");
    if(read.state!=="triaged"){
      if(!["need_empty","review","stopped"].includes(read.state))return stop("invalid_survey");
      return finish(read.state,{reason:read.reason,review:read.review,diagnostics:read.diagnostics,
        resume:!read.uncertain&&token.safeParse(read.resume).success&&!seen.has(read.resume)?read.resume:undefined});
    }
    const s=survey.parse(read);
    if(seen.has(s.ticket)||s.ticket===scan.ticket)return stop("stale_ticket");
    seen.add(s.ticket);
    ({held,atlas,missingTabs}=s);
    metrics.verified=read.metrics?.verified;
    metrics.hoverProofs=read.memory?.hoverProofs;
    const blocked=new Set([...held,...s.protected,...(scan.skip??[])]);
    for(const id of [...s.review,...s.unread,...(s.uncertain??[]),...(s.ambiguous??[]),...atlas.map(r=>r.id)])
      unresolved.add(id);
    const moves=Object.values(s.groups).flat();
    if(moves.length>64||!distinct(moves)||moves.some(id=>blocked.has(id)||unresolved.has(id))||
        scan.routes&&Object.keys(s.groups).some(t=>!scan.routes.some(r=>r.tab===t)))return stop("invalid_groups");
    if(!moves.length)return finish(unresolved.size?"review":"empty",{ticket:s.ticket});
    for(const id of moves)pending.add(id);
    let next=present({mode:"execute",ticket:s.ticket,readyOnly:true,space,gesture,alternates,maxItems:chunkSize});
    let deferred=[];
    while(pending.size){
      if(cancelled())return stop("cancelled");
      executing=true;
      const out=await send(next);
      if(["review","empty"].includes(out.state)&&!next.resume&&!out.uncertain)
        return finish(out.state,{ticket:out.ticket===s.ticket?s.ticket:undefined,blocked:out.blocked});
      const prior=pending.size,done=ids.parse(out.done),all=ids.parse(out.deferred??[]);
      // done counts only this chunk. deferred, exceptions and rerouted are cumulative.
      const advanced=[...done,...all.slice(deferred.length)];
      if(out.items!==done.length||!distinct(advanced)||advanced.some(id=>!pending.has(id))||
         deferred.some((id,i)=>all[i]!==id)||advanced.length>(chunkSize??64))return stop("invalid_progress",true);
      for(const id of advanced)pending.delete(id);
      deferred=all;
      for(const id of [...deferred,...ids.parse(out.unresolved??[])])unresolved.add(id);
      items+=done.length;
      for(const field of ["surveyProofs","restoredProofs","alternatePoints","aimVerified","verificationMs"]){
        const n=out.metrics?.[field];
        if(Number.isFinite(n)&&n>0)metrics[field]=(metrics[field]??0)+n;
      }
      exceptions=out.exceptions;
      rerouted=out.rerouted;
      if(out.state==="stopped"||out.uncertain!==undefined&&out.uncertain!==false)
        return finish("stopped",{cell:out.cell,uncertain:out.uncertain!==false,diagnostics:out.diagnostics,
          resume:!cancelled()&&out.uncertain===false&&token.safeParse(out.resume).success&&!seen.has(out.resume)?
            out.resume:undefined});
      if(out.state==="complete"||out.state==="partial"){
        if(pending.size)return stop("incomplete_result",true);
        return finish(unresolved.size?"partial":out.state);
      }
      if(out.state!=="paused"||advanced.length!==chunkSize||pending.size>=prior||!pending.size||out.pending!==pending.size||
          !token.safeParse(out.resume).success||seen.has(out.resume))return stop("invalid_continuation",true);
      seen.add(out.resume);
      next={mode:"execute",resume:out.resume};
    }
  }catch{
    return stop(executing?"unconfirmed_execution":"survey_failed",executing);
  }
}
