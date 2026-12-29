// Local maintenance only. Never exposed as an MCP action.
import {lstatSync} from "node:fs";
import {join} from "node:path";
import {parseArgs} from "node:util";
import {openProfiles} from "./profile-store.mjs";
import {openSkillStore} from "./skill-store.mjs";
import {openMemoryStore} from "./memory-store.mjs";

export function forgetGame({exe,profile="",apply=false},directory=join(import.meta.dirname,"out-fast","profiles")){
  if(typeof exe!=="string"||!exe.toLowerCase().endsWith(".exe")||typeof apply!=="boolean")
    throw Error("Supply --exe Game.exe and optionally --profile slot-a and --apply");
  const profiles=openProfiles(exe,{profile,directory});
  if(!profiles.game)throw Error("Invalid game or profile");
  const {revision,warning}=profiles.read();
  if(warning)throw Error(warning);
  const options={directory,readOnly:!apply,existing:true};
  const skills=lstatSync(join(directory,"skills.sqlite"),{throwIfNoEntry:false})?
    openSkillStore(profiles.game,options):undefined;
  let memory;
  try{
    // Validate every existing store before removing anything from the profile.
    if(lstatSync(join(directory,"memory.sqlite"),{throwIfNoEntry:false}))
      memory=openMemoryStore(profiles.game,options);
    const summary={mode:apply?"removed":"preview",profile:profiles.game.slice(0,12),
      json:Boolean(revision),routes:skills?.status().stored??0,subjects:memory?.status().subjects??0};
    if(apply){
      if(revision&&!profiles.forget(revision).ok)throw Error("Profile changed or busy. Close the server and preview again.");
      if(skills)summary.routes=skills.forget();
      if(memory)summary.subjects=memory.forget();
    }
    return summary;
  }finally{memory?.close();skills?.close()}
}
if(import.meta.main){
  const {values}=parseArgs({options:{exe:{type:"string"},profile:{type:"string"},apply:{type:"boolean"}}});
  console.log(JSON.stringify(forgetGame(values)));
}
