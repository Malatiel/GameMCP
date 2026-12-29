// Preloaded in the test child only. The real server, transport, recognizer and
// guarded input handlers run against a virtual window with one red button.
import {registerHooks} from "node:module";
import {pathToFileURL} from "node:url";
import {join} from "node:path";

const engine=new URL("../out-fast/dist/engine/limited.mjs",import.meta.url).href;
const processName="GameMCP.Virtual.Director.exe";
const isolatedProfiles=process.env.GAME_SKILLS==="1";
const sceneFixture=process.env.GAME_SCENE_FIXTURE==="1";
const pointerFixture=process.env.GAME_POINTER_FIXTURE;
const bench=process.env.GAME_SURVEY_FIXTURE==="bench";
const surveyFixture=bench||isolatedProfiles&&process.env.GAME_SURVEY_FIXTURE==="1";
registerHooks({
  resolve(spec,ctx,next){
    // The test launches with write access to this temporary directory only.
    // Run unchanged store modules with their own adjacent profiles.
    if(isolatedProfiles&&ctx.parentURL===engine&&["../../profile-store.mjs","../../skill-store.mjs","../../memory-store.mjs"].includes(spec))
      return {url:pathToFileURL(join(process.cwd(),spec.slice(6))).href,shortCircuit:true};
    if(ctx.parentURL===engine&&spec==="../index.js"){
      // No configured target unless the synthetic binding was selected.
      process.env.GAME_EXE=processName;
      return {url:import.meta.url,shortCircuit:true};
    }
    const resolved=next(spec,ctx);
    // Fail closed on a changed binding import. Sharp is the only permitted addon.
    if(resolved.url.endsWith(".node")&&!/\/sharp-win32-x64[-0-9.]*\.node$/.test(resolved.url))
      throw Error("Native desktop access forbidden in this fixture");
    return resolved;
  }
});

const hwnd=123n,pid=417701,left=101,top=202,width=80,height=64;
const inventory=isolatedProfiles&&process.env.GAME_INPUT==="1";
const point=(x,y)=>bench?x===left+12&&y>=top+4&&y<=top+60&&(y-top-4)%8===0:
  x===left+16&&y===top+24||inventory&&x===left+12&&(y===top+5||y===top+41);
let tab=false,transferred=false,inventoryCard=false;
const unexpected=()=>{throw Error("Unexpected native call")};
let moves=0,taps=0,tooltip=0,seenAfterHover=false,clicked=false;
export default {
  computeChangeFraction:unexpected,dhashFromRaw:unexpected,hammingDistance:unexpected,
  win32GetForegroundWindow:()=>hwnd,win32EnumTopLevelWindows:()=>[hwnd],
  win32IsWindowVisible:()=>true,win32GetWindowText:()=>"Director test window",
  win32GetWindowRect:()=>({left,top,right:left+width,bottom:top+height}),
  win32IsIconic:()=>false,win32IsZoomed:()=>false,win32IsWindowCloaked:()=>false,
  win32GetWindowLongPtrW:()=>0,win32GetWindow:()=>null,win32GetClassName:()=>"Fixture",
  win32IsWindowEnabled:()=>true,win32GetWindowThreadProcessId:()=>({processId:pid}),
  win32GetProcessIdentity:()=>({pid,processName,processStartTimeMs:1}),
  win32GameBuild:()=>"1111222233334444",
  win32LimitedOcr(png){
    if(pointerFixture){
      return JSON.stringify({words:[{text:`moves=${moves},taps=${taps}`,bbox:{x:1,y:1,width:70,height:8}}]});
    }
    if(sceneFixture&&!isolatedProfiles){
      return JSON.stringify({words:[{text:clicked?"Ready":"Play",bbox:{x:12,y:20,width:8,height:8}}]});
    }
    if(!isolatedProfiles&&!bench)throw Error("Unexpected OCR request");
    const text=({25:"Storage",26:"Inventory",27:surveyFixture&&tooltip?"Power: "+tooltip:null,
      60:inventory&&!surveyFixture?"Fruit":null})[png.readUInt32BE(16)];
    return JSON.stringify({words:text?[{text,bbox:{x:1,y:1,width:23,height:8}}]:[]});
  },
  win32LimitedReady:pointerFixture==="missing"?undefined:(target,processId)=>{
    if(target!==hwnd||processId!==pid)throw Error("Unexpected readiness target");
    if(pointerFixture==="held")return "modifier_or_mouse_held";
    if(pointerFixture==="captured"||pointerFixture==="after"&&moves)return "mouse_captured";
    return "ready";
  },
  win32WindowFromPoint:(x,y)=>point(x,y)?{root:hwnd,rootProcessId:pid}:null,
  win32WgcCaptureWindow(target){
    if(target!==hwnd)throw Error("Unexpected target");
    if(moves===1)seenAfterHover=true;
    const data=Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]));
    for(let y=20;y<28;y++)for(let x=12;x<20;x++){
      const offset=transferred?25*width+46:0;
      data[(y*width+x+offset)*4+(clicked?1:0)]=255;
    }
    if(tab)data[(41*width+12)*4+1]=255;
    if(inventoryCard){
      for(let y=30;y<60;y++)for(let x=45;x<79;x++){
        const n=x>53&&x<70&&x%4<2&&y>38&&y<52?240:70;
        data.writeUInt32LE((0xff000000+n*65793)>>>0,(y*width+x)*4);
      }
    }
    if(surveyFixture)data[(21*width+41)*4]=tooltip;
    return {width,height,data};
  },
  win32MoveCursorAbsolute(x,y){
    if(!point(x,y))return {ok:false};
    moves++;
    inventoryCard=inventory&&!surveyFixture&&!transferred&&x===left+16&&y===top+24;
    tooltip=bench?1+(y-top-4)/8:moves;
    return {ok:true};
  },
  win32LimitedTap(target,processId,action,x,y){
    taps++;
    if(pointerFixture)return target===hwnd&&processId===pid&&action==="mouse-left"&&point(x,y);
    if(surveyFixture)throw Error("Survey must never tap");
    if(inventory){
      if(target!==hwnd||processId!==pid||!point(x,y)||transferred)return false;
      if(action==="mouse-left"&&y===top+41){tab=true;return true}
      if(tab&&action==="shift-right"&&y===top+24){transferred=true;return true}
      return false;
    }
    if(target!==hwnd||processId!==pid||action!=="mouse-left"||!point(x,y)||
       !seenAfterHover||moves!==2||clicked)return false;
    clicked=true;
    return true;
  }
};
