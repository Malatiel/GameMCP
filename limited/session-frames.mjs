import {createHash} from "node:crypto";
import {closeSync,constants as fs,fstatSync,lstatSync,openSync,readSync,writeSync} from "node:fs";
import {constants as z,zstdCompressSync,zstdDecompressSync} from "node:zlib";

// Each block is either self-contained or relative to one full frame.
// Descriptors hold offsets in this file, never paths from the recording.
const maxPixels=33554432,maxBlock=4*maxPixels+1024*1024,maxFile=8*1024**3;
const maxDeltaBytes=32*1024**2,keyInterval=24;
const chunkSize=65536,windowLog=19;
function frameSize(width,height){
  if(!Number.isSafeInteger(width)||!Number.isSafeInteger(height)||
     width<1||height<1||width*height>maxPixels)throw Error("Invalid frame dimensions");
  return width*height*4;
}
const digest=(width,height,data)=>createHash("sha256").update(width+"x"+height+"/").update(data).digest("hex");
const seal=(rawHash,length,base)=>createHash("sha256").update(rawHash+"/"+length+
  (base?"/"+base.offset+"/"+base.hash:"")).digest("hex");

// Only the encoding choice depends on coarse sampling. Every RGBA byte is
// preserved. XOR makes unchanged pixels zero, including partial scan lines.
function similar(a,b){
  const stride=4*Math.max(1,Math.floor(a.length/(4096*4)));
  let matches=0,samples=0;
  for(let i=0;i<a.length;i+=stride){
    if(a.readUInt32LE(i)===b.readUInt32LE(i))matches++;
    samples++;
  }
  return matches*3>=samples;
}
function xor(a,b,out){
  if((a.byteOffset|b.byteOffset|out.byteOffset)&3){
    for(let i=0;i<a.length;i++)out[i]=a[i]^b[i];
    return;
  }
  const words=data=>new Uint32Array(data.buffer,data.byteOffset,data.length/4);
  const x=words(a),y=words(b),z=words(out);
  for(let i=0;i<x.length;i++)z[i]=x[i]^y[i];
}

export function createFrameWriter(path,{maxBytes=1024**3,delta=true}={}){
  if(!Number.isSafeInteger(maxBytes)||maxBytes<1||maxBytes>maxFile)throw Error("Invalid frame budget");
  let fd=openSync(path,"wx",0o600),offset=0,previous,key,scratch;
  function write({width,height,data}){
    if(fd===undefined)throw Error("Frame writer closed");
    if(!Buffer.isBuffer(data)||data.length!==frameSize(width,height))throw Error("Invalid RGBA frame");
    const rawHash=digest(width,height,data);
    if(previous?.rawHash===rawHash)return previous.descriptor;
    let base;
    if(key&&key.count<keyInterval&&key.descriptor.width===width&&key.descriptor.height===height&&
       similar(data,key.data)){
      base=key.descriptor;
      if(scratch?.length!==data.length)scratch=Buffer.allocUnsafe(data.length);
      xor(data,key.data,scratch);
    }
    const block=zstdCompressSync(base?scratch:data,{chunkSize,maxOutputLength:maxBlock,params:{
      [z.ZSTD_c_compressionLevel]:1,[z.ZSTD_c_windowLog]:windowLog,[z.ZSTD_c_checksumFlag]:1
    }});
    const length=block.length;
    if(length>maxBytes-offset)throw Error("Frame budget exceeded");
    const descriptor=Object.freeze({width,height,offset,length,hash:seal(rawHash,length,base),...(base?{base}:{})});
    for(let n=0;n<length;){
      const written=writeSync(fd,block,n,length-n,offset);
      if(!written)throw Error("Incomplete frame write");
      offset+=written;
      n+=written;
    }
    // Keep an owned copy. Capture providers may overwrite their buffer on
    // the very next read. Never retain more than one key and one scratch.
    if(base)key.count++;
    else if(delta&&data.length<=maxDeltaBytes){
      const saved=key?.data.length===data.length?key.data:Buffer.allocUnsafe(data.length);
      data.copy(saved);
      key={descriptor,data:saved,count:1};
    }else key=scratch=undefined;
    previous={rawHash,descriptor};
    return descriptor;
  }
  function close(){
    key=scratch=undefined;
    if(fd!==undefined){closeSync(fd);fd=undefined}
  }
  return {write,close};
}

export function openFrameReader(path){
  if(!lstatSync(path).isFile())throw Error("Expected a regular frame file");
  let fd=openSync(path,fs.O_RDONLY|(fs.O_NOFOLLOW??0)|(fs.O_NONBLOCK??0)),size;
  try{
    const file=fstatSync(fd);
    if(!file.isFile()||!Number.isSafeInteger(file.size)||file.size>maxFile)throw Error("Invalid frame file");
    size=file.size;
  }catch(error){closeSync(fd);throw error}
  let key;
  function validate({width,height,offset,length,hash}){
    if(fd===undefined)throw Error("Frame reader closed");
    const raw=frameSize(width,height);
    if(!Number.isSafeInteger(offset)||offset<0||!Number.isSafeInteger(length)||length<1||
       length>maxBlock||length>size-offset||typeof hash!=="string"||!/^[a-f0-9]{64}$/.test(hash))
      throw Error("Invalid frame descriptor");
    return raw;
  }
  function decode({width,height,offset,length,hash,base},raw,reference){
    const block=Buffer.allocUnsafe(length);
    for(let n=0;n<length;){
      const count=readSync(fd,block,n,length-n,offset+n);
      if(!count)throw Error("Truncated frame file");
      n+=count;
    }
    // Bound both the decoder history and output, even for an edited archive.
    // Zstd may otherwise silently accept bytes after a valid frame.
    const {buffer:data,engine}=zstdDecompressSync(block,{chunkSize,info:true,maxOutputLength:raw,
      params:{[z.ZSTD_d_windowLogMax]:windowLog}});
    if(engine.bytesWritten!==length||data.length!==raw)throw Error("Frame integrity check failed");
    if(reference)xor(data,reference,data);
    if(seal(digest(width,height,data),length,base)!==hash)
      throw Error("Frame integrity check failed");
    return data;
  }
  function read(descriptor){
    const raw=validate(descriptor),{width,height,base}=descriptor;
    if(!Object.hasOwn(descriptor,"base"))return {width,height,data:decode(descriptor,raw)};
    if(raw>maxDeltaBytes||!base||Object.hasOwn(base,"base")||
       base.width!==width||base.height!==height||validate(base)!==raw||base.offset+base.length>descriptor.offset)
      throw Error("Invalid frame reference");
    const id=[width,height,base.offset,base.length,base.hash].join("/");
    // This cache is private. A caller can mutate its own returned pixels.
    if(key?.id!==id)key={id,data:decode(base,raw)};
    return {width,height,data:decode(descriptor,raw,key.data)};
  }
  function close(){
    key=undefined;
    if(fd!==undefined){closeSync(fd);fd=undefined}
  }
  // Replay starts each timed pass cold without reopening a verified path.
  function resetKey(){key=undefined}
  return {read,close,resetKey};
}
