import {bytesLabel,fileType,photoLimit} from '../collections.js';

const portable=new Set(['image/jpeg','image/png','image/webp']);
const sourceTypes=new Set([...portable,'image/avif','image/gif','image/heic','image/heif']);

// Keep small, portable originals. Resize camera photos before uploading them.
export async function prepareCameraPhoto(file,maxUploadBytes=photoLimit){
  const mime=fileType(file.name,file.type);
  if(!sourceTypes.has(mime)||!file.size||file.size>photoLimit)throw Error('Выберите фотографию до '+bytesLabel(photoLimit)+'.');
  if(file.type!==mime)file=new File([file],file.name,{type:mime});
  const canKeep=portable.has(mime)&&file.size<=maxUploadBytes;
  if(canKeep&&file.size<=512*1024)return {file,mime};
  const source=URL.createObjectURL(file),image=new Image();
  try{
    image.src=source;
    try{await image.decode();}
    catch{if(canKeep)return {file,mime};throw Error('Этот браузер не смог открыть фото. Выберите JPEG, PNG или WebP.');}
    const width=image.naturalWidth,height=image.naturalHeight,scale=Math.min(1,2048/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx){if(canKeep)return {file,mime};throw Error('Не удалось подготовить фото. Выберите JPEG, PNG или WebP.');}
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const encode=quality=>new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',quality));
    let jpeg=await encode(.86);
    if(!canKeep&&jpeg&&jpeg.size>maxUploadBytes)jpeg=await encode(.72);
    if(canKeep&&(!jpeg||jpeg.size>=file.size))return {file,mime};
    if(!jpeg||jpeg.type!=='image/jpeg'||jpeg.size>maxUploadBytes)throw Error('Не удалось подготовить фото до '+bytesLabel(maxUploadBytes)+'.');
    const name=(file.name.replace(/\.[^.]*$/,'').slice(0,190)||'Фото')+'.jpg';
    return {file:new File([jpeg],name,{type:'image/jpeg'}),mime:'image/jpeg'};
  }finally{URL.revokeObjectURL(source);}
}
