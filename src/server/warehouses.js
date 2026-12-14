import {canManageStock,leadRoles,participationKey,roleProfile} from '../roles.js';
import {check,list,str} from './common.js';
import {brewMember} from './conversations.js';
import {googleSheetUrl} from './workspaces.js';

const warehouses={
  prep:{name:'ЗЦ',city:'Пятигорск'},
  training:{name:'Тренинг склад',city:'Пятигорск'},
  domodedovo:{name:'Склад ДмД',city:'Домодедово'}
};

export async function warehouseLinks(db,viewer,input){
  check(viewer.active_format==='brew'&&viewer.staff_access&&viewer.role!=='assistant','Склады доступны сотрудникам Окта-Брю.',403);
  const editable=canManageStock(viewer);
  if(!input){
    const stored=new Map((await list(db.prepare('SELECT id,url,version FROM warehouse_links'))).map(row=>[row.id,row]));
    return {editable,items:Object.entries(warehouses).map(([id,place])=>{
      const row=stored.get(id);
      let url=row?.url||'';
      if(url&&!editable){
        const sheet=new URL(url);
        sheet.pathname=sheet.pathname.replace(/\/(?:edit|view)$/,'/preview');
        url=sheet.href;
      }
      return {id,...place,url,version:row?.version||0};
    })};
  }
  check(editable,'Для вашей роли управление складами закрыто.',403);
  const {id,version}=input;
  check(typeof id==='string'&&Object.hasOwn(warehouses,id),'Выберите склад.');
  check(Number.isSafeInteger(version)&&version>=0,'Обновите список складов.');
  const raw=str(input.url,1500,false),url=raw?googleSheetUrl(raw):'';
  check(url!==undefined,'Введите ссылку на Google Таблицу.');
  const current=db.prepare('SELECT url,version FROM warehouse_links WHERE id=?').bind(id);
  const leads=leadRoles.map(role=>`'${role}'`).join(',');
  const participation=`(CASE WHEN p.role IN ('other','techSpecialist') THEN EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='${participationKey}')
    ELSE NOT EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='!${participationKey}') END)`;
  const authority=`SELECT 1 FROM members p LEFT JOIN role_profiles r ON r.id=p.role
    WHERE p.id=? AND p.active_format='brew' AND ${brewMember}
    AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) OR
      (p.role=? AND COALESCE(r.version,0)=? AND COALESCE(r.lead,p.role IN (${leads}))=1
        AND (EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='warehouses.manage')
          OR p.role IN (${leads}) AND NOT EXISTS(SELECT 1 FROM json_each(r.permissions) WHERE value='!warehouses.manage'))
        AND ${participation}))`;
  const args=[viewer.id,viewer.role,roleProfile(viewer).version];
  const [change,stored,actor]=await db.batch([
    db.prepare(`INSERT INTO warehouse_links(id,url,version)
      SELECT ?,?,1 WHERE EXISTS(${authority})
      AND (?=0 OR EXISTS(SELECT 1 FROM warehouse_links WHERE id=? AND version=?))
      ON CONFLICT(id) DO UPDATE SET url=excluded.url,version=warehouse_links.version+1
      WHERE warehouse_links.version=?`).bind(id,url,...args,version,id,version,version),
    current,db.prepare(authority).bind(...args)
  ]);
  check(actor.results.length,'Права изменились. Обновите список складов.',403);
  const saved=stored.results[0];
  check(change.meta.changes||saved?.version===version+1&&saved.url===url,'Ссылка изменилась. Обновите список.',409);
  return {id,url,version:saved.version};
}
