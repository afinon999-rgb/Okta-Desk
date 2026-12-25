import {chatAlbumCount,chatFileLimit,chatMediaType} from '../chat-files.js';
import {photoLimit} from '../collections.js';
import {prepareUploadFile,uploadFileName} from './upload-file.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {prepareCompatiblePhoto,originalPhoto,rememberPhotoCopy} from './compatible-photo.js';
const reduced=new WeakMap();
function dimensions(w,h){if(!w||!h||w>32768||h>32768||w*h>70000000)throw Error('Для подготовки выберите фото до 70 мегапикселей.');}

async function staticPhoto(file){
 if(file.type==='image/jpeg')return true;
 const b=new Uint8Array(await file.arrayBuffer()),text=(p,n)=>String.fromCharCode(...b.subarray(p,p+n));
 if(file.type==='image/png'){
  const view=new DataView(b.buffer);if(b.length<24)return false;dimensions(view.getUint32(16),view.getUint32(20));let p=8,count=0;
  while(p+12<=b.length&&count++<131072){const n=view.getUint32(p);if(text(p+4,4)==='acTL')return false;if(p+12+n>b.length)return false;p+=12+n;}
  return p===b.length;
 }
 if(file.type==='image/webp'){
  const view=new DataView(b.buffer);let p=12,count=0;
  while(p+8<=b.length&&count++<131072){const kind=text(p,4),n=view.getUint32(p+4,true);if(kind==='VP8X'&&n>=10){const x=p+8;dimensions(1+b[x+4]+256*b[x+5]+65536*b[x+6],1+b[x+7]+256*b[x+8]+65536*b[x+9]);}if(kind==='VP8 '&&n>=10){const x=p+8;dimensions((b[x+6]+256*b[x+7])&16383,(b[x+8]+256*b[x+9])&16383);}if(kind==='VP8L'&&n>=5){const x=p+9,v=view.getUint32(x,true);dimensions(1+(v&16383),1+((v>>>14)&16383));}if(kind==='ANIM'||kind==='ANMF')return false;if(p+8+n+(n%2)>b.length)return false;p+=8+n+(n%2);}
  return p===b.length;
 }
 // Sequence brands explicitly identify animated HEIF/AVIF. Unknown formats
 // never fall through to a raster conversion.
 if(['image/heic','image/heif','image/avif'].includes(file.type)){
  if(b.length<16||text(4,4)!=='ftyp')return false;
  const end=new DataView(b.buffer).getUint32(0);if(end<16||end>b.length||end>4096)return false;
  for(let p=8;p+4<=end;p+=4)if(p!==12&&['msf1','avis'].includes(text(p,4)))return false;
  const view=new DataView(b.buffer);let found=0,count=0;
  function boxes(start,end,depth){if(depth>6)throw Error('Не удалось проверить размеры фото.');let p=start;
   while(p<end){if(++count>32768||p+8>end)throw Error('Не удалось проверить размеры фото.');let size=view.getUint32(p),header=8;const type=text(p+4,4);
    if(size===1){if(p+16>end||view.getUint32(p+8)!==0)throw Error('Не удалось проверить размеры фото.');size=view.getUint32(p+12);header=16;}
    if(size===0)size=end-p;if(size<header||p+size>end)throw Error('Не удалось проверить размеры фото.');
    if(type==='ispe'){if(size<header+12)throw Error('Не удалось проверить размеры фото.');dimensions(view.getUint32(p+header+4),view.getUint32(p+header+8));found++;}
    if(['meta','iprp','ipco'].includes(type))boxes(p+header+(type==='meta'?4:0),p+size,depth+1);p+=size;
   }
  }
  boxes(0,b.length,0);return found>0;
 }
 return false;
}
async function reducePhoto(file,budget){
 if(file.size<=budget)return file;
 const source=originalPhoto(file);let cache=reduced.get(source);if(!cache){cache=new Map();reduced.set(source,cache);}
 if(cache.has(budget))return cache.get(budget);
 const task=(async()=>{
  const result=(await prepareCameraPhoto(source,budget,{normalize:true,jpegOnly:true})).file;
  const safeName=uploadFileName((source.name.replace(/\.[^.]*$/,'')||'Фото')+' (копия).jpg');
  const copy=new File([result],safeName,{type:result.type});
  if(!copy.size||copy.size>budget||copy.type!=='image/jpeg')throw Error('Фото не помещается в доступный размер. Уберите один кадр и попробуйте снова.');
  const checked=await prepareCompatiblePhoto(copy,budget);rememberPhotoCopy(checked,source);return checked;
 })();cache.set(budget,task);while(cache.size>3)cache.delete(cache.keys().next().value);task.catch(()=>cache.delete(budget));return task;
}
export async function preparePhotoCollection(selected,onProgress=()=>{}){
 if(!selected.length||selected.length>chatAlbumCount)throw Error('В одном сообщении можно отправить от 1 до '+chatAlbumCount+' фото.');
 const files=[];
 for(const [index,input] of selected.entries()){
  onProgress(index+1,selected.length);const {file}=await prepareUploadFile(input);
  if(!chatMediaType(file.name).startsWith('image/'))throw Error('В одной коллекции можно отправить только фотографии.');
  if(!file.size||file.size>photoLimit)throw Error('Исходное фото должно быть непустым и не больше 20 МБ.');
  files.push(await prepareCompatiblePhoto(file,photoLimit));
 }
 const originalSize=selected.reduce((sum,file)=>sum+originalPhoto(file).size,0),total=files.reduce((sum,file)=>sum+file.size,0);
 if(total>chatFileLimit){
  const fair=chatFileLimit/files.length,shrink=[];let remaining=chatFileLimit;
  for(const [index,file] of files.entries()){
   if(file.size<=fair||!await staticPhoto(file))remaining-=file.size;else shrink.push(index);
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
