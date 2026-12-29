import test from "node:test";
import assert from "node:assert/strict";
import {sortInventory} from "./inventory-client.mjs";
import {inventorySchema} from "./inventory.mjs";
import {transferGestures} from "./flow.mjs";
import {z} from "./.work/source/node_modules/zod/index.js";

const ticket="a".repeat(24),resume="b".repeat(24),next="c".repeat(24);
const rules={protect:["Personal"],classify:[{category:"food",phrases:["Fruit"]}]};
const watch={x:1,y:2,width:100,height:105};
const common={scheme:"keyboard-mouse.desktop",language:"en-US"};
const args={name:"cargo",useRoutes:true,rules,watch,...common};
const triaged={state:"triaged",ticket,groups:{s:[1,2]},held:[3],protected:[3],review:[],unread:[],atlas:[],
  metrics:{verified:3},memory:{hoverProofs:2}};
const paused={state:"paused",done:[1],items:1,pending:1,resume};
const complete={state:"complete",done:[1,2],items:2};
const pixel=z.number().int().min(0).max(32767);
const {request}=inventorySchema(z,z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict(),true,transferGestures);

// Only the RPC transport is scripted. Run the server's own schema against
// the collected calls outside the helper, where assertion errors cannot hide.
async function replay(inputs,options=args,cancelAt){
  const calls=[];
  const reply=await sortInventory(async req=>{
    const data=inputs[calls.length];
    calls.push(req);
    if(data instanceof Error)throw data;
    return {result:data,images:["never forward"]};
  },options,{cancelled:()=>calls.length===cancelAt});
  assert.equal(calls.length,inputs.length);
  for(const req of calls){
    assert.equal(req.name,"game_inventory");
    request.parse(req.args);
  }
  assert.equal(reply.images,undefined);
  if(reply.result)assert.equal(reply.result.metrics.rpc,calls.length);
  return {...reply,calls:calls.map(r=>r.args)};
}

test("one scan and one ready-only transfer retain policy, tab calibration and the live ticket",async()=>{
  const grid={x:1,y:2,rows:4,columns:8,pitch:26};
  const space=[{grid,empty:[7,8],tab:"s",fallback:"more"},{grid,empty:[1,2],tab:"more"}];
  const scan={ticket:next,rules,watch,routes:[{category:"food",tab:"s"}],skip:[3],keep:["special"]};
  const rerouted=[{id:2,tab:"more"}];
  const {result:r,calls}=await replay([triaged,{...complete,rerouted}],{...scan,gesture:"shift-left",space});
  assert.deepEqual(calls,[
    {mode:"sort",...scan,preview:false,compact:true},
    {mode:"execute",ticket,gesture:"shift-left",space,readyOnly:true,compact:true}
  ]);
  assert.deepEqual([r.state,r.items,r.held,r.rerouted,r.metrics.verified,r.metrics.hoverProofs],["complete",2,[3],rerouted,3,2]);
  assert.equal(r.ticket,undefined);
});

test("paused chunks carry only the token and context, keeping cumulative deferrals separate",async()=>{
  const exceptions=[{id:1,reason:"space_full"}];
  const first={...paused,items:0,done:[],deferred:[1],exceptions};
  const last={state:"partial",done:[2],items:1,deferred:[1],exceptions,resumed:true,unresolved:[4]};
  const atlas=[{id:4,reason:"review",title:"Unclear"}];
  const {result:r,calls}=await replay([{...triaged,review:[4],atlas:[{...atlas[0],tile:1,hint:"private"}]},first,last],
    {...args,chunkSize:1});
  assert.deepEqual(calls[1],{mode:"execute",ticket,readyOnly:true,compact:true,...common,maxItems:1});
  assert.deepEqual(calls[2],{mode:"execute",resume,compact:true,...common});
  assert.deepEqual([r.state,r.items,r.held,r.atlas,r.unresolved,r.exceptions,r.metrics.resumes],
    ["partial",1,[3],atlas,[4,1],exceptions,1]);
});

test("per-chunk comparison counters add up once without copying private evidence",async()=>{
  const first={...paused,metrics:{surveyProofs:1,alternatePoints:1,aimVerified:1,verificationMs:142,raw:"private"}};
  const last={state:"complete",done:[2],items:1,metrics:{surveyProofs:1,aimVerified:1,verificationMs:151}};
  const {result:r}=await replay([triaged,first,last],{...args,chunkSize:1});
  assert.deepEqual([r.items,r.metrics.surveyProofs,r.metrics.alternatePoints,r.metrics.aimVerified,
    r.metrics.verificationMs,r.metrics.raw],[2,2,1,2,293,undefined]);
});

test("invalid plans are rejected before hovering",async()=>{
  for(const fields of [{ticket},{name:undefined},{name:undefined,ticket,empty:2},{chunkSize:0},{chunkSize:65},
    {routes:[{category:"food",tab:"s"}]},{useRoutes:false},{deferUnverified:true},{resume},{preview:true},
    {rules:{protect:[]}},{watch:null},{gesture:"tap"},{space:[{tab:"s"}]},{labels:[{category:"food",cells:[1]}]}]){
    const {error}=await replay([],{...args,...fields});
    assert.match(error,/Invalid inventory_sort/);
  }
});

test("unreadable, ambiguous or protected cells cannot become ready through the client",async()=>{
  for(const change of [{review:[1]},{protected:[1]},{ambiguous:[1]},{unread:[1]},{uncertain:[1]},
    {held:[1]},{groups:{s:[1],other:[1]}},{groups:{s:[257]}},{ticket:"bad"}]){
    const {result:r}=await replay([{...triaged,...change}]);
    assert.equal(r.state,"stopped");
  }
  const {result:r}=await replay([{...triaged,groups:{},held:[1,2,3],unread:[1],ambiguous:[2]}]);
  assert.deepEqual([r.state,r.ticket,r.held,r.unresolved],["review",ticket,[1,2,3],[1,2]]);
  const {result:missing}=await replay([{state:"review",reason:"layout_required"}]);
  assert.equal(missing.reason,"layout_required");
});

test("an interrupted scan resumes its verified prefix once, never a focus or input failure",async()=>{
  const failed={state:"stopped",resume,diagnostics:{stage:"restore",code:"capture_failed",completed:1}};
  const {result:r,calls}=await replay([failed,{...triaged,resumed:true},complete]);
  assert.deepEqual(calls[1],{mode:"sort",resume,compact:true,...common});
  assert.equal(r.items,2);
  const {result:twice}=await replay([failed,{...failed,resume:next}]);
  assert.deepEqual([twice.state,twice.resume],["stopped",next]);
  for(const code of ["focus_lost","cancelled","input_failed","guard_failed","source_changed"]){
    const {result:stopped}=await replay([{...failed,diagnostics:{...failed.diagnostics,code}}]);
    assert.equal(stopped.state,"stopped");
  }
});

test("never replay a stopped transfer or lost reply, even with a token",async()=>{
  for(const uncertain of [false,true]){
    const failure={...paused,state:"stopped",uncertain,cell:2,diagnostics:{stage:"transfer",code:"source_unchanged"}};
    const {result:r}=await replay([triaged,failure]);
    assert.deepEqual([r.state,r.items,r.cell,r.uncertain,r.unresolved,r.resume],["stopped",1,2,uncertain,[2],uncertain?undefined:resume]);
  }
  const {result:lost}=await replay([triaged,paused,Error("lost reply")],{...args,chunkSize:1});
  assert.deepEqual([lost.state,lost.items,lost.uncertain,lost.unresolved],["stopped",1,true,[2]]);
});

test("reject stalled, contradictory or replayed continuations and preserve verified counts",async()=>{
  for(const patch of [{pending:2},{items:0,done:[]},{items:2},{done:[3]},{uncertain:true},{resume:ticket},{resume:""}]){
    const {result:r}=await replay([triaged,{...paused,...patch}],{...args,chunkSize:1});
    assert.equal(r.state,"stopped");
    assert.equal(r.uncertain,true);
  }
  const {result:r}=await replay([{...triaged,groups:{s:[1,2,4]}},{...paused,pending:2},
    {...paused,resumed:true,done:[2]}],{...args,chunkSize:1});
  assert.deepEqual([r.state,r.items,r.unresolved],["stopped",2,[4]]);
});

test("a local cancellation before or between calls never dispatches more input",async()=>{
  for(const n of [0,1,2]){
    const {result:r}=await replay([triaged,paused].slice(0,n),{...args,chunkSize:1},n);
    assert.deepEqual([r.state,r.reason,r.items,r.resume],["stopped","cancelled",n===2?1:0,undefined]);
  }
});
