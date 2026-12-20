// A 256-bit perceptual signature, not a crop, an OCR result or an input target.
// The sampling grid and projection are part of the persisted profile format.
const side=16, cells=side*side, samples=16, terms=64;
const indices=new Uint16Array(256*terms);
// Fixed sparse projection of the 16x16x4 descriptor. Sampling pairs of
// features keeps the cost bounded even for dozens of overlapping regions.
let seed=0x9e3779b9;
for(let i=0;i<indices.length;i++) {
  seed=(Math.imul(seed,1664525)+1013904223)>>>0;
  indices[i]=seed>>>22;
}

function project(values,sums) {
  let energy=0;
  for(let i=0;i<values.length;i++) {
    // Clip large contrasts so a bright border does not dominate the content.
    const v=Math.max(-48,Math.min(48,values[i]-sums[i%4]/cells));
    values[i]=v;
    energy+=v*v;
  }
  if(energy<cells*16)return "";
  const out=Buffer.alloc(32);
  for(let bit=0,i=0;bit<256;bit++) {
    let dot=0;
    for(let k=0;k<terms;k+=2,i+=2)dot+=values[indices[i]]-values[indices[i+1]];
    if(dot>0)out[bit>>>3]|=1<<(bit&7);
  }
  return out.toString("hex");
}

function print(data,w,h,box) {
  const {x,y,width,height}=box??{};
  if(![x,y,width,height].every(Number.isSafeInteger) ||
     x<0 || y<0 || width<4 || height<4 || x+width>w || y+height>h)return "";
  const values=new Float64Array(cells*4),sums=new Float64Array(4);
  const stride=side*samples, xs=new Uint32Array(stride), ys=new Uint32Array(stride);
  // Integrate over normalised cells with the same sample budget at any scale.
  for(let i=0;i<stride;i++) {
    xs[i]=3*(x+Math.floor((i+0.5)*width/stride));
    ys[i]=3*w*(y+Math.floor((i+0.5)*height/stride));
  }
  const count=samples*samples;
  let j=0;
  for(let row=0;row<stride;row+=samples)for(let col=0;col<stride;col+=samples) {
    let r=0,g=0,b=0,q=0;
    for(let v=row;v<row+samples;v++)for(let u=col;u<col+samples;u++) {
      const p=ys[v]+xs[u];
      const red=data[p],green=data[p+1],blue=data[p+2];
      r+=red;g+=green;b+=blue;
      const luma=red+2*green+blue;
      q+=luma*luma;
    }
    // Luminance, two colour-opponent channels and local contrast.
    // Contrast retains small text and edges in otherwise flat panels.
    const mean=(r+2*g+b)/(4*count);
    sums[0]+=values[j++]=mean;
    sums[1]+=values[j++]=(r-b)*0.55/count;
    sums[2]+=values[j++]=(2*g-r-b)*0.4/count;
    sums[3]+=values[j++]=1.6*Math.sqrt(Math.max(0,q/(16*count)-mean*mean));
  }
  return project(values,sums);
}

export async function fingerprints(png,{sharp,boxes=[]}) {
  if(!Array.isArray(boxes)||boxes.length>64)throw Error("Expected up to 64 visual regions");
  const {data,info}=await sharp(png,{limitInputPixels:33554432}).flatten({background:"black"})
    .toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  const {width,height,channels}=info;
  if(channels!==3)throw Error("Expected RGB pixels");
  const describe=box=>print(data,width,height,box);
  return {scene:describe({x:0,y:0,width,height}),marks:Array.from(boxes,describe)};
}

export function validPrint(s) {
  return typeof s==="string"&&s.length===64&&/^[0-9a-f]{64}$/.test(s);
}

export function similarity(a,b) {
  if(!validPrint(a)||!validPrint(b))return 0;
  if(a===b)return 1;
  const x=Buffer.from(a,"hex"),y=Buffer.from(b,"hex");
  let distance=0;
  for(let i=0;i<x.length;i++) {
    for(let d=x[i]^y[i];d;d&=d-1)distance++;
  }
  return 1-distance/256;
}
