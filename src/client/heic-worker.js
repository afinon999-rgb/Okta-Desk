import libheif from './libheif-worker-library.js';

self.onmessage=async({data:{bytes,maxEdge}})=>{
  try{
    const {HeifDecoder}=await libheif();
    const decoder=new HeifDecoder();
    const [image]=decoder.decode(new Uint8Array(bytes));
    if(!image)throw Error('Фото не декодируется.');
    const width=image.get_width(),height=image.get_height();
    if(width<1||height<1||width*height>32_000_000)throw Error('Фотография слишком большая.');
    const canvas=new OffscreenCanvas(width,height),ctx=canvas.getContext('2d');
    const pixels=ctx.createImageData(width,height);
    await new Promise((resolve,reject)=>image.display(pixels,result=>result?resolve():reject(new Error('Фото не декодируется.'))));
    ctx.putImageData(pixels,0,0);
    const scale=Math.min(1,maxEdge/Math.max(width,height));
    const resized=new OffscreenCanvas(Math.max(1,Math.round(width*scale)),Math.max(1,Math.round(height*scale)));
    resized.getContext('2d').drawImage(canvas,0,0,resized.width,resized.height);
    const bitmap=resized.transferToImageBitmap();
    self.postMessage({bitmap},[bitmap]);
  }catch{self.postMessage({});}
};
