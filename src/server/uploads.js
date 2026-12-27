import {requireMaterialWriter} from './material-access.js';
import {check,str,sha256} from './common.js';
import {uuid,canPublish} from './media.js';
import {collectionFileLimit} from '../collections.js';
import {canCreateReport,reportImageLimit,screenshotNames,reportVideoLimit,recordingNames} from '../support.js';
import {roleProfile,isLeader} from '../roles.js';
import {validateFileDeclaration} from './file-safety.js';
import {inspectObject,withFileBudget} from './inspected-files.js';
import {segmentedBucket,segmentSize,manifestId} from './segmented-bucket.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
export const uploadLifetime=3600000;
const clock="(julianday('now')-2440587.5)*86400000";
const referenced="EXISTS(SELECT 1 FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE f.object_key=? AND e.status='ready' AND e.kind NOT IN ('upload-session','segmented-file')) OR EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)";
export function uploadActor(v){
  return {sql:`EXISTS(SELECT 1 FROM members p LEFT JOIN role_profiles rp ON rp.id=p.role JOIN staff_registration a ON a.member_id=p.id
    WHERE p.id=? AND p.role=? AND p.active_format=? AND COALESCE(rp.version,0)=? AND a.approval_status='approved'
    AND p.role NOT IN ('assistant','removed') AND (p.role<>'member' OR p.role_confirmed=1)
    AND (p.home_format=p.active_format OR p.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))
    AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)))`,args:[v.id,v.role,v.active_format,roleProfile(v).version,Number(!!v.is_owner)]};
}
async function allowed(db,v){const a=uploadActor(v);check(await db.prepare('SELECT '+a.sql+' ok').bind(...a.args).first('ok'),'Доступ изменился. Откройте раздел заново.',403);return a;}
async function authorize(env,v,m){
  await allowed(env.DB,v);
  if(m.target==='entry'){
    const f=await env.DB.prepare(`SELECT f.*,e.kind,e.area,e.branch,e.signature,e.status,e.author,e.body FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id WHERE f.id=? AND e.workspace=?`).bind(uuid(m.file.id),v.active_format).first();
    check(f&&f.author===v.id&&['draft','ready'].includes(f.status)&&['training','guide-media','invoices','writeoff','training-files'].includes(f.kind),'Загрузка недоступна.',404);
    canPublish(v,f.kind,f.area);check(!['training','training-files'].includes(f.kind)||isLeader(v),'Вложения обучения доступны руководству.',403);
    let version=f.signature;
    if(f.kind==='guide-media'){
      const g=await env.DB.prepare("SELECT area,version FROM materials WHERE id=? AND workspace=? AND kind='guide'").bind(f.branch,v.active_format).first();
      const staged=f.body?JSON.parse(f.body):null;
      if(staged){
        check(staged.id===f.branch&&staged.kind==='guide'&&staged.area===f.area,'Инструкция изменилась.',409);
        if(f.status==='draft')check(staged.edit===false?!g:staged.edit===true&&g&&Number.isInteger(staged.version)&&g.version===staged.version,'Инструкция изменилась.',409);
        else check(g&&g.area===f.area,'Инструкция изменилась.',409);
        if(g)requireMaterialWriter(v,g.area,'guide');
      }else check(g&&g.area===f.area,'Инструкция изменилась.',409);
      version+='/'+(g?.version||'new');
    }
    if(m.bound)check(m.bound===version,'Материал изменился. Откройте новую загрузку.',409);
    return {file:{id:f.id,name:f.name,mime:f.mime,size:f.size,kind:f.kind==='training-files'?'training':f.kind},bound:version,entry:f};
  }
  check(m.target==='support','Неизвестное назначение.');uuid(m.report);check(Number.isSafeInteger(m.version)&&m.version>=0,'Обновите обращение.');
  check(m.version||canCreateReport(v),'Создание обращений закрыто.',403);
  const r=await env.DB.prepare('SELECT version FROM support_reports WHERE id=? AND author=? AND workspace=?').bind(m.report,v.id,v.active_format).first();
  const attached=m.key&&await env.DB.prepare("SELECT 1 FROM board_uploads WHERE entry_id IN (?,?) AND object_key=?").bind('support-attachments:'+m.report,'support-feedback:'+m.report+':'+m.version,m.key).first();
  check(m.version?r&&(r.version===m.version||r.version===m.version+1&&attached):!r||r.version===1&&attached,'Обращение изменилось. Обновите список.',409);
  return {file:m.file};
}
const sessionKey=id=>'upload:'+uuid(id);
async function session(env,v,id){
  const row=await env.DB.prepare("SELECT * FROM board_entries WHERE id=? AND kind='upload-session' AND author=? AND workspace=?").bind(sessionKey(id),v.id,v.active_format).first();
  check(row&&row.created_at>Date.now()-uploadLifetime,'Загрузка истекла или недоступна. Выберите файл снова.',410);
  const m=JSON.parse(row.body);await authorize(env,v,m);return {row,m};
}
async function parts(db,id){return (await db.prepare('SELECT * FROM board_uploads WHERE entry_id=? ORDER BY position').bind(sessionKey(id)).all()).results;}
export async function uploadStatus(env,v,id){
  const {row,m}=await session(env,v,id),p=await parts(env.DB,id);
  return {id,status:row.status,checking_stale:row.status==='checking'&&Number(row.day)<Date.now()-180000,complete:row.status==='ready',size:m.file.size,part_size:segmentSize,received:row.status==='ready'?m.file.size:p.reduce((n,x)=>n+x.size,0),parts:row.status==='ready'?m.part_ids.map((_,i)=>i):p.map(x=>x.position),...(row.status==='draft'&&row.title.startsWith('{')?{error:JSON.parse(row.title)}:{})};
}
export async function beginUpload(env,v,b){
  await sweepUploads(env);const id=uuid(b.id);let m={target:b.target,file:{id:uuid(b.file?.id)},report:b.report,version:b.version};
  if(m.target==='support'){
    const mime=validateFileDeclaration(str(b.file.name,200),b.file.mime);const image=Object.hasOwn(screenshotNames,mime);
    check(image||Object.hasOwn(recordingNames,mime),'Выберите фото или запись экрана.',415);
    if(image)check(b.file.size<=reportImageLimit,'Фото превышает 4 МиБ.',413);
    check(Number.isSafeInteger(b.file.size)&&b.file.size>0&&b.file.size<=reportVideoLimit,'Видео превышает 250 МиБ.',413);m.file={...m.file,name:b.file.name,mime,size:b.file.size,kind:'support-attachments'};
  }
  const auth=await authorize(env,v,m);m.file=auth.file;if(auth.bound)m.bound=auth.bound;
  check(m.file.size>0&&m.file.size<=(m.target==='support'?reportVideoLimit:collectionFileLimit(m.file.kind,m.file.mime)),'Недопустимый размер файла.',413);
  const signature=await sha256(JSON.stringify(m)),existing=await env.DB.prepare('SELECT signature FROM board_entries WHERE id=?').bind(sessionKey(id)).first();
  if(existing){check(existing.signature===signature,'Данные загрузки изменились. Выберите файл снова.',409);return uploadStatus(env,v,id);}
  check(await env.DB.prepare("SELECT COUNT(*) n FROM board_entries WHERE kind='upload-session' AND author=? AND status<>'ready'").bind(v.id).first('n')<16,'Завершите или отмените прежние загрузки.',429);
  m.key='files/'+m.file.id+'/'+crypto.randomUUID();m.part_ids=Array.from({length:Math.ceil(m.file.size/segmentSize)},()=>crypto.randomUUID());
  const a=uploadActor(v);await env.DB.prepare("INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) SELECT ?,'upload-session','','','','',?,?,?,'draft',?,? WHERE "+a.sql).bind(sessionKey(id),JSON.stringify(m),v.id,Date.now(),signature,v.active_format,...a.args).run();
  return uploadStatus(env,v,id);
}
export async function uploadPart(req,env,v,id,index){
  const {row,m}=await session(env,v,id);check(row.status==='draft','Загрузка уже проверяется.',409);
  const position=Number(index);check(Number.isSafeInteger(position)&&position>=0&&position<m.part_ids.length,'Неверный номер части.');
  const length=Math.min(segmentSize,m.file.size-position*segmentSize);
  check(req.body&&(!req.headers.has('Content-Length')||Number(req.headers.get('Content-Length'))===length),'Размер части изменился.');
  return withFileBudget(segmentSize*3,async()=>{
    const reader=req.body.getReader(),bytes=new Uint8Array(length);let n=0;
    try{for(;;){const x=await reader.read();if(x.done)break;check(n+x.value.length<=length,'Часть превышает допустимый размер.',413);bytes.set(x.value,n);n+=x.value.length;}}finally{await reader.cancel();reader.releaseLock();}
    check(n===length,'Часть получена не целиком.');const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
    const prior=await env.DB.prepare('SELECT name,size FROM board_uploads WHERE id=?').bind(m.part_ids[position]).first();
    if(prior){check(prior.name===digest&&prior.size===length,'Содержимое части изменилось.',409);return {index:position,size:length};}
    const key='files/'+m.part_ids[position]+'/'+crypto.randomUUID(),expires=Date.now()+uploadLifetime;
    await env.DB.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,expires).run();
    try{
      await env.BUCKET.put(key,bytes,{declaredSize:length});const a=await allowed(env.DB,v);
      await authorize(env,v,m);
      const saved=await env.DB.prepare(`INSERT OR IGNORE INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
        SELECT ?,?,?,?,'application/octet-stream',?,? WHERE EXISTS(SELECT 1 FROM board_entries WHERE id=? AND status='draft' AND created_at>?) AND ${a.sql}
        AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>${clock})`).bind(m.part_ids[position],sessionKey(id),position,digest,length,key,sessionKey(id),Date.now()-uploadLifetime,...a.args,key).run();
      if(!saved.meta.changes){const winner=await env.DB.prepare('SELECT name,size FROM board_uploads WHERE id=?').bind(m.part_ids[position]).first();check(winner&&winner.name===digest&&winner.size===length,'Загрузка закрыта или изменилась.',409);}
      return {index:position,size:length};
    }finally{
      await env.DB.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM board_uploads WHERE object_key=?)').bind(key,key).run();await sweepVoiceObjects(env);
    }
  });
}
async function verifyUpload(env,v,id,m,token){
  const bucket=segmentedBucket(env.BUCKET,env.DB),db=env.DB;
  try{
    const p=await parts(db,id);check(p.length===m.part_ids.length&&p.every((x,i)=>x.position===i),'Загрузите недостающие части.',409);
    const segments=[];
    for(const part of p){const h=await bucket.base.head(part.object_key);check(h&&h.size===part.size,'Часть файла недоступна.',409);segments.push({key:part.object_key,size:part.size,etag:h.etag,version:h.version,digest:part.name});}
    const manifest={session:id,size:m.file.size,parts:segments};
    await db.prepare('INSERT OR REPLACE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) VALUES(?,\'segmented-file\',\'\',?,\'\',\'\',?,?,?,\'draft\',\'\',?)').bind(manifestId(m.key),m.key,JSON.stringify(manifest),v.id,Date.now(),v.active_format).run();
    await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(m.key,Date.now()+uploadLifetime).run();
    await bucket.put(m.key,new TextEncoder().encode(JSON.stringify(manifest)),{httpMetadata:{contentType:'application/json'}});
    const inspected=await inspectObject({...env,BUCKET:bucket},{...m.file,object_key:m.key,workspace:v.active_format});
    const auth=await authorize(env,v,m),a=await allowed(db,v);
    const guard=`EXISTS(SELECT 1 FROM board_entries WHERE id=? AND title=? AND status='checking' AND created_at>?) AND ${a.sql} AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>${clock})`;
    const args=[sessionKey(id),token,Date.now()-uploadLifetime,...a.args,m.key];
    const statements=[db.prepare("UPDATE board_entries SET status='ready',title=? WHERE id=? AND kind='segmented-file' AND "+guard).bind(inspected.digest||'',manifestId(m.key),...args)];
    if(m.target==='entry')statements.push(db.prepare("UPDATE board_uploads SET object_key=? WHERE id=? AND object_key IS NULL AND EXISTS(SELECT 1 FROM board_entries WHERE id=? AND status='draft') AND "+guard).bind(m.key,m.file.id,auth.entry.entry_id,...args));
    statements.push(db.prepare('UPDATE board_uploads SET entry_id=? WHERE entry_id=? AND '+guard).bind(manifestId(m.key),sessionKey(id),...args));
    statements.push(db.prepare('DELETE FROM voice_object_cleanup WHERE object_key IN (SELECT object_key FROM board_uploads WHERE entry_id=?) AND '+guard).bind(manifestId(m.key),...args));
    statements.push(db.prepare("UPDATE board_entries SET status='ready',title='' WHERE id=? AND "+guard).bind(sessionKey(id),...args));
    const result=await db.batch(statements);check(result.at(-1).meta.changes===1,'Загрузка или права изменились.',409);
    if(m.target==='entry')check(await db.prepare('SELECT object_key FROM board_uploads WHERE id=?').bind(m.file.id).first('object_key')===m.key,'Запись изменилась.',409);
  }catch(error){
    await db.prepare("UPDATE board_entries SET status='draft',title=? WHERE id=? AND title=? AND status='checking'").bind(JSON.stringify({message:error.message,status:error.status||503,code:error.code}),sessionKey(id),token).run();
    const live=await db.prepare("SELECT status FROM board_entries WHERE id=?").bind(sessionKey(id)).first();
    if(!live||live.status==='canceled')if(!await db.prepare('SELECT '+referenced+' ok').bind(m.key,m.key).first('ok')){
      await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) VALUES(?,0)').bind(m.key).run();await bucket.delete(m.key);await sweepVoiceObjects({...env,BUCKET:bucket});
    }
    throw error;
  }
}
export async function finishUpload(env,v,id,ctx){
  const {row,m}=await session(env,v,id);if(row.status==='ready')return uploadStatus(env,v,id);
  const token=crypto.randomUUID(),a=await allowed(env.DB,v);
  const claim=await env.DB.prepare(`UPDATE board_entries SET status='checking',title=?,day=? WHERE id=? AND (status='draft' OR status='checking' AND CAST(day AS INTEGER)<?) AND ${a.sql}`).bind(token,String(Date.now()),sessionKey(id),Date.now()-180000,...a.args).run();
  check(claim.meta.changes===1,'Файл уже проверяется. Повторите через несколько секунд.',503);
  const work=verifyUpload(env,v,uuid(id),m,token);
  if(ctx?.waitUntil){ctx.waitUntil(work.catch(()=>{}));return {checking:true};}await work;return uploadStatus(env,v,id);
}
export async function completedSupportUpload(env,v,id,report,version){
  const {row,m}=await session(env,v,id);check(row.status==='ready'&&m.target==='support'&&m.report===report&&m.version===version,'Загрузка не соответствует обращению.',409);
  check(await env.DB.prepare(`SELECT (${referenced}) OR EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>${clock}) ok`).bind(m.key,m.key,m.key).first('ok'),'Срок загрузки истёк.',410);
  const metadata=await env.DB.prepare("SELECT title FROM board_entries WHERE id=? AND status='ready'").bind(manifestId(m.key)).first();check(metadata,'Файл не прошёл проверку.',409);
  return {...m.file,key:m.key,digest:metadata.title,staged:true};
}
export async function cancelUpload(env,v,id){
  const row=await env.DB.prepare("SELECT body FROM board_entries WHERE id=? AND kind='upload-session' AND author=? AND workspace=?").bind(sessionKey(id),v.id,v.active_format).first();check(row,'Загрузка недоступна.',404);const m=JSON.parse(row.body);
  if(await env.DB.prepare('SELECT '+referenced+' ok').bind(m.key,m.key).first('ok'))return {id};
  const pendingParts=await parts(env.DB,id);
  await env.DB.prepare("UPDATE board_entries SET status='canceled',title='' WHERE id=?").bind(sessionKey(id)).run();
  await env.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key=?').bind(m.key).run();
  await env.DB.prepare("UPDATE board_uploads SET object_key=NULL WHERE object_key=? AND entry_id IN (SELECT id FROM board_entries WHERE status='draft')").bind(m.key).run();
  if(await env.DB.prepare('SELECT '+referenced+' ok').bind(m.key,m.key).first('ok'))return {id};
  await segmentedBucket(env.BUCKET,env.DB).delete(m.key);
  await env.DB.prepare('DELETE FROM board_entries WHERE id=?').bind(sessionKey(id)).run();
  if(pendingParts.length)await env.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(pendingParts.map(p=>p.object_key))).run();
  await sweepVoiceObjects(env);return {id};
}
export async function sweepUploads(env){
  if(!env.BUCKET)return;
  const expired=(await env.DB.prepare("SELECT id,body,status FROM board_entries WHERE kind='upload-session' AND (created_at<? OR status='discarded') LIMIT 4").bind(Date.now()-uploadLifetime).all()).results;
  for(const row of expired){
    try{
    const pendingParts=await parts(env.DB,row.id.slice(7));
    if(row.status==='discarded'&&!row.body){
      if(pendingParts.length)await env.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(pendingParts.map(p=>p.object_key))).run();
      await env.DB.prepare("DELETE FROM board_entries WHERE id=? AND status='discarded'").bind(row.id).run();
      continue;
    }
    const m=JSON.parse(row.body);
    await env.DB.batch([
      env.DB.prepare("UPDATE board_entries SET status='canceled',title='' WHERE id=?").bind(row.id),
      env.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key=?').bind(m.key),
      env.DB.prepare("UPDATE board_uploads SET object_key=NULL WHERE object_key=? AND entry_id IN (SELECT id FROM board_entries WHERE status='draft')").bind(m.key)
    ]);
    if(!await env.DB.prepare('SELECT '+referenced+' ok').bind(m.key,m.key).first('ok'))await segmentedBucket(env.BUCKET,env.DB).delete(m.key);
    await env.DB.prepare('DELETE FROM board_entries WHERE id=?').bind(row.id).run();
    if(pendingParts.length)await env.DB.prepare('UPDATE voice_object_cleanup SET collect_after=0 WHERE object_key IN (SELECT value FROM json_each(?))').bind(JSON.stringify(pendingParts.map(p=>p.object_key))).run();
    }catch{/* Keep failed cleanup eligible for a later sweep without blocking other sessions. */}
  }
  const lessons=(await env.DB.prepare("SELECT id FROM board_entries WHERE kind='training-files' AND status IN ('draft','canceled') AND created_at<? LIMIT 4").bind(Date.now()-uploadLifetime).all()).results;
  for(const entry of lessons){
    try{
    await env.DB.prepare("UPDATE board_entries SET status='canceled' WHERE id=? AND status='draft'").bind(entry.id).run();
    const files=(await env.DB.prepare('SELECT object_key FROM board_uploads WHERE entry_id=? AND object_key IS NOT NULL').bind(entry.id).all()).results;
    for(const f of files)await segmentedBucket(env.BUCKET,env.DB).delete(f.object_key);
    await env.DB.prepare("DELETE FROM board_entries WHERE id=? AND status='canceled'").bind(entry.id).run();
    }catch{/* Retry this staging entry on the next sweep. */}
  }
  try{await sweepVoiceObjects(env);}catch{/* Temporary storage failures must not stop scheduled notifications. */}
}
