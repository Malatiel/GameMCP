import test from "node:test";
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {copyFileSync,mkdirSync,mkdtempSync,rmSync,writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

test("the restricted server checks Node permissions before loading the engine",{
  skip:process.platform!=="win32"||process.arch!=="x64"
},t=>{
  const cwd=mkdtempSync(join(tmpdir(),"server-test-"));
  t.after(()=>rmSync(cwd,{recursive:true,force:true}));
  copyFileSync(new URL("./server.mjs",import.meta.url),join(cwd,"server.mjs"));
  const engine=join(cwd,"dist","engine");
  mkdirSync(engine,{recursive:true});
  writeFileSync(join(engine,"limited.mjs"),'console.log(JSON.stringify([process.env.GAME_INPUT,process.env.TEST_SECRET]))');
  const run=(...flags)=>execFileSync(process.execPath,[...flags,"server.mjs"],{
    cwd,encoding:"utf8",stdio:"pipe",windowsHide:true,
    env:{...process.env,NODE_OPTIONS:"",GAME_INPUT:"0",TEST_SECRET:"private"}
  });
  const flags=["--permission","--allow-fs-read=."];
  assert.deepEqual(JSON.parse(run(...flags,"--allow-fs-write=./profiles")),["0",null]);
  for(const args of [[],["--permission-audit","--allow-fs-read=."],
    [...flags,"--allow-child-process"],[...flags,"--allow-worker"],
    [...flags,"--allow-fs-write=*"],["--permission","--allow-fs-read=*"]])
    assert.throws(()=>run(...args),/Restricted Node permissions required/);
});
