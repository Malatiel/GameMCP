import {createHash,randomBytes} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {sceneMap} from "./scene-map.mjs";
import {sceneMemory} from "./scene-memory.mjs";
import {asciiScene,reviewScene} from "./scene-render.mjs";
import {queueSchema,executeSceneQueue,validateChain} from "./scene-queue.mjs";
import {surveyScene} from "./scene-survey.mjs";
import {adaptiveSurvey} from "./scene-adaptive.mjs";
import {pixels} from "./preview.mjs";
export {pixels};

const ensure=(test,reason)=>{if(!test)throw Error(reason)};
const hash=v=>createHash("sha256").update(JSON.stringify(v)).digest("hex");
const rect=({x,y,width,height})=>({x,y,width,height});
const targetKey=o=>hash([o.kind,o.label,rect(o)]);
const lifetime=60000;

export function sceneSchema(z,crop,allowInput,allowMemory){
  const modes=["image","ascii","map","delta","queue"];
  if(allowInput)modes.push("run","survey");
  if(allowMemory)modes.push("learn");
  const slug=z.string().regex(/^[a-z][a-z0-9._-]{0,39}$/);
  const id=z.string().regex(/^o[a-f0-9]{16}$/);
  const point=z.object({x:z.number().int().min(0),y:z.number().int().min(0)}).strict();
  const cursor=z.string().regex(/^[a-f0-9]{24}$/);
  return z.object({
    mode:z.enum(modes).optional(),region:crop.optional(),language:z.enum(["ru-RU","en-US"]).optional(),
    scheme:z.string().max(40).regex(/^(keyboard-mouse|gamepad)(\.[a-z0-9_-]+)*$/).optional(),
    columns:z.number().int().min(1).max(240).optional(),
    limit:z.number().int().min(1).max(256).optional(),
    review:z.number().int().min(0).max(3).optional(),compact:z.boolean().optional(),
    since:cursor.optional(),
    steps:queueSchema(z,id,allowInput).optional(),
    ...(allowInput?{
      points:z.array(point).min(1).max(12).optional(),
      tracking:z.literal("adaptive").optional(),rest:point.optional(),compare:cursor.optional(),
      capture:z.enum(["auto","single"]).optional(),
      fields:z.array(z.string().trim().min(1).max(80)).min(1).max(12).optional(),
      watch:crop.optional(),timeoutMs:z.number().int().min(400).max(3000).optional()
    }:{}),
    ...(allowMemory?{name:slug.optional(),bindings:z.array(z.object({id,alias:slug}).strict()).min(1).max(48).optional()}:{})
  }).strict();
}

async function decode(png,r,io,limit,metrics){
  let words=[];
  const {sharp,check,live}=io;
  const scale=Math.min(1,3840/Math.max(r.width,r.height));
  const sx=r.width/Math.round(r.width*scale),sy=r.height/Math.round(r.height*scale);
  const layout=await io.discover(png,{sharp,width:r.width,height:r.height,language:live.language,limit:256,
    ocr:async(buffer,language)=>{
      check();
      metrics.ocrCalls++;
      const result=await io.ocr(buffer,language);
      check();
      ensure(Array.isArray(result),"Invalid OCR response");
      words=result.map(({text,bbox:b})=>({text,bbox:b&&{x:r.x+b.x*sx,y:r.y+b.y*sy,width:b.width*sx,height:b.height*sy}}));
      return result;
    }});
  check();
  const elements=layout.elements.map(e=>({...e,x:r.x+e.x,y:r.y+e.y}));
  const map=sceneMap({region:r,elements,words,limit});
  if(layout.truncated||map.truncated){
    map.truncated=true;
    for(const o of map.objects)o.actions=["inspect"];
  }
  return map;
}

// Cached cursors hold short-lived fingerprints and geometry only. They are
// independent of SQLite bindings, and never permit a click without a new read.
export function sceneSession({game,store}={}){
  const memory=store?sceneMemory({game,store}):undefined;
  const cache=new Map();
  function remember(base,at,fullMap=false){
    const cursor=randomBytes(12).toString("hex");
    cache.set(cursor,{...base,at,fullMap});
    if(cache.size>8)cache.delete(cache.keys().next().value);
    return cursor;
  }
  async function request(args,io){
    // Default D is a bounded read-only series, including for input-enabled
    // connections. Keep explicit full maps and action plans opt-in.
    if(args.mode===undefined)args={...args,mode:"queue",compact:args.compact??true,
      review:args.review??0,steps:args.steps??[{op:"sample"},{op:"sample",delayMs:100}]};
    const {mode,since,steps,bindings,name,review=1}=args;
    const {live,sharp,check}=io;
    const now=io.now??(()=>performance.now());
    const wait=io.wait??(ms=>delay(ms,undefined,{signal:io.signal}));
    const start=now(),metrics={frames:0,ocrCalls:0,reused:0,attempts:0,verified:0};
    const finish=data=>({...data,metrics:{...metrics,ms:Math.round(now()-start)}});
    const raw=mode==="ascii"||mode==="image",queue=mode==="queue"||mode==="run";
    const survey=mode==="survey";
    const adaptive=survey&&args.tracking==="adaptive";
    ensure(adaptive?!!args.rest:[args.tracking,args.rest,args.fields,args.compare,args.capture].every(v=>v===undefined)
      &&(!args.points||args.points.length<=8),"Invalid adaptive survey options");
    ensure(raw||queue||survey||["map","delta","learn"].includes(mode),"Invalid scene mode");
    ensure(survey?!!(io.send&&since&&args.points&&args.watch&&!name&&/^keyboard-mouse(?:\.|$)/.test(live.scheme)):
      !args.points&&!args.watch&&args.timeoutMs===undefined,"Expected an authorized survey with points and watch");
    ensure(queue===!!steps&&(!queue||steps.length>0&&steps.length<=8),"Unexpected queue");
    ensure((mode==="learn")===!!bindings&&(!bindings||name&&since),"Invalid learning request");
    ensure(!name||memory,"Scene memory disabled");
    ensure(!since||mode==="delta"||queue||survey||mode==="learn","Unexpected cursor");
    ensure(mode==="ascii"||args.columns===undefined,"columns requires ascii");
    ensure(!raw||[name,args.limit,args.compact,args.review].every(v=>v===undefined),"Unexpected image options");
    ensure(mode!=="delta"||since,"Delta requires a cursor");
    if(queue){
      if(steps.some(s=>s.op==="clickNext")){
        ensure(mode==="run","Input requires an authorized run");
        validateChain(steps);
      }
      const clicks=steps.filter(s=>s.op==="click");
      ensure(mode==="run"?!!(clicks.length&&io.send&&since&&/^keyboard-mouse(?:\.|$)/.test(live.scheme)):
        !clicks.length,"Input requires an authorized run");
      ensure(new Set(clicks.map(s=>s.id)).size===clicks.length,"Duplicate action target");
    }
    check();
    const {width,height}=live;
    for(const [k,v] of cache)if(start-v.at>=lifetime)cache.delete(k);
    let base=since?cache.get(since):undefined;
    const compact=args.compact??base?.compact??false;
    const region=rect(args.region??base?.region??{x:0,y:0,width,height});
    const limit=args.limit??base?.limit??96;
    const key=hash([live.scope,live.patch,width,height,io.origin,live.language,live.scheme,io.version,region,limit,compact]);
    if(since&&(base?.key!==key||base?.survey&&!adaptive))return finish({state:"expired"});
    ensure(Object.values(region).every(Number.isSafeInteger)&&region.x>=0&&region.y>=0&&region.width>0&&region.height>0&&
      region.x+region.width<=width&&region.y+region.height<=height,"Scene outside window");
    const sources=new Map();
    if(mode==="run"||mode==="learn"){
      ensure(!compact&&(mode!=="run"||base.fullMap),"Inspect a full map before learning or input");
      ensure(!base.truncated,"Incomplete source scene");
      if(mode==="run")for(const step of steps)if(step.op==="click"){
        const source=step.from?cache.get(step.from):base;
        ensure(source?.key===key&&source.fullMap&&!source.truncated&&source.targets?.has(step.id),
          "Target absent from the source scene");
        sources.set(step.id,source.targets.get(step.id));
      }
      cache.delete(since);
      if(mode==="run")for(const step of steps)if(step.from)cache.delete(step.from);
    }
    const capture=async()=>{
      check();
      const seen=now(),frame=await io.frame();
      check();
      metrics.frames++;
      ensure(frame.width===width&&frame.height===height&&Buffer.isBuffer(frame.data)&&
        frame.data.length===width*height*4,"Window size changed");
      return {seen,frame};
    };
    const encode=(frame,r=region)=>sharp(frame.data,{raw:{width,height,channels:4}}).extract({
      left:r.x,top:r.y,width:r.width,height:r.height}).png().toBuffer();
    if(survey){
      ensure(!compact&&!base.truncated&&(base.fullMap||adaptive&&base.survey),"Inspect a full map before survey");
      if(adaptive){
        const plan=hash([args.points,args.watch,args.rest,args.fields]);
        const prior=args.compare?cache.get(args.compare):base.survey?base:undefined;
        if(args.compare&&(!base.fullMap||prior?.key!==key||!prior.survey)||prior&&prior.survey.plan!==plan)
          return finish({state:"expired"});
        cache.delete(since);
        const {proofs,...out}=await adaptiveSurvey({...args,region,review},{live,now,check,wait,send:io.send,
          capture,pixels,sharp,encode,ocr:io.ocr,metrics,digest:base.digest,previous:prior?.survey.proofs,
          streaming:io.streaming});
        if(proofs){
          check();
          out.cursor=remember({key,region,compact,limit,digest:base.digest,survey:{plan,proofs}},now());
        }
        return finish(out);
      }
      cache.delete(since);
      const readWatch=async(frame,r)=>decode(await encode(frame,r),r,io,limit,metrics);
      const result=await surveyScene({...args,region},{live,now,check,wait,send:io.send,capture,pixels,
        readWatch,metrics,digest:base.digest});
      return finish(result);
    }
    if(raw){
      const {frame}=await capture();
      if(mode==="ascii"){
        const ascii=await asciiScene({frame,region,columns:args.columns,sharp});
        check();
        return finish({state:"ascii",region,ascii});
      }
      const png=await encode(frame);
      check();
      ensure(png.length<7*1024*1024,"Use a smaller image region");
      return finish({state:"image",region,images:[png]});
    }
    const images=[];
    const lookup=()=>memory.lookup({live,name,region,check});
    // A blinking indicator can revisit a non-adjacent crop. Keep decoded
    // objects only within one compact sample queue (at most eight steps).
    // The cursor never retains these readings, and report() still computes
    // each delta and any review clips against the immediately preceding step.
    const samples=mode==="queue"&&compact&&!name&&steps.length>=3&&steps.every(s=>s.op==="sample")
      ?new Map():undefined;
    const read=async op=>{
      const view=await capture();
      view.digest=pixels(view.frame,region);
      const reuse=mode==="delta"||mode==="queue"&&op==="sample";
      if(reuse&&base?.digest===view.digest&&base.count&&!base.truncated&&base.name===name&&
        base.review>=review-images.length&&(!name||base.lessonKey&&lookup().key===base.lessonKey)){
        metrics.reused++;
        return {...view,unchanged:true};
      }
      const previous=samples?.get(view.digest);
      if(previous){
        metrics.reused++;
        return Object.assign(view,previous);
      }
      const map=await decode(await encode(view.frame),region,io,limit,metrics);
      if(map.objects.length&&!map.truncated)samples?.set(view.digest,map);
      return Object.assign(view,map);
    };
    const report=async view=>{
      if(view.unchanged)return {state:"unchanged"};
      const {objects,truncated,frame,digest}=view;
      const fingerprints=new Map(),targets=new Map(),anchors=new Map(),changed=[];
      const lesson=name&&!truncated?lookup():undefined;
      const recall=name?(lesson?.match(objects)??{state:"stale"}):undefined;
      // Short references are display-only. Keep full IDs for alias bindings
      // and prefix collisions so each reference resolves to the same row.
      const bound=compact&&recall?.bindings?new Set(recall.bindings.map(b=>b.id)):undefined;
      const counts=new Map();
      if(compact)for(const o of objects){
        const prefix=o.id.slice(1,6);
        counts.set(prefix,(counts.get(prefix)??0)+1);
      }
      for(const o of objects){
        const prefix=o.id.slice(1,6);
        const ref=compact&&counts.get(prefix)===1&&!bound?.has(o.id)?parseInt(prefix,16):o.id;
        const d=hash(compact?[o.id,o.kind,o.label,o.value,o.ambiguous]:o);
        fingerprints.set(ref,d);
        if(!compact&&!o.ambiguous&&!truncated){
          anchors.set(o.id,targetKey(o));
          if(mode==="map"&&o.actions.includes("click"))targets.set(o.id,{key:anchors.get(o.id),id:o.id,...rect(o)});
        }
        if(d!==base?.fingerprints.get(ref))
          changed.push(compact?[ref,o.label,o.value??null,...(o.ambiguous?["ambiguous"]:[])]:o);
      }
      const removed=base?[...base.fingerprints.keys()].filter(id=>!fingerprints.has(id)):[];
      const out={state:!base?"snapshot":changed.length||removed.length||base.truncated!==truncated?"delta":"unchanged"};
      if(changed.length||!base)out.objects=changed;
      if(removed.length)out.removed=removed;
      if(truncated)out.truncated=true;
      if(name){
        out.memory=recall;
        if(base&&base.lessonKey!==lesson?.key)out.state="delta";
      }
      let signatures=[];
      const budget=review-images.length;
      if(budget){
        const detail=await reviewScene({frame,region,objects,sharp,limit:budget,previous:base?.signatures});
        check();
        signatures=detail.signatures;
        if(detail.images.length){
          out.review=detail.regions.map((r,i)=>({...r,image:i+1+images.length}));
          images.push(...detail.images);
          if(out.state==="unchanged")out.state="delta";
        }
      }
      base={key,region,limit,compact,count:objects.length,truncated,digest,fingerprints,targets,anchors,signatures,
        name,lessonKey:lesson?.key,review:budget};
      return out;
    };
    if(mode==="learn"){
      const view=await read();
      // Re-read the selected labels and geometry. Animation outside these
      // objects and a changing resource counter must not prevent a lesson.
      ensure(!view.truncated&&bindings.every(({id})=>view.objects.some(o=>
        o.id===id&&!o.ambiguous&&base.anchors.get(id)===targetKey(o))),"Layout changed before learning");
      check();
      return finish(memory.learn({live,name,region,objects:view.objects,bindings,check}));
    }
    let out;
    if(queue){
      const {current,target,...status}=await executeSceneQueue(steps,{
        now,wait,check,read,report,metrics,send:mode==="run"?io.send:undefined,
        canTarget:o=>sources.get(o.id)?.key===targetKey(o)
      });
      out=status;
      if(out.state==="stopped"){
        // An interrupted queue discards its reports. Drop their images too.
        if(!current)return finish(out);
        if(current.objects&&review){
          check();
          // A vanished control has no current box. Use its last verified
          // bounds only to show what occupies that location now.
          const expected=target??sources.get(steps[status.step-1]?.id);
          const focus=expected?[{...expected,kind:"unknown"}]:current.objects;
          const detail=await reviewScene({frame:current.frame,region,objects:focus,sharp,limit:1});
          check();
          if(detail.images.length&&images.length>=review){
            for(const step of out.reports)delete step.review;
            images.length=0;
          }
          if(detail.images.length){
            out.review=detail.regions.map(r=>({...r,image:images.length+1}));
            images.push(...detail.images);
          }
        }
        return finish({...out,...(images.length?{images}:{})});
      }
    }else out=await report(await read());
    check();
    // Reusing pixels or inspecting just one object must never mint another
    // input cursor from the original full map.
    if(base)out.cursor=remember(base,now(),mode==="map"&&!compact);
    return finish({...out,region,...(images.length?{images}:{})});
  }
  return {request,reset:()=>cache.clear()};
}
