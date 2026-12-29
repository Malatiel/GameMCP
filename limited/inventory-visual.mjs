// Lossy retrieval only. These descriptors intentionally ignore counters and
// cannot establish identity, occupancy, geometry or permission to move.
const side=12,bits=192,terms=48,channels=3;
// Omit the corner quarters where overlays commonly change between stacks.
const cells=side*side-4*3*3,features=cells*channels;
// Provisional cutoffs. The wider veto band includes near neighbours that
// would not independently qualify as a match.
const matchBits=20,conflictBits=36;
// A fixed sparse projection, scoped to version v1. Only signs survive.
const pairs=new Uint16Array(bits*terms);
let seed=0x9e3779b9;
for(let i=0;i<pairs.length;i++){
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  pairs[i]=Math.floor(seed*features/4294967296);
}

function edge(values,a,b){
  return b>=0&&(Math.abs(values[a]-values[b])>=24||
    Math.abs(values[a+1]-values[b+1])>=24||Math.abs(values[a+2]-values[b+2])>=24);
}

export function visualKey(frame,region){
  const {data,width:w,height:h}=frame??{},{x,y,width,height}=region??{};
  if(![w,h,x,y,width,height].every(Number.isSafeInteger)||w<1||h<1||w*h>33554432||
     !Buffer.isBuffer(data)||data.length!==4*w*h||x<0||y<0||x+width>w||y+height>h||
     width<side||height<side||width>256||height>256)return;
  const values=new Float64Array(features),mean=new Float64Array(channels);
  const above=new Int16Array(side).fill(-1);
  let j=0,edges=0;
  for(let row=0;row<side;row++)for(let col=0;col<side;col++){
    if((row<3||row>=9)&&(col<3||col>=9))continue;
    const left=x+Math.round(col*width/side),right=x+Math.round((col+1)*width/side);
    const top=y+Math.round(row*height/side),bottom=y+Math.round((row+1)*height/side);
    let r=0,g=0,b=0;
    for(let v=top;v<bottom;v++){
      let p=4*(w*v+left);
      for(let u=left;u<right;u++,p+=4){
        const alpha=data[p+3];
        r+=data[p]*alpha;g+=data[p+1]*alpha;b+=data[p+2]*alpha;
      }
    }
    const area=255*(bottom-top)*(right-left);
    mean[0]+=values[j++]=(r+2*g+b)/(4*area);
    mean[1]+=values[j++]=(r-b)/(2*area);
    mean[2]+=values[j++]=(2*g-r-b)/(3*area);
    const here=j-channels;
    if(edge(values,here,above[col]))edges++;
    const start=row<3||row>=9?3:0;
    if(col>start&&edge(values,here,here-channels))edges++;
    above[col]=here;
  }
  if(edges<6)return; // A smooth gradient is not an icon.
  // Subtract uniform colour shifts. Clip strong highlights and reject
  // cells where the entire signal could come from a few bright pixels.
  let detail=0;
  for(let i=0;i<features;i+=channels){
    let peak=0;
    for(let c=0;c<channels;c++){
      const v=values[i+c]-mean[c]/cells;
      values[i+c]=Math.max(-64,Math.min(64,v));
      peak=Math.max(peak,Math.abs(v));
    }
    if(peak>=14)detail++;
  }
  if(detail<8)return;
  const out=Buffer.alloc(bits/8);
  for(let i=0,n=0;i<bits;i++){
    let dot=0;
    for(let k=0;k<terms;k+=2,n+=2)dot+=values[pairs[n]]-values[pairs[n+1]];
    if(dot>0)out[i>>3]|=1<<(i&7);
  }
  return "v1-"+out.toString("base64url");
}

function decode(key){
  if(typeof key!=="string"||key.length!==35||!/^v1-[A-Za-z0-9_-]{32}$/.test(key))return;
  const data=Buffer.from(key.slice(3),"base64url");
  if(data.some(byte=>byte!==0)&&data.some(byte=>byte!==255))return data;
}

// Require strong agreement and veto competing categories even in a wider
// neighbourhood. Repeated examples must never outvote an ambiguous match.
export function visualHint(key,samples){
  const query=decode(key);
  if(!query||!Array.isArray(samples)||samples.length>256)return;
  let hint,best=Infinity;
  for(const sample of samples){
    if(sample?.visual===undefined)continue; // Exact-only or legacy lesson.
    const other=decode(sample.visual),category=sample.category;
    if(!other||typeof category!=="string"||!/^[a-z][a-z0-9._-]{0,39}$/.test(category)||
      category==="constructor"||category==="prototype")return;
    let distance=0;
    for(let i=0;i<query.length&&distance<=conflictBits;i++){
      for(let xor=query[i]^other[i];xor;xor&=xor-1)distance++;
    }
    if(distance>conflictBits)continue;
    if(hint&&hint!==category)return;
    hint=category;
    best=Math.min(best,distance);
  }
  if(best<=matchBits)return hint;
}
