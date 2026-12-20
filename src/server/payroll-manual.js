import {check,list,sha256,str} from './common.js';
import {uuid} from './media.js';
import {validDay} from '../shared.js';

const manual="kind='payroll-manual' AND workspace='brew'";
const baseWriter=`EXISTS(SELECT 1 FROM members actor WHERE actor.id=? AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||actor.id) OR EXISTS(SELECT 1 FROM settings WHERE id='staff-grant/brew/payroll/'||actor.role||'/'||actor.id) AND actor.home_format='brew' AND actor.role IN ('manager','kitchenChef','barChef','sousChef')) AND actor.active_format='brew' AND EXISTS(SELECT 1 FROM staff_registration WHERE member_id=actor.id AND approval_status='approved'))`;
export const manualActions=new Set(['add-person','manual-shift','bonus','void-manual']);

export function rublesToCents(value){
  if(value===''||value==null)return null;
  const text=String(value).replace(',','.');
  check(/^\d{1,7}(?:\.\d{1,2})?$/.test(text),'Введите сумму в рублях, до двух знаков после запятой.');
  const [rub,coins='']=text.split('.');
  return Number(rub)*100+Number(coins.padEnd(2,'0'));
}

export async function manualPayrollRows(db,week){
  const rows=await list(db.prepare(`SELECT e.id,e.title person,e.body,e.status,COALESCE(s.full_name,m.name) author
    FROM board_entries e JOIN members m ON m.id=e.author LEFT JOIN staff_registration s ON s.member_id=m.id
    WHERE e.kind='payroll-manual' AND e.workspace='brew' AND e.day=? AND e.status IN ('ready','withdrawn')
    ORDER BY e.created_at,e.id`).bind(week));
  return rows.map(({body,...row})=>({...row,...JSON.parse(body)}));
}

export async function saveManualPayroll(db,v,start,end,input,people,rows,now){
  check((v.is_owner||v.payroll_grant)&&v.active_format==='brew','Ручные начисления добавляет владелец Окта-Брю.',403);
  const action=input.action;
  let target;
  if(!v.is_owner){
    target=action==='void-manual'?rows.find(r=>r.id==='pay-event:'+input.id)?.person:input.person;
    check(target&&target!==v.id&&await db.prepare("SELECT id FROM members WHERE id=? AND home_format='brew' AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||members.id)").bind(target).first(),'Начисления себе, владельцам и вне Окта-Брю недоступны.',403);
  }
  const targetGuard="EXISTS(SELECT 1 FROM members target JOIN staff_registration tr ON tr.member_id=target.id WHERE target.id=? AND target.id<>? AND target.home_format='brew' AND tr.approval_status='approved' AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||target.id))";
  const writer=v.is_owner?baseWriter:baseWriter+' AND '+targetGuard,writeArgs=v.is_owner?[v.id]:[v.id,target,v.id];
  if(action==='void-manual'){
    const id='pay-event:'+uuid(input.id);
    const [changed,current]=await db.batch([
      db.prepare(`UPDATE board_entries SET status='withdrawn',signature=json_object('voidBy',?,'voidAt',?)
        WHERE ${manual} AND id=? AND day=? AND status='ready' AND ${writer}`).bind(v.id,now,id,start,...writeArgs),
      db.prepare(`SELECT status FROM board_entries WHERE ${manual} AND id=? AND day=? AND ${writer}`).bind(id,start,...writeArgs)
    ]);
    check(changed.meta.changes||current.results[0]?.status==='withdrawn','Ручная запись недоступна.',409);
    return {id,status:'withdrawn'};
  }
  let person;
  if(action==='add-person'&&input.name){
    const name=str(input.name,120).normalize('NFC').replace(/\s+/gu,' ');
    check(/\p{L}/u.test(name)&&!/[\p{Cc}\p{Cf}]/u.test(name),'Введите имя человека.');
    const key=name.normalize('NFKC').toLocaleLowerCase('ru').replaceAll('ё','е');
    person={id:'outside:'+await sha256(JSON.stringify([start,key])),name};
  }else{
    const id=str(input.person,200),registered=people.find(p=>p.id===id);
    const saved=rows.find(row=>row.person===id&&row.status==='ready');
    person=registered?{id,name:registered.full_name}:saved?{id,name:saved.name}:null;
    check(person,'Выберите сотрудника команды или добавьте человека в эту неделю.');
  }
  let id;
  const record={action,name:person.name};
  if(action==='add-person'){
    id='pay-person:'+JSON.stringify([start,person.id]);
  }else{
    id='pay-event:'+uuid(input.id);
    const date=input.date;
    check(validDay(date)&&date>=start&&date<=end,'Дата должна входить в выбранную неделю.');
    record.date=date;record.note=str(input.note,400,false);
    record.paid=rublesToCents(input.amount);
    check(record.paid!==null&&(action!=='bonus'||record.paid>0),'Укажите сумму начисления.');
    if(action==='manual-shift'){
      check(['bar','kitchen'].includes(input.area)&&[0.5,1].includes(input.units),'Укажите направление и длительность смены.');
      const branch=str(input.branch,100);
      check(await db.prepare("SELECT 1 FROM venues WHERE workspace='brew' AND id=?").bind(branch).first()
        ||branch==='internal:prep-kitchen'&&input.area==='kitchen','Выберите точку смены.');
      Object.assign(record,{branch,area:input.area,units:input.units});
    }
  }
  const body=JSON.stringify(record);
  const [written,same]=await db.batch([
    db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT ?,'payroll-manual','','',?,?,?,?,?,'ready','','brew' WHERE ${writer} ON CONFLICT(id) DO NOTHING`)
      .bind(id,start,person.id,body,v.id,now,...writeArgs),
    db.prepare(`SELECT status FROM board_entries WHERE ${manual} AND id=? AND day=? AND title=? AND (body=? OR ?='add-person') AND ${writer}`)
      .bind(id,start,person.id,body,action,...writeArgs)
  ]);
  check(written.meta.changes||same.results.length,'Эта запись уже сохранена с другими данными. Обновите ведомость.',409);
  return {id,person:person.id,status:same.results[0]?.status||'ready'};
}

export function addManualTotals(rows,groupFor){
  for(const entry of rows){
    const group=groupFor(entry.person,entry.name);
    if(entry.action==='add-person')continue;
    (group.manual||=[]).push(entry);
    if(entry.status==='withdrawn')continue;
    group.total+=entry.paid;
    if(entry.action==='bonus')group.bonuses=(group.bonuses||0)+entry.paid;
    else{
      group[entry.area]+=entry.units;
      if(entry.paid===0)group.unpaid+=entry.units;
    }
  }
}
