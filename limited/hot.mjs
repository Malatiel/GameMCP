// Only the compiler publishes releases. No paths or module names come from MCP.
import {createHash} from "node:crypto";
import {lstatSync, readFileSync} from "node:fs";
import {createRequire, registerHooks} from "node:module";
import {join} from "node:path";
import {pathToFileURL} from "node:url";

const require=createRequire(import.meta.url);
const root=join(import.meta.dirname,"fast");
const files=["api","layout","events","observe","cards","rank","memory","scan","knowledge","fingerprints","card-retry","market-review","transfer","character","geometry","icons","decision"].map(name=>name+".mjs");
const required=["watch","rankSpark","discover","events","memory","scan","readCards","recall","reviewMarket","sameListing","binding","transferEvidence","occupied","stable","character","supportsMarket","adaptMarket","anchorTransform","icon","analyzeDecision","decisionSchema"];
const builtins=new Set(["node:crypto","node:timers/promises"]);
let active;

function checkDirectory(dir) {
  if(!lstatSync(dir).isDirectory()) throw Error("Invalid fast directory");
}

function read(path,limit) {
  const stat=lstatSync(path);
  if(!stat.isFile() || stat.size>limit) throw Error("Invalid fast file");
  return readFileSync(path);
}

function checkVersion(version) {
  if(typeof version!=="string" || !/^v\d{18}-[a-f0-9]{8}$/.test(version))
    throw Error("Invalid fast version");
}

function snapshot(version,expected) {
  checkVersion(version);
  const dir=join(root,version);
  checkDirectory(dir);
  const sources=new Map();
  const hash=createHash("sha256");
  for(const name of files) {
    const path=join(dir,name);
    const data=read(path,1024*1024);
    hash.update(createHash("sha256").update(data).digest());
    sources.set(pathToFileURL(path).href,data);
  }
  const digest=hash.digest("hex");
  if(expected!==undefined && digest!==expected) throw Error("Invalid fast digest");
  // Node retains the ESM graph for the process lifetime. Reuse identical builds.
  if(active?.digest===digest) return {api:active.api,version,digest};

  // Every dependency gets a fresh URL. Use exactly the verified bytes, even if
  // a file changes during loading. Only local static imports and known builtins.
  const hooks=registerHooks({
    resolve(spec,context,next) {
      if(sources.has(context.parentURL) && !builtins.has(spec) &&
          !files.some(name=>spec==="./"+name)) throw Error("Unexpected fast import");
      return next(spec,context);
    },
    load(url,context,next) {
      if(builtins.has(url)) return next(url,context);
      if(!sources.has(url)) throw Error("Unexpected fast source");
      return {format:"module",source:sources.get(url),shortCircuit:true};
    }
  });
  try {
    const api=require(join(dir,"api.mjs"));
    if(!required.every(key=>typeof api[key]==="function")) throw Error("Incompatible fast API");
    return {api,version,digest};
  } finally { hooks.deregister(); }
}

export function loadFast() {
  try {
    checkDirectory(root);
    const {version,digest}=JSON.parse(read(join(root,"current.json"),256));
    checkVersion(version);
    if(typeof digest!=="string" || !/^[a-f0-9]{64}$/.test(digest)) throw Error("Invalid fast marker");
    if(active && (version<active.version || (version===active.version && digest!==active.digest)))
      throw Error("Stale fast marker");
    if(version!==active?.version) active=snapshot(version,digest);
    return {api:active.api,version:active.version};
  } catch(error) {
    if(!active) throw error;
    return {api:active.api,version:active.version,warning:"Failed to load fast update, using previous version"};
  }
}

// Build-time smoke check, in a separate read-only process before publication.
if(import.meta.main) {
  if(process.argv.length!==4 || process.argv[2]!=="--verify") throw Error("Expected --verify VERSION");
  checkDirectory(root);
  console.log(snapshot(process.argv[3]).digest);
}
