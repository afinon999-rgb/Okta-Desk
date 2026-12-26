import {setRoleArchived} from '../src/server/role-lifecycle.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {seed} from '../src/server/seed.js';
import {approveFixture} from './registration-fixture.mjs';
import {payrollMatrix,matrixForWeek,openPayrollWeek} from '../src/server/payroll-matrix.js';
import {emptyMatrix,matrixLegs} from '../src/payroll-matrix.js';
import {payrollTick,payrollReport} from '../src/server/payroll.js';
import {publishProjection} from '../src/server/schedule-projection.js';
import {assignRole,roleCatalog,saveRoleProfile,findRole} from '../src/server/role-profiles.js';
import {defaultRoles} from '../src/roles.js';
const now=Date.parse('2026-12-05T16:00:00+03:00'),day='2026-12-05';
async function fixture(t){const db=database();t.after(()=>db.close());await seed(db);
  for(const [id,role] of [['owner','manager'],['cook','cook'],['barista','barista']]){
    await db.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES(?,?,?,1,'brew','brew',1)").bind(id,id,role).run();await approveFixture(db,id);await db.prepare('UPDATE staff_registration SET full_name=? WHERE member_id=?').bind('Учебный '+id,id).run();
  }
  await db.prepare("INSERT INTO settings VALUES('owner/owner')").run();
  return {db,v:{id:'owner',role:'manager',is_owner:true,staff_access:true,active_format:'brew'}};
}
const command=(rules,previous='',effective=day)=>({id:crypto.randomUUID(),day:effective,previous,rules});
test('matrix API enforces private format, append-only versions, retry identity, concurrency, undo and cents roundtrip',async t=>{
  const {db,v}=await fixture(t);const rules=emptyMatrix();rules.amounts['kmv.barista.bar']='123.45';
  const call=input=>payrollMatrix(db,v,input,now);
  for(const actor of [{...v,is_owner:false},{...v,active_format:'fest'}])await assert.rejects(payrollMatrix(db,actor,null,now),{status:403});
  await assert.rejects(call(command(emptyMatrix())),/хотя бы одну/);
  const bad=structuredClone(rules);bad.roles.senior='unknown';await assert.rejects(call(command(bad)),/существующую/);
  const foreign=structuredClone(rules);foreign.qualifications.foreign='one';await assert.rejects(call(command(foreign)),/сотрудника/);
  const request=command(rules),saved=await call(request);assert.deepEqual(await call(request),saved);
  await assert.rejects(call({...request,rules:{...rules,includeYam:true}}),{status:409});
  const first=(await matrixForWeek(db,day));assert.equal(first.rules.amounts['kmv.barista.bar'],12345);
  const read=await call();assert.equal(read.head,saved.id);assert.equal(read.rules.amounts['kmv.barista.bar'],12345);
  const roundtrip={...read.rules,amounts:Object.fromEntries(Object.entries(read.rules.amounts).map(([k,n])=>[k,n==null?'':String(n/100)]))};
  const req=command(roundtrip,read.head);const second=await call(req);
  assert.equal((await matrixForWeek(db,day)).rules.amounts['kmv.barista.bar'],12345);
  assert.equal((await db.prepare('SELECT body FROM board_entries WHERE id=?').bind(saved.id).first()).body.includes('12345'),true);
  await assert.rejects(call(command(rules,read.head)),{status:409});
  await call({id:crypto.randomUUID(),day,previous:second.id,action:'undo'});
  const head=(await call()).head;await call({id:crypto.randomUUID(),day,previous:head,action:'undo'});
  // Undo the first version in a fresh store explicitly returns null rules and never includes Yam.
  const rows=await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='payroll-matrix'").first('n');assert.equal(rows,4);
  assert.equal(openPayrollWeek(now),day);
  await assert.rejects(call(command(rules,(await call()).head,'2026-11-28')),{status:409});
  const other=await fixture(t);const lone=await payrollMatrix(other.db,other.v,command(rules),now);
  await payrollMatrix(other.db,other.v,{id:crypto.randomUUID(),previous:lone.id,day,action:'undo'},now);
  assert.equal(await matrixForWeek(other.db,day),null);
});
test('matrix uses employee role for bar legs, explicit cook qualifications and unpaid halves; trainees have ordinary directional rights',()=>{
  const rules=emptyMatrix();rules.roles.senior='custom:senior';
  const row=code=>({area:'bar',branch:'kirova',city:'pyatigorsk',code});
  assert.deepEqual(matrixLegs(row('У+ВО'),{id:'p',role:'custom:senior'},rules).map(l=>l.key),['kmv.senior.bar','kmv.senior.waiter']);
  for(const code of ['ФО','ФБ','Р','unknown'])assert.deepEqual(matrixLegs(row(code),{id:'p',role:'barista'},rules),[]);
  rules.codes.ФО='full';assert.equal(matrixLegs(row('ФО'),{id:'p',role:'barista'},rules)[0].key,'kmv.barista.full');
  const kitchen=code=>({area:'kitchen',branch:'kirova',city:'pyatigorsk',code});
  assert.deepEqual(matrixLegs(kitchen('1'),{id:'p',role:'cook'},rules),[]);
  assert.equal(matrixLegs(kitchen('0,5Унеопл'),{id:'p',role:'cook'},rules)[0].unpaid,true);
  rules.qualifications.p='two';assert.equal(matrixLegs(kitchen('0,5В'),{id:'p',role:'cook'},rules)[0].halfUnits,1);
  assert.equal(matrixLegs(kitchen('ЗЦ'),{id:'p',role:'cook'},rules)[0].key,'prep.cook');
  assert.deepEqual(matrixLegs({...row('У'),branch:'yam',city:'moscow'},{id:'p',role:'barista'},rules),[]);
  rules.includeYam=true;
  for(const code of ['УО','ВО'])assert.equal(matrixLegs({...row(code),branch:'yam',city:'moscow'},{id:'p',role:'waiter'},rules)[0].key,'moscow.waiter.waiter');
  assert.equal(matrixLegs({...row('ФО'),branch:'yam',city:'moscow'},{id:'p',role:'waiter'},rules)[0].key,'moscow.waiter.full');
  rules.qualifications.p='senior';assert.equal(matrixLegs({...kitchen('1'),branch:'yam',city:'moscow'},{id:'p',role:'cook'},rules)[0].key,'moscow.kitchen.two');
  for(const [id,area] of [['barTrainee','bar'],['kitchenTrainee','kitchen']]){assert.equal(defaultRoles[id].area,area);assert.equal(defaultRoles[id].lead,false);assert.deepEqual(defaultRoles[id].permissions,defaultRoles.barista.permissions);}
});
test('closed payroll pins a matrix, halves are proportional, Yam defaults off and a later matrix cannot recalculate history',async t=>{
  const {db,v}=await fixture(t);const rules=emptyMatrix();rules.qualifications.cook='one';rules.amounts['kmv.kitchen.one']='201';rules.amounts['kmv.barista.bar']='101';
  const saved=await payrollMatrix(db,v,command(rules),now);
  const cook=await db.prepare('SELECT full_name FROM staff_registration WHERE member_id=?').bind('cook').first('full_name');
  const barista=await db.prepare('SELECT full_name FROM staff_registration WHERE member_id=?').bind('barista').first('full_name');
  await publishProjection(db,{expectedRevision:0,rows:[{day,name:cook,area:'kitchen',branch:'kirova',code:'0,5У'},{day,name:barista,area:'bar',branch:'kirova',code:'У'},{day,name:barista,area:'bar',branch:'yam',code:'В'}]},now);
  const close=Date.parse('2026-12-12T15:00:00+03:00');await payrollTick(db,close);
  const read=async()=>(await payrollReport(db,v,day,null,close)).report;
  const original=await read();assert.equal(original.employees.find(p=>p.id==='cook').total,10050);assert.equal(original.employees.find(p=>p.id==='barista').total,10100);
  const body=JSON.parse(await db.prepare("SELECT body FROM board_entries WHERE id=?").bind('payweek:brew:'+day).first('body'));assert.equal(body.matrixId,saved.id);assert.ok(body.rows.every(r=>r.branch!=='yam'));
  const next=structuredClone(rules);next.amounts['kmv.kitchen.one']='999';
  await payrollMatrix(db,v,command(next,saved.id,'2026-12-12'),close);
  assert.deepEqual((await read()).employees,original.employees);
  await assert.rejects(payrollMatrix(db,v,{id:crypto.randomUUID(),previous:(await payrollMatrix(db,v,null,close)).head,day,action:'undo'},close),{status:409});
});

test('future and current versions remain separate on edit and undo',async t=>{
  const {db,v}=await fixture(t);const rules=emptyMatrix();rules.amounts['kmv.barista.bar']='110';
  const save=(r,head,date)=>payrollMatrix(db,v,command(r,head,date),now);
  const a=await save(rules,'',day);const future=structuredClone(rules);future.amounts['kmv.barista.bar']='220';
  const b=await save(future,a.id,'2026-12-12');const current=structuredClone(rules);current.amounts['kmv.barista.bar']='130';
  const c=await save(current,b.id,day);let read=await payrollMatrix(db,v,null,now);
  assert.equal(read.byDay[day].rules.amounts['kmv.barista.bar'],13000);
  assert.equal(read.byDay['2026-12-12'].rules.amounts['kmv.barista.bar'],22000);
  await payrollMatrix(db,v,{id:crypto.randomUUID(),day:'2026-12-12',previous:c.id,action:'undo'},now);
  read=await payrollMatrix(db,v,null,now);
  assert.equal(read.byDay[day].rules.amounts['kmv.barista.bar'],13000);
  assert.equal(read.byDay['2026-12-12'].rules.amounts['kmv.barista.bar'],13000);
  assert.equal(read.byDay['2026-12-12'].exact,null);
});

test('new trainee roles are assignable from the existing catalog without changing the assigning owner',async t=>{
  const {db,v}=await fixture(t);const catalog=await roleCatalog(db);
  for(const [person,role] of [['cook','kitchenTrainee'],['barista','barTrainee']]){
    assert.ok(catalog[role]);await assignRole(db,{...v,staff_access:true},{id:person,role});
    assert.equal(await db.prepare('SELECT role FROM members WHERE id=?').bind(person).first('role'),role);
  }
  assert.equal(await db.prepare('SELECT role FROM members WHERE id=?').bind(v.id).first('role'),'manager');
});

test('archived qualifications do not assign cook pay to an employee with another current role',()=>{
  const rules=emptyMatrix();rules.qualifications['cook-a']='senior';rules.amounts['kmv.kitchen.senior']=99999;
  const row={area:'kitchen',branch:'kirova',city:'pyatigorsk',code:'1'};
  assert.deepEqual(matrixLegs(row,{id:'cook-a',role:'barista'},rules),[]);
  assert.deepEqual(matrixLegs(row,{id:'cook-a',role:'kitchenTrainer'},rules),[]);
});


test('closed payroll keeps an archived custom role title without re-enabling assignment or changing amounts',async t=>{
 const {db,v}=await fixture(t),id='custom:'+crypto.randomUUID(),title='Учебная историческая роль';
 await saveRoleProfile(db,{...v,staff_access:true},{id,title,area:'bar',lead:false,permissions:[],version:0,permission_matrix:2});
 await assignRole(db,{...v,staff_access:true},{id:'barista',role:id});
 const rules=emptyMatrix();rules.roles.senior=id;rules.amounts['kmv.senior.bar']='101';const saved=await payrollMatrix(db,v,command(rules),now);
 const name=await db.prepare("SELECT full_name FROM staff_registration WHERE member_id='barista'").first('full_name');
 await publishProjection(db,{expectedRevision:0,rows:[{day,name,area:'bar',branch:'kirova',code:'У'}]},now);
 const close=Date.parse('2026-12-12T15:00:00+03:00');await payrollTick(db,close);
 const read=async()=>(await payrollReport(db,v,day,null,close)).report;const original=await read();assert.equal(original.employees[0].lines[0].roleTitle,title);assert.equal(original.employees[0].lines[0].paid,10100);
 const next=structuredClone(rules);next.roles.senior='';await payrollMatrix(db,v,command(next,saved.id,'2026-12-12'),close);await assignRole(db,{...v,staff_access:true},{id:'barista',role:'barista'});
 const role=await findRole(db,id);await setRoleArchived(db,v,{id,version:role.version,archived:true,confirm_title:title,confirm_type:'Пользовательская роль'},close);
 assert.equal(await findRole(db,id),null);assert.equal((await roleCatalog(db))[id],undefined);assert.deepEqual((await read()).employees,original.employees);
});
