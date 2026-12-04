import {canParticipate,isLeader} from '../roles.js';
import {cafeDay} from '../shared.js';
import {check,list,str} from './common.js';
import {uuid} from './media.js';

const kinds=new Set(['duties','breakage']);
export async function workMaterials(db,viewer,params,input){
  const kind=input?.kind??params.get('kind');
  check(kinds.has(kind),'Выберите раздел материалов.');
  if(!input){
    const after=params.get('cursor');
    let filter='',args=[kind,viewer.active_format];
    if(after){
      const [time,id,extra]=after.split('.');
      check(!extra&&/^\d{10,16}$/.test(time),'Обновите список.');
      filter=' AND (e.created_at,e.id)<(?,?)';args.push(Number(time),uuid(id));
    }
    const rows=await list(db.prepare(`SELECT e.id,e.branch,e.title,e.body,e.day,e.created_at,
      COALESCE(NULLIF(trim(s.full_name),''),m.name) author_name FROM board_entries e
      JOIN members m ON m.id=e.author LEFT JOIN staff_registration s ON s.member_id=m.id
      WHERE e.kind=? AND e.workspace=? AND e.status='ready'${filter}
      ORDER BY e.created_at DESC,e.id DESC LIMIT 31`).bind(...args));
    const entries=rows.slice(0,30),last=entries.at(-1);
    return {entries,cursor:rows.length===31?last.created_at+'.'+last.id:null};
  }
  const id=uuid(input.id);
  if(input.remove){
    check(viewer.is_owner,'Удалять материалы может только владелец.',403);
    const result=await db.prepare(`UPDATE board_entries SET status='archived-material' WHERE id=? AND kind=? AND workspace=?
      AND EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?)`).bind(id,kind,viewer.active_format,viewer.id).run();
    check(result.meta.changes,'Запись не найдена.',404);
    return {id};
  }
  check(kind==='duties'?isLeader(viewer):canParticipate(viewer),'Недостаточно прав для добавления.',403);
  const title=str(input.title,160);
  let branch='',body;
  if(kind==='breakage'){
    branch=str(input.branch,100);
    check(viewer.locations.some(p=>p.id===branch),'Выберите точку.');
    check(Number.isSafeInteger(input.quantity)&&input.quantity>0&&input.quantity<=100000,'Укажите количество целыми штуками.');
    body=String(input.quantity);
  }else{
    body=str(input.duties,10000);
  }
  const now=Date.now();
  const [insert,existing]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      VALUES(?,?,'',?,?,?,?,?,?,'ready','',?) ON CONFLICT(id) DO NOTHING`)
      .bind(id,kind,branch,cafeDay(now),title,body,viewer.id,now,viewer.active_format),
    db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND kind=? AND branch=? AND title=? AND body=? AND author=?
      AND workspace=? AND status='ready'`).bind(id,kind,branch,title,body,viewer.id,viewer.active_format)
  ]);
  check(insert.meta.changes||existing.results.length,'Запись с этим номером уже изменилась.',409);
  return {id};
}
