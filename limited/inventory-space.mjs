import {scanGrid} from "./inventory-scan.mjs";

// Opt in only for ordinary, non-stacking grids. A size check can withhold
// a move, but never substitutes for the live source and destination guards.
export function spaceSchema(z){
  const coord=z.number().int().min(0).max(32767);
  const cell=z.number().int().min(1).max(256);
  const tab=z.string().regex(/^[a-z][a-z0-9._-]{0,39}$/)
    .refine(s=>!["constructor","prototype","__proto__"].includes(s));
  const grid=z.object({x:coord,y:coord,columns:cell,rows:cell,pitch:z.number().min(18).max(180)}).strict();
  return z.object({tab,grid,empty:z.array(cell).min(2).max(16),fallback:tab.optional()}).strict();
}

function validateGrid({grid:g,empty},box){
  const count=g.columns*g.rows;
  if(count>256||g.x<box.x||g.y<box.y||g.x+Math.round(g.pitch*g.columns)>box.x+box.width||
     g.y+Math.round(g.pitch*g.rows)>box.y+box.height||empty.length<2||new Set(empty).size!==empty.length||
     empty.some(i=>!Number.isInteger(i)||i<1||i>count))
    throw Error("Invalid destination space grid or empty references");
}

export function validateSpace(space,tabs,destination){
  if(new Set(space.map(s=>s.tab)).size!==space.length||space.some(s=>!tabs.some(t=>t.id===s.tab)))
    throw Error("Duplicate or unknown space tab");
  for(const spec of space){
    validateGrid(spec,destination);
    if(spec.fallback===undefined)continue;
    const other=space.find(s=>s.tab===spec.fallback);
    if(!other||other.fallback!==undefined)throw Error("Invalid destination space fallback");
  }
}

// Only an explicit, one-hop alternative is eligible. Selection goes through
// the host's normal tab and source guards. Carry the actual tab and fresh
// observation forward together so the transfer can verify the same strip.
export async function routeSpace({space,tabs,destination,tab,now,footprint,references,select}){
  validateSpace(space,tabs,destination);
  const spec=space.find(s=>s.tab===tab?.id);
  const confirmed=t=>t?.strip&&tabs.find(v=>v.id===t.id)?.strip===t.strip&&
    tabs.every(v=>v.id===t.id||v.strip!==t.strip);
  if(!spec||!confirmed(tab)||now?.strip!==tab.strip)throw Error("Unconfirmed destination space tab");
  const room=await checkSpace(now.frame,destination,spec,footprint,references);
  if(room!=="full"||spec.fallback===undefined)return {room,tab,now};
  const other=tabs.find(t=>t.id===spec.fallback);
  if(!confirmed(other))throw Error("Unconfirmed fallback tab");
  const fresh=await select(other),a=now.frame.data,b=fresh?.frame?.data;
  if(fresh?.strip!==other.strip||!Buffer.isBuffer(b)||
     (a.buffer===b.buffer&&a.byteOffset<b.byteOffset+b.length&&b.byteOffset<a.byteOffset+a.length)||
     fresh.frame.width!==now.frame.width||fresh.frame.height!==now.frame.height)
    throw Error("Fallback tab or frame unconfirmed");
  const target=space.find(s=>s.tab===other.id);
  const result=await checkSpace(fresh.frame,destination,target,footprint,references);
  return {room:result,tab:other,now:fresh};
}

// Pins belong to one execution (including its continuation). Never take
// a second baseline after an item could have landed in the example cells.
export async function checkSpace(frame,destination,spec,{width,height},references){
  validateGrid(spec,destination);
  if(!Number.isSafeInteger(width)||width<1||!Number.isSafeInteger(height)||height<1)
    throw Error("Invalid space footprint");
  const {tab,grid:g,empty}=spec,{columns,rows}=g;
  const key=JSON.stringify([frame.width,frame.height,g.x,g.y,g.pitch,columns,rows,empty]);
  const pin=references.get(tab);
  if(pin===null||pin&&pin.key!==key)return "unknown";
  const witnesses=pin?.witnesses??empty;
  const scan=id=>scanGrid(frame,{...g,empty:{col:1+(id-1)%columns,row:1+Math.floor((id-1)/columns)}});
  let cells=await scan(witnesses[0]);
  const hash=pin?.hash??cells[witnesses[0]-1].hash;
  const live=witnesses.filter(id=>cells[id-1].hash===hash);
  if(!live.length||!pin&&live.length!==witnesses.length){
    references.set(tab,null);
    return "unknown";
  }
  references.set(tab,{key,hash,witnesses:live});
  // A stale or conflicting pin must never authorise a fallback, even when
  // the footprint itself is wider or taller than this grid.
  if(width>columns||height>rows)return "full";
  // The chosen reference may itself have been filled by the last move.
  if(live[0]!==witnesses[0])cells=await scan(live[0]);
  let status="full";
  for(let y=0;y<=rows-height;y++)for(let x=0;x<=columns-width;x++){
    let blocked=false,uncertain=false;
    for(let i=0;i<height&&!blocked;i++)for(let j=0;j<width;j++){
      const cell=cells[(y+i)*columns+x+j];
      if(cell.state==="occupied"){blocked=true;break}
      // Include counters and shadows outside the central occupancy crop.
      if(cell.state!=="empty"||cell.hash!==hash)uncertain=true;
    }
    if(blocked)continue;
    if(!uncertain)return "fits";
    status="unknown";
  }
  return status;
}
