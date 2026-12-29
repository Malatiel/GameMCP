// Synthetic grid exercise, not a transport or model benchmark. Only the
// window, clock, OCR and host actions are simulated. The session, image
// analysis, classifier, atlas, policy, verification and SQLite are real.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {mkdtempSync,readdirSync,rmdirSync,unlinkSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";
import {z} from "./.work/source/node_modules/zod/index.js";
import {cellRegion} from "./inventory-scan.mjs";
import {inventorySchema,inventorySession} from "./inventory.mjs";
import {openMemoryStore} from "./memory-store.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const pixel=z.number().int().min(0).max(32767);
const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
const {request,stored}=inventorySchema(z,crop,true,["ctrl-left"]);
const rect=(x,y,width,height)=>({x,y,width,height});
const layout={name:"cargo",binding:{context:"freight",action:"load"},
  grid:{x:116,y:46,pitch:20,columns:9,rows:4},
  tab:rect(0,20,112,14),controls:rect(118,20,66,14),destination:rect(0,40,108,118),
  heads:[{prefix:"Storage",region:rect(0,0,44,14)},{prefix:"Inventory",region:rect(118,0,70,14)}]};
const range=(start,end)=>Array.from({length:end-start+1},(_,i)=>i+start);
const tabs=range(1,8).map(i=>({id:"tab"+i,x:14*i-7,y:27}));
const routes=tabs.map(({id},i)=>({category:"kind"+(i+1),tab:id}));
const slot=id=>cellRegion(layout.grid,(id-1)%9+1,Math.floor((id-1)/9)+1);
const hash=bytes=>createHash("sha256").update(bytes).digest("hex");
const moving=range(1,26),held=range(27,32),occupied=[...moving,...held];
const destination=id=>(id-1)%8;
const title=id=>id<=8?"Item "+id:id<=26?"Parcel "+(destination(id)+1):id<=28?"Locked":"Personal";

test("one atlas resolves 18 uncertain items while six protected sources stay in the grid",async t=>{
  const directory=mkdtempSync(join(tmpdir(),"gamemcp-sort-grid-")),game="f".repeat(64);
  let time=1800000000000,active=-1,hover=0,source;
  const clock=()=>time,store=openMemoryStore(game,{directory,clock});
  t.after(()=>{
    store.close();
    for(const name of readdirSync(directory))unlinkSync(join(directory,name));
    rmdirSync(directory);
  });
  const {request:invoke}=inventorySession({game,store,stored,clock});
  const width=300,height=166,live={width,height,scope:"window",patch:"v1",language:"en-US",scheme:"keyboard-mouse"};
  const data=Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]));
  const paint=(r,value)=>{
    for(let i=0;i<r.height;i++){
      const start=4*((i+r.y)*width+r.x);
      data.fill(Buffer.from([value,0,0,255]),start,start+4*r.width);
    }
  };
  const clip=(frame,r)=>{
    const bytes=Buffer.alloc(r.width*r.height*4);
    for(let y=0;y<r.height;y++){
      const start=4*((y+r.y)*width+r.x);
      frame.data.copy(bytes,4*y*r.width,start,start+4*r.width);
    }
    return bytes;
  };
  for(const id of occupied)paint(slot(id),60+id*5);
  paint(layout.heads[0].region,10);
  paint(layout.heads[1].region,20);
  paint(layout.controls,30);
  const frame=()=>{
    const raw=Buffer.from(data);
    // Distinct card heights let the external OCR identify the captured
    // tooltip even if the pointer has already moved to another cell.
    if(hover)for(let y=44;y<88+2*hover;y++)for(let x=6;x<90;x++){
      const n=y>=55&&y<=71&&x>18&&x<70&&x%6<3?238:69;
      raw.writeUInt32LE((0xff000000+n*65793)>>>0,(y*width+x)*4);
    }
    return {width,height,data:raw};
  };
  const hovered=[],transfers=[],binding={state:"confirmed",gesture:"ctrl-left"};
  const io={live,input:true,frame,sharp,clip,now:clock,wait:ms=>{time+=ms},check(){},
    labels:png=>[({10:"Storage",20:"Inventory"})[png[0]]??"Other"],
    async ocr(png){
      const {height}=await sharp(png).metadata();
      const id=Math.round((height/1.75-44)/2);
      assert.ok(occupied.includes(id));
      return [{text:title(id),bbox:rect(10,15,84,12)}];
    },
    async call(tool,arg,hoverHash,beforeTap){
      if(tool==="game_view"){
        source=arg.region;
        return {hash:hash(clip(frame(),source))};
      }
      if(tool==="game_input"){
        const {action,x,y}=arg.input;
        if(action==="mouse-left"){
          active=tabs.findIndex(tab=>tab.x===x&&tab.y===y);
          assert.ok(active>=0);
          paint(layout.tab,40+active);
        }else{
          assert.equal(action,"hover");
          hover=occupied.find(id=>slot(id).x+7===x&&slot(id).y+7===y)??0;
          if(hover)hovered.push(hover);
        }
        return {};
      }
      assert.equal(tool,"game_shortcut");
      if(arg.mode==="lookup")return binding;
      assert.equal(arg.mode,"transfer");
      const id=occupied.find(id=>slot(id).x===source.x&&slot(id).y===source.y);
      assert.ok(moving.includes(id));
      assert.equal(active,destination(id));
      assert.equal(arg.proof.tabHash,hash(clip(frame(),layout.tab)));
      assert.equal(hover,0);
      beforeTap();
      transfers.push(id);
      paint(rect(4+destination(id)*12,42+Math.floor((id-1)/8)*16,8,8),60+id*5);
      paint(source,0);
      return {ok:true,binding};
    }};
  const call=arg=>invoke(request.parse(arg),io);
  const first=await call({mode:"inspect",layout,empty:36});
  assert.equal(first.occupied,32);
  const survey=await call({mode:"survey",ticket:first.ticket,tabs});
  assert.deepEqual(survey.tabs,tabs.map(t=>t.id));
  const classify=routes.map(({category},i)=>({category,phrases:["Item "+(i+1)]}));
  classify.push({category:"private",phrases:["Personal"]});
  const sorted=await call({mode:"sort",ticket:survey.ticket,watch:rect(0,36,106,130),
    routes,rules:{protect:["Locked"],classify},skip:[29,30],keep:["private"]});
  assert.equal(sorted.state,"triaged",sorted.reason);
  assert.deepEqual(sorted.held,held);
  assert.deepEqual(sorted.protected,[27,28,31,32]);
  assert.deepEqual(sorted.groups,Object.fromEntries(tabs.map(({id},i)=>[id,[i+1]])));
  assert.deepEqual(sorted.review,range(9,26));
  assert.deepEqual(sorted.atlas.map(row=>row.id),sorted.review);
  assert.deepEqual(sorted.atlas.map(row=>row.tile),range(1,18));
  assert.equal(sorted.images.length,1);
  assert.equal((await sharp(sorted.images[0]).metadata()).format,"png");
  assert.deepEqual(hovered,[...range(1,28),31,32]);
  assert.deepEqual(transfers,[]);
  // The reviewer consumes only evidence from the returned atlas.
  const labels=routes.map(({category},i)=>({category,
    cells:sorted.atlas.filter(row=>row.title==="Parcel "+(i+1)).map(row=>row.id)}));
  const out=await call({mode:"execute",ticket:sorted.ticket,labels,gesture:"ctrl-left"});
  assert.equal(out.state,"complete",out.reason);
  assert.equal(out.items,26);
  assert.deepEqual(out.done,transfers);
  assert.deepEqual(transfers,tabs.flatMap((_,i)=>moving.filter(id=>destination(id)===i)));
  assert.deepEqual(out.remaining,held);
  assert.deepEqual(hovered,[...range(1,28),31,32]);
  const inspected=await call({mode:"inspect",name:layout.name});
  assert.equal(inspected.occupied,6);
  assert.deepEqual(inspected.review,held);
  const fresh=inventorySession({game,store,stored,clock}).brief(live);
  assert.equal(fresh.items,26);
  t.diagnostic(JSON.stringify({moves:out.items,tabs:tabs.length,held:out.remaining.length,
    tiles:sorted.atlas.length,atlasBytes:sorted.images[0].length,images:sorted.images.length}));
});
