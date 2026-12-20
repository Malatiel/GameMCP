import test from 'node:test';
import assert from 'node:assert/strict';
import {watch,classify} from './observe.mjs';
import {rankSpark} from './rank.mjs';
import {createRequire} from 'node:module';
import {syntheticListings,syntheticBuild} from '../fixtures/synthetic-listings.mjs';
import {existsSync} from 'node:fs';
const w=(x,text,y=90)=>({text,bbox:{x,y,width:120,height:25}});
test('detects HUD panels in their own regions only',()=>{
  const header=classify([w(422,'Рынок'),w(2010,'Показано результатов: 3 (7 совпало)')]);
  assert.deepEqual(header,{panels:['market'],shown:3,matched:7,empty:false});
  assert.deepEqual(classify([w(3020,'Инвентарь'),w(408,'Герой'),w(2680,'Рынок')]).panels,['inventory','character']);
  assert.deepEqual(classify([w(407,'Умения')]).panels,['skills']);
  assert.deepEqual(classify([w(1600,'Пассивные умения')]).panels,['passives']);
  assert.equal(classify([w(2091,'Ничего не найдено')]).empty,true);
  assert.equal(classify([w(2091,'Показан 1 результат')]).shown,1);
  assert.equal(classify([w(2091,'Показано результатов: 24'),w(2120,'70',142)]).shown,24);
});
test('watch detects repeats, containing a later pixel change, without OCR',async()=>{
  let frame=Buffer.from('first');
  const io={read:async()=>frame};
  const args={mode:'change',region:{x:1,y:2,width:4,height:3}};
  const a=await watch(args,io);
  const same=await watch({...args,after:a.hash},io);
  assert.equal(same.state,'unchanged');
  frame=Buffer.from('second');
  assert.equal((await watch({...args,after:a.hash},io)).state,'changed');
  await assert.rejects(watch({mode:'change'},io),/region/);
  await assert.rejects(watch({mode:'market'},io),/layout/);
  await assert.rejects(watch({...args,waitMs:15000},io),/wait/);
});
const root=new URL('../out-fast/server.mjs',import.meta.url);
const enabled=process.platform==='win32'&&existsSync(root);
test('synthetic listing pixels after a blank response, stale page and panel mismatch',{skip:!enabled},async()=>{
  const req=createRequire(root), sharp=req('sharp');
  const {win32LimitedOcr}=req('./desktop-touch-engine.win32-x64-msvc.node');
  const cards=await syntheticListings(sharp);
  const blank=await sharp({create:{width:1160,height:1290,channels:3,background:'black'}}).png().toBuffer();
  const header=await sharp({create:{width:3440,height:184,channels:3,background:'black'}}).png().toBuffer();
  let active=true,n=0;
  const io={width:3440,height:1440,sharp,
    read:async rect=>rect.width===3440?header:(++n===1?blank:cards),
    ocr:async png=>(await sharp(png).metadata()).width===3440?(active?[w(401,'Рынок')]:[]):JSON.parse(await win32LimitedOcr(png,'ru-RU')).words};
  const first=await watch({mode:'market',waitMs:2200},io);
  assert.equal(first.state,'ready');
  assert.equal(first.polls,3);
  assert.deepEqual(first.items.map(c=>[c.gold,c.ex]),[[1100,2],[2200,4],[3300,6]]);
  assert.ok(first.items.every(c=>!c.lines));
  const original={...syntheticBuild(),upgrades:false,ex:10,gold:5500};
  const combo=rankSpark(original,first.items).best;
  assert.deepEqual([combo.ex,combo.gold,combo.dps,combo.gainPct],[10,5500,1437.16,43.72]);
  assert.equal(rankSpark({...original,gold:5499},first.items).best.gold,4400);
  assert.equal((await watch({mode:'market',after:first.hash},io)).state,'unchanged');
  {
    const page=await syntheticListings(sharp,{fees:false});
    const reviewed=await watch({mode:'market',detail:true},{...io,
        read:async rect=>rect.width===3440?header:page});
    const flagged=reviewed.items.filter(c=>c.issues.length);
    assert.equal(flagged.length,3);
    assert.equal(reviewed.review.length,flagged.length);
    for (const [i,clip] of reviewed.review.entries()) {
      const box=flagged[i];
      assert.deepEqual(clip,await sharp(page).extract({left:0,top:box.top,
        width:805,height:box.bottom-box.top}).png().toBuffer());
    }
  }
  active=false;
  assert.equal((await watch({mode:'market'},io)).state,'wrong-panel');
});
