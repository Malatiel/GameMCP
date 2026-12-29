// A private fallback for reviewed sources without a recorded hover digest.
// Under an unchanged sprite, the RGB shift scales with the visible share
// of the background. Opaque foreground pixels stay fixed.
const aliases=(a,b)=>a.buffer===b.buffer&&a.byteOffset<b.byteOffset+b.length&&b.byteOffset<a.byteOffset+a.length;
const overlaps=(a,b)=>a.x<b.x+b.width&&b.x<a.x+a.width&&a.y<b.y+b.height&&b.y<a.y+a.height;
const maximum=(x,y,z)=>Math.max(Math.abs(x),Math.abs(y),Math.abs(z));
const contrast=(a,i,j)=>maximum(a[i]-a[j],a[i+1]-a[j+1],a[i+2]-a[j+2]);

// Count exact foreground anchors at contrasting edges. Require the tint
// to extend across every slot, even a flat part of a larger item.
function measure(a,b,c,stride,r,stats){
  let samples=0,anchors=0,left=r.width,right=0,top=r.height,bottom=0;
  for(let y=0;y<r.height;y++){
    const start=(r.y+y)*stride+4*r.x;
    for(let x=0,i=start;x<r.width;x++,i+=4){
      if(a[i+3]!==255||b[i+3]!==255||b.readUInt32LE(i)!==c.readUInt32LE(i))return false;
      const dr=b[i]-a[i],dg=b[i+1]-a[i+1],db=b[i+2]-a[i+2],amount=maximum(dr,dg,db);
      if(amount===0&&(x&&contrast(a,i,i-4)>=12||y&&contrast(a,i,i-stride)>=12))anchors++;
      if(amount<7)continue;
      if(amount>96)return false;
      if(amount>stats.peak){
        stats.peak=amount;
        stats.count=stats.red=stats.green=stats.blue=0;
      }
      if(amount===stats.peak){
        stats.count++;
        stats.red+=a[i];
        stats.green+=a[i+1];
        stats.blue+=a[i+2];
      }
      // Weight the background above fractional coverage at the edges.
      stats.r+=dr*amount;
      stats.g+=dg*amount;
      stats.b+=db*amount;
      left=Math.min(left,x);right=Math.max(right,x);top=Math.min(top,y);bottom=Math.max(bottom,y);
      samples++;
    }
  }
  if(anchors>=Math.max(3,Math.min(r.width,r.height)/8))stats.detail=true;
  return samples>=Math.max(6,r.width*r.height/100)&&
    (right-left>=r.width/2||bottom-top>=r.height/2);
}

// A new glyph can have exactly the colour of the tint. Check that the
// tint did not draw or erase an edge in an otherwise flat patch.
function preserved(a,b,i,j){
  const before=contrast(a,i,j),after=contrast(b,i,j);
  return Math.min(before,after)>3||Math.abs(before-after)<=5;
}

function consistent(a,b,stride,r,stats){
  const magnitude=maximum(stats.r,stats.g,stats.b);
  const dr=stats.r/magnitude,dg=stats.g/magnitude,db=stats.b/magnitude;
  const bgR=stats.red/stats.count,bgG=stats.green/stats.count,bgB=stats.blue/stats.count;
  const squared=dr*dr+dg*dg+db*db;
  for(let y=0;y<r.height;y++){
    const start=(r.y+y)*stride+4*r.x;
    for(let x=0,i=start;x<r.width;x++,i+=4){
      const red=b[i]-a[i],green=b[i+1]-a[i+1],blue=b[i+2]-a[i+2];
      // Fit a non-negative multiple of the shared tint. Quantisation can
      // round each channel independently in both frames.
      const t=Math.max(0,(red*dr+green*dg+blue*db)/squared);
      if(maximum(red-t*dr,green-t*dg,blue-t*db)>2.5)return false;
      // Fully shifted pixels should have the same original background.
      // A foreground contribution f can change a channel by at most 255*f.
      // Allow two levels of tint rounding and six levels of background grain.
      const shade=maximum(a[i]-bgR,a[i+1]-bgG,a[i+2]-bgB);
      if((shade-6)*stats.peak>255*(stats.peak-t+2))return false;
      if(x&&!preserved(a,b,i,i-4)||y&&!preserved(a,b,i,i-stride))return false;
    }
  }
  return true;
}

export function sameHighlightedItem(input){
  const {before,first,last,regions}=input??{},{width,height}=before??{};
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||width<1||height<1||
      width*height>33554432||!Array.isArray(regions)||!regions.length||regions.length>256)return false;
  for(const frame of [before,first,last])
    if(frame?.width!==width||frame.height!==height||!Buffer.isBuffer(frame.data)||
       frame.data.length!==4*width*height)return false;
  const a=before.data,b=first.data,c=last.data,stride=4*width;
  if(aliases(a,b)||aliases(a,c)||aliases(b,c))return false;
  const stats={r:0,g:0,b:0,peak:0,detail:false};
  let area=0;
  for(const [index,r] of regions.entries()){
    if(!r||![r.x,r.y,r.width,r.height].every(Number.isSafeInteger)||
       r.x<0||r.y<0||r.width<12||r.height<12||r.x+r.width>width||r.y+r.height>height)return false;
    area+=r.width*r.height;
    if(area>2097152||regions.slice(0,index).some(other=>overlaps(r,other)))return false;
    if(!measure(a,b,c,stride,r,stats))return false;
  }
  if(!stats.detail||!maximum(stats.r,stats.g,stats.b))return false;
  return regions.every(r=>consistent(a,b,stride,r,stats));
}
