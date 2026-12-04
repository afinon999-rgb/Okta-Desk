import {isLeader} from '../roles.js';
import {check,list,str} from './common.js';
import {googleSheetUrl} from './workspaces.js';

const warehouses={
  prep:{name:'ЗЦ',city:'Пятигорск'},
  training:{name:'Тренинг склад',city:'Пятигорск'},
  domodedovo:{name:'Склад ДмД',city:'Домодедово'}
};

export async function warehouseLinks(db,viewer,input){
  check(viewer.active_format==='brew'&&isLeader(viewer),'Склады доступны руководству Окта-Брю.',403);
  if(!input){
    const stored=new Map((await list(db.prepare('SELECT id,url,version FROM warehouse_links'))).map(row=>[row.id,row]));
    return {items:Object.entries(warehouses).map(([id,place])=>({id,...place,url:'',version:0,...stored.get(id)}))};
  }
  check(viewer.is_owner,'Ссылки на таблицы назначает владелец.',403);
  const {id,version}=input;
  check(typeof id==='string'&&Object.hasOwn(warehouses,id),'Выберите склад.');
  check(Number.isSafeInteger(version)&&version>=0,'Обновите список складов.');
  const raw=str(input.url,1500,false),url=raw?googleSheetUrl(raw):'';
  check(url!==undefined,'Введите ссылку на Google Таблицу.');
  const current=db.prepare('SELECT url,version FROM warehouse_links WHERE id=?').bind(id);
  const [change,stored]=await db.batch([
    db.prepare(`INSERT INTO warehouse_links(id,url,version)
      SELECT ?,?,1 WHERE EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?)
      AND (?=0 OR EXISTS(SELECT 1 FROM warehouse_links WHERE id=? AND version=?))
      ON CONFLICT(id) DO UPDATE SET url=excluded.url,version=warehouse_links.version+1
      WHERE warehouse_links.version=?`).bind(id,url,viewer.id,version,id,version,version),
    current
  ]);
  const saved=stored.results[0];
  check(change.meta.changes||saved?.version===version+1&&saved.url===url,'Ссылка изменилась. Обновите список.',409);
  return {id,url,version:saved.version};
}
