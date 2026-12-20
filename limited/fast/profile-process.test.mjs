// End-to-end replay through two fresh restricted Node processes. Real Windows
// OCR, local EXE metadata, deployed hot modules and an isolated profile root.
import {test} from "node:test";
import assert from "node:assert/strict";
import {existsSync,mkdtempSync,rmSync,lstatSync} from "node:fs";
import {join,resolve,dirname} from "node:path";
import {execFileSync} from "node:child_process";

const root=resolve(import.meta.dirname,"..");
const cwd=join(root,"out-fast");
const source=join(root,"fixtures","desktop-meter","before.png");
test("published memory survives a restricted-process restart, isolates other games and detects an update",{
  skip:process.platform!=="win32"||!existsSync(source)||!existsSync(join(cwd,"profile-store.mjs"))
},t=>{
  const dir=mkdtempSync(join(root,".work","profile-process-"));
  t.after(()=>{
    assert.equal(dirname(dir),join(root,".work"));
    assert.ok(lstatSync(dir).isDirectory());
    rmSync(dir,{recursive:true,force:true});
  });
  const script=String.raw`
    const {openProfiles}=require('./profile-store.mjs');
    const {api,version,warning}=require('./hot.mjs').loadFast();
    if(warning)throw Error(warning);
    const native=require('./dist/index.js').default;
    const sharp=require('sharp');
    const label=native.win32GameBuild(process.pid);
    if(!/^f1-[a-f0-9]{16}-[a-f0-9]{16}$/.test(label))throw Error('Missing local version');
    const [directory,image,app,action]=process.argv.slice(1);
    const patch=require('node:crypto').createHash('sha256').update(label+(action==='patch'?'changed':'')).digest('hex').slice(0,16);
    const profiles=openProfiles(app,{directory});
    const png=require('node:fs').readFileSync(image);
    const io={width:560,height:378,version,profiles,store:new Map(),patch,scope:'window-'+process.pid,
      read:async()=>png,sharp,ocr:async(p,language)=>JSON.parse(await native.win32LimitedOcr(p,language)).words};
    (async()=>{
      const a=await api.memory({mode:'study'},io);
      if(action==='teach'){
        const r=await api.memory({mode:'learn',after:a.hash,lesson:{name:'Market',facts:[{key:'fees',value:'Shown separately'}]}},io);
        if(r.profile.state!=='learned')throw Error('Could not teach');
      }
      console.log(JSON.stringify({profile:a.profile,preview:!!a.review,patch,version}));
    })().catch(e=>{console.error(e);process.exitCode=1});
  `;
  const run=(game,action)=>JSON.parse(execFileSync(process.execPath,[
    "--preserve-symlinks","--preserve-symlinks-main","--disable-proto=throw","--permission","--allow-addons",
    "--allow-fs-read=.","--allow-fs-read="+dir,"--allow-fs-read="+source,"--allow-fs-write="+dir,
    "-e",script,dir,source,game,action],{cwd,encoding:"utf8",windowsHide:true}));
  const first=run("Sample.exe","teach"),again=run("Sample.exe","observe");
  assert.equal(first.profile.state,"new");
  assert.ok(first.preview&&!again.preview);
  assert.equal(again.profile.id,first.profile.id);
  assert.equal(again.profile.facts[0].value,"Shown separately");
  assert.equal(again.patch,first.patch);
  const other=run("OtherGame.exe","observe");
  assert.equal(other.profile.state,"new");
  assert.ok(!other.profile.facts);
  const patched=run("Sample.exe","patch");
  assert.equal(patched.profile.state,"patch");
  assert.ok(patched.preview&&!patched.profile.facts);
});
