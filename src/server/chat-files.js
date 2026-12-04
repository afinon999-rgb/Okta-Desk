import {chatFileLimit,chatFileType} from '../chat-files.js';
import {checkNewsWriter} from './news-access.js';
import {ApiError,check,str,token} from './common.js';
import {accessibleTopic} from './conversations.js';
import {assertChatCanPost} from './chat-moderation.js';
import {inspectObject,openInspectedObject,inspectBytes,withFileBudget} from './inspected-files.js';
import {mutate} from './team-data.js';

const maxBody=chatFileLimit+96*1024;
export async function multipart(req,limit){
  check(req.body,'Файл не выбран.');
  let size=0;
  const stream=req.body.pipeThrough(new TransformStream({
    transform(chunk,controller){
      size+=chunk.byteLength;
      check(size<=limit,'Размер загрузки превышает заявленный.',413);
      controller.enqueue(chunk);
    }
  }));
  try{return await new Response(stream,{headers:{'Content-Type':req.headers.get('Content-Type')}}).formData();}
  catch(e){
    if(size>limit)throw new ApiError(413,'Размер загрузки превышает заявленный.');
    throw new ApiError(400,'Не удалось прочитать файл. Выберите его ещё раз.');
  }
}

export async function chatFileMessage(req,env,v,id){
  check(v.staff_access&&v.active_format==='brew','Для отправки нужен доступ сотрудника.',403);
  const topic=await accessibleTopic(env.DB,id,v);
  await assertChatCanPost(env.DB,v.id,topic,v.region);
  checkNewsWriter(topic,v);
  if(topic.kind!=='direct')check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  const length=Number(req.headers.get('Content-Length')||maxBody);
  check(Number.isSafeInteger(length)&&length>0&&length<=maxBody,'Файл больше 15 МБ.',413);
  return withFileBudget(length*3+1024*1024,()=>saveFileMessage(req,env,v,topic,length));
}
async function saveFileMessage(req,env,v,topic,length){
  const form=await multipart(req,length),files=form.getAll('file');
  check(files.length===1&&typeof files[0]?.arrayBuffer==='function','Выберите один файл.');
  const file=files[0],name=str(file.name,180);
  check(!/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name),'Измените название файла.');
  check(file.size>0&&file.size<=chatFileLimit,'Размер файла должен быть от 1 байта до 15 МБ.',413);
  const type=chatFileType(name);
  check(type,'Этот формат не поддерживается.',415);
  let values;try{values=JSON.parse(form.get('message'));}catch{throw new ApiError(400,'Не удалось прочитать сообщение.');}
  check(values&&typeof values==='object'&&!Array.isArray(values),'Проверьте сообщение.');
  const message={...values,topic_id:topic.id,token:token(values.token)};
  const bytes=await file.arrayBuffer();
  const digest=await inspectBytes(name,file.type||'application/octet-stream',bytes);
  if(topic.kind==='direct'){
    check(values.delivery==='device','Обновите приложение для передачи личного файла с устройства.',409);
    return mutate('message',message,env.DB,v,{device:true,name,size:file.size,mime:type,digest});
  }
  const key='chat/'+crypto.randomUUID();
  let keep=false;
  try{
    const stored=await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:'application/octet-stream'}});
    check(stored?.size===file.size,'Не удалось загрузить файл целиком.',503);
    const result=await mutate('message',message,env.DB,v,{key,name,size:file.size,digest});
    keep=Boolean(result.deliver);
    return result;
  }finally{
    // A database error may follow a successful commit. Preserve a linked object.
    if(!keep){
      try{
        const linked=await env.DB.prepare('SELECT 1 AS linked FROM chat_files WHERE object_key=?').bind(key).first();
        if(!linked)await env.BUCKET.delete(key);
      }catch(e){console.error('Chat file cleanup deferred',e?.name);}
    }
  }
}

export async function downloadChatFile(req,env,v,raw){
  check(v.staff_access&&v.active_format==='brew','Для скачивания нужен доступ сотрудника.',403);
  const seq=Number(raw);
  check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const file=await env.DB.prepare('SELECT f.*,m.topic_id,m.region FROM chat_files f JOIN messages m ON m.seq=f.message_seq WHERE f.message_seq=?').bind(seq).first();
  check(file,'Файл недоступен.',404);
  const topic=await accessibleTopic(env.DB,file.topic_id,v);
  check(topic.region!=='both'||['both',v.region].includes(file.region),'Файл недоступен.',404);
  check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  const verified=await inspectObject(env,{...file,workspace:v.active_format,kind:'chat',mime:'application/octet-stream'});
  const headers={'Content-Type':'application/octet-stream','Content-Length':String(file.size),'X-Content-Type-Options':'nosniff',
    'Cache-Control':'private, no-store','Content-Disposition':"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/'/g,'%27')};
  if(req.method==='HEAD')return new Response(null,{headers});
  const object=await openInspectedObject(env.BUCKET,verified);
  check(object,'Файл недоступен.',404);
  return new Response(object.body,{headers});
}
