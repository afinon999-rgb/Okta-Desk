import {inventoryUnits} from '../collections.js';
import {changeJournal} from './journal-change.js';
import {canParticipate} from '../roles.js';
import {cafeDay} from '../shared.js';
import {check,list,str} from './common.js';
import {attachFiles,beginEntry,normalizeAttachments,uuid} from './media.js';


function requireLocation(viewer,branch){
  check(viewer.locations.some(place=>place.id===branch),'Выберите точку списания.');
}

export async function saveWriteoff(env,viewer,input,now=Date.now(),ctx){
  check(canParticipate(viewer),'Для вашей должности доступен только просмотр.',403);
  const db=env.DB;
  const id=uuid(input.id),{title:item,branch,body}=writeoffFields(viewer,input);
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

function writeoffFields(viewer,input){
  const item=str(input.item,160),{branch}=input;
  requireLocation(viewer,branch);
  const unit=str(input.unit,20,false);
  check(!unit||Object.hasOwn(inventoryUnits,unit),'Выберите единицу измерения из списка.');
  const raw=str(input.quantity,20,false).replace(',','.');
  check(!raw||/^\d{1,9}(?:\.\d{1,3})?$/.test(raw)&&Number(raw)>0,'Введите положительный вес или количество до трёх знаков после запятой.');
  // Keep string fields for existing clients and preserve the original JSON order for retries.
  const quantity=raw?String(Number(raw)):'',reason=str(input.reason,500,false);
  const body=JSON.stringify({quantity,unit,...(reason&&{reason})});
  return {branch,title:item,body};
}

export function editWriteoff(env,viewer,input){
  return changeJournal(env.DB,viewer,uuid(input.id),'writeoff','edit',input,writeoffFields(viewer,input));
}

export function removeWriteoff(env,viewer,input){
  return changeJournal(env.DB,viewer,uuid(input.id),'writeoff','remove',input);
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
  const found=await list(db.prepare(`SELECT e.id,${viewer.id?'e.author,':''}e.signature AS revision,e.branch,e.day,e.title AS item,e.body->>'$.quantity' AS quantity,
    e.body->>'$.unit' AS unit,e.body->>'$.reason' AS reason,e.created_at,COALESCE(NULLIF(trim(r.full_name),''),m.name) AS author_name FROM board_entries e JOIN members m ON m.id=e.author LEFT JOIN staff_registration r ON r.member_id=m.id
    WHERE e.kind='writeoff' AND e.status='ready' AND e.workspace=? AND e.branch=?${page}
    ORDER BY e.created_at DESC,e.id DESC LIMIT 25`).bind(...args));
  const entries=found.slice(0,24),last=entries.at(-1);
  await attachFiles(db,entries);
  return {entries,cursor:found.length>entries.length?last.created_at+'.'+last.id:null};
}
