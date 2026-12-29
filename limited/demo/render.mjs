// Original demo, generated offline. No window capture or input. Only the
// synthetic game and the in-memory profile stand in for the outside world.
import assert from "node:assert/strict";
import {createRequire} from "node:module";
import {writeFile} from "node:fs/promises";
import {character} from "../fast/character.mjs";
import {runFlow} from "../flow.mjs";
const require=createRequire(new URL("../out-fast/server.mjs",import.meta.url));
const version=require("../../package.json").version;
const sharp=require("sharp");
const {win32LimitedOcr}=require("./dist/index.js").default;
const W=1280,H=720,seconds=16,fps=12;
const ink="#eff5ff", muted="#97afca", mint="#5ff3cc", gold="#ffbe67", lilac="#b5acff";
const text=(x,y,s,size=18,fill=ink,weight=400,font="Segoe UI",align="start")=>
  `<text x="${x}" y="${y}" text-anchor="${align}" fill="${fill}" font-weight="${weight}" font-family="${font}" font-size="${size}">${s}</text>`;
const mono=(x,y,s,size=17,fill=muted)=>text(x,y,s,size,fill,400,"Consolas");
const rect=(x,y,w,h,fill,r=0,stroke="none")=>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}" fill="${fill}" stroke="${stroke}"/>`;
const circle=(x,y,r,fill)=>`<circle cx="${x}" cy="${y}" r="${r}" fill="${fill}"/>`;
const path=(d,stroke,w=1,fill="none",attr="")=>
  `<path d="${d}" stroke="${stroke}" stroke-width="${w}" fill="${fill}" ${attr}/>`;
const defs=`<defs>
<linearGradient id="space" x1="0%" y1="0%" x2="95%" y2="100%"><stop stop-color="#1b2451"/><stop offset="1" stop-color="#111d32"/></linearGradient>
<linearGradient id="burn"><stop stop-color="#29f1f3" stop-opacity="0"/><stop offset=".76" stop-color="#49efde"/><stop offset="1" stop-color="white"/></linearGradient>
<linearGradient id="hull" x1="0%" y1="0%" x2="15%" y2="100%"><stop stop-color="#fff"/><stop offset="1" stop-color="#7695bd"/></linearGradient>
<radialGradient id="planet" cx="4%" cy="24%" r="94%"><stop stop-color="#ad9df6"/><stop offset=".44" stop-color="#584c9f"/><stop offset="1" stop-color="#192340"/></radialGradient>
<clipPath id="window"><rect x="53" y="146" width="622" height="239" rx="12"/></clipPath>
</defs>`;
const doc=s=>Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}">${defs}${s}</svg>`);
const ease=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x)};
const cells=[{x:74,y:461,width:216,height:51},{x:74,y:532,width:216,height:51}];
const telemetry=shield=>cells.map(({x,y,width,height},i)=>{
  const v=i?shield:640,c=i?gold:mint;
  return rect(x,y,width,height,"#102030",8)+text(x+12,y+35,(i?"Shield ":"Energy ")+v,29,"white",700,"Arial")+
    rect(307,y+17,324,15,"#263950",4)+rect(307,y+17,324*v/1000,15,c,4)+
    Array.from({length:9},(_,j)=>rect(307+32.4*(j+1),y+17,2,15,"#101d2e")).join("");
}).join("");
let data,rev=0,shield=820;
const io={width:W,height:H,scope:"demo",patch:"1",sharp,
  profiles:{game:"starship",read:()=>({revision:rev,data:structuredClone(data)}),
    commit(r,next){assert.equal(r,rev++);data=structuredClone(next);return {ok:true}}},
  read:async({x:left,y:top,width,height})=>sharp(doc(telemetry(shield))).extract({left,top,width,height}).png().toBuffer(),
  ocr:async png=>JSON.parse(await win32LimitedOcr(png,"en-US")).words};
const id={id:"pilot",panel:"ship"};
const read=fields=>character({language:"en-US",detail:true,character:{...id,fields}},io);
const first=await read(cells.map((region,i)=>({region,key:i?"shield":"energy",label:i?"Shield":"Energy"})));
const same=await read();
shield=375;
const update=await read();
assert.deepEqual(first.values,{energy:640,shield:820});
assert.deepEqual(same.changed,{});
assert.deepEqual(update.changed,{shield:375});
assert.deepEqual([first.stats.ocr,same.stats.ocr,update.stats.ocr],[4,0,2]);
const domain={scheme:"keyboard-mouse",adaptive:true};
for(const [from,to,labels] of [["bridge","systems",["Systems"]],["systems","power",["Power"]],
  ["bridge","power",["Cargo","Tools","Power"]]]){
  let page=from,changed=false;
  const steps=labels.map(label=>({label,expect:label+" panel",action:"open."+label.toLowerCase()}));
  const result=await runFlow({mode:"navigate",language:"en-US",route:{...domain,name:from+"."+to,from,to},steps},
    async(n,a)=>{
      if(n==="game_fast")return a.after&&changed?{state:"changed"}:{hash:page};
      if(n==="game_read"){
        const words=[page,...labels].filter(word=>!a.find||[a.find].flat().includes(word));
        return {lines:words.map(word=>[10,10,word])};
      }
      assert.equal(n,"game_input");
      page=a.input.label+" panel";changed=true;
      return {};
    },io);
  assert.equal(result.route?.state,"learned");
}
const plan=await runFlow({mode:"path",language:"en-US",route:{...domain,from:"bridge",to:"power"}},
  ()=>assert.fail("Planning cannot send input"),io);
assert.deepEqual(plan.path.map(p=>p.name),["bridge.systems","systems.power"]);
assert.equal(plan.metrics.inputs,0);
console.log("Character readings",[first,same,update].map(r=>[r.state,r.changed,r.stats]),"Route",plan.path.map(p=>p.name));

function ship(t){
  const stars=Array.from({length:91},(_,i)=>circle((i*547+1000-13*t*(1+i%3))%622,6+(i*i*113)%224,
    i%5===0?1.3:.7,i%6===0?"#eaeaff":"#819ac8")).join("");
  const flare=115+12*Math.sin(7*t);
  const fin=path("M-91 -12 L-126 -66 L-102 -66 L-19 -41 L22 -13 Z", "#5679ae",2,"url(#hull)")+
    path("M-116 -61 L-104 -61 L-54 -19 L-71 -19 Z","none",0,"#6775d2")+
    path("M-91 -15 L-34 -40 L-19 -36 L0 -18 Z","none",0,"#34476d")+
    path("M-120 -44 L-42 -38 L-5 -23 L-48 -16 L-120 -23 Z","#5679ae",2,"#8aa5cd")+
    rect(-131,-44,21,24,"#354e7b",5)+rect(-133,-41,6,18,mint,2)+
    path(`M-133 -41 L-133 -23 L${-133-flare} -32Z`,"none",0,"url(#burn)")+
    rect(-105,-36,43,4,"#ecf5ff",2)+circle(-37,-31,2,mint);
  return `<g clip-path="url(#window)">`+rect(53,146,622,239,"url(#space)")+
    `<g transform="translate(53 146)">${stars}</g>`+
    circle(668,138,123,"#9989f0")+circle(670,138,123,"url(#planet)")+
    `<ellipse cx="669" cy="146" rx="194" ry="31" transform="rotate(-25 669 146)" fill="none" stroke="#bab3fd" opacity=".65" stroke-width="4"/>`+
    `<g transform="translate(370 ${271+6*Math.sin(2*t)}) rotate(-7)">${fin}<g transform="scale(1 -1)">${fin}</g>`+
    path("M-93 -27 L-49 -22 L30 -24 L102 -14 L149 0 L102 14 L30 24 L-49 22 L-93 27Z","#516ca0",2,"url(#hull)")+
    path("M-98 -12 L-26 -14 L8 0 L-26 14 L-98 12Z","none",0,"#4f6891")+
    rect(-104,-16,13,32,"#253d6c",4)+rect(-106,-12,6,24,"#f0ffff",3)+
    path("M29 -13 L70 -10 L92 0 L70 10 L29 13 L14 0Z","#30467b",3,"#152f51")+
    path("M31 -10 L66 -8 L78 -3 L31 -2Z","none",0,mint)+
    path("M102 -12 L147 0 L88 0Z","none",0,"#fafaff")+
    rect(-22,-7,22,14,"#2f436e",5)+rect(-17,-2,12,4,mint,2)+
    "</g>"+mono(75,177,"VEGA   /   07",15,ink)+"</g>";
}
function routeDiagram(t){
  const points=[[141,260,"Bridge"],[365,260,"Systems"],[582,260,"Power"]];
  const alt=[[246,347,"Cargo"],[468,347,"Tools"]];
  let s=rect(53,146,622,239,"url(#space)",12)+mono(75,177,"MENU MAP",15,ink)+
    path("M141 260 L246 347 H468 L582 260","#667695",2,"none",'stroke-dasharray="6 6"')+
    path("M141 260 H582","#435373",5)+path("M141 260 h"+441*ease((t-12.1)/1.3),mint,5);
  for(const [x,y,label] of alt)s+=rect(x-43,y-17,86,34,"#202d4d",10,"#495674")+text(x,y+6,label,17,muted,400,"Segoe UI","middle");
  points.forEach(([x,y,label],i)=>{
    const hot=t>=12+i*.57;
    s+=rect(x-62,y-25,124,50,hot?"#14383e":"#1d2b45",12,hot?mint:muted)+
      text(x,y+7,label,21,hot?mint:ink,600,"Segoe UI","middle");
  });
  return s;
}

const frames=[
  ["Read the HUD",first,"Read two fields at two scales.","Energy and shield are now known."],
  ["Reuse both readings",same,"Both fields match the last frame.","No OCR calls needed."],
  ["Spot the change",update,"The shield fell by "+(first.values.shield-update.values.shield)+".","Only its field needed OCR."],
  ["Plan a route",plan,"Two clicks beat the three-click route.","Planning sends no game input."]
];
function frame(t){
  const k=Math.floor(t/4),u=t-k*4,r=k===3;
  const [title,row,line1,line2]=frames[k],v=k>=2?update.values.shield:first.values.shield;
  const info=r?[["state",row.state],...row.path.map((step,i)=>["step "+(i+1),step.actions[0]]),
    ["click cost",row.cost],["inputs sent",row.metrics.inputs]]:
    [["state",row.state],["changed",Object.keys(row.changed).join(", ")||"none"],
      ["fields",row.stats.fields],["cache hits",row.stats.hits],["OCR calls",row.stats.ocr]];
  let s=rect(0,0,W,H,"#080f1c")+
    path("M39 54 L54 35 L65 35 L50 54 L65 73 L54 73 Z","none",0,mint)+
    path("M62 54 L77 35 L88 35 L73 54 L88 73 L77 73 Z","none",0,lilac)+
    text(104,66,"GameMCP",38,ink,700)+mono(311,62,"v"+version,17,muted)+
    mono(887,61,"SYNTHETIC GAME   /   LIBRARY DEMO",18,muted)+
    rect(35,110,658,502,"#111d31",22,"#233552")+(r?routeDiagram(t):ship(t))+
    mono(77,429,"SHIP TELEMETRY",17)+mono(495,429,"PILOT   /   01",16)+telemetry(v);
  if(!r){
    const y=k===2?527:456,h=k===2?61:132;
    s+=rect(68,y,583,h,"none",10,k===2?gold:mint);
    if(u<1.2)s+=rect(68,y+ease(u/1.2)*h,583,2,k===2?gold:mint);
  }
  s+=mono(741,147,"0"+(k+1)+"   /   04",17,mint)+
    text(738,202,title,40,ink,700)+
    rect(739,235,505,256,"#101a2b",16,"#24354e")+
    mono(762,271,r?"game_flow  /  path":"game_fast  /  character",19,lilac)+
    path("M762 291 H1220","#314259");
  info.forEach(([label,value],i)=>{
    const y=325+i*34;
    s+=mono(762,y,label,19,muted)+mono(963,y,value,20,i===0?mint:ink);
  });
  s+=text(740,546,line1,24,ink,600)+text(740,583,line2,22,muted);
  ["Observe","Reuse","Update","Navigate"].forEach((label,i)=>{
    const x=38+305*i;
    s+=rect(x,647,287,4,"#28384d",2)+rect(x,647,287*Math.min(1,Math.max(0,t/4-i)),4,mint,2)+
      mono(x,685,"0"+(i+1)+"  "+label,18,i===k?mint:muted);
  });
  return doc(s);
}
const write=(name,bytes)=>writeFile(new URL(name,import.meta.url),bytes);
await write("poster.png",await sharp(frame(10.3)).png().toBuffer());

// Simple all-keyframe VP8 WebM. Lossy WebP payloads are complete VP8 frames.
// Each cluster starts with a cue, allowing seeking without an external encoder.
const concat=xs=>Buffer.concat(xs);
const hex=s=>Buffer.from(s,"hex");
function uint(n,size=Math.max(1,Math.ceil(Math.log2(n+1)/8))){
  const b=Buffer.alloc(size);b.writeUIntBE(n,0,size);return b;
}
function length(n){
  let bytes=1;
  while(n>=2**(bytes*7)-1)bytes++;
  return uint(n+2**(bytes*7),bytes);
}
function el(id,...items){
  const payload=concat(items.map(v=>typeof v==="number"?uint(v):Buffer.isBuffer(v)?v:Buffer.from(v)));
  return concat([hex(id),length(payload.length),payload]);
}
const head=el("1a45dfa3",el("4286",1),el("42f7",1),el("42f2",4),el("42f3",8),
  el("4282","webm"),el("4287",2),el("4285",2));
const duration=Buffer.alloc(8);duration.writeDoubleBE(seconds*1000);
const info=el("1549a966",el("2ad7b1",1000000),el("4489",duration),el("4d80","GameMCP"),el("5741","GameMCP"));
const tracks=el("1654ae6b",el("ae",el("d7",1),el("73c5",1),el("83",1),el("86","V_VP8"),
  el("23e383",Math.round(1e9/fps)),el("e0",el("b0",W),el("ba",H))));
async function block(i){
  const buf=await sharp(frame(i/fps)).removeAlpha().webp({quality:86,effort:2}).toBuffer();
  assert.equal(buf.toString("ascii",12,16),"VP8 ");
  const vp8=buf.subarray(20,20+buf.readUInt32LE(16));
  assert.equal(vp8.subarray(3,6).toString("hex"),"9d012a");
  assert.equal(vp8.readUInt16LE(6)&16383,W);
  assert.equal(vp8.readUInt16LE(8)&16383,H);
  return el("a3",hex("81"),uint(Math.round((i%fps)*1000/fps),2),hex("80"),vp8);
}
if(!process.argv.includes("--poster")){
  const clusters=[],cues=[];
  let offset=info.length+tracks.length;
  for(let second=0;second<seconds;second++){
    const blocks=[];
    for(let i=0;i<fps;i+=4)blocks.push(...await Promise.all([0,1,2,3].map(d=>block(second*fps+i+d))));
    const cluster=el("1f43b675",el("e7",second*1000),...blocks);
    cues.push(el("bb",el("b3",second*1000),el("b7",el("f7",1),el("f1",offset))));
    clusters.push(cluster);
    offset+=cluster.length;
  }
  const bytes=concat([head,el("18538067",info,tracks,...clusters,el("1c53bb6b",...cues))]);
  await write("gamemcp.webm",bytes);
  console.log(seconds*fps,"frames,",bytes.length,"bytes");
}
