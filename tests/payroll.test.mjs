import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {seed} from '../src/server/seed.js';
import {payLegs,lastPayWeek,payrollTick,payrollReport,salaryRates} from '../src/server/payroll.js';
import {publishProjection} from '../src/server/schedule-projection.js';
import {approveFixture} from './registration-fixture.mjs';

const cutoff=Date.parse('2026-12-05T15:00:00+03:00'),start='2026-11-28';
test('Saturday closes the previous Friday at exactly 15:00 Moscow and crosses year boundaries',()=>{
  assert.equal(lastPayWeek(cutoff-1).start,'2026-11-21');
  assert.deepEqual(lastPayWeek(cutoff),{start,end:'2026-12-04',saturday:'2026-12-05'});
  assert.equal(lastPayWeek(Date.parse('2027-01-02T15:00:00+03:00')).start,'2026-12-26');
  const legs=code=>payLegs({area:'bar',code,branch:'kirova'},'manager','pyatigorsk').map(s=>[s.period,s.role]);
  assert.deepEqual(legs('У+ВО'),[['morning','barista'],['evening','waiter']]);
  assert.deepEqual(legs('УО+В'),[['morning','waiter'],['evening','barista']]);
  for(const code of ['ФБ','ФО','Р'])assert.deepEqual(legs(code),[]);
});
test('saved roster yields one weekly report, missing pay stays pending and rates apply per city, role and date',async t=>{
  const db=database();t.after(()=>db.close());await seed(db);
  const people=[['owner','manager','Владелец Проверочный'],['a','cook','Первый Проверочный'],['b','cook','Второй Проверочный']];
  for(const [id,role,name] of people){
    await db.prepare("INSERT INTO members(id,name,role,role_confirmed,home_format,active_format,joined_at) VALUES(?,?,?,1,'brew','brew',1)").bind(id,id,role).run();
    await approveFixture(db,id);
    await db.prepare('UPDATE staff_registration SET full_name=? WHERE member_id=?').bind(name,id).run();
  }
  await db.prepare("INSERT INTO settings VALUES('owner/owner')").run();
  const owner={id:'owner',role:'manager',is_owner:true,active_format:'brew'},clerk={id:'a',role:'cook',active_format:'brew'};
  const row=(day,name,area,code,branch='kirova')=>({day,name,area,code,branch});
  const rows=[row(start,people[1][2],'bar','У+ВО'),row('2026-11-29',people[1][2],'bar','УО+В'),
    row('2026-12-01',people[1][2],'kitchen','0,5У'),row('2026-12-02',people[1][2],'kitchen','1неопл'),
    row('2026-12-03',people[1][2],'kitchen','ЗЦ','internal:prep-kitchen'),row('2026-12-04',people[1][2],'bar','ФО'),
    row('2026-12-04','Тёзка','bar','В','essentuki'),row('2026-12-04','Тёзка','bar','У','kirova')];
  await publishProjection(db,{rows,expectedRevision:0},cutoff,{review:[{day:'2026-12-04',area:'kitchen',cell:'B5',reason:'missing_color'}]});
  await payrollTick(db,cutoff-1);
  await Promise.all([payrollTick(db,cutoff),payrollTick(db,cutoff)]);
  await assert.rejects(payrollReport(db,clerk,start,null,cutoff),{status:403});
  await assert.rejects(salaryRates(db,clerk,'cook'),{status:403});
  const read=async()=>(await payrollReport(db,owner,start,null,cutoff)).report;
  let report=await read();assert.equal(report.review.length,1);
  const before=report.employees[0];assert.equal(before.bar,4);assert.equal(before.kitchen,2.5);assert.equal(before.unpaid,1);
  assert.equal(before.lines.filter(x=>x.paid===null).length,6);assert.equal(before.lines.find(x=>x.code==='1неопл').paid,0);
  for(const [role,data] of [['barista',{morning:'100',evening:'120'}],['waiter',{morning:'70',evening:'90'}],
      ['prepCook',{base:'60'}],['cook',{base:'250.50'}]]){
    await salaryRates(db,owner,role,{...data,city:'pyatigorsk',day:start});
  }
  await salaryRates(db,owner,'barista',{city:'essentuki',day:start,evening:'55'});
  await salaryRates(db,owner,'barista',{city:'pyatigorsk',day:'2026-12-05',morning:'999'});
  for(const u of report.unmatched)await payrollReport(db,owner,start,{action:'alias',...u,person:u.branch==='essentuki'?'b':'a'},cutoff);
  const comment={action:'comment',id:crypto.randomUUID(),person:'a',comment:'Проверить расчёт'};
  await payrollReport(db,owner,start,comment,cutoff);await payrollReport(db,owner,start,comment,cutoff);
  report=await read();assert.equal(report.unmatched.length,0);assert.equal(report.comments.length,1);
  assert.equal(report.employees.find(x=>x.id==='a').total,66525);assert.equal(report.employees.find(x=>x.id==='b').total,5500);
  assert.equal(report.employees.find(x=>x.id==='a').pending.length,1);
  await publishProjection(db,{rows:[rows[0]],expectedRevision:1},cutoff+60000);
  assert.deepEqual((await read()).employees,report.employees);
  assert.equal((await db.prepare("SELECT count(*) n FROM board_entries WHERE kind='payroll-week' AND day=?").bind(start).first()).n,1);
});
