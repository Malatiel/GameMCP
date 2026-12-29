// Exercise the installed files as well as the source tests. A passing unit test
// on a checkout does not show that the MCP client is running that checkout.
import test from "node:test";
import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {lstatSync,readFileSync,readdirSync} from "node:fs";
import {join} from "node:path";

const source=import.meta.dirname,output=join(source,"out-fast");
function bytes(...parts){
  const file=join(...parts);
  assert.ok(lstatSync(file).isFile(),"Expected a regular file: "+parts.at(-1));
  return readFileSync(file);
}
const hash=b=>createHash("sha256").update(b).digest("hex");
const match=(a,b,name)=>assert.equal(hash(a),hash(b),"Stale build of "+name+". Run build-fields.ps1 -Fast -SkipRust");

test("deployed modules, game packs and the current fast release match the checkout",()=>{
  const {version}=JSON.parse(bytes(output,"fast","current.json"));
  assert.match(version,/^v\d{18}-[a-f0-9]{8}$/);
  const fast=join(output,"fast",version);
  assert.ok(lstatSync(fast).isDirectory());
  for(const name of readdirSync(output).filter(n=>n.endsWith(".mjs")))
    match(bytes(source,name),bytes(output,name),name);
  const packs=dir=>readdirSync(join(dir,"adapters")).filter(n=>n.endsWith(".json")).sort();
  assert.deepEqual(packs(output),packs(source),"Installed pack set differs from source");
  for(const name of packs(source))
    match(bytes(source,"adapters",name),bytes(output,"adapters",name),name);
  const modules=readdirSync(fast).filter(n=>n.endsWith(".mjs"));
  assert.ok(modules.includes("api.mjs"));
  for(const name of modules)match(bytes(source,"fast",name),bytes(fast,name),name);
});

test("compiled entry and selected native addon match the local build",()=>{
  const work=join(source,".work");
  match(bytes(source,"limited.ts"),bytes(work,"source","src","limited.ts"),"limited.ts");
  const addon="desktop-touch-engine.win32-x64-msvc.node";
  const digest=hash(bytes(work,"rust","minimal",addon));
  const installed="desktop-touch-engine."+digest+".node";
  assert.equal(bytes(output,"dist","index.js").toString(),
    bytes(source,"native.js").toString().replace(addon,installed));
  assert.equal(hash(bytes(output,installed)),digest);
  const bundle=bytes(output,"dist","engine","limited.mjs");
  const stamp=JSON.parse(bytes(output,"dist","build.json"));
  assert.equal(stamp.version,JSON.parse(bytes(source,"..","package.json")).version);
  assert.equal(stamp.source,hash(bytes(source,"limited.ts")));
  assert.equal(stamp.bundle,hash(bundle));
  assert.equal(stamp.native,digest);
});
