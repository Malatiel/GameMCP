// Preloaded in the test child only. The real server, transport, recognizer and
// guarded input handlers run against a virtual window with one red button.
import {registerHooks} from "node:module";

const engine=new URL("../out-fast/dist/engine/limited.mjs",import.meta.url).href;
const processName="GameMCP.Virtual.Director.exe";
registerHooks({
  resolve(spec,ctx,next){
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
const point=(x,y)=>x===left+16&&y===top+24;
const unexpected=()=>{throw Error("Unexpected native call")};
let moves=0,seenAfterHover=false,clicked=false;
export default {
  computeChangeFraction:unexpected,dhashFromRaw:unexpected,hammingDistance:unexpected,
  win32GetForegroundWindow:()=>hwnd,win32EnumTopLevelWindows:()=>[hwnd],
  win32IsWindowVisible:()=>true,win32GetWindowText:()=>"Director test window",
  win32GetWindowRect:()=>({left,top,right:left+width,bottom:top+height}),
  win32IsIconic:()=>false,win32IsZoomed:()=>false,win32IsWindowCloaked:()=>false,
  win32GetWindowLongPtrW:()=>0,win32GetWindow:()=>null,win32GetClassName:()=>"Fixture",
  win32IsWindowEnabled:()=>true,win32GetWindowThreadProcessId:()=>({processId:pid}),
  win32GetProcessIdentity:()=>({pid,processName,processStartTimeMs:1}),
  win32LimitedReady:()=>"virtual-window",
  win32WindowFromPoint:(x,y)=>point(x,y)?{root:hwnd,rootProcessId:pid}:null,
  win32WgcCaptureWindow(target){
    if(target!==hwnd)throw Error("Unexpected target");
    if(moves===1)seenAfterHover=true;
    const data=Buffer.alloc(width*height*4,Buffer.from([0,0,0,255]));
    for(let y=20;y<28;y++)for(let x=12;x<20;x++)data[(y*width+x)*4+(clicked?1:0)]=255;
    return {width,height,data};
  },
  win32MoveCursorAbsolute(x,y){
    if(!point(x,y))return {ok:false};
    moves++;
    return {ok:true};
  },
  win32LimitedTap(target,processId,action,x,y){
    if(target!==hwnd||processId!==pid||action!=="mouse-left"||!point(x,y)||
       !seenAfterHover||moves!==2||clicked)return false;
    clicked=true;
    return true;
  }
};
