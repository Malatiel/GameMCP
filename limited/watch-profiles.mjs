// Store only the caller's observation definitions. No snapshots, live readings,
// executable steps or input permissions cross this boundary.
import {createHash} from "node:crypto";

const maxPresets=8,maxBytes=32*1024,ttl=30*86400000;
const slug=s=>typeof s==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(s);
const size=n=>Number.isSafeInteger(n)&&n>0&&n<=32767;
const valid=row=>row&&typeof row.id==="string"&&/^[a-f0-9]{24}$/.test(row.id)&&
  Number.isSafeInteger(row.at)&&row.at>0&&Array.isArray(row.probes)&&Array.isArray(row.rules)&&
  Object.keys(row).length===4&&Buffer.byteLength(JSON.stringify(row))<=maxBytes;

export function watchProfile({mode,name,scheme,language,probes,rules},io){
  const {profiles,patch,width,height}=io;
  if(!profiles?.game||!patch)throw Error("Watch profile memory unavailable");
  if(!slug(name)||!slug(scheme)||!/^(keyboard-mouse|gamepad)(\.[a-z0-9_-]+)*$/.test(scheme)||
     !["en-US","ru-RU"].includes(language)||!size(width)||!size(height))
    throw Error("Invalid watch profile scope");
  if(mode!=="save"&&(mode!=="load"||probes!==undefined||rules!==undefined))
    throw Error("Expected watch profile save or lookup");

  const scope=["watch-v1",profiles.game,patch,width,height,scheme,language,name];
  const id=createHash("sha256").update(JSON.stringify(scope)).digest("hex").slice(0,24);
  io.check?.();
  const {revision,data:raw,warning}=profiles.read();
  const data=raw??{schema:1,screens:[]};
  const rows=data.watches===undefined?[]:data.watches;
  if(warning||data.schema!==1||!Array.isArray(data.screens)||!Array.isArray(rows)||
     rows.length>maxPresets||!rows.every(valid)||new Set(rows.map(r=>r.id)).size!==rows.length)
    throw Error("Watch profile unavailable or malformed");
  const now=Date.now();
  const current=rows.filter(row=>row.at<=now&&now-row.at<ttl);
  const prior=current.find(row=>row.id===id);
  if(mode==="load"&&!prior)throw Error("Unknown or expired watch profile for this layout");

  // Re-run the same strict schema, reference and viewport checks on lookup.
  const source=mode==="load"?prior:{probes,rules:rules??[]};
  const preset=io.parsePreset({probes:source.probes,rules:source.rules});
  const row={id,at:now,probes:preset.probes,rules:preset.rules};
  if(!valid(row))throw Error("Invalid or oversized watch profile");
  io.check?.();
  if(mode==="save"){
    const watches=[row,...current.filter(r=>r.id!==id)].slice(0,maxPresets);
    const saved=profiles.commit(revision,{...data,watches});
    if(!saved.ok)throw Error(saved.warning||"Watch profile save failed");
    io.maintain?.();
  }
  return {state:mode==="save"?"saved":"loaded",name,probes:row.probes,rules:row.rules};
}
