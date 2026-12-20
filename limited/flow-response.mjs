import {createRequire} from "node:module";

// Keep the game server's ordered card metadata even when stdout is text-only.
// The listing column is at most 805px wide. Never export the full market view.
export function parseReply(reply,images=false){
  const [msg,...parts]=reply.content;
  if(reply.isError)throw Error(msg?.text?.slice(0,160)??"MCP failed");
  let report;
  try {report=JSON.parse(msg.text)}catch{throw Error("Invalid MCP report")}
  if(msg.type!=="text"||!report||typeof report!=="object"||Array.isArray(report)||Object.hasOwn(report,"images"))
    throw Error("Invalid MCP report");
  if(!report.visual&&!parts.length)return report;
  const cards=report.visual?.cards??[];
  if(!Array.isArray(cards)||cards.length!==parts.length||cards.some((card,i)=>card?.index!==i+1))
    throw Error("Card image index mismatch");
  for(const {type,mimeType,data} of parts){
    if(type!=="image"||mimeType!=="image/png"||typeof data!=="string")throw Error("Invalid card image");
    const header=Buffer.from(data.slice(0,32),"base64");
    const end=Buffer.from(data.slice(-20),"base64").subarray(-12);
    if(header.length!==24||header.toString("hex",0,16)!=="89504e470d0a1a0a0000000d49484452"||
       end.toString("hex")!=="0000000049454e44ae426082"||
       header.readUInt32BE(16)>805||header.readUInt32BE(20)>1290)throw Error("Invalid card crop");
  }
  report.visual.imageCount=parts.length;
  if(images)report.images=parts.map(({mimeType,data})=>({mimeType,data}));
  return report;
}

// exec_command can truncate stdout at 1 MiB regardless of the token limit.
// Use a smaller palette only for its optional compact transport. Do not resize.
export async function encodeReport(report,compact=false){
  const line=JSON.stringify(report);
  const limit=1000000;
  if(!compact||Buffer.byteLength(line)<limit)return line;
  if(report.images?.length){
    const sharp=createRequire(new URL("./out-fast/server.mjs",import.meta.url))("sharp");
    const images=await Promise.all(report.images.map(async({mimeType,data})=>{
      const png=await sharp(Buffer.from(data,"base64"),{limitInputPixels:805*1290})
        .png({palette:true,colours:16,dither:0,effort:1}).toBuffer();
      return {mimeType,data:png.toString("base64")};
    }));
    const small=JSON.stringify({...report,visual:{...report.visual,palette:16},images});
    if(Buffer.byteLength(small)<limit)return small;
  }
  throw Error("Report exceeds compact transport limit. Use game_flow directly.");
}
