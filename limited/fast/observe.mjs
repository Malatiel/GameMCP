// No timers survive a request. Only cropped reads and the in-process Windows
// recognizer are supplied by the MCP. Never run OCR text as a command.
import {createHash} from "node:crypto";
import {setTimeout as delay} from "node:timers/promises";
import {readCards} from "./cards.mjs";
import {marketProjection,nativeMarket,sameMarket,strip as market,supportsMarket} from "./geometry.mjs";
const rect=(x,y,width,height)=>({x,y,width,height});
const key=buf=>createHash("sha256").update(buf).digest("hex").slice(0,24);
const elapsed=start=>Math.round(performance.now()-start);
const text=words=>words.map(w=>w.text).join("").replace(/\s/g,"").toLowerCase();
export function classify(words,width=3440) {
  const regions=[[],[],[]];
  for (const w of words) {
    const {x,y}=w.bbox??w;
    if (y<11||y>157) continue;
    if(x<875) regions[0].push(w);
    if(x>width-890)regions[2].push(w);
    if(x>width/2-480&&x<width/2+800&&y<111)regions[1].push(w);
  }
  const [l,c,r]=regions.map(text);
  const panels=[];
  if (/рынок|поиск.*избран.*недав/.test(l))panels.push("market");
  if (/инвентарь/.test(r))panels.push("inventory");
  if (/герой|герои/.test(l))panels.push("character");
  if (/умения|камнейподдержки/.test(l))panels.push("skills");
  if (/пассивны/.test(c))panels.push("passives");
  const count=c.match(/показан[оа]?(?:результат[а-я]*)?[:.]?(\d{1,5})/);
  const found=c.match(/(\d{1,5})совп/);
  return {panels,shown:count&&Number(count[1])<=100?Number(count[1]):null,
    matched:found?Number(found[1]):null,empty:/ничегоненайдено/.test(c)};
}
async function hud(io,recoverCount=false){
  const {read,ocr,sharp,width,height}=io;
  const w=Math.round(width*1440/height);
  const raw=await read(rect(0,0,width,Math.round(height*184/1440)));
  const img=height===1440?raw:await sharp(raw).resize(w,184,{fit:"fill"}).png().toBuffer();
  const buf=await sharp(img).greyscale().linear(1.7,-48).png().toBuffer();
  const words=await ocr(buf),header=classify(words,w);
  if(!nativeMarket(io)&&header.panels.includes("market")){
    header.projection=marketProjection(width,height,words);
    if(!header.projection)header.panels=header.panels.filter(p=>p!=="market");
  }
  if(recoverCount&&header.panels.includes("market")&&!header.empty&&header.shown===null){
    // On small grey result counters a 6 can look like a Cyrillic б. Re-read
    // from the same pixels rather than guessing how many listings exist.
    const left=Math.round(w/2+70)+(header.projection?.dx??0),top=65+(header.projection?.dy??0);
    const strip=await sharp(img).extract({left,top,width:780,height:47})
      .resize(1560).greyscale().linear(1.7,-48).png().toBuffer();
    const count=text(await ocr(strip)).match(/показан[оа]?результат[а-я]*[:.]?(\d{1,3})(?!\d)/);
    if(count&&+count[1]>0&&+count[1]<=100)header.shown=+count[1];
  }
  return header;
}
function compact(item,detail) {
  const {lines,...fields}=item;
  // Only print non-zero numeric modifiers. Never hide a missing price or an issue.
  const row=Object.fromEntries(Object.entries(fields).filter(([k,v])=>
    v!==0||["level","ex","gold","top"].includes(k)));
  if(detail)row.lines=lines.slice(0,16).map(s=>s.slice(0,155));
  return row;
}
export async function watch({mode,region,after,waitMs=0,detail=false},io) {
  const start=performance.now();
  const {read,width,height,sharp}=io;
  if(!Number.isInteger(waitMs)||waitMs<0||waitMs>12000)throw Error("Invalid wait");
  if(mode!=="change"&&!supportsMarket(width,height))throw Error("Uncalibrated layout. Use game_view.");
  if(mode==="hud")return {...await hud(io),ms:elapsed(start)};
  if(mode==="change"&&!region)throw Error("A region is required");
  if(mode!=="change"&&mode!=="market")throw Error("Unknown observation");
  let prior=null,polls=0,hash=null,lastState="unchanged",header;
  const done=(state,extra={})=>({state,hash,polls,ms:elapsed(start),...extra});
  if(mode==="market"){
    header=await hud(io);
    if(!header.panels.includes("market"))return done("wrong-panel",header);
  }
  do {
    // Keep the two matching frame requirement. Probe an already rendered
    // listing sooner, retaining the slower cadence during network loading.
    const interval=mode==="market"&&prior!==null?120:390;
    if(polls>0)await delay(Math.max(0,Math.min(interval,waitMs-elapsed(start))));
    const area=mode==="market"?header.projection?.region??market:region;
    const pixels=await read(area);
    polls++;
    if(mode==="change") {
      hash=key(pixels);
      if(hash!==after)return done("changed");
      continue;
    }
    // Keep card bounds, price windows, local retries and private review clips
    // in the same units at all window sizes. area is in actual screen pixels.
    let png=pixels;
    if(area.width!==market.width||area.height!==market.height){
      const resized=sharp(pixels).resize(market.width,market.height,{fit:"fill"});
      if(area.height<market.height)resized.sharpen({sigma:1,m1:0.7,m2:1.5});
      png=await resized.png().toBuffer();
    }
    // Signature covers the listing column and gold/price, skipping live seller
    // status and animated buttons. An empty game result is common during loading.
    const {data,info}=await sharp(png).resize(290).removeAlpha().toColourspace("srgb")
      .raw().toBuffer({resolveWithObject:true});
    let blue=0;
    for(let i=0;i<data.length;i+=info.channels) {
      const x=(i/info.channels)%info.width;
      if(x<200&&data[i+2]>70&&data[i+2]-data[i]>24)blue++;
      if(x>=200&&x<251)data.fill(0,i,i+info.channels);
    }
    hash=key(data);
    if(blue<22){prior=null;lastState="loading";continue;}
    if(hash===after){lastState="unchanged";prior=null;continue}
    if(waitMs&&prior!==hash){prior=hash;lastState="changing";continue}
    const parse=()=>readCards(png,io,{extended:io.extended===true});
    const cards=io.readListings?await io.readListings(png,parse):await parse();
    const initial=header.projection;
    header=await hud(io,!!io.onMarketFrame);
    if(!header.panels.includes("market"))return done("wrong-panel",header);
    if(initial&&(!sameMarket(initial,header.projection)||!header.projection.results))
      return done("wrong-panel",header);
    if(header.empty){lastState="loading";continue}
    const listing=done(cards.length?"ready":"review",{
      ...header,region:area,items:cards.map(c=>compact(c,detail))});
    if(io.onMarketFrame){
      // Private to the running workflow. Never serialize the raw page.
      io.onMarketFrame(png);
    }else if(detail) {
      // Use the very frame which was parsed. No recapture of a possibly new
      // listing, no seller column, no interactive part of the market.
      const bands=cards.filter(c=>c.issues.length).slice(0,5);
      if(!cards.length)bands.push({top:0,bottom:market.height});
      listing.review=[];
      for (const {top,bottom} of bands) {
        const clip=await sharp(png).extract({left:0,top,width:805,height:bottom-top}).png().toBuffer();
        listing.review.push(clip);
      }
    }
    return listing;
  } while(elapsed(start)<waitMs);
  if(mode==="market") {
    header=await hud(io);
    if(!header.panels.includes("market"))return done("wrong-panel",header);
  }
  return done(lastState,header);
}
