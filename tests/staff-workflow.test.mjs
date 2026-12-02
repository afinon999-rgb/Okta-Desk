import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../scripts/local-db.mjs';
import {handleApi} from '../src/server/api.js';
import {cafeDay,dayDelta} from '../src/shared.js';
import {kitchenShiftHours,weekDates} from '../src/schedule-rules.js';
import {publishedSchedule,publishProjection} from '../src/server/schedule-projection.js';
import {approveFixture,registrationDetails} from './registration-fixture.mjs';

async function workspace(t){
  const DB=database(),env={DB,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>DB.close());
  function call(user,route,body){
    const headers={'Content-Type':'application/json','oai-authenticated-user-id':user,'oai-authenticated-user-email':user+'@example.test'};
    return handleApi(new Request('https://desk.example.test/api/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env);
  }
  async function ok(user,route,body){
    const res=await call(user,route,body);
    assert.equal(res.status,200,await res.clone().text());
    return res.json();
  }
  for(const user of ['owner','worker','colleague']){
    await ok(user,'format/choose',{...registrationDetails(user+'@example.test'),format:'brew',role:'barista'});
    await approveFixture(DB,user);
  }
  await ok('owner','state');
  return {DB,call,ok};
}

test('assigned staff can discuss and finish a prep-kitchen task without exposing it to other staff',async t=>{
  const {DB,call,ok}=await workspace(t),id=crypto.randomUUID(),branch='internal:prep-kitchen',day=cafeDay();
  const task={id,branch,title:'Контрольный осмотр',area:'bar',person_id:'worker',start_date:day,time:'09:00',repeat_mode:'once'};
  await ok('owner','task',task);
  const view=await ok('worker','state?tasks=venue&day='+day+'&branch='+encodeURIComponent(branch));
  assert(view.viewer.task_locations.some(l=>l.id===branch));
  assert(!view.viewer.locations.some(l=>l.id===branch));
  assert(view.tasks.some(t=>t.id===id));
  const comment={id,token:crypto.randomUUID(),body:'Проверка завершена'};
  const [first,retry]=await Promise.all([ok('worker','task/comments',comment),ok('worker','task/comments',comment)]);
  assert.deepEqual(first,retry);
  assert.equal((await call('worker','task/comments',{...comment,body:'Другой текст'})).status,409);
  const other='task/comments?id='+id;
  assert.deepEqual((await ok('owner',other)).items.map(item=>item.body),[comment.body]);
  assert.equal((await call('colleague',other)).status,404);
  assert.equal((await call('colleague','task/comments',{...comment,token:crypto.randomUUID()})).status,404);
  for(let n=0;n<31;n++)await ok('worker','task/comments',{id,token:crypto.randomUUID(),body:'Проверка '+n});
  const page=await ok('worker',other),prev=await ok('worker',other+'&before='+page.before);
  assert.equal(page.items.length,30);assert.equal(prev.items.length,2);
  assert(prev.items.at(-1).seq<page.items[0].seq);
  await ok('worker','done',{id,branch,day,done:true});
  assert.equal(await DB.prepare('SELECT member_id FROM completions WHERE task_id=?').bind(id).first('member_id'),'worker');
  await ok('owner','removeTask',{id,version:1});
  assert.equal(await DB.prepare('SELECT COUNT(*) AS n FROM task_comments WHERE task_id=?').bind(id).first('n'),0);
});

test('private read receipts follow the peer through the actual message and read endpoints',async t=>{
  const {ok,call}=await workspace(t);
  const {id}=await ok('worker','direct',{person_id:'colleague'});
  const {seq}=await ok('worker','message',{topic_id:id,body:'Контрольное сообщение',token:crypto.randomUUID()});
  const path='thread?id='+encodeURIComponent(id);
  assert.equal((await ok('worker',path)).peer_read_through,0);
  await ok('worker','read',{topic_id:id,seq});
  assert.equal((await ok('worker',path)).peer_read_through,0);
  await ok('colleague','read',{topic_id:id,seq});
  assert.equal((await ok('worker',path)).peer_read_through,seq);
  assert.equal((await call('owner',path)).status,404);
});

test('two weeks include the following week at a month boundary and preserve kitchen shift hours',async t=>{
  const db=database();t.after(()=>db.close());
  const now=Date.parse('2032-01-20T09:00:00Z'),day='2032-01-30',week=weekDates(day);
  const second=dayDelta(week[0],8),staff={staff_access:true,role:'cook',active_format:'brew'};
  const marks=['1','0,5у','0.5В','0,5'];
  assert.deepEqual(marks.map(kitchenShiftHours),['07:00–21:00','07:00–14:00','14:00–21:00','09:00–16:00']);
  const rows=[{day,area:'kitchen',branch:'essentuki',name:'Участник А',code:marks[1]},
    {day:second,area:'kitchen',branch:'internal:prep-kitchen',name:'Участник Б',code:marks[2]}];
  await publishProjection(db,{expectedRevision:0,rows},now);
  assert.equal((await publishedSchedule(db,staff,{day,sheet:'kitchen'},now)).rows.length,1);
  const both=await publishedSchedule(db,staff,{day,sheet:'kitchen',weeks:'2'},now);
  assert.equal(both.week.dates.length,14);
  assert.deepEqual(both.rows.map(row=>row.code),[marks[1],marks[2]]);
  await assert.rejects(publishedSchedule(db,staff,{day,sheet:'kitchen',weeks:'3'},now));
});

test('waiting for another employee’s schedule refresh reads only the stored job and handles an expired lease',async t=>{
  const {DB,ok}=await workspace(t);
  const fetcher=t.mock.method(globalThis,'fetch',()=>{throw Error('Unexpected external request');});
  await DB.prepare("INSERT OR REPLACE INTO schedule_refresh_job(id,token,status,lease_until,retry_after) VALUES(1,'local','running',?,0)").bind(Date.now()+90000).run();
  assert.equal((await ok('worker','schedule/check')).status,'checking');
  await DB.prepare('UPDATE schedule_refresh_job SET lease_until=0').run();
  assert.equal((await ok('worker','schedule/check')).status,'unavailable');
  await DB.prepare("UPDATE schedule_refresh_job SET status='ready'").run();
  assert.equal((await ok('worker','schedule/check')).status,'ready');
  assert.equal(fetcher.mock.callCount(),0);
});
