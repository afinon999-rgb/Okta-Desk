import {check,str,sha256} from './common.js';
import {canPublish,normalizeAttachments,uuid} from './media.js';
import {isLeader,canEditTraining} from '../roles.js';
import {materialBody} from './material-access.js';
import {uploadActor,uploadLifetime} from './uploads.js';
import {inspectObject} from './inspected-files.js';
async function lesson(db,v,id){
  const row=await db.prepare("SELECT id,area,signature,title,body FROM board_entries WHERE id=? AND kind='training' AND workspace=? AND status='ready'").bind(uuid(id),v.active_format).first();
  check(row,'Урок недоступен.',404);canPublish(v,'training',row.area);check(isLeader(v),'Вложения обучения доступны руководству.',403);return row;
}
export async function beginLessonFiles(env,v,b){
  const db=env.DB,parent=await lesson(db,v,b.id),operation=uuid(b.operation),version=str(b.version,128),files=normalizeAttachments('training',b.files);
  check(files.length>0,'Выберите файлы.');
  const content=b.title===undefined&&b.body===undefined?null:{title:str(b.title,120),body:materialBody(b.body,16000,true)};
  if(content)check(canEditTraining(v,parent.area),'Редактирование текста урока закрыто.',403);
  const signature=await sha256(JSON.stringify([b.id,version,files,content]));
  const prior=await db.prepare("SELECT author,workspace,signature,status,day FROM board_entries WHERE id=? AND kind='training-files'").bind(operation).first();
  if(prior){check(prior.author===v.id&&prior.workspace===v.active_format&&prior.signature===signature,'Данные загрузки изменились.',409);if(prior.status==='ready'){check(parent.signature===prior.day,'Урок уже изменился.',409);return {id:operation,ready:true,version:prior.day,uploaded:files.map(f=>f.id)};}}
  check(parent.signature===version,'Урок изменился. Откройте актуальную версию.',409);
  const existing=await db.prepare('SELECT COUNT(*) n FROM board_uploads WHERE entry_id=?').bind(parent.id).first('n');check(existing+files.length<=8,'В уроке может быть до восьми файлов.');
  const a=uploadActor(v),result=await db.batch([
    db.prepare("INSERT OR IGNORE INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace) SELECT ?,'training-files',?,?,'',?,?,?,?,'draft',?,? WHERE "+a.sql).bind(operation,parent.area,parent.id,version,JSON.stringify(content),v.id,Date.now(),signature,v.active_format,...a.args),
    ...files.map(f=>db.prepare("INSERT OR IGNORE INTO board_uploads(id,entry_id,position,name,mime,size) SELECT ?,?,?,?,?,? WHERE EXISTS(SELECT 1 FROM board_entries WHERE id=? AND signature=? AND author=? AND workspace=? AND status='draft')").bind(f.id,operation,f.position,f.name,f.mime,f.size,operation,signature,v.id,v.active_format)),
    db.prepare('SELECT id FROM board_uploads WHERE entry_id=? AND object_key IS NOT NULL').bind(operation)
  ]);
  check(await db.prepare("SELECT 1 FROM board_entries WHERE id=? AND author=? AND workspace=? AND kind='training-files' AND status='draft'").bind(operation,v.id,v.active_format).first(),'Право загрузки изменилось.',403);
  return {id:operation,ready:false,uploaded:result.at(-1).results.map(f=>f.id)};
}
export async function publishLessonFiles(env,v,b){
  const db=env.DB,parent=await lesson(db,v,b.id),operation=uuid(b.operation);
  const stage=await db.prepare("SELECT * FROM board_entries WHERE id=? AND kind='training-files' AND branch=? AND author=? AND workspace=?").bind(operation,parent.id,v.id,v.active_format).first();
  check(stage,'Загрузка недоступна.',404);
  if(stage.status==='ready'){check(parent.signature===stage.day,'Урок изменился.',409);return {id:parent.id,version:stage.day};}
  check(stage.status==='draft'&&stage.title===parent.signature&&b.version===parent.signature,'Урок изменился. Откройте актуальную версию.',409);
  const content=JSON.parse(stage.body||'null');
  if(content)check(canEditTraining(v,parent.area)&&content.title===b.title&&content.body===b.body,'Текст урока изменился.',409);
  const files=(await db.prepare('SELECT * FROM board_uploads WHERE entry_id=? ORDER BY position').bind(operation).all()).results;
  check(files.length&&files.every(f=>f.object_key),'Дождитесь загрузки всех файлов.',409);
  for(const f of files)await inspectObject(env,{...f,kind:'training',workspace:v.active_format});
  const a=uploadActor(v),version=crypto.randomUUID();
  const guard=`EXISTS(SELECT 1 FROM board_entries WHERE id=? AND kind='training-files' AND status='draft' AND created_at>?) AND ${a.sql}
    AND (SELECT COUNT(*) FROM board_uploads WHERE entry_id IN (?,?))<=8
    AND NOT EXISTS(SELECT 1 FROM board_uploads f JOIN board_entries m ON m.kind='segmented-file' AND m.branch=f.object_key WHERE f.entry_id=?
      AND NOT EXISTS(SELECT 1 FROM voice_object_cleanup q WHERE q.object_key=f.object_key AND q.collect_after>(julianday('now')-2440587.5)*86400000))`;
  const args=[operation,Date.now()-uploadLifetime,...a.args,parent.id,operation,operation];
  const saved=`EXISTS(SELECT 1 FROM board_entries WHERE id=? AND signature=? AND workspace=? AND status='ready')`,savedArgs=[parent.id,version,v.active_format];
  const offset=(await db.prepare('SELECT COALESCE(MAX(position),-1)+1 position FROM board_uploads WHERE entry_id=?').bind(parent.id).first('position'));
  const result=await db.batch([
    db.prepare("UPDATE board_entries SET signature=?,title=?,body=? WHERE id=? AND kind='training' AND status='ready' AND signature=? AND "+guard).bind(version,content?.title??parent.title,content?.body??parent.body,parent.id,parent.signature,...args),
    db.prepare('UPDATE board_uploads SET entry_id=?,position=position+? WHERE entry_id=? AND '+saved).bind(parent.id,offset,operation,...savedArgs),
    db.prepare("UPDATE board_entries SET status='ready',day=? WHERE id=? AND "+saved).bind(version,operation,...savedArgs)
  ]);
  check(result[0].meta.changes===1,'Урок или права изменились. Обновите раздел.',409);return {id:parent.id,version};
}
