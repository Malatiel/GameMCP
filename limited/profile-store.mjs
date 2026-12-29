// Host only. Neither paths nor filenames are supplied by the MCP client.
import {createHash,randomBytes} from "node:crypto";
import {
  closeSync,fstatSync,lstatSync,openSync,readdirSync,readSync,realpathSync,renameSync,
  unlinkSync,writeFileSync
} from "node:fs";
import {join,relative,resolve} from "node:path";
import {isProxy} from "node:util/types";

const limit=2*1024*1024;
const quota=32*1024*1024;
const ttl=90*86400000;
const hash=s=>createHash("sha256").update(s).digest("hex");
const empty=(warning)=>({revision:"",data:null,...(warning?{warning}:{})});
const failed=(warning,revision="")=>({ok:false,revision,warning});
const stat=path=>lstatSync(path,{throwIfNoEntry:false,bigint:true});
const same=(a,b)=>a&&b&&a.dev===b.dev&&a.ino===b.ino;
const regular=s=>s?.isFile()&&s.nlink===1n&&s.size<=limit;

function directoryOK(dir) {
  // A junction is a symlink to lstat on Windows. Also reject linked ancestors.
  return stat(dir)?.isDirectory() && relative(dir,realpathSync.native(dir))==="";
}

// Check descriptors before JSON.stringify can invoke accessors or toJSON.
// Charge a lower bound before expanding shared references. The serialized
// UTF-8 byte count still determines the exact limit for each store.
export function plainJsonObject(value,budget,depth=0){
  budget.left-=typeof value==="string"?value.length+2:1;
  if(budget.left<0)return false;
  if(value===null||typeof value!=="object")
    return depth>0&&(value===null||typeof value==="string"||typeof value==="boolean"||Number.isFinite(value));
  if(depth>64||isProxy(value))return false;
  const proto=Object.getPrototypeOf(value),array=Array.isArray(value);
  if(array?(!depth||proto!==Array.prototype):(proto!==Object.prototype&&proto!==null))return false;
  const keys=Reflect.ownKeys(value);
  if(array&&keys.length!==value.length+1)return false;
  for(const key of keys){
    if(array&&key==="length")continue;
    if(typeof key!=="string"||["__proto__","constructor","prototype","toJSON"].includes(key))return false;
    if(array&&(!/^(0|[1-9]\d*)$/.test(key)||Number(key)>=value.length))return false;
    if(!array)budget.left-=key.length+3;
    const descriptor=Object.getOwnPropertyDescriptor(value,key);
    if(!descriptor.enumerable||!plainJsonObject(descriptor.value,budget,depth+1))return false;
  }
  return true;
}

function encode(game,data,nonce) {
  if(typeof nonce!=="string"||!/^[a-f0-9]{32}$/.test(nonce))throw Error("Invalid nonce");
  if(!plainJsonObject(data,{left:limit}))throw Error("Invalid profile");
  const json=JSON.stringify(data);
  if(Buffer.byteLength(json)>limit)throw Error("Profile too large");
  // The random generation prevents an old writer from winning after A -> B -> A.
  // This detects accidental damage, not malicious edits by the local account.
  const revision=hash("1:"+game+":"+nonce+":"+json);
  const bytes=Buffer.from(`{"format":1,"game":"${game}","nonce":"${nonce}","revision":"${revision}","data":${json}}`);
  if(bytes.length>limit)throw Error("Profile too large");
  return {bytes,revision};
}

function load(path,game) {
  const entry=stat(path);
  if(!entry)return empty();
  if(!regular(entry))return empty("Unsafe or oversized game profile");
  const fd=openSync(path,"r");
  try {
    const file=fstatSync(fd,{bigint:true});
    if(!same(entry,file)||!regular(file))return empty("Game profile changed while opening");
    // Bound the read even if another program appends to the file.
    const bytes=Buffer.alloc(Number(file.size));
    for(let n=0;n<bytes.length;) {
      const count=readSync(fd,bytes,n,bytes.length-n,null);
      if(!count)return empty("Game profile truncated");
      n+=count;
    }
    const {nonce,data}=JSON.parse(bytes.toString("utf8"));
    const verified=encode(game,data,nonce);
    if(!verified.bytes.equals(bytes))return empty("Game profile integrity check failed");
    return {revision:verified.revision,data};
  }finally{closeSync(fd)}
}

function update(dir,game,expected,{next,evict}) {
  const path=join(dir,game+".json"),pending=join(dir,game+".pending");
  let owned;
  try {
    if(!directoryOK(dir))return failed("Game profile directory unavailable");
    // The exclusive staging file is also the per-game writer lock. Check the
    // revision *under* that lock. A crash leaves at worst a pending file.
    const fd=openSync(pending,"wx",0o600);
    try {
      owned=fstatSync(fd,{bigint:true});
      const current=load(path,game);
      if(current.warning)return failed(current.warning);
      if(current.revision!==expected)return failed("Game profile revision conflict",current.revision);
      if(evict) {
        // A newer visit or any replacement since selection cancels eviction.
        const fresh=stat(path);
        if(!directoryOK(dir)||!regular(fresh)||!same(fresh,evict)||fresh.mtimeNs!==evict.mtimeNs)
          return failed("Game profile changed during cleanup");
        unlinkSync(path);
        return {ok:true,revision:""};
      }
      writeFileSync(fd,next.bytes);
    }finally{closeSync(fd)}
    // Node's permission model disables fsync. Close and rename in the same
    // directory so readers see one complete generation, even during writes.
    const staged=stat(pending);
    if(!directoryOK(dir)||!same(owned,staged)||!regular(staged)||Number(staged.size)!==next.bytes.length)
      return failed("Game profile staging file changed");
    renameSync(pending,path);
    owned=undefined;
    return {ok:true,revision:next.revision};
  }catch(error){
    return failed(error.code==="EEXIST"?"Game profile writer busy or interrupted":"Game profile save failed");
  }finally{
    if(owned)try{if(directoryOK(dir)&&same(owned,stat(pending)))unlinkSync(pending)}catch{}
  }
}

const counts=()=>({ageDays:ttl/86400000,maxBytes:quota,count:0,bytes:0,eligible:0,eligibleBytes:0,removed:0,freed:0,skipped:0});
function maintain(dir,active,{apply=false,includeExpiredSelf=false,now=Date.now()}={}) {
  const result=counts();
  try {
    if(!Number.isSafeInteger(now)||now<0||typeof apply!=="boolean"||typeof includeExpiredSelf!=="boolean"||!directoryOK(dir))
      return {...result,warning:"Game profile maintenance unavailable"};
    const candidates=[];
    for(const name of readdirSync(dir)) {
      const game=name.match(/^([a-f0-9]{64})\.json$/)?.[1];
      if(!game)continue;
      try {
        const path=join(dir,name),file=stat(path);
        const {revision}=load(path,game);
        if(!revision||!regular(file)||!same(file,stat(path))){
          result.skipped++;
          continue;
        }
        const bytes=Number(file.size),mtime=Number(file.mtimeMs);
        result.count++;
        result.bytes+=bytes;
        // Only a host that has checked the game is stopped may opt in. Quota
        // pressure alone must never displace this host's own fresh profile.
        if(game!==active||(includeExpiredSelf&&now-mtime>=ttl))candidates.push({game,revision,file,bytes,mtime});
      }catch{result.skipped++}
    }
    // Keep the plan fixed even if an old file becomes busy. Never compensate
    // for a skipped item by evicting an unplanned, more recent profile.
    candidates.sort((a,b)=>a.mtime-b.mtime||a.game.localeCompare(b.game));
    for(const {game,revision,file,bytes,mtime} of candidates) {
      if(now-mtime<ttl&&result.bytes-result.eligibleBytes<=quota)break;
      result.eligible++;
      result.eligibleBytes+=bytes;
      if(!apply)continue;
      if(!update(dir,game,revision,{evict:file}).ok){result.skipped++;continue}
      result.removed++;
      result.freed+=bytes;
    }
  }catch{result.warning="Game profile maintenance unavailable"}
  return result;
}

export function openProfiles(executable,{directory=join(import.meta.dirname,"profiles"),profile=""}={}) {
  const name=typeof executable==="string"?executable.normalize("NFC").trim().toLowerCase().replace(/\.exe$/,""):"";
  if(!/^[\p{L}\d_. -]{1,120}$/u.test(name)||!/[\p{L}\d_]/u.test(name)||typeof directory!=="string"||!directory||
      typeof profile!=="string"||!/^[a-z0-9_-]{0,32}$/.test(profile)) {
    const message="Invalid game profile configuration";
    return {game:"",read:()=>empty(message),commit:()=>failed(message),maintenance:()=>({...counts(),warning:message})};
  }
  const game=hash(profile?name+"\0"+profile:name),dir=resolve(directory);
  const path=join(dir,game+".json");
  function read() {
    try {
      if(!directoryOK(dir))return empty("Game profile directory unavailable");
      return load(path,game);
    }catch{return empty("Unreadable or invalid game profile")}
  }
  function commit(expected,data) {
    let next;
    try {next=encode(game,data,randomBytes(16).toString("hex"))}
    catch{return failed("Invalid or oversized game profile data")}
    return update(dir,game,expected,{next});
  }
  const maintenance=options=>maintain(dir,game,options);
  // Used by the offline maintenance command only. Recheck under the same
  // per-profile writer lock and generation guard as regular eviction.
  function forget(revision){
    if(!revision||!directoryOK(dir))return failed("Expected an existing profile");
    const evict=stat(path);
    if(!regular(evict))return failed("Profile changed before removal");
    return update(dir,game,revision,{evict});
  }
  return Object.freeze({game,read,commit,maintenance,forget});
}
