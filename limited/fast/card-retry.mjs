import {readCards} from "./cards.mjs";

// Coordinates are local to the calibrated listings strip in observe.mjs.
// In particular, never accept an entire unresolved page as one preview.
async function clip(png,{top,bottom},sharp,width) {
  const height=bottom-top;
  if(!Number.isInteger(top)||!Number.isInteger(bottom)||top<0||bottom>1290||height<100||height>800)
    throw new RangeError("Invalid listing bounds");
  const frame=sharp(png);
  const meta=await frame.metadata();
  if(meta.width!==1160||meta.height!==1290||meta.format!=="png")
    throw new RangeError("Expected the original market strip");
  return frame.extract({left:0,top,width,height}).png().toBuffer();
}

export async function cardPreview(png,item,{sharp}) {
  return clip(png,item,sharp,805);
}

// Re-segment only this card at native and enhanced scales. Keep the price
// column for local OCR only. Do not mix fields from different observations.
export async function retryCard(png,item,{sharp,ocr,check,contrast=false}) {
  check?.();
  const crop=await clip(png,item,sharp,1160);
  const input=contrast?await sharp(crop).greyscale().linear(1.25,-20).png().toBuffer():crop;
  check?.();
  const cards=await readCards(input,{sharp,ocr},{extended:true});
  check?.();
  const [fresh]=cards;
  if(cards.length!==1||fresh.id!==item.id||item.sellerKey&&fresh.sellerKey!==item.sellerKey)
    return null;
  for(const key of ["ex","chaos","alch","gold"]){
    if((fresh[key]??0)!==(item[key]??0)&&!fresh.issues.includes(key))fresh.issues.push(key);
  }
  return {...fresh,top:item.top,bottom:item.bottom};
}
