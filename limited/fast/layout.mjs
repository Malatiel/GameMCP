// Single-frame hints only. OCR labels are untrusted data, never input commands.
const action=/^(?:найти|открыть|закрыть|отмена|принять|применить|купить|продать|сбросить|сохранить|вернуться|ок|find|search|open|close|cancel|accept|apply|buy|sell|reset|save|back|ok|confirm|play|start|continue)$/iu;
const heading=/^(?:рынок|инвентарь|умения|герой|снаряжение|настройки|торговля|карта|market|inventory|equipment|skills|settings|trade|map)$/iu;
const tabName=/^(?:поиск|избранное|история|недавние|общие|графика|звук|search|favorites|history|recent|general|graphics|audio)$/iu;
const resource=/^(?:здоровье|жизнь|мана|золото|золота|энергия|патроны|щит|опыт|hp|mp|xp|life|health|mana|gold|energy|shield|stamina|ammo|credits|fuel)$/iu;
const fieldName=/^(?:бюджет|цена|имя|поиск|мин|макс|количество|budget|price|name|search|min|max|amount|quantity)(?:\s|:|$)/iu;
const right=r=>r.x+r.width, bottom=r=>r.y+r.height;
const byX=(a,b)=>a.x-b.x;
const byY=(a,b)=>a.y-b.y||byX(a,b);
const bounds=(x,y,r,b)=>({x,y,width:r-x,height:b-y});

// Segment into rows by text centres, then into phrases by the local font size.
// Windows OCR may report columns out of reading order.
function phrases(words,w,h) {
  const rows=[];
  for(const {text,bbox:b} of words){
    if(!b||typeof text!=="string"||![b.x,b.y,b.width,b.height].every(Number.isFinite))continue;
    const box=bounds(Math.max(0,Math.floor(b.x)),Math.max(0,Math.floor(b.y)),
      Math.min(w,Math.ceil(right(b))),Math.min(h,Math.ceil(bottom(b))));
    const label=text.replace(/[\p{C}\s]+/gu," ").trim().slice(0,64);
    if(box.width<1||box.height<2||!label)continue;
    const mid=box.y+box.height/2;
    let row=rows.find(r=>Math.abs(mid-r.mid)<0.48*Math.max(r.height,box.height));
    if(!row)rows.push(row={mid,height:box.height,words:[]});
    row.words.push({...box,label});
  }
  return rows.sort((a,b)=>a.mid-b.mid).map(row=>{
    const parts=[];
    for(const word of row.words.sort(byX)){
      const prev=parts.at(-1);
      const gap=prev?.label.endsWith("/")?2:1.12;
      if(!prev||word.x-right(prev)>gap*Math.max(prev.height,word.height)){
        parts.push(word);
      }else{
        const merged=bounds(prev.x,Math.min(prev.y,word.y),Math.max(right(prev),right(word)),
          Math.max(bottom(prev),bottom(word)));
        Object.assign(prev,merged,{label:(prev.label+" "+word.label).slice(0,65)});
      }
    }
    return parts.filter(p=>/[\p{L}\d]/u.test(p.label));
  }).filter(row=>row.length);
}

// Find straight controls including empty inputs. Pair horizontal contrast runs
// with matching endpoints and require both vertical edges between them.
function controls(data,w,h,font){
  const boxes=[],tops=new Map();
  const edge=(i,stride)=>Math.abs(data[i]-data[i-stride])>=22;
  for(let y=1;y<h;y++){
    const start=y*w;
    for(let x=1;x<w;){
      if(!edge(start+x,w)){x++;continue;}
      const left=x;
      while(x<w&&edge(start+x,w))x++;
      if(x===w||x-left<font*2)continue;
      const key=left*w+x,top=tops.get(key);
      tops.set(key,y);
      if(top===undefined||y-top<font*1.35||y-top>font*5)continue;
      let sides=0;
      for(let j=top;j<y;j++){
        if(edge(j*w+left,1)&&edge(j*w+x,1))sides++;
      }
      if(sides>=0.75*(y-top))boxes.push(bounds(left,top,x,y));
    }
  }
  return boxes;
}

function reading(label){
  const m=label.match(/^([^\d]*?)\s*([\d][\d ,.]*?(?:\s*\/\s*\d[\d ,.]*|%)?)\s*([^\d]*)$/u);
  if(!m||(m[1]&&m[3]))return;
  const name=(m[1]||m[3]).replace(/[:.]\s*$/u,"").trim();
  if(!resource.test(name)&&!m[2].includes("/"))return;
  return {label:name||"ratio",value:m[2].replace(/\s+/g,"")};
}

// A selected tab often shares an uninterrupted fill with the pane below.
// Prefer "unknown" on flat strips, ties, gradients or a decorative underline.
function selectedTab(row,data,w,h,font){
  const sample=(p,y)=>{
    if(y<0||y>=h)return NaN;
    const start=(Math.floor(y)*w+p.x);
    const slice=Array.from(data.subarray(start,start+p.width)).sort((a,b)=>a-b);
    return slice[Math.floor(slice.length/2)];
  };
  const ribbon=row.map(p=>sample(p,p.y-0.27*font));
  const pane=row.map(p=>sample(p,bottom(p)+1.4*font));
  if(pane.some(v=>!Number.isFinite(v)||Math.abs(v-pane[0])>16))return;
  const candidates=row.filter((p,i)=>Math.abs(ribbon[i]-pane[i])<15 &&
    Math.abs(sample(p,bottom(p)+0.3*font)-pane[i])<15 &&
    ribbon.every((v,j)=>i===j||Math.abs(ribbon[i]-v)>45));
  if(candidates.length===1)return candidates[0];
}

function classify(rows,boxes,font,data,w,h){
  const elements=[];
  const add=(kind,label,{x,y,width,height},value)=>{
    if(label.length>48||label.includes("#"))return;
    elements.push({kind,label,x,y,width,height,...(value?{value}:{})});
  };
  for(const row of rows){
    const pair=row.length===2&&row.every(p=>heading.test(p.label)||tabName.test(p.label));
    const tabs=(pair||row.length>=3)&&row.length<=10&&row.every((p,i)=>
      p.label.length<=24&&!/[0-9.,:]/.test(p.label)&&p.label.length>1&&
      (!i||p.x-right(row[i-1])<8*font)&&(!action.test(p.label)||tabName.test(p.label)));
    if(tabs){
      const selected=selectedTab(row,data,w,h,font);
      for(const p of row)add("tab",p.label,p,p===selected?"selected":undefined);
      continue;
    }
    for(const [i,p] of row.entries()){
      const prev=row[i-1],box=boxes.find(b=>inside(p,b));
      const nearby=prev&&p.x-right(prev)<=6*font&&/[\p{L}]/u.test(prev.label);
      const number=/^\d[\d ,.]*$/.test(p.label);
      const meter=reading(p.label);
      if(nearby&&number&&resource.test(prev.label)){
        add("resource",prev.label,bounds(prev.x,Math.min(prev.y,p.y),right(p),Math.max(bottom(prev),bottom(p))),p.label);
      }else if(meter&&!(row.length>=3&&/^\d/.test(p.label)&&!meter.value.includes("/"))){
        add("resource",meter.label,p,meter.value);
      }else if(nearby&&box&&!action.test(p.label)&&(number||fieldName.test(prev.label)||prev.label.endsWith(":"))){
        add("field",prev.label,box,p.label);
      }else if(action.test(p.label)||box&&p.label.length>1&&!number&&
        Math.abs((p.x-box.x)-(right(box)-right(p)))<font){
        add("button",p.label,box??p);
      }else if(heading.test(p.label)||p.height>=1.45*font&&p.label.length>2&&!/\d/.test(p.label)){
        add("panel",p.label,p);
      }
    }
  }
  for(const box of boxes){
    const line=rows.find(row=>row.some(p=>Math.abs(p.y+p.height/2-box.y-box.height/2)<font*0.65));
    if(!line||line.some(p=>inside(p,box)))continue;
    const left=line.findLast(p=>right(p)<box.x&&box.x-right(p)<6*font);
    if(left&&(fieldName.test(left.label)||left.label.endsWith(":")))add("field",left.label,box);
  }
  return elements.sort(byY);
}

function inside(p,b){
  return p.x>=b.x&&p.y>=b.y&&right(p)<=right(b)&&bottom(p)<=bottom(b);
}

export async function discover(png,{sharp,ocr,width,height,language="ru-RU",limit=48}){
  if(!Number.isInteger(limit)||limit<1||limit>256)throw Error("Invalid layout limit");
  const img=sharp(png),meta=await img.metadata();
  if((width!==undefined&&width!==meta.width)||(height!==undefined&&height!==meta.height))
    throw Error("Layout dimensions differ from image");
  const scale=Math.min(1,3840/Math.max(meta.width,meta.height));
  const w=Math.max(1,Math.round(meta.width*scale)),h=Math.max(1,Math.round(meta.height*scale));
  const frame=scale===1?png:await img.resize(w,h,{fit:"fill"}).png().toBuffer();
  const words=await ocr(frame,language);
  const rows=phrases(words,w,h);
  const heights=rows.flat().map(p=>p.height).sort((a,b)=>a-b);
  if(!heights.length)return {elements:[],truncated:false};
  const font=heights[Math.floor((heights.length-1)/2)];
  const grey=await sharp(frame).removeAlpha().greyscale().raw().toBuffer();
  const found=classify(rows,controls(grey,w,h,font),font,grey,w,h);
  const elements=found.slice(0,limit).map(p=>({...p,...bounds(
    Math.floor(p.x*meta.width/w),Math.floor(p.y*meta.height/h),
    Math.ceil(right(p)*meta.width/w),Math.ceil(bottom(p)*meta.height/h))}));
  return {elements,truncated:found.length>limit};
}
