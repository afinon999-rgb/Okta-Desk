import {reportUpdatedAt} from './support-order.js';
import {confirmedAfterPurge,pendingReportFiles} from './support-retention.js';
import {feedbackFilesJson,reportFilesJson,attachmentRecord,saveReportBundle} from './support-attachments.js';
import {canHandleReports} from '../roles.js';
import {canCreateReport,reportCreationRestricted,reportStatuses,reportFileCount,reportImageLimit,screenshotNames} from '../support.js';
import {check,changes,list,pick,str} from './common.js';
import {serveUpload,uuid} from './media.js';
import {multipart} from './chat-files.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {inspectBytes,inspectObject,openInspectedObject,withFileBudget} from './inspected-files.js';

function access(viewer){
  if(viewer.is_owner)return {where:'1=1',args:[]};
  return canHandleReports(viewer)?{where:'r.workspace=?',args:[viewer.active_format]}:
    {where:'r.workspace=? AND r.author=?',args:[viewer.active_format,viewer.id]};
}
export async function listReports(db,viewer,{before,status,verification}={}){
  const {where,args}=access(viewer),filter=status?pick(status,reportStatuses):null;
  check(verification===undefined||verification==='waiting','Неизвестный фильтр подтверждения.');
  const awaiting=verification==='waiting';
  const cursor=before==null?Number.MAX_SAFE_INTEGER:Number(before);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница.');
  const rows=await list(db.prepare(`SELECT r.seq,r.id,r.workspace,r.description,r.status,r.response,r.version,r.created_at,r.updated_at,
    r.verification,r.feedback,${feedbackFilesJson} feedback_files,
    COALESCE((SELECT msg.side='author' FROM support_report_messages msg WHERE msg.report_id=r.id ORDER BY msg.seq DESC LIMIT 1),0)
      AND COALESCE((SELECT msg.created_at FROM support_report_messages msg WHERE msg.report_id=r.id ORDER BY msg.seq DESC LIMIT 1),0)>=r.updated_at AS author_replied,
    (r.author=? AND r.workspace=?) AS own_report,
    (r.object_key IS NOT NULL) AS has_image,${reportFilesJson} attachments_json,coalesce(m.name,'Бывший сотрудник') AS author_name
    FROM support_reports r LEFT JOIN members m ON m.id=r.author
    WHERE ${where} AND r.seq<? ${filter?'AND r.status=?':''} ${awaiting?"AND r.status='in_progress' AND r.verification='waiting'":''} ORDER BY r.seq DESC LIMIT 26`).bind(viewer.id,viewer.active_format,...args,cursor,...(filter?[filter]:[])));
  const cleanup=viewer.active_format==='brew'&&filter==='resolved'&&!awaiting&&canHandleReports(viewer)?{pending_files:await pendingReportFiles(db)}:undefined;
  return {items:rows.slice(0,25).map(({attachments_json,feedback_files,...row})=>({...row,attachments:JSON.parse(attachments_json),feedback_files:JSON.parse(feedback_files)})),before:rows.length>25?rows[24].seq:null,...cleanup&&{cleanup}};
}
export const openReportCount=db=>db.prepare("SELECT COUNT(*) AS n FROM support_reports WHERE status='new'").first('n');

const requireManageGrant=` AND EXISTS(SELECT 1 FROM assistant_grants g JOIN members m ON m.id=g.requested_by
  JOIN staff_registration sr ON sr.member_id=m.id JOIN staff_registration approver ON approver.member_id=g.approved_by
  WHERE g.id=? AND g.status='active' AND g.workspace=r.workspace AND g.expires_at>? AND sr.approval_status='approved' AND approver.approval_status='approved'
    AND (m.home_format=g.workspace OR m.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))
    AND (m.role='techSpecialist' OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))
    AND EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value='support.manage'))`;

export async function reportMessages(db,viewer,{id,before,token,body},write=false,grant){
  id=uuid(id);
  const {where,args}=access(viewer);
  const report=await db.prepare('SELECT r.author,r.workspace FROM support_reports r WHERE r.id=? AND '+where).bind(id,...args).first();
  check(report,'Обращение недоступно.',404);
  if(write){
    token=uuid(token);
    body=str(body,2000);
    const side=!grant&&report.author===viewer.id&&report.workspace===viewer.active_format?'author':'specialist';
    const scope=where+(grant?requireManageGrant:'');
    const accessArgs=[id,...args,...(grant?[grant.id,Date.now()]:[])];
    const [,stored]=await db.batch([
      db.prepare(`INSERT INTO support_report_messages(token,report_id,author,side,body,created_at)
        SELECT ?,r.id,?,?,?,MAX(?,r.updated_at) FROM support_reports r WHERE r.id=? AND `+scope+' ON CONFLICT(token) DO NOTHING')
        .bind(token,viewer.id,side,body,Date.now(),...accessArgs),
      db.prepare('SELECT seq FROM support_report_messages WHERE token=? AND report_id=? AND author=? AND side=? AND body=?')
        .bind(token,id,viewer.id,side,body)
    ]);
    const message=stored.results[0];
    check(message,'Сообщение уже изменилось. Откройте обращение снова.',409);
    return message;
  }
  const cursor=Number(before??Number.MAX_SAFE_INTEGER);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неверная страница переписки.');
  const rows=await list(db.prepare(`SELECT m.seq,m.side,m.body,m.created_at, m.author=? AS own
    FROM support_report_messages m JOIN support_reports r ON r.id=m.report_id
    WHERE r.id=? AND m.seq<? AND `+where+' ORDER BY m.seq DESC LIMIT 31').bind(viewer.id,id,cursor,...args));
  return {items:rows.slice(0,30).reverse(),before:rows.length>30?rows[29].seq:null};
}

async function saveReport(env,viewer,id,description,file){
  const db=env.DB, digest=file?.digest??null;
  const previous=()=>db.prepare('SELECT seq,author,workspace,description,digest FROM support_reports WHERE id=?').bind(id).first();
  function receipt(row,created){
    check(row&&row.author===viewer.id&&row.workspace===viewer.active_format&&row.description===description&&row.digest===digest,
      'Номер обращения уже использован. Обновите страницу.',409);
    return {id,seq:row.seq,created};
  }
  const existing=await previous();if(existing)return receipt(existing,false);
  const now=Date.now(),key=file?'files/'+id+'/'+crypto.randomUUID():null;
  const approved="EXISTS(SELECT 1 FROM members m JOIN staff_registration sr ON sr.member_id=m.id WHERE m.id=? AND m.active_format=? AND sr.approval_status='approved' AND m.role NOT IN ('removed','assistant'))";
  const createAllowed=approved+" AND EXISTS(SELECT 1 FROM members m WHERE m.id=? AND (m.role NOT IN (SELECT value FROM json_each(?)) OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)))";
  const dailyLimit='(SELECT COUNT(*) FROM support_reports WHERE author=? AND created_at>=?)<30';
  if(file){
    check(env.BUCKET,'Хранилище скриншотов временно недоступно.',503);
    check(await db.prepare('SELECT '+dailyLimit+' AS available').bind(viewer.id,now-86400000).first('available'),
      'За сутки можно отправить до 30 обращений.',429);
    // The same durable cleanup queue already protects interrupted private voice uploads.
    await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,now+3600000).run();
  }
  let committed=false;
  try{
    if(file){
      const obj=await env.BUCKET.put(key,file.bytes,{httpMetadata:{contentType:file.mime}});
      check(obj?.size===file.bytes.byteLength&&obj.version&&obj.etag,'Не удалось сохранить скриншот целиком.',503);
    }
    const lease=file?" AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>(julianday('now')-2440587.5)*86400000)":'';
    const statement=db.prepare(`INSERT OR IGNORE INTO support_reports(id,workspace,author,description,created_at,updated_at,object_key,mime,size,digest)
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE `+createAllowed+' AND '+dailyLimit+lease)
      .bind(id,viewer.active_format,viewer.id,description,now,now,key,file?.mime??null,file?.bytes.byteLength??null,digest,viewer.id,viewer.active_format,viewer.id,JSON.stringify(reportCreationRestricted),viewer.id,now-86400000,...(file?[key]:[]));
    const insert=file?(await db.batch([statement,db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)').bind(key,key)]))[0]:await statement.run();
    committed=Boolean(changes(insert));
    const row=await previous();
    if(!row)check(await db.prepare('SELECT '+createAllowed+' AS allowed').bind(viewer.id,viewer.active_format,viewer.id,JSON.stringify(reportCreationRestricted)).first('allowed'),'Доступ к этому формату изменился.',403);
    if(!row&&file)check(await db.prepare('SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>?').bind(key,Date.now()).first(),
      'Истекло время загрузки. Отправьте обращение ещё раз.',503);
    check(row,'За сутки можно отправить до 30 обращений.',429);
    return receipt(row,committed);
  }finally{
    if(key&&!committed){
      try{
        await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)').bind(key,key).run();
        await sweepVoiceObjects(env);
      }catch{console.warn('Pending screenshot cleanup');}
    }
  }
}
export async function createReport(req,env,viewer){
  check(canCreateReport(viewer),'Для вашей должности создание обращений закрыто.',403);
  if(new URL(req.url).searchParams.get('media')==='1')return saveReportBundle(req,env,viewer,false);
  const limit=reportImageLimit+65536,declared=req.headers.get('Content-Length');
  if(declared!==null)check(Number.isSafeInteger(Number(declared))&&Number(declared)>0&&Number(declared)<=limit,'Скриншот должен быть до 4 МБ.',413);
  return withFileBudget((declared===null?limit:Number(declared))*3+1048576,async()=>{
    const form=await multipart(req,limit),id=uuid(form.get('id')),description=str(form.get('description'),3000);
    const files=form.getAll('file');check(files.length<=1,'Можно приложить один скриншот.');
    if(!files.length)return saveReport(env,viewer,id,description,null);
    const file=files[0];check(typeof file?.arrayBuffer==='function'&&Object.hasOwn(screenshotNames,file.type),'Выберите изображение PNG, JPEG или WebP.',415);
    check(file.size>0&&file.size<=reportImageLimit,'Скриншот должен быть до 4 МБ.',413);
    const bytes=await file.arrayBuffer(),mime=file.type,digest=await inspectBytes(screenshotNames[mime],mime,bytes);
    return saveReport(env,viewer,id,description,{mime,bytes,digest});
  });
}
async function saveReportEdit(env,viewer,id,version,description,file,removeImage){
  const db=env.DB,own='id=? AND author=? AND workspace=?',ownArgs=[id,viewer.id,viewer.active_format];
  const current=await db.prepare('SELECT * FROM support_reports WHERE '+own).bind(...ownArgs).first();
  check(current,'Обращение недоступно.',404);
  check(Number.isSafeInteger(version)&&version>=1,'Обновите обращение.');
  const matches=row=>row?.version===version+1&&row.description===description&&
    (file?row.digest===file.digest:removeImage?row.object_key===null:true);
  if(matches(current))return {id,version:current.version};
  check(current.version===version,'Обращение уже изменилось. Откройте его заново.',409);
  if(file&&!current.object_key){
    const extras=await db.prepare("SELECT COUNT(*) AS n FROM board_uploads WHERE entry_id='support-attachments:'||?").bind(id).first('n');
    check(extras<reportFileCount,'Можно приложить до десяти файлов.');
  }
  const key=file?'files/'+id+'/'+crypto.randomUUID():null;
  const objectKey=file?key:removeImage?null:current.object_key;
  const mime=file?file.mime:removeImage?null:current.mime,size=file?file.bytes.byteLength:removeImage?null:current.size;
  const digest=file?file.digest:removeImage?null:current.digest;
  let committed=false;
  try{
    if(file){
      check(env.BUCKET,'Хранилище скриншотов временно недоступно.',503);
      await db.prepare('INSERT INTO voice_object_cleanup(object_key,collect_after) VALUES(?,?)').bind(key,Date.now()+3600000).run();
      const obj=await env.BUCKET.put(key,file.bytes,{httpMetadata:{contentType:mime}});
      check(obj?.size===size&&obj.version&&obj.etag,'Не удалось сохранить скриншот целиком.',503);
    }
    const statements=[db.prepare(`UPDATE support_reports AS r SET description=?,object_key=?,mime=?,size=?,digest=?,
      version=version+1,updated_at=${reportUpdatedAt} WHERE ${own} AND version=?`)
      .bind(description,objectKey,mime,size,digest,Date.now(),...ownArgs,version)];
    if(current.object_key&&current.object_key!==objectKey)statements.push(db.prepare(`INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after)
      SELECT ?,0 WHERE changes()=1 AND EXISTS(SELECT 1 FROM support_reports WHERE id=? AND version=? AND object_key IS ?)`)
      .bind(current.object_key,id,version+1,objectKey));
    if(file)statements.push(db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)').bind(key,key));
    const [updated]=await db.batch(statements);committed=Boolean(changes(updated));
    if(!committed){
      const stored=await db.prepare('SELECT * FROM support_reports WHERE '+own).bind(...ownArgs).first();
      check(matches(stored),'Обращение уже изменилось. Откройте его заново.',409);
      return {id,version:stored.version};
    }
    if(current.object_key&&current.object_key!==objectKey)await sweepVoiceObjects(env).catch(()=>{});
    return {id,version:version+1};
  }finally{
    if(key&&!committed)try{
      await db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT ?,0 WHERE NOT EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)').bind(key,key).run();
      await sweepVoiceObjects(env);
    }catch{console.warn('Pending screenshot cleanup');}
  }
}

export async function editReport(req,env,viewer){
  if(new URL(req.url).searchParams.get('media')==='1')return saveReportBundle(req,env,viewer,true);
  const limit=reportImageLimit+65536,declared=req.headers.get('Content-Length');
  if(declared!==null)check(Number.isSafeInteger(Number(declared))&&Number(declared)>0&&Number(declared)<=limit,'Скриншот должен быть до 4 МБ.',413);
  return withFileBudget((declared===null?limit:Number(declared))*3+1048576,async()=>{
    const form=await multipart(req,limit),id=uuid(form.get('id')),description=str(form.get('description'),3000);
    check([...form.keys()].every(key=>['id','version','description','file','remove_image'].includes(key)),'Проверьте данные обращения.');
    const rawVersion=form.get('version');check(typeof rawVersion==='string'&&/^\d{1,15}$/.test(rawVersion),'Обновите обращение.');
    const removeImage=form.get('remove_image');check(removeImage===null||removeImage==='1','Проверьте удаление скриншота.');
    const files=form.getAll('file');check(files.length<=1,'Можно приложить один скриншот.');
    check(!(files.length&&removeImage==='1'),'Замените скриншот или удалите его — одновременно нельзя.',400);
    if(!files.length)return saveReportEdit(env,viewer,id,Number(rawVersion),description,null,removeImage==='1');
    const file=files[0];check(typeof file?.arrayBuffer==='function'&&Object.hasOwn(screenshotNames,file.type),'Выберите изображение PNG, JPEG или WebP.',415);
    check(file.size>0&&file.size<=reportImageLimit,'Скриншот должен быть до 4 МБ.',413);
    const bytes=await file.arrayBuffer(),mime=file.type,digest=await inspectBytes(screenshotNames[mime],mime,bytes);
    return saveReportEdit(env,viewer,id,Number(rawVersion),description,{mime,bytes,digest},false);
  });
}

export const reportAttachmentRecord=(db,viewer,id,file)=>attachmentRecord(db,id,file,access(viewer));
export async function reportAttachment(req,env,viewer,id,file){
  const row=await reportAttachmentRecord(env.DB,viewer,id,file);
  return serveUpload(req,env,row.id,row.workspace,row);
}
export async function reportImage(env,viewer,id,head=false){
  const {where,args}=access(viewer);
  const row=await env.DB.prepare('SELECT r.id,r.workspace,r.object_key,r.mime,r.size,r.digest FROM support_reports r WHERE r.id=? AND '+where)
    .bind(uuid(id),...args).first();
  check(row?.object_key,'Скриншот недоступен.',404);
  const snap=await inspectObject(env,{...row,kind:'support',name:screenshotNames[row.mime]});
  const headers={'Content-Type':row.mime,'Content-Length':String(row.size),'Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff','Content-Security-Policy':"default-src 'none'; sandbox"};
  if(head)return new Response(null,{headers});
  return new Response((await openInspectedObject(env.BUCKET,snap)).body,{headers});
}
export async function updateReport(db,viewer,b,grant){
  check(canHandleReports(viewer),'Обращения обрабатывают владелец и технический специалист.',403);
  const id=uuid(b.id),status=pick(b.status,reportStatuses),reply=str(b.response,2000,false);
  const confirm=b.request_confirmation===true,override=b.owner_override===true;
  check(b.owner_override===undefined||typeof b.owner_override==='boolean','Проверьте ручную смену статуса.');
  check(!override||viewer.is_owner&&!grant,'Изменить статус вручную может только владелец.',403);
  check(b.request_confirmation===undefined||typeof b.request_confirmation==='boolean','Проверьте запрос подтверждения.');
  check(!confirm||status==='in_progress'&&reply,'Для проверки сотрудником оставьте ответ и статус «В работе».');
  check(Number.isSafeInteger(b.version)&&b.version>=1,'Обновите обращение.');
  const {where,args}=access(viewer);
  const guard=grant?requireManageGrant:'';
  const result=await db.prepare(`UPDATE support_reports AS r SET status=?,response=?,
    verification=CASE WHEN ?=1 THEN 'waiting'
      WHEN ?=1 AND ?<>'in_progress' AND verification IN ('waiting','needs_work') THEN 'none'
      WHEN verification='confirmed' AND ?<>'resolved' THEN 'none' ELSE verification END,
    version=version+1,updated_at=${reportUpdatedAt} WHERE r.id=? AND r.version=? AND
    (?=1 OR ?='in_progress' OR ?=r.status OR verification IN ('none','confirmed')) AND `+where+guard)
    .bind(status,reply,Number(confirm),Number(override),status,status,Date.now(),id,b.version,Number(override),status,status,...args,...(grant?[grant.id,Date.now()]:[])).run();
  if(!changes(result)){
    const current=await db.prepare('SELECT r.status,r.response,r.version,r.verification FROM support_reports r WHERE r.id=? AND '+where).bind(id,...args).first();
    check(current,'Обращение недоступно.',404);
    const underReview=['waiting','needs_work'].includes(current.verification);
    check(!underReview||override||status==='in_progress'||status===current.status,
      'Идёт проверка автором. Сменить этот статус вручную может владелец.',409);
    check(current.version===b.version+1&&current.status===status&&current.response===reply&&(!confirm||current.verification==='waiting'),'Обращение уже изменилось. Обновите список.',409);
  }
  return {id,version:b.version+1};
}

export async function reportFeedback(db,viewer,body){
  const id=uuid(body.id),version=body.version,accepted=body.accepted;
  const reopen=body.reopen===true;
  check(typeof accepted==='boolean'&&Number.isSafeInteger(version)&&version>=1&&
    (body.reopen===undefined||typeof body.reopen==='boolean'&&(!reopen||!accepted)),'Обновите обращение.');
  const feedback=accepted?'':str(body.feedback,1500);
  const status=accepted?'resolved':'in_progress',verification=accepted?'confirmed':'needs_work';
  const own='id=? AND author=? AND workspace=?',args=[id,viewer.id,viewer.active_format];
  const previous=reopen?"status='resolved'":"status='in_progress' AND verification='waiting'";
  const updated=await db.prepare(`UPDATE support_reports AS r SET status=?,verification=?,feedback=CASE WHEN ? THEN feedback ELSE ? END,
    version=version+1,updated_at=${reportUpdatedAt} WHERE ${own} AND version=? AND ${previous}`)
    .bind(status,verification,Number(accepted),feedback,Date.now(),...args,version).run();
  if(!changes(updated)){
    const row=await db.prepare('SELECT verification,feedback,version FROM support_reports WHERE '+own).bind(...args).first();
    if(!row&&accepted&&viewer.active_format==='brew'&&await confirmedAfterPurge(db,id,viewer.id,version+1))return {id,status,version:version+1};
    check(row,'Обращение недоступно.',404);
    if(!accepted)check(!await db.prepare("SELECT 1 FROM board_entries WHERE id=? AND kind='support-attachments'").bind('support-feedback:'+id+':'+version).first(),'Замечание уже отправлено с фото.',409);
    check(row.version===version+1&&row.verification===verification&&(accepted||row.feedback===feedback),'Обращение изменилось. Заново откройте ответ специалиста.',409);
  }
  return {id,status,version:version+1};
}
