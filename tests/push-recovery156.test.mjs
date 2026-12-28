// Synthetic-only checks, run via run.sh from the repository root.
globalThis.fetch=async()=>{throw Error('Network disabled in leadcheck');};
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createECDH,randomBytes} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession} from '../src/server/local-auth.js';
import {androidPushApp,androidPushSettings,sendAndroidNotice,pruneAndroidPush} from '../src/server/android-push.js';
import {deliverMentions,retryChatPush,pushDevice} from '../src/server/push.js';

const origin='https://desk.test';
const project='okta-notification-fixture';
const config=JSON.stringify({
  android:{projectId:project,senderId:'555555555555',appId:'1:555555555555:android:0123456789abcdef',apiKey:'AIza'+'a'.repeat(35)},
  serviceAccount:{type:'service_account',project_id:project,client_email:`push@${project}.iam.gserviceaccount.com`,
    private_key:generateKeyPairSync('rsa',{modulusLength:2048,privateKeyEncoding:{format:'pem',type:'pkcs8'},publicKeyEncoding:{format:'pem',type:'spki'}}).privateKey}
});

async function fixture(t){
  const DB=database();t.after(()=>DB.close());
  const env={DB,OKTA_FIREBASE_MESSAGING:config};
  async function employee(id,format){
    await DB.prepare('INSERT INTO members(id,name,role,joined_at,home_format,active_format,role_confirmed) VALUES(?,?,?,1,?,?,1)')
      .bind(id,'Рабочий профиль','barista',format,format).run();
    await approveFixture(DB,id);
    await DB.prepare('INSERT INTO local_accounts(member_id,email,password_hash,version) VALUES(?,?,?,1)')
      .bind(id,id+'@example.test','synthetic').run();
    const cookie=(await createSession(DB,id,1)).split(';')[0];
    const request=new Request(origin+'/api/push/android',{headers:{cookie}});
    return {cookie,settings:(mode,body={},send)=>androidPushSettings(request,env,{id}, {mode,...body},send)};
  }
  async function mobile(mode,data={},device){
    const headers={'Content-Type':'application/json'};
    if(device)headers.Authorization='Bearer '+device;
    const request=new Request(origin+'/api/push/android/app',{method:'POST',headers,body:JSON.stringify({mode,...data})});
    const response=await androidPushApp(request,env);
    return {status:response.status,body:await response.json()};
  }
  async function pair(viewer,device,token,subscription){
    const {code}=await viewer.settings('pair',{subscription});
    assert.equal((await mobile('review',{code})).body.application.projectId,project);
    const result=await mobile('activate',{code,token,device});
    assert.equal(result.status,200);
    assert.equal((await viewer.settings('status')).enabled,true);
    return {code,device,token};
  }
  return {DB,env,employee,mobile,pair};
}

import {dispatchNoteReminders} from '../src/server/personal-notes.js';
import {deliverTaskComment,deliverApplicationNotice} from '../src/server/push.js';
import {renderAndroidNotice} from '../src/server/android-push.js';
const noteId='12345678-1234-1234-1234-123456789012';
async function scenario(t,{web=false,pairNative=true}={}){
  const {DB,env,employee,pair,mobile}=await fixture(t);
  env.TEAM_OWNER_EMAIL='reader@test.invalid';
  env.OKTA_FIREBASE_MESSAGING+=' '.repeat(++scenarios); // Isolate OAuth access cache.
  const viewer=await employee('reader','brew');
  await employee('writer','brew');await employee('applicant','brew');
  await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='applicant'").run();
  await DB.prepare("INSERT INTO settings(id) VALUES('owner/reader')").run();
  const native=pairNative?await pair(viewer,'4'.repeat(64),'synthetic_notification_reader_token_1'):null;
  if(web){
    const vapid=createECDH('prime256v1');vapid.generateKeys();
    env.OKTA_PUSH_PUBLIC_KEY=vapid.getPublicKey().toString('base64url');
    env.OKTA_PUSH_PRIVATE_KEY=Buffer.from(vapid.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url');
    const client=createECDH('prime256v1');client.generateKeys();
    const subscription={endpoint:'https://web.push.apple.com/synthetic-reminder',keys:{p256dh:client.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
    await pushDevice(DB,{id:'reader',active_format:'brew'},{mode:'enable',subscription},env);
  }
  let now=Date.now();
  t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('room','Room','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(70,'message','room','writer','SYNTHETIC','domodedovo',?)").bind(now).run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(70,'reader','message')").run();
  await DB.prepare("INSERT INTO personal_notes(id,author,body,due_at,next_push,created_at,updated_at) VALUES(?,'reader','SYNTHETIC',?,?,?,?)").bind(noteId,now,now,now,now).run();
  await DB.prepare("INSERT INTO support_reports(id,workspace,author,description,created_at,updated_at) VALUES('example','brew','writer','SYNTHETIC',1,1)").run();
  await DB.prepare("INSERT INTO tasks(id,title,details,area,audience,person_id,start_date,time,repeat_mode,updated_at,version,sample,workspace) VALUES('example','SYNTHETIC','','bar','everyone','reader','2030-01-02','09:00','once',1,1,0,'brew')").run();
  await DB.prepare("INSERT INTO task_comments(seq,token,task_id,author,body,created_at) VALUES(1,'synthetic-comment','example','writer','SYNTHETIC',1)").run();
  const device=await DB.prepare("SELECT * FROM connected_android_push_devices WHERE member_id='reader'").first();
  const target=await DB.prepare("SELECT * FROM okta_push_targets WHERE member_id='reader' AND transport='android'").first();
  const result={oauth:200,native:200,web:201},calls={oauth:0,native:[],web:[]};
  const send=async(url,request)=>{
    if(url.includes('oauth2')){
      calls.oauth++;
      return result.oauth===200?Response.json({access_token:'synthetic_deferred_fallback_access_token',expires_in:3600}):new Response(null,{status:result.oauth,headers:{'Retry-After':'120'}});
    }
    if(url.startsWith('https://web.push.apple.com/')){calls.web.push({status:result.web,topic:new Headers(request.headers).get('Topic')});return new Response(null,{status:result.web,headers:{'Retry-After':'120'}});}
    if(!url.includes('fcm.googleapis.com/v1'))throw Error('unexpected provider');
    const {message}=JSON.parse(request.body);calls.native.push(message.data.receipt);
    if(result.native===200)return Response.json({name:'accepted'});
    return Response.json({error:{status:'UNAVAILABLE'}},{status:result.native,headers:{'Retry-After':'120'}});
  };
  t.mock.method(globalThis,'fetch',send);
  const tick=async delta=>{
    now+=delta;
    await pruneAndroidPush(env,now,send,origin);
    await retryChatPush(env,origin,now,send);
  };
  return {DB,env,device,target,tick,send,native,result,calls,mobile};
}
let scenarios=0;
test('OAuth temporary failure before first FCM contact for unpaired-web phone',async t=>{
  const {DB,env,tick,send,result,calls}=await scenario(t);
  result.oauth=503;await deliverMentions(env,origin,70,send);result.oauth=200;
  await tick(120000);await tick(180000);
  assert.equal(calls.oauth,2);assert.equal(calls.native.length,1);
  t.diagnostic(JSON.stringify({oauth:calls.oauth,fcm:calls.native.length,receipts:await DB.prepare("SELECT COUNT(*) AS n FROM android_push_receipts").first('n')}));
});
test('Initial FCM accepted, device loses network before delivery',async t=>{
  const {DB,env,device,target,tick,send,calls}=await scenario(t);
  const task='/#tasks/example?day=2030-01-02';
  const events=[{kind:'message',path:'/#topics/room?message=70',seq:70},{kind:'application',path:'/#settings/team/applications'},{kind:'task-assigned',path:task},{kind:'task-comment',path:task},{kind:'personal-note',id:noteId,path:'/#notebook'}];
  const retired={kind:'support',path:'/#support'};
  assert.equal(await renderAndroidNotice(DB,device,retired,Date.now()),null);
  assert.equal((await sendAndroidNotice(env,target,retired,send,origin)).status,'expired');
  const map=new Map();
  for(const e of events){
    assert.ok(await renderAndroidNotice(DB,device,e,Date.now()),'authorized '+e.kind);
    const item=await sendAndroidNotice(env,target,e,send,origin);
    assert.equal(item.status,'accepted');map.set(item.receipt,e.kind);
  }
  assert.equal(calls.native.length,events.length);
  for(let i=0;i<6;i++)await tick(60000);
  assert.equal(calls.native.length,events.length*2);assert.equal(new Set(calls.native).size,events.length);
  t.diagnostic(JSON.stringify({accepted:events.map(e=>e.kind),retried:calls.native.slice(events.length).map(receipt=>map.get(receipt)||'new receipt')}));
});
for(const pairNative of [true,false]){
  for(const code of [429,503]){
    test('Transient '+code+' for comment and application via '+(pairNative?'FCM':'Web Push'),async t=>{
      const {env,tick,send,calls,result}=await scenario(t,{web:!pairNative,pairNative});
      result.native=result.web=code;await deliverTaskComment(env,origin,1,send);await deliverApplicationNotice(env,origin,send);
      const count=()=>calls.native.length+calls.web.length;
      const initial=count();assert.equal(initial,2);
      result.native=200;result.web=201;await tick(119999);const early=count()-initial;await tick(1);await tick(240000);
      assert.equal(early,0);assert.equal(count()-initial,2);
      t.diagnostic(JSON.stringify({initial,early,afterRetryAfter:count()-initial-early}));
    });
  }
}
test('Two channels: note Android presented, Web unavailable, then normal at +5min',async t=>{
  const {env,tick,send,calls,result,native,mobile}=await scenario(t,{web:true});
  result.web=429;
  await dispatchNoteReminders(env,origin,Date.now(),send);
  const receipt=calls.native[0];
  assert.ok((await mobile('deliver',{receipt},native.device)).body.notice);
  assert.equal((await mobile('presented',{receipt},native.device)).status,200);
  result.web=201;await tick(300000);await dispatchNoteReminders(env,origin,Date.now(),send);
  const extra=calls.native[1]&&(await mobile('deliver',{receipt:calls.native[1]},native.device)).body.notice;
  assert.deepEqual(calls.web.map(r=>r.status),[429,201]);assert.equal(calls.web[0].topic,calls.web[1].topic);assert.equal(calls.native.length,1);assert.equal(!!extra,false);
  t.diagnostic(JSON.stringify({web:calls.web.map(r=>r.status),sameWebTopic:calls.web[0]?.topic===calls.web[1]?.topic,native:calls.native.length,distinctNativeReceipts:new Set(calls.native).size,duplicateRenderableNotice:!!extra}));
});
test('Burst, 35 offline chat receipts at 60 second maintenance intervals',async t=>{
  const {DB,env,target,tick,send,calls}=await scenario(t);
  for(let seq=100;seq<135;seq++){
    await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(?,?,'room','writer','SYNTHETIC','domodedovo',?)").bind(seq,'message-'+seq,Date.now()).run();
    await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(?,'reader','message')").bind(seq).run();
    await sendAndroidNotice(env,target,{kind:'message',path:'/#topics/room?message='+seq,seq},send,origin);
  }
  assert.equal(calls.native.length,35);
  const attempts=[];for(let i=0;i<5;i++){const before=calls.native.length;await tick(60000);attempts.push(calls.native.length-before);}
  assert.deepEqual(attempts,[35,0,0,0,0]);assert.equal(new Set(calls.native.slice(35)).size,35);
  t.diagnostic(JSON.stringify({initial:35,retriesPerMinute:attempts,distinctReplayed:new Set(calls.native.slice(35)).size,neverReplayed:35-new Set(calls.native.slice(35)).size}));
});
import {dispatchTaskAssignments} from '../src/server/push.js';
test('Deferred assignment accepted on retry then cron checks original claim',async t=>{
  const {DB,env,tick,send,calls,result,native,mobile}=await scenario(t);
  await DB.prepare('UPDATE tasks SET assignment_notice_at=?').bind(Date.now()).run();
  result.native=429;await dispatchTaskAssignments(env,origin,Date.now(),send);
  assert.equal(calls.native.length,1);result.native=200;
  await tick(120000);
  const retry=calls.native[1];
  if(retry){
    assert.ok((await mobile('deliver',{receipt:retry},native.device)).body.notice);
    assert.equal((await mobile('presented',{receipt:retry},native.device)).status,200);
  }
  await tick(180000);await dispatchTaskAssignments(env,origin,Date.now(),send);
  const extra=calls.native[2]&&(await mobile('deliver',{receipt:calls.native[2]},native.device)).body.notice;
  assert.ok(retry);assert.equal(calls.native.length,2);assert.equal(new Set(calls.native).size,1);assert.equal(!!extra,false);
  t.diagnostic(JSON.stringify({initialRejected:1,recoveredAt120s:!!retry,native:calls.native.length,distinctNativeReceipts:new Set(calls.native).size,duplicateRenderableNotice:!!extra}));
});
test('Two channels: note Web accepted, Android 429 then OK, +5min cron',async t=>{
  const {env,tick,send,calls,result,native,mobile}=await scenario(t,{web:true});
  result.native=429;await dispatchNoteReminders(env,origin,Date.now(),send);result.native=200;
  await tick(120000);
  const retry=calls.native[1];
  if(retry)await mobile('presented',{receipt:retry},native.device);
  await tick(180000);await dispatchNoteReminders(env,origin,Date.now(),send);
  assert.ok(retry);assert.equal(calls.native.length,2);assert.equal(calls.web.length,1);
  t.diagnostic(JSON.stringify({web:calls.web.map(r=>r.status),distinctWebTopics:new Set(calls.web.map(r=>r.topic)).size,native:calls.native.length,recoveredAt120s:!!retry}));
});
import {queueAndroidReadState} from '../src/server/android-push.js';
test('Unrelated chat read with same numeric seq must not consume task comment receipt',async t=>{
  const {DB,env,send,calls,native,mobile}=await scenario(t);
  await DB.prepare('UPDATE task_comments SET seq=70 WHERE seq=1').run();
  await deliverTaskComment(env,origin,70,send);assert.equal(calls.native.length,1);
  const receipt=calls.native[0];
  const before=!!(await mobile('deliver',{receipt},native.device)).body.notice;
  await DB.prepare('UPDATE message_mentions SET read_at=1 WHERE message_seq=70').run();
  await queueAndroidReadState(env,'reader');
  const after=!!(await mobile('deliver',{receipt},native.device)).body.notice;
  assert.equal(before,true);assert.equal(after,true);
  t.diagnostic(JSON.stringify({renderableBefore:before,renderableAfterUnrelatedChatRead:after}));
});
const wrapped=env=>({...env,DB:{prepare:sql=>env.DB.prepare(sql),batch:statements=>env.DB.batch(statements)}});
const retryRows=db=>db.prepare("SELECT id FROM settings WHERE id LIKE 'web-push-retry/%'").all().then(r=>r.results);
test('Web deferred event survives a new DB wrapper; simultaneous maintenance claims once with the same Topic',async t=>{
  const {DB,env,send,calls,result}=await scenario(t,{web:true,pairNative:false});
  result.web=429;await deliverTaskComment(env,origin,1,send);
  const rows=await retryRows(DB);assert.equal(rows.length,1);
  assert.doesNotMatch(rows[0].id,/https:|p256dh|synthetic-reminder|SYNTHETIC|private_key|auth/);
  const metadata=JSON.parse(rows[0].id.slice('web-push-retry/'.length+65));
  assert.equal(metadata.event.seq,1);assert.equal(metadata.retryAt,Date.now()+120000);assert.equal(metadata.running,false);
  result.web=201;
  await Promise.all([wrapped(env),wrapped(env),wrapped(env)].map(fresh=>retryChatPush(fresh,origin,Date.now()+120000,send)));
  assert.equal(calls.web.length,2);assert.equal(calls.web[0].topic,calls.web[1].topic);assert.equal((await retryRows(DB)).length,0);
});
for(const change of ['approval','comment-deleted','subscription-key','task-removed','elapsed'])test('durable Web retry rechecks '+change+' after environment replacement',async t=>{
  const {DB,env,send,calls,result}=await scenario(t,{web:true,pairNative:false});
  result.web=503;await deliverTaskComment(env,origin,1,send);assert.equal((await retryRows(DB)).length,1);
  if(change==='approval')await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='reader'").run();
  if(change==='comment-deleted')await DB.prepare('DELETE FROM task_comments WHERE seq=1').run();
  if(change==='subscription-key'){
    const previous=await DB.prepare('SELECT auth FROM mention_push_devices').first('auth');
    await DB.prepare("UPDATE mention_push_devices SET auth=(CASE substr(auth,1,1) WHEN 'x' THEN 'y' ELSE 'x' END)||substr(auth,2)").run();
    const rotated=await DB.prepare('SELECT auth FROM mention_push_devices').first('auth');
    assert.notEqual(rotated,previous);assert.equal(rotated.length,22);
  }
  if(change==='task-removed')await DB.prepare("DELETE FROM tasks WHERE id='example'").run();
  result.web=201;await retryChatPush(wrapped(env),origin,Date.now()+(change==='elapsed'?3600001:120000),send);
  assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,0);
});
test('a persisted running Web claim is ambiguous after restart and never replays before cleanup',async t=>{
  const {DB,env,send,calls,result}=await scenario(t,{web:true,pairNative:false});
  result.web=429;await deliverTaskComment(env,origin,1,send);
  const [{id}]=await retryRows(DB),offset='web-push-retry/'.length+65,entry=JSON.parse(id.slice(offset));
  entry.running=true;await DB.prepare('UPDATE settings SET id=? WHERE id=?').bind(id.slice(0,offset)+JSON.stringify(entry),id).run();
  result.web=201;await retryChatPush(wrapped(env),origin,Date.now()+120000,send);assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,1);
  await retryChatPush(wrapped(env),origin,Date.now()+3600001,send);assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,0);
});
test('unknown Web result is not persisted or retried on restart',async t=>{
  const {DB,env,send}=await scenario(t,{web:true,pairNative:false});let calls=0;
  const lost=async()=>{calls++;throw Error('response lost');};await deliverTaskComment(env,origin,1,lost);
  assert.equal(calls,1);assert.equal((await retryRows(DB)).length,0);
  await retryChatPush(wrapped(env),origin,Date.now()+120000,lost);assert.equal(calls,1);
});
for(const mode of ['same-pair','key-changed','pair-changed','presented','uncertain'])test('non-chat Android fallback rechecks '+mode,async t=>{
  const {DB,env,send,calls,result,native,mobile}=await scenario(t,{web:true});
  await DB.prepare("UPDATE android_push_devices SET web_endpoint=(SELECT endpoint FROM mention_push_devices WHERE member_id='reader')").run();
  result.native=429;await deliverTaskComment(env,origin,1,send);assert.equal(calls.native.length,1);assert.equal(calls.web.length,0);
  if(mode==='key-changed'){
    const previous=await DB.prepare('SELECT auth FROM mention_push_devices').first('auth');
    await DB.prepare("UPDATE mention_push_devices SET auth=(CASE substr(auth,1,1) WHEN 'x' THEN 'y' ELSE 'x' END)||substr(auth,2)").run();
    const rotated=await DB.prepare('SELECT auth FROM mention_push_devices').first('auth');
    assert.notEqual(rotated,previous);assert.equal(rotated.length,22);
  }
  if(mode==='pair-changed')await DB.prepare("UPDATE android_push_devices SET web_endpoint='https://web.push.apple.com/replacement'").run();
  if(mode==='presented')await mobile('presented',{receipt:calls.native[0]},native.device);
  result.native=400;
  const retry=mode==='uncertain'?async(url,request)=>{if(url.includes('messages:send')){calls.native.push(JSON.parse(request.body).message.data.receipt);throw Error('response lost');}return send(url,request);}:send;
  await pruneAndroidPush(env,Date.now()+120000,retry,origin);assert.equal(calls.web.length,mode==='same-pair'?1:0);
  await pruneAndroidPush(env,Date.now()+180000,retry,origin);await retryChatPush(wrapped(env),origin,Date.now()+300000,send);
  assert.equal(calls.web.length,mode==='same-pair'?1:0);
});
test('non-chat fallback Web rejection persists with its unchanged Android pair and original deadline',async t=>{
  const {DB,env,send,calls,result}=await scenario(t,{web:true});
  await DB.prepare("UPDATE android_push_devices SET web_endpoint=(SELECT endpoint FROM mention_push_devices WHERE member_id='reader')").run();
  result.native=429;await deliverTaskComment(env,origin,1,send);result.native=400;result.web=503;
  await pruneAndroidPush(env,Date.now()+120000,send,origin);assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,1);
  result.web=201;await retryChatPush(wrapped(env),origin,Date.now()+240000,send);assert.equal(calls.web.length,2);assert.equal(calls.web[0].topic,calls.web[1].topic);
});
for(const pairNative of [false,true])test('moving a note deadline invalidates its former '+(pairNative?'Android receipt':'durable Web retry'),async t=>{
  const {DB,env,send,calls,result,mobile,native}=await scenario(t,{web:!pairNative,pairNative});
  result.web=429;await dispatchNoteReminders(env,origin,Date.now(),send);
  await DB.prepare('UPDATE personal_notes SET due_at=? WHERE id=?').bind(Date.now()+180000,noteId).run();
  if(pairNative){assert.equal((await mobile('deliver',{receipt:calls.native[0]},native.device)).body.notice,null);await pruneAndroidPush(env,Date.now()+60000,send,origin);assert.equal(calls.native.length,1);}
  else{result.web=201;await retryChatPush(wrapped(env),origin,Date.now()+240000,send);assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,0);}
});
test('full durable retry capacity does not start a parallel reminder queue',async t=>{
  const {DB,env,send,calls,result}=await scenario(t,{web:true,pairNative:false});
  await DB.prepare(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<2000)
    INSERT INTO settings(id) SELECT 'web-push-retry/'||printf('%064x',i)||'/'||
      json_object('seq',999999,'topic','synthetic','until',CAST(? AS INTEGER),'retryAt',CAST(? AS INTEGER),'running',json('false'),'attempt',1) FROM n`)
    .bind(Date.now()+3600000,Date.now()+120000).run();
  result.web=429;await dispatchNoteReminders(env,origin,Date.now(),send);assert.equal(calls.web.length,1);assert.equal((await retryRows(DB)).length,2000);
  result.web=201;await dispatchNoteReminders(env,origin,Date.now()+300000,send);assert.equal(calls.web.length,1);
});

for(const failure of [429,503,'oauth','uncertain'])test('short-lived Android poker invite '+failure+' never creates a provider retry queue',async t=>{
  const {DB,env,target,result,send,calls,tick}=await scenario(t,{web:true});
  if(failure==='oauth')result.oauth=503;else if(failure!=='uncertain')result.native=failure;
  const transport=failure==='uncertain'?async(url,request)=>{if(url.includes('fcm.googleapis.com/v1'))throw Error('Synthetic lost response');return send(url,request);}:send;
  const outcome=await sendAndroidNotice(env,target,{kind:'poker-invite',path:'/#poker?table=1',table:1},transport,origin);
  assert.equal(outcome.status,failure==='uncertain'?'unavailable':'refused');assert.equal(calls.native.length,failure==='oauth'||failure==='uncertain'?0:1);assert.equal(calls.web.length,0);
  const rows=(await DB.prepare('SELECT payload FROM android_push_receipts').all()).results;
  assert.equal(rows.length,failure==='uncertain'?1:0);for(const row of rows)assert.equal(JSON.parse(row.payload).retryAt,undefined);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'web-push-retry/%'").first('n'),0);
  const before=calls.native.length;await tick(180000);assert.equal(calls.native.length,before);
});
for(const webStatus of [201,429])test('explicit Android poker refusal keeps same-pair immediate Web fallback '+webStatus+' without a queue',async t=>{
  const {DB,env,target,result,send,calls,tick}=await scenario(t,{web:true});
  await DB.prepare('UPDATE android_push_devices SET web_endpoint=(SELECT endpoint FROM mention_push_devices WHERE member_id=?) WHERE id=?').bind('reader',target.device_id).run();
  target.web_endpoint=await DB.prepare('SELECT web_endpoint FROM android_push_devices WHERE id=?').bind(target.device_id).first('web_endpoint');
  result.native=503;result.web=webStatus;
  const transport=async(url,request)=>{if(url.includes('fcm.googleapis.com/v1'))assert.equal(JSON.parse(request.body).message.android.ttl,'60s');if(url.startsWith('https://web.push.apple.com/'))assert.equal(new Headers(request.headers).get('ttl'),'60');return send(url,request);};
  assert.equal((await sendAndroidNotice(env,target,{kind:'poker-invite',path:'/#poker?table=1',table:1},transport,origin)).status,webStatus===201?'accepted':'refused');
  assert.equal(calls.native.length,1);assert.equal(calls.web.length,1);assert.equal(await DB.prepare('SELECT COUNT(*) n FROM android_push_receipts').first('n'),0);
  assert.equal(await DB.prepare("SELECT COUNT(*) n FROM settings WHERE id LIKE 'web-push-retry/%'").first('n'),0);await tick(180000);assert.equal(calls.web.length,1);assert.equal(calls.native.length,1);
});
