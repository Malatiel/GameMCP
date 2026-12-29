// The launcher chooses the executable. Packs are strictly data and cannot
// select another process, introduce actions or provide an import specifier.
import {readFileSync,readdirSync,lstatSync} from "node:fs";
import {join} from "node:path";
const id=/^[a-z][a-z0-9-]{0,39}$/;
const utf8=new TextDecoder("utf-8",{fatal:true});
const only=(v,keys)=>v&&typeof v==="object"&&!Array.isArray(v)&&
  Object.keys(v).every(k=>keys.includes(k));
const norm=s=>s.toLowerCase().replace(/\.exe$/,"");
export function adapterFor(exe,choice,dir=join(import.meta.dirname,"adapters")){
  const fallback={id:"generic",panels:[],language:"en-US",market:false};
  if(choice==="generic"||!exe)return fallback;
  if(!lstatSync(dir).isDirectory())throw Error("Invalid adapter directory");
  const names=readdirSync(dir).filter(n=>n.endsWith(".json"));
  if(names.length>64)throw Error("Too many adapters");
  const candidates=[];
  for(const name of names){
    const path=join(dir,name),stat=lstatSync(path);
    if(!stat.isFile()||stat.size>16384||!id.test(name.slice(0,-5)))throw Error("Invalid adapter file");
    const a=JSON.parse(utf8.decode(readFileSync(path)));
    if(!only(a,["id","executables","language","panels"])||a.id!==name.slice(0,-5)||a.id==="generic"||
      !["en-US","ru-RU"].includes(a.language)||!Array.isArray(a.executables)||
      !a.executables.length||a.executables.length>16||a.executables.some(s=>typeof s!=="string"||
        !/^[\p{L}\d_. -]{1,120}\.exe$/iu.test(s))||
      new Set(a.executables.map(norm)).size!==a.executables.length||
      !Array.isArray(a.panels)||a.panels.length>32||
      a.panels.some(p=>!only(p,["id","label"])||typeof p.id!=="string"||!id.test(p.id)||
        typeof p.label!=="string"||!/^[^\s\p{C}]{1,60}$/u.test(p.label))||
      new Set(a.panels.map(p=>p.id)).size!==a.panels.length||
      new Set(a.panels.map(p=>p.label.toLowerCase())).size!==a.panels.length)
      throw Error("Invalid game adapter "+name);
    if((!choice||choice===a.id)&&a.executables.some(s=>norm(s)===norm(exe)))
      candidates.push({...a,market:a.id==="poe2"&&norm(exe)==="pathofexilesteam"&&a.language==="ru-RU"});
  }
  if(candidates.length>1||choice&&!candidates.length)throw Error("Ambiguous or incompatible GAME_ADAPTER");
  return candidates[0]??fallback;
}

// Match only words read on the current frame. No click coordinates or input
// observations are returned, even when the pack is trusted by the host.
export async function inspectPanels(adapter,arg,io){
  const region=arg.region??{x:0,y:0,width:io.width,height:io.height};
  const png=await io.read(region);
  const scaled=Math.max(region.width,region.height)>3840?
    await io.sharp(png).resize(3840,3840,{fit:"inside"}).png().toBuffer():png;
  const elements=await io.ocr(scaled,arg.language);
  const panels=[],ambiguous=[];
  for(const panel of adapter.panels){
    const matches=elements.filter(e=>e.text?.trim().toLowerCase()===panel.label.toLowerCase());
    if(matches.length>1)ambiguous.push(panel.id);
    else if(matches.length===1)panels.push(panel.id);
  }
  return {state:ambiguous.length?"review":panels.length?"ready":"unknown",adapter:adapter.id,panels,ambiguous};
}

export async function observe(adapter,arg,api,io){
  const market=adapter.market&&arg.language===adapter.language&&api.supportsMarket(io.width,io.height);
  if(arg.mode==="scan"||arg.mode==="market"){
    if(!market)throw Error("Listings require a supported market adapter and viewport");
    return arg.mode==="scan"?api.scan(arg,io):api.watch(arg,io);
  }
  if(arg.mode==="hud"){
    if(market)return api.watch(arg,io);
    if(adapter.panels.length&&arg.language===adapter.language)return inspectPanels(adapter,arg,io);
    return api.memory({...arg,mode:"layout"},io);
  }
  if(arg.mode==="change")return api.watch(arg,io);
  if(["auto","layout","study","learn"].includes(arg.mode))return api.memory(arg,io);
  if(["icon","character","events","recall"].includes(arg.mode))return api[arg.mode](arg,io);
  throw Error("Unsupported observation");
}
