import {createHash,randomBytes} from "node:crypto";

// Exact RGBA digest shared by scenes, HUD probes and read-only view sets.
export function pixels(frame,r,mask){
  const h=createHash("sha256");
  if(!mask&&!r.x&&r.width===frame.width){
    h.update(frame.data.subarray(4*frame.width*r.y,4*frame.width*(r.y+r.height)));
  }else for(let y=r.y;y<r.y+r.height;y++){
    const offset=4*(y*frame.width+r.x);
    if(mask&&y>=mask.y&&y<mask.y+mask.height){
      h.update(frame.data.subarray(offset,offset+4*Math.max(0,mask.x-r.x)));
      h.update(frame.data.subarray(offset+4*Math.min(r.width,mask.x+mask.width-r.x),offset+4*r.width));
    }else h.update(frame.data.subarray(offset,offset+4*r.width));
  }
  return h.digest("hex");
}

// One bounded, connection-local baseline. No RGBA, PNG, text or input evidence
// survives the request. A stale cursor or a different layout forces a full set.
export function viewSeries(){
  let base;
  async function read(frame,target,{regions,since,previewWidth,onlyChanges},encode,check){
    check();
    const {width,height,data}=frame;
    if(!Buffer.isBuffer(data)||data.length!==width*height*4)throw Error("Invalid RGBA frame");
    if(regions.some(r=>r.x+r.width>width||r.y+r.height>height))throw Error("Crop exceeds window");
    if(regions.reduce((n,r)=>n+r.width*r.height,0)>8388608)throw Error("Combined crop area exceeds budget");
    // Busy panels can opt out of hashing and still share the same capture.
    const track=onlyChanges||since!==undefined;
    const key=track&&JSON.stringify([String(target.hwnd),target.pid,target.started,target.rect,width,height,
      regions.map(r=>[r.x,r.y,r.width,r.height]),previewWidth]);
    const previous=track&&base&&base.cursor===since&&base.key===key&&performance.now()-base.at<60000?base:null;
    const hashes=track?regions.map(r=>pixels(frame,r)):null;
    const changed=[],images=[];
    let bytes=0;
    // Sequential encoding keeps peak libvips allocations bounded.
    for(const [index,r] of regions.entries()){
      if(previous&&previous.hashes[index]===hashes[index])continue;
      check();
      const png=await encode(frame,r,previewWidth);
      check();
      bytes+=png.length;
      if(bytes>7*1024*1024)throw Error("Combined PNG exceeds the transport budget. Use smaller crops or previewWidth.");
      changed.push(index);
      images.push(png);
    }
    check();
    if(!track)return {changed,images};
    const cursor=randomBytes(12).toString("hex");
    base={key,cursor,at:performance.now(),hashes};
    return {cursor,changed,images};
  }
  return {read,reset:()=>{base=undefined}};
}

// Keep the window in raw RGBA until the requested crop is at display size.
export async function preview(frame,rect,previewWidth,sharp){
  const {width,height,data}=frame;
  if(!Buffer.isBuffer(data)||data.length!==width*height*4)throw Error("Invalid RGBA frame");
  if(rect.x+rect.width>width||rect.y+rect.height>height)throw Error("Crop exceeds window");
  return sharp(data,{raw:{width,height,channels:4}})
    .extract({left:rect.x,top:rect.y,width:rect.width,height:rect.height})
    .resize(previewWidth,1400,{fit:"inside",withoutEnlargement:true})
    .png().toBuffer({resolveWithObject:true});
}
