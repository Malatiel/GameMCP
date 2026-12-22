import {createHash} from "node:crypto";

const MAX_WIDTH=384,MAX_HEIGHT=192,MAX_CLIPS=3;
const integer=(n,min,max)=>Number.isInteger(n)&&n>=min&&n<=max;
const inside=(r,b)=>r&&integer(r.width,1,b.width)&&integer(r.height,1,b.height)&&
  integer(r.x,b.x,b.x+b.width-r.width)&&integer(r.y,b.y,b.y+b.height-r.height);

function source(frame,region,sharp){
  const {data,width,height}=frame;
  if(!integer(width,1,32768)||!integer(height,1,32768)||width*height>33554432||
    !Buffer.isBuffer(data)||data.length!==width*height*4)throw Error("Invalid RGBA frame");
  if(!inside(region,{x:0,y:0,width,height}))throw Error("Invalid scene region");
  return ({x,y,width:w,height:h})=>sharp(data,{raw:{width,height,channels:4}})
    .extract({left:x,top:y,width:w,height:h});
}

// A monospace character cell is roughly twice as tall as it is wide. Reduce
// both axes together for portrait crops, preserving trailing spaces per row.
export async function asciiScene({frame,region,columns=100,sharp}){
  const crop=source(frame,region,sharp);
  if(!integer(columns,1,240))throw Error("Expected 1 to 240 columns");
  const scale=Math.min(1,columns/region.width,200/region.height);
  const w=Math.max(1,Math.round(region.width*scale));
  const h=Math.max(1,Math.round(region.height*scale/2));
  // Compute luma at character resolution to avoid a full-frame colour conversion.
  const pixels=await crop(region).flatten({background:"#000"})
    .resize(w,h,{fit:"fill",kernel:"linear"}).raw().toBuffer();
  const ramp=" .:-=+*#%@",rows=[];
  for(let y=0;y<h;y++){
    let row="";
    for(let i=3*y*w;i<3*(y+1)*w;i+=3){
      const luma=0.2126*pixels[i]+0.7152*pixels[i+1]+0.0722*pixels[i+2];
      row+=ramp[Math.round(luma*(ramp.length-1)/255)];
    }
    rows.push(row);
  }
  return rows.join("\n");
}

// Use a bounded edge map. Mask recognized objects before measuring contrast
// so their outlines don't reappear as candidates. Colour-only edges count.
async function unexplained(crop,region,objects){
  const scale=Math.min(1,768/region.width,512/region.height);
  const w=Math.max(1,Math.round(region.width*scale)),h=Math.max(1,Math.round(region.height*scale));
  const rgb=await crop(region).flatten({background:"#000"})
    .resize(w,h,{fit:"fill",kernel:"linear"}).raw().toBuffer();
  const mask=new Uint8Array(w*h),sx=w/region.width,sy=h/region.height;
  for(const r of objects){
    const x=(r.x-region.x)*sx,y=(r.y-region.y)*sy;
    const left=Math.max(0,Math.floor(x)-2),right=Math.min(w,Math.ceil(x+r.width*sx)+2);
    const bottom=Math.min(h,Math.ceil(y+r.height*sy)+2);
    for(let j=Math.max(0,Math.floor(y)-2);j<bottom;j++)mask.fill(1,j*w+left,j*w+right);
  }
  const edge=(i,j)=>!mask[j]&&Math.max(Math.abs(rgb[3*i]-rgb[3*j]),
    Math.abs(rgb[3*i+1]-rgb[3*j+1]),Math.abs(rgb[3*i+2]-rgb[3*j+2]))>=48;
  const tile=8,cols=Math.ceil(w/tile),rows=Math.ceil(h/tile);
  const scores=new Uint16Array(cols*rows);
  for(let y=0,i=0;y<h;y++)for(let x=0;x<w;x++,i++){
    if(mask[i])continue;
    const k=Math.floor(y/tile)*cols+Math.floor(x/tile);
    if(x&&edge(i,i-1))scores[k]++;
    if(y&&edge(i,i-w))scores[k]++;
  }

  // Group adjacent tiles before ranking. Avoid filling a reply with pieces
  // of a single textured background or a long horizontal separator.
  const boxes=[];
  for(let k=0;k<scores.length;k++){
    if(!scores[k])continue;
    const queue=[k];
    let left=cols,top=rows,right=0,bottom=0,score=scores[k],peak=k,best=scores[k];
    scores[k]=0;
    for(const i of queue){
      const x=i%cols,y=Math.floor(i/cols);
      left=Math.min(left,x);top=Math.min(top,y);
      right=Math.max(right,x+1);bottom=Math.max(bottom,y+1);
      for(let j=Math.max(y-1,0);j<=Math.min(y+1,rows-1);j++){
        for(let l=Math.max(x-1,0);l<=Math.min(x+1,cols-1);l++){
          const next=j*cols+l;
          if(!scores[next])continue;
          if(scores[next]>best){peak=next;best=scores[next]}
          score+=scores[next];
          scores[next]=0;
          queue.push(next);
        }
      }
    }
    if(score<6)continue;
    const width=Math.ceil((right-left)*tile/sx),height=Math.ceil((bottom-top)*tile/sy);
    if(width>MAX_WIDTH||height>MAX_HEIGHT){
      if(objects.length||Math.max(width/height,height/width)>10)continue;
      // With no OCR anchors, show one detail of an oversized component.
      boxes.push({x:region.x+(peak%cols+0.5)*tile/sx-MAX_WIDTH/2,
        y:region.y+(Math.floor(peak/cols)+0.5)*tile/sy-MAX_HEIGHT/2,
        width:MAX_WIDTH,height:MAX_HEIGHT,score:best});
    }else if(Math.max(width/height,height/width)<=10){
      boxes.push({x:region.x+left*tile/sx,y:region.y+top*tile/sy,width,height,score});
    }
  }
  return boxes.sort((a,b)=>b.score-a.score);
}

function detail(box,region,reason){
  const pad=Math.min(24,Math.max(8,Math.ceil(box.height/2)));
  const width=Math.min(MAX_WIDTH,region.width,box.width+2*pad);
  const height=Math.min(MAX_HEIGHT,region.height,box.height+2*pad);
  const x=Math.max(region.x,Math.min(region.x+region.width-width,Math.round(box.x+(box.width-width)/2)));
  const y=Math.max(region.y,Math.min(region.y+region.height-height,Math.round(box.y+(box.height-height)/2)));
  const r={x,y,width,height,reason};
  if(typeof box.id==="string"&&/^[a-z][a-z0-9._-]{0,39}$/.test(box.id))r.id=box.id;
  return r;
}

function overlaps(a,b){
  const w=Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x));
  const h=Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y));
  return w*h>=Math.min(a.width*a.height,b.width*b.height)*0.6;
}

function signature(frame,r){
  const hash=createHash("sha256").update(JSON.stringify(r));
  for(let y=r.y;y<r.y+r.height;y++){
    const start=(y*frame.width+r.x)*4;
    hash.update(frame.data.subarray(start,start+4*r.width));
  }
  return hash.digest("hex").slice(0,24);
}

export async function reviewScene({frame,region,objects,sharp,limit=MAX_CLIPS,previous=[]}){
  const crop=source(frame,region,sharp);
  if(!integer(limit,0,MAX_CLIPS))throw Error("Invalid scene review limit");
  if(!Array.isArray(objects)||objects.length>256||objects.some(o=>!inside(o,region)))
    throw Error("Invalid scene objects");
  if(!Array.isArray(previous)||previous.length>MAX_CLIPS||
    previous.some(s=>typeof s!=="string"||!/^[a-f0-9]{24}$/.test(s)))throw Error("Invalid review signatures");
  const selected=[],regions=[],images=[],signatures=[];
  function add(box,reason){
    const r=detail(box,region,reason);
    if(!selected.some(old=>overlaps(r,old)))selected.push(r);
  }
  for(const o of objects){
    if(selected.length>=limit)break;
    // Repeated plain text or units in a table don't need visual disambiguation.
    if(o.ambiguous&&["button","tab","field"].includes(o.kind))add(o,"ambiguous");
    else if(o.kind==="unknown"||!o.label)add(o,"unknown");
    // A zero divisor or a replacement glyph can be a misread symbol. Let
    // vision inspect the original pixels instead of guessing a correction.
    else if(/\d\s*\/\s*0+(?![\d.,])|\uFFFD/u.test(o.label+" "+(o.value??"")))add(o,"uncertain");
  }
  if(selected.length<limit){
    for(const box of await unexplained(crop,region,objects)){
      add(box,"unmapped");
      if(selected.length>=limit)break;
    }
  }
  // Apply the cap before suppressing unchanged crops. A repeated observation
  // cannot rotate through further candidates on an otherwise static screen.
  for(const r of selected){
    const sig=signature(frame,r);
    signatures.push(sig);
    if(previous.includes(sig))continue;
    const image=await crop(r).png().toBuffer();
    if(image.length>320*1024)throw Error("Scene clip exceeds byte budget");
    regions.push(r);
    images.push(image);
  }
  return {regions,images,signatures};
}
