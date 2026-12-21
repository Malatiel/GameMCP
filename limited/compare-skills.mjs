// Real storage, invented transitions. No window, MCP client or model is opened.
import assert from "node:assert/strict";
import {lstatSync,mkdtempSync,readdirSync,realpathSync,rmdirSync,unlinkSync} from "node:fs";
import {tmpdir} from "node:os";
import {dirname,join} from "node:path";
import {openProfiles} from "./profile-store.mjs";
import {planRoute,routeNamespace} from "./routes.mjs";
import {openSkillStore} from "./skill-store.mjs";

const runs=4,warmCalls=15;
const context={scheme:"keyboard-mouse"};
const room=i=>"room."+i;
const edge=i=>({...context,name:"next."+i,from:room(i),to:room(i+1)});
const plan=i=>({mode:"plan",language:"en-US",route:{...context,name:edge(i).name}});
const navigate=i=>({mode:"navigate",language:"en-US",route:edge(i),steps:[{
  label:"Next "+i,expect:"Room "+(i+1),action:"open.room"
}]});
const median=values=>{
  const sorted=values.toSorted((a,b)=>a-b),mid=Math.floor(values.length/2);
  return Number(((sorted[mid]+sorted[sorted.length-mid-1])/2).toFixed(4));
};

function trial(kind,n){
  const root=realpathSync.native(tmpdir());
  const directory=mkdtempSync(join(root,"gamemcp-routes-"));
  const original=lstatSync(directory,{bigint:true});
  const allowed=new Set(["skills.sqlite","skills.sqlite-journal"]);
  const open=()=>{
    const profiles=openProfiles("demo.exe",{directory});
    allowed.add(profiles.game+".json");
    const skills=kind==="sqlite"?openSkillStore(profiles.game,{directory}):undefined;
    return {profiles,skills,width:1280,height:720,patch:"0123456789abcdef"};
  };
  function files(){
    const current=lstatSync(directory,{bigint:true});
    assert.ok(dirname(directory)===root&&current.isDirectory()&&
      current.dev===original.dev&&current.ino===original.ino);
    return readdirSync(directory).map(name=>{
      assert.ok(allowed.has(name));
      const path=join(directory,name),stat=lstatSync(path);
      assert.ok(stat.isFile()&&stat.nlink===1);
      return {path,size:stat.size};
    });
  }
  const steps=Array.from({length:n},(_,i)=>navigate(i));
  // Use three edges still available to both stores after capacity eviction.
  const path={mode:"path",language:"en-US",route:{...context,from:room(n-3),to:room(n)}};
  let io;
  try{
    const start=performance.now();
    io=open();
    const ready=performance.now();
    // The 100 ms transition is a synthetic statistic. There is no sleep.
    const stored=steps.map(args=>planRoute(args,io).success(100));
    const writeMs=performance.now()-ready;
    assert.ok(stored.every(row=>row.state==="learned"));
    io.skills?.close();
    io=undefined;
    const bytes=files().reduce((sum,f)=>sum+f.size,0);
    assert.ok(bytes>0);
    const reopen=performance.now();
    io=open();
    const latest=planRoute(plan(n-1),io).inspection;
    const reopenAndPlanMs=performance.now()-reopen;
    assert.equal(latest.state,"known");
    assert.equal(latest.proof,stored.at(-1).proof);
    const expected=steps.slice(-3).map((args,i)=>[args.route.name,stored[n-3+i].proof]);
    const times=[];
    for(let i=0;i<=warmCalls;i++){
      const before=performance.now();
      const route=planRoute(path,io).inspection;
      times.push(performance.now()-before);
      assert.equal(route.state,"known");
      assert.deepEqual(route.path.map(leg=>[leg.name,leg.proof]),expected);
    }
    let retained=0;
    for(let i=0;i<n;i++){
      const lookup=planRoute(plan(i),io).inspection;
      if(lookup.state==="unknown")continue;
      assert.equal(lookup.state,"known");
      assert.equal(lookup.proof,stored[i].proof);
      retained++;
    }
    assert.equal(retained,kind==="sqlite"?n:Math.min(n,24));
    if(kind==="sqlite"){
      const scope=routeNamespace({...io,...context,game:io.profiles.game,language:"en-US"});
      assert.equal(io.skills.routes(scope).length,retained);
      assert.equal(io.profiles.read().data,null);
    }
    return {openMs:ready-start,writeMs,reopenAndPlanMs,firstPathMs:times[0],
      warmPathMs:median(times.slice(1)),bytes,retained,retainedPct:100*retained/n};
  }finally{
    io?.skills?.close();
    for(const file of files())unlinkSync(file.path);
    rmdirSync(directory);
  }
}

export function compareSkills(){
  const scenarios=[20,40].map(n=>{
    const arms={json:[],sqlite:[]};
    for(let i=0;i<=runs;i++){
      for(const kind of i%2?["json","sqlite"]:["sqlite","json"]){
        const row=trial(kind,n);
        if(i)arms[kind].push(row);
      }
    }
    const summarize=rows=>Object.fromEntries(Object.keys(rows[0]).map(k=>[k,median(rows.map(r=>r[k]))]));
    return {routes:n,json:summarize(arms.json),sqlite:summarize(arms.sqlite)};
  });
  return {node:process.version,runs,warmCalls,scenarios,
    scope:"Local route planning with successful synthetic transitions. No gameplay, OCR, MCP or model metrics.",
    method:"Medians over fresh temporary directories, alternating order after one excluded pair. "+
      "Writes include planning and saving every edge. Bytes measured after close. "+
      "Reopen includes a named lookup in the same process, with OS caches intact. "+
      "First and repeated paths cover the final three edges. Retention checks all proofs after reopen. "+
      "At 40 edges the JSON cap of 24 changes the working set."};
}

if(import.meta.main)console.log(JSON.stringify(compareSkills(),null,2));
