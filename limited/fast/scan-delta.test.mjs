import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {scan} from "./scan.mjs";
import {syntheticBuild} from "../fixtures/synthetic-listings.mjs";

const root=new URL("../out-fast/server.mjs",import.meta.url);
const run=(name,body)=>test(name,{skip:!existsSync(new URL("./node_modules/sharp/package.json",root))},body);
const build=syntheticBuild();

// Only screen capture and OCR are simulated. Exercise both OCR scales,
// the actual parser, card cache and repricing. Never contact an auction.
async function fixture(){
  const sharp=createRequire(root)("sharp");
  const png=(width,height,background)=>sharp({create:{width,height,channels:3,background}}).png().toBuffer();
  const header=await png(3440,184,"black");
  let page,offers,turn=0;
  const show=async rows=>{
    offers=rows;
    page=await png(1160,1290,{r:++turn,g:5,b:150});
  };
  await show([2,4]);
  const io={sharp,width:3440,height:1440,scope:"demo",version:"v1",patch:"patch1",store:new Map(),
    read:async r=>r.width===3440?header:page,
    ocr:async buf=>{
      const {width}=await sharp(buf).metadata();
      if(width===3440)return [{text:"Рынок",x:200,y:90}];
      const s=width/1160;
      return offers.flatMap((offer,i)=>{
        const [id,ex]=Array.isArray(offer)?offer:[i,offer];
        return [
        [41,"Образец "+id],[64,"Жемчужное кольцо"],[104,"Уровень предмета: 70"],
        [128,"Требуется: Уровень: 40"],[162,"6 % повышение скорости сотворения чар"],
        [220,"25% увеличение урона от молнии"],[267,"12% повышение скорости сотворения чар"],
        [349,"-В/О "+ex+" EXALTED"],[117,ex+"Х",890],[162,"2200",1030],[202,"Seller#1234",985]
      ].map(([y,text,x=250])=>({text,bbox:{x:x*s,y:(y+375*i-5)*s,height:10*s}}));
      });
    }};
  return {io,show,read:(args={},host={})=>scan({build,...args},{...io,...host})};
}

run("delta notices price changes, removals and cleared winner, excluding unchanged rows",async()=>{
  const {read,show}=await fixture();
  const first=await read({detail:true});
  assert.match(first.cursor,/^[a-f0-9]{24}$/);
  assert.equal(first.best.cost.ex,6);
  const same=await read({since:first.cursor});
  assert.equal(same.state,"unchanged");
  assert.equal(same.cursor,first.cursor);
  assert.ok(!same.items&&!same.best&&!same.review);
  assert.ok(JSON.stringify(same).length<JSON.stringify(first).length/2);
  await show([2,8]);
  const changed=await read({since:first.cursor});
  assert.equal(changed.state,"delta");
  assert.deepEqual(changed.changed.map(c=>[c.row,c.item.ex]),[[2,8]]);
  assert.deepEqual(changed.removed,[]);
  assert.equal(changed.summary.best.cost.ex,2);
  assert.doesNotMatch(JSON.stringify(changed),/Seller#|lines/);
  await show([10]);
  const gone=await read({since:changed.cursor});
  assert.deepEqual(gone.removed,[first.items[1].id]);
  assert.equal(gone.summary.best,null);
  assert.deepEqual(gone.summary.picked,[]);
  assert.equal(gone.summary.count,1);
});

run("unknown cursor, different build, window, patch and detail require full fresh results",async()=>{
  const {read,io}=await fixture();
  const {cursor:since}=await read();
  for(const [args,host] of [[{since:"0".repeat(24)}],[{since},{scope:"other"}],
    [{since},{patch:"patch2"}],[{since,detail:true}],[{since,build:{...build,ex:1}}]]){
    const result=await read(args,host);
    assert.equal(result.state,"ready");
    assert.equal(result.items.length,2);
    if(args.build)assert.equal(result.best,null);
    if(args.detail)assert.ok(result.items[0].lines.length);
  }
  await assert.rejects(read({since:"bad"}),/cursor/);
  await assert.rejects(read({since,after:since}),/after/);
  const legacy={...build,upgrades:false};
  const start=await read({build:legacy});
  assert.equal((await read({build:legacy,since:start.cursor})).state,"unchanged");
  assert.ok(io.store.size<=24);
});

run("moved offers carry new positions, duplicate IDs and closed panels invalidate the prior cursor",async()=>{
  const {read,show}=await fixture();
  const first=await read({detail:true});
  await show([[1,4],[0,2]]);
  const moved=await read({since:first.cursor});
  assert.deepEqual(moved.removed,[]);
  assert.deepEqual(moved.changed.map(({row,item})=>[row,item.id]),[[1,first.items[1].id],[2,first.items[0].id]]);
  await show([[1,4],[1,7]]);
  const duplicate=await read({since:moved.cursor});
  assert.equal(duplicate.state,"ready");
  assert.equal(duplicate.items.length,2);
  assert.ok(!duplicate.cursor);
  await show([2,4]);
  const restored=await read({since:first.cursor});
  assert.equal(restored.state,"ready");
  const closed=await read({since:restored.cursor},{ocr:async()=>[]});
  assert.equal(closed.state,"wrong-panel");
  assert.ok(!closed.best&&!closed.cursor);
  assert.equal((await read({since:restored.cursor})).state,"ready");
});

run("legacy removals contain only row numbers, age and capacity bound volatile fingerprints",async()=>{
  const {read,show,io}=await fixture();
  const legacy={...build,upgrades:false};
  const {cursor:since}=await read({build:legacy});
  const snapshot=[...io.store.values()].find(record=>record.cursor===since);
  assert.ok(snapshot);
  assert.doesNotMatch(JSON.stringify(snapshot),/Образец|Seller|2200\|/);
  await show([2]);
  const removed=await read({build:legacy,since});
  assert.deepEqual(removed.removedRows,[2]);
  assert.ok(!removed.removed);
  assert.deepEqual(removed.changed,[]);
  const stale=[...io.store.values()].find(record=>record.cursor===removed.cursor);
  stale.seen-=16*60*1000;
  assert.equal((await read({build:legacy,since:removed.cursor})).state,"ready");
  for(let i=0;i<24;i++)io.store.set("old"+i,{seen:performance.now()});
  await read({refresh:true});
  assert.equal(io.store.size,24);
});
