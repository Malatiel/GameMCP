// Host-owned snapshots. Callers validate the game-specific meaning of each
// observation. This layer only accepts plain JSON and scoped, opaque keys.
import {createHash} from "node:crypto";
import {lstatSync,realpathSync} from "node:fs";
import {join,relative,resolve} from "node:path";
import {DatabaseSync} from "node:sqlite";
import {isProxy} from "node:util/types";

const retention=90*86400000, maxBody=1024*1024, maxBytes=32*maxBody, maxSubjects=16;
const application=0x474d454d, schema=1;
const unavailable=()=>Error("Local memory database unavailable");
const validKey=s=>typeof s==="string"&&/^[a-f0-9]{24}$/.test(s);
const validNumber=n=>Number.isSafeInteger(n)&&n>=0;
const fail=reason=>({ok:false,reason});

function location(directory,existing){
  const dir=resolve(directory),file=join(dir,"memory.sqlite");
  if(!lstatSync(dir).isDirectory()||relative(dir,realpathSync.native(dir)))throw unavailable();
  for(const suffix of ["","-journal","-wal","-shm"]){
    const s=lstatSync(file+suffix,{throwIfNoEntry:false});
    if(!suffix&&existing&&!s?.size)throw unavailable();
    if(s&&(!s.isFile()||s.nlink!==1||s.size>maxBytes||suffix==="-wal"||suffix==="-shm"))throw unavailable();
  }
  return file;
}

function transaction(db,work){
  db.exec("BEGIN IMMEDIATE");
  try{
    const result=work();
    db.exec("COMMIT");
    return result;
  }catch(error){
    if(db.isTransaction)db.exec("ROLLBACK");
    throw error;
  }
}

// AUTOINCREMENT prevents an old writer from winning after forget/recreate.
const table="CREATE TABLE snapshots (revision INTEGER PRIMARY KEY AUTOINCREMENT,"+
  " game TEXT NOT NULL, subject TEXT NOT NULL, updated INTEGER NOT NULL,"+
  " digest TEXT NOT NULL, body TEXT NOT NULL CHECK(length(CAST(body AS BLOB))<="+maxBody+"),"+
  " UNIQUE(game,subject)) STRICT";
const index="CREATE INDEX by_age ON snapshots(updated)";
function init(db,readOnly,existing){
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA secure_delete=ON");
  function verify(){
    const owner=db.prepare("PRAGMA application_id").get().application_id;
    const version=db.prepare("PRAGMA user_version").get().user_version;
    const rows=db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 3").all();
    if(owner===application&&version===schema){
      if(rows.length!==2||![table,index].every(sql=>rows.some(r=>r.sql===sql)))throw unavailable();
      return;
    }
    if(existing||owner||version||db.prepare("SELECT 1 FROM sqlite_schema").get())throw unavailable();
    db.exec(table+";"+index+";PRAGMA application_id="+application+";PRAGMA user_version="+schema);
  }
  if(readOnly)return verify();
  const size=db.prepare("PRAGMA page_size").get().page_size;
  db.exec("PRAGMA max_page_count="+Math.floor(maxBytes/size));
  transaction(db,verify);
}

// Check descriptors before JSON.stringify can invoke accessors or toJSON.
// Charge a lower bound before expanding shared references. The serialized
// UTF-8 byte count still determines the exact limit.
function plain(value,budget={left:maxBody},depth=0){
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
    if(!descriptor.enumerable||!plain(descriptor.value,budget,depth+1))return false;
  }
  return true;
}

// Binds the payload to the profile and subject to detect accidental swaps or
// corruption. This does not authenticate edits made by the local account.
const checksum=(game,subject,at,body)=>createHash("sha256")
  .update(game+":"+subject+":"+at+":").update(body).digest("hex");

export function openMemoryStore(game,{directory=join(import.meta.dirname,"profiles"),clock=Date.now,
                                      readOnly=false,existing=false}={}){
  if(typeof game!=="string"||!/^[a-f0-9]{64}$/.test(game)||typeof clock!=="function"||
    typeof readOnly!=="boolean"||typeof existing!=="boolean")throw unavailable();
  let db;
  try{
    db=new DatabaseSync(location(directory,existing||readOnly),{timeout:250,allowExtension:false,defensive:true,readOnly});
    init(db,readOnly,existing||readOnly);
  }catch{
    db?.close();
    throw unavailable();
  }
  function now(){
    const stamp=clock();
    if(!validNumber(stamp))throw unavailable();
    return stamp;
  }
  function load(subject){
    if(!validKey(subject))throw unavailable();
    try{
      const row=db.prepare("SELECT * FROM snapshots WHERE game=? AND subject=?").get(game,subject);
      if(!row)return {revision:0,data:null};
      const {revision,updated,digest,body}=row;
      if(!validNumber(revision)||!revision||!validNumber(updated)||Buffer.byteLength(body)>maxBody||
          checksum(game,subject,updated,body)!==digest)throw unavailable();
      if(updated<=now()-retention)return {revision:0,data:null};
      const data=JSON.parse(body);
      if(!plain(data))throw unavailable();
      return {revision,data};
    }catch{throw unavailable()}
  }
  function commit(subject,expectedRevision,data){
    if(readOnly)return fail("unavailable");
    if(!validKey(subject)||!validNumber(expectedRevision))return fail("invalid");
    const budget={left:maxBody};
    if(!plain(data,budget))return fail(budget.left<0?"quota":"invalid");
    const body=JSON.stringify(data);
    if(Buffer.byteLength(body)>maxBody)return fail("quota");
    try{
      return transaction(db,()=>{
        const stamp=now(),cutoff=stamp-retention;
        const current=db.prepare("SELECT revision,updated FROM snapshots WHERE game=? AND subject=?")
          .get(game,subject);
        const active=current&&current.updated>cutoff;
        if((active?current.revision:0)!==expectedRevision||current?.updated>stamp)return fail("conflict");
        if(!active){
          db.prepare("DELETE FROM snapshots WHERE game=? AND updated<=?").run(game,cutoff);
          if(db.prepare("SELECT count(*) AS n FROM snapshots WHERE game=?").get(game).n>=maxSubjects)
            return fail("quota");
        }
        const {lastInsertRowid:revision}=db.prepare(
          "INSERT OR REPLACE INTO snapshots(game,subject,updated,digest,body) VALUES(?,?,?,?,?)"
        ).run(game,subject,stamp,checksum(game,subject,stamp,body),body);
        if(!validNumber(revision)||!revision)throw unavailable();
        return {ok:true,revision};
      });
    }catch(error){return fail(error.errcode===13?"quota":"unavailable")}
  }
  function status(){
    const {subjects,bytes}=db.prepare("SELECT count(*) AS subjects,"+
      " coalesce(sum(length(CAST(body AS BLOB))),0) AS bytes FROM snapshots WHERE game=?").get(game);
    return {subjects,bytes};
  }
  function maintenance(){
    if(readOnly)throw unavailable();
    return transaction(db,()=>db.prepare("DELETE FROM snapshots WHERE updated<=?").run(now()-retention).changes);
  }
  function forget(){
    if(readOnly)throw unavailable();
    return transaction(db,()=>db.prepare("DELETE FROM snapshots WHERE game=?").run(game).changes);
  }
  return Object.freeze({load,commit,status,maintenance,forget,close(){if(db.isOpen)db.close()}});
}
