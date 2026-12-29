import test from "node:test";
import assert from "node:assert/strict";
import {detectTooltip,hasTooltipStrokes} from "./tooltip-vision.mjs";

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

test("a compact shortcut panel across the pointer must not replace the card at a screen edge",()=>{
  const bounds={x:0,y:0,width:416,height:240};
  for(const light of [false,true]){
    for(const [card,hint,p] of [
      [{x:184,y:0,width:232,height:128},{x:348,y:168,width:60,height:32},{x:360,y:163}],
      [{x:0,y:112,width:232,height:128},{x:7,y:40,width:60,height:32},{x:12,y:77}],
      [{x:0,y:36,width:198,height:150},{x:240,y:75,width:60,height:32},{x:236,y:88}]
    ]){
      assert.deepEqual(detect([card,hint],{light},{point:p,watch:bounds}),{box:card});
    }
  }
});

test("a hint cannot stand in for an unstable, blank or title-only larger card",()=>{
  const card={x:160,y:16,width:232,height:112},hint={x:311,y:163,width:60,height:32};
  const p={x:320,y:159};
  const blank=(t,keep=0)=>{
    const f=scene(t,[card,hint]),withoutText=scene(t,[card],{blank:true});
    for(let y=card.y+keep;y<card.y+card.height;y++){
      const start=(y*f.width+card.x)*4;
      withoutText.data.copy(f.data,start,start,start+4*card.width);
    }
    return f;
  };
  assert.equal(detect([card,hint],{},{point:p,first:blank(1),last:blank(2)}),null);
  assert.equal(detect([card,hint],{},{point:p,last:blank(2)}),null);
  assert.equal(detect([card,hint],{},{point:p,first:blank(1,28),last:blank(2,28)}),null);
});

test("a closer hint cannot break a tie between two plausible cards",()=>{
  const bounds={x:0,y:0,width:416,height:240};
  const left={x:0,y:0,width:168,height:220},upper={x:181,y:0,width:184,height:120};
  const hint={x:214,y:157,width:52,height:32},p={x:206,y:151};
  for(const card of [left,upper]){
    assert.deepEqual(detect([card,hint],{},{point:p,watch:bounds}),{box:card});
  }
  assert.equal(detect([left,upper,hint],{},{point:p,watch:bounds}),null);
});

test("a gap separates aligned candidates and an equal choice stays unconfirmed",()=>{
  const left={x:30,y:28,width:120,height:92};
  const right={x:164,y:28,width:120,height:92};
  assert.equal(detect([left,right],{},{point:{x:157,y:86}}),null);
  assert.deepEqual(detect([left,right],{},{point:{x:290,y:86}}),{box:right});
});

test("a narrow seam between comparison cards never yields one combined reading",()=>{
  const left={x:30,y:28,width:120,height:92};
  for(const gap of [1,2,4,6]){
    const right={...left,x:150+gap};
    const below={...left,y:120+gap,height:76};
    for(const neighbor of [right,below]){
      const out=detect([left,neighbor],{},{point:{x:295,y:165}});
      assert.ok(out===null||out.box.width<=left.width&&out.box.height<=left.height,JSON.stringify(out));
    }
  }
});

test("a thin rim crossing an unchanged background preserves the entire card",()=>{
  const card={x:170,y:0,width:246,height:190};
  const bounds={x:0,y:0,width:416,height:240};
  const before=scene(0),first=scene(1,[card]),last=scene(2,[card]);
  // A grid line and a partly transparent footer produce two near-tied
  // bottom edges. The outer one includes the end of the last line.
  for(const f of [first,last]){
    for(let i=card.x;i<card.x+card.width;i++){
      for(let j=card.y;j<card.y+card.height;j++){
        if(i!==400&&!(j>=171&&j<179)&&!(j>=182&&i%5===0))continue;
        const k=(j*f.width+i)*4;
        before.data.copy(f.data,k,k,k+4);
      }
    }
  }
  const chosen=detectTooltip({before,first,last,point:{x:378,y:229},watch:bounds});
  assert.deepEqual(chosen,{box:card});
});

test("a persistent title cannot confirm a disappearing or newly arriving glyph",()=>{
  const first=scene(1,[panel]),last=scene(2,[panel]);
  // A single strong stroke on an otherwise empty text baseline.
  for(let y=panel.y+25;y<panel.y+29;y++){
    const p=(y*last.width+panel.x+40)*4;
    last.data.fill(240,p,p+3*4);
  }
  assert.equal(detect([panel],{},{first,last}),null);
  assert.equal(detect([panel],{},{first:last,last:first}),null);
});

test("a dismissal mask only filters the specified byte offsets and cannot authorize acquisition",()=>{
  const before=scene(0),first=scene(1,[panel]),last=scene(2,[panel]);
  const body=p=>Math.floor(p/4/first.width)>panel.y+30;
  assert.equal(hasTooltipStrokes(panel,before,first,last,false,body),true);
  assert.equal(hasTooltipStrokes(panel,before,first,last,false,()=>true),false);
  assert.equal(hasTooltipStrokes(panel,before,first,last,true,()=>assert.fail("acquisition used mask")),true);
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
