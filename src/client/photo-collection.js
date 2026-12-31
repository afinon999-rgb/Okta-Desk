import {staticPhoto} from './static-photo.js';
import {chatAlbumCount,chatFileLimit,chatMediaType,livePhotoPair} from '../chat-files.js';
import {photoLimit} from '../collections.js';
import {prepareDeviceFile,prepareUploadFile,uploadFileName} from './upload-file.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {prepareCompatiblePhoto,originalPhoto,rememberPhotoCopy,nameLivePhotoCopy} from './compatible-photo.js';
const reduced=new WeakMap();
const livePhotoHint='Для Live Photo выберите снимок и видео MOV с одинаковым именем до точки. Другие видео отправьте отдельно. Ничего не отправлено.';
async function reducePhoto(file,budget){
 if(file.size<=budget)return file;
 const source=originalPhoto(file);let cache=reduced.get(source);if(!cache){cache=new Map();reduced.set(source,cache);}
 if(cache.has(budget))return cache.get(budget);
 const task=prepareDeviceFile(async()=>{
  const result=(await prepareCameraPhoto(source,budget,{normalize:true,jpegOnly:true})).file;
  const safeName=uploadFileName((source.name.replace(/\.[^.]*$/,'')||'Фото')+' (копия).jpg');
  const copy=new File([result],safeName,{type:result.type});
  if(!copy.size||copy.size>budget||copy.type!=='image/jpeg')throw Error('Фото не помещается в доступный размер. Уберите один кадр и попробуйте снова.');
  const checked=await prepareCompatiblePhoto(copy,budget);rememberPhotoCopy(checked,source);return checked;
 });cache.set(budget,task);while(cache.size>3)cache.delete(cache.keys().next().value);task.catch(()=>cache.delete(budget));return task;
}
export async function preparePhotoCollection(selected,onProgress=()=>{}){
 if(!selected.length||selected.length>chatAlbumCount)throw Error('В одном сообщении можно отправить от 1 до '+chatAlbumCount+' фото.');
 const canonical=await Promise.all(selected.map(async file=>(await prepareUploadFile(file)).file));
 if(livePhotoPair(canonical)){
  const files=canonical.sort((a,b)=>Number(a.type.startsWith('video/'))-Number(b.type.startsWith('video/')));
  if(files.some(file=>!file.size)||files.reduce((sum,file)=>sum+file.size,0)>chatFileLimit)throw Error('Live Photo целиком должна помещаться в 15 МБ. Ничего не отправлено. Выберите другую пару фото и MOV.');
  const photo=await prepareCompatiblePhoto(files[0],chatFileLimit-files[1].size);
  return {files:nameLivePhotoCopy([photo,files[1]]),originalSize:selected.reduce((sum,file)=>sum+file.size,0),size:photo.size+files[1].size,reduced:photo.size<files[0].size};
 }
 const files=[];
 for(const [index,input] of selected.entries()){
  onProgress(index+1,selected.length);const {file}=await prepareUploadFile(input);
  if(!chatMediaType(file.name).startsWith('image/'))throw Error(file.type.startsWith('video/')?livePhotoHint:'В одной коллекции можно отправить только фотографии. Ничего не отправлено.');
  if(!file.size||file.size>photoLimit)throw Error('Исходное фото должно быть непустым и не больше 20 МБ.');
  files.push(await prepareCompatiblePhoto(file,photoLimit));
 }
 const originalSize=selected.reduce((sum,file)=>sum+originalPhoto(file).size,0),total=files.reduce((sum,file)=>sum+file.size,0);
 if(total>chatFileLimit){
  const fair=chatFileLimit/files.length,shrink=[];let remaining=chatFileLimit;
  for(const [index,file] of files.entries()){
   if(file.size<=fair||!await prepareDeviceFile(()=>staticPhoto(file)))remaining-=file.size;else shrink.push(index);
  }
  if(remaining<=0||!shrink.length)throw Error('Коллекция превышает 15 МБ. Видео и анимацию не уменьшаем: уберите часть файлов.');
  for(const [position,index] of shrink.entries()){
   onProgress(index+1,files.length);const budget=Math.floor(remaining/(shrink.length-position));
   files[index]=await reducePhoto(files[index],budget);remaining-=files[index].size;
  }
 }
 const size=files.reduce((sum,file)=>sum+file.size,0);
 if(size>chatFileLimit||files.some(file=>!file.size||!chatMediaType(file.name).startsWith('image/')))throw Error('Коллекция должна помещаться в 15 МБ. Уберите часть фото.');
 return {files,originalSize,size,reduced:files.some((file,i)=>file!==selected[i]&&file.size<selected[i].size)};
}
