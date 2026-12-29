import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {existsSync} from "node:fs";
import {readTooltip} from "./tooltip-ocr.mjs";

const server=new URL("./out-fast/server.mjs",import.meta.url);
const sharp=existsSync(new URL("./node_modules/sharp/package.json",server))&&createRequire(server)("sharp");
const run=(name,body)=>test(name,{skip:!sharp},body);
const box={x:11,y:7,width:240,height:120};
const frame=()=>({width:270,height:150,data:Buffer.alloc(270*150*4,0)});
const word=(text,x,y,width,height=16)=>({text,bbox:{x,y,width,height}});
function ink(f,x,y){
  const i=((box.y+y)*f.width+box.x+x)*4;
  f.data.fill(255,i,i+4);
}
function percentage(f,x,y){
  // Two tall glyphs and three components of a percent sign.
  for(let i=0;i<16;i++){
    ink(f,x+2,y+i);
    ink(f,x+11,y+i);
    ink(f,x+30-Math.floor(i*0.7),y+i);
  }
  for(const [left,top] of [[x+17,y],[x+28,y+10]]){
    for(let i=0;i<6;i++)for(let j=0;j<6;j++)
      if(Math.min(i,j)===0||Math.max(i,j)===5)ink(f,left+i,top+j);
  }
}
function read(f,words,options={}){
  return readTooltip({frame:f,box,sharp,language:"ru-RU",check(){},
    ocr:async(png,lang)=>{
      assert.equal(lang,"ru-RU");
      const {width,height}=await sharp(png).metadata();
      const sx=width/box.width,sy=height/box.height;
      return words.map(({text,bbox:b})=>word(text,b.x*sx,b.y*sy,b.width*sx,b.height*sy));
    },...options});
}

run("a suffix needs visible percent ink, including the correct number of preceding digits",async()=>{
  const f=frame();
  for(const y of [5,30,55])percentage(f,10,y);
  for(let y=80;y<96;y++)for(const x of [11,19,27,35])ink(f,x,y);
  const result=await read(f,[word("3196",10,5,34),word("390/0",10,30,34),
    word("75/0",10,55,34),word("3196",10,80,34),word("+96",60,80,34),word("50/0",120,80,34)]);
  assert.deepEqual(result.lines,["31%","39%","75%","3196 +96 50/0"]);
  assert.deepEqual(result.uncertain,[3]);
  assert.equal(result.corrected,3);
});

run("a sign counts as ink and a conflicting glyph count remains unresolved",async()=>{
  const f=frame();
  for(const y of [10,40]){
    percentage(f,30,y);
    for(let i=0;i<9;i++){ink(f,15+i,y+8);ink(f,19,y+4+i)}
  }
  const result=await read(f,[word("+3996",15,10,49),word("+396",15,40,49)]);
  assert.deepEqual(result.lines,["+39%","+396"]);
  assert.deepEqual(result.uncertain,[1]);
});

run("group by baseline, keep signs and units, return absolute image coordinates",async()=>{
  const result=await read(frame(),[word("644",150,36,32),word("%",80,9,16),
    word("Щит",8,35,48),word("−31",38,8,35),word(":",58,38,5,10)]);
  assert.deepEqual(result.lines,["−31%","Щит: 644"]);
  assert.deepEqual(result.lineBoxes,[{x:49,y:15,width:58,height:17},{x:19,y:42,width:174,height:17}]);
  assert.deepEqual(result.uncertain,[]);
});

run("a neutral overlay crossing a muted heading is suppressed but the title still needs review",async()=>{
  const f=frame();
  for(let y=5;y<14;y++){
    for(let i=0;i<12;i++){
      ink(f,2+i,y);
      ink(f,box.width-16+i,y);
      const offset=4*((y+box.y)*f.width+box.x+31+i);
      f.data.set([90,168,173,255],offset);
    }
  }
  const result=await read(f,[],{ocr:async png=>{
    const {info,data}=await sharp(png).greyscale().raw().toBuffer({resolveWithObject:true});
    const sample=x=>data[Math.floor(9*info.height/box.height)*info.width+Math.floor(x*info.width/box.width)];
    assert.ok(sample(37)>sample(7)+50);
    return [word("Cargo",52,5,96),word("Weight",12,105,96)];
  }});
  assert.deepEqual(result.uncertain,[0]);
  assert.equal(result.lineBoxes[0].x,box.x);
  assert.equal(result.lineBoxes[0].width,box.width);
  assert.equal(result.lineBoxes[0].y,box.y);
});

run("invalid regions, cancellation and blank frames never yield readings",async()=>{
  const f=frame();
  await assert.rejects(read(f,[],{box:{...box,x:-1}}),/region/i);
  let done=false;
  await assert.rejects(read(f,[],{ocr:async()=>{done=true;return [word("12",0,0,20)]},
    check(){if(done)throw Error("superseded")}}),/superseded/);
  assert.deepEqual((await read(f,[])).lines,[]);
});

run("a malformed word cannot silently remove a protection marker from a valid title",async()=>{
  const title=word("Supplies",8,8,90);
  for(const invalid of [word("Keep",8,42,0),word("Keep",250,42,30),
    word("Keep",224,42,30),word("Keep",8,NaN,30),word(undefined,8,42,30)])
    await assert.rejects(read(frame(),[title,invalid]),/OCR word/);
});

const addon="./desktop-touch-engine.win32-x64-msvc.node";
test("Windows recognizes tooltip digits, percentage signs and genuine 96 suffixes together",
  {skip:!sharp||process.platform!=="win32"||!existsSync(new URL(addon,server))},async t=>{
    const {win32LimitedOcr}=createRequire(server)(addon);
    const width=400,height=175,rows=["Bonus +39%","Shield 644","Speed +31%","Total 3196","Gold +96"];
    const text=rows.map((s,i)=>'<text x="20" y="'+(30+32*i)+'" fill="white" font-size="24" font-family="Arial">'+s+'</text>');
    const svg='<svg width="400" height="175"><rect width="100%" height="100%" fill="black"/>'+text.join("")+'</svg>';
    const data=await sharp(Buffer.from(svg)).ensureAlpha().raw().toBuffer();
    let language;
    const result=await readTooltip({frame:{width,height,data},box:{width,height,x:0,y:0},
      sharp,language:"en-US",check(){},ocr:async(png,lang)=>{
        const out=JSON.parse(await win32LimitedOcr(png,lang));
        if(out.error)throw Error(out.error);
        language=out.language;
        return out.words;
      }});
    if(!/^en\b/i.test(language))return t.skip("English Windows OCR not installed");
    assert.deepEqual(result.lines.map(line=>line.match(/[+0-9%]+$/)?.[0]),["+39%","644","+31%","3196","+96"]);
  });
