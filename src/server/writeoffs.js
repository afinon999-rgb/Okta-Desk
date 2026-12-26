import {inventoryUnits} from '../collections.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {canManageFormatRecords,canParticipate} from '../roles.js';
import {cafeDay} from '../shared.js';
import {check,list,str,sha256} from './common.js';
import {attachFiles,beginEntry,normalizeAttachments,uuid} from './media.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

function requireLocation(viewer,branch){
  check(viewer.locations.some(place=>place.id===branch),'Выберите точку списания.');
}

export async function saveWriteoff(env,viewer,input,now=Date.now(),ctx){
  check(canParticipate(viewer),'Для вашей должности доступен только просмотр.',403);
  const db=env.DB;
  const id=uuid(input.id),item=str(input.item,160),{branch,unit}=input;
  requireLocation(viewer,branch);
  check(typeof unit==='string'&&Object.hasOwn(inventoryUnits,unit),'Выберите единицу измерения.');
  const raw=str(input.quantity,20).replace(',','.');
  check(/^\d{1,9}(?:\.\d{1,3})?$/.test(raw)&&Number(raw)>0,'Введите положительный вес или количество до трёх знаков после запятой.');
  const quantity=String(Number(raw)),reason=str(input.reason,500,false);
  const body=JSON.stringify({quantity,unit,...(reason&&{reason})});
  if(input.photo!=null){
    const files=normalizeAttachments('writeoff',[input.photo]);
    // The automatic business day is not part of a user's request. A retry across
    // midnight must keep the original draft and its already uploaded photo.
    const draft=await db.prepare("SELECT day FROM board_entries WHERE id=? AND kind='writeoff' AND author=? AND workspace=?").bind(id,viewer.id,viewer.active_format).first();
    return beginEntry({id,kind:'writeoff',area:'',branch,day:draft?.day||cafeDay(now),title:item,body,files},env,viewer,ctx);
  }
  // Journal entries use the existing indexed, workspace-scoped board storage.
  // The item is its title. Its structured measurement belongs to this entry only.
  const [insert,stored]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
       VALUES(?,'writeoff','',?,?,?,?,?,?,'ready','',?) ON CONFLICT(id) DO NOTHING`)
      .bind(id,branch,cafeDay(now),item,body,viewer.id,now,viewer.active_format),
    db.prepare("SELECT id FROM board_entries WHERE id=? AND kind='writeoff' AND status='ready' AND signature='' AND author=? AND workspace=? AND branch=? AND title=? AND body=?")
      .bind(id,viewer.id,viewer.active_format,branch,item,body)
  ]);
  check(insert.meta.changes||stored.results.length,'Эта запись уже сохранена с другими данными.',409);
  return {id};
}

export async function editWriteoff(env,viewer,input){
  check(canManageFormatRecords(viewer),'Изменять списания может владелец, управляющий или шеф своего формата.',403);
  check(Object.keys(input).every(key=>['id','revision','branch','item','quantity','unit','reason'].includes(key)),'Переданы поля, закрытые для изменения.');
  const id=uuid(input.id),item=str(input.item,160),{branch,unit}=input;
  requireLocation(viewer,branch);
  check(typeof unit==='string'&&Object.hasOwn(inventoryUnits,unit),'Выберите единицу измерения.');
  const raw=str(input.quantity,20).replace(',','.');
  check(/^\d{1,9}(?:\.\d{1,3})?$/.test(raw)&&Number(raw)>0,'Введите положительный вес или количество до трёх знаков после запятой.');
  check(typeof input.revision==='string'&&/^(?:[a-f0-9]{64})?$/.test(input.revision),'Откройте списание заново.');
  const reason=str(input.reason,500,false),body=JSON.stringify({quantity:String(Number(raw)),unit,...reason&&{reason}});
  const revision=await sha256(JSON.stringify([input.revision,branch,item,body]));
  const db=env.DB;
  const guard=`id=? AND workspace=? AND kind='writeoff' AND status='ready' AND signature=?
    AND EXISTS(SELECT 1 FROM venues WHERE workspace=? AND id=?) AND EXISTS(SELECT 1 FROM venues WHERE workspace=? AND id=board_entries.branch) AND ${formatActor}`;
  const args=[id,viewer.active_format,input.revision,viewer.active_format,branch,viewer.active_format,...formatActorArgs(viewer)];
  const [,result]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT ?,'writeoff-history','',id,day,'',json_object(
        'before',json_object('branch',branch,'item',title,'data',json(body),'revision',signature),
        'after',json_object('branch',?,'item',?,'data',json(?),'revision',?)),?,?,'ready',?,workspace
      FROM board_entries WHERE ${guard}`).bind('writeoff-history:'+id+':'+revision,branch,item,body,revision,viewer.id,Date.now(),revision,...args),
    db.prepare(`UPDATE board_entries SET branch=?,title=?,body=?,signature=? WHERE ${guard} AND changes()=1`)
      .bind(branch,item,body,revision,...args)
  ]);
  if(!result.meta.changes){
    check(await env.DB.prepare('SELECT 1 WHERE '+formatActor).bind(...formatActorArgs(viewer)).first(),'Права изменились. Откройте раздел заново.',403);
    check(await env.DB.prepare("SELECT 1 FROM board_entries WHERE id=? AND workspace=? AND kind='writeoff' AND status='ready' AND signature=? AND branch=? AND title=? AND body=?")
      .bind(id,viewer.active_format,revision,branch,item,body).first(),'Списание уже изменили или удалили. Откройте его заново.',409);
  }
  return {id,revision};
}

export async function removeWriteoff(env,viewer,input){
  check(viewer.is_owner,'Удалять списания может только владелец.',403);
  const id=uuid(input.id),db=env.DB,args=[id,viewer.active_format,viewer.id];
  const target=`SELECT id FROM board_entries WHERE id=? AND workspace=? AND kind='writeoff'
    AND status IN ('ready','withdrawn') AND EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?)`;
  const files='SELECT object_key FROM board_uploads WHERE entry_id IN ('+target+') AND object_key IS NOT NULL';
  // Keep the ID until ordinary journal retention so a delayed creation retry cannot restore the entry.
  const [removed]=await db.batch([
    db.prepare("UPDATE board_entries SET status='withdrawn',title='',body='{}' WHERE id IN ("+target+')').bind(...args),
    db.prepare('INSERT OR IGNORE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+files+')').bind(...args),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+files+')').bind(...args),
    db.prepare('DELETE FROM board_uploads WHERE entry_id IN ('+target+')').bind(...args)
  ]);
  check(removed.meta.changes,'Списание не найдено в этом формате.',404);
  await sweepVoiceObjects(env).catch(()=>{});
  return {id};
}

export async function writeoffFolders(db,viewer){
  const rows=await list(db.prepare(`SELECT branch,COUNT(*) AS count,MAX(day) AS last_day FROM board_entries
    WHERE workspace=? AND kind='writeoff' AND status='ready' GROUP BY branch`).bind(viewer.active_format));
  const byBranch=new Map(rows.map(row=>[row.branch,row]));
  return {folders:viewer.locations.map(({id})=>byBranch.get(id)||{branch:id,count:0,last_day:null})};
}

export async function listWriteoffs(db,viewer,params){
  const branch=params.get('branch');
  requireLocation(viewer,branch);
  const args=[viewer.active_format,branch];
  let page='';
  if(params.get('cursor')){
    const [stamp,id,...extra]=params.get('cursor').split('.');
    check(!extra.length&&/^\d{10,16}$/.test(stamp),'Неизвестная страница.');
    page=' AND (e.created_at,e.id)<(?,?)';args.push(Number(stamp),uuid(id));
  }
  const found=await list(db.prepare(`SELECT e.id,e.signature AS revision,e.branch,e.day,e.title AS item,e.body->>'$.quantity' AS quantity,
    e.body->>'$.unit' AS unit,e.body->>'$.reason' AS reason,e.created_at,COALESCE(NULLIF(trim(r.full_name),''),m.name) AS author_name FROM board_entries e JOIN members m ON m.id=e.author LEFT JOIN staff_registration r ON r.member_id=m.id
    WHERE e.kind='writeoff' AND e.status='ready' AND e.workspace=? AND e.branch=?${page}
    ORDER BY e.created_at DESC,e.id DESC LIMIT 25`).bind(...args));
  const entries=found.slice(0,24),last=entries.at(-1);
  await attachFiles(db,entries);
  return {entries,cursor:found.length>entries.length?last.created_at+'.'+last.id:null};
}
