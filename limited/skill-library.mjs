// Only these observation templates travel between games. Route bindings, text
// from the screen and input permissions stay outside the catalogue.
const catalogue={
  read_resources:{
    genre:"generic",
    observe:["Pair each counter with a resource icon or label.","Read stock, capacity and rate separately."],
    verify:"Match the same labels on a second frame. Leave ambiguous values unknown."
  },
  inspect_equipment:{
    genre:"arpg",
    observe:["Identify the equipped slot and active set.","Separate base stats, modifiers and requirements."],
    verify:"The slot and item heading must agree on the equipment panel and tooltip."
  },
  search_market:{
    genre:"arpg",
    observe:["Read the active filters and currency.","Match each offer to its modifiers, price and fees."],
    verify:"Recheck that the same offer and total price remain visible before reporting it."
  },
  inspect_skill_tree:{
    genre:"arpg",
    observe:["Identify the active tree and unspent points.","Trace connections from allocated nodes."],
    verify:"Check the node tooltip for prerequisites and cost. Keep previews separate from allocations."
  },
  detect_production_idle:{
    genre:"rts",
    observe:["Identify the selected producer and queue.","Compare progress, queue slots and status across frames."],
    verify:"Report idle only for a ready producer with an empty queue. Flag paused or blocked states separately."
  },
  inspect_unit:{
    genre:"rts",
    observe:["Read the selection count and unit type.","Pair health, upgrades and status with the selected portrait."],
    verify:"The selection must remain stable. Distinguish group totals from individual stats."
  }
};

export const skillNames=Object.freeze(Object.keys(catalogue));

// Aggregate counts only influence order. A successful route in another game
// never verifies the skill on the current screen.
function counters(history){
  if(!Array.isArray(history)||history.length>skillNames.length)throw Error("Invalid skill history");
  const rows=new Map();
  for(const entry of history){
    const {skill,games,attempts,successes}=entry??{};
    if(!skillNames.includes(skill)||rows.has(skill)||![games,attempts,successes].every(Number.isSafeInteger)||
       games<1||games>attempts||successes<0||successes>attempts)
      throw Error("Invalid skill history");
    rows.set(skill,{games,attempts,successes});
  }
  return rows;
}

export function suggestSkills({genre="generic",skill,limit=3}={},history=[]){
  if(!["generic","arpg","rts"].includes(genre)||(skill!==undefined&&!skillNames.includes(skill))||
     !Number.isInteger(limit)||limit<1||limit>skillNames.length)throw Error("Invalid skill query");
  const rows=counters(history);
  // Smooth sparse histories with one success and one failure. Break ties by
  // breadth of experience, then stable catalogue order.
  const score=({successes=0,attempts=0}={})=>(successes+1)/(attempts+2);
  const suggestions=skillNames.filter(name=>skill===undefined||name===skill)
    .filter(name=>genre==="generic"||["generic",genre].includes(catalogue[name].genre))
    .sort((a,b)=>score(rows.get(b))-score(rows.get(a))||(rows.get(b)?.games??0)-(rows.get(a)?.games??0))
    .slice(0,limit).map(name=>{
      const {observe,verify}=catalogue[name],stats=rows.get(name);
      return {skill:name,observe:[...observe],verify,...(stats?{stats}:{})};
    });
  return {suggestions};
}
