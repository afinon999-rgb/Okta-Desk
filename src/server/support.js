import {canHandleReports} from '../roles.js';
import {reportStatuses,reportImageLimit,screenshotNames} from '../support.js';
import {check,changes,list,pick,str} from './common.js';
import {uuid} from './media.js';
import {multipart} from './chat-files.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {inspectBytes,inspectObject,openInspectedObject,withFileBudget} from './inspected-files.js';

function access(viewer){
  if(viewer.is_owner)return {where:'1=1',args:[]};
  return canHandleReports(viewer)?{where:'r.workspace=?',args:[viewer.active_format]}:
    {where:'r.workspace=? AND r.author=?',args:[viewer.active_format,viewer.id]};
}
export async function listReports(db,viewer,{before,status}={}){
  const {where,args}=access(viewer),filter=status?pick(status,reportStatuses):null;
  const cursor=before==null?Number.MAX_SAFE_INTEGER:Number(before);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница.');
  const rows=await list(db.prepare(`SELECT r.seq,r.id,r.workspace,r.description,r.status,r.response,r.version,r.created_at,r.updated_at,
    r.verification,r.feedback,(r.author=? AND r.workspace=?) AS own_report,
    (r.object_key IS NOT NULL) AS has_image,coalesce(m.name,'Бывший сотрудник') AS author_name
    FROM support_reports r LEFT JOIN members m ON m.id=r.author
    WHERE ${where} AND r.seq<? ${filter?'AND r.status=?':''} ORDER BY r.seq DESC LIMIT 26`).bind(viewer.id,viewer.active_format,...args,cursor,...(filter?[filter]:[])));
  return {items:rows.slice(0,25),before:rows.length>25?rows[24].seq:null};
}
export const openReportCount=db=>db.prepare("SELECT COUNT(*) AS n FROM support_reports WHERE status='new'").first('n');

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
      SELECT ?,?,?,?,?,?,?,?,?,? WHERE `+approved+' AND '+dailyLimit+lease)
      .bind(id,viewer.active_format,viewer.id,description,now,now,key,file?.mime??null,file?.bytes.byteLength??null,digest,viewer.id,viewer.active_format,viewer.id,now-86400000,...(file?[key]:[]));
    const insert=file?(await db.batch([statement,db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM support_reports WHERE object_key=?)').bind(key,key)]))[0]:await statement.run();
    committed=Boolean(changes(insert));
    const row=await previous();
    if(!row)check(await db.prepare('SELECT '+approved+' AS allowed').bind(viewer.id,viewer.active_format).first('allowed'),'Доступ к этому формату изменился.',403);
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
  const confirm=b.request_confirmation===true;
  check(b.request_confirmation===undefined||typeof b.request_confirmation==='boolean','Проверьте запрос подтверждения.');
  check(!confirm||status==='in_progress'&&reply,'Для проверки сотрудником оставьте ответ и статус «В работе».');
  check(Number.isSafeInteger(b.version)&&b.version>=1,'Обновите обращение.');
  const {where,args}=access(viewer);
  const guard=grant?` AND EXISTS(SELECT 1 FROM assistant_grants g JOIN members m ON m.id=g.requested_by
    JOIN staff_registration sr ON sr.member_id=m.id JOIN staff_registration approver ON approver.member_id=g.approved_by
    WHERE g.id=? AND g.status='active' AND g.workspace=r.workspace AND g.expires_at>? AND sr.approval_status='approved' AND approver.approval_status='approved'
      AND (m.home_format=g.workspace OR m.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))
      AND (m.role='techSpecialist' OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))
      AND EXISTS(SELECT 1 FROM json_each(g.scopes) WHERE value='support.manage'))`:'';
  const result=await db.prepare(`UPDATE support_reports AS r SET status=?,response=?,
    verification=CASE WHEN ?=1 THEN 'waiting' WHEN verification='confirmed' AND ?<>'resolved' THEN 'none' ELSE verification END,
    version=version+1,updated_at=? WHERE r.id=? AND r.version=? AND (?<>'resolved' OR verification IN ('none','confirmed')) AND `+where+guard)
    .bind(status,reply,Number(confirm),status,Date.now(),id,b.version,status,...args,...(grant?[grant.id,Date.now()]:[])).run();
  if(!changes(result)){
    const current=await db.prepare('SELECT r.status,r.response,r.version,r.verification FROM support_reports r WHERE r.id=? AND '+where).bind(id,...args).first();
    check(current,'Обращение недоступно.',404);
    check(status!=='resolved'||!['waiting','needs_work'].includes(current.verification),'Для закрытия нужно подтверждение автора обращения.',409);
    check(current.version===b.version+1&&current.status===status&&current.response===reply&&(!confirm||current.verification==='waiting'),'Обращение уже изменилось. Обновите список.',409);
  }
  return {id,version:b.version+1};
}

export async function reportFeedback(db,viewer,body){
  const id=uuid(body.id),version=body.version,accepted=body.accepted;
  check(typeof accepted==='boolean'&&Number.isSafeInteger(version)&&version>=1,'Обновите обращение.');
  const feedback=accepted?'':str(body.feedback,1500);
  const status=accepted?'resolved':'in_progress',verification=accepted?'confirmed':'needs_work';
  const own='id=? AND author=? AND workspace=?',args=[id,viewer.id,viewer.active_format];
  const updated=await db.prepare(`UPDATE support_reports SET status=?,verification=?,feedback=CASE WHEN ? THEN feedback ELSE ? END,
    version=version+1,updated_at=? WHERE ${own} AND version=? AND status='in_progress' AND verification='waiting'`)
    .bind(status,verification,Number(accepted),feedback,Date.now(),...args,version).run();
  if(!changes(updated)){
    const row=await db.prepare('SELECT verification,feedback,version FROM support_reports WHERE '+own).bind(...args).first();
    check(row,'Обращение недоступно.',404);
    check(row.version===version+1&&row.verification===verification&&(accepted||row.feedback===feedback),'Обращение изменилось. Заново откройте ответ специалиста.',409);
  }
  return {id,status,version:version+1};
}
