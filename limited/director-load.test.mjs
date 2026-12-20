import assert from "node:assert/strict";
import test from "node:test";
import {z} from "./.work/source/node_modules/zod/index.js";
import {directorSchemas,runDirector} from "./director.mjs";

async function simulate(interrupt){
  const width=3440,height=1440;
  const frame={width,height,data:Buffer.alloc(width*height*4)};
  const probes=[];
  // The fake window changes pixels only. The real director reads every probe
  // from that buffer on every tick, including each guard and effect check.
  function bar(id,x,y,initial){
    const region={x,y,width:100,height:8};
    const rgb=[58,162,210];
    probes.push({id,region,kind:"color",rgb,tolerance:2});
    const paint=percent=>{
      for(let row=y;row<y+region.height;row++){
        const start=(row*width+x)*4;
        frame.data.fill(Buffer.from([...rgb,255]),start,start+percent*4);
        frame.data.fill(0,start+percent*4,start+region.width*4);
      }
    };
    paint(initial);
    return {id,x:x+5,y:y+4,paint};
  }
  const squads=Array.from({length:15},(_,i)=>({
    health:bar("health."+i,100+i*210,1310,100),
    status:bar("status."+i,100+i*210,1330,0)
  }));
  const rally=bar("rally",1200,630,100),safe=bar("safe",800,600,100);
  const funds=bar("funds",50,50,20),train=bar("train",3200,1200,100),queue=bar("queue",3200,1250,0);
  const is=(bar,value,op="eq")=>({probe:bar.id,op,value});
  const click=({x,y},guard,expect,action="mouse-left")=>({input:{action,x,y},guard,expect});
  // Synthetic status strip: 100 selected, 50 moving, 25 withdrawing.
  const tasks=squads.map(({health,status},i)=>{
    const retreat=interrupt&&i===14,dest=retreat?safe:rally;
    return {id:retreat?"withdraw":"move."+i,priority:retreat?100:60-i,
      when:[is(health,30,retreat?"lt":"gte")],stable:retreat?2:1,steps:[
        click(health,[is(health,0,"gt")],[is(status,100)]),
        click(dest,[is(status,100),is(dest,100)],[is(status,retreat?25:50)],"mouse-right")
      ]};
  }).reverse();
  tasks.push({id:"produce",priority:80,when:[is(funds,80,"gte"),is(queue,0)],
    steps:[click(train,[is(train,100),is(funds,80,"gte")],[is(queue,100),is(funds,0)])]});
  const pixel=z.number().int().min(0).max(32767);
  const crop=z.object({x:pixel,y:pixel,width:pixel.min(1),height:pixel.min(1)}).strict();
  const request=directorSchemas(z,crop,true).request.parse({
    mode:"run",viewport:{width,height},intervalMs:100,durationMs:15000,probes,tasks
  });

  let ms=0,selected,pointer;
  const clicks=[];
  const io={width,height,check(){},now:()=>ms,wait:async delay=>{ms+=delay},
    frame:async()=>{
      if(interrupt&&ms===200)squads[14].health.paint(20);
      if(ms===400)funds.paint(100);
      return frame;
    },
    send:async({action,x,y},observed)=>{
      assert.equal(observed,frame);
      if(action==="hover"){pointer=[x,y,ms];return}
      assert.deepEqual(pointer,[x,y,ms-100],"one pointer must settle before each click");
      pointer=undefined;
      if(action==="mouse-right"){
        const retreat=x===safe.x&&y===safe.y;
        if(!retreat)assert.deepEqual([x,y],[rally.x,rally.y]);
        clicks.push((retreat?"withdraw.":"rally.")+selected);
        squads[selected].status.paint(retreat?25:50);
        selected=undefined;
      }else if(x===train.x&&y===train.y){
        clicks.push("produce");
        queue.paint(100);
        funds.paint(0);
      }else{
        if(selected!==undefined)squads[selected].status.paint(0);
        selected=squads.findIndex(s=>s.health.x===x&&s.health.y===y);
        clicks.push("select."+selected);
        squads[selected].status.paint(100);
      }
    }};
  const start=performance.now();
  const result=await runDirector(request,io);
  const wallMs=performance.now()-start;
  return {result,clicks,wallMs,count:probes.length};
}

test("15 squads share one pointer and pause at the first task boundary to train an affordable unit",async t=>{
  const {result,clicks,wallMs,count}=await simulate(false);
  assert.equal(result.state,"complete",result.reason);
  assert.equal(result.tasks.length,16);
  assert.ok(result.tasks.every(task=>task.state==="complete"));
  // The new balance lets production jump ahead of the other squads.
  // No duplicate training, and tasks run by priority despite reverse insertion.
  assert.deepEqual(clicks,["select.0","rally.0","produce",
    ...Array.from({length:14},(_,i)=>["select."+(i+1),"rally."+(i+1)]).flat()]);
  assert.deepEqual(result.metrics,{frames:63,hovers:31,attempts:31,verified:31,preemptions:0,ms:6200});
  assert.equal(result.values.queue,100);
  assert.equal(result.values.funds,0);
  t.diagnostic(`Synthetic RGBA 3440x1440, 15 squads, ${count} probes, ${result.metrics.frames} frames, `+
    `${(wallMs/result.metrics.frames).toFixed(3)} ms/frame local processing in one run. Virtual clock, no real capture or input.`);
});

test("a retreat interrupts a confirmed selection and stops the remaining plan",async()=>{
  const {result,clicks}=await simulate(true);
  assert.equal(result.state,"interrupted",result.reason);
  assert.deepEqual(result.tasks.filter(r=>r.state!=="waiting"),[
    {id:"withdraw",state:"complete",verified:2},{id:"move.0",state:"interrupted",verified:1}]);
  // Never apply the first squad's order to the newly selected squad.
  assert.deepEqual(clicks,["select.0","select.14","withdraw.14"]);
  assert.deepEqual(result.metrics,{frames:8,hovers:4,attempts:3,verified:3,preemptions:1,ms:700});
  assert.equal(result.values["status.14"],25);
  assert.equal(result.values.queue,0);
  assert.equal(result.values.funds,100);
});
