import {bytesLabel,fileType,photoLimit} from '../collections.js';

const portable=new Set(['image/jpeg','image/png','image/webp']);
const sourceTypes=new Set([...portable,'image/avif','image/gif','image/heic','image/heif']);

const otherRaster={bmp:'image/bmp',ico:'image/x-icon',tif:'image/tiff',tiff:'image/tiff',jfif:'image/jpeg'};
const rasterTypes=new Set([...sourceTypes,...Object.values(otherRaster)]);

// Reports store a fresh raster so device-specific metadata never reaches the attachment validator.
export async function prepareCameraPhoto(file,maxUploadBytes=photoLimit,{normalize=false,jpegOnly=false}={}){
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
  if(canKeep&&file.size<=512*1024)return {file,mime};
  const source=URL.createObjectURL(file),image=new Image();
  try{
    image.src=source;
    try{await image.decode();}
    catch{if(canKeep)return {file,mime};throw Error('Этот браузер не смог открыть фото. Выберите JPEG, PNG или WebP.');}
    const width=image.naturalWidth,height=image.naturalHeight,scale=Math.min(1,(normalize?4096:2048)/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const preservePixels=normalize&&!jpegOnly&&mime!=='image/jpeg';
    const ctx=canvas.getContext('2d',{alpha:preservePixels});
    if(!ctx){if(canKeep)return {file,mime};throw Error('Не удалось подготовить фото. Выберите JPEG, PNG или WebP.');}
    if(preservePixels){
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
      const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      if(png?.type==='image/png'&&png.size>0&&png.size<=maxUploadBytes)
        return {file:new File([png],'screenshot.png',{type:png.type}),mime:png.type};
    }
    function drawPhoto(){
      ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.drawImage(image,0,0,canvas.width,canvas.height);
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
    const name=(file.name.replace(/\.[^.]*$/,'').slice(0,190)||'Фото')+'.jpg';
    return {file:new File([jpeg],name,{type:'image/jpeg'}),mime:'image/jpeg'};
  }finally{URL.revokeObjectURL(source);}
}
