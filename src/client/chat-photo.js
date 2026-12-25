import {chatFileLimit,chatFileType} from '../chat-files.js';
import {prepareCameraPhoto} from './camera-photo.js';

// Read dimensions before asking the platform decoder to allocate the source raster.
export async function prepareChatJpeg(file,limit=chatFileLimit,inputLimit=20*1024*1024){
  if(chatFileType(file.name)!=='image/jpeg'||!file.size||file.size>inputLimit)
    throw Error('Выберите непустое JPEG-фото в пределах допустимого размера.');
  const b=new Uint8Array(await file.arrayBuffer());
  const u16=p=>b[p]*256+b[p+1];
  let p=2,found=false;
  if(b[0]!==255||b[1]!==216)throw Error('Не удалось прочитать JPEG. Выберите другое фото.');
  while(p+4<=b.length){
    if(b[p++]!==255)break;
    while(b[p]===255)p++;
    const marker=b[p++],length=u16(p);
    if(length<2||p+length>b.length)break;
    if([192,193,194].includes(marker)){
      const height=u16(p+3),width=u16(p+5);
      if(length<11||!width||!height||width>32768||height>32768||width*height>70000000)
        throw Error('Фото слишком большое: выберите изображение до 70 мегапикселей.');
      found=true;break;
    }
    if(marker===218||marker===217)break;
    p+=length;
  }
  if(!found)throw Error('Не удалось прочитать размеры JPEG. Выберите другое фото.');
  const copy=(await prepareCameraPhoto(file,limit,{normalize:true,jpegOnly:true})).file;
  if(!copy.size||copy.size>limit||copy.type!=='image/jpeg')throw Error('Не удалось подготовить JPEG-копию до 15 МБ.');
  return copy;
}

export function canPrepareChatJpeg(error,file){
  return error?.status===415&&error.code==='unsupported_file_structure'&&file&&chatFileType(file.name)==='image/jpeg';
}
