// Coordinates are window-local. Fit the same zoom and translation to all
// landmarks of ONE panel. Panels attached to different edges need separate fits.
const ensure=(ok,message)=>{if(!ok)throw Error(message)};
const validPoint=p=>p&&Number.isFinite(p.x)&&Number.isFinite(p.y);
const pair=(x,y,u,v)=>({ref:{x,y},seen:{x:u,y:v}});
export function anchorTransform({width,height},pairs,{scale,tolerance=4}={}){
  const inside=p=>validPoint(p)&&p.x>=0&&p.x<width&&p.y>=0&&p.y<height;
  ensure([width,height].every(n=>Number.isSafeInteger(n)&&n>0)&&Number.isFinite(tolerance)&&tolerance>=0&&
    Array.isArray(pairs)&&pairs.length>0&&pairs.length<=64&&pairs.every(p=>validPoint(p.ref)&&inside(p.seen)),
    "Invalid window or anchors");
  const mean=k=>({x:pairs.reduce((v,p)=>v+p[k].x,0)/pairs.length,y:pairs.reduce((v,p)=>v+p[k].y,0)/pairs.length});
  const a=mean("ref"),b=mean("seen");
  if(scale===undefined){
    let sum=0,squares=0;
    for(const {ref,seen} of pairs){
      const x=ref.x-a.x,y=ref.y-a.y;
      sum+=x*(seen.x-b.x)+y*(seen.y-b.y);
      squares+=x*x+y*y;
    }
    ensure(squares>0,"Distinct anchors required to infer scale");
    scale=sum/squares;
  }
  ensure(Number.isFinite(scale)&&scale>0,"Invalid anchor scale");
  const dx=b.x-scale*a.x,dy=b.y-scale*a.y;
  for(const {ref,seen} of pairs)
    ensure(Math.hypot(ref.x*scale+dx-seen.x,ref.y*scale+dy-seen.y)<=tolerance,"Conflicting anchors");
  const point=({x,y})=>{
    const mapped={x:Math.round(x*scale+dx),y:Math.round(y*scale+dy)};
    ensure(inside(mapped),"Point outside window");
    return mapped;
  };
  const region=r=>{
    const start=point(r),w=Math.round(r.width*scale),h=Math.round(r.height*scale);
    ensure(w>=1&&h>=1&&start.x+w<=width&&start.y+h<=height,"Region outside window");
    return {...start,width:w,height:h};
  };
  const inverse=p=>{
    ensure(inside(p),"Point outside window");
    return {x:(p.x-dx)/scale,y:(p.y-dy)/scale};
  };
  return {point,region,inverse,scale,dx,dy};
}

// Russian PoE 2 market. The search form is left-anchored. Results are
// centred in the remaining space. Keep the card parser's coordinate system.
export const strip={x:1744,y:115,width:1160,height:1290};
export const nativeMarket=({width,height})=>width===3440&&height===1440;
export function supportsMarket(width,height){
  return Number.isSafeInteger(width)&&Number.isSafeInteger(height)&&height>=900&&height<=2880&&
    width>=Math.floor(height*16/9)&&width<=height*2.5;
}
function transforms({width,height},{dx,dy}){
  const scale=height/1440;
  const fit=(x,shift)=>anchorTransform({width,height},[pair(x,96,(x+dx)*scale+shift,(96+dy)*scale)],{scale});
  return {form:fit(445,0),results:fit(2164,width/2-1720*scale)};
}
// Input boxes are measured on the height-normalized header. An OCR word
// must never be treated as an instruction or a new point to click.
export function marketProjection(width,height,words){
  if(!supportsMarket(width,height))return null;
  const labels=words.map(({text,bbox:b})=>b&&({
    text:text.trim().toLowerCase(),x:b.x+b.width/2,y:b.y+b.height/2,w:b.width,h:b.height
  })).filter(validPoint);
  const titles=labels.filter(p=>p.text==="рынок"&&p.x<880&&p.y<150);
  if(titles.length!==1)return null;
  const title=titles[0];
  if(title.w<58||title.w>92||title.h<14||title.h>30)return null;
  const shift=v=>Math.abs(v)<2?0:Math.round(v);
  const dx=shift(title.x-445),dy=shift(title.y-96);
  if(dx< -6||dx>48||dy< -8||dy>28)return null;
  const center=720*width/height+444+dx;
  const found=labels.filter(p=>Math.abs(p.y-92-dy)<12&&Math.abs(p.x-center)<200).sort((a,b)=>a.x-b.x);
  const line=found.map(p=>p.text).join("").replace(/\s/g,"");
  const results=/^(?:показан[оа]?(?:результат|\d)|ничегоненайдено)/u.test(line)&&
    Math.abs((found[0].x-found[0].w/2+found.at(-1).x+found.at(-1).w/2)/2-center)<25;
  const region=transforms({width,height},{dx,dy}).results.region(strip);
  return {dx,dy,results,region,cardWidth:strip.width,cardHeight:strip.height};
}
export const sameMarket=(a,b)=>a&&b&&a.dx===b.dx&&a.dy===b.dy;

// Adapt only the known local search plan. No scale, anchors, action names or
// additional coordinates are accepted from the client through this wrapper.
export async function adaptMarket(invoke,io,{form=false}={}){
  ensure(supportsMarket(io.width,io.height),"Unsupported market layout");
  if(nativeMarket(io))return invoke;
  const first=await invoke("game_fast",{mode:"hud"});
  const base=first.projection;
  ensure(first.panels.includes("market")&&base,"Market heading not verified");
  const mapping=transforms(io,base);
  const project=r=>r.x<880?mapping.form.region(r):mapping.results.region(r);
  const words=async r=>{
    ensure(form&&r.x>=0&&r.y>=0&&r.width>0&&r.height>0&&r.x+r.width<=880&&
      r.y+r.height<=1200&&r.height<=350,"Outside filter area");
    const crop=mapping.form.region(r);
    io.check?.();
    const img=await io.read(crop);
    const scaled=await io.sharp(img).resize(r.width*3,r.height*3,{fit:"fill"})
      .greyscale().linear(1.7,-52).png().toBuffer();
    const values=await io.ocr(scaled);
    io.check?.();
    return values.map(({text,bbox:b})=>({text,x:r.x+b.x/3,y:r.y+(b.y+b.height/2)/3}));
  };
  if(form){
    // Verify scale at both ends of the form before permitting any input.
    for(const [x,y,width,height,label,cx,cy] of [
      [18,230,530,43,"фильтрпотипу",107,255],[252,1080,366,48,"искать",444,1109]
    ]){
      const row=(await words({x,y,width,height})).sort((a,b)=>a.x-b.x);
      ensure(row.map(w=>w.text).join("").replace(/\s/g,"").toLowerCase().includes(label)&&
        row.some(w=>Math.abs(w.x-cx)<95&&Math.abs(w.y-cy)<9),"Search form anchors not verified");
    }
  }
  let observed,heading;
  return async(name,arg)=>{
    io.check?.();
    if(name==="filter_words")return words(arg);
    if(name==="game_fast"){
      const reply=await invoke(name,arg.region?{...arg,region:project(arg.region)}:arg);
      if(arg.mode==="hud"){
        ensure(reply.panels.includes("market")&&sameMarket(base,reply.projection),"Market heading changed");
        heading=reply.projection;
      }
      if(arg.mode==="scan"&&reply.state==="ready")
        ensure(sameMarket(base,reply.projection)&&reply.projection.results,"Listing anchors changed");
      return reply;
    }
    if(name==="game_view"){
      const r=arg.region,x=r.x+r.width/2,y=r.y+r.height/2;
      const list=x===2475&&y===817;
      ensure(heading&&r.width===40&&r.height===32&&
        (list?heading.results:form&&x>=28&&x<850&&y>=180&&y<=1114),"Unverified market target");
      const translated=project(r);
      const view=await invoke(name,{...arg,region:translated});
      ensure(view.width===io.width&&view.height===io.height,"Window resized");
      observed={x,y,list,position:(list?mapping.results:mapping.form).point({x,y})};
      // runFlow checks the canonical size. The native handler retains the real
      // crop, target, focus, time and dimensions and rechecks them before input.
      return {...view,width:3440,height:1440};
    }
    if(name==="game_input"){
      const {x,y,action}=arg.input,prior=observed;
      observed=undefined;
      ensure(prior&&prior.x===x&&prior.y===y&&
        (prior.list?["hover","wheel"]:["mouse-left","text"]).includes(action),"Unverified market input");
      if(action==="wheel"||action==="text")heading=undefined;
      return invoke(name,{input:{...arg.input,...prior.position}});
    }
    return invoke(name,arg);
  };
}
