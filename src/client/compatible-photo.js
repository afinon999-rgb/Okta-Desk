import {livePhotoPair} from '../chat-files.js';
import {staticPhoto} from './static-photo.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {sessionHeaders} from './api.js';
import {validateJpegStructure} from '../jpeg-structure.js';
import {prepareChatJpeg} from './chat-photo.js';
import {prepareDeviceFile,prepareUploadFile,uploadFileName} from './upload-file.js';
const preparation=new WeakMap(),forced=new WeakMap(),copies=new WeakSet(),originals=new WeakMap();
export const isPreparedPhoto=file=>copies.has(file);
export const originalPhoto=file=>originals.get(file)||file;
export function rememberPhotoCopy(file,source){copies.add(file);originals.set(file,originalPhoto(source));}
export function nameLivePhotoCopy(files){
 if(!livePhotoPair(files.map(originalPhoto)))return files;
 return files.map(file=>{
  const source=originalPhoto(file);
  if(!copies.has(file)||!file.type.startsWith('image/')||file===source)return file;
  const name=uploadFileName((source.name.replace(/\.[^.]*$/,'')||'Фото')+'.jpg');
  if(file.name===name)return file;
  const paired=new File([file],name,{type:file.type,lastModified:file.lastModified});
  rememberPhotoCopy(paired,source);return paired;
 });
}
export function prepareCompatiblePhoto(input,limit,{force=false}={}){
 if(copies.has(input)&&input.size<=limit)return Promise.resolve(input);
 if(copies.has(input)&&input.size>limit)input=originalPhoto(input);
 const cached=force?forced.get(input):preparation.get(input),previous=cached?.limit===limit?cached.task:null;if(previous)return previous;
 const task=prepareDeviceFile(async()=>{
  const {file,mime}=await prepareUploadFile(input);
  if(['image/heic','image/heif'].includes(mime)&&force){
   if(!file.size||file.size>20*1024*1024||!await staticPhoto(file))throw Error('Live Photo с движением не удалось подготовить. Выберите совместимое фото или пару фото и MOV.');
   const copy=(await prepareCameraPhoto(file,limit,{normalize:true,jpegOnly:true})).file;
   const checked=await prepareCompatiblePhoto(copy,limit);rememberPhotoCopy(checked,input);return checked;
  }
  if(mime!=='image/jpeg')return file;
  if(!file.size||file.size>20*1024*1024)throw Error('Фото пустое или превышает допустимый размер.');
  if(!force){
   try{validateJpegStructure(await file.arrayBuffer());if(file.size<=limit)return file;}
   catch(error){if(error.status!==415||error.code!=='unsupported_file_structure')throw error;}
  }
  const raster=await prepareChatJpeg(file,limit),converted=new File([raster],uploadFileName((file.name.replace(/\.[^.]*$/,'')||'Фото')+' (копия).jpg'),{type:raster.type});
  validateJpegStructure(await converted.arrayBuffer());
  if(!converted.size||converted.size>limit||converted.type!=='image/jpeg')throw Error('Не удалось подготовить совместимую JPEG-копию.');
  rememberPhotoCopy(converted,input);return converted;
 });
 if(force)forced.set(input,{limit,task});else preparation.set(input,{limit,task});task.catch(()=>{if(preparation.get(input)?.task===task)preparation.delete(input);if(forced.get(input)?.task===task)forced.delete(input);});return task;
}
export function safePhotoRejection(error,file){return error?.status===415&&error.code==='unsupported_file_structure'&&['image/jpeg','image/heic','image/heif'].includes(file?.type)&&!copies.has(file);}

// Only a certain, pre-save structural refusal permits one byte replacement.
// A manifest/bundle needs its own file identity, so it never enters this path.
export async function sendCompatiblePhotoForm(form,send,limit,{current=()=>true,onCopy=()=>{}}={}){
 const binding=JSON.stringify(sessionHeaders()),input=form.get('file');
 try{return await send(form);}catch(error){
  if(form.has('attachment')||form.has('upload_session')||!safePhotoRejection(error,input))throw error;
  const copy=await prepareCompatiblePhoto(input,limit,{force:true});
  if(!current()||JSON.stringify(sessionHeaders())!==binding)throw Object.assign(Error('Отправка отменена: экран или аккаунт изменился.'),{cancelled:true});
  const next=new FormData();for(const [key,value] of form)next.append(key,value);next.set('file',copy,copy.name);onCopy(copy);return send(next);
 }
}
