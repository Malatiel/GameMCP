// All probes use the same window capture. Only OCR crosses an async boundary.
const name=/^[a-z][a-z0-9._-]{0,39}$/;
const integer=(n,max,min=0)=>Number.isInteger(n)&&n>=min&&n<=max;

export function probeSchema(z,crop,allowText=false){
  const base={id:z.string().regex(name),region:crop};
  return z.discriminatedUnion("kind",[
    z.object({...base,kind:z.literal("color"),rgb:z.array(z.number().int().min(0).max(255)).length(3),
      tolerance:z.number().int().min(0).max(100)}).strict(),
    z.object({...base,kind:z.literal("signature")}).strict(),
    z.object({...base,kind:z.literal("number")}).strict(),
    ...(allowText?[z.object({...base,kind:z.literal("text")}).strict()]:[]),
    z.object({...base,kind:z.literal("label"),text:z.string().max(256).regex(/\S/)}).strict()
  ]);
}

export function validateProbes(probes,width,height,allowText=false){
  if(!integer(width,33554432,1)||!integer(height,33554432,1)||width*height>33554432)
    throw Error("Invalid frame dimensions");
  if(!Array.isArray(probes)||!integer(probes.length,48,1))throw Error("Expected 1–48 probes");
  const ids=new Set();
  let area=0,ocr=0;
  for(const p of probes){
    if(typeof p?.id!=="string"||!name.test(p.id)||ids.has(p.id))throw Error("Invalid or duplicate probe id");
    ids.add(p.id);
    const r=p.region;
    if(!r||!integer(r.x,32767)||!integer(r.y,32767)||!integer(r.width,32767,1)||
      !integer(r.height,32767,1)||r.x+r.width>width||r.y+r.height>height)
      throw Error("Invalid probe region");
    const pixels=r.width*r.height;
    // Overlapping crops still take separate work.
    area+=pixels;
    if(area>1048576)throw Error("Probe pixel budget exceeded");
    if(p.kind==="color"){
      if(!Array.isArray(p.rgb)||p.rgb.length!==3||!p.rgb.every(v=>integer(v,255))||
        !integer(p.tolerance,100))throw Error("Invalid color probe");
    }else if(p.kind==="number"||p.kind==="label"||allowText&&p.kind==="text"){
      if(++ocr>4||pixels>262144)throw Error("OCR probe budget exceeded");
      if(p.kind==="label"&&(typeof p.text!=="string"||p.text.length>256||!p.text.trim()))
        throw Error("Invalid label probe");
    }else if(p.kind!=="signature")throw Error("Invalid probe kind");
  }
}

function coverage({data,width},{id,region:r,rgb:[red,green,blue],tolerance},targets){
  let hits=0,left=r.x+r.width,right=-1,top=r.y+r.height,bottom=-1;
  for(let y=r.y;y<r.y+r.height;y++){
    const start=(y*width+r.x)*4,end=start+r.width*4;
    for(let i=start;i<end;i+=4){
      if(Math.abs(data[i]-red)<=tolerance&&Math.abs(data[i+1]-green)<=tolerance&&
        Math.abs(data[i+2]-blue)<=tolerance){
        hits++;
        if(targets){
          const x=r.x+(i-start)/4;
          left=Math.min(left,x);
          right=Math.max(right,x);
          top=Math.min(top,y);
          bottom=y;
        }
      }
    }
  }
  // Keep the observed bounds for this frame only. Text or an icon may
  // obscure the centre of a button while its coloured outline stays visible.
  if(targets&&hits)targets.set(id,{x:left,y:top,width:right-left+1,height:bottom-top+1});
  return Math.round(hits*1000/(r.width*r.height))/10;
}

// Exact RGBA change detector for a fixed rectangle. A match cannot identify
// a control or authorize input.
function signature({data,width},r){
  let hash=0x811c9dc5;
  for(let y=r.y;y<r.y+r.height;y++){
    const start=(y*width+r.x)*4,end=start+r.width*4;
    for(let i=start;i<end;i++)hash=Math.imul(hash^data[i],0x01000193);
  }
  return hash>>>0;
}

function recognize(probe,lines){
  if(!Array.isArray(lines)||!lines.length||lines.some(s=>typeof s!=="string"||!s.trim()))return null;
  if(probe.kind==="text"){
    const text=lines.join(" ").replace(/\s+/gu," ").trim();
    return text.length<=512&&!/\p{C}/u.test(text)?text:null;
  }
  if(probe.kind==="number"){
    if(lines.length!==1||!/^\d+$/.test(lines[0]))return null;
    const n=Number(lines[0]);
    return Number.isSafeInteger(n)?n:null;
  }
  const hits=lines.filter(s=>s===probe.text).length;
  return hits>1?null:hits;
}

export async function readSignals(probes,frame,io,{allowText=false,skip,metrics,targets}={}){
  io.check();
  const {width,height,data}=frame;
  validateProbes(probes,width,height,allowText);
  if(!Buffer.isBuffer(data)||data.length!==width*height*4)throw Error("Invalid RGBA frame");
  const values={},ocr=new Map();
  for(const p of probes){
    if(skip?.has(p.id)){
      if(metrics)metrics.reused++;
      continue;
    }
    if(p.kind==="color")values[p.id]=coverage(frame,p,targets);
    else if(p.kind==="signature")values[p.id]=signature(frame,p.region);
    else{
      const {x,y,width,height}=p.region,key=[x,y,width,height].join(",");
      if(!ocr.has(key)){
        if(metrics)metrics.ocrCalls++;
        ocr.set(key,await io.labels(frame,p.region));
        io.check();
      }
      const lines=ocr.get(key);
      values[p.id]=recognize(p,lines);
      if(targets&&p.kind==="label"&&values[p.id]===1&&lines.length===1)
        targets.set(p.id,p.region);
    }
  }
  return values;
}
