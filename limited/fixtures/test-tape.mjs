import {existsSync,rmdirSync,unlinkSync,readFileSync} from "node:fs";
import {join} from "node:path";
import assert from "node:assert/strict";
import {newSession} from "../session-tape.mjs";
import {replay} from "../session-replay.mjs";

// Only called from the virtual game fixtures, with desktop bindings blocked.
export function testTape(t){
  const {id,directory}=newSession();
  if(process.env.GAME_KEEP_SYNTHETIC_TAPE==="1")t.diagnostic("Synthetic session "+id);
  else t.after(()=>{
    for(const name of ["events.jsonl","frames.bin"]){
      const file=join(directory,name);
      if(existsSync(file))unlinkSync(file);
    }
    rmdirSync(directory);
  });
  return {option:id+":16",permissions:["--allow-fs-write="+directory],async check(){
    const journal=readFileSync(join(directory,"events.jsonl"),"utf8");
    assert.doesNotMatch(journal,/Fruit|Inventory|Storage|ticket|freight|Locked|\.exe|Virtual|private/);
    const report=await replay(directory,{runs:2,batchSize:3,timeline:true});
    assert.equal(report.agreement,true,JSON.stringify(report.offline));
    const {single,batch,cases}=report.offline;
    assert.equal(single.rpc,cases);
    assert.equal(batch.rpc,Math.ceil(cases/3));
    assert.equal(readFileSync(join(directory,"events.jsonl"),"utf8"),journal);
    return report;
  }};
}
