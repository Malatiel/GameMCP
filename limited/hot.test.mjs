import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdirSync,mkdtempSync,renameSync,rmSync,symlinkSync,writeFileSync} from "node:fs";
import {createRequire} from "node:module";
import {tmpdir} from "node:os";
import {join} from "node:path";

const flags=["--permission","--allow-fs-read=.","--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw"];
function fixture(t) {
  const cwd=mkdtempSync(join(tmpdir(),"fast-loader-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  const root=join(cwd,"fast");
  mkdirSync(root);
  const hot=join(cwd,"hot.mjs");
  copyFileSync(new URL("./hot.mjs",import.meta.url),hot);
  const {loadFast}=createRequire(import.meta.url)(hot);
  const run=(...args)=>execFileSync(process.execPath,[...flags,...args],{cwd,encoding:"utf8",stdio:"pipe"}).trim();
  function prepare(i,custom={}) {
    const version="v"+String(i).padStart(18,"0")+"-abc12345";
    const dir=join(root,version);
    mkdirSync(dir);
    const modules={
      api:'export {watch} from "./observe.mjs"; export {readCards} from "./cards.mjs"; export {rankSpark} from "./rank.mjs"; export {discover} from "./layout.mjs"; export {events} from "./events.mjs"; export {scan} from "./scan.mjs"; export {memory} from "./memory.mjs"; export {recall,binding} from "./knowledge.mjs"; export {reviewMarket,sameListing} from "./market-review.mjs"; export * from "./transfer.mjs"; export * from "./character.mjs"; export * from "./geometry.mjs"; export * from "./decision.mjs";',
      decision:'export function analyzeDecision(){} export function decisionSchema(){}',
      icons:'export function icon(){}',
      character:'export function character(){} export {icon} from "./icons.mjs";',
      geometry:'export function supportsMarket(){} export function adaptMarket(){} export function anchorTransform(){}',
      "market-review":'export function reviewMarket(){} export function sameListing(){}',
      "card-retry":'export function retryCard(){}',
      knowledge:'export function recall(){} export function binding(){}',
      transfer:'export function transferEvidence(){} export function occupied(){} export function stable(){}',
      fingerprints:'export function fingerprints(){}',
      observe:'import {readCards} from "./cards.mjs"; export const watch=()=>readCards();',
      cards:'import {createHash} from "node:crypto"; export const readCards=()=>'+i+';',
      rank:'export function rankSpark(){}',
      layout:'export function discover(){}',
      events:'export function events(){}',
      scan:'export function scan(){}',
      memory:'export function memory(){}',
      ...custom
    };
    for(const [name,text] of Object.entries(modules)) writeFileSync(join(dir,name+".mjs"),text);
    const digest=run("hot.mjs","--verify",version);
    assert.match(digest,/^[0-9a-f]{64}$/);
    return {version,digest};
  }
  function publish(value) {
    const tmp=join(root,"current.tmp");
    writeFileSync(tmp,JSON.stringify(value));
    renameSync(tmp,join(root,"current.json"));
  }
  return {root,loadFast,prepare,publish,run};
}

test("hot reload changes transitive imports in one process and pins in-flight requests",t=>{
  const {loadFast,prepare,publish,run}=fixture(t);
  const one=prepare(1);
  publish(one);
  const first=loadFast();
  assert.equal(first.api.watch(),1);
  const two=prepare(2);
  assert.equal(loadFast().api,first.api);
  publish(two);
  const next=loadFast();
  assert.equal(next.version,two.version);
  assert.equal(next.warning,undefined);
  assert.equal(next.api.watch(),2);
  assert.equal(first.api.watch(),1);
  assert.equal(run("-e",'console.log(require("./hot.mjs").loadFast().api.watch())'),"2");
  const identical=prepare(3,{cards:'import {createHash} from "node:crypto"; export const readCards=()=>2;'});
  publish(identical);
  const rebuilt=loadFast();
  assert.equal(rebuilt.version,identical.version);
  assert.equal(rebuilt.api,next.api);
  publish(one);
  assert.ok(loadFast().warning);
  assert.equal(loadFast().api,next.api);
});

test("malformed or corrupted releases fail closed, then recover with a clean build",t=>{
  const {root,loadFast,prepare,publish}=fixture(t);
  publish({version:"../escape",digest:"0".repeat(64)});
  assert.throws(loadFast,/version/);
  const good=prepare(1);
  publish(good);
  const {api}=loadFast();
  const bad=prepare(2);
  writeFileSync(join(root,bad.version,"cards.mjs"),"throw Error('corrupt')");
  for(const entry of [bad,{...bad,version:bad.version+".tmp"},{...bad,digest:undefined},null]) {
    publish(entry);
    const fallback=loadFast();
    assert.ok(fallback.warning);
    assert.equal(fallback.api,api);
    assert.equal(fallback.version,good.version);
  }
  publish(prepare(3));
  assert.equal(loadFast().api.watch(),3);
});

test("the verified graph ignores stale Node cache entries for a release path",t=>{
  const {root,loadFast,prepare,publish,run}=fixture(t);
  const {version}=prepare(1);
  const dir=join(root,version);
  const cached=createRequire(import.meta.url)(join(dir,"api.mjs"));
  assert.equal(cached.watch(),1);
  writeFileSync(join(dir,"cards.mjs"),"export const readCards=()=>2;");
  publish({version,digest:run("hot.mjs","--verify",version)});
  assert.equal(loadFast().api.watch(),2);
  assert.equal(cached.watch(),1);
});

test("preflight rejects unexpected imports and incomplete interfaces",t=>{
  const {prepare}=fixture(t);
  assert.throws(()=>prepare(1,{api:'export {watch} from "./observe.mjs";'}),/Incompatible fast API/);
  assert.throws(()=>prepare(2,{api:'export * from "../../hot.mjs"'}),/Unexpected fast import/);
  assert.throws(()=>prepare(3,{api:'import "node:fs";'}),/Unexpected fast import/);
});

test("a release directory cannot redirect the loader via a junction",t=>{
  const {root,loadFast,prepare,publish}=fixture(t);
  const marker=prepare(1);
  const path=join(root,marker.version);
  renameSync(path,path+"-moved");
  symlinkSync(path+"-moved",path,"junction");
  publish(marker);
  assert.throws(loadFast,/directory/);
});
