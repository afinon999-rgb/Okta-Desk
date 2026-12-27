import {reportUpdatedAt} from './support-order.js';
import {completedSupportUpload} from './uploads.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {canCreateReport,reportBundleLimit,reportMultipartLimit,reportFileCount,reportImageLimit,reportVideoLimit,recordingNames,screenshotNames} from '../support.js';
import {check,changes,sha256,str} from './common.js';
import {multipart} from './chat-files.js';
import {uuid} from './media.js';
import {inspectBytes,withFileBudget} from './inspected-files.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

const names={...screenshotNames,...recordingNames};
const ownerScope="r.id=? AND r.workspace=? AND r.author=?";
const staff=formatActor;
const clock="(julianday('now')-2440587.5)*86400000";
const attached="SELECT 1 FROM board_uploads WHERE object_key=? UNION ALL SELECT 1 FROM support_reports WHERE object_key=?";
export const reportFilesJson=`(SELECT json_group_array(json_object('id',id,'mime',mime,'size',size)) FROM
  (SELECT id,mime,size FROM board_uploads WHERE entry_id='support-attachments:'||r.id ORDER BY position,id))`;

export const feedbackFilesJson=`(SELECT json_group_array(json_object(
  'version',CAST(e.day AS INTEGER),'note',e.area,'created_at',e.created_at,
  'files',json((SELECT json_group_array(json_object('id',id,'mime',mime,'size',size))
    FROM (SELECT id,mime,size FROM board_uploads WHERE entry_id=e.id ORDER BY position,id)))))
  FROM board_entries e WHERE e.kind='support-attachments' AND e.workspace=r.workspace
    AND e.branch=r.id AND e.id='support-feedback:'||r.id||':'||e.day)`;

export async function attachmentRecord(db,reportId,fileId,{where,args}){
  const row=await db.prepare(`SELECT f.*,e.kind,e.workspace,json_extract(e.title,'$."'||f.id||'"') digest FROM support_reports r
    JOIN board_entries e ON (e.id='support-attachments:'||r.id OR e.branch=r.id AND e.id='support-feedback:'||r.id||':'||e.day) AND e.kind='support-attachments' AND e.workspace=r.workspace
    JOIN board_uploads f ON f.entry_id=e.id WHERE r.id=? AND f.id=? AND ${where}`).bind(uuid(reportId),uuid(fileId),...args).first();
  check(row,'Вложение недоступно.',404);
  return row;
}

async function parseFile(file,primary=false){
  const mime=file?.type,name=names[mime];
  check(typeof file?.arrayBuffer==='function'&&Object.hasOwn(names,mime)&&(!primary||Object.hasOwn(screenshotNames,mime)),'Выберите фото PNG, JPEG, WebP или видео MP4, MOV, WebM.',415);
  const limit=Object.hasOwn(recordingNames,mime)?reportVideoLimit:reportImageLimit;
  check(file.size>0&&file.size<=limit,'Превышен допустимый размер вложения.',413);
  const bytes=await file.arrayBuffer(),digest=await inspectBytes(name,mime,bytes,undefined,'support-attachments');
  return {id:crypto.randomUUID(),name,mime,size:file.size,digest,bytes};
}
export async function saveReportBundle(req,env,v,edit,feedback=false){
  check(edit||canCreateReport(v),'Создание обращений закрыто.',403);
  const maximum=reportMultipartLimit+128*1024,length=Number(req.headers.get('Content-Length')||maximum);
  check(Number.isSafeInteger(length)&&length>0&&length<=maximum,'На одну отправку доступно 32 МБ.',413);
  return withFileBudget(length*3+1048576,async()=>{
    const form=await multipart(req,length),id=uuid(form.get('id')),operation=uuid(form.get('operation')),description=feedback?str(form.get('feedback'),1500):str(form.get('description'),3000);
    const reopen=feedback&&form.get('reopen')==='1';
    const version=edit?Number(form.get('version')):0,removeImage=form.get('remove_image')==='1';
    check(!edit||Number.isSafeInteger(version)&&version>=1,'Обновите обращение.');
    const primary=form.getAll('file'),files=form.getAll('attachment'),removed=form.getAll('remove_attachment').map(uuid),staged=form.getAll('upload_session').map(uuid);
    check(primary.length<=1&&files.length+primary.length+staged.length<=reportFileCount&&removed.length<=reportFileCount,'Можно приложить до десяти файлов.');
    check((edit||!removed.length&&!removeImage)&&!(removeImage&&primary.length)&&new Set(removed).size===removed.length,'Проверьте выбранные файлы.');
    if(feedback)check(!primary.length&&!removed.length&&!removeImage&&!form.has('accepted')&&files.length+staged.length>0,'Приложите фото к замечанию.');
    check(new Set(staged).size===staged.length,'Файлы повторяются.');
    const total=[...primary,...files].reduce((n,f)=>n+f.size,0);
    check(Number.isSafeInteger(total)&&total<=reportMultipartLimit,'На одну отправку доступно 32 МБ обычных вложений.',413);
    const main=primary.length?await parseFile(primary[0],true):null,extra=[];
    for(const file of files)extra.push(await parseFile(file));
    for(const session of staged)extra.push(await completedSupportUpload(env,v,session,id,version));
    check(total+extra.filter(f=>f.staged).reduce((sum,f)=>sum+f.size,0)<=reportBundleLimit,'На одну отправку доступно 282 МиБ.',413);
    if(feedback)check(extra.every(f=>Object.hasOwn(screenshotNames,f.mime)),'К замечанию можно приложить только фото.',415);
    const signature=JSON.stringify([...(feedback?['feedback',reopen]:[]),operation,version,description,main?.digest||'',removeImage,extra.map(f=>[f.mime,f.digest]),removed.toSorted()]);
    const receipt=await sha256(signature);
    return storeBundle(env,v,{id,description,version,removeImage,removed,main,extra,receipt,feedback,reopen});
  });
}

async function storeBundle(env,v,{id,description,version,removeImage,removed,main,extra,receipt,feedback,reopen}){
  const db=env.DB,entry=feedback?'support-feedback:'+id+':'+version:'support-attachments:'+id,own=[id,v.active_format,v.id],actor=formatActorArgs(v);
  const stored=()=>db.prepare(`SELECT r.seq,r.version,r.object_key,r.mime,r.size,r.digest,e.signature,e.title AS hashes
    FROM support_reports r LEFT JOIN board_entries e ON e.id=? WHERE ${ownerScope}`).bind(entry,...own).first();
  const current=await stored();
  const result=(row,created)=>feedback?{id,status:'in_progress',version:row.version}:version?{id,version:row.version}:{id,seq:row.seq,created};
  if(current?.signature===receipt&&(!version||current.version===version+1))return result(current,false);
  if(version)check(current,'Обращение недоступно.',404);
  check(version?current.version===version:!current,'Обращение изменилось. Откройте его заново.',409);
  const existing=(await db.prepare('SELECT id,position,object_key FROM board_uploads WHERE entry_id=? ORDER BY position').bind(entry).all()).results;
  const removedFiles=existing.filter(f=>removed.includes(f.id));
  check(removedFiles.length===removed.length,'Список вложений изменился.',409);
  const hashes=JSON.parse(current?.hashes||'{}');
  for(const fileId of removed)delete hashes[fileId];
  for(const f of extra)hashes[f.id]=f.digest;
  const upload=main?[main,...extra]:extra,keys=[];
  for(const f of upload){if(!f.staged)f.key='files/'+(f===main?id:f.id)+'/'+crypto.randomUUID();keys.push(f.key);}
  const primary=feedback?null:main||(removeImage?null:current?.object_key?{key:current.object_key,mime:current.mime,size:current.size,digest:current.digest}:null);
  check(existing.length-removed.length+extra.length+Number(!!primary)<=reportFileCount,'В обращении может быть до десяти файлов.');
  const discarded=removedFiles.map(f=>f.object_key);
  if(!feedback&&current?.object_key&&current.object_key!==primary?.key)discarded.push(current.object_key);
  const now=Date.now(),marker=crypto.randomUUID();
  const permission=await db.prepare('SELECT '+staff+' AS allowed').bind(...actor).first('allowed');
  check(permission,'Доступ к этому формату изменился.',403);
  const quota='(SELECT COUNT(*) FROM support_reports WHERE author=? AND created_at>=?)<30';
  if(!version)check(await db.prepare('SELECT '+quota+' AS available').bind(v.id,now-86400000).first('available'),'За сутки можно отправить до 30 обращений.',429);
  const lease=`NOT EXISTS(SELECT 1 FROM json_each(?) j WHERE NOT EXISTS(SELECT 1 FROM voice_object_cleanup q WHERE q.object_key=j.value AND q.collect_after>${clock}))`;
  const leaseArgs=[...actor,JSON.stringify(keys)],fields=[primary?.key??null,primary?.mime??null,primary?.size??null,primary?.digest??null];
  const guard="EXISTS(SELECT 1 FROM board_entries WHERE id=? AND body=? AND kind='support-attachments')";
  const guardArgs=[entry,marker];
  if(keys.length){
    check(env.BUCKET,'Хранилище вложений временно недоступно.',503);
    const fresh=upload.filter(f=>!f.staged).map(f=>f.key);
    if(fresh.length)await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) SELECT value,? FROM json_each(?)').bind(now+3600000,JSON.stringify(fresh)).run();
  }
  try{
    for(const f of upload){
      if(f.staged)continue;
      const o=await env.BUCKET.put(f.key,f.bytes,{httpMetadata:{contentType:f.mime}});
      check(o?.size===f.size&&o.version&&o.etag,'Не удалось сохранить вложение целиком.',503);
    }
    const previous=reopen?"r.status='resolved'":"r.status='in_progress' AND r.verification='waiting'";
    const change=feedback?db.prepare(`UPDATE support_reports AS r SET status='in_progress',verification='needs_work',feedback=?,version=version+1,updated_at=${reportUpdatedAt}
      WHERE ${ownerScope} AND r.version=? AND ${previous} AND ${staff} AND ${lease}`).bind(description,now,...own,version,...leaseArgs):
      version?db.prepare(`UPDATE support_reports AS r SET description=?,object_key=?,mime=?,size=?,digest=?,version=version+1,updated_at=${reportUpdatedAt}
      WHERE ${ownerScope} AND r.version=? AND ${staff} AND ${lease}`).bind(description,...fields,now,...own,version,...leaseArgs):
      db.prepare(`INSERT OR IGNORE INTO support_reports(id,workspace,author,description,object_key,mime,size,digest,created_at,updated_at)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE ${staff} AND ${lease} AND ${quota}`).bind(...own,description,...fields,now,now,...leaseArgs,v.id,now-86400000);
    const statements=[change,db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT ?,'support-attachments',?,?,?,?,?,?,?, 'ready',?,? WHERE changes()=1
      ON CONFLICT(id) DO UPDATE SET title=excluded.title,body=excluded.body,signature=excluded.signature`).bind(entry,feedback?description:'',feedback?id:'',feedback?String(version):'',JSON.stringify(hashes),marker,v.id,now,receipt,v.active_format)];
    const last=existing.at(-1)?.position??-1;
    for(const [i,f] of extra.entries())statements.push(db.prepare(`INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
      SELECT ?,?,?,?,?,?,? WHERE ${guard}`).bind(f.id,entry,last+i+1,f.name,f.mime,f.size,f.key,...guardArgs));
    if(discarded.length)statements.push(db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT value,0 FROM json_each(?) WHERE ${guard}`).bind(JSON.stringify(discarded),...guardArgs));
    if(discarded.length)statements.push(db.prepare(`DELETE FROM file_inspections WHERE object_key IN(SELECT value FROM json_each(?)) AND ${guard}`).bind(JSON.stringify(discarded),...guardArgs));
    if(removed.length)statements.push(db.prepare(`DELETE FROM board_uploads WHERE entry_id=? AND id IN(SELECT value FROM json_each(?)) AND ${guard}`).bind(entry,JSON.stringify(removed),...guardArgs));
    if(keys.length)statements.push(db.prepare(`DELETE FROM voice_object_cleanup WHERE object_key IN(SELECT value FROM json_each(?)) AND ${guard}`).bind(JSON.stringify(keys),...guardArgs));
    const [changed]=await db.batch(statements),row=await stored();
    check(row?.signature===receipt,'Обращение изменилось или загрузка прервалась. Обновите список.',409);
    return result(row,Boolean(changes(changed)));
  }finally{
    try{
      // A losing retry can own temporary objects, but can never collect the winning files.
      if(keys.length)await db.batch(keys.map(k=>db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS('+attached+')').bind(k,k,k)));
      if(keys.length||discarded.length)await sweepVoiceObjects(env);
    }catch{console.warn('Report attachment cleanup deferred');}
  }
}
