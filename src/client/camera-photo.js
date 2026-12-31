import {prepareDeviceFile,prepareUploadFile,uploadFileName} from './upload-file.js';
import {bytesLabel,fileType,photoLimit} from '../collections.js';

const portable=new Set(['image/jpeg','image/png','image/webp']);
const sourceTypes=new Set([...portable,'image/avif','image/gif','image/heic','image/heif']);

const otherRaster={bmp:'image/bmp',ico:'image/x-icon',tif:'image/tiff',tiff:'image/tiff',jfif:'image/jpeg'};
const rasterTypes=new Set([...sourceTypes,...Object.values(otherRaster)]);
const heicBrands=new Set(['heic','heix','hevc','hevx','mif1','msf1']);

async function decodeHeic(file,maxEdge){
  if(typeof Worker==='undefined')return null;
  const header=new Uint8Array(await file.slice(0,64).arrayBuffer());
  const code=i=>String.fromCharCode(...header.slice(i,i+4));
  if(code(4)!=='ftyp')return null;
  const brands=[code(8)];
  for(let i=16;i+4<=header.length;i+=4)brands.push(code(i));
  if(!brands.some(brand=>heicBrands.has(brand)))return null;
  const build=document.querySelector('meta[name="okta-desk-build"]')?.content||'';
  const worker=new Worker('/photo-decoder/heic-worker.js?v='+encodeURIComponent(build),{type:'module'});
  try{
    const bytes=await file.arrayBuffer();
    return await new Promise(resolve=>{
      const finish=value=>{clearTimeout(timer);resolve(value);};
      const timer=setTimeout(()=>finish(null),15000);
      worker.onmessage=event=>finish(event.data?.bitmap||null);
      worker.onerror=()=>finish(null);
      worker.postMessage({bytes,maxEdge},[bytes]);
    });
  }finally{worker.terminate();}
}

// Reports store a fresh raster so device-specific metadata never reaches the attachment validator.
export function prepareCameraPhoto(...args){
  return prepareDeviceFile(()=>readCameraPhoto(...args));
}
async function readCameraPhoto(file,maxUploadBytes=photoLimit,{normalize=false,jpegOnly=false}={}){
  ({file}=await prepareUploadFile(file));
  const extension=file.name?.split('.').pop()?.toLowerCase();
  let mime=fileType(file.name,file.type);
  if(normalize&&!mime){
    if(rasterTypes.has(file.type))mime=file.type;
    else if(Object.hasOwn(otherRaster,extension))mime=otherRaster[extension];
  }
  if(!(normalize?rasterTypes:sourceTypes).has(mime))throw Error('Выберите изображение, например PNG, JPEG или WebP.');
  if(!file.size||file.size>photoLimit)throw Error('Выберите фотографию до '+bytesLabel(photoLimit)+'.');
  if(file.type!==mime)file=new File([file],file.name,{type:mime});
  const canKeep=!normalize&&portable.has(mime)&&file.size<=maxUploadBytes;
  if(canKeep)return {file,mime};
  const source=URL.createObjectURL(file),image=new Image(),maxEdge=normalize?4096:2048;
  let bitmap=null;
  try{
    image.src=source;
    try{await image.decode();}
    catch{
      bitmap=await decodeHeic(file,maxEdge).catch(()=>null);
      if(!bitmap){
        if(canKeep)return {file,mime};
        throw Error('Не удалось открыть фото. Сохраните копию как JPEG, PNG или WebP и выберите её.');
      }
    }
    const drawable=bitmap||image;
    const width=bitmap?.width||image.naturalWidth,height=bitmap?.height||image.naturalHeight;
    if(!width||!height||width>32768||height>32768||width*height>70000000)throw Error('Выберите фото до 70 мегапикселей.');
    const scale=Math.min(1,maxEdge/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const preservePixels=normalize&&!jpegOnly&&mime!=='image/jpeg';
    const ctx=canvas.getContext('2d',{alpha:preservePixels});
    if(!ctx){if(canKeep)return {file,mime};throw Error('Не удалось подготовить фото. Выберите JPEG, PNG или WebP.');}
    if(preservePixels){
      ctx.drawImage(drawable,0,0,canvas.width,canvas.height);
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(png?.type==='image/png'&&png.size>0&&png.size<=maxUploadBytes)
        return {file:new File([png],'screenshot.png',{type:png.type}),mime:png.type};
    }
    function drawPhoto(){
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(drawable,0,0,canvas.width,canvas.height);
    }
    drawPhoto();
    const encode=quality=>new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    let jpeg=await encode(.86);
    if(!canKeep&&jpeg&&jpeg.size>maxUploadBytes){
      if(normalize){
        const shrink=Math.min(.85,Math.sqrt(maxUploadBytes/jpeg.size));
        canvas.width=Math.max(1,Math.floor(canvas.width*shrink));
        canvas.height=Math.max(1,Math.floor(canvas.height*shrink));
        drawPhoto();
      }
      jpeg=await encode(.72);
    }
    if(canKeep&&(!jpeg||jpeg.size>=file.size))return {file,mime};
    if(!jpeg||jpeg.type!=='image/jpeg'||jpeg.size>maxUploadBytes)throw Error('Не удалось подготовить фото до '+bytesLabel(maxUploadBytes)+'.');
    const name=uploadFileName((file.name.replace(/\.[^.]*$/,'')||'Фото')+'.jpg');
    return {file:new File([jpeg],name,{type:'image/jpeg'}),mime:'image/jpeg'};
  }finally{bitmap?.close();URL.revokeObjectURL(source);}
}
