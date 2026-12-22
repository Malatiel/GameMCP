import test from "node:test";
import assert from "node:assert/strict";
import {captureSession} from "./capture-session.mjs";

const target={hwnd:10n,pid:8,rect:{width:10,height:20}};
const valid=()=>({...target.rect,data:Buffer.alloc(10*20*4)});
function backend(replace={}){
  const calls=[],closed=[],fallback=[];
  const native={
    win32WgcSurveyFrame:async(...a)=>{calls.push(a);return valid()},
    win32WgcSurveyClose:async k=>closed.push(k),
    ...replace
  };
  const make=(guard=()=>{},enabled=true)=>captureSession(native,target,guard,async t=>{
    fallback.push(t);
    return valid();
  },enabled);
  return {make,calls,closed,fallback};
}

test("a request owns one token, waits longer for startup and closes once",async()=>{
  const {make,calls,closed}=backend(),a=make(),b=make();
  await a.read();await a.read();await a.close();await a.close();
  assert.equal(closed.length,1);
  assert.match(closed[0],/^[a-f0-9]{24}$/);
  assert.deepEqual(calls,[[10n,8,closed[0],650],[10n,8,closed[0],180]]);
  assert.deepEqual(a.stats(),{events:2,fallback:false});
  await assert.rejects(a.read(),/closed/);
  await b.read();await b.close();
  assert.notEqual(closed[0],closed[1]);
});

test("capture failure uses single frames for this request only",async()=>{
  let n=0;
  const {make,closed,fallback}=backend({win32WgcSurveyFrame:async()=>{
    if(!n++)throw Error("Timeout");
    return valid();
  }});
  const first=make();
  await first.read();await first.read();await first.close();
  assert.equal(n,1);
  assert.deepEqual(first.stats(),{events:0,fallback:true});
  assert.equal(closed.length,1);
  assert.equal(fallback.length,2);
  const next=make();
  await next.read();await next.close();
  assert.equal(next.stats().events,1);
  const manual=make(undefined,false);
  await manual.read();await manual.close();
  assert.equal(n,2);
  assert.equal(fallback.length,3);
});

test("a changed target, malformed frame or aborted capture never triggers fallback",async()=>{
  for(const reason of ["WGC survey target changed","malformed","interrupted"]){
    let aborted=false;
    const {make,closed,fallback}=backend({win32WgcSurveyFrame:async()=>{
      if(reason==="malformed")return {...valid(),height:128};
      if(reason==="interrupted")aborted=true;
      throw Error(reason);
    }});
    const session=make(()=>{if(aborted)throw Error("interrupted")});
    await assert.rejects(session.read(),/target changed|interrupted/);
    await session.close();
    assert.equal(closed.length,1);
    assert.deepEqual(fallback,[]);
  }
});
