import {formatActor,formatActorArgs} from './format-rights.js';
import {checkedUploadSet} from './material-upload-guard.js';
import {mediaEnvironment} from './segmented-bucket.js';
import {documentWriterWhere,documentWriterArgs,materialBody,requireMaterialWriter,materialWriterWhere,materialWriterArgs} from './material-access.js';
import {inspectObject,openInspectedObject,forgetInspections,inspectBytes,withFileBudget} from './inspected-files.js';
import {validateFileDeclaration} from './file-safety.js';
import {trainingWorkplace,prepWorkplace} from "../internal-workplaces.js";
import {canDo,isLeader,canParticipate,materialAreas,canEditTraining} from '../roles.js';
import { validDay } from '../shared.js';
import { sections,invoicePayments,workAreas,maxFiles,collectionFileLimit,allowedFile,avatarImageLimit } from '../collections.js';
import {screenshotNames} from '../support.js';
import {groupCreator,accessibleTopic,chatMember,chatRoomAccess} from './conversations.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {multipart} from './chat-files.js';
import { ApiError,check,changes,str,pick,list,sha256 } from './common.js';

const invoicePoint=`((workspace='brew' AND branch='${trainingWorkplace.id}') OR EXISTS(
  SELECT 1 FROM venues point WHERE point.workspace=board_entries.workspace AND point.id=board_entries.branch
    AND (point.tasks_only=0 OR point.workspace='brew' AND point.id='${prepWorkplace.id}')))`;
export function uuid(value) {
  check(typeof value==='string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value),'Неизвестный идентификатор.');
  return value.toLowerCase();
}
export function canPublish(viewer,kind,area){
  if(kind==='training-files')kind='training';
  if(kind==='guide-media')return requireMaterialWriter(viewer,area,'guide');
  if(kind==='writeoff'){
    check(canParticipate(viewer),'Для вашей должности доступен только просмотр.',403);return;
  }
  if(kind==='training')check(materialAreas(viewer,'training').includes(area),'Уроки этого направления закрыты для вашей роли.',403);
  const key={training:'training.publish',invoices:'invoices.upload'}[kind];
  check(canDo(viewer,key,kind==='training'?area:undefined),'Публикация в этом разделе закрыта для вашей роли.',403);
}
function normalized(b,viewer) {
  const kind=pick(b.kind,sections), id=uuid(b.id);
  // The collection discriminator stores the department for lessons and the payment
  // status for invoices. Historical invoices have no recorded payment status.
  const area=kind==='training'?pick(b.area,workAreas):b.payment;
  canPublish(viewer,kind,area);
  if(kind==='invoices')check(typeof area==='string'&&Object.hasOwn(invoicePayments,area),'Выберите статус оплаты накладной.');
  const branch=kind==='training'?'':str(b.branch,50);
  check(kind==='training'||viewer.locations?.some(b=>b.id===branch),'Выберите точку для накладных.');
  const day=str(b.day,10);check(validDay(day),'Выберите дату.');
  const title=str(b.title,120,kind==='training'), body=kind==='training'?materialBody(b.body,16000,true):str(b.body,16000,false);
  check(Array.isArray(b.files)&&b.files.length<=maxFiles,'Можно добавить до восьми файлов.');
  check(!b.files.length||kind==='invoices'||isLeader(viewer),'Сотрудники могут загружать файлы в чатах и накладных.',403);
  const files=normalizeAttachments(kind,b.files);
  check(kind==='training' ? body||files.length : files.length>0, kind==='training'?'Напишите текст урока или добавьте файл.':'Добавьте хотя бы один файл.');
  return {id,kind,area,branch,day,title,body,files};
}
export function normalizeAttachments(kind,input){
  const files=input.map((f,position)=>{
    check(f && typeof f==='object','Проверьте вложения.');
    validateFileDeclaration(f.name,f.mime);
    check(allowedFile(kind,f.mime),'Этот формат файла не поддерживается.',415);
    check(Number.isSafeInteger(f.size)&&f.size>0&&f.size<=collectionFileLimit(kind,f.mime),'Проверьте размер файла.',413);
    return {id:uuid(f.id),name:str(f.name,200),mime:f.mime,size:f.size,position};
  });
  check(new Set(files.map(f=>f.id)).size===files.length,'Файл указан дважды.');
  return files;
}
export async function beginEntry(value,env,v,ctx,verified=null) {
  await env.DB.prepare("UPDATE board_entries SET status='discarded' WHERE id IN (SELECT id FROM board_entries WHERE status='draft' AND created_at<? LIMIT 4)").bind(Date.now()-2*86400000).run().catch(()=>{});
  const cleanup=clearDiscarded(env).catch(()=>{});
  if(ctx?.waitUntil)ctx.waitUntil(cleanup);else await cleanup;
  const {id,kind,area,branch,day,title,body,files}=value;
  check(!files.length||env.BUCKET,'Файловое хранилище временно недоступно.',503);
  const signature=await sha256(JSON.stringify(value)), db=env.DB;
  const insert=db.prepare("INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,?,?,?,?,?,?,?,?,'draft',?,?) ON CONFLICT(id) DO NOTHING")
    .bind(id,kind,area,branch,day,title,body,v.id,Date.now(),signature,v.active_format);
  const add=files.map(f=>db.prepare("INSERT INTO board_uploads(id,entry_id,position,name,mime,size) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM board_entries WHERE id=? AND author=? AND signature=? AND workspace=? AND status='draft') ON CONFLICT(id) DO NOTHING")
    .bind(f.id,id,f.position,f.name,f.mime,f.size,id,v.id,signature,v.active_format));
  const results=await db.batch([insert,...add,db.prepare('SELECT author,signature,status,workspace FROM board_entries WHERE id=?').bind(id),db.prepare('SELECT * FROM board_uploads WHERE entry_id=?').bind(id)]);
  const row=results.at(-2).results[0], uploads=results.at(-1).results;
  check(row?.author===v.id && row.workspace===v.active_format && row.signature===signature && ['draft','ready'].includes(row.status) && uploads.length===files.length,'Эта загрузка изменилась. Откройте новую форму.',409);
  for(const f of uploads)if(f.object_key){await inspectObject(env,{...f,kind,workspace:v.active_format});verified?.push(f);}
  return {id,ready:row.status==='ready',uploaded:uploads.filter(f=>f.object_key).map(f=>f.id)};
}
const discardedCleanups=new WeakMap();
function clearDiscarded(env){
  const db=env.DB;
  if(discardedCleanups.has(db))return discardedCleanups.get(db);
  const pending=removeDiscarded(env).finally(()=>discardedCleanups.delete(db));
  discardedCleanups.set(db,pending);
  return pending;
}
async function removeDiscarded(env) {
  const db=env.DB;
  const old=await list(db.prepare("SELECT id FROM board_entries WHERE status='discarded' LIMIT 4"));
  for(const {id} of old){
    const files=await list(db.prepare('SELECT object_key FROM board_uploads WHERE entry_id=? AND object_key IS NOT NULL').bind(id));
    if(files.length){if(!env.BUCKET)continue;const keys=files.map(f=>f.object_key);await env.BUCKET.delete(keys);await forgetInspections(db,keys);}
    await db.batch([
      db.prepare(`UPDATE voice_object_cleanup SET collect_after=0 WHERE EXISTS(
        SELECT 1 FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
        WHERE e.id=? AND e.status='discarded'
          AND voice_object_cleanup.object_key>='files/'||f.id||'/'
          AND voice_object_cleanup.object_key<'files/'||f.id||'0')`).bind(id),
      db.prepare("DELETE FROM board_entries WHERE id=? AND status='discarded'").bind(id)
    ]);
  }
}
export async function collectionChange(action,b,env,v,ctx) {
  if(action==='cancel-upload'){
    const id=uuid(b.id);
    const [canceled]=await env.DB.batch([
      env.DB.prepare("UPDATE board_entries SET status='discarded' WHERE id=? AND author=? AND workspace=? AND status='draft' AND kind IN ('training','guide-media','invoices','writeoff','training-files')").bind(id,v.id,v.active_format),
      // Invalidate pending direct PUT leases before the canceled manifest is
      // removed; recreating the same IDs must not revive an old attempt.
      env.DB.prepare(`UPDATE voice_object_cleanup SET collect_after=0 WHERE EXISTS(
        SELECT 1 FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
        WHERE e.id=? AND e.author=? AND e.workspace=? AND e.status='discarded'
          AND e.kind IN ('training','guide-media','invoices','writeoff','training-files')
          AND voice_object_cleanup.object_key>='files/'||f.id||'/'
          AND voice_object_cleanup.object_key<'files/'||f.id||'0')`).bind(id,v.id,v.active_format)
    ]);
    if(canceled.meta.changes)await clearDiscarded(env);return {id};
  }
  if(action==='begin'){
    return beginEntry(normalized(b,v),env,v,ctx);
  }
  const id=uuid(b.id), db=env.DB;
  if(action==='edit'){
    check(Object.keys(b).every(key=>['id','version','title','body'].includes(key)),'Можно изменить только заголовок и текст урока.');
    const entry=await db.prepare("SELECT area,signature FROM board_entries WHERE id=? AND workspace=? AND kind='training' AND status='ready'").bind(id,v.active_format).first();
    check(entry,'Урок не найден.',404);
    check(canEditTraining(v,entry.area),'Редактирование урока этого направления закрыто.',403);
    check(typeof b.version==='string'&&b.version===entry.signature,'Урок изменился. Откройте актуальную версию.',409);
    const title=str(b.title,120),body=materialBody(b.body,16000,true);
    check(body||await db.prepare('SELECT 1 FROM board_uploads WHERE entry_id=?').bind(id).first(),'Добавьте текст урока.');
    const version=crypto.randomUUID();
    const saved=await db.prepare("UPDATE board_entries SET title=?,body=?,signature=? WHERE id=? AND workspace=? AND kind='training' AND status='ready' AND area=? AND signature=? AND "+materialWriterWhere).bind(title,body,version,id,v.active_format,entry.area,b.version,...materialWriterArgs(v)).run();
    check(saved.meta.changes===1,'Урок или права изменились. Обновите раздел.',409);
    return {id,version};
  }
  const entry=await db.prepare('SELECT author,status,kind,area,branch FROM board_entries WHERE id=? AND workspace=?').bind(id,v.active_format).first();
  check(entry&&(Object.hasOwn(sections,entry.kind)||entry.kind==='writeoff'&&action==='publish'),'Запись не найдена.',404);
  if(entry.kind==='invoices'&&['remove','restore','publish'].includes(action)){
    check(v.locations.some(place=>place.id===entry.branch),'Точка накладной недоступна.',404);
    const restore=action==='restore',publish=action==='publish';
    if(restore)check(v.is_owner,'Восстановление доступно владельцу.',403);
    if(publish)check(entry.author===v.id&&['draft','ready'].includes(entry.status),'Загрузка недоступна.',409);
    if(entry.status==='draft'&&!publish)check(!restore&&entry.author===v.id,'Черновик недоступен.',403);
    if(entry.status!=='draft'&&!publish){
      const from=restore?'invoice-archive':'ready',to=restore?'ready':'invoice-archive';
      check([from,to].includes(entry.status),'Эта запись больше недоступна.',409);
      const [change]=await db.batch([
        db.prepare(`UPDATE board_entries SET status=? WHERE id=? AND workspace=? AND kind='invoices' AND status=? AND branch=?
          AND ${invoicePoint} AND ${formatActor}`).bind(to,id,v.active_format,from,entry.branch,...formatActorArgs(v)),
        db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
          SELECT ?,'invoice-history',?,id,day,'','',?,?,'ready',signature,workspace FROM board_entries WHERE id=? AND changes()=1`)
          .bind('invoice-history:'+crypto.randomUUID(),action,v.id,Date.now(),id)
      ]);
      if(!changes(change))check(await db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND workspace=? AND kind='invoices' AND status=? AND branch=? AND ${invoicePoint} AND ${formatActor}`)
        .bind(id,v.active_format,to,entry.branch,...formatActorArgs(v)).first(),'Запись или права изменились. Откройте раздел заново.',403);
      return {id};
    }
  }
  if(action==='publish'){
    check(['draft','ready'].includes(entry.status),'Эта запись больше недоступна.',409);
    check(entry.author===v.id,'Нет доступа к этой загрузке.',403);
    canPublish(v,entry.kind,entry.area);
    if(entry.kind==='invoices'&&entry.status==='draft')check(Object.hasOwn(invoicePayments,entry.area),'Для этой загрузки укажите оплату в новой форме.',409);
    if(entry.kind==='training'&&!isLeader(v))check(!await db.prepare('SELECT 1 FROM board_uploads WHERE entry_id=? LIMIT 1').bind(id).first(),'Публикация вложений доступна руководству.',403);
    const files=await list(db.prepare('SELECT * FROM board_uploads WHERE entry_id=?').bind(id));
    for(const f of files){
      check(f.object_key,'Дождитесь загрузки всех файлов.',409);
      await inspectObject(env,{...f,kind:entry.kind,workspace:v.active_format});
    }
    if(entry.status==='ready')return {id};
    await db.prepare(`UPDATE board_entries SET status='ready' WHERE id=? AND status='draft' AND NOT EXISTS(SELECT 1 FROM board_uploads WHERE entry_id=? AND object_key IS NULL)
      AND (kind<>'invoices' OR (author=? AND workspace=? AND ${invoicePoint} AND ${formatActor}))`).bind(id,id,v.id,v.active_format,...formatActorArgs(v)).run();
    check(await db.prepare("SELECT id FROM board_entries WHERE id=? AND status='ready'").bind(id).first(),'Дождитесь загрузки всех файлов.',409);
    return {id};
  }
  if(action==='remove'){
    const protectedLesson=entry.kind==='training'&&entry.status!=='draft';
    check(protectedLesson?v.is_owner:entry.author===v.id&&canParticipate(v)||canDo(v,'entries.moderate')||v.is_owner,
      protectedLesson?'Удалять обучение может только владелец.':'Удалить запись может автор или руководитель.',403);
    const removed=await db.prepare(`UPDATE board_entries SET status='discarded' WHERE id=? AND workspace=? AND ${formatActor}
      AND (kind<>'invoices' OR status='draft' AND author=?) AND (kind<>'training' OR status='draft' OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?))`).bind(id,v.active_format,...formatActorArgs(v),v.id,v.id).run();
    check(removed.meta.changes,'Запись или права изменились. Откройте раздел заново.',403);
    await clearDiscarded(env).catch(()=>{});
    return {id};
  }
  throw new ApiError(404,'Действие не найдено.');
}
export async function uploadFile(req,env,v,id) {
  const db=env.DB,bucket=env.BUCKET;check(bucket,'Файловое хранилище недоступно.',503);
  const fileId=uuid(id),key='files/'+fileId+'/'+crypto.randomUUID(),expires=Date.now()+3600000;
  // Read the manifest and register its lease in one transaction. Cancellation
  // cannot remove/recreate an identical manifest between these two operations.
  const [snapshot,registration,lease]=await db.batch([
    db.prepare('SELECT f.*,e.author,e.status,e.kind,e.area,e.signature AS entry_signature FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE f.id=? AND e.workspace=?').bind(fileId,v.active_format),
    db.prepare(`INSERT INTO voice_object_cleanup(object_key,collect_after)
      SELECT ?,? FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
      WHERE f.id=? AND f.object_key IS NULL AND e.author=? AND e.workspace=? AND e.status='draft'
        AND e.kind IN ('training','guide-media','invoices','writeoff','training-files')`).bind(key,expires,fileId,v.id,v.active_format),
    db.prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=?').bind(key)
  ]);
  const f=snapshot.results[0];
  let linked=false;
  try{
    check(f&&(Object.hasOwn(sections,f.kind)||['guide-media','writeoff','training-files'].includes(f.kind))&&f.author===v.id&&['draft','ready'].includes(f.status),'Файл недоступен.',404);
    canPublish(v,f.kind,f.area);
    check(!['training','training-files'].includes(f.kind)||isLeader(v),'Загрузка файлов в этом разделе доступна руководству.',403);
    if(f.object_key){await inspectObject(env,{...f,kind:f.kind==='training-files'?'training':f.kind,workspace:v.active_format});return {id:f.id};}
    check(f.status==='draft'&&req.body,'Загрузка уже закрыта.',409);
    check(!req.headers.has('Content-Length')||Number(req.headers.get('Content-Length'))===f.size,'Размер файла изменился.',400);
    check(registration.meta.changes===1&&lease.results.length===1,'Загрузка отменена или изменилась.',409);
    let received=0;
    const fixed=typeof FixedLengthStream==='function';
    const stream=fixed?new FixedLengthStream(f.size):new TransformStream({
      transform(chunk,controller){
        received+=chunk.byteLength;
        check(received<=f.size,'Размер файла превышает заявленный.',413);
        controller.enqueue(chunk);
      },
      flush(){check(received===f.size,'Не удалось получить файл целиком.',400);}
    });
    const transfer=new AbortController();
    const putting=Promise.resolve().then(()=>bucket.put(key,stream.readable,{httpMetadata:{contentType:f.mime},...!fixed&&{declaredSize:f.size}}));
    const piping=req.body.pipeTo(stream.writable,{signal:transfer.signal});
    let stored;
    try{[stored]=await Promise.all([putting,piping]);}
    catch(error){
      transfer.abort(error);
      // PUT may have failed before taking a reader; release stream backpressure.
      await Promise.allSettled([stream.readable.cancel(error)]);
      // A stream can reject before PUT settles. Do not collect its key while a
      // late PUT can still create an object after the deletion has completed.
      await Promise.allSettled([putting,piping]);
      throw error;
    }
    check(stored?.size===f.size,'Не удалось получить файл целиком.',400);
    await inspectObject(env,{...f,kind:f.kind==='training-files'?'training':f.kind,object_key:key,workspace:v.active_format});
    const [attached]=await db.batch([
      db.prepare(`UPDATE board_uploads SET object_key=? WHERE id=? AND entry_id=? AND object_key IS NULL
        AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND status='draft' AND author=? AND workspace=? AND signature=?)
        AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after=?
          AND collect_after>(julianday('now')-2440587.5)*86400000)`)
        .bind(key,f.id,f.entry_id,f.entry_id,v.id,v.active_format,f.entry_signature,key,expires),
      db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM board_uploads WHERE id=? AND object_key=?)').bind(key,f.id,key)
    ]);
    linked=Boolean(attached.meta.changes);
    if(!linked){
      const winner=await db.prepare(`SELECT f.object_key FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
        WHERE f.id=? AND f.entry_id=? AND e.author=? AND e.workspace=? AND e.signature=? AND e.status IN ('draft','ready')`).bind(f.id,f.entry_id,v.id,v.active_format,f.entry_signature).first('object_key');
      check(winner,'Загрузка отменена, истекла или изменилась.',409);
    }
    return {id:f.id};
  }finally{
    if(registration.meta.changes&&!linked)try{
      // A committed reference wins even when the commit response was lost.
      // Failed deletion keeps this key in the durable queue for a later sweep.
      // A distinct due stamp prevents an earlier collector (expired lease or
      // cancellation's zero) from erasing this post-PUT deletion request.
      const due=Math.min(Date.now(),expires-1);
      await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,? WHERE NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)').bind(key,due,key).run();
      await sweepVoiceObjects(env);
    }catch(error){console.warn('Pending file upload cleanup',error?.name);}
  }
}
export async function collectionQuery(db,params,v) {
  const branches=v.locations;
  const kind=pick(params.kind,sections), conditions=["e.status='ready'",'e.kind=?','e.workspace=?'], args=[kind,v.active_format];
  if(kind==='training'){
    const allowed=materialAreas(v,'training');
    check(!params.area||allowed.includes(params.area),'Уроки этого направления закрыты для вашей роли.',403);
    conditions.push('e.area IN (SELECT value FROM json_each(?))');args.push(JSON.stringify(allowed));
  }
  if(params.area){check(kind==='training','Неверный раздел.');conditions.push('e.area=?');args.push(pick(params.area,workAreas));}
  check(!params.city,'Неверный фильтр раздела.');
  if(params.branch||kind==='invoices'){check(kind!=='training'&&branches.some(b=>b.id===params.branch),'Выберите точку для накладных.');conditions.push('e.branch=?');args.push(params.branch);}
  let days=[];
  if(kind==='invoices'){
    check(validDay(params.day),'Выберите день.');
    if(!params.cursor)days=await list(db.prepare("SELECT day,COUNT(*) count FROM board_entries WHERE kind='invoices' AND branch=? AND workspace=? AND status='ready' GROUP BY day ORDER BY day DESC LIMIT 31").bind(params.branch,v.active_format));
    conditions.push('e.day=?');args.push(params.day);
  }
  if(params.cursor){
    const [stamp,id]=String(params.cursor).split('.');
    check(/^\d{10,16}$/.test(stamp),'Неизвестная страница.');uuid(id);
    conditions.push('(e.created_at<? OR (e.created_at=? AND e.id<?))');args.push(Number(stamp),Number(stamp),id);
  }
  const rows=await list(db.prepare('SELECT e.id,e.kind,e.area,e.branch,e.day,e.title,e.body,e.author,e.created_at,CASE WHEN e.kind=\'training\' THEN e.signature END version,m.name AS author_name FROM board_entries e JOIN members m ON m.id=e.author WHERE '+conditions.join(' AND ')+' ORDER BY e.created_at DESC,e.id DESC LIMIT 25').bind(...args));
  const entries=rows.slice(0,24);
  if(kind==='invoices')for(const entry of entries){entry.payment=Object.hasOwn(invoicePayments,entry.area)?entry.area:null;entry.area='';}
  await attachFiles(db,entries);
  const last=entries.at(-1);
  return {entries,days,cursor:rows.length>24?last.created_at+'.'+last.id:null};
}
export async function attachFiles(db,entries) {
  let uploads=[];
  if(entries.length)uploads=await list(db.prepare('SELECT id,entry_id,name,mime,size FROM board_uploads WHERE entry_id IN ('+entries.map(()=>'?').join(',')+') ORDER BY position').bind(...entries.map(e=>e.id)));
  for(const entry of entries)entry.files=uploads.filter(f=>f.entry_id===entry.id);
}
export async function attachmentRecord(db,id,workspace) {
  const file=await db.prepare("SELECT f.*,e.kind,e.area,e.workspace,e.branch FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE f.id=? AND e.workspace=? AND e.status='ready' AND (e.kind IN ('training','invoices','writeoff') OR e.kind='guide-media' AND EXISTS(SELECT 1 FROM materials m WHERE m.id=e.branch AND m.workspace=e.workspace AND m.kind='guide')) AND f.object_key IS NOT NULL").bind(uuid(id),workspace).first();
  check(file,'Файл не найден.',404);return file;
}
export function rangeFor(header,size) {
  const match=/^bytes=(\d*)-(\d*)$/.exec(header);
  if(!match||(!match[1]&&!match[2]))return null;
  const start=match[1]?Number(match[1]):Math.max(0,size-Number(match[2])),end=match[1]&&match[2]?Math.min(Number(match[2]),size-1):size-1;
  return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&start<=end&&start<size ? {offset:start,length:end-start+1} : null;
}
export async function serveUpload(req,env,id,workspace,known) {
  env=mediaEnvironment(env);
  const f=known||await attachmentRecord(env.DB,id,workspace);
  check(env.BUCKET,'Файловое хранилище недоступно.',503);
  const verified=await inspectObject(env,f);
  const header=req.headers.get('Range'),range=header?rangeFor(header,f.size):null;
  if(header&&!range)return new Response(null,{status:416,headers:{'Content-Range':'bytes */'+f.size,'Cache-Control':'no-store'}});
  const headers={'Content-Type':f.mime,'Content-Length':String(range?.length||f.size),'Accept-Ranges':'bytes','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff',
    'Content-Disposition':(new URL(req.url).searchParams.has('download')||f.mime.startsWith('application/vnd.openxmlformats-officedocument.')?'attachment':'inline')+"; filename*=UTF-8''"+encodeURIComponent(f.name).replace(/'/g,'%27')};
  if(range)headers['Content-Range']='bytes '+range.offset+'-'+(range.offset+range.length-1)+'/'+f.size;
  if(req.method==='HEAD')return new Response(null,{status:range?206:200,headers});
  const object=await openInspectedObject(env.BUCKET,verified,range);
  check(object,'Файл недоступен.',404);return new Response(object.body,{status:range?206:200,headers});
}

async function saveGuideFormMedia(env,viewer,materialId,input,ctx){
  const db=env.DB,data=input.materialData;
  check(data&&typeof data==='object'&&data.id===materialId&&data.kind==='guide'&&!data.file,'Проверьте данные инструкции.');
  requireMaterialWriter(viewer,data.area,'guide');
  const guide=await db.prepare('SELECT id,area,kind,version FROM materials WHERE id=? AND workspace=?').bind(str(materialId,90),viewer.active_format).first();
  if(data.edit){check(guide&&guide.kind==='guide','Инструкция недоступна.',404);requireMaterialWriter(viewer,guide.area,'guide');}
  check(Array.isArray(input.files)&&input.files.length>0&&input.files.length<=maxFiles,'Выберите от одного до восьми файлов.');
  const draft={id:uuid(input.id),kind:'guide-media',area:data.area,branch:materialId,day:'',title:'',body:JSON.stringify(data),files:normalizeAttachments('guide-media',input.files)};
  const prior=await db.prepare("SELECT status FROM board_entries WHERE id=? AND author=? AND workspace=? AND kind='guide-media'").bind(draft.id,viewer.id,viewer.active_format).first();
  if(prior?.status!=='ready')check(data.edit?Number.isInteger(data.version)&&guide.version===data.version:!guide,'Материал изменился. Откройте актуальную версию.',409);
  const verified=[];
  const ready=await beginEntry(draft,env,viewer,ctx,verified);
  if(input.action==='begin-form')return ready;
  check(input.action==='save-form','Неизвестное действие.');
  if(ready.ready){const stored=await db.prepare('SELECT version FROM materials WHERE id=? AND workspace=?').bind(materialId,viewer.active_format).first();check(stored,'Инструкция недоступна.',404);return {id:materialId,version:stored.version};}
  check(ready.uploaded.length===draft.files.length,'Дождитесь загрузки всех файлов.',409);
  // beginEntry re-inspects each exact stored object. Parent and attachment visibility
  // change together only after all uploads pass and the material ACL/version is rechecked.
  const {saveMaterial}=await import('./team-data.js');
  return saveMaterial(db,viewer,data,{id:draft.id,files:verified,signature:await sha256(JSON.stringify(draft))});
}
export async function guideMedia(env,viewer,materialId,input,ctx){
  if(['begin-form','save-form'].includes(input?.action))return saveGuideFormMedia(env,viewer,materialId,input,ctx);
  const db=env.DB;
  const guide=await db.prepare("SELECT id,area FROM materials WHERE id=? AND workspace=? AND kind='guide'").bind(str(materialId,90),viewer.active_format).first();
  check(guide,'Инструкция не найдена.',404);
  if(!input){
    return {files:await list(db.prepare(`SELECT f.id,f.name,f.mime,f.size FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id
      WHERE e.workspace=? AND e.kind='guide-media' AND e.branch=? AND e.status='ready' ORDER BY e.created_at,f.position`).bind(viewer.active_format,guide.id))};
  }
  requireMaterialWriter(viewer,guide.area,'guide');
  const id=uuid(input.id);
  if(input.action==='begin'){
    check(Array.isArray(input.files)&&input.files.length>0&&input.files.length<=maxFiles,'Выберите от одного до восьми файлов.');
    const files=normalizeAttachments('guide-media',input.files);
    return beginEntry({id,kind:'guide-media',area:guide.area,branch:guide.id,day:'',title:'',body:'',files},env,viewer,ctx);
  }
  check(input.action==='publish','Неизвестное действие.');
  let guard=`id=? AND kind='guide-media' AND branch=? AND workspace=? AND author=? AND area=?
    AND EXISTS(SELECT 1 FROM materials m WHERE m.id=board_entries.branch AND m.workspace=board_entries.workspace AND m.kind='guide' AND m.area=board_entries.area)
    AND ${documentWriterWhere}`;
  const args=[id,guide.id,viewer.active_format,viewer.id,guide.area,...documentWriterArgs(viewer)];
  const current=await db.prepare('SELECT status FROM board_entries WHERE '+guard).bind(...args).first();
  check(current&&['draft','ready'].includes(current.status),'Загрузка недоступна.',404);
  const files=await list(db.prepare('SELECT * FROM board_uploads WHERE entry_id=?').bind(id));
  check(files.length&&files.every(f=>f.object_key),'Дождитесь загрузки всех файлов.',409);
  for(const file of files)await inspectObject(env,{...file,workspace:viewer.active_format,kind:'guide-media'});
  const checked=checkedUploadSet(id,files);guard+=' AND '+checked.sql;args.push(...checked.args);
  const [written,stored]=await db.batch([db.prepare("UPDATE board_entries SET status='ready' WHERE status='draft' AND "+guard).bind(...args),
    db.prepare('SELECT status FROM board_entries WHERE '+guard).bind(...args)]);
  check(written.meta.changes||stored.results[0]?.status==='ready','Инструкция или права изменились.',409);
  return {id};
}

const avatarEntry=(kind,target)=>'avatar:'+kind+':'+target;
async function avatarTarget(db,v,kind,id){
  check(v.staff_access,'Аватары доступны сотрудникам.',403);
  if(kind==='profile')return {target:v.id,entry:avatarEntry(kind,v.id),entryKind:'profile-avatar',workspace:v.active_format,guard:'1=1',args:[]};
  const topic=await accessibleTopic(db,str(id,100),v);
  check(topic.kind==='private_group'&&topic.creator_id===v.id,'Фотографию личной группы меняет её создатель.',403);
  return {target:topic.id,entry:avatarEntry(kind,topic.id),entryKind:'group-avatar',workspace:topic.workspace,
    guard:`EXISTS(SELECT 1 FROM topics t JOIN members p ON p.id=?
      WHERE t.id=? AND t.kind='private_group' AND ${groupCreator('t')}=p.id AND ${chatRoomAccess})`,args:[v.id,topic.id]};
}
const readAvatar=(db,entry,entryKind)=>db.prepare(`SELECT e.id,e.author,e.title storage_id,e.created_at version,e.signature digest,e.workspace,
  u.id upload_id,u.object_key,u.mime,u.size,u.name FROM board_entries e
  LEFT JOIN board_uploads u ON u.entry_id=e.id AND u.position=0 WHERE e.id=? AND e.kind=? AND e.status='ready'`).bind(entry,entryKind).first();
async function storeAvatar(env,v,target,version,file,remove){
  const db=env.DB,current=await readAvatar(db,target.entry,target.entryKind);
  check(!current||current.author===v.id&&current.storage_id,'Аватар изменился. Обновите страницу.',409);
  const currentVersion=Number(current?.version||0);
  const same=row=>file?row?.object_key&&row.digest===file.digest:remove?row&&!row.object_key:false;
  if(same(current)&&(currentVersion===version||currentVersion===version+1))return {version:currentVersion};
  if(remove&&!current){check(version===0,'Аватар уже изменился. Обновите страницу.',409);return {version:0};}
  check(currentVersion===version,'Аватар уже изменился. Обновите страницу.',409);
  let storageId=current?.storage_id;
  if(!storageId){
    const hash=await sha256('okta-desk:avatar-storage:'+target.entry);
    storageId=hash.slice(0,8)+'-'+hash.slice(8,12)+'-'+hash.slice(12,16)+'-'+hash.slice(16,20)+'-'+hash.slice(20,32);
  }
  const key=file?'files/'+storageId+'/'+crypto.randomUUID():null;
  let keep=false;
  try{
    if(file){
      check(env.BUCKET,'Хранилище фотографий временно недоступно.',503);
      await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
      const stored=await env.BUCKET.put(key,file.bytes,{httpMetadata:{contentType:file.mime}});
      check(stored?.size===file.bytes.byteLength&&stored.version&&stored.etag,'Не удалось сохранить фотографию целиком.',503);
    }
    const digest=file?.digest||'',nextVersion=version+1;
    const entryWrite=current?db.prepare(`UPDATE board_entries SET created_at=created_at+1,signature=?
      WHERE id=? AND kind=? AND author=? AND created_at=? AND ${target.guard}
      AND EXISTS(SELECT 1 FROM board_uploads u WHERE u.entry_id=board_entries.id AND u.position=0)`)
      .bind(digest,target.entry,target.entryKind,v.id,version,...target.args):
      db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
        SELECT ?,?,'all',?,'',?,'',?,1,'ready',?,? WHERE ${target.guard} ON CONFLICT(id) DO NOTHING`)
        .bind(target.entry,target.entryKind,target.target,storageId,v.id,digest,target.workspace,...target.args);
    const uploadWrite=file?(current?db.prepare(`UPDATE board_uploads SET object_key=?,mime=?,size=?,name=?
        WHERE entry_id=? AND position=0 AND object_key IS ? AND EXISTS(SELECT 1 FROM board_entries e WHERE e.id=? AND e.created_at=? AND e.signature=?)`)
        .bind(key,file.mime,file.bytes.byteLength,file.name,target.entry,current.object_key,target.entry,nextVersion,digest):
      db.prepare(`INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
        SELECT ?,?,0,?,?,?,? WHERE EXISTS(SELECT 1 FROM board_entries e WHERE e.id=? AND e.created_at=1 AND e.signature=?)
        ON CONFLICT(id) DO NOTHING`)
        .bind(storageId,target.entry,file.name,file.mime,file.bytes.byteLength,key,target.entry,digest)):
      db.prepare(`UPDATE board_uploads SET object_key=NULL WHERE entry_id=? AND position=0
        AND EXISTS(SELECT 1 FROM board_entries e WHERE e.id=? AND e.created_at=? AND e.signature='')`)
        .bind(target.entry,target.entry,nextVersion);
    const statements=[entryWrite,uploadWrite];
    if(current?.object_key){
      statements.push(db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0
        WHERE EXISTS(SELECT 1 FROM board_entries e WHERE e.id=? AND e.created_at=?)`).bind(current.object_key,target.entry,nextVersion));
      statements.push(db.prepare(`DELETE FROM file_inspections WHERE object_key=? AND EXISTS
        (SELECT 1 FROM board_entries e WHERE e.id=? AND e.created_at=?)`).bind(current.object_key,target.entry,nextVersion));
    }
    if(file)statements.push(db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM board_uploads WHERE entry_id=? AND object_key=?)').bind(key,target.entry,key));
    const [written]=await db.batch(statements);
    const stored=await readAvatar(db,target.entry,target.entryKind);
    if(!changes(written)){
      check(stored&&same(stored)&&[version,version+1].includes(Number(stored.version)),'Аватар уже изменился. Обновите страницу.',409);
      keep=Boolean(key&&stored.object_key===key);return {version:Number(stored.version)};
    }
    check(stored&&Number(stored.version)===nextVersion&&(file?stored.object_key===key:!stored.object_key),'Не удалось подтвердить сохранение аватара.',503);
    keep=Boolean(key&&stored.object_key===key);
    if(current?.object_key)await sweepVoiceObjects(env).catch(()=>{});
    return {version:nextVersion};
  }finally{
    if(key&&!keep)try{
      await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)').bind(key,key).run();
      await sweepVoiceObjects(env);
    }catch{console.warn('Pending avatar cleanup');}
  }
}
export async function saveAvatar(req,env,v){
  const limit=avatarImageLimit+65536,declared=req.headers.get('Content-Length');
  if(declared!==null)check(Number.isSafeInteger(Number(declared))&&Number(declared)>0&&Number(declared)<=limit,'Фотография должна быть до 1 МБ.',413);
  return withFileBudget((declared===null?limit:Number(declared))*3+1048576,async()=>{
    const form=await multipart(req,limit);
    check([...form.keys()].every(key=>['kind','id','version','file','remove'].includes(key)),'Проверьте данные фотографии.');
    const kind=form.get('kind');check(kind==='profile'||kind==='group','Неизвестный тип аватара.');
    const targetId=form.get('id');check(kind==='group'||targetId===null||targetId===v.id,'Менять можно только свою фотографию.',403);
    const target=await avatarTarget(env.DB,v,kind,targetId);
    const raw=form.get('version');check(typeof raw==='string'&&/^\d{1,15}$/.test(raw),'Обновите фотографию.');
    const version=Number(raw);check(Number.isSafeInteger(version)&&version>=0,'Обновите фотографию.');
    const remove=form.get('remove');check(remove===null||remove==='1','Проверьте удаление фотографии.');
    const files=form.getAll('file');check(files.length<=1,'Можно выбрать одну фотографию.');
    check(!(files.length&&remove==='1'),'Замените фотографию или удалите её — одновременно нельзя.');
    check(files.length||remove==='1','Выберите новую фотографию.');
    if(!files.length)return storeAvatar(env,v,target,version,null,true);
    const file=files[0];check(typeof file?.arrayBuffer==='function'&&Object.hasOwn(screenshotNames,file.type),'Выберите изображение PNG, JPEG или WebP.',415);
    check(file.size>0&&file.size<=avatarImageLimit,'Фотография должна быть до 1 МБ.',413);
    const bytes=await file.arrayBuffer(),digest=await inspectBytes(screenshotNames[file.type],file.type,bytes,undefined,'avatar');
    return storeAvatar(env,v,target,version,{bytes,mime:file.type,digest,name:screenshotNames[file.type]},false);
  });
}
export async function serveAvatar(env,v,kind,id,head=false,chat=false){
  check(v.staff_access,'Фотография недоступна.',403);
  check(kind==='profile'||kind==='group','Фотография недоступна.',404);
  const target=str(id,200);
  if(kind==='group'){
    const topic=await accessibleTopic(env.DB,target,v);check(topic.kind==='private_group','Фотография недоступна.',404);
  }else if(chat){
    check(await env.DB.prepare('SELECT 1 FROM members p WHERE p.id=? AND '+chatMember).bind(target).first(),'Фотография недоступна.',404);
  }else{
    const visible=await env.DB.prepare(`SELECT 1 FROM members m JOIN staff_registration r ON r.member_id=m.id AND r.approval_status='approved'
      WHERE m.id=? AND m.home_format IS NOT NULL AND m.role NOT IN ('assistant','removed')
      AND (?=1 OR m.home_format=? OR m.dual_access=1 OR EXISTS(SELECT 1 FROM settings s WHERE s.id='owner/'||m.id))`)
      .bind(target,Number(v.is_owner),v.active_format).first();
    check(visible,'Фотография недоступна.',404);
  }
  const entry=avatarEntry(kind,target),row=await env.DB.prepare(`SELECT e.title id,e.workspace,e.signature digest,u.object_key,u.mime,u.size,u.name
    FROM board_entries e JOIN board_uploads u ON u.entry_id=e.id AND u.position=0
    WHERE e.id=? AND e.kind=? AND e.status='ready' AND u.object_key IS NOT NULL`).bind(entry,kind+'-avatar').first();
  check(row,'Фотография недоступна.',404);
  const snap=await inspectObject(env,{...row,kind:'avatar'});
  const headers={'Content-Type':row.mime,'Content-Length':String(row.size),'Cache-Control':'private, no-store',
    'X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"};
  if(head)return new Response(null,{headers});
  const object=await openInspectedObject(env.BUCKET,snap);check(object,'Фотография недоступна.',404);
  return new Response(object.body,{headers});
}
