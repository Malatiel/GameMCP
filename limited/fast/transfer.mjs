async function decode(png,sharp) {
  if(!(png instanceof Uint8Array)||!png.length)throw Error("Missing image");
  const {data,info}=await sharp(png,{limitInputPixels:8388608}).flatten({background:"black"})
    .toColourspace("srgb").raw().toBuffer({resolveWithObject:true});
  if(info.channels!==3)throw Error("Expected RGB pixels");
  return {data,width:info.width,height:info.height};
}

const sameSize=(a,b)=>a.width===b.width&&a.height===b.height;
const delta=(a,b,i)=>Math.max(Math.abs(a[i]-b[i]),Math.abs(a[i+1]-b[i+1]),Math.abs(a[i+2]-b[i+2]));

function cellDifference({data:a},{data:b}) {
  let changed=0,total=0;
  for(let i=0;i<a.length;i+=3) {
    const d=delta(a,b,i);
    if(d>=16)changed++;
    total+=d;
  }
  return {fraction:3*changed/a.length,mean:3*total/a.length};
}

const looksOccupied=diff=>diff.fraction>=0.1;

async function comparePair(first,second,sharp,accept) {
  try {
    const [a,b]=await Promise.all([decode(first,sharp),decode(second,sharp)]);
    return sameSize(a,b)&&accept(cellDifference(a,b));
  } catch {
    return false;
  }
}

export async function occupied({source,empty},{sharp}) {
  return comparePair(source,empty,sharp,looksOccupied);
}

export async function stable({before,after},{sharp}) {
  return comparePair(before,after,sharp,diff=>diff.fraction<=0.003);
}

function gridDifference({data:a,width,height},{data:b}) {
  // A single digit can change in a large grid. Look for nearby pixels,
  // independent of tile boundaries, while still rejecting panel transitions.
  let changed=0,cluster=false;
  for(let i=0;i<a.length;i+=3) {
    const d=delta(a,b,i);
    if(d<16)continue;
    if(++changed>0.5*width*height)return "destination_transition";
    if(cluster||d<40)continue;
    const x=(i/3)%width,y=Math.floor(i/3/width);
    let nearby=0;
    for(let v=Math.max(0,y-3);v<=Math.min(height-1,y+3)&&nearby<4;v++)
      for(let u=Math.max(0,x-3);u<=Math.min(width-1,x+3);u++)
        if(delta(a,b,3*(v*width+u))>=40)nearby++;
    cluster=nearby>=4;
  }
  return cluster?null:"destination_unconfirmed";
}

export async function transferEvidence({sourceBefore,sourceAfter,destinationBefore,destinationAfter,empty,diagnostics=false},{sharp}) {
  const result={ok:false,sourceChanged:false,sourceEmpty:false,destinationChanged:false};
  let images;
  try {
    images=await Promise.all([sourceBefore,sourceAfter,destinationBefore,destinationAfter,empty]
      .map(png=>decode(png,sharp)));
  } catch {
    return {...result,reason:"invalid_image"};
  }
  const [before,after,gridBefore,gridAfter,reference]=images;
  if(!sameSize(before,after)||!sameSize(before,reference))return {...result,reason:"source_size_mismatch"};
  if(!sameSize(gridBefore,gridAfter))return {...result,reason:"destination_size_mismatch"};
  const remaining=cellDifference(after,reference);
  const gridError=gridDifference(gridBefore,gridAfter);
  result.sourceChanged=cellDifference(before,after).fraction>=0.1;
  result.sourceEmpty=remaining.fraction<=0.02&&remaining.mean<=7;
  result.destinationChanged=!gridError;
  // Keep the unrounded values for decisions. Only the polling caller needs
  // residuals and must see a panel transition even during source animation.
  if(diagnostics){
    result.diagnostics={diffPpm:Math.round(remaining.fraction*1e6),meanMilli:Math.round(remaining.mean*1000)};
    if(gridError==="destination_transition")return {...result,reason:gridError};
  }
  if(!looksOccupied(cellDifference(before,reference)))return {...result,reason:"source_not_occupied"};
  if(!result.sourceChanged)return {...result,reason:"source_unchanged"};
  if(!result.sourceEmpty)return {...result,reason:"source_not_empty"};
  if(gridError)return {...result,reason:gridError};
  return {...result,ok:true};
}
