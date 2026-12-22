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
