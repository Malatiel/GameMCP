// Deliberately independent of bin/launcher.js. No downloader or background tray.
import {createRequire, syncBuiltinESMExports} from "node:module";
const require=createRequire(import.meta.url);
if(process.platform!=="win32" || process.arch!=="x64" || process.argv.length!==2)
  throw new Error("Windows x64, stdio only; no command line options");
// Audit mode reports the same denied permissions but does not enforce them.
if(!process.permission || ["child","worker","fs.read","fs.write"].some(key=>process.permission.has(key)) ||
   [...process.execArgv,process.env.NODE_OPTIONS??""].some(flag=>/--permission[-_]audit/.test(flag)))
  throw new Error("Restricted Node permissions required. Use Start-GameMCP.ps1");
const keep=new Set(["SYSTEMROOT","WINDIR","TEMP","TMP","LOCALAPPDATA","USERPROFILE","GAME_EXE","GAME_INPUT","GAME_FAST","GAME_MEMORY","GAME_SKILLS","GAME_PROFILE","GAME_PATCH","GAME_ADAPTER","GAME_RECORD"]);
for(const k of Object.keys(process.env))if(!keep.has(k.toUpperCase())) delete process.env[k];
process.env.DESKTOP_TOUCH_DISABLE_KEY_LOCKER="1";
process.env.DESKTOP_TOUCH_DIAGNOSTIC_LOG_DISABLE="1";
process.env.DOTNET_EnableDiagnostics="0";
process.env.DOTNET_CLI_TELEMETRY_OPTOUT="1";
const deny=()=>{process.stderr.write("BLOCKED: restricted operation\n");throw new Error("Operation disabled in the restricted build")};
const lock=(obj,keys)=>{for(const k of keys)if(typeof obj[k]==="function")obj[k]=deny;};
// Defense in depth only. JS guards cannot constrain native code like an OS sandbox can.
lock(require("node:net").Socket.prototype,["connect"]);
lock(require("node:net").Server.prototype,["listen"]);
lock(require("node:dgram"),["createSocket"]);
for(const mod of ["node:dns","node:dns/promises"]) {
  const d=require(mod);
  lock(d,Object.keys(d).filter(k=>/^(lookup|resolve|reverse|Resolver)/.test(k)));
}
for(const mod of ["node:http","node:https"])lock(require(mod),["request","get","createServer"]);
lock(globalThis,["fetch","WebSocket"]);
lock(require("node:child_process"),["exec","execFile","execSync","fork","spawn","spawnSync","execFileSync"]);
syncBuiltinESMExports();
await import("./dist/engine/limited.mjs");
