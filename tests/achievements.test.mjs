import {approveFixture} from './registration-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {achievementPage,changeAchievement} from '../src/achievements.js';
import {defaultRoles} from '../src/roles.js';
import {cafeDay,dayDelta} from '../src/shared.js';
import {workProgress,workTracks} from '../src/achievement-rules.js';
import {handleApi} from '../src/server/api.js';
import {localBucket} from '../scripts/local-bucket.mjs';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

async function fixture(t){
  const db=database();t.after(()=>db.close());
  async function member(id,role,format='brew'){
    await db.prepare('INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES(?,?,?,?,?,?,1)').bind(id,id,role,1,format,format).run();
    await approveFixture(db,id);
    return {id,role,name:id,is_owner:false,profile:defaultRoles[role],home_format:format,active_format:format};
  }
  const owner=await member('owner','manager'),chef=await member('chef','kitchenChef'),cook=await member('cook','cook'),bar=await member('bar','barista');
  owner.is_owner=true;await db.prepare("INSERT INTO settings(id) VALUES('owner/owner')").run();
  const award=(actor,id,reason='Помог подготовить новую смену')=>changeAchievement(db,actor,'achievements/award',{member:id,badge:'mentor',reason});
  const start=(actor,id,day,previous=null)=>changeAchievement(db,actor,'achievements/start',{member:id,day,previous});
  return {db,owner,chef,cook,bar,member,award,start};
}

test('merit awards stay private, scoped, and unique across simultaneous submissions and retries',async t=>{
  const {db,member,owner,chef,cook,bar,award,start}=await fixture(t);
  const fest=await member('fest','cook','fest');
  await assert.rejects(achievementPage(db,cook,bar.id),{status:403});
  await assert.rejects(award(cook,bar.id),{status:403});
  await assert.rejects(start(chef,chef.id,'2020-01-01'),{status:403});
  await assert.rejects(award(owner,owner.id),{status:403});
  await assert.rejects(award(chef,owner.id),{status:403});
  await assert.rejects(award(chef,bar.id),{status:403});
  await assert.rejects(award(owner,fest.id),{status:404});
  await assert.rejects(achievementPage(db,fest,null),{status:403});
  await assert.rejects(award(chef,cook.id,'  '),{status:400});
  await Promise.all([award(chef,cook.id),award(chef,cook.id)]);
  await assert.rejects(award(owner,cook.id,'Другая заслуга'),{status:409});
  const mine=await achievementPage(db,cook,null);
  assert.equal(mine.awards.length,1);assert.equal(mine.awards[0].awarded_by_name,chef.name);
  assert.equal(mine.can_award,false);assert.equal(mine.can_set_start,false);
  assert.equal((await achievementPage(db,chef,cook.id)).can_award,true);
  assert.deepEqual((await achievementPage(db,owner,cook.id)).awards,mine.awards);
  await award(owner,chef.id);assert.equal((await achievementPage(db,chef,null)).awards.length,1);
});
test('tenure uses managed employment dates, clamps calendar anniversaries, rejects stale updates and ignores signup dates',async t=>{
  const {db,owner,cook,chef,start}=await fixture(t);
  assert.equal((await achievementPage(db,cook,null)).start,null);
  await assert.rejects(start(cook,cook.id,'2016-02-29'),{status:403});
  await assert.rejects(start(owner,cook.id,dayDelta(cafeDay(),1)),{status:400});
  await assert.rejects(start(owner,cook.id,'2019-02-29'),{status:400});
  await start(owner,cook.id,'2016-02-29');
  const old=await achievementPage(db,owner,cook.id);
  assert.equal(old.start,'2016-02-29');assert.equal(old.tenure.find(level=>level.months===12).day,'2017-02-28');assert.equal(old.tenure.length,5);
  await start(chef,cook.id,'2020-01-31','2016-02-29');
  await start(chef,cook.id,'2020-01-31','2016-02-29');
  await assert.rejects(start(owner,cook.id,'2018-08-01','2016-02-29'),{status:409});
  const corrected=await achievementPage(db,cook,null);assert.equal(corrected.tenure[0].day,'2020-02-29');
  await start(owner,cook.id,cafeDay(),'2020-01-31');
  const newJoiner=await achievementPage(db,cook,null);assert.deepEqual(newJoiner.tenure,[]);assert.equal(newJoiner.next.months,1);
});

async function service(t){
  const fixtureData=await fixture(t);const {db}=fixtureData;
  const folder=await mkdtemp(join(tmpdir(),'okta-achievements-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const env={DB:db,BUCKET:localBucket(folder),TEAM_OWNER_EMAIL:'owner@test.invalid'};
  const request=(id,path,body,method=body?'POST':'GET')=>handleApi(new Request('https://desk.test/api/'+path,{
    method,headers:{'oai-authenticated-user-id':id,'oai-authenticated-user-email':id+'@test.invalid',
      ...body&&{'Content-Type':method==='PUT'?'image/png':'application/json'}},body:method==='PUT'?body:JSON.stringify(body)
  }),env);
  async function ok(...args){const response=await request(...args);assert.equal(response.status,200,await response.clone().text());return response.json();}
  async function work(actor,subject=actor){
    const record=await ok(actor,'achievements?member='+encodeURIComponent(subject));
    return Object.fromEntries(record.work.map(track=>[track.kind,track]));
  }
  return {...fixtureData,request,ok,work};
}

test('levels use exact thresholds and stay at the highest level when the total exceeds the final goal',()=>{
  for(const [kind,track] of Object.entries(workTracks)){
    assert.equal(workProgress(kind,0).level,0);
    track.levels.forEach(([target],i)=>{
      assert.equal(workProgress(kind,target-1).level,i);assert.equal(workProgress(kind,target).level,i+1);
    });
    assert.equal(workProgress(kind,999).level,track.levels.length);
  }
});

test('task progress follows the actual employee and task/day pair, survives legacy branchless data, ignores samples, and reverses on undo',async t=>{
  const {db,request,ok,member,work}=await service(t);
  const today=cafeDay(),yesterday=dayDelta(today,-1),id=crypto.randomUUID();
  const task={id,branch:'kirova',title:'Подготовить витрину',details:'',area:'all',audience:'everyone',start_date:yesterday,time:'08:00',repeat_mode:'daily'};
  await ok('owner','task',task);
  const done=(who,id,day,checked=true)=>ok(who,'done',{id,day,done:checked});
  await Promise.all([done('cook',id,yesterday),done('cook',id,yesterday)]);
  await done('bar',id,yesterday); // already credited to cook
  await done('cook',id,today);await done('cook','handoff',today);
  assert.deepEqual((await work('cook')).tasks,{kind:'tasks',count:2,level:1});
  assert.equal((await work('bar')).tasks.count,0);
  // A real task pre-dating venue support still has reliable completion authorship.
  await db.prepare('UPDATE tasks SET branch=NULL WHERE id=?').bind(id).run();
  assert.equal((await work('chef','cook')).tasks.count,2);
  await done('cook',id,yesterday,false);await done('cook',id,yesterday,false);
  assert.equal((await work('owner','cook')).tasks.count,1);
  await done('bar',id,yesterday);assert.equal((await work('bar')).tasks.count,1);
  await db.prepare("UPDATE tasks SET workspace='fest' WHERE id=?").bind(id).run();
  assert.equal((await work('cook')).tasks.count,0);
  assert.equal((await request('bar','achievements?member=cook')).status,403);
  assert.equal((await request('chef','achievements?member=bar')).status,403);
  await member('fest','cook','fest');assert.equal((await request('owner','achievements?member=fest')).status,404);
  await db.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='cook'").run();
  assert.equal((await request('cook','achievements')).status,403);
  assert.equal((await request('owner','achievements?member=cook')).status,404);
});

test('archive and lesson progress count completed publications once including old records and multiple attachments',async t=>{
  const {db,request,ok,work}=await service(t);
  const today=cafeDay(),photo=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGOU8GhiYGBgYmBgYGBgAAAKWADmTDgpwAAAAABJRU5ErkJggg==','base64');
  const files=['Лист 1','Лист 2'].map(name=>({id:crypto.randomUUID(),name:name+'.png',mime:'image/png',size:photo.length}));
  const invoice={id:crypto.randomUUID(),kind:'invoices',payment:'unpaid',branch:'kirova',area:'',day:today,title:'Поставка',body:'',files};
  await ok('cook','entry/begin',invoice);
  await ok('cook','entry/upload?id='+files[0].id,photo,'PUT');
  assert.equal((await request('cook','entry/publish',{id:invoice.id})).status,409);
  assert.equal((await work('cook')).invoices.count,0);
  await ok('cook','entry/upload?id='+files[1].id,photo,'PUT');
  assert.equal((await work('cook')).invoices.count,0);
  await Promise.all([ok('cook','entry/publish',{id:invoice.id}),ok('cook','entry/publish',{id:invoice.id})]);
  assert.deepEqual((await work('cook')).invoices,{kind:'invoices',count:1,level:1});
  assert.equal((await work('bar')).invoices.count,0);
  assert.equal((await work('chef','cook')).training,undefined);
  await ok('owner','entry/remove',{id:invoice.id,revision:(await ok('owner','invoice-archive?branch=kirova')).entries.find(r=>r.id===invoice.id).revision});assert.equal((await work('cook')).invoices.count,0);
  const lesson={id:crypto.randomUUID(),kind:'training',branch:'',area:'kitchen',day:today,title:'Работа с тестом',body:'Замес и формовка',files:[]};
  await ok('chef','entry/begin',lesson);assert.equal((await work('chef')).training.count,0);
  await ok('chef','entry/publish',{id:lesson.id});await ok('chef','entry/publish',{id:lesson.id});
  assert.deepEqual((await work('chef')).training,{kind:'training',count:1,level:1});
  // Previously published work stays credited after a role change. Rows from Fest and drafts do not count.
  await ok('owner','role',{id:'chef',role:'cook'});
  const oldEntry=(id,status,format)=>db.prepare(`INSERT INTO board_entries(id,workspace,kind,area,branch,day,title,body,author,created_at,status,signature)
    VALUES(?,?,'training','bar','',?,'Урок','Текст','chef',1,?,'legacy')`).bind(id,format,today,status).run();
  await oldEntry('old1','ready','brew');await oldEntry('old2','ready','brew');await oldEntry('draft','draft','brew');await oldEntry('other','ready','fest');
  assert.deepEqual((await work('chef')).training,{kind:'training',count:3,level:2});
  assert.equal((await request('owner','achievements/award',{member:'chef',badge:'training',reason:'Попытка вручную изменить счётчик'})).status,400);
  await ok('owner','entry/remove',{id:lesson.id});assert.deepEqual((await work('owner','chef')).training,{kind:'training',count:2,level:1});
});

test('poker bank milestones count only closed Moscow days with a positive new all-time net profit',async t=>{
  const {db,chef,cook,bar}=await fixture(t);
  const today=cafeDay();
  const empty=await achievementPage(db,cook,null);
  assert.deepEqual(empty.poker,{net:0,tracks:[{kind:'wins',count:0,level:0},{kind:'growth',count:0,level:0}]});
  await db.prepare('INSERT INTO poker_wallets(member_id,balance,daily_day) VALUES(?,?,?)').bind(cook.id,15000,today).run();
  const deltas=[[-7,1,-10],[-6,2,30],[-5,1,-5],[-4,1,5],[-3,1,1],[-2,3,100],[0,1,75]];
  for(const [offset,wins,net] of deltas)await db.prepare('INSERT INTO poker_achievement_days(member_id,day,wins,net_chips) VALUES(?,?,?,?)')
    .bind(cook.id,dayDelta(today,offset),wins,net).run();
  // Past closing balances: -10,20,15,20,21,121. Today's gain is visible but the day is still open.
  const expected={net:196,tracks:[{kind:'wins',count:10,level:2},{kind:'growth',count:3,level:2}]};
  assert.deepEqual((await achievementPage(db,cook,null)).poker,expected);
  assert.deepEqual((await achievementPage(db,chef,cook.id)).poker,expected);
  await assert.rejects(achievementPage(db,bar,cook.id),{status:403});
  await assert.rejects(changeAchievement(db,chef,'achievements/award',{member:cook.id,badge:'growth',reason:'Вручную'}),{status:400});
});
