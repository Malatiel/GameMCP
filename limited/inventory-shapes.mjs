const positive=n=>Number.isSafeInteger(n)&&n>0;
const opposite={left:"right",right:"left",top:"bottom",bottom:"top"};
const sides=Object.keys(opposite);

// Keep even the in-grid part of a bad claim. A right-edge overflow must
// never wrap into the next row or free an overlapping item for transfer.
function rectangle({columns,rows},{cell,width,height}){
  const slots=new Set(),shape={cell,width,height};
  if(!positive(cell)||cell>columns*rows)return {shape,slots,invalid:true};
  const across=columns-(cell-1)%columns,down=rows-Math.floor((cell-1)/columns);
  const w=positive(width)?Math.min(width,across):1;
  const h=positive(height)?Math.min(height,down):1;
  for(let y=0;y<h;y++)for(let x=0;x<w;x++)slots.add(cell+y*columns+x);
  return {shape,slots,invalid:w!==width||h!==height};
}

// A rectangular item extending through a hidden side would occupy the entire
// next strip. One proven break anywhere along it rules out that extension.
function outside({columns,rows},slots,side){
  const adjacent=[];
  for(const id of slots){
    if(side==="left"&&(id-1)%columns===0||side==="right"&&id%columns===0||
       side==="top"&&id<=columns||side==="bottom"&&id>(rows-1)*columns)return [];
    const next=id+(side==="left"?-1:side==="right"?1:side==="top"?-columns:columns);
    if(!slots.has(next))adjacent.push(next);
  }
  return adjacent;
}

// Geometry only. Classification and protection apply to the entire item
// after this pass. Matching titles, icons or adjacency alone prove nothing.
export function resolveFootprints({grid,cells,readings,footprints=[],skip=[]}){
  const byId=new Map(cells.map(c=>[c.id,c])),blocked=new Set(skip);
  const claims=new Map(),reports=new Map(),owners=new Map();
  const claim=shape=>{
    const key=JSON.stringify([shape.cell,shape.width,shape.height]);
    if(!claims.has(key))claims.set(key,rectangle(grid,shape));
    return claims.get(key);
  };
  for(const shape of footprints)claim(shape).explicit=true;
  for(const {id,state,highlight,hidden=[]} of readings){
    if(reports.has(id)||state==="unread")blocked.add(id);
    const group=highlight?claim(highlight):null;
    if(group&&!group.slots.has(id)){
      group.invalid=true;
      if(positive(id)&&id<=grid.columns*grid.rows)group.slots.add(id);
    }
    if(group){
      if(!Array.isArray(hidden)||hidden.length>sides.length||new Set(hidden).size!==hidden.length||
         !hidden.every(side=>sides.includes(side)))group.invalid=true;
      // Only sides hidden on every independent observation need a witness.
      else if(!group.explicit)group.hidden=(group.hidden??sides).filter(side=>hidden.includes(side));
    }
    reports.set(id,group);
  }

  // Every shared cell invalidates both rectangles. Delay emission until
  // all overlaps are known, including chains and out-of-shape reporters.
  for(const group of claims.values())for(const id of group.slots){
    const prior=owners.get(id),part=byId.get(id);
    if(prior)prior.invalid=group.invalid=true;
    owners.set(id,group);
    if(!part?.occupied||part.state&&part.state!=="occupied"||blocked.has(id)||
       !reports.has(id)||!group.explicit&&reports.get(id)!==group)group.invalid=true;
  }
  const held=new Set(),detected=[],confirmed=new Set(),pending=new Map();
  for(const group of claims.values()){
    const edges=(group.hidden??[]).map(side=>({side,ids:outside(grid,group.slots,side)}))
      .filter(edge=>edge.ids.length);
    if(edges.length)pending.set(group,edges);
    else if(!group.invalid)confirmed.add(group);
  }
  const supported=({side,ids})=>ids.some(id=>{
    const owner=owners.get(id),cell=byId.get(id);
    if(owner)return confirmed.has(owner)&&!owner.hidden?.includes(opposite[side]);
    return cell?.state==="empty"&&cell.occupied===false&&!reports.has(id)&&!blocked.has(id);
  });
  // Start from anchored rectangles only. A cycle of partial observations
  // can never authorize itself, irrespective of the order of the hovers.
  let previous;
  do{
    previous=pending.size;
    for(const [group,edges] of pending)if(!group.invalid&&edges.every(supported)){
      confirmed.add(group);
      pending.delete(group);
    }
  }while(pending.size<previous&&pending.size);
  for(const group of claims.values()){
    if(!confirmed.has(group))for(const id of group.slots)held.add(id);
    else if(!group.explicit&&group.slots.size>1)detected.push(group.shape);
  }
  // A move through an unobserved neighbouring fragment could transfer the
  // very item we just held. Keep these sources out of the plan as well.
  for(const edges of pending.values())for(const edge of edges)if(!supported(edge))
    for(const id of edge.ids)if(byId.get(id)?.occupied&&!confirmed.has(owners.get(id)))held.add(id);
  detected.sort((a,b)=>a.cell-b.cell);
  return {footprints:[...footprints,...detected],ambiguous:[...held].sort((a,b)=>a-b),detected};
}
