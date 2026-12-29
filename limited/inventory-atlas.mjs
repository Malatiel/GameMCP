// One ephemeral, numbered image for review. Only the server's own bounded
// header crops may enter the sheet. No OCR string is rendered as markup.
const bytes=2*1024*1024;
const digits=[
  [7,5,5,5,7],[2,6,2,2,7],[7,1,7,4,7],[7,1,7,1,7],[5,5,7,1,1],
  [7,4,7,1,7],[7,4,7,5,7],[7,1,1,2,2],[7,5,7,5,7],[7,5,7,1,7]
];
const unread=new Set(["no_card","unconfirmed","no_text","uncertain"]);
const labelWidth=44;

// Draw a fixed-size decimal index without a font installation or SVG renderer.
function label(data,width,x,y,id){
  const text=String(id);
  let left=x+Math.floor((labelWidth-12*text.length+3)/2);
  for(const digit of text){
    const rows=digits[digit];
    for(let i=0;i<5;i++)for(let j=0;j<3;j++)if(rows[i]&(4>>j)){
      for(let k=0;k<3;k++){
        const offset=3*((y+i*3+k)*width+left+j*3);
        data.fill(255,offset,offset+9);
      }
    }
    left+=12;
  }
}

// Inspect the dimensions of our own PNGs without one extra decode per tile.
function tile(input){
  if(!Buffer.isBuffer(input)||input.length<33||input.length>128*1024||
      input.readUInt32BE(0)!==0x89504e47||input.readUInt32BE(12)!==0x49484452)return;
  const width=input.readUInt32BE(16),height=input.readUInt32BE(20);
  if(width>0&&width<=400&&height>0&&height<=72)return {input,width,height};
}

async function sheet(tiles,io){
  const w=Math.max(...tiles.map(t=>t.width))+labelWidth+4,h=Math.max(22,...tiles.map(t=>t.height))+4;
  const columns=Math.min(4,Math.max(1,Math.round(Math.sqrt(tiles.length*h*1.35/w))));
  const width=columns*w,height=Math.ceil(tiles.length/columns)*h;
  // Up to 66 positions, including padding on the final row.
  const raw={width,height,channels:3},pixels=Buffer.alloc(width*height*3,20);
  const layers=tiles.map((t,i)=>{
    const x=i%columns*w,y=Math.floor(i/columns)*h;
    label(pixels,width,x,y+Math.floor((h-15)/2),t.id);
    return {input:t.input,left:x+labelWidth,top:y+Math.floor((h-t.height)/2)};
  });
  io.check?.();
  let png=await io.sharp(pixels,{raw}).composite(layers).removeAlpha().png({compressionLevel:3}).toBuffer();
  io.check?.();
  // Retain every entry even with incompressible or high-detail textures.
  if(png.length>bytes){
    png=await io.sharp(png).resize(Math.floor(width/2)).removeAlpha().png().toBuffer();
    io.check?.();
  }
  if(png.length>bytes)throw Error("Inventory review image too large");
  return png;
}

export async function reviewAtlas({ids,crops,readings=[],omit=[],ambiguous=[]},io={}){
  const excluded=new Set(omit),geometry=new Set(ambiguous);
  const byId=new Map();
  for(const r of readings){
    if(r.state==="protected")excluded.add(r.id);
    byId.set(r.id,r);
  }
  const atlas=[],tiles=[];
  for(const id of new Set(ids)){
    if(atlas.length===64)break;
    if(!Number.isInteger(id)||id<1||id>256||excluded.has(id))continue;
    const r=byId.get(id),uncertain=geometry.has(id)||r?.ambiguousHighlight;
    const reason=!r?"missing":r.state==="unread"?(unread.has(r.issue)?r.issue:"unread"):
      uncertain?"geometry":r.state==="matched"?"unrouted":"review";
    const entry={id,reason};
    if(uncertain&&reason!=="geometry")entry.ambiguous=true;
    if(r?.state==="review"||r?.state==="matched"){
      const title=typeof r.title==="string"?r.title.replace(/[\p{C}\s]+/gu," ").trim():"";
      if(title)entry.title=Array.from(title).slice(0,64).join("");
    }
    const crop=r&&io.sharp&&tile(crops?.get(id));
    if(crop)entry.tile=tiles.push({...crop,id});
    atlas.push(entry);
  }
  return tiles.length?{atlas,images:[await sheet(tiles,io)]}:{atlas};
}
