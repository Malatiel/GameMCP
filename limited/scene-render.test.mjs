import test from "node:test";
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {asciiScene,reviewScene} from "./scene-render.mjs";

const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
const white=[255,255,255,255];
function scene(width,height){
  const data=Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]));
  return {frame:{width,height,data},region:{x:0,y:0,width,height},objects:[],sharp};
}
function paint({frame:{width,data}},box,pixel=white){
  const rgba=Buffer.from(pixel);
  for(let y=box.y;y<box.y+box.height;y++){
    const start=(y*width+box.x)*4;
    data.fill(rgba,start,start+box.width*4);
  }
}
function contains(a,b){
  return a.x<=b.x&&a.y<=b.y&&a.x+a.width>=b.x+b.width&&a.y+a.height>=b.y+b.height;
}
async function checkClips({frame,region},{images,regions}){
  assert.equal(images.length,regions.length);
  for(const [i,png] of images.entries()){
    const r=regions[i];
    assert.ok(contains(region,r));
    assert.ok(r.width>0&&r.width<=384&&r.height>0&&r.height<=192);
    assert.ok(Buffer.isBuffer(png)&&png.length<=320*1024);
    assert.equal((await sharp(png).metadata()).format,"png");
    const {info,data}=await sharp(png).ensureAlpha().raw().toBuffer({resolveWithObject:true});
    assert.deepEqual([info.width,info.height,info.channels],[r.width,r.height,4]);
    for(let y=0;y<r.height;y++){
      const offset=((y+r.y)*frame.width+r.x)*4;
      assert.ok(data.subarray(y*r.width*4,(y+1)*r.width*4)
        .equals(frame.data.subarray(offset,offset+r.width*4)));
    }
  }
}

test("ASCII follows visible brightness in the requested rectangle, including spaces",async()=>{
  const io=scene(18,9);
  paint(io,io.region);
  io.region={x:3,y:1,width:10,height:6};
  paint(io,io.region,[0,0,0,255]);
  paint(io,{x:6,y:1,width:5,height:6});
  paint(io,{x:11,y:1,width:2,height:6},[255,255,255,0]);
  const output=await asciiScene(io);
  assert.equal(output,Array(3).fill("   @@@@@  ").join("\n"));
  assert.equal(await asciiScene(io),output);
  const c=scene(3,2);
  paint(c,{x:0,y:0,width:1,height:2},[255,0,0,255]);
  paint(c,{x:1,y:0,width:1,height:2},[0,255,0,255]);
  paint(c,{x:2,y:0,width:1,height:2},[0,0,255,255]);
  const [red,green,blue]=[...await asciiScene(c)].map(glyph=>" .:-=+*#%@".indexOf(glyph));
  assert.ok(green>red&&red>blue&&blue>=0);
});

test("ASCII corrects character aspect, never enlarges and caps portrait height",async()=>{
  for(const [w,h,cols,c,r] of [[1,1,1,1,1],[1440,1080,undefined,100,38],[10,1000,100,2,100],
    [1920,1080,240,240,68],[8,8,2,2,1]]){
    const text=await asciiScene({...scene(w,h),columns:cols});
    const rows=text.split("\n");
    assert.equal(rows.length,r);
    assert.ok(rows.every(row=>row.length===c&&/^[ -~]+$/.test(row)));
  }
});

test("a static map sends each clipped detail once even when more than three are available",async()=>{
  const io=scene(600,280);
  io.region={x:31,y:9,width:556,height:233};
  for(let i=0;i<5;i++){
    const obj={id:"id"+i,kind:"button",label:"Use",ambiguous:true,
      x:31+i*115,y:9+i*50,width:90,height:33};
    io.objects.push(obj);
    paint(io,obj,[200,100+i,100,130]);
  }
  io.objects.splice(1,0,{...io.objects[0],x:32,id:"overlap"});
  const bytes=Buffer.from(io.frame.data);
  const a=await reviewScene(io);
  assert.deepEqual(a.regions.map(r=>r.id),["id0","id1","id2"]);
  assert.ok(a.regions.every(r=>r.reason==="ambiguous"));
  assert.ok(a.signatures.every(s=>/^[a-f0-9]{24}$/.test(s)));
  await checkClips(io,a);
  assert.deepEqual(await reviewScene(io),a);
  assert.ok(io.frame.data.equals(bytes));
  paint(io,{x:0,y:0,width:30,height:250});
  const b=await reviewScene({...io,previous:a.signatures});
  assert.deepEqual(b,{regions:[],images:[],signatures:a.signatures});
  paint(io,{x:161,y:70,width:1,height:1},[200,101,100,255]);
  const c=await reviewScene({...io,previous:b.signatures});
  assert.deepEqual(c.regions,[a.regions[1]]);
  assert.notEqual(c.signatures[1],b.signatures[1]);
  await checkClips(io,c);
  assert.deepEqual(await reviewScene({...io,limit:0}),{regions:[],images:[],signatures:[]});
});

test("unknown areas include isolated colour edges but exclude recognized elements",async()=>{
  const io=scene(1480,820);
  paint(io,io.region,[96,0,0,255]);
  io.region={x:100,y:62,width:1310,height:650};
  const known={x:154,y:80,width:145,height:48,kind:"text",label:"Example",id:"known"};
  const icon={x:1210,y:506,width:48,height:48};
  paint(io,known);
  io.objects.push(known);
  const a=await reviewScene(io);
  assert.deepEqual(a.regions,[]);
  paint(io,icon,[0,0,195,255]);
  const b=await reviewScene(io);
  assert.equal(b.images.length,1);
  assert.equal(b.regions[0].reason,"unmapped");
  assert.ok(contains(b.regions[0],icon));
  await checkClips(io,b);
  assert.deepEqual((await reviewScene({...io,previous:b.signatures})).regions,[]);
  assert.equal((await reviewScene({...io,objects:[]})).images.length,2);
});

test("duplicate table units stay in text and do not crowd out ambiguous controls",async()=>{
  const io=scene(400,200);
  for(let i=0;i<4;i++){
    const field={x:22,y:12+i*48,width:30,height:17,label:"kg",kind:"text",ambiguous:true};
    io.objects.push(field);
    paint(io,field);
  }
  const button={x:300,y:92,width:56,height:22,label:"Go",kind:"tab",ambiguous:true,id:"tab1"};
  io.objects.push(button);
  paint(io,button);
  const a=await reviewScene({...io,limit:1});
  assert.deepEqual(a.regions.map(r=>r.id),["tab1"]);
  const b=await reviewScene(io);
  assert.deepEqual(b,a);
});

test("oversized unknown and unrecognized dense graphics stay inside the crop and byte budget",async()=>{
  const io=scene(900,600);
  io.region={x:8,y:4,width:884,height:589};
  let seed=1;
  for(let i=0;i<io.frame.data.length;i++){
    seed=(Math.imul(seed,1664525)+1013904223)>>>0;
    io.frame.data[i]=i%4===3?255:seed>>>24;
  }
  const a=await reviewScene(io);
  assert.equal(a.regions.length,1);
  assert.equal(a.regions[0].reason,"unmapped");
  await checkClips(io,a);
  const b=await reviewScene({...io,objects:[{...io.region,kind:"unknown",id:"unknown"}]});
  assert.deepEqual(b.regions,[{x:258,y:203,width:384,height:192,reason:"unknown",id:"unknown"}]);
  await checkClips(io,b);
});

test("reject malformed inputs, untrusted object coordinates and invalid budgets",async()=>{
  const io=scene(10,8);
  for(const method of [asciiScene,reviewScene]){
    await assert.rejects(method({...io,frame:{...io.frame,data:Buffer.alloc(10)}}),/RGBA/);
    for(const patch of [{x:-1},{x:0.1},{y:Infinity},{width:0},{height:9}]){
      await assert.rejects(method({...io,region:{...io.region,...patch}}),/region/);
    }
  }
  for(const columns of [0,1.1,241])await assert.rejects(asciiScene({...io,columns}),/columns/);
  for(const limit of [-1,0.5,4])await assert.rejects(reviewScene({...io,limit}),/limit/);
  await assert.rejects(reviewScene({...io,objects:[{...io.region,x:1}]}),/objects/);
  await assert.rejects(reviewScene({...io,previous:["untrusted"]}),/signatures/);
});
