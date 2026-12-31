import {watchMedia} from './section-diagnostics.js';
import {requestDeadline} from './request-deadline.js';
import {fileType} from '../collections.js';
const extension={'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif','image/heic':'heic','image/heif':'heif','image/avif':'avif','video/mp4':'mp4','video/quicktime':'mov','video/webm':'webm'};
// The chat endpoint allows 180 UTF-16 units. Preserve the final extension and
// whole Unicode code points when shortening, without reading or changing bytes.
export function uploadFileName(name,max=180){
  if(name.length<=max)return name;
  const suffix=/\.[^.]{1,12}$/.exec(name)?.[0]||'';
  let stem='';
  const original=name.slice(0,name.length-suffix.length);
  const points=typeof Intl.Segmenter==='function'?Array.from(new Intl.Segmenter(undefined,{granularity:'grapheme'}).segment(original),part=>part.segment):Array.from(original);
  for(const point of points){
    if(stem.length+point.length>max-suffix.length)break;
    stem+=point;
  }
  return stem+suffix;
}
// A document provider may stop responding after returning a File. Bound the
// local operation before caching its promise, so a retry never joins a stale read.
export function prepareDeviceFile(start){
  const report=watchMedia('mediaFile');
  return requestDeadline(start,{timeoutMs:60000,message:'Не удалось прочитать файл вовремя. Повторите попытку.'})
    .catch(error=>{
      if(error?.code==='request_timeout')report('deadline');
      if(['NotReadableError','NotFoundError','SecurityError'].includes(error?.name)){
        report('unreadable');
        throw new Error('Не удалось прочитать файл. Повторите попытку или выберите его заново.');
      }
      throw error;
    });
}
// Camera pickers can disagree on the name and MIME. Only known signatures select a canonical declaration.
// This does not certify the file; the server still checks the entire container and hash.
const preparedFiles=new WeakMap();
export function prepareUploadFile(file){
  const saved=preparedFiles.get(file);
  if(saved)return Promise.resolve(saved);
  // File contents are immutable. Reuse only the declaration, never a byte buffer
  // or a server security verdict. Canonical aliases share the same preparation.
  const pending=prepareDeviceFile(()=>inspectUploadFile(file)).then(result=>{
    const prepared=Object.freeze(result);
    preparedFiles.set(file,prepared);preparedFiles.set(prepared.file,prepared);
    return prepared;
  },error=>{preparedFiles.delete(file);throw error;});
  preparedFiles.set(file,pending);
  return pending;
}
async function inspectUploadFile(file){
  const b=new Uint8Array(await file.slice(0,1024).arrayBuffer()),text=(a,z)=>String.fromCharCode(...b.subarray(a,z));
  let mime=fileType(file.name,file.type);
  if(b[0]===137&&text(1,4)==='PNG')mime='image/png';
  else if(b[0]===255&&b[1]===216&&b[2]===255)mime='image/jpeg';
  else if(text(0,4)==='RIFF'&&text(8,12)==='WEBP')mime='image/webp';
  else if(['GIF87a','GIF89a'].includes(text(0,6)))mime='image/gif';
  else if(b[0]===26&&b[1]===69&&b[2]===223&&b[3]===163)mime='video/webm';
  else if(text(4,8)==='ftyp'){
    const end=Math.min(new DataView(b.buffer).getUint32(0),b.length),brands=[];
    for(let i=8;i+4<=end;i+=4)if(i!==12)brands.push(text(i,i+4));
    if(brands.some(x=>['avif','avis'].includes(x)))mime='image/avif';
    else if(brands.some(x=>['heic','heix','hevc','hevx'].includes(x)))mime='image/heic';
    else if(brands.some(x=>['mif1','msf1'].includes(x)))mime='image/heif';
    else if(brands.includes('qt  '))mime='video/quicktime';
    else if(brands.some(x=>/^(isom|iso[2-9]|mp4[12v]|avc1|M4V |MSNV|dash|3gp.)$/.test(x)))mime='video/mp4';
  }
  const suffix=extension[mime];
  if(!suffix){const name=uploadFileName(file.name);return {file:name===file.name?file:new File([file],name,{type:file.type,lastModified:file.lastModified}),mime};}
  const stem=(file.name||'camera').replace(/\.[^.]*$/,'').replace(/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,'_').trim()||'camera';
  const originalExtension=/\.([a-z0-9]+)$/i.exec(file.name)?.[1];
  const name=uploadFileName(originalExtension&&fileType(file.name,'')===mime&&!/[\\/:\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/.test(file.name)?file.name:stem+'.'+suffix);
  return {mime,file:file.name===name&&file.type===mime?file:new File([file],name,{type:mime,lastModified:file.lastModified})};
}

export async function clipboardMediaFiles(files){
  const prepared=await Promise.allSettled(files.map(prepareUploadFile));
  const media=prepared.filter(result=>result.status==='fulfilled'&&/^(image|video)\//.test(result.value.mime)).map(result=>result.value.file);
  if(prepared.some((result,index)=>{
    const type=fileType(files[index].name,files[index].type);
    return result.status==='rejected'&&(!type||/^(image|video)\//.test(type));
  }))throw Error('Не удалось прочитать вложение из буфера. Вставьте его ещё раз или выберите файл с устройства.');
  return media;
}
