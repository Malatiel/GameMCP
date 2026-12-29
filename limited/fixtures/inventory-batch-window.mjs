// Preloaded only by inventory-batch-stdio.test.mjs. The compiled server gets
// virtual Win32 calls, a private profile directory and no desktop add-on.
import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {join} from "node:path";

const engine=new URL("../out-fast/dist/engine/limited.mjs",import.meta.url).href;
const processName="GameMCP.Virtual.Batch.exe";
registerHooks({
  resolve(spec,ctx,next){
    if(ctx.parentURL===engine){
      if(["../../profile-store.mjs","../../skill-store.mjs","../../memory-store.mjs"].includes(spec))
        return {url:pathToFileURL(join(process.cwd(),spec.slice(6))).href,shortCircuit:true};
      if(spec==="../index.js"){
        process.env.GAME_EXE=processName;
        return {url:import.meta.url,shortCircuit:true};
      }
    }
    const resolved=next(spec,ctx);
    if(resolved.url.endsWith(".node")&&!/\/sharp-win32-x64[-0-9.]*\.node$/.test(resolved.url))
      throw Error("Native desktop access forbidden in batch fixture");
    return resolved;
  }
});

const hwnd=17n,pid=417702,left=15,top=31,width=456,height=112;
const streaming=process.env.GAME_BATCH_FIXTURE==="streaming";
const mode=streaming?"plain":process.env.GAME_BATCH_FIXTURE;
if(!["plain","highlight","replacement","all-covered","already-covered","late-change"].includes(mode))throw Error("Unknown batch fixture");
const removed=new Set();
const counts={frames:0,stream:0,ocr:0,taps:[],moves:0};
const trace=()=>process.stderr.write("batch:"+JSON.stringify(counts)+"\n");
const valid=(target,processId)=>target===hwnd&&processId===pid;
const point=(x,y)=>x===left+16&&[top+8,top+36].includes(y)||
  y===top+72&&x>=left+176&&x<=left+320&&(x-left-176)%48===0;
const cell=x=>1+(x-left-176)/48;
let tab=false,hover=0,lingering=false,afterFirst=0;
function fill(data,x,y,w,h,rgba){
  const pixel=Buffer.from([...rgba,255]);
  for(let j=0;j<h;j++){
    const offset=((y+j)*width+x)*4;
    data.fill(pixel,offset,offset+4*w);
  }
}
const unexpected=()=>{throw Error("Unexpected native call")};
const engineFixture={
  computeChangeFraction:unexpected,dhashFromRaw:unexpected,hammingDistance:unexpected,
  win32GetForegroundWindow:()=>hwnd,win32EnumTopLevelWindows:()=>[hwnd],
  win32IsWindowVisible:()=>true,win32GetWindowText:()=>"Virtual inventory",
  win32GetWindowRect:()=>({left,top,right:left+width,bottom:top+height}),
  win32IsIconic:()=>false,win32IsZoomed:()=>false,win32IsWindowCloaked:()=>false,
  win32GetWindowLongPtrW:()=>0,win32GetWindow:()=>null,win32GetClassName:()=>"Fixture",
  win32IsWindowEnabled:()=>true,win32GetWindowThreadProcessId:()=>({processId:pid}),
  win32GetProcessIdentity:()=>({pid,processName,processStartTimeMs:1}),
  win32GameBuild:()=>"1010202030304040",
  win32WindowFromPoint:(x,y)=>point(x,y)?{root:hwnd,rootProcessId:pid}:null,
  win32LimitedReady:(target,id)=>valid(target,id)?"ready":"invalid",
  win32LimitedOcr(png){
    counts.ocr++;
    trace();
    const text=({32:"Storage",40:"Cargo"})[png.readUInt32BE(16)];
    if(!text)throw Error("Unexpected OCR crop");
    return JSON.stringify({words:[{text,bbox:{x:1,y:1,width:28,height:10}}]});
  },
  ...(streaming?{
    win32WgcSurveyFrame(target,id){
      if(!valid(target,id))throw Error("Unexpected target");
      counts.stream++;
      return engineFixture.win32WgcCaptureWindow(target);
    },
    win32WgcSurveyClose(){}
  }:{}),
  win32WgcCaptureWindow(target){
    if(target!==hwnd)throw Error("Unexpected target");
    counts.frames++;
    trace();
    const data=Buffer.alloc(width*height*4,Buffer.from([12,22,44,255]));
    // Both anchors are empty, but their calibrated PNG hashes must differ.
    fill(data,392,48,48,48,[14,22,44]);
    if(tab)fill(data,4,30,20,8,[182,112,30]);
    for(let i=1;i<=4;i++){
      if(removed.has(i)){
        fill(data,i*24,64,16,16,[147,81,4]);
        continue;
      }
      const x=152+(i-1)*48;
      if(hover===i&&mode!=="plain"&&mode!=="late-change"){
        fill(data,x,48,48,48,[12,48,18]);
        fill(data,344,48,mode==="all-covered"?96:48,48,[130,115,100]);
      }
      fill(data,x+11,59,26,26,[155,72+10*i,44]);
      for(let y=62;y<83;y+=5)fill(data,x+13,y,21,2,[28,201,157]);
      if(mode==="replacement"&&hover===i&&i===2)
        fill(data,x+16,60,8,21,[205,2,40]);
    }
    // Change a different cell's corner between the first move's final proof
    // and the fresh pre-hover frame for the second source.
    if(mode==="late-change"&&removed.has(1)&&++afterFirst>1)
      fill(data,152+3*48+3,51,2,2,[255,255,255]);
    // On the first post-transfer frame the overlay still covers the primary
    // anchor. Only subsequent reads can prove that the panel was restored.
    if(lingering){
      fill(data,344,48,48,48,[130,115,100]);
      lingering=false;
    }
    return {width,height,data};
  },
  win32MoveCursorAbsolute(x,y){
    if(!point(x,y))return {ok:false};
    counts.moves++;
    hover=y===top+72?cell(x):0;
    trace();
    return {ok:true};
  },
  win32LimitedTap(target,id,gesture,x,y){
    if(!valid(target,id)||!point(x,y))return false;
    if(gesture==="mouse-left"&&y===top+36){tab=true;return true}
    if(!tab||gesture!=="shift-right"||y!==top+72||hover!==cell(x))return false;
    counts.taps.push(hover);
    trace();
    if(removed.has(hover))throw Error("Repeated transfer");
    removed.add(hover);
    lingering=mode==="highlight"&&hover===1;
    return true;
  }
};
export default engineFixture;
