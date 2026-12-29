// Optional, host-owned SQLite store. Only verified navigation data enters the
// graph. The existing per-game JSON store is independent and is never imported.
import {DatabaseSync} from "node:sqlite";
import {lstatSync,realpathSync} from "node:fs";
import {join,resolve,relative} from "node:path";
import {validSkillRoute} from "./routes.mjs";
import {skillNames,suggestSkills} from "./skill-library.mjs";

const day=86400000, maxBytes=32*1024*1024;
const token=v=>typeof v==="string"&&/^[a-f0-9]{24}$/.test(v);
const duration=v=>Number.isSafeInteger(v)&&v>=0&&v<=3600000;
const reasons=["focus","mismatch","timeout","stopped"];
const schema=1, application=0x474d4350;
const unavailable=()=>Error("Local skill database unavailable");

// The host chooses the directory. Reject links and existing SQLite auxiliary
// files pointing outside it before SQLite has a chance to process a journal.
function location(directory,existing){
  const dir=resolve(directory),file=join(dir,"skills.sqlite");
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
// Keep the original schema text, including whitespace, to recognize existing
// databases and reject added columns or changed constraints before any writes.
const definitions=[
  "CREATE TABLE edges (game TEXT, id TEXT, scope TEXT NOT NULL, proof TEXT NOT NULL, "+
  " skill TEXT, verified INTEGER NOT NULL, body TEXT NOT NULL CHECK(length(body)<=16384), "+
  " attempts INTEGER NOT NULL, successes INTEGER NOT NULL, totalMs INTEGER NOT NULL, "+
  " consecutiveFailures INTEGER NOT NULL, lastFailure TEXT, PRIMARY KEY(game,id)) STRICT, WITHOUT ROWID",
  "CREATE INDEX by_scope ON edges(game,scope,verified)",
  "CREATE INDEX by_age ON edges(verified)",
  "CREATE TABLE recent (seq INTEGER PRIMARY KEY, game TEXT NOT NULL, id TEXT NOT NULL, "+
  " at INTEGER NOT NULL, ms INTEGER NOT NULL, outcome TEXT NOT NULL, "+
  " FOREIGN KEY(game,id) REFERENCES edges(game,id) ON DELETE CASCADE) STRICT",
  "CREATE INDEX by_game ON recent(game,seq)"
];
function init(db,readOnly,existing){
  db.exec("PRAGMA trusted_schema=OFF; PRAGMA temp_store=MEMORY; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON");
  function verify(){
    const version=db.prepare("PRAGMA user_version").get().user_version;
    const owner=db.prepare("PRAGMA application_id").get().application_id;
    if(version===schema&&owner===application){
      const rows=db.prepare("SELECT sql FROM sqlite_schema WHERE name NOT GLOB 'sqlite_*' LIMIT 6").all();
      if(rows.length!==definitions.length||!definitions.every(sql=>rows.some(r=>r.sql===sql)))throw unavailable();
      return;
    }
    // Never migrate, clear or adopt another database.
    if(existing||version||owner||db.prepare("SELECT 1 FROM sqlite_schema").get())throw unavailable();
    db.exec(definitions.join(";")+";PRAGMA application_id="+application+";PRAGMA user_version="+schema);
  }
  if(readOnly)return verify();
  const {page_size:size}=db.prepare("PRAGMA page_size").get();
  db.exec("PRAGMA max_page_count="+Math.floor(maxBytes/size));
  transaction(db,verify);
}
function unpack(record){
  const {game,id,scope,proof,verified,skill,body,...stats}=record;
  const row=JSON.parse(body);
  if(!validSkillRoute(row)||row.id!==id||row.proof!==proof||row.at!==verified||!token(scope)||
    (skill!==null&&!skillNames.includes(skill))||
    ![stats.attempts,stats.successes,stats.totalMs,stats.consecutiveFailures].every(n=>Number.isSafeInteger(n)&&n>=0)||
    !stats.successes||stats.attempts<stats.successes+stats.consecutiveFailures||
    (stats.lastFailure!==null&&!reasons.includes(stats.lastFailure)))throw unavailable();
  if(stats.lastFailure===null)delete stats.lastFailure;
  return {...row,stats};
}

export function openSkillStore(game,{directory=join(import.meta.dirname,"profiles"),clock=Date.now,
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
  const statements=new Map();
  function timestamp(){
    const now=clock();
    if(!Number.isSafeInteger(now)||now<0)throw unavailable();
    return now;
  }
  function sql(query){
    if(!statements.has(query))statements.set(query,db.prepare(query));
    return statements.get(query);
  }
  function select(scope,skill,id){
    const now=timestamp();
    if(scope!==undefined&&!token(scope)||skill!==undefined&&!skillNames.includes(skill)||
      id!==undefined&&!token(id))throw unavailable();
    const params=[game,now-30*day,now];
    let query="SELECT * FROM edges WHERE game=? AND verified>? AND verified<=?";
    if(scope!==undefined){query+=" AND scope=?";params.push(scope)}
    if(skill!==undefined){query+=" AND skill=?";params.push(skill)}
    if(id!==undefined){query+=" AND id=?";params.push(id)}
    const rows=sql(query+" ORDER BY verified DESC,id LIMIT 257").all(...params);
    if(rows.length>256)throw unavailable();
    return rows.map(unpack);
  }
  function record(id,ms,outcome,now){
    sql("INSERT INTO recent(game,id,at,ms,outcome) VALUES(?,?,?,?,?)").run(game,id,now,ms,outcome);
    sql("DELETE FROM recent WHERE game=? AND seq IN (SELECT seq FROM recent WHERE game=? ORDER BY seq DESC LIMIT -1 OFFSET 256)").run(game,game);
  }
  function write(work){
    if(readOnly)return {ok:false};
    try{return transaction(db,work)}catch{return {ok:false}}
  }
  function save(row,{expected,ms,scope,skill}={}){
    const now=timestamp();
    if(!validSkillRoute(row)||!token(scope)||!duration(ms)||row.at>now||row.at<=now-30*day||
      (expected!==null&&!token(expected))||(skill!==undefined&&(!skillNames.includes(skill)||!row.edge)))
      return {ok:false};
    return write(()=>{
      const {id,proof}=row;
      const previous=sql("SELECT * FROM edges WHERE game=? AND id=?").get(game,id);
      const old=previous&&previous.verified>now-30*day?previous:null;
      if((old?.proof??null)!==expected||old&&(old.scope!==scope||old.verified>row.at))return {ok:false};
      const same=old?.proof===proof;
      const prior=same?unpack(old).stats:null;
      const tag=skill??(same?old.skill:null);
      if(same&&skill&&old.skill&&skill!==old.skill)return {ok:false};
      if(previous&&!same)sql("DELETE FROM edges WHERE game=? AND id=?").run(game,id);
      sql("INSERT INTO edges VALUES(?,?,?,?,?,?,?,?,?,?,0,NULL) ON CONFLICT(game,id) DO UPDATE SET "+
        "skill=excluded.skill,verified=excluded.verified,body=excluded.body,attempts=excluded.attempts,"+
        "successes=excluded.successes,totalMs=excluded.totalMs,consecutiveFailures=0,lastFailure=NULL")
        .run(game,id,scope,proof,tag,row.at,JSON.stringify(row),(prior?.attempts??0)+1,
          (prior?.successes??0)+1,(prior?.totalMs??0)+ms);
      record(id,ms,"ok",now);
      sql("DELETE FROM edges WHERE game=? AND id IN (SELECT id FROM edges WHERE game=? AND id<>? "+
        "ORDER BY verified DESC,id LIMIT -1 OFFSET 255)").run(game,game,id);
      return {ok:true};
    });
  }
  function failure({id,proof,ms,reason}={}){
    if(!token(id)||!token(proof)||!duration(ms)||!reasons.includes(reason))return {ok:false};
    return write(()=>{
      const now=timestamp();
      const {changes}=sql("UPDATE edges SET attempts=attempts+1,totalMs=totalMs+?,"+
        "consecutiveFailures=consecutiveFailures+1,lastFailure=? "+
        "WHERE game=? AND id=? AND proof=? AND verified>? AND verified<=?")
        .run(ms,reason,game,id,proof,now-30*day,now);
      if(changes!==1)return {ok:false};
      record(id,ms,reason,now);
      return {ok:true};
    });
  }
  function suggest(args){
    const now=timestamp();
    const history=sql("SELECT skill,COUNT(DISTINCT game) AS games,SUM(attempts) AS attempts,"+
      "SUM(successes) AS successes FROM edges WHERE skill IS NOT NULL AND verified>? AND verified<=? "+
      "GROUP BY skill LIMIT 7").all(now-90*day,now);
    return suggestSkills(args,history);
  }
  function recall(scope,skill){
    if(!token(scope)||!skillNames.includes(skill))throw Error("Expected scoped skill");
    const rows=select(scope,skill).filter(r=>r.edge&&r.stats.consecutiveFailures<3);
    return {skill,available:rows.length,routes:rows.slice(0,8).map(({edge,proof,stats,list})=>({
      name:edge.name,proof,actions:list.map(s=>s.action),stats
    }))};
  }
  function status(){
    const now=timestamp();
    // The offline removal preview needs all rows, even after a clock rollback.
    const counts=sql("SELECT COUNT(*) AS stored,COUNT(*) FILTER(WHERE inWindow AND consecutiveFailures<3) AS active,"+
      "COUNT(*) FILTER(WHERE NOT inWindow) AS archived,COUNT(*) FILTER(WHERE inWindow AND consecutiveFailures>=3) AS quarantined "+
      "FROM (SELECT consecutiveFailures,verified>? AND verified<=? AS inWindow FROM edges WHERE game=?)")
      .get(now-30*day,now,game);
    const recent=sql("SELECT outcome, COUNT(*) AS count, ROUND(AVG(ms)) AS meanMs FROM recent "+
      "WHERE game=? AND at>? AND at<=? GROUP BY outcome LIMIT 6").all(game,now-7*day,now);
    if(recent.some(r=>r.outcome!=="ok"&&!reasons.includes(r.outcome)))throw unavailable();
    return {storage:"sqlite",...counts,recent,reuseDays:30,retentionDays:90};
  }
  function maintenance(){
    if(readOnly)throw unavailable();
    const now=timestamp();
    return transaction(db,()=>{
      const samples=sql("DELETE FROM recent WHERE at<=?").run(now-7*day).changes;
      const routes=sql("DELETE FROM edges WHERE verified<=?").run(now-90*day).changes;
      return {samples,routes};
    });
  }
  function forget(){
    if(readOnly)throw unavailable();
    return transaction(db,()=>sql("DELETE FROM edges WHERE game=?").run(game).changes);
  }
  return Object.freeze({routes:(scope,id)=>select(scope,undefined,id),save,failure,suggest,recall,status,maintenance,forget,
    close(){statements.clear();db.close()}});
}
