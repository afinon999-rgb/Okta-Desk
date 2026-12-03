import {bytesLabel,fileType,photoLimit} from '../collections.js';

const portable=new Set(['image/jpeg','image/png','image/webp']);
const sourceTypes=new Set([...portable,'image/avif','image/gif','image/heic','image/heif']);

// Keep small, portable originals. Camera photos are resized locally so mobile
// traffic and storage are proportional to what staff can see in the journal.
export async function prepareWriteoffPhoto(file){
  const mime=fileType(file.name,file.type);
  if(!sourceTypes.has(mime)||!file.size||file.size>photoLimit)throw Error('Выберите фотографию до '+bytesLabel(photoLimit)+'.');
  if(portable.has(mime)&&file.size<=512*1024)return {file,mime};
  const source=URL.createObjectURL(file),image=new Image();
  try{
    image.src=source;
    try{await image.decode();}
    catch{if(portable.has(mime))return {file,mime};throw Error('Этот браузер не смог открыть фото. Выберите JPEG, PNG или WebP.');}
    const width=image.naturalWidth,height=image.naturalHeight,scale=Math.min(1,2048/Math.max(width,height));
    const canvas=document.createElement('canvas');
    canvas.width=Math.max(1,Math.round(width*scale));canvas.height=Math.max(1,Math.round(height*scale));
    const ctx=canvas.getContext('2d',{alpha:false});
    if(!ctx){if(portable.has(mime))return {file,mime};throw Error('Выберите фотографию в формате JPEG, PNG или WebP.');}
    ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
    const jpeg=await new Promise(resolve=>canvas.toBlob(resolve,'image/jpeg',.86));
    if(portable.has(mime)&&(!jpeg||jpeg.size>=file.size))return {file,mime};
    if(!jpeg||jpeg.type!=='image/jpeg'||jpeg.size>photoLimit)throw Error('Не удалось подготовить фото. Выберите JPEG, PNG или WebP.');
    const name=(file.name.replace(/\.[^.]*$/,'').slice(0,190)||'Фото')+'.jpg';
    return {file:new File([jpeg],name,{type:'image/jpeg'}),mime:'image/jpeg'};
  }finally{URL.revokeObjectURL(source);}
}
