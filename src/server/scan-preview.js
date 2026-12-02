// A single scanned sheet is decoded inside the Worker. Only its downsampled
// pixels leave the server. Never send PDF objects, embedded files or source bytes.
export const maxScanPixels=9_000_000;
const maxEdge=1440;
const crcTable=Uint32Array.from({length:256},(_,byte)=>{
  for(let i=0;i<8;i++)byte=byte&1?0xedb88320^(byte>>>1):byte>>>1;
  return byte;
});
function chunk(type,data){
  const bytes=new Uint8Array(data.length+12),view=new DataView(bytes.buffer);
  view.setUint32(0,data.length);bytes.set(new TextEncoder().encode(type),4);bytes.set(data,8);
  let crc=0xffffffff;
  for(let i=4;i<8+data.length;i++)crc=crcTable[(crc^bytes[i])&255]^(crc>>>8);
  view.setUint32(8+data.length,(crc^0xffffffff)>>>0);
  return bytes;
}
async function pngURL(scan,width,height,gray){
  const compressed=await new Response(new Blob([scan]).stream().pipeThrough(new CompressionStream('deflate'))).arrayBuffer();
  const header=new Uint8Array(13),view=new DataView(header.buffer);
  view.setUint32(0,width);view.setUint32(4,height);header[8]=8;header[9]=gray?0:2;
  const parts=[new Uint8Array([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',new Uint8Array(compressed)),chunk('IEND',new Uint8Array())];
  let binary='';
  for(const part of parts)for(let i=0;i<part.length;i+=16384)binary+=String.fromCharCode(...part.subarray(i,i+16384));
  return 'data:image/png;base64,'+btoa(binary);
}
export async function scanPreview(pdfPage,pdfjs){
  const {OPS,ImageKind}=pdfjs;
  const {fnArray,argsArray}=await pdfPage.getOperatorList({annotationMode:0});
  // Do not attempt to reconstruct a designed multi-object page from separate assets.
  const images=[];
  for(let i=0;i<fnArray.length;i++){
    if(fnArray[i]===OPS.paintImageXObject||fnArray[i]===OPS.paintInlineImageXObject)images.push(i);
    if(images.length>1)return null;
  }
  if(!images.length)return null;
  const index=images[0],ref=argsArray[index][0];
  const image=fnArray[index]===OPS.paintInlineImageXObject?ref:
    await new Promise(resolve=>(ref.startsWith('g_')?pdfPage.commonObjs:pdfPage.objs).get(ref,resolve));
  if(!image?.data)return null;
  const {width:w,height:h,kind,data}=image;
  if(!Number.isSafeInteger(w)||!Number.isSafeInteger(h)||w<=0||h<=0||w*h>maxScanPixels)return null;
  const gray=kind===ImageKind.GRAYSCALE_1BPP,rgb=kind===ImageKind.RGB_24BPP,rgba=kind===ImageKind.RGBA_32BPP;
  if(!gray&&!rgb&&!rgba)return null;
  const scale=Math.min(1,maxEdge/Math.max(w,h));
  const sw=Math.max(1,Math.round(w*scale)),sh=Math.max(1,Math.round(h*scale));
  const rotation=(pdfPage.rotate%360+360)%360,swap=rotation===90||rotation===270;
  const width=swap?sh:sw,height=swap?sw:sh,channels=gray?1:3;
  const stride=1+width*channels,scan=new Uint8Array(stride*height),bitsStride=Math.ceil(w/8);
  for(let y=0;y<height;y++){
    let dest=y*stride+1;
    for(let x=0;x<width;x++){
      const ox=rotation===90?y:rotation===180?sw-1-x:rotation===270?sw-1-y:x;
      const oy=rotation===90?sh-1-x:rotation===180?sh-1-y:rotation===270?x:y;
      const sx=Math.min(w-1,Math.floor((ox+.5)*w/sw)),sy=Math.min(h-1,Math.floor((oy+.5)*h/sh));
      if(gray){scan[dest++]=data[bitsStride*sy+(sx>>3)]&(128>>(sx&7))?255:0;continue;}
      const from=(sy*w+sx)*(rgba?4:3),alpha=rgba?data[from+3]/255:1;
      for(let c=0;c<3;c++)scan[dest++]=Math.round(255+(data[from+c]-255)*alpha);
    }
  }
  return pngURL(scan,width,height,gray);
}
