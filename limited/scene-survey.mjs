// Inspect a strip of icons without granting click authority. The caller supplies
// the points, a previous map and a disjoint area where tooltips should appear.
const inside=(p,r)=>p.x>=r.x&&p.x<r.x+r.width&&p.y>=r.y&&p.y<r.y+r.height;
const distance=(a,b)=>Math.max(Math.abs(a.x-b.x),Math.abs(a.y-b.y));
const line=o=>o.value===undefined?o.label:[o.label,o.value];
const lineKey=o=>JSON.stringify(line(o));

export async function surveyScene({points,watch,region,timeoutMs=2000},ops){
  const {live,now,check,wait,send,capture,pixels,readWatch,metrics,digest}=ops;
  if(![watch.x,watch.y,watch.width,watch.height].every(Number.isSafeInteger)||
     watch.x<0||watch.y<0||watch.width<1||watch.height<1||
     watch.x+watch.width>live.width||watch.y+watch.height>live.height||
     watch.x<region.x+region.width&&region.x<watch.x+watch.width&&
     watch.y<region.y+region.height&&region.y<watch.y+watch.height)
    throw Error("Expected a separate tooltip area inside the window");
  if(points.some((p,i)=>!inside(p,region)||points.slice(0,i).some(q=>distance(p,q)===0)))
    throw Error("Expected distinct points inside the source map");

  const reports=[];
  metrics.hovers=0;
  const stop=reason=>({state:"stopped",reason,step:reports.length+1,reports});
  // Ignore a small highlight around the last point only. Keep all other
  // targets and at least one edge of the source strip under observation.
  const radius=Math.min(32,Math.floor(Math.max(region.width,region.height)/4),
    ...points.flatMap((p,i)=>points.slice(0,i).map(q=>Math.floor(distance(p,q)/2))));
  const guard=(frame,p)=>pixels(frame,region,p&&{x:p.x-radius,y:p.y-radius,
    width:radius*2+1,height:radius*2+1});
  let last,previous,cache;
  const scan=async frame=>{
    const key=pixels(frame,watch);
    if(cache?.key===key){metrics.reused++;return cache}
    const result=await readWatch(frame,watch);
    check();
    return cache={key,...result};
  };
  try{
    const start=await capture();
    if(guard(start.frame)!==digest)return stop("Source changed");
    const guards=points.map(p=>guard(start.frame,p));
    const initial=await scan(start.frame);
    if(initial.truncated)return stop("Incomplete tooltip area");
    const baseline=new Set(initial.objects.map(lineKey));
    let watchKey=initial.key;
    for(const [index,point] of points.entries()){
      const {frame,seen}=await capture();
      if(guard(frame,last)!==(index?guards[index-1]:digest))return stop("Source changed");
      if(pixels(frame,watch)!==watchKey)return stop("Tooltip area changed");
      check();
      if(now()-seen>500)return stop("Stale target");
      metrics.hovers++;
      await send({action:"hover",x:point.x,y:point.y},frame);
      check();
      const until=now()+timeoutMs;
      // Check for a fast tooltip after 50 ms. Identical pixels cost no OCR.
      // Keep at least 100 ms between candidate text and its confirmation.
      let candidate;
      while(now()<until){
        await wait(candidate?100:50);
        if(now()>=until)break;
        const view=await capture();
        if(guard(view.frame,point)!==guards[index])return stop("Source changed");
        const observed=await scan(view.frame);
        if(now()>=until)break;
        if(observed.truncated)return stop("Incomplete tooltip area");
        const fresh=observed.objects.filter(o=>!baseline.has(lineKey(o)));
        const reading=fresh.map(line),key=JSON.stringify(reading);
        if(!reading.length||key===previous||fresh.some(o=>o.ambiguous)){candidate=undefined;continue}
        if(key===candidate){
          // A tooltip can already be visible when the survey starts. Only
          // suppress background lines that persist between confirmed items.
          const visible=new Set(observed.objects.map(lineKey));
          for(const row of baseline)if(!visible.has(row))baseline.delete(row);
          reports.push({point:index+1,lines:reading});
          metrics.verified++;
          watchKey=observed.key;
          previous=key;
          last=point;
          break;
        }
        candidate=key;
      }
      if(reports.length===index)return stop("Tooltip unconfirmed");
    }
    return {state:"complete",reports};
  }catch(error){
    if(!metrics.hovers)throw error;
    return stop("Survey interrupted");
  }
}
