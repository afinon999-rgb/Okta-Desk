import {activeRoleSql} from './role-lifecycle.js';
import {check,list} from './common.js';
import {cafeDay,dayDelta} from '../shared.js';
import {roleCatalog} from './role-profiles.js';
import {rublesToCents} from './payroll-manual.js';
import {matrixFields,matrixRoles,qualifications} from '../payroll-matrix.js';
import {uuid} from './media.js';
const where="workspace='brew' AND kind='payroll-matrix'";
const headSql=`SELECT id,day,body FROM board_entries WHERE ${where} ORDER BY json_extract(body,'$.version') DESC LIMIT 1`;
export function openPayrollWeek(now=Date.now()){
  const day=cafeDay(now),weekday=new Date(day+'T12:00:00Z').getUTCDay();
  const saturday=dayDelta(day,-((weekday+1)%7));
  return now<Date.parse(saturday+'T15:00:00+03:00')?dayDelta(saturday,-7):saturday;
}
async function latestByDay(db){
  const rows=await list(db.prepare(`SELECT id,day,body FROM board_entries WHERE ${where} ORDER BY json_extract(body,'$.version') DESC`));
  const dates=new Map();for(const row of rows)if(!dates.has(row.day))dates.set(row.day,{...row,...JSON.parse(row.body)});
  return dates;
}
function effectiveMatrix(dates,day){
  return [...dates.values()].filter(r=>r.day<=day&&r.active!==false).sort((a,b)=>b.day.localeCompare(a.day))[0]||null;
}
export async function matrixForWeek(db,day){
  const row=effectiveMatrix(await latestByDay(db),day);
  return row?{id:row.id,rules:row.rules}:null;
}
export async function pinnedMatrix(db,id){
  if(!id)return null;
  const row=await db.prepare(`SELECT body FROM board_entries WHERE ${where} AND id=?`).bind(id).first();
  check(row,'Не найдена сохранённая версия ставок.',409);
  return JSON.parse(row.body).rules;
}
export async function payrollMatrix(db,v,input,now=Date.now()){
  check(v.is_owner&&v.active_format==='brew','Настройки доступны владельцу Окта-Брю.',403);
  const [head,catalog,people]=await Promise.all([db.prepare(headSql).first(),roleCatalog(db,'brew'),list(db.prepare(`SELECT m.id,s.full_name name,m.role FROM members m JOIN staff_registration s ON s.member_id=m.id WHERE s.approval_status='approved' AND (m.home_format='brew' OR m.dual_access=1)`))]);
  const day=openPayrollWeek(now),old=head?JSON.parse(head.body):null;
  const dates=await latestByDay(db),nextDay=dayDelta(day,7);
  const byDay=Object.fromEntries([day,nextDay].map(d=>{const effective=effectiveMatrix(dates,d),exact=dates.get(d);return [d,{rules:effective?.rules||null,exact:exact&&exact.active!==false?exact.id:null}];}));
  if(!input)return {day,nextDay,byDay,head:head?.id||'',rules:byDay[day].rules,history:await list(db.prepare(`SELECT id,day,created_at FROM board_entries WHERE ${where} ORDER BY json_extract(body,'$.version') DESC LIMIT 20`)),roles:catalog,people};
  const id='paymatrix:'+uuid(input.id),request=JSON.stringify({day:input.day,previous:input.previous||'',action:input.action||'save',rules:input.rules||null});
  const existing=await db.prepare(`SELECT body FROM board_entries WHERE id=? AND ${where}`).bind(id).first();
  if(existing){check(JSON.parse(existing.body).request===request,'Версия уже сохранена с другими данными.',409);return {id};}
  check([day,dayDelta(day,7)].includes(input.day),'Ставки можно вводить только с начала открытой недели.',409);
  check((head?.id||'')===(input.previous||''),'Настройки уже изменились. Откройте их заново.',409);
  const target=dates.get(input.day);
  let rules,active=true;
  if(input.action==='undo'){
    check(target&&target.active!==false,'Для этой даты нет версии для отмены.',409);
    rules=target.before?.rules??null;active=target.before?.active??false;
  }else{
    check(!input.action||input.action==='save','Неизвестное действие.');
    const r=input.rules;check(r&&typeof r==='object','Заполните матрицу.');
    const roles={};for(const key of Object.keys(matrixRoles)){
      const role=r.roles?.[key]||'';check(!role||Object.hasOwn(catalog,role),'Выберите существующую должность.');roles[key]=role;
    }
    const assigned=Object.values(roles).filter(Boolean);check(new Set(assigned).size===assigned.length,'Одна должность не может занимать две колонки.');
    const amounts={};for(const [key] of matrixFields)amounts[key]=rublesToCents(r.amounts?.[key]);
    check(Object.values(amounts).some(n=>n!==null),'Введите хотя бы одну ставку перед включением матрицы.');
    check(typeof r.includeYam==='boolean','Проверьте настройку Ям.');
    const qs={};check(r.qualifications&&typeof r.qualifications==='object'&&!Array.isArray(r.qualifications),'Проверьте квалификацию.');
    for(const [person,q] of Object.entries(r.qualifications)){if(!q)continue;check(people.some(p=>p.id===person)&&Object.hasOwn(qualifications,q),'Выберите сотрудника Окта-Брю и квалификацию.');qs[person]=q;}
    const codes={};for(const code of ['ФО','ФБ','Р']){const value=r.codes?.[code];check(['clarify','bar','waiter','full'].includes(value),'Укажите трактовку кода.');codes[code]=value;}
    rules={roles,amounts,qualifications:qs,codes,includeYam:r.includeYam};
  }
  // An inactive undo can expose an earlier date rather than target.before.
  // Validate that effective snapshot, and guard its roles again at the INSERT.
  const resultingDates=new Map(dates);
  resultingDates.set(input.day,{day:input.day,rules,active});
  const effectiveRules=effectiveMatrix(resultingDates,input.day)?.rules;
  if(effectiveRules)for(const role of Object.values(effectiveRules.roles||{}))check(!role||Object.hasOwn(catalog,role),'Роль из матрицы недоступна. Сначала восстановите её из архива.',409);
  const body=JSON.stringify({version:(old?.version||0)+1,rules,active,before:target?{rules:target.rules,active:target.active!==false}:null,request});
  const result=await db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT ?,'payroll-matrix','','',?,'',?,?,?,'ready','','brew'
    WHERE COALESCE((${headSql.replace('SELECT id,day,body','SELECT id')}),'')=?
    AND NOT EXISTS(SELECT 1 FROM board_entries WHERE id=?)
    AND NOT EXISTS(SELECT 1 FROM json_each(json_extract(?,'$.roles')) requested_role WHERE requested_role.value<>'' AND NOT (${activeRoleSql('requested_role.value')}))
    AND EXISTS(SELECT 1 FROM settings s JOIN members m ON s.id='owner/'||m.id JOIN staff_registration r ON r.member_id=m.id WHERE m.id=? AND m.active_format='brew' AND r.approval_status='approved')`).bind(id,input.day,body,v.id,now,input.previous||'','payweek:brew:'+input.day,JSON.stringify(effectiveRules??null),v.id).run();
  check(result.meta.changes,'Неделя закрыта или настройки уже изменились. Откройте их заново.',409);
  return {id};
}
