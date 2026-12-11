import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {isPublicationName,projectionStatus,projectionWindow,rosterWindow,publishProjection,publishedSchedule,publishedSummary} from '../src/server/schedule-projection.js';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';
import {dayDelta} from '../src/shared.js';

const now=Date.parse('2026-11-21T18:00:00+03:00'),date='2026-11-21';
const manager={id:'worker',role:'manager',staff_access:true,active_format:'brew'};
const mark=(v={})=>({day:date,branch:'kirova',area:'bar',name:'Тестовая А.',code:'У+во',...v});
const open=t=>{const db=database();t.after(()=>db.close());return db;};

test('a reviewed single-digit employee suffix is retained while phone numbers, identifiers and notes are rejected',async t=>{
  const db=open(t),names=['Тестовая А.','Тестовая А. 2'];
  for(const value of ['Тестовая А. 0','Тестовая А. 12','Тестовая2','Тестовая А. 2 3','Тестовая +79870000000','Тестовая (стажёр)'])
    assert.equal(isPublicationName(value),false);
  await publishProjection(db,{expectedRevision:0,rows:names.map(name=>mark({name}))},now);
  const {rows}=await publishedSchedule(db,manager,{branch:'kirova',from:date,to:date},now);
  assert.deepEqual(rows.map(row=>row.name),names);
});

test('published months use Moscow midnight, a clamped exclusive calendar end and a rolling fortnight of history on every read',async t=>{
  assert.deepEqual(projectionWindow(Date.parse('2026-11-29T21:00Z')),{from:'2026-11-30',toExclusive:'2027-02-28'});
  assert.deepEqual(projectionWindow(Date.parse('2023-11-30T01:00Z')),{from:'2023-11-30',toExclusive:'2024-02-29'});
  assert.deepEqual(rosterWindow(Date.parse('2026-12-31T21:00Z')),{from:'2026-12-18',toExclusive:'2027-04-01'});
  assert.equal(rosterWindow(Date.parse('2024-03-13T21:00Z')).from,'2024-02-29');
  const db=open(t);
  const first=await publishProjection(db,{expectedRevision:0,rows:[mark(),mark({day:dayDelta(date,1),branch:'essentuki',area:'kitchen',code:'0,5в'})]},now);
  assert.equal(first.revision,1);assert.equal(first.count,2);
  const tomorrow=now+86400000;
  assert.deepEqual((await publishedSummary(db,tomorrow)).branches,['kirova','essentuki']);
  const member=await publishedSchedule(db,manager,{branch:'essentuki',from:date,to:dayDelta(date,6)},tomorrow);
  assert.deepEqual(member.rows.map(x=>({...x})),[mark({day:dayDelta(date,1),branch:'essentuki',area:'kitchen',code:'0,5в'})]);
  assert.equal(member.publication.from,dayDelta(date,-13));
  assert.equal((await publishedSchedule(db,manager,{branch:'kirova',from:date,to:date},tomorrow)).rows.length,1);
  assert.equal(await publishedSummary(db,now+100*86400000),null);
});

test('only strictly whitelisted display values can replace the snapshot; empty, ambiguous or unreviewed input leaves the prior contents intact',async t=>{
  const db=open(t),rows=[mark(),mark({branch:'oktyabrya',area:'kitchen',code:'1'})];
  const previous=await publishProjection(db,{expectedRevision:0,rows},now);
  const attempt=(changed,extra={})=>publishProjection(db,{expectedRevision:1,rows:changed,...extra},now);
  const bounds=rosterWindow(now);
  for(const change of [{branch:'unknown'},{branch:'pyatigorsk'},{area:'service'},{code:'ВО ПРИЧИНА'},{code:'Р',area:'kitchen'},
    {name:'person@example.test'},{name:'Тест (замена)'},{note:'Текст'},{member_id:'x'},{sourceRow:1},{day:bounds.toExclusive},{day:dayDelta(bounds.from,-1)},{code:'У\n'}]){
    await assert.rejects(attempt([mark(change)]),{status:422});
  }
  for(const changed of [[],[mark(),mark()],[mark(),mark({name:'тестовая а.',code:'В'})]])await assert.rejects(attempt(changed),{status:422});
  await assert.rejects(attempt(rows,{refreshLease:'invalid'}),{status:422});
  assert.deepEqual(await projectionStatus(db,now),previous);
  for(const v of [{...manager,staff_access:false},{...manager,active_format:'fest'},{...manager,role:'assistant'}])
    await assert.rejects(publishedSchedule(db,v,{branch:'kirova',from:date,to:date},now),{status:403});
});

test('imports have a single transactional CAS, number and fingerprint; a reorder or retry never rewrites the prior import or edits employee assignments',async t=>{
  const db=open(t),rows=[mark(),mark({name:'Коллега',area:'kitchen',code:'0.5'})];
  await assert.rejects(publishProjection(db,{expectedRevision:1,rows},now),{status:409});
  const first=await publishProjection(db,{expectedRevision:0,rows},now);
  await assert.rejects(publishProjection(db,{expectedRevision:8,rows},now),{status:409});
  assert.deepEqual(await publishProjection(db,{expectedRevision:0,rows:[...rows].reverse()},now+15000),first);
  const a={expectedRevision:1,rows:[mark({code:'В'})]},b={expectedRevision:1,rows:[mark({code:'У'})]};
  const results=await Promise.allSettled([publishProjection(db,a,now),publishProjection(db,b,now)]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.status,409);
  assert.equal((await projectionStatus(db,now)).revision,2);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM schedule_assignments').first('n'),0);
  assert.equal(await db.prepare('SELECT COUNT(*) n FROM schedule_shifts').first('n'),0);
});

test('HTTP import metadata and writes require the private integration key; approved staff only read their selected venue and range',async t=>{
  const DB=open(t),origin='https://desk.test',key=crypto.randomUUID().replaceAll('-','');
  const env={DB,TEAM_OWNER_EMAIL:'owner@test.cafe',OKTA_SCHEDULE_IMPORT_KEY:key};
  t.mock.method(Date,'now',()=>now);
  const call=(id,path,body,extra={},runtime=env)=>handleApi(new Request(origin+'/api/'+path,{method:body===undefined?'GET':'POST',
    headers:{...(id?{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@test.cafe'}:{}),'Content-Type':'application/json',...extra},body:body===undefined?undefined:JSON.stringify(body)}),runtime,{});
  const token={Authorization:'Bearer '+key};
  assert.equal((await call('owner','schedule/import')).status,401);
  assert.equal((await call(null,'schedule/import',undefined,{Authorization:'Bearer '+key.split('').reverse().join('')})).status,401);
  assert.equal((await call('chief','schedule/import',undefined,{}, {...env,OKTA_SCHEDULE_IMPORT_KEY:''})).status,503);
  assert.equal((await (await call(null,'schedule/import',undefined,token)).json()).revision,0);
  const input={expectedRevision:0,rows:[mark()]};
  assert.equal((await call('owner','schedule/import',input)).status,401);
  assert.equal((await call(null,'schedule/import',input,token)).status,200);
  const status=await (await call(null,'schedule/import',undefined,token)).json();
  assert.deepEqual(Object.keys(status).sort(),['revision','digest','count','from','toExclusive','imported_at'].sort());
  const path='schedule/published?branch=kirova&from='+date+'&to='+date;
  assert.equal((await call(null,path)).status,401);
  assert.equal((await call(null,path,undefined,token)).status,401);
  for(const [id,format] of [['line','brew'],['pending','brew'],['fest','fest']]){
    assert.equal((await call(id,'format/choose',{...registrationDetails(id+'@test.cafe',format),role:'barista',format})).status,200);
    if(id!=='pending')await approveFixture(DB,id);
  }
  const read=await call('line',path);assert.equal(read.status,200);assert.equal(read.headers.get('Cache-Control'),'no-store');
  assert.deepEqual((await read.json()).rows,[mark()]);
  assert.equal((await call('unassigned','format/choose',{...registrationDetails('unassigned@test.cafe'),role:'other',format:'brew'})).status,200);
  await approveFixture(DB,'unassigned');
  for(const role of ['other','courier','techSpecialist']){
    await DB.prepare('UPDATE members SET role=? WHERE id=?').bind(role,'unassigned').run();
    for(const route of [path,'schedule/published?sheet=kitchen&day='+date,'schedule/published?sheet=bar&day='+date,
      'schedule?branch=kirova&day='+date,'schedule?branch=kirova&day='+date+'&view=week&model=duration',
      'schedule/check','recipes/drive?zone=kmv','recipes?zone=kmv','recipes?search=Пример']){
      assert.equal((await call('unassigned',route)).status,route.startsWith('schedule')?200:403,role+' '+route);
    }
    assert.equal((await call('unassigned','schedule/check',{manual:true})).status,403);
    assert.equal((await call('unassigned','recipes/refresh',{slot:'kitchen'})).status,403);
    assert.equal((await call('unassigned','state')).status,200);
  }
  for(const id of ['pending','fest']){
    assert.equal((await call(id,path)).status,403);
    assert.equal((await call(id,'schedule/check',{})).status,403);
  }
  assert.equal((await call(null,'schedule/check',{})).status,401);
  assert.equal((await call('line','schedule/check',{source:origin})).status,400);
  assert.equal((await (await call('line','schedule/check',{})).json()).status,'saved');
  assert.equal(await DB.prepare('SELECT id FROM schedule_refresh_job').first(),null);
  assert.equal((await (await call('line','schedule/check',{manual:true})).json()).status,'unavailable');
  assert.equal((await call('line','schedule/import',input)).status,401);
  assert.equal((await call('line',path.replace('kirova','unknown'))).status,400);
  assert.equal((await call('line',path+'&area=kitchen')).status,200);
  const week=await (await call('line','schedule?branch=kirova&day='+date+'&view=week&model=duration')).json();
  assert.equal(week.publication.revision,1);assert.equal(week.days.find(d=>d.day===date).first.bar.length,0);
});

test('only a still-held import lease can commit; expiry also denies a replay of an existing identical digest',async t=>{
  const db=open(t),lease=crypto.randomUUID(),wall=Date.now(),rows=[mark()];
  await db.prepare("INSERT INTO schedule_refresh_job VALUES(1,?,'running',?,0)").bind(lease,wall+50000).run();
  await assert.rejects(publishProjection(db,{expectedRevision:0,rows},now,{refreshLease:'stale'}),{status:409});
  assert.equal((await projectionStatus(db)).revision,0);
  const first=await publishProjection(db,{expectedRevision:0,rows},now,{refreshLease:lease});
  assert.equal(first.revision,1);
  await db.prepare('UPDATE schedule_refresh_job SET lease_until=? WHERE id=1').bind(wall-1).run();
  await assert.rejects(publishProjection(db,{expectedRevision:0,rows},now,{refreshLease:lease}),{status:409});
  await assert.rejects(publishProjection(db,{expectedRevision:1,rows:[mark({code:'ФБ'})]},now,{refreshLease:lease}),{status:409});
  assert.deepEqual(await projectionStatus(db),first);
});

test('kitchen and bar sheets respect the three-month boundaries and cannot expose other departments or the source archive',async t=>{
  const db=open(t);
  const data=[mark(),mark({branch:'essentuki'}),mark({branch:'oktyabrya'}),mark({name:'Повар',area:'kitchen',code:'1'}),mark({name:'Повар',area:'kitchen',code:'0,5',branch:'kitchen_unassigned',line:12})];
  await publishProjection(db,{expectedRevision:0,rows:data},now);
  const readSheet=(p,v=manager,n=now)=>publishedSchedule(db,v,p,n);
  const earliest=await readSheet({sheet:'kitchen',day:'2025-11-21'});
  assert.equal(earliest.week.day,dayDelta(date,-14));assert.equal(earliest.week.min,earliest.week.day);
  assert.ok(earliest.week.dates.every(day=>day>=earliest.week.min));
  const first=await readSheet({sheet:'kitchen',day:date});
  assert.equal(first.rows.length,2);assert.deepEqual(first.rows.map(x=>x.area),['kitchen','kitchen']);
  const last=await readSheet({sheet:'kitchen',day:'2028-11-21'});
  assert.equal(last.week.day,'2027-02-20');assert.equal(last.week.dates.at(-1),'2027-02-20');assert.deepEqual(last.rows,[]);
  const expired=await readSheet({sheet:'kitchen',day:date},manager,now+15*86400000);
  assert.deepEqual(expired.rows,[]);assert.equal(expired.publication,null);
  assert.equal((await readSheet({sheet:'pyatigorsk',day:date})).rows.length,2);
  assert.equal((await readSheet({sheet:'essentuki',day:date})).rows.length,1);
  const bar=await readSheet({sheet:'bar',day:date});
  const cook={...manager,role:'cook'};
  for(const sheet of ['bar','pyatigorsk','essentuki'])assert.deepEqual((await readSheet({sheet,day:date},cook)).rows,(await readSheet({sheet,day:date})).rows);
  const range={branch:'kirova',from:date,to:date};
  assert.deepEqual((await readSheet({...range,area:'bar'},cook)).rows,[mark()]);
  assert.deepEqual((await readSheet(range,cook)).rows.map(x=>x.area).sort(),['bar','kitchen']);
  assert.deepEqual((await readSheet({sheet:'kitchen',day:date},cook)).rows,first.rows);
  assert.deepEqual(bar.rows.map(row=>row.branch).sort(),['essentuki','kirova','oktyabrya']);
  assert.ok(bar.rows.every(row=>row.area==='bar'));
  for(const bad of [{sheet:'Кухрабочие',day:date},{sheet:'kitchen',day:'x'},{sheet:'kitchen',branch:'kirova',day:date}]){
    await assert.rejects(readSheet(bad),{status:400});
  }
  await assert.rejects(readSheet({sheet:'kitchen',day:date},{...manager,active_format:'fest'}),{status:403});
  for(const branch of ['kirova','kitchen_unassigned']){
    const bad=mark({branch,line:branch==='kirova'?0:'old',area:'kitchen',code:'1'});
    await assert.rejects(publishProjection(db,{expectedRevision:1,rows:[bad]},now),{status:422});
  }
});


test('both department calendars include each of the 29 dates around the selected Moscow day',async t=>{
  const db=open(t),before=dayDelta(date,-14),after=dayDelta(date,14),outside=dayDelta(date,15);
  const rows=[before,date,after,outside].flatMap(day=>[mark({day}),mark({day,area:'kitchen',code:'1'})]);
  await publishProjection(db,{expectedRevision:0,rows},now);
  const dates=Array.from({length:29},(_,i)=>dayDelta(date,i-14));
  for(const sheet of ['kitchen','bar']){
    const read=(extra={})=>publishedSchedule(db,manager,{sheet,day:date,period:'around',...extra},now);
    const result=await read();
    assert.deepEqual(result.week.dates,dates);
    assert.deepEqual(result.rows.map(row=>[row.area,row.day]),[before,date,after].map(day=>[sheet,day]));
    const centeredWeek=await read({period:'around-week'});
    assert.deepEqual(centeredWeek.week.dates,dates.slice(7,22));
    assert.deepEqual(centeredWeek.rows.map(row=>row.day),[date]);
    const shifted=await read({day:dayDelta(date,29)});
    assert.equal(shifted.week.dates[0],outside);
    assert.deepEqual(shifted.rows.map(row=>row.day),[outside]);
    const end=await read({day:'2099-12-31'});
    assert.equal(end.week.dates.at(-1),end.week.max);
    await assert.rejects(read({weeks:'2'}),{status:400});
    await assert.rejects(read({period:'unknown'}),{status:400});
    for(const weeks of ['1','2']){
      const shorter=await publishedSchedule(db,manager,{sheet,day:date,weeks},now);
      assert.equal(shorter.week.dates.length,Number(weeks)*7);
    }
  }
  assert((await publishedSchedule(db,{...manager,role:'cook'},{sheet:'bar',day:date,period:'around'},now)).week.dates.length>0);
});

test('approved unpaid morning code reaches the kitchen roster while unrelated payment annotations are rejected',async t=>{
  const db=open(t),row=mark({area:'kitchen',code:'0.5унеопл'});
  await publishProjection(db,{expectedRevision:0,rows:[{...row,code:'0.5у неопл '}]},now);
  const roster=await publishedSchedule(db,manager,{sheet:'kitchen',day:date},now);
  assert.deepEqual(roster.rows.map(r=>({...r})),[row]);
  for(const change of [{area:'bar'},{code:'0.5внеопл'},{code:'0.5у 500'},{code:'неопл'},{rate:500},{note:'Оплата'}]){
    await assert.rejects(publishProjection(db,{expectedRevision:1,rows:[{...row,...change}]},now),{status:422});
  }
  assert.equal((await projectionStatus(db,now)).revision,1);
});

test('cross-department staff can see who works and when, with payroll marks and source review kept in their original department',async t=>{
  const db=open(t);
  const rows=[mark({area:'kitchen',code:'1НЕОПЛ'}),mark({area:'kitchen',code:'0.5УНЕОПЛ',name:'Тестовая Б.'})];
  const issue={day:date,area:'kitchen',name:'Тестовая А.',cell:'A2',sheet:'Кухня',reason:'missing_color'};
  await publishProjection(db,{expectedRevision:0,rows},now,{review:[issue]});
  const read=(role,params)=>publishedSchedule(db,{...manager,role},params,now);
  const params={sheet:'kitchen',day:date};
  for(const role of ['barista','courier','techSpecialist']){
    const result=await read(role,params);
    assert.deepEqual(result.rows.map(row=>[row.name,row.code]),[['Тестовая А.','1'],['Тестовая Б.','0.5У']]);
    assert.deepEqual(result.review,[]);
    const daily=await read(role,{branch:'kirova',from:date,to:date});
    assert.deepEqual(daily.rows.map(row=>row.code),['1','0.5У']);
  }
  for(const role of ['cook','manager']){
    const result=await read(role,params);
    assert.deepEqual(result.rows.map(row=>row.code),['1НЕОПЛ','0.5УНЕОПЛ']);
    assert.deepEqual(result.review,[issue]);
  }
});
