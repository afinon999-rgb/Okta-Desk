import {canParticipate,isLeader} from '../roles.js';
import {cafeDay} from '../shared.js';
import {check,str} from './common.js';
import {uuid} from './media.js';

const kinds=new Set(['duties','breakage']);
const dishKey=title=>title.normalize('NFC').replace(/\s+/gu,' ').toLowerCase();
const reportedBreakage=`(SELECT COALESCE(SUM(CAST(e.body AS INTEGER)),0) FROM board_entries e
  WHERE e.dish_count_id=dish_stocks.count_id AND e.kind='breakage' AND e.status='ready')`;

async function setDishStock(db,viewer,{id,branch,title,quantity,version,broken}){
  check(viewer.is_owner,'Остатки посуды меняет владелец.',403);
  check(Number.isSafeInteger(quantity)&&quantity>=0&&quantity<=100000,'Укажите остаток целыми штуками.');
  check(Number.isSafeInteger(version)&&version>=0&&Number.isSafeInteger(broken)&&broken>=0,'Обновите остатки по точке.');
  const key=dishKey(title),workspace=viewer.active_format;
  const [change,stored]=await db.batch([
    db.prepare(`INSERT INTO dish_stocks(workspace,branch,item_key,title,count_id,quantity,version)
      SELECT ?,?,?,?,?,?,1 WHERE EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?)
      AND (?=0 OR EXISTS(SELECT 1 FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?))
      AND NOT EXISTS(SELECT 1 FROM dish_stocks WHERE count_id=?)
      AND NOT EXISTS(SELECT 1 FROM board_entries WHERE dish_count_id=?)
      ON CONFLICT(workspace,branch,item_key) DO UPDATE SET count_id=excluded.count_id,
        title=excluded.title,quantity=excluded.quantity,version=dish_stocks.version+1
      WHERE dish_stocks.version=? AND `+reportedBreakage+'=?')
      .bind(workspace,branch,key,title,id,quantity,viewer.id,version,workspace,branch,key,id,id,version,broken),
    db.prepare('SELECT count_id,quantity,version FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?').bind(workspace,branch,key)
  ]);
  const saved=stored.results[0];
  check(change.meta.changes||saved?.count_id===id&&saved.version===version+1&&saved.quantity===quantity,
    'Остаток изменился. Обновите записи по точке.',409);
  return {id};
}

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
    const listing=db.prepare(`SELECT e.id,e.branch,e.title,e.body,e.day,e.created_at,
      COALESCE(NULLIF(trim(s.full_name),''),m.name) author_name FROM board_entries e
      JOIN members m ON m.id=e.author LEFT JOIN staff_registration s ON s.member_id=m.id
      WHERE e.kind=? AND e.workspace=? AND e.status='ready'${filter}
      ORDER BY e.created_at DESC,e.id DESC LIMIT 31`).bind(...args);
    const queries=[listing];
    if(kind==='breakage'&&!after)queries.push(db.prepare(`SELECT branch,item_key,title,quantity,version,${reportedBreakage} AS broken
      FROM dish_stocks WHERE workspace=? ORDER BY title`).bind(viewer.active_format));
    const [page,stock]=await db.batch(queries);
    const rows=page.results;
    const entries=rows.slice(0,30),last=entries.at(-1);
    return {entries,cursor:rows.length===31?last.created_at+'.'+last.id:null,...stock&&{stock:stock.results}};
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
    if(input.set_stock===true)return setDishStock(db,viewer,{...input,id,branch,title});
    check(Number.isSafeInteger(input.quantity)&&input.quantity>0&&input.quantity<=100000,'Укажите количество целыми штуками.');
    body=String(input.quantity);
  }else{
    body=str(input.duties,10000);
  }
  const now=Date.now();
  const [insert,existing]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace,dish_count_id)
      VALUES(?,?,'',?,?,?,?,?,?,'ready','',?,(SELECT count_id FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?))
      ON CONFLICT(id) DO NOTHING`)
      .bind(id,kind,branch,cafeDay(now),title,body,viewer.id,now,viewer.active_format,viewer.active_format,branch,kind==='breakage'?dishKey(title):null),
    db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND kind=? AND branch=? AND title=? AND body=? AND author=?
      AND workspace=? AND status='ready'`).bind(id,kind,branch,title,body,viewer.id,viewer.active_format)
  ]);
  check(insert.meta.changes||existing.results.length,'Запись с этим номером уже изменилась.',409);
  return {id};
}
