// Read one already located tooltip. Keep the original grayscale pixels for
// checking ambiguous numeric suffixes independently of Windows' language model.
function luminance(frame,box){
  const {width:w,height:h,x,y}=box,src=frame.data;
  const gray=Buffer.allocUnsafe(w*h),head=Math.min(96,Math.floor(h/5));
  const chroma=Buffer.allocUnsafe(w*head);
  let overlay=0,bands=0,color=0,bright=0;
  for(let j=0;j<h;j++){
    let first=w,last=0,neutral=0,colored=0,muted=0;
    for(let i=0,k=((y+j)*frame.width+x)*4;i<w;i++,k+=4){
      const r=src[k],g=src[k+1],b=src[k+2];
      gray[j*w+i]=.3*r+.6*g+.1*b;
      if(gray[j*w+i]>=180)bright++;
      if(j>=head)continue;
      const high=Math.max(r,g,b),delta=high-Math.min(r,g,b);
      chroma[j*w+i]=Math.min(255,1.6*delta);
      if(high>190&&delta<18){first=Math.min(first,i);last=i;neutral++}
      if(high>190&&delta>125&&i>w*.15&&i<w*.85)colored++;
      else if(high>150&&delta>64&&i>w*.1&&i<w*.9)muted++;
    }
    // A wide neutral overlay crossing a colored heading can be suppressed
    // using saturation. Occluded letters still need visual review.
    if(j<head&&neutral>w*.03&&last-first>w*.3&&(first<w*.1||last>w*.9)){
      overlay=j+1;bands++;color+=colored;
      // Weaker chroma is enough only when the neutral line crosses
      // both margins. A white label beside a colored icon is common.
      if(first<w*.1&&last>w*.9)color+=muted;
    }
  }
  if(bands>=4&&color>w*.1)chroma.copy(gray,0,0,w*overlay);
  else overlay=0;
  // Keep dim glyphs and avoid clipping their thin strokes on low-contrast
  // panels. A few isolated bright accents should not set the threshold.
  return {gray,overlay,offset:bright<gray.length*.005?120:160};
}

// Count 8-connected ink components in a single tightly bounded numeric word.
// A percent sign has a descending slash flanked by two smaller marks. "96"
// itself, or a genuine ratio with full-height digits, lacks this geometry.
function percentPrefix(gray,stride,b,brackets){
  const {x,y,width:w,height:h}=b;
  if(w>320||h>96||h<8)return;
  const ink=new Uint8Array(w*h);
  let min=255,max=0;
  for(let j=0;j<h;j++)for(let i=0;i<w;i++){
    const v=gray[(y+j)*stride+x+i];
    min=Math.min(min,v);max=Math.max(max,v);ink[j*w+i]=v;
  }
  if(max-min<48)return;
  const threshold=min+.55*(max-min),parts=[];
  for(let start=0;start<ink.length;start++){
    if(ink[start]<threshold)continue;
    ink[start]=0;
    const stack=[start];
    let left=w,right=0,top=h,bottom=0,upper=0,lower=0,count=0;
    while(stack.length){
      const n=stack.pop(),i=n%w,j=Math.floor(n/w);
      left=Math.min(i,left);right=Math.max(i,right);count++;
      if(j<top){top=j;upper=i}
      if(j>=bottom){bottom=j;lower=i}
      for(let dy=-1;dy<=1;dy++)for(let dx=-1;dx<=1;dx++){
        const k=n+dy*w+dx;
        if(i+dx>=0&&i+dx<w&&ink[k]>=threshold){ink[k]=0;stack.push(k)}
      }
    }
    if(count>=3)parts.push({left,top,w:right-left+1,h:bottom-top+1,slope:upper-lower});
  }
  parts.sort((a,b)=>a.left-b.left);
  const p=parts.length-3-brackets;
  if(p<=brackets)return;
  const [a,s,bottom]=parts.slice(p),d=s.h;
  if(d<8||d<.52*h||s.w<.26*d||s.w>1.1*d||s.slope<=s.w*.35)return;
  if([a,bottom].some(c=>c.w<.17*d||c.w>.69*d||c.h<.18*d||c.h>.63*d))return;
  if(a.left+a.w<s.left-.05*d||bottom.left>s.left+s.w+.05*d||
     a.left+a.w/2>s.left+.45*s.w||bottom.left+bottom.w/2<s.left+.55*s.w||
     a.top+a.h>s.top+.67*d||bottom.top<s.top+.33*d)return;
  return p-brackets;
}

function verify(word,gray,stride){
  const {text}=word;
  const m=/^(\(?)([+−-]?\d+)(96|\/[06])(\)?)$/u.exec(text);
  if(!m||m[1].length!==m[4].length)return;
  const n=percentPrefix(gray,stride,word,m[1].length);
  // Windows can emit either "75/0" or "750/0" for the same pixels.
  let prefix=m[2];
  if(m[3].startsWith("/")&&n===prefix.length-1&&/[09]$/.test(prefix))prefix=prefix.slice(0,-1);
  if(n!==prefix.length||!/\d/.test(prefix)){word.uncertain=true;return}
  word.text=m[1]+prefix+"%"+m[4];
  word.corrected=true;
}

export async function readTooltip({frame,box,sharp,ocr,language,check}){
  const {x,y,width:w,height:h}=box;
  if(![x,y,w,h,frame.width,frame.height].every(Number.isSafeInteger)||
     x<0||y<0||w<1||h<1||x+w>frame.width||y+h>frame.height||
     !Buffer.isBuffer(frame.data)||frame.data.length!==frame.width*frame.height*4)
    throw Error("Invalid tooltip region");
  check();
  const {gray,overlay,offset}=luminance(frame,box);
  const scale=Math.min(1.75,3840/Math.max(w,h));
  // Keep the glyph aspect ratio. Even a rounded second target dimension can
  // alter the raster enough for Windows to drop a narrow leading digit.
  const side=Math.max(1,Math.round(Math.max(w,h)*scale));
  const {data:png,info:{width,height}}=await sharp(gray,{raw:{width:w,height:h,channels:1}})
    .resize(w>=h?{width:side}:{height:side}).linear(2,-offset).png().toBuffer({resolveWithObject:true});
  check();
  const words=await ocr(png,language);
  check();
  if(!Array.isArray(words))throw Error("Invalid OCR response");
  const rows=[];
  for(const {text,bbox:b} of words){
    // A dropped word can hide a restriction or a second matching field.
    if(typeof text!=="string"||!b||![b.x,b.y,b.width,b.height].every(Number.isFinite)||
       b.x<0||b.y<0||b.width<=0||b.height<=0||b.x+b.width>width||b.y+b.height>height)
      throw Error("Invalid OCR word");
    const label=text.normalize("NFKC").replace(/[\p{C}\s]+/gu," ").trim();
    const left=Math.max(0,Math.floor(b.x*w/width)),top=Math.max(0,Math.floor(b.y*h/height));
    const right=Math.min(w,Math.ceil((b.x+b.width)*w/width)),bottom=Math.min(h,Math.ceil((b.y+b.height)*h/height));
    if(!label||right<=left||bottom<=top)throw Error("Invalid OCR word");
    const word={text:label,x:left,y:top,width:right-left,height:bottom-top};
    verify(word,gray,w);
    const mid=(top+bottom)/2;
    let row=rows.find(r=>Math.abs(mid-r.mid)<.5*Math.max(r.h,word.height));
    if(!row)rows.push(row={mid,h:word.height,parts:[]});
    row.parts.push(word);
  }
  const lines=[],uncertain=[],lineBoxes=[];
  let corrected=0;
  for(const {parts} of rows.sort((a,b)=>a.mid-b.mid)){
    parts.sort((a,b)=>a.x-b.x);
    const left=parts[0].x,top=Math.min(...parts.map(p=>p.y));
    const right=Math.max(...parts.map(p=>p.x+p.width)),bottom=Math.max(...parts.map(p=>p.y+p.height));
    const line=parts.map(p=>p.text).join(" ").replace(/\s+([%:,.;)])/gu,"$1").replace(/\(\s+/g,"(");
    // Include a completely obscured first line in the visual review band.
    const header=overlay>0&&!lines.length;
    if(header||top<overlay||parts.some(p=>p.uncertain)||
       /\p{L}\d+\p{L}|\p{L}[»«<>]\p{L}/u.test(line))uncertain.push(lines.length);
    corrected+=parts.filter(p=>p.corrected).length;
    lines.push(line);
    lineBoxes.push(header?{x,y,width:w,height:bottom}:
      {x:x+left,y:y+top,width:right-left,height:bottom-top});
  }
  return {lines,uncertain,lineBoxes,corrected};
}
