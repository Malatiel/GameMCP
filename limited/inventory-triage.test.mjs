import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {inspectCards} from "./inventory-triage.mjs";
import {hashRegion} from "./inventory-scan.mjs";
import {matchesProofSource} from "./inventory-proof.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const rect=(x,y,width,height)=>({x,y,width,height});
const region=rect(90,30,40,20),restRegion=rect(4,3,42,12),watch=rect(2,20,78,58);
const rules={protect:["Keep"],classify:[{category:"goods",phrases:["Supplies"]}]};

async function trial({drift,unstable=false,crop=watch,card=rect(6,25,66,44),words=["Supplies"],
  count=2,prior,detectFootprints=false,highlight="full",fail,check,ocr,clipMs=0,
  collectTitles=false,collectAtlas=false,preview,footprints,texture=false,
  width=100+20*count,height=80,miss,timeoutMs=400,animate}={}){
  const data=Buffer.alloc(width*height*4),moves=[];
  const cells=Array.from({length:count},(_,i)=>({id:i+1,region:rect(93+20*i,33,14,14)}));
  const grid={x:90,y:30,columns:count,rows:1,pitch:20};
  const area={...region,width:count*20};
  const paint=({x,y,width:w,height:h},n)=>{
    for(let i=y;i<y+h;i++)data.fill(n,4*(width*i+x),4*(width*i+x+w));
  };
  let time=0,tick=0,hover=false;
  const frame=()=>{
    // Recycle one buffer for the initial observation and all later frames.
    data.fill(0);
    paint(restRegion,moves.length===drift?90:40);
    for(const c of cells)paint(c.region,30);
    if(detectFootprints)paint(area,Buffer.from([30,30,30,255]));
    if(hover&&!miss?.(moves.length)){
      paint(card,60+hover.id);
      if(texture){
        let seed=hover.id;
        for(let y=card.y;y<card.y+card.height;y++){
          for(let x=card.x;x<card.x+card.width;x++){
            seed=(Math.imul(seed,1664525)+1013904223)>>>0;
            data.writeUInt32LE((0xff000000|(seed>>>8))>>>0,(y*width+x)*4);
          }
        }
      }
      for(let x=11;x<card.width-6;x+=6)paint(rect(card.x+x,card.y+14,3,14),220);
      if(detectFootprints&&highlight!=="none"){
        const area=highlight==="small"?rect(hover.region.x+4,35,3,4):
          hover.id<=2?rect(90,30,40,20):rect(130,30,20,20);
        paint(area,Buffer.from([30,100,30,255]));
      }
      if(!detectFootprints||unstable)paint(hover.region,unstable?100+tick++:100);
    }
    animate?.(moves.length,paint);
    return {width,height,data};
  };
  const initial=frame();
  if(drift===0)paint(restRegion,40);
  const out=await inspectCards({cells,region:area,restRegion,watch:crop,initial,timeoutMs,rules,
      grid,detectFootprints,prior,collectTitles,collectAtlas,preview,footprints},{
    live:{width,height,language:"en-US"},sharp,frame,check(){check?.(moves.length)},now:()=>time,wait:ms=>{time+=ms},
    clip:({data},r)=>{
      if(r.width===1)time+=clipMs;
      const pixels=Buffer.alloc(r.width*r.height*4);
      for(let y=0;y<r.height;y++){
        const start=4*((r.y+y)*width+r.x);
        data.copy(pixels,4*y*r.width,start,start+4*r.width);
      }
      return pixels;
    },observe(){},
    async call(name,{input}){
      assert.equal(name,"game_input");
      assert.equal(input.action,"hover");
      fail?.(moves.length);
      moves.push(input);
      hover=cells.find(c=>input.x===c.region.x+7);
    },
    ocr:ocr??(async()=>words.map((text,i)=>({text,bbox:rect(7,8+i*20,80,12)})))
  });
  return {out,moves,cells,grid,initial};
}

test("a text-only survey keeps the same readings and retry reasons without encoding tiles",async()=>{
  const options={collectAtlas:true,count:3,miss:n=>n===3};
  const normal=await trial(options);
  const {out,moves}=await trial({...options,preview:false});
  assert.equal(normal.out.headerCrops.size,2);
  assert.equal(Object.hasOwn(out,"headerCrops"),false);
  assert.deepEqual(moves,normal.moves);
  assert.deepEqual(out.metrics,normal.out.metrics);
  assert.deepEqual(out.readings,normal.out.readings);
  assert.equal(out.readings[0].title,"Supplies");
  assert.equal(out.readings[1].issue,"no_card");
});

const anchors=(_,paint)=>{
  for(const x of [98,118,138])paint(rect(x,34,3,12),Buffer.from([150,30,30,255]));
};
const textured={count:3,detectFootprints:true,animate:anchors};

test("private aim evidence covers each slot and survives capture buffer reuse",async()=>{
  const {out,cells,grid,initial}=await trial(textured);
  assert.equal(out.state,"read");
  assert.deepEqual(cells.map(c=>c.aimSlots),[[1,2],[1,2],[3]]);
  const regions=cells.map(c=>hashRegion(grid,c.id,1));
  const match=c=>matchesProofSource(c.aimProof,{before:initial,regions:c.aimSlots.map(id=>regions[id-1])});
  assert.ok(cells.every(match));
  const r=regions[1];
  initial.data[4*(initial.width*r.y+r.x)]++;
  assert.deepEqual(cells.map(match),[false,false,true]);
  assert.doesNotMatch(JSON.stringify(out),/aimProof|aimSlots|hoverHash|Buffer/);
});

test("a secondary overlay on another slot discards only the affected aim point",async()=>{
  const {cells}=await trial({...textured,animate(n,paint){
    anchors(n,paint);
    if(n===1)paint(rect(111,31,1,1),Buffer.from([255,255,255,255]));
  }});
  assert.equal(cells[0].aimProof,undefined);
  assert.equal(cells[0].aimSlots,undefined);
  assert.equal(cells[0].hoverHash,undefined);
  assert.ok(cells[1].aimProof);
  assert.deepEqual(cells[1].aimSlots,[1,2]);
});

test("reviewed footprints cover the full item even when automatic geometry is inconclusive",async()=>{
  const options={...textured,count:2,footprints:[{cell:1,width:2,height:1}]};
  const {out,cells}=await trial(options);
  assert.equal(out.state,"read");
  assert.equal(out.readings.length,2);
  assert.ok(out.readings.every(r=>r.ambiguousHighlight));
  assert.deepEqual(cells.map(c=>c.aimSlots),[[1,2],[1,2]]);
  const conflict=await trial({...textured,footprints:[{cell:2,width:2,height:1}]});
  assert.ok(conflict.cells.slice(1).every(c=>!c.aimProof&&!c.hoverHash));
});

test("a moving counter outside the centre crop invalidates both kinds of evidence",async()=>{
  let shade=50;
  const {cells}=await trial({...textured,animate(n,paint){
    anchors(n,paint);
    if(n===1)paint(rect(111,31,1,1),Buffer.from([shade++,100,30,255]));
  }});
  assert.equal(cells[0].hoverHash,undefined);
  assert.equal(cells[0].aimProof,undefined);
  assert.ok(cells[1].aimProof);
});

test("restricted, unreadable and unrestored sources do not retain aim candidates",async()=>{
  for(const options of [{words:["Keep"]},{words:["Supplies","3196"]},{unstable:true},
    {crop:rect(2,20,78,40)},{highlight:"small"}]){
    const {cells}=await trial({...textured,...options});
    assert.ok(cells.every(c=>!c.aimProof&&!c.aimSlots&&!c.hoverHash));
  }
  const {cells,out}=await trial({...textured,drift:4});
  assert.equal(out.state,"stopped");
  assert.ok(cells[0].aimProof);
  assert.ok(cells.slice(1).every(c=>!c.aimProof&&!c.aimSlots));
});

test("optional title crops retain only the upper part of restored cards and cost no extra observations",async()=>{
  const options={words:["Unknown"]};
  const baseline=await trial(options);
  const {out,moves}=await trial({...options,collectTitles:true});
  assert.equal(out.state,"read");
  assert.equal(Object.hasOwn(baseline.out,"headerCrops"),false);
  assert.deepEqual(out.readings,baseline.out.readings);
  assert.deepEqual(out.metrics,baseline.out.metrics);
  assert.deepEqual(moves,baseline.moves);
  assert.deepEqual([...out.headerCrops.keys()],[1,2]);
  for(const [id,png] of out.headerCrops){
    assert.ok(Buffer.isBuffer(png));
    const meta=await sharp(png).metadata();
    assert.equal(meta.format,"png");
    assert.equal(meta.width,66);
    assert.ok(meta.height>=28&&meta.height<44);
    const pixels=await sharp(png).raw().toBuffer();
    assert.equal(pixels[0],60+id);
    assert.equal(pixels[(66*14+11)*4],220);
  }
});

test("physical window edges keep intact titles, internal crop edges and protected cards do not",async()=>{
  const options={width:226,height:104,collectTitles:true,words:["Unknown"]};
  for(const [card,crop] of [
    [rect(0,25,66,44),rect(0,20,78,58)],
    [rect(160,0,66,44),rect(142,0,84,58)],
    [rect(160,60,66,44),rect(142,43,84,61)]
  ]){
    const {out}=await trial({...options,card,crop});
    assert.equal(out.state,"read");
    assert.deepEqual([...out.headerCrops.keys()],[1,2]);
    assert.equal((await sharp(out.headerCrops.get(1)).metadata()).width,66);
    const blocked=await trial({...options,card,crop,words:["Keep"]});
    assert.equal(blocked.out.headerCrops.size,0);
    const clipped=await trial({...options,card,crop:{...crop,width:card.x+card.width-crop.x-3}});
    assert.equal(clipped.out.headerCrops.size,0);
    assert.equal(clipped.out.metrics.verified,0);
  }
});

test("a missed hover retries once after a checked neutral return, never on a changed source",async()=>{
  const options={timeoutMs:800,miss:n=>n===1};
  const {out,moves}=await trial(options);
  assert.deepEqual(moves.map(m=>m.x),[100,25,100,25,120,25]);
  assert.equal(out.metrics.verified,2);
  assert.equal(out.metrics.ocrCalls,2);
  assert.equal(out.metrics.hoverRetries,1);
  const absent=await trial({...options,miss:()=>true});
  assert.deepEqual(absent.moves.map(m=>m.x),[100,25,100,25,120,25]);
  assert.equal(absent.out.metrics.verified,0);
  assert.equal(absent.out.metrics.ocrCalls,0);
  for(const [area,blockedBy] of [[restRegion,"heading"],[region,"source"],[watch,"watch"]]){
    const changed=await trial({...options,animate:(n,paint)=>{if(n===2)paint(area,87)}});
    assert.deepEqual(changed.moves.map(m=>m.x),[100,25]);
    assert.equal(changed.out.diagnostics.code,"source_not_restored");
    assert.equal(changed.out.diagnostics.blockedBy,blockedBy);
    assert.equal(changed.out.metrics.verified,0);
  }
});

test("a readable title above a partly covered icon supplies no geometry or action proof",async()=>{
  const options={collectTitles:true,detectFootprints:true,highlight:"none",crop:rect(35,0,85,80),
    card:rect(40,0,58,39),words:["Unknown"]};
  const {out,cells}=await trial(options);
  assert.equal(out.readings[0].ambiguousHighlight,true);
  assert.equal(out.readings[0].highlight,undefined);
  assert.equal(cells[0].hoverHash,undefined);
  assert.deepEqual([...out.headerCrops.keys()],[1,2]);
  const blocked=await trial({...options,words:["Keep"]});
  assert.equal(blocked.out.headerCrops.size,0);
});

test("title crops exclude restricted, occluded, cropped and interrupted readings",async()=>{
  for(const opts of [{words:["Keep"]},{words:["Keep","3196"]},{unstable:true},{crop:rect(2,20,78,40)}]){
    const {out}=await trial({...opts,collectTitles:true});
    assert.equal(out.headerCrops.size,0);
  }
  const covered=await trial({collectTitles:true,detectFootprints:true,highlight:"none",
    crop:rect(2,20,110,58),card:rect(30,25,70,44)});
  assert.deepEqual([...covered.out.headerCrops.keys()],[2]);
  const stopped=await trial({collectTitles:true,count:14,drift:26});
  assert.equal(stopped.out.state,"stopped");
  assert.equal(Object.hasOwn(stopped.out,"headerCrops"),false);
  const uncertain=await trial({collectTitles:true,words:["Supplies","3196"]});
  assert.equal(uncertain.out.headerCrops.size,2);
  assert.ok(uncertain.out.readings.every(r=>r.state==="unread"));
});

test("title images stay within per-crop, item count and total byte budgets",async()=>{
  const large=await trial({collectTitles:true,width:640,height:240,
    card:rect(6,70,600,150),crop:rect(2,65,620,165)});
  assert.equal(large.out.headerCrops.size,2);
  for(const png of large.out.headerCrops.values()){
    const {width,height}=await sharp(png).metadata();
    assert.equal(width,400);
    assert.equal(height,72);
  }
  const many=await trial({collectTitles:true,count:65});
  assert.equal(many.out.headerCrops.size,64);
  const noisy=await trial({collectTitles:true,texture:true,height:240,count:32,
    card:rect(6,70,400,150),crop:rect(2,65,420,165)});
  const bytes=[...noisy.out.headerCrops.values()].reduce((sum,png)=>sum+png.length,0);
  assert.equal(noisy.out.metrics.ocrCalls,32);
  assert.ok(bytes>1024*1024&&bytes<=2*1024*1024);
  assert.ok(noisy.out.headerCrops.size<32);
});

test("triage checks its separate rest heading before the first and subsequent hovers",async()=>{
  for(const drift of [0,2]){
    const {out,moves}=await trial({drift});
    assert.equal(out.state,"stopped");
    assert.equal(moves.length,drift);
    assert.deepEqual(out.readings,[]);
    assert.equal(out.diagnostics.cell,1);
    assert.equal(out.diagnostics.stage,drift?"restore":"baseline");
    assert.equal(out.diagnostics.code,drift?"source_not_restored":"source_changed");
  }
});

test("only restored cards can resume, including across survey groups",async()=>{
  const {out,moves,cells}=await trial({count:14,drift:26});
  assert.equal(out.state,"stopped");
  assert.equal(moves.length,26);
  assert.equal(out.metrics.hovers,26);
  assert.deepEqual(out.readings,cells.slice(0,12).map(({id})=>({id,state:"matched",category:"goods"})));
  assert.equal(cells[12].hoverHash,undefined);
  assert.equal(out.diagnostics.completed,12);
  assert.equal(out.diagnostics.remaining,2);
  assert.equal(out.diagnostics.cell,13);
  const again=await trial({count:14,prior:out.readings,words:["Keep"]});
  assert.equal(again.out.state,"read");
  assert.equal(again.out.metrics.verified,14);
  assert.equal(again.out.metrics.reused,12);
  assert.equal(again.out.metrics.ocrCalls,2);
  assert.deepEqual(again.moves.map(m=>m.x),[340,25,360,25]);
  assert.deepEqual(again.out.readings,[...out.readings,{id:13,state:"protected"},{id:14,state:"protected"}]);
});

test("a failed hover retains the restored prefix in the same group without exposing the error",async()=>{
  const {out,moves}=await trial({fail:n=>{if(n===2)throw Error("private input details")}});
  assert.equal(moves.length,2);
  assert.equal(out.metrics.hovers,2);
  assert.deepEqual(out.readings,[{id:1,state:"matched",category:"goods"}]);
  assert.equal(out.diagnostics.stage,"hover");
  assert.equal(out.diagnostics.code,"input_failed");
  assert.equal(out.diagnostics.cell,2);
  assert.doesNotMatch(JSON.stringify(out),/private input|Supplies|Buffer/);
});

test("resuming a sparse checkpoint retries unread cells and preserves restrictions and review order",async()=>{
  const rows=["","Keep","Unknown","Supplies"];
  const {out}=await trial({count:4,drift:8,ocr:async()=>{
    const text=rows.shift();
    return text?[{text,bbox:rect(7,8,80,12)}]:[];
  }});
  assert.equal(out.state,"stopped");
  assert.deepEqual(out.readings,[{id:2,state:"protected"},{id:3,state:"review",title:"Unknown"}]);
  assert.equal(out.diagnostics.remaining,2);
  const resumed=await trial({count:4,prior:out.readings});
  assert.deepEqual(resumed.moves.map(m=>m.x),[100,25,160,25]);
  assert.deepEqual(resumed.out.readings,[
    {id:1,state:"matched",category:"goods"},...out.readings,{id:4,state:"matched",category:"goods"}]);
});

test("a slow target crop cannot refresh an expired observation",async()=>{
  const {out,moves}=await trial({clipMs:501});
  assert.equal(out.state,"stopped");
  assert.equal(out.diagnostics.code,"stale_target");
  assert.equal(out.diagnostics.stage,"hover");
  assert.deepEqual(moves,[]);
  assert.equal(out.metrics.hovers,0);
  assert.deepEqual(out.readings,[]);
});

test("a cancelled or changed context halts even from a concurrent OCR",async()=>{
  const baseline=await trial({check:()=>{throw Error("private context details")}});
  assert.equal(baseline.out.diagnostics.code,"guard_failed");
  assert.equal(baseline.out.diagnostics.stage,"baseline");
  assert.deepEqual(baseline.moves,[]);
  assert.doesNotMatch(JSON.stringify(baseline.out),/private context/);
  for(const [code,expected] of [["GAME_MCP_BLUR","focus_lost"],["ABORT_ERR","cancelled"]]){
    const error=Object.assign(Error("private context details"),{code});
    const {out,moves}=await trial({check:n=>{if(n===1)throw error}});
    assert.equal(out.state,"stopped");
    assert.equal(out.diagnostics.code,expected);
    assert.equal(moves.length,1);
    assert.doesNotMatch(JSON.stringify(out),/private context/);
    const reader=await trial({ocr:async()=>{throw error}});
    assert.equal(reader.out.state,"stopped");
    assert.equal(reader.out.diagnostics.code,expected);
    assert.deepEqual(reader.out.readings,[]);
  }
});

test("resuming accepts only a unique subset of completed cells",async()=>{
  const a={id:1,state:"protected"},b={id:2,state:"review",title:"Unresolved"};
  for(const prior of [[a,a],[{...a,id:3}],[{...a,state:"unread"}]])
    await assert.rejects(trial({prior}),/prior/i);
  const {out,moves}=await trial({prior:[b,a]});
  assert.deepEqual(out.readings,[a,b]);
  assert.deepEqual(moves,[]);
  assert.equal(out.metrics.reused,2);
});

test("footprint detection sees a frozen pre-hover buffer and requires stable, uncropped evidence",async()=>{
  const {out}=await trial({detectFootprints:true,count:3,words:["Keep"]});
  assert.equal(out.state,"read");
  assert.deepEqual(out.readings.map(r=>r.highlight),[
    {cell:1,width:2,height:1},{cell:1,width:2,height:1},{cell:3,width:1,height:1}]);
  for(const opts of [{crop:rect(2,20,78,40)},{unstable:true}]){
    const blocked=await trial({...opts,detectFootprints:true,count:3});
    assert.equal(blocked.out.state,"read");
    assert.ok(blocked.out.readings.every(r=>r.state==="unread"&&!r.highlight&&r.ambiguousHighlight));
  }
  const uncertain=await trial({detectFootprints:true,count:3,words:["Supplies","3196"]});
  assert.deepEqual(uncertain.out.readings,out.readings.map(r=>({...r,state:"unread"})));
  assert.ok(uncertain.cells.every(c=>!c.hoverHash));
});

test("stable highlights are compared to the original cell even on recycled buffers",async()=>{
  const {out,cells,moves}=await trial();
  assert.equal(out.state,"read");
  assert.equal(moves.length,4);
  assert.deepEqual(out.readings,cells.map(({id})=>({id,state:"matched",category:"goods"})));
  const expected=createHash("sha256").update(Buffer.alloc(14*14*4,100)).digest("hex");
  for(const cell of cells)assert.equal(cell.hoverHash,expected);
});

test("a hidden edge is a separate hypothesis for the footprint resolver",async()=>{
  const {out}=await trial({count:7,detectFootprints:true,crop:rect(130,20,92,58),
    card:rect(136,25,64,44),prior:[3,4,5,6,7].map(id=>({id,state:"protected"}))});
  assert.equal(out.state,"read");
  assert.deepEqual(out.readings.slice(0,2),[1,2].map(id=>({
    id,state:"matched",category:"goods",highlight:{cell:1,width:2,height:1},hidden:["right"]
  })));
});

test("ambiguous highlights and covered cells differ from a visible, unchanged source",async()=>{
  const options={detectFootprints:true,highlight:"none"};
  const unchanged=await trial(options);
  assert.deepEqual(unchanged.out.readings,unchanged.cells.map(({id})=>({id,state:"matched",category:"goods"})));
  const weak=await trial({...options,highlight:"small"});
  assert.deepEqual(weak.out.readings,weak.cells.map(({id})=>({id,state:"matched",category:"goods",ambiguousHighlight:true})));
  const covered=await trial({...options,crop:rect(2,20,110,58),card:rect(30,25,70,44)});
  assert.deepEqual(covered.out.readings,[
    {id:1,state:"matched",category:"goods",ambiguousHighlight:true},
    {id:2,state:"matched",category:"goods"}]);
  assert.equal(covered.cells[0].hoverHash,undefined);
});

test("a card may temporarily cover the edge of a heading outside the rest patch",async()=>{
  const {out}=await trial({crop:rect(2,0,88,78),card:rect(35,6,52,54)});
  assert.equal(out.state,"read");
  assert.equal(out.metrics.verified,2);
});

test("a cropped card or an unstable cell cannot supply a category or a hover digest",async()=>{
  for(const opts of [{crop:rect(2,20,78,40)},{unstable:true}]){
    const {out,cells}=await trial(opts);
    assert.deepEqual(out.readings,cells.map(({id})=>({id,state:"unread"})));
    assert.equal(out.metrics.verified,0);
    assert.ok(cells.every(c=>!c.hoverHash));
  }
});

test("uncertain text can protect a cell but cannot confirm a category",async()=>{
  for(const marker of [false,true]){
    const {out,cells}=await trial({words:["Supplies","3196",...(marker?["Keep"]:[])]});
    assert.deepEqual(out.readings,cells.map(({id})=>({id,state:marker?"protected":"unread"})));
    assert.equal(out.metrics.verified,marker?2:0);
  }
});
