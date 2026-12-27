import {movableTopic} from '../topics.js';
import {zipSync} from 'fflate';
import {chatParts,photoLabel} from './chat-album.js';
import {chatAlbumCount,chatFileLimit,chatFileType,chatMediaType,livePhotoPair} from '../chat-files.js';
import {checkNewsWriter} from './news-access.js';
import {ApiError,check,str,token} from './common.js';
import {accessibleTopic} from './conversations.js';
import {assertChatCanPost} from './chat-moderation.js';
import {inspectObject,openInspectedObject,inspectBytes,withFileBudget} from './inspected-files.js';
import {mutate} from './team-data.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {rangeFor} from './media.js';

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
  check(v.staff_access,'Для отправки нужен доступ сотрудника.',403);
  const topic=await accessibleTopic(env.DB,id,v);
  await assertChatCanPost(env.DB,v.id,topic,v.region);
  checkNewsWriter(topic,v);
  const length=Number(req.headers.get('Content-Length')||maxBody);
  check(Number.isSafeInteger(length)&&length>0&&length<=maxBody,'Файл больше 15 МБ.',413);
  return withFileBudget(length*3+1024*1024,()=>saveFileMessage(req,env,v,topic,length));
}
// A lost receipt may be retried after the topic has moved. Validate the
// complete payload through the usual matcher before staging another object.
async function knownUpload(db,topic,message){
  return movableTopic(topic)&&await db.prepare('SELECT 1 FROM messages WHERE token=?').bind(message.token).first();
}

async function saveFileMessage(req,env,v,topic,length){
  const form=await multipart(req,length),files=form.getAll('file');
  check(files.length>=1&&files.length<=chatAlbumCount&&files.every(file=>typeof file?.arrayBuffer==='function'),'Выберите от одного до десяти файлов.');
  if(files.length>1)return saveAlbumMessage(form,files,env,v,topic);
  const file=files[0],name=str(file.name,180);
  check(!/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name),'Измените название файла.');
  check(file.size>0&&file.size<=chatFileLimit,'Размер файла должен быть от 1 байта до 15 МБ.',413);
  const type=chatFileType(name);
  check(type,'Этот формат не поддерживается.',415);
  let values;try{values=JSON.parse(form.get('message'));}catch{throw new ApiError(400,'Не удалось прочитать сообщение.');}
  check(values&&typeof values==='object'&&!Array.isArray(values),'Проверьте сообщение.');
  const message={...values,topic_id:topic.id,token:token(values.token)};
  const storedMedia=Boolean(values.delivery==='media'&&chatMediaType(name));
  if(topic.kind==='direct')check(storedMedia||values.delivery==='device','Обновите приложение перед отправкой файла.',409);
  const ephemeral=topic.kind==='direct'&&!storedMedia;
  if(!ephemeral)check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  const bytes=await file.arrayBuffer();
  const digest=await inspectBytes(name,file.type||'application/octet-stream',bytes);
  if(ephemeral){
    return mutate('message',message,env.DB,v,{device:true,name,size:file.size,mime:type,digest});
  }
  if(await knownUpload(env.DB,topic,message))
    return mutate('message',message,env.DB,v,{retryOnly:true,name,size:file.size,digest});
  const key='chat/'+crypto.randomUUID();
  await env.DB.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
  let keep=false;
  try{
    const stored=await env.BUCKET.put(key,bytes,{httpMetadata:{contentType:'application/octet-stream'}});
    check(stored?.size===file.size,'Не удалось загрузить файл целиком.',503);
    const result=await mutate('message',message,env.DB,v,{key,name,size:file.size,digest});
    keep=Boolean(result.deliver);
    return result;
  }finally{
    // A committed reference wins even if a later read or response failed.
    if(!keep)try{
      await env.DB.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
        SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM chat_files WHERE object_key=?)`).bind(key,key).run();
      await sweepVoiceObjects(env);
    }catch(e){console.error('Chat file cleanup deferred',e?.name);}
  }
}

async function saveAlbumMessage(form,files,env,viewer,topic){
  check(files.reduce((sum,file)=>sum+file.size,0)<=chatFileLimit,'Общий размер фотографий больше 15 МБ.',413);
  check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  let values;try{values=JSON.parse(form.get('message'));}catch{throw new ApiError(400,'Не удалось прочитать сообщение.');}
  check(values&&typeof values==='object'&&!Array.isArray(values),'Проверьте сообщение.');
  const message={...values,topic_id:topic.id,token:token(values.token)},prepared=[];
  const live=livePhotoPair(files);
  for(const [fileIndex,file] of files.entries()){
    const name=str(file.name,180),mime=chatFileType(name);
    check(!/[\\/\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(name),'Измените название файла.');
    check(mime.startsWith('image/')||live&&mime==='video/quicktime','В альбоме допустимы фото или одно фото и одноимённый MOV Live Photo. Ничего не отправлено.',415);
    check(file.size>0&&file.size<=chatFileLimit,'Размер файла должен быть от 1 байта до 15 МБ.',413);
    const bytes=await file.arrayBuffer();let digest;
    try{digest=await inspectBytes(name,file.type||mime,bytes);}catch(error){if(error instanceof ApiError&&error.status===415&&error.code==='unsupported_file_structure')error.fileIndex=fileIndex;throw error;}
    prepared.push({name,mime,size:file.size,digest,bytes,key:'chat/'+crypto.randomUUID()});
  }
  if(live)prepared.sort((a,b)=>Number(a.mime.startsWith('video/'))-Number(b.mime.startsWith('video/')));
  const album=prepared.map(({bytes,...file})=>file);
  if(await knownUpload(env.DB,topic,message))
    return mutate('message',message,env.DB,viewer,{...album[0],album,retryOnly:true});
  await env.DB.batch(prepared.map(file=>env.DB.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(file.key,Date.now()+3600000)));
  try{
    for(const file of prepared){const stored=await env.BUCKET.put(file.key,file.bytes,{httpMetadata:{contentType:'application/octet-stream'}});check(stored?.size===file.size,'Не удалось загрузить фото целиком.',503);}
    return await mutate('message',message,env.DB,viewer,{...album[0],album});
  }finally{
    for(const file of prepared)await env.DB.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
      SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM chat_files WHERE object_key=?) AND NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)`).bind(file.key,file.key,file.key).run();
    await sweepVoiceObjects(env).catch(()=>{});
  }
}

export async function downloadChatFile(req,env,v,raw,preview=false){
  check(v.staff_access,'Для скачивания нужен доступ сотрудника.',403);
  const seq=Number(raw);
  check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const params=new URL(req.url).searchParams;check(params.getAll('part').length<=1,'Неизвестная фотография.');const rawPart=params.get('part');check(rawPart===null||/^[0-9]$/.test(rawPart),'Неизвестная фотография.');const part=rawPart===null?0:Number(rawPart);check(part<chatAlbumCount,'Неизвестная фотография.');
  const file=part?await env.DB.prepare(`SELECT f.name,f.size,f.mime,f.object_key,m.topic_id,m.region,
    json_extract(e.body,'$['||f.position||'].digest') AS digest FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id AND e.kind='chat-album'
    JOIN messages m ON e.id='chat-album:'||m.token WHERE m.seq=? AND f.position=?`).bind(seq,part).first():
    await env.DB.prepare('SELECT f.*,m.topic_id,m.region FROM chat_files f JOIN messages m ON m.seq=f.message_seq WHERE f.message_seq=?').bind(seq).first();
  check(file,'Файл недоступен.',404);
  const topic=await accessibleTopic(env.DB,file.topic_id,v);
  check(topic.region!=='both'||['both',v.region].includes(file.region),'Файл недоступен.',404);
  const type=chatMediaType(file.name);
  if(preview)check(type,'Предпросмотр доступен для фото и видео.',415);
  check(env.BUCKET,'Хранилище файлов временно недоступно.',503);
  if(params.has('album')){
    check(params.getAll('album').length===1&&params.get('album')==='1'&&!preview&&rawPart===null,'Укажите альбом или отдельное фото.');
    const files=await chatParts(env.DB,seq);
    check(files.length>1,'У сообщения нет альбома.');
    return withFileBudget(chatFileLimit*3,async()=>{
      const images={};
      for(const [index,picture] of files.entries()){
        photoLabel(files,index);
        const info=await inspectObject(env,{...picture,workspace:topic.workspace,kind:'chat',mime:'application/octet-stream'});
        const original=await openInspectedObject(env.BUCKET,info);
        const bytes=new Uint8Array(await new Response(original.body).arrayBuffer());
        check(bytes.length===picture.size,'Не удалось получить фото целиком.',503);
        images[String(index+1).padStart(2,'0')+'-photo.'+picture.name.split('.').at(-1).toLowerCase()]=bytes;
      }
      const zip=zipSync(images,{level:0});
      return new Response(req.method==='HEAD'?null:zip,{headers:{'Content-Type':'application/zip',
        'Content-Disposition':'attachment; filename="okta-photos-'+seq+'.zip"','Content-Length':String(zip.length),
        'X-Content-Type-Options':'nosniff','Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin'}});
    });
  }
  const verified=await inspectObject(env,{...file,workspace:topic.workspace,kind:'chat',mime:'application/octet-stream'});
  const headers={'Content-Type':preview?type:'application/octet-stream','X-Content-Type-Options':'nosniff',
    'Cache-Control':'private, no-store','Cross-Origin-Resource-Policy':'same-origin','Accept-Ranges':'bytes',
    'Content-Disposition':preview?'inline':"attachment; filename*=UTF-8''"+encodeURIComponent(file.name).replace(/'/g,'%27')};
  const rawRange=req.headers.get('Range'),range=rawRange&&rangeFor(rawRange,file.size);
  if(rawRange&&!range)return new Response(null,{status:416,headers:{...headers,'Content-Range':'bytes */'+file.size}});
  headers['Content-Length']=String(range?.length??file.size);
  if(range)headers['Content-Range']='bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+file.size;
  const response={status:range?206:200,headers};
  if(req.method==='HEAD')return new Response(null,response);
  const object=await openInspectedObject(env.BUCKET,verified,range||undefined);
  check(object,'Файл недоступен.',404);
  return new Response(object.body,response);
}
