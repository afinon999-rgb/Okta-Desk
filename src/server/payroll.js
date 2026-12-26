import {activeRoleSql} from './role-lifecycle.js';
import {matrixForWeek,pinnedMatrix} from './payroll-matrix.js';
import {matrixLegs} from '../payroll-matrix.js';
import {cities} from '../collections.js';
import {defaultRoles,isLeader} from '../roles.js';
import {cafeDay,dayDelta,validDay} from '../shared.js';
import {isUnpaidKitchenShift} from '../schedule-rules.js';
import {check,list,str} from './common.js';
import {roleCatalog,roleRows} from './role-profiles.js';
import {uuid} from './media.js';
import {addManualTotals,manualActions,manualPayrollRows,rublesToCents,saveManualPayroll} from './payroll-manual.js';

const dayMs=86400000, nextCheck=new WeakMap(), running=new WeakMap();
const normalize=value=>String(value||'').normalize('NFKC').trim().toLocaleLowerCase('ru').replaceAll('ё','е').split(/\s+/u).sort().join(' ');
export function lastPayWeek(now=Date.now()){
  const today=cafeDay(now),weekday=new Date(today+'T12:00:00Z').getUTCDay();
  let saturday=dayDelta(today,-((weekday+1)%7));
  if(now<Date.parse(saturday+'T15:00:00+03:00'))saturday=dayDelta(saturday,-7);
  return {start:dayDelta(saturday,-7),end:dayDelta(saturday,-1),saturday};
}
const barMarks={У:[['barista','morning']],В:[['barista','evening']],УО:[['waiter','morning']],ВО:[['waiter','evening']],
  'У+ВО':[['barista','morning'],['waiter','evening']],'УО+В':[['waiter','morning'],['barista','evening']]};
export function payLegs(row,role,venueCity){
  const mark=row.code.toUpperCase().replaceAll(',','.').replace(/\s/g,'');
  if(row.branch==='kitchen_unassigned'||!row.branch)return [];
  if(row.area==='bar')return (barMarks[mark]||[]).map(([position,period])=>({role:position,period,halfUnits:2,city:venueCity}));
  if(row.area!=='kitchen'||!['1','1.0','ЗЦ','0.5','0.5У','0.5В','1НЕОПЛ','0.5УНЕОПЛ'].includes(mark))return [];
  const prep=row.branch==='internal:prep-kitchen'||mark==='ЗЦ';
  return [{role:prep?'prepCook':role,period:'base',halfUnits:mark.startsWith('0.5')?1:2,unpaid:isUnpaidKitchenShift(mark),city:prep?'pyatigorsk':venueCity}];
}
function insertRecord(db,{id,kind,branch='',area='',day,title='',body,author,now,roleGuard}){
  return db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT ?,?,?,?,?,?,?,?,?,'ready','','brew' WHERE ${roleGuard?activeRoleSql('?'):'1'} ON CONFLICT(id) DO NOTHING`).bind(id,kind,area,branch,day,title,JSON.stringify(body),author,now,...(roleGuard?[roleGuard]:[]));
}
async function directory(db){
  return list(db.prepare(`SELECT m.id,s.full_name,m.role FROM members m JOIN staff_registration s ON s.member_id=m.id
    WHERE s.approval_status='approved' AND (m.home_format='brew' OR m.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id))`));
}
function aliasKey(week,row){
  return 'pay-alias:'+JSON.stringify([week,row.area,row.branch,row.line||0,normalize(row.name)]);
}
function findPerson(week,row,people,aliases){
  const alias=aliases.get(aliasKey(week,row));
  if(alias)return people.find(p=>p.id===alias);
  const key=normalize(row.name),matches=people.filter(person=>normalize(person.full_name)===key);
  return matches.length===1?matches[0]:undefined;
}
async function aliases(db,week){
  const rows=await list(db.prepare("SELECT id,json_extract(body,'$') person FROM board_entries WHERE workspace='brew' AND kind='payroll-alias' AND status='ready' AND day=?").bind(week));
  return new Map(rows.map(r=>[r.id,r.person]));
}
async function saveWeek(db,week,now){
  const id='payweek:brew:'+week.start;
  if(await db.prepare('SELECT id FROM board_entries WHERE id=?').bind(id).first())return true;
  const source=await db.prepare(`SELECT p.revision,p.first_day,p.end_day,p.rosters,r.rosters review FROM schedule_publication p
    LEFT JOIN schedule_publication r ON r.id=2 AND r.revision=p.revision AND r.digest=p.digest WHERE p.id=1`).first();
  if(!source||source.first_day>week.start||source.end_day<week.saturday)return false;
  const owner=await db.prepare("SELECT m.id FROM settings s JOIN members m ON s.id='owner/'||m.id LIMIT 1").first();
  if(!owner)return false;
  const [people,venues]=await Promise.all([directory(db),list(db.prepare("SELECT id,city FROM venues WHERE workspace='brew'"))]);
  const cityByBranch=new Map(venues.map(row=>[row.id,row.city])),emptyAliases=new Map();
  const matrix=await matrixForWeek(db,week.start);
  const rows=[];
  for(const [branch,days] of Object.entries(JSON.parse(source.rosters))){
    if(branch==='yam'&&!matrix?.rules?.includeYam)continue; // This source was approved for the schedule display only.
    for(const [day,entries] of Object.entries(days))if(day>=week.start&&day<=week.end)for(const item of entries){
      const person=findPerson(week.start,{...item,branch},people,emptyAliases);
      rows.push({day,branch,city:cityByBranch.get(branch)||'',...item,...person&&{person}});
    }
  }
  const review=source.review?JSON.parse(source.review).filter(item=>(item.branch!=='yam'||matrix?.rules?.includeYam)&&item.day>=week.start&&item.day<=week.end):[];
  await insertRecord(db,{id,kind:'payroll-week',day:week.start,body:{end:week.end,revision:source.revision,rows,review,matrixId:matrix?.id||null},author:owner.id,now}).run();
  return true;
}
export async function payrollTick(db,now=Date.now()){
  if(running.has(db))return running.get(db);
  if((nextCheck.get(db)||0)>now)return;
  const week=lastPayWeek(now);
  const job=(async()=>{
    const latest=await db.prepare("SELECT max(day) latest FROM board_entries WHERE workspace='brew' AND kind='payroll-week'").first('latest');
    if(latest){
      const first=await db.prepare('SELECT first_day FROM schedule_publication WHERE id=1').first('first_day');
      // Resume intervening complete weeks still covered by the last manual import.
      if(first)for(let start=dayDelta(week.start,-7);start>latest&&start>=first;start=dayDelta(start,-7)){
        await saveWeek(db,{start,end:dayDelta(start,6),saturday:dayDelta(start,7)},now);
      }
    }
    const saved=await saveWeek(db,week,now);
    const boundary=Date.parse(week.saturday+'T15:00:00+03:00')+7*dayMs;
    nextCheck.set(db,saved?boundary:Math.min(boundary,now+60000));
  })();
  running.set(db,job);
  try{return await job;}finally{running.delete(db);}
}
const ratesQuery="SELECT title role,branch city,day,body FROM board_entries WHERE workspace='brew' AND kind='payroll-rate' AND status='ready'";
export async function salaryRates(db,v,role,input){
  check(v.is_owner&&v.active_format==='brew','Ставки настраивает владелец.',403);
  check(Object.hasOwn(await roleCatalog(db,'brew'),role),'Должность не найдена.',404);
  if(!input)return {rates:(await list(db.prepare(ratesQuery+' AND title=? ORDER BY day DESC,branch').bind(role))).map(r=>({...r,values:JSON.parse(r.body)}))};
  const {city,day}=input;check(Object.hasOwn(cities,city)&&validDay(day),'Укажите город и дату начала действия.');
  const values={base:rublesToCents(input.base),morning:rublesToCents(input.morning),evening:rublesToCents(input.evening)};
  check(Object.values(values).some(n=>n!==null),'Введите хотя бы одну ставку.');
  const id='payrate:'+role+':'+city+':'+day,now=Date.now();
  const old=await db.prepare('SELECT body FROM board_entries WHERE id=?').bind(id).first();
  const body=JSON.stringify(values);
  if(old){
    if(old.body===body)return {id};
    check(input.previous===old.body,'Ставка уже менялась. Откройте её заново.',409);
    const result=await db.prepare(`UPDATE board_entries SET body=?,author=?,created_at=? WHERE id=? AND body=? AND EXISTS(SELECT 1 FROM settings WHERE id='owner/'||?) AND ${activeRoleSql('?')}`).bind(body,v.id,now,id,old.body,v.id,role).run();
    check(result.meta.changes,'Ставка уже менялась.',409);
  }else{
    const result=await insertRecord(db,{id,kind:'payroll-rate',area:'',branch:city,day,title:role,body:values,author:v.id,now,roleGuard:role}).run();
    check(result.meta.changes,'Ставка уже создана. Обновите данные.',409);
  }
  return {id};
}
export async function payrollReport(db,v,week,input,now=Date.now()){
  check(isLeader(v)||v.payroll_grant,'Раздел ЗП доступен руководству.',403);
  await payrollTick(db,now);
  const weeks=await list(db.prepare("SELECT DISTINCT day FROM board_entries WHERE kind IN ('payroll-week','payroll-manual') AND workspace='brew' AND status IN ('ready','withdrawn') ORDER BY day DESC"));
  const start=week||weeks[0]?.day;
  if(!start&&!input)return {weeks:[],report:null};
  check(validDay(start)&&new Date(start+'T12:00:00Z').getUTCDay()===6,'Выберите неделю с субботы по пятницу.');
  if(!weeks.some(w=>w.day===start))weeks.push({day:start});
  weeks.sort((a,b)=>b.day.localeCompare(a.day));
  const base=await db.prepare("SELECT body FROM board_entries WHERE id=? AND kind='payroll-week'").bind('payweek:brew:'+start).first();
  const source=base?JSON.parse(base.body):{end:dayDelta(start,6),revision:null,rows:[],review:[]};
  const manual=await manualPayrollRows(db,start);
  if(input){
    if(v.payroll_grant&&!isLeader(v))check(manualActions.has(input.action),'Доступны только ручные начисления.',403);
    if(manualActions.has(input.action))return saveManualPayroll(db,v,start,source.end,input,await directory(db),manual,now);
    if(input.action==='alias'){
      const id=str(input.person,200),target=source.rows.find(r=>r.area===input.area&&r.name===input.name&&r.branch===input.branch&&(r.line||0)===(input.line||0));
      check(target,'Этой строки нет в отчёте.');
      check((await directory(db)).some(p=>p.id===id),'Выберите сотрудника команды.');
      const key=aliasKey(start,target);
      const previous=await db.prepare('SELECT body FROM board_entries WHERE id=?').bind(key).first();
      if(previous){check(JSON.parse(previous.body)===id,'Для этой строки уже выбран другой сотрудник.',409);return {id};}
      const saved=await insertRecord(db,{id:key,kind:'payroll-alias',area:target.area,branch:target.branch,day:start,title:normalize(target.name),body:id,author:v.id,now}).run();
      check(saved.meta.changes,'Сопоставление уже изменилось.',409);return {id};
    }
    check(input.action==='comment','Неизвестное действие.');
    const employee=str(input.person,200),comment=str(input.comment,1400),id=uuid(input.id);
    const people=await directory(db),links=await aliases(db,start);
    check(source.rows.some(r=>(r.person||findPerson(start,r,people,links))?.id===employee)||manual.some(row=>row.person===employee&&row.status==='ready'),'Сотрудника нет в отчёте.');
    const [saved,existing]=await db.batch([insertRecord(db,{id,kind:'payroll-comment',day:start,title:employee,body:comment,author:v.id,now}),
      db.prepare("SELECT id FROM board_entries WHERE id=? AND kind='payroll-comment' AND day=? AND title=? AND body=? AND author=?").bind(id,start,employee,JSON.stringify(comment),v.id)]);
    check(saved.meta.changes||existing.results.length,'Комментарий уже сохранён с другими данными.',409);return {id};
  }
  const [people,links,rates,comments]=await Promise.all([directory(db),aliases(db,start),list(db.prepare(ratesQuery+' AND day<=? ORDER BY day DESC').bind(source.end)),
    list(db.prepare(`SELECT e.title person,json_extract(e.body,'$') text,COALESCE(s.full_name,m.name) author FROM board_entries e
      JOIN members m ON m.id=e.author LEFT JOIN staff_registration s ON s.member_id=m.id
      WHERE e.kind='payroll-comment' AND e.workspace='brew' AND e.day=? ORDER BY e.created_at,e.id`).bind(start))]);
  const matrix=await pinnedMatrix(db,source.matrixId);
  // Display-only dictionary: archived titles never re-enter assignment catalogs.
  const roleTitles=Object.fromEntries([...Object.values(defaultRoles),...await list(roleRows(db))].map(role=>[role.id,role.title]));
  const grouped=new Map(),unknown=new Map();
  function groupFor(id,name){
    if(!grouped.has(id))grouped.set(id,{id,name,bar:0,kitchen:0,unpaid:0,total:0,pending:[],lines:[]});
    return grouped.get(id);
  }
  for(const row of source.rows){
    const person=row.person||findPerson(start,row,people,links);
    if(!person){
      const key=aliasKey(start,row);
      if(!unknown.has(key))unknown.set(key,{name:row.name,area:row.area,branch:row.branch,line:row.line||0,shifts:[]});
      unknown.get(key).shifts.push({day:row.day,code:row.code});
      continue;
    }
    const group=groupFor(person.id,person.full_name);
    const managed=matrix&&Object.values(matrix.roles).includes(person.role);
    const legacy=payLegs(row,person.role,row.city);
    const legs=matrix?(managed||legacy.some(l=>l.unpaid)?matrixLegs(row,person,matrix):legacy.map(l=>({...l,role:person.role}))):legacy;
    if(!legs.length){group.pending.push(row.day+' · '+row.code+' · Требует уточнения');continue;}
    for(const leg of legs){
      const amount=rates.find(r=>r.role===leg.role&&r.city===leg.city&&r.day<=row.day);
      const values=amount?JSON.parse(amount.body):{};
      const rate=matrix&&managed?matrix.amounts[leg.key]:values[leg.period]??values.base;
      const units=leg.halfUnits/2;group[row.area]+=units;
      if(leg.unpaid)group.unpaid+=units;
      const paid=leg.unpaid?0:rate==null?null:Math.round(rate*units);
      if(paid==null)group.pending.push(row.day+' · '+row.code+' · Ставка не указана');
      else group.total+=paid;
      group.lines.push({day:row.day,area:row.area,code:row.code,branch:row.branch,role:leg.role,roleTitle:roleTitles[leg.role]||leg.role,period:leg.period,units,paid});
    }
  }
  addManualTotals(manual,groupFor);
  const unmatched=[...unknown.values()];
  const peopleList=people.map(({id,full_name})=>({id,name:full_name}));
  const manualPeople=new Map();
  if(v.is_owner||v.payroll_grant){
    for(const entry of manual)if(entry.status==='ready')manualPeople.set(entry.person,{id:entry.person,name:entry.name});
    for(const person of peopleList)manualPeople.set(person.id,person);
  }

  if(v.payroll_grant&&!v.is_owner){
    const allowed=new Set((await list(db.prepare("SELECT m.id FROM members m JOIN staff_registration r ON r.member_id=m.id WHERE m.home_format='brew' AND r.approval_status='approved' AND m.id<>? AND NOT EXISTS(SELECT 1 FROM settings WHERE id='owner/'||m.id)").bind(v.id))).map(p=>p.id));
    for(const id of manualPeople.keys())if(!allowed.has(id))manualPeople.delete(id);
  }
  return {weeks,report:{start,end:source.end,revision:source.revision,employees:[...grouped.values()].sort((a,b)=>a.name.localeCompare(b.name,'ru')),
    unmatched,review:source.review,comments},manualPeople:[...manualPeople.values()].sort((a,b)=>a.name.localeCompare(b.name,'ru')),people:unmatched.length?peopleList:[]};
}
