import {randomBytes} from "node:crypto";

// A single request owns this stream. No image or token outlives the request.
export function captureSession(native,target,guard,single,enabled){
  const token=randomBytes(12).toString("hex");
  let active=enabled&&typeof native.win32WgcSurveyFrame==="function"&&
    typeof native.win32WgcSurveyClose==="function";
  let opened=false,closed=false,events=0,fallback=false;
  async function release(){
    active=false;
    if(opened){
      opened=false;
      await native.win32WgcSurveyClose(token);
    }
  }
  async function close(){
    closed=true;
    await release();
  }
  async function read(){
    if(closed)throw Error("Capture session closed");
    guard();
    if(active){
      opened=true;
      try{
        const frame=await native.win32WgcSurveyFrame(target.hwnd,target.pid,token,events?180:650);
        guard();
        if(frame.width!==target.rect.width||frame.height!==target.rect.height||
          !Buffer.isBuffer(frame.data)||frame.data.length!==frame.width*frame.height*4)
          throw Error("WGC survey target changed");
        events++;
        return frame;
      }catch(error){
        guard();
        if(/target changed|window changed|focus/i.test(error.message))throw error;
        // A timeout or unsupported WGC falls back for the rest of the batch.
        // Never repeat an input after a capture failure.
        await release();
        fallback=true;
      }
    }
    guard();
    const frame=await single(target);
    guard();
    return frame;
  }
  return {read,close,streaming:()=>active,stats:()=>({events,fallback})};
}
