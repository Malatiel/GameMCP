import test from "node:test";
import assert from "node:assert/strict";
import {detectTooltip} from "./tooltip-vision.mjs";

const watch={x:22,y:13,width:370,height:199},point={x:230,y:130};
const panel={x:46,y:34,width:170,height:112};

// Paint RGBA frames directly. A moving striped backdrop also shows through
// the panel. Repeated H shapes stand in for contrasting glyphs.
function scene(t,boxes=[],{light=false,blank=false}={}){
  const width=416,height=240,data=Buffer.alloc(width*height*4,255);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
    const p=(y*width+x)*4,v=70+(x+y*5+t*47)%100;
    data[p]=data[p+1]=data[p+2]=v;
  }
  for(const box of boxes){
    for(let y=0;y<box.height;y++)for(let x=0;x<box.width;x++){
      const p=((y+box.y)*width+x+box.x)*4;
      const stroke=!blank&&x>10&&x<box.width-10&&y>9&&y<box.height-9&&
        y%15<9&&(x%10===2||x%10===7||y%15===4&&x%10>2&&x%10<7);
      const v=stroke?240:12+Math.floor(data[p]/12);
      data[p]=data[p+1]=data[p+2]=light?255-v:v;
    }
  }
  return {width,height,data};
}

function detect(boxes,options={},overrides={}){
  return detectTooltip({before:scene(0),first:scene(1,boxes,options),
    last:scene(2,boxes,options),watch,point,...overrides});
}

test("a translucent panel stays in absolute coordinates over a moving backdrop",()=>{
  assert.deepEqual(detect([panel]),{box:panel});
  const right={x:256,y:144,width:136,height:68};
  assert.deepEqual(detect([right],{light:true}),{box:right});
});

test("a small adjacent tooltip wins over the comparison panel and a pointer highlight",()=>{
  const large={x:22,y:13,width:168,height:172};
  const small={x:211,y:68,width:106,height:52};
  const highlight={x:212,y:124,width:40,height:42};
  assert.deepEqual(detect([large,small,highlight]),{box:small});
});

test("a gap separates aligned candidates and an equal choice stays unconfirmed",()=>{
  const left={x:30,y:28,width:120,height:92};
  const right={x:164,y:28,width:120,height:92};
  assert.equal(detect([left,right],{},{point:{x:157,y:86}}),null);
  assert.deepEqual(detect([left,right],{},{point:{x:290,y:86}}),{box:right});
});

test("moving pixels, a blink, flat dimming and pre-existing text are not tooltips",()=>{
  assert.equal(detect([]),null);
  assert.equal(detect([panel],{},{last:scene(2)}),null);
  assert.equal(detect([panel],{},{last:scene(2,[panel],{blank:true})}),null);
  assert.equal(detect([panel],{blank:true}),null);
  assert.equal(detect([panel],{},{before:scene(0,[panel])}),null);
  assert.equal(detect([panel],{},{point:{x:52,y:44}}),null);
});

test("invalid or out-of-scope pixels cannot supply evidence",()=>{
  const outside={x:257,y:25,width:130,height:96};
  assert.equal(detect([outside],{},{watch:{...watch,width:196}}),null);
  assert.equal(detect([panel],{},{watch:{...watch,x:-1}}),null);
  assert.equal(detect([panel],{},{last:{...scene(2),data:Buffer.alloc(10)}}),null);
});
