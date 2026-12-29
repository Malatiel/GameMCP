// One private survey per connection. Only a new, independently approved move
// can look up an old visual check. No tickets, destinations, frames or gestures.
import {hashRegion} from "./inventory-scan.mjs";
import {matchesProofSource,matchesHoverProof} from "./inventory-proof.mjs";

const slotsOf=m=>m.slots??[m.id];
const same=(a,b)=>a?.length===b.length&&b.every((v,i)=>a[i]===v);
const context=s=>JSON.stringify([s.scope,s.origin,s.cache.scope,s.cache.layout,s.cache.controls,s.cache.tabs]);
const regionsOf=(s,slots)=>slots.map(id=>{
  const c=s.cells[id-1];
  return hashRegion(s.grid,c.col,c.row);
});

export function aimMemory(clock){
  let state,timer;
  function clear(){clearTimeout(timer);state=undefined}
  function valid(s){
    if(!state)return false;
    const age=clock()-state.at;
    if(age<0||age>=180000||state.revision!==s.revision||context(s)!==state.context){
      clear();
      return false;
    }
    return true;
  }
  function start(s,moves){
    clear();
    const entries=new Map();
    for(const move of moves){
      const slots=slotsOf(move);
      // Prefer the normal anchor. A different point must itself have
      // observed the entire same, reviewed rectangle without occlusion.
      const cell=slots.map(id=>s.cells[id-1]).find(c=>c.aimProof&&same(c.aimSlots,slots));
      if(cell)entries.set(move.id,{id:cell.id,proof:cell.aimProof,slots:[...slots],category:move.category});
    }
    if(!entries.size)return;
    state={at:s.at,context:context(s),revision:s.revision,entries};
    timer=setTimeout(clear,Math.max(1,180000-(clock()-s.at))).unref();
  }
  function restore(s,before){
    if(!valid(s))return 0;
    for(const [id,entry] of state.entries){
      if(!entry.slots.every(n=>s.cells[n-1]?.state==="occupied")||
          !matchesProofSource(entry.proof,{before,regions:regionsOf(s,entry.slots)}))
        state.entries.delete(id);
    }
    return state.entries.size;
  }
  function choose(s,m){
    if(!valid(s))return;
    const entry=state.entries.get(m.id);
    if(!entry||!same(entry.slots,slotsOf(m))||entry.category!==m.category)return;
    const regions=regionsOf(s,entry.slots);
    const current=()=>valid(s)&&state.entries.get(m.id)===entry;
    return {cell:s.cells[entry.id-1],current,proof:entry.proof,
      verify:frames=>current()&&matchesHoverProof(entry.proof,{...frames,regions})};
  }
  function discard(m){
    if(!state)return;
    for(const [id,entry] of state.entries)
      if(slotsOf(m).some(n=>entry.slots.includes(n)))state.entries.delete(id);
    if(!state.entries.size)clear();
  }
  // Only a commit from this same checked observation can advance the pin.
  function committed(s,revision){if(valid(s))state.revision=revision}
  return {start,restore,choose,discard,committed,clear};
}

// Keep a possible tap out of automatic recovery, including when a new
// observation has no matching aim proof. A partially cleared footprint
// remains blocked until its whole rectangle is seen empty on this grid.
export function pendingTransfers(){
  const key=s=>JSON.stringify([s.scope,s.cache.scope,s.cache.layout.grid]);
  let scope,blocked=[];
  function clear(){scope=undefined;blocked=[]}
  function select(s){
    if(scope!==key(s)){clear();scope=key(s)}
  }
  function hold(s,m){
    select(s);
    const slots=slotsOf(m);
    if(!blocked.some(a=>same(a,slots)))blocked.push([...slots]);
  }
  function review(s){
    select(s);
    blocked=blocked.filter(slots=>slots.some(id=>s.cells[id-1].state!=="empty"));
    return [...new Set(blocked.flat())].filter(id=>s.cells[id-1].occupied);
  }
  return {hold,review,clear};
}
