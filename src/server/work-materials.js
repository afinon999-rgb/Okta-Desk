import {materialBody} from './material-access.js';
import {canEditDuties,canEnterInitialDishStock,leadRoles,participationKey,roleProfile} from '../roles.js';
import {cafeDay} from '../shared.js';
import {check,str} from './common.js';
import {uuid} from './media.js';

const kinds=new Set(['duties','breakage']);
const dishKey=title=>title.normalize('NFC').replace(/\s+/gu,' ').toLowerCase();
const reportedBreakage=`(SELECT COALESCE(SUM(CAST(e.body AS INTEGER)),0) FROM board_entries e
  WHERE e.dish_count_id=dish_stocks.count_id AND e.kind='breakage' AND e.status='ready')`;

const receivedStock=reportedBreakage.replace("e.kind='breakage'","e.kind='dish-receipt'");

function currentMaterialActor(viewer,capability){
  const leads=leadRoles.map(role=>`'${role}'`).join(',');
  const participation=capability==='warehouses.manage'?` AND (CASE WHEN m.role IN ('other','techSpecialist') THEN EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='${participationKey}')
    ELSE NOT EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='!${participationKey}') END)`:'';
  const clause=viewer.is_owner?
    "EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)":
    `m.role=? AND COALESCE(r.version,0)=?
      AND COALESCE(r.lead,m.role IN (${leads}))=1 AND (
        EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='${capability}')
        OR m.role IN (${leads}) AND NOT EXISTS(
          SELECT 1 FROM json_each(r.permissions) WHERE value='!${capability}')
      )${participation}`;
  return {sql:`SELECT m.id FROM members m JOIN staff_registration s ON s.member_id=m.id
    LEFT JOIN role_profiles r ON r.id=m.role WHERE m.id=? AND m.active_format=?
    AND s.approval_status='approved' AND ${clause}`,
    args:[viewer.id,viewer.active_format,...viewer.is_owner?[]:[viewer.role,roleProfile(viewer).version]]};
}
async function stockMovement(db,viewer,{id,branch,receipt,items}){
  check(canEnterInitialDishStock(viewer),'Для вашей роли управление запасами закрыто.',403);
  check(Array.isArray(items)&&items.length>0&&items.length<=60,'Добавьте от одной до 60 позиций.');
  const rows=items.map((item,index)=>{
    const title=str(item?.title,160),quantity=item.quantity;
    check(Number.isSafeInteger(quantity)&&quantity>=(receipt?1:0)&&quantity<=100000,'Проверьте количество каждой позиции.');
    return {title,key:dishKey(title),quantity,count:id+':'+index};
  });
  check(new Set(rows.map(r=>r.key)).size===rows.length,'Объедините повторяющиеся позиции.');
  check(!receipt||rows.length===1,'Выберите одну позицию для прихода.');
  const {sql,args}=currentMaterialActor(viewer,'warehouses.manage'),payload=JSON.stringify(rows),workspace=viewer.active_format;
  const kind=receipt?'dish-receipt':'dish-opening',first=rows[0],now=Date.now();
  const free=receipt?'':` AND NOT EXISTS(SELECT 1 FROM json_each(?) j JOIN dish_stocks d
    ON d.workspace=? AND d.branch=? AND d.item_key=j.value->>'key')`;
  const writes=[];
  if(receipt)writes.push(db.prepare(`INSERT INTO dish_stocks(workspace,branch,item_key,title,count_id,quantity,version)
    SELECT ?,?,?,?,?,0,1 WHERE EXISTS(${sql}) AND NOT EXISTS(SELECT 1 FROM board_entries WHERE id=?)
    ON CONFLICT(workspace,branch,item_key) DO NOTHING`).bind(workspace,branch,first.key,first.title,first.count,...args,id));
  writes.push(db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace,dish_count_id)
    SELECT ?,?,'',?,?,?,?,?,?,'ready',?,?,(SELECT count_id FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?)
    WHERE EXISTS(${sql})${free} ON CONFLICT(id) DO NOTHING`).bind(id,kind,branch,cafeDay(now),first.title,String(first.quantity),viewer.id,now,payload,workspace,workspace,branch,first.key,...args,...receipt?[]:[payload,workspace,branch]));
  if(!receipt)writes.push(db.prepare(`INSERT INTO dish_stocks(workspace,branch,item_key,title,count_id,quantity,version)
    SELECT ?,?,value->>'key',value->>'title',value->>'count',value->>'quantity',1 FROM json_each(?) WHERE changes()=1`).bind(workspace,branch,payload));
  const result=await db.batch([...writes,db.prepare(sql).bind(...args),db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND kind=? AND author=? AND workspace=? AND branch=? AND signature=?`).bind(id,kind,viewer.id,workspace,branch,payload)]);
  check(result.at(-2).results.length,'Права изменились. Обновите раздел.',403);
  check(result.at(-1).results.length,'Одна из позиций уже внесена или запрос изменился. Обновите остатки.',409);
  return {id};
}

async function setDishStock(db,viewer,{id,branch,title,quantity,version,broken,received=0}){
  check(canEnterInitialDishStock(viewer),'Для вашей роли ввод начальных остатков закрыт.',403);
  check(Number.isSafeInteger(quantity)&&quantity>=0&&quantity<=100000,'Укажите остаток целыми штуками.');
  check(Number.isSafeInteger(version)&&version>=0&&Number.isSafeInteger(broken)&&broken>=0,'Обновите остатки по точке.');
  check(version===0||viewer.is_owner,'Уже внесённый остаток может изменить только владелец.',403);
  const key=dishKey(title),workspace=viewer.active_format;
  const {sql:actor,args:actorArgs}=currentMaterialActor(viewer,'warehouses.manage');
  const [change,stored]=await db.batch([
    db.prepare(`INSERT INTO dish_stocks(workspace,branch,item_key,title,count_id,quantity,version)
      SELECT ?,?,?,?,?,?,1 WHERE EXISTS(${actor})
      AND (?=0 OR EXISTS(SELECT 1 FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?))
      AND NOT EXISTS(SELECT 1 FROM dish_stocks WHERE count_id=?)
      AND NOT EXISTS(SELECT 1 FROM board_entries WHERE dish_count_id=?)
      ON CONFLICT(workspace,branch,item_key) DO UPDATE SET count_id=excluded.count_id,
        title=excluded.title,quantity=excluded.quantity,version=dish_stocks.version+1
      WHERE ?=1 AND dish_stocks.version=? AND `+reportedBreakage+'=? AND '+receivedStock+'=?')
      .bind(workspace,branch,key,title,id,quantity,...actorArgs,version,workspace,branch,key,id,id,Number(viewer.is_owner),version,broken,received),
    db.prepare(`SELECT stock.count_id,stock.quantity,stock.version FROM (${actor}) actor
      LEFT JOIN dish_stocks stock ON stock.workspace=? AND stock.branch=? AND stock.item_key=?`).bind(...actorArgs,workspace,branch,key)
  ]);
  const saved=stored.results[0];
  check(saved,'Права или рабочий формат изменились. Обновите раздел.',403);
  check(change.meta.changes||saved.count_id===id&&saved.version===version+1&&saved.quantity===quantity,
    version===0&&saved.count_id?'Начальный остаток для этой посуды уже указан на выбранной точке.':'Остаток изменился. Обновите записи по точке.',409);
  return {id};
}

export async function workMaterials(db,viewer,params,input){
  const kind=input?.kind??params.get('kind');
  check(kinds.has(kind),'Выберите раздел материалов.');
  if(!input){
    const after=params.get('cursor');
    let filter='',args=[kind,kind==='breakage'?'dish-receipt':kind,viewer.active_format];
    if(after){
      const [time,id,extra]=after.split('.');
      check(!extra&&/^\d{10,16}$/.test(time),'Обновите список.');
      filter=' AND (e.created_at,e.id)<(?,?)';args.push(Number(time),uuid(id));
    }
    const listing=db.prepare(`SELECT e.id,e.kind,e.branch,e.title,e.body,e.day,e.created_at,CASE WHEN e.kind='duties' THEN COALESCE(e.signature,'') END revision,
      COALESCE(NULLIF(trim(s.full_name),''),m.name) author_name FROM board_entries e
      JOIN members m ON m.id=e.author LEFT JOIN staff_registration s ON s.member_id=m.id
      WHERE e.kind IN (?,?) AND e.workspace=? AND e.status='ready'${filter}
      ORDER BY e.created_at DESC,e.id DESC LIMIT 31`).bind(...args);
    const queries=[listing];
    if(kind==='breakage'&&!after)queries.push(db.prepare(`SELECT branch,item_key,title,quantity+${receivedStock} AS quantity,${receivedStock} AS received,version,${reportedBreakage} AS broken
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
  check(kind==='duties'?canEditDuties(viewer):viewer.staff_access,'Недостаточно прав для добавления.',403);
  if(kind==='breakage'&&(input.items!==undefined||input.receipt===true)){
    const branch=str(input.branch,100);
    check(viewer.locations.some(p=>p.id===branch),'Выберите точку.');
    return stockMovement(db,viewer,{id,branch,receipt:input.receipt===true,items:input.items??[{title:input.title,quantity:input.quantity}]});
  }
  const title=str(input.title,160);
  let branch='',body;
  if(kind==='breakage'){
    branch=str(input.branch,100);
    check(viewer.locations.some(p=>p.id===branch),'Выберите точку.');
    if(input.set_stock===true)return setDishStock(db,viewer,{...input,id,branch,title});
    check(Number.isSafeInteger(input.quantity)&&input.quantity>0&&input.quantity<=100000,'Укажите количество целыми штуками.');
    body=String(input.quantity);
  }else{
    body=materialBody(input.duties,10000);check(body,'Укажите обязанности.');
    if(input.edit_id!==undefined){
      const edit=uuid(input.edit_id),previous=input.previous;
      check(typeof previous==='string'&&previous.length<=64,'Обновите должностную перед редактированием.');
      const actor=currentMaterialActor(viewer,'duties.manage');
      const [updated,permitted,stored]=await db.batch([
        db.prepare(`UPDATE board_entries SET title=?,body=?,signature=? WHERE id=? AND workspace=?
          AND kind='duties' AND status='ready' AND COALESCE(signature,'')=? AND EXISTS(${actor.sql})`)
          .bind(title,body,edit,id,viewer.active_format,previous,...actor.args),
        db.prepare(actor.sql).bind(...actor.args),
        db.prepare("SELECT signature,title,body FROM board_entries WHERE id=? AND workspace=? AND kind='duties' AND status='ready'").bind(id,viewer.active_format)
      ]);
      check(permitted.results.length,'Права изменились. Обновите раздел.',403);
      const entry=stored.results[0];
      check(entry,'Должностная больше не доступна.',404);
      check(updated.meta.changes||entry.signature===edit&&entry.title===title&&entry.body===body,'Должностная уже изменилась. Откройте свежую версию.',409);
      return {id,revision:edit};
    }
  }
  const now=Date.now();
  const actor=kind==='duties'?currentMaterialActor(viewer,'duties.manage'):null;
  const [insert,existing,permitted]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace,dish_count_id)
      SELECT ?,?,'',?,?,?,?,?,?,'ready','',?,(SELECT count_id FROM dish_stocks WHERE workspace=? AND branch=? AND item_key=?)
      WHERE ${actor?'EXISTS('+actor.sql+')':'1'}
      ON CONFLICT(id) DO NOTHING`)
      .bind(id,kind,branch,cafeDay(now),title,body,viewer.id,now,viewer.active_format,viewer.active_format,branch,kind==='breakage'?dishKey(title):null,...(actor?.args||[])),
    db.prepare(`SELECT 1 FROM board_entries WHERE id=? AND kind=? AND branch=? AND title=? AND body=? AND author=?
      AND workspace=? AND status='ready'`).bind(id,kind,branch,title,body,viewer.id,viewer.active_format),
    ...(actor?[db.prepare(actor.sql).bind(...actor.args)]:[])
  ]);
  if(actor)check(permitted.results.length,'Права изменились. Обновите раздел.',403);
  check(insert.meta.changes||existing.results.length,'Запись с этим номером уже изменилась.',409);
  return {id};
}
