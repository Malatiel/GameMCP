// One parked-cursor frame, one-based cells, no input or persisted pixels.
import {createHash} from "node:crypto";

const pixel=n=>Number.isInteger(n)&&n>=0&&n<=32767;
const index=(n,count)=>Number.isInteger(n)&&n>=1&&n<=count;

function layout(grid){
  const {x,y,columns,rows,pitch}=grid??{};
  if(!pixel(x)||!pixel(y)||!index(columns,1024)||!index(rows,1024)||columns*rows>1024||
      !Number.isFinite(pitch)||pitch<12||pitch>256||columns*rows*pitch*pitch>8388608)
    throw Error("Invalid inventory grid");
  return Math.max(12,2*Math.floor(pitch*.35));
}

// Round absolute centres, never the pitch. Every transfer crop has the same
// even side length, including the empty cell used as its reference.
function square({x,y,pitch},col,row,side){
  return {x:x+Math.round((col-.5)*pitch)-side/2,y:y+Math.round((row-.5)*pitch)-side/2,
    width:side,height:side};
}

export function cellRegion(grid,col,row){
  const side=layout(grid);
  if(!index(col,grid.columns)||!index(row,grid.rows))throw Error("Cell outside inventory grid");
  return square(grid,col,row,side);
}

function emptyRegion(grid,frame,side){
  const {empty}=grid;
  if(empty===null)return null;
  if(empty&&Object.hasOwn(empty,"col")&&Object.hasOwn(empty,"row")&&Object.keys(empty).length===2)
    return cellRegion(grid,empty.col,empty.row);
  if(!empty||!pixel(empty.x)||!pixel(empty.y)||empty.width!==side||empty.height!==side||
      Object.keys(empty).length!==4||empty.x+side>frame.width||empty.y+side>frame.height)
    throw Error("Invalid empty reference");
  return empty;
}

function digest({data,width},r){
  const h=createHash("sha256");
  for(let y=r.y;y<r.y+r.height;y++){
    const start=4*(y*width+r.x);
    h.update(data.subarray(start,start+4*r.width));
  }
  return h.digest("hex").slice(0,24);
}

// Match the preflight in fast/transfer.mjs. A tenth of the interior must
// differ by at least 16 levels in a visible channel over a black background.
function occupied({data,width},r,empty){
  const required=Math.ceil(r.width*r.height/10);
  let count=0;
  for(let y=0;y<r.height;y++){
    let a=4*((r.y+y)*width+r.x),b=4*((empty.y+y)*width+empty.x);
    for(let x=0;x<r.width;x++,a+=4,b+=4){
      const aa=data[a+3],ba=data[b+3];
      if(Math.abs(data[a]*aa-data[b]*ba)>=16*255||
          Math.abs(data[a+1]*aa-data[b+1]*ba)>=16*255||
          Math.abs(data[a+2]*aa-data[b+2]*ba)>=16*255){
        if(++count>=required)return true;
      }
    }
  }
  return false;
}

// A raw RGBA scan needs no PNG encoder. A centre match is only a category
// hint. Recheck the larger hash, including corner counters, before use.
export async function scanGrid(frame,grid,sharp){
  const {data,width,height}=frame??{};
  const side=layout(grid),{x,y,pitch,columns,rows}=grid;
  if(!pixel(width)||!pixel(height)||width*height>33554432||!Buffer.isBuffer(data)||
      data.length!==width*height*4||x+Math.round(columns*pitch)>width||y+Math.round(rows*pitch)>height)
    throw Error("Invalid inventory frame or grid bounds");
  const empty=emptyRegion(grid,frame,side);
  // Neighbours can illuminate a few percent of the common border. Retain
  // the corner counters while excluding that shared strip on each side.
  const full=Math.max(side,2*Math.floor(pitch*.46)),core=2*Math.floor(pitch*.2);
  const cells=[];
  for(let row=1;row<=rows;row++)for(let col=1;col<=columns;col++){
    const region=square(grid,col,row,side);
    cells.push({col,row,region,occupied:!empty||occupied(frame,region,empty),
      hash:digest(frame,square(grid,col,row,full)),icon:digest(frame,square(grid,col,row,core))});
  }
  return cells;
}
