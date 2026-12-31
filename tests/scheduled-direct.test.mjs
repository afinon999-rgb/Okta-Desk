import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {handleApi} from '../src/server/api.js';
import {dispatchScheduled,scheduledTick,runNativeClock} from '../src/server/scheduled-direct.js';
import {database} from '../scripts/local-db.mjs';
import {registrationDetails,approveFixture} from './registration-fixture.mjs';

const origin='https://example.test',endpoint=origin+'/api/direct/dispatch';
async function fixture(t,file){
  const db=database(file),env={DB:db,TEAM_OWNER_EMAIL:'owner@example.test'};
  t.after(()=>db.close());
  function call(user,route,body){
    const headers=new Headers({'Content-Type':'application/json'});
    if(user){headers.set('oai-authenticated-user-id',user);headers.set('oai-authenticated-user-email',user+'@example.test');}
    return handleApi(new Request(origin+'/api/'+route,{headers,method:body?'POST':'GET',body:body&&JSON.stringify(body)}),env);
  }
  async function ok(user,route,body){
    const res=await call(user,route,body);
    assert.equal(res.status,200,await res.clone().text());return res.json();
  }
  for(const user of ['owner','ana','jan']){
    await ok(user,'format/choose',{...registrationDetails(user+'@example.test'),format:'brew',role:'barista'});await approveFixture(db,user);
  }
  await ok('owner','state');
  const {id:room}=await ok('ana','direct',{person_id:'jan'});
  return {db,env,call,ok,room};
}
function draft(topic_id){return {id:crypto.randomUUID(),topic_id,body:'Согласуем поставку на завтра',due_at:Date.now()+600000};}

test('only participants can schedule in a DM; a pending text is private to its author and can be cancelled safely',async t=>{
  const {call,ok,db,room}=await fixture(t),d=draft(room);
  const list='direct/scheduled?topic='+encodeURIComponent(room);
  assert.equal((await call(null,list)).status,401);
  assert.equal((await call('ana','direct/scheduled',{...d,topic_id:'announcements'})).status,403);
  assert.equal((await call('owner','direct/scheduled',d)).status,404);
  assert.equal((await call('ana','direct/scheduled',{...d,due_at:Date.now()-1})).status,400);
  assert.equal((await call('ana','direct/scheduled',{...d,body:' '.repeat(5)})).status,400);
  await ok('ana','direct/scheduled',d);await ok('ana','direct/scheduled',d);
  assert.deepEqual((await ok('jan',list)).items,[]);
  assert.deepEqual((await ok('ana',list)).items,[{id:d.id,topic_id:room,body:d.body,due_at:d.due_at}]);
  assert.equal((await ok('jan','thread?id='+encodeURIComponent(room))).messages.length,0);
  await ok('jan','direct/scheduled/cancel',d);
  assert.equal((await ok('ana',list)).items.length,1);
  await ok('ana','direct/scheduled/cancel',d);await ok('ana','direct/scheduled/cancel',d);
  assert.equal((await ok('ana',list)).items.length,0);
  const retry=await call('ana','direct/scheduled',d);
  assert.equal(retry.status,409);
  assert.equal((await retry.json()).code,'schedule_cancelled');
  const other=await call('jan','direct/scheduled',d);
  assert.equal(other.status,409);
  assert.equal((await other.json()).code,undefined);
  assert.equal((await db.prepare('SELECT body FROM scheduled_direct_messages WHERE id=?').bind(d.id).first()).body,'');
});

test('offline dispatch is atomic, attributes the original author and creates exactly one recipient receipt',async t=>{
  const {db,env,call,ok,room}=await fixture(t),d=draft(room);
  await ok('ana','direct/scheduled',d);
  assert.equal(await dispatchScheduled(env,origin,null,d.due_at-1),0);
  await Promise.all([dispatchScheduled(env,origin,null,d.due_at),dispatchScheduled(env,origin,null,d.due_at)]);
  const messages=(await db.prepare('SELECT seq,author,body,created_at FROM messages WHERE topic_id=?').bind(room).all()).results;
  assert.equal(messages.length,1);
  assert.deepEqual({...messages[0]},{seq:messages[0].seq,author:'ana',body:d.body,created_at:d.due_at});
  const receipt=await db.prepare('SELECT member_id,kind FROM message_mentions WHERE message_seq=?').bind(messages[0].seq).all();
  assert.deepEqual(receipt.results.map(r=>({...r})),[{member_id:'jan',kind:'message'}]);
  assert.deepEqual(await ok('ana','direct/scheduled',d),{id:d.id,sent:true});
  assert.equal((await call('ana','direct/scheduled/cancel',d)).status,409);
  assert.equal((await ok('jan','thread?id='+encodeURIComponent(room))).messages.at(-1).body,d.body);
});

test('immediate and scheduled personal messages look up only the peer when recording notifications',async t=>{
  const folder=await mkdtemp(join(tmpdir(),'desk-direct-plan-'));
  t.after(()=>rm(folder,{recursive:true,force:true}));
  const file=join(folder,'desk.sqlite');
  const {db,env,ok,room}=await fixture(t,file);
  const inspect=new DatabaseSync(file,{readOnly:true});
  t.after(()=>inspect.close());
  const prepare=db.prepare,plans=[];
  db.prepare=sql=>{
    if(sql.startsWith('INSERT OR IGNORE INTO message_mentions(')){
      plans.push(inspect.prepare('EXPLAIN QUERY PLAN '+sql).all('token').map(row=>row.detail));
    }
    return prepare(sql);
  };
  const immediate=await ok('jan','message',{topic_id:room,body:'Уточню время',token:crypto.randomUUID()});
  const delayed=draft(room);
  await ok('ana','direct/scheduled',delayed);
  await dispatchScheduled(env,origin,null,delayed.due_at);
  assert.equal(plans.length,2);
  for(const plan of plans){
    assert(plan.some(row=>/^SEARCH p .*\(id=\?\)/.test(row)),plan.join('\n'));
    assert(!plan.some(row=>/^SCAN p(?: |$)/.test(row)),plan.join('\n'));
  }
  const recipients=await db.prepare('SELECT member_id FROM message_mentions WHERE message_seq>=? ORDER BY message_seq')
    .bind(immediate.seq).all();
  assert.deepEqual(recipients.results.map(r=>r.member_id),['ana','jan']);
});

test('delivery rechecks approval and workspace eligibility for both people',async t=>{
  const {db,env,ok,room}=await fixture(t);
  for(const who of ['ana','jan']){
    const d=draft(room);await ok('ana','direct/scheduled',d);
    await db.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id=?").bind(who).run();
    await dispatchScheduled(env,origin,null,d.due_at);
    assert.equal(await db.prepare('SELECT seq FROM messages WHERE token=?').bind('scheduled:'+d.id).first(),null);
    assert.equal(await db.prepare('SELECT id FROM scheduled_direct_messages WHERE id=?').bind(d.id).first(),null);
    await approveFixture(db,who);
  }
  const d=draft(room);await ok('ana','direct/scheduled',d);
  await db.prepare("UPDATE members SET home_format='fest', dual_access=0 WHERE id='jan'").run();
  await dispatchScheduled(env,origin,null,d.due_at);
  assert.equal(await db.prepare('SELECT seq FROM messages WHERE token=?').bind('scheduled:'+d.id).first(),null);
  await db.prepare("UPDATE members SET active_format='fest' WHERE id='jan'").run();
  const acrossFormats=draft(room);await ok('ana','direct/scheduled',acrossFormats);
  await dispatchScheduled(env,origin,null,acrossFormats.due_at);
  assert.ok(await db.prepare('SELECT seq FROM messages WHERE token=?').bind('scheduled:'+acrossFormats.id).first());
});

test('empty server tick drains more than a batch without an open browser; never accepts client-selected data',async t=>{
  const {env,db,room}=await fixture(t),now=Date.now();
  await db.batch(Array.from({length:25},()=>db.prepare('INSERT INTO scheduled_direct_messages(id,topic_id,author,body,due_at,created_at) VALUES(?,?,?,?,?,?)')
    .bind(crypto.randomUUID(),room,'jan','Тест очереди',now-2000,now-10000)));
  for(const req of [new Request(endpoint+'?id=a',{method:'POST'}),new Request(endpoint,{method:'POST',body:'{}'}),new Request(endpoint,{method:'POST',headers:{Origin:'https://other.test'}})])assert.equal((await scheduledTick(req,env)).status,400);
  assert.equal((await scheduledTick(new Request(endpoint),env)).status,405);
  const response=await scheduledTick(new Request(endpoint,{method:'POST',body:new Blob([])}),env);
  assert.equal(response.status,204);assert.equal(await response.text(),'');
  assert.equal(await db.prepare('SELECT count(*) AS n FROM messages WHERE topic_id=?').bind(room).first('n'),25);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM scheduled_direct_messages').first('n'),0);
  assert.equal((await scheduledTick(new Request(endpoint,{method:'POST'}),{DB:{prepare(){throw Error('unavailable');}}})).status,503);
});

test('hosted maintenance can deliver using the existing hourly wake-up, with both phones closed',async t=>{
  const {env,db,room}=await fixture(t),d=draft(room);
  await db.prepare("INSERT INTO schedule_refresh_job(id,token,lease_until,retry_after,status) VALUES(1,'test',0,?,'ready')")
    .bind(Date.now()+60000).run();
  await db.prepare('INSERT INTO scheduled_direct_messages(id,topic_id,author,body,due_at,created_at) VALUES(?,?,?,?,?,?)')
    .bind(d.id,room,'ana',d.body,Date.now()-5,Date.now()-90000).run();
  const {default:worker}=await import('../dist/server/index.js'),pending=[],ctx={waitUntil:p=>pending.push(p)};
  const url=origin+'/api/schedule/refresh';
  const invalid=await worker.fetch(new Request(url,{method:'POST',body:'{}'}),env,ctx);
  assert.equal(invalid.status,400);assert.equal(pending.length,0);
  assert.equal((await worker.fetch(new Request(url,{method:'POST'}),env,ctx)).status,204);
  await Promise.all(pending);
  assert.ok(await db.prepare('SELECT seq FROM messages WHERE topic_id=? AND token=?').bind(room,'scheduled:'+d.id).first());
  const health=()=>db.prepare("SELECT id FROM settings WHERE id GLOB 'clock/direct/*'").first('id');
  assert.equal(await health(),null);
  await worker.scheduled(null,env,ctx);await Promise.all(pending);
  assert.equal(await health(),'clock/direct/'+new Date().toISOString().slice(0,10));

});

test('the companion clock submits a bodyless request to the current REG.RU address and reports unsuccessful replies',async()=>{
  const {tick}=await import('../deploy/direct-clock/worker.js');
  await tick(async(url,options)=>{
    assert.equal(url,'https://desk.oktabrew.ru/api/direct/dispatch');
    assert.equal(options.method,'POST');assert.equal(options.redirect,'manual');
    assert.equal(options.body,undefined);assert.equal(options.headers,undefined);
    return new Response(null,{status:204});
  });
  await assert.rejects(tick(async()=>new Response(null,{status:503})),/HTTP 503/);
});

const {default:worker}=await import('../dist/server/index.js');
const count=db=>db.prepare('SELECT COUNT(*) AS n FROM messages').first('n');
const now=Date.now();
const at=Math.ceil(now/60000)*60000+120000;
test('stalled storage cleanup while no chat open',async t=>{
 const {db,env,room,ok}=await fixture(t);
 const msg={...draft(room),due_at:at};
 await ok('ana','direct/scheduled',msg);
 const pending=[],ctx={waitUntil(p){pending.push(p)}};
 const start=Promise.withResolvers(),release=Promise.withResolvers();
 env.BUCKET={segmented:true,delete:async keys=>{start.resolve();await release.promise}};
 await db.prepare('INSERT INTO voice_object_cleanup (object_key,collect_after) VALUES(?,0)').bind('test-local').run();
 t.mock.method(Date,'now',()=>at);
 const native=worker.scheduled(null,env,ctx);
 await start.promise;await new Promise(r=>setImmediate(r));
 const before=await count(db);
 release.resolve();
 await native;await Promise.all(pending);
 assert.equal(await count(db),1);assert.equal(before,1);
});
test('96 cancelled records due before valid message',async t=>{
 const {db,env,room,ok}=await fixture(t);
 await db.batch(Array.from({length:96},()=>db.prepare("INSERT INTO scheduled_direct_messages(id,topic_id,author,body,due_at,created_at,cancelled_at) VALUES(?,?,?,'',?,?,?)").bind(crypto.randomUUID(),room,'ana',at-1,at-2*86400000,at-86400001)));
 const d={...draft(room),due_at:at};await ok('ana','direct/scheduled',d);
 t.mock.method(Date,'now',()=>at);await runNativeClock(env,origin);
 assert.equal(await count(db),1);
 await runNativeClock(env,origin);assert.equal(await count(db),1);
});
test('two messages scheduled for one minute',async t=>{
 const {db,env,room,ok}=await fixture(t);
 for(const [id,body] of [['bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb','first'],['aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa','second']])await ok('ana','direct/scheduled',{...draft(room),id,body,due_at:at});
 const list=(await ok('ana','direct/scheduled?topic='+room)).items.map(x=>x.body);
 await dispatchScheduled(env,origin,null,at);
 assert.deepEqual((await db.prepare('SELECT body FROM messages ORDER BY seq').all()).results.map(x=>x.body),['first','second']);assert.deepEqual(list,['first','second']);
});
test('saved despite lost acknowledgement then cancel and reschedule same draft',async t=>{
 const {db,env,room,ok,call}=await fixture(t);
 const {clearCancelledToken,editDraft,prepareSend}=await import('../src/client/drafts.js');
 const key='test';editDraft(key,{text:'same draft'});
 const d={...draft(room),id:prepareSend(key).token,body:prepareSend(key).text,due_at:at};
 await ok('ana','direct/scheduled',d); // simulate missing response by skipping finishSend
 const queued=(await ok('ana','direct/scheduled?topic='+room)).items;
 await ok('ana','direct/scheduled/cancel',queued[0]);
 clearCancelledToken(key,queued[0].id);
 const res=await call('ana','direct/scheduled',{...d,id:prepareSend(key).token,due_at:at+60000});
 assert.equal(res.status,200);
});
test('timer at offset 58s on closed phones',async t=>{
 const {db,env,room,ok}=await fixture(t);
 const d={...draft(room),due_at:at};await ok('ana','direct/scheduled',d);

 env.OKTA_PUBLIC_ORIGIN=origin;
 t.mock.timers.enable({apis:['Date','setTimeout'],now:at-2000});
 const pending=[],ctx={waitUntil(p){pending.push(p)}};
 await worker.scheduled(null,env,ctx);await Promise.all(pending);
 t.mock.timers.tick(1999);await Promise.all(pending);assert.equal(await count(db),0);
 t.mock.timers.tick(1);await Promise.all(pending);
 t.mock.timers.tick(58000);await worker.scheduled(null,env,ctx);await Promise.all(pending);
 assert.equal(await count(db),1);
 assert.equal((await db.prepare('SELECT created_at FROM messages').first('created_at'))-at,0);
});

test('city queue binds the selected city and checks moderation again at dispatch',async t=>{
  const {db,env,ok,call}=await fixture(t);
  const a=draft('bar'),b={...draft('bar'),body:'{"region":"kmv","text":"встреча"}'};
  const route='direct/scheduled',list=route+'?topic=bar&region=';
  await ok('ana',route+'?region=kmv',a);
  await ok('ana',route+'?region=domodedovo',b);
  assert.deepEqual((await ok('ana',list+'kmv')).items,[a]);
  assert.deepEqual((await ok('ana',list+'domodedovo')).items,[b]);
  assert.deepEqual((await ok('owner',list+'kmv')).items,[]);
  assert.equal((await call('ana',route+'/cancel?region=kmv',b)).status,409);
  assert.equal((await call('ana',route+'?region=kmv',b)).status,409);
  await db.prepare("INSERT INTO chat_mutes(topic_id,region,member_id,version) VALUES('bar','kmv','ana',1)").run();
  assert.equal((await call('ana',route,draft('bar'))).status,403);
  const delivery=()=>dispatchScheduled(env,origin,null,b.due_at+1);
  await Promise.all([delivery(),delivery()]);
  const rows=(await db.prepare("SELECT token,region,body FROM messages WHERE topic_id='bar'").all()).results;
  assert.deepEqual(rows.map(x=>({...x})),[{token:'scheduled:'+b.id,region:'domodedovo',body:b.body}]);
  assert.deepEqual(await ok('ana',route+'?region=domodedovo',b),{id:b.id,sent:true});
  assert.equal((await call('ana',route+'?region=kmv',b)).status,409);
  assert.equal((await ok('ana',list+'kmv')).items.length,0);
});

test('group, subtopic and leadership use live membership, real recipients and private cancellation',async t=>{
  const {db,env,call,ok}=await fixture(t);
  const group=await ok('ana','direct/group',{id:crypto.randomUUID(),title:'Команда',members:['jan']});
  const sub=await ok('jan','group-topic',{id:crypto.randomUUID(),parent_id:group.id,title:'Открытие',emoji:'📋'});
  const route='direct/scheduled',sender='jan';
  const all=[draft(group.id),draft(sub.id),draft('lead:brew')];
  for(const d of all){
    const who=d===all[2]?'owner':sender;
    await ok(who,route,d);
    assert.deepEqual((await ok(who,route+'?topic='+d.topic_id)).items,[d]);
  }
  assert.equal((await call('ana',route,draft('lead:brew'))).status,404);
  assert.equal((await call('owner',route,draft('lead:brew:news'))).status,403);
  assert.equal((await call('owner',route,draft(sub.id))).status,404);
  const due=all.at(-1).due_at+100;
  await dispatchScheduled(env,origin,null,due);
  for(const d of all){
    const m=await db.prepare("SELECT seq,body,region FROM messages WHERE token=? AND topic_id=?").bind('scheduled:'+d.id,d.topic_id).first();
    assert.equal(m.body,d.body);assert.equal(m.region,'global');
    if(d!==all[2])assert.deepEqual((await db.prepare('SELECT member_id FROM message_mentions WHERE message_seq=?').bind(m.seq).all()).results.map(x=>x.member_id),['ana']);
  }
  const gone=draft(sub.id),cancel=draft(group.id);
  await ok(sender,route,gone);await ok(sender,route,cancel);await ok(sender,route+'/cancel',cancel);
  await db.prepare("DELETE FROM settings WHERE id='private-group/'||hex('jan')||'/'||?").bind(group.id).run();
  await dispatchScheduled(env,origin,null,cancel.due_at+100);
  assert.equal(await db.prepare("SELECT COUNT(*) AS n FROM messages WHERE token IN (?,?)").bind('scheduled:'+gone.id,'scheduled:'+cancel.id).first('n'),0);
});

test('moving an ordinary topic cancels old queued texts even on a round trip',async t=>{
  const {ok,call,db,env}=await fixture(t),id=crypto.randomUUID();
  await ok('owner','topic',{id,title:'Пример',area:'all',region:'kmv'});
  const d=draft(id);
  await ok('ana','direct/scheduled?region=kmv',d);
  await ok('owner','topic/move?region=kmv',{id,region:'domodedovo'});
  await ok('owner','topic/move?region=domodedovo',{id,region:'kmv'});
  assert.equal(await db.prepare("SELECT body FROM scheduled_direct_messages WHERE id=? AND cancelled_at>0").bind(d.id).first('body'),'');
  assert.equal((await call('ana','direct/scheduled?region=kmv',d)).status,409);
  await dispatchScheduled(env,origin,{},d.due_at+1);
  assert.equal(await db.prepare('SELECT count(*) AS n FROM messages WHERE topic_id=?').bind(id).first('n'),0);
});

test('one draft cannot be sent twice by changing delivery mode after a lost response',async t=>{
  const {ok,call,db,env}=await fixture(t);
  for(const first of ['now','later']){
    const d=draft('bar'),now=()=>call('ana','message?region=kmv',{token:d.id,topic_id:d.topic_id,body:d.body}),
      later=()=>call('ana','direct/scheduled?region=kmv',d);
    const [post,retry]=first==='now'?[now,later]:[later,now];
    assert.equal((await post()).status,200);
    assert.equal((await retry()).status,409);
    await dispatchScheduled(env,origin,{waitUntil(){}},d.due_at+1);
    assert.equal((await retry()).status,409);
    assert.equal(await db.prepare("SELECT count(*) AS n FROM messages WHERE token IN (?,?)").bind(d.id,'scheduled:'+d.id).first('n'),1);
  }
});
