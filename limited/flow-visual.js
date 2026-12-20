// One-shot functions.exec helper. Load this expression from the workspace root,
// then call it with the same market query as game_flow. No game images on disk.
async query=>{
  if(!["market","batch"].includes(query?.mode))throw Error("Expected a game_flow market request");
  // Keep the command's single-quoted payload ASCII, including smart quotes.
  const json=JSON.stringify(query).replace(/['\u007f-\uffff]/g,c=>
    "\\u"+c.charCodeAt(0).toString(16).padStart(4,"0"));
  const cmd="$dir=if(Test-Path -LiteralPath 'limited/flow-client.mjs'){'limited'}else{'desktop-touch-mcp/limited'}; Set-Location -LiteralPath $dir -ErrorAction Stop; '"+
    json+"' | & '.\\.work\\node-v24.24.0-win-x64\\node.exe' flow-client.mjs --images --compact --profile 2>$null";
  const limits={yield_time_ms:30000,max_output_tokens:300000};
  let chunk=await tools.exec_command({cmd,...limits}),out=chunk.output;
  while(chunk.session_id){
    chunk=await tools.write_stdin({session_id:chunk.session_id,chars:"",...limits});
    out+=chunk.output;
  }
  let reply;
  try {reply=JSON.parse(out)}catch{throw Error("Missing or incomplete game_flow response")}
  const {images=[],...report}=reply;
  if(images.length!==(report.visual?.cards?.length??0))throw Error("Card image count mismatch");
  text(report);
  for(const {mimeType,data} of images)image({type:"image",mimeType,data});
  return report;
}
