import {buildPushPayload} from '@block65/webcrypto-web-push';
import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,createECDH,randomBytes} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession,localAuthEndpoint} from '../src/server/local-auth.js';
import {androidPushApp,androidPushSettings,sendAndroidNotice,pruneAndroidPush} from '../src/server/android-push.js';
import {deliverMentions,retryChatPush,pushDevice} from '../src/server/push.js';
import {readMention} from '../src/server/mentions.js';
import {diagnosticProfiles,ownerSummary} from '../src/server/section-diagnostics.js';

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

test('paired Android replaces its matching web delivery while other browsers retain their existing subscriptions',async t=>{
  const {DB,env,employee,mobile,pair}=await fixture(t);
  const user=await employee('brew-user','brew');
  const endpoint='https://fcm.googleapis.com/fcm/send/test-paired-browser';
  const keys={p256dh:'B'+'x'.repeat(86),auth:'e'.repeat(22)};
  await DB.prepare('INSERT INTO mention_push_devices(endpoint,member_id,p256dh,auth) VALUES(?,?,?,?),(?,?,?,?)')
    .bind(endpoint,'brew-user',keys.p256dh,keys.auth,endpoint+'-other','brew-user',keys.p256dh,keys.auth).run();
  const device='a'.repeat(64),token='synthetic_fcm_token_for_first_app_1';
  await pair(user,device,token,{endpoint,keys});
  const targets=()=>DB.prepare('SELECT transport,endpoint FROM okta_push_targets ORDER BY transport').all();
  assert.deepEqual((await targets()).results.map(row=>({...row})),[{transport:'android',endpoint:null},{transport:'web',endpoint:endpoint+'-other'}]);
  const logout=new Request(origin+'/api/auth/logout',{method:'POST',headers:{origin,cookie:user.cookie,'Content-Type':'application/json'},body:'{}'});
  assert.equal((await localAuthEndpoint(logout,env,'auth/logout')).status,200);
  assert.equal((await mobile('reconcile',{notifications:[]},device)).status,401);
  assert.equal((await targets()).results.length,2);
});

test('FCM receives a reference and only the paired app can fetch or acknowledge the notice',async t=>{
  const {DB,env,employee,mobile,pair}=await fixture(t);
  const one=await employee('first-mobile','brew'),two=await employee('second-mobile','fest');
  const first=await pair(one,'b'.repeat(64),'synthetic_fcm_token_for_first_app_2');
  const second=await pair(two,'c'.repeat(64),'synthetic_fcm_token_for_second_app_2');
  const calls=[];
  const send=async(url,request)=>{
    calls.push(url);
    if(url==='https://oauth2.googleapis.com/token'){
      assert.equal(request.redirect,'error');
      assert.equal(request.body.get('grant_type'),'urn:ietf:params:oauth:grant-type:jwt-bearer');
      return Response.json({access_token:'synthetic_firebase_access_token',expires_in:3600});
    }
    assert.equal(url,`https://fcm.googleapis.com/v1/projects/${project}/messages:send`);
    const {message}=JSON.parse(request.body);
    assert.equal(message.token,first.token);
    assert.deepEqual(Object.keys(message.data),['receipt']);
    assert.equal(message.android.priority,'high');
    assert.equal(message.android.ttl,'60s');
    return Response.json({name:'synthetic-receipt'});
  };
  const {receipt}=await one.settings('test',{},send);
  assert.deepEqual((await mobile('deliver',{receipt},second.device)).body,{notice:null});
  assert.equal((await mobile('deliver',{receipt},first.device)).body.notice.title,'Проверка уведомлений Okta-Desk');
  assert.deepEqual(await one.settings('test-status',{receipt}),{received:false});
  await mobile('presented',{receipt},second.device);
  assert.deepEqual(await one.settings('test-status',{receipt}),{received:false});
  await mobile('presented',{receipt},first.device);
  assert.deepEqual(await one.settings('test-status',{receipt}),{received:true});
  assert.deepEqual((await mobile('deliver',{receipt},first.device)).body,{notice:null});
  const timestamp=await DB.prepare('SELECT presented_at FROM android_push_receipts WHERE id=?').bind(receipt).first('presented_at');
  await mobile('presented',{receipt},first.device);
  assert.equal(await DB.prepare('SELECT presented_at FROM android_push_receipts WHERE id=?').bind(receipt).first('presented_at'),timestamp);
  assert.equal(calls.at(-1),`https://fcm.googleapis.com/v1/projects/${project}/messages:send`);
  const row=await DB.prepare('SELECT id,token FROM android_push_devices WHERE device_digest IS NOT NULL AND token=?').bind(first.token).first();
  const result=await sendAndroidNotice(env,{device_id:row.id,native_token:row.token},{kind:'test',path:'/#topics'},
    async()=>Response.json({error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}},{status:404}));
  assert.equal(result.status,'expired');
  assert.equal((await one.settings('status')).enabled,false);
  assert.equal((await two.settings('status')).enabled,true);
  assert.deepEqual((await ownerSummary(DB)).items,[]);
});

test('native chat previews follow the current preference, membership and read state',async t=>{
  const {DB,env,employee,mobile,pair}=await fixture(t);
  const viewer=await employee('android-reader','brew');
  await employee('android-sender','brew');
  const phone=await pair(viewer,'d'.repeat(64),'synthetic_fcm_token_for_chat_reader');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('sample-room','Рабочий чат','','chat',1)").run();
  await DB.prepare(`INSERT INTO messages(seq,token,topic_id,author,body,region,created_at)
    VALUES(1,'sample-message','sample-room','android-sender','Проверочный текст','domodedovo',1)`).run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(1,'android-reader','mention')").run();
  const target=await DB.prepare('SELECT id AS device_id,token AS native_token FROM android_push_devices WHERE token=?').bind(phone.token).first();
  const {receipt}=await sendAndroidNotice(env,target,{kind:'mention',seq:1,path:'/#topics/sample-room?message=1',
    preview:{sender:'Коллега',room:'Рабочий чат',text:'Проверочный текст'}},async url=>url.endsWith('/token')?
      Response.json({access_token:'synthetic_firebase_access_token',expires_in:3600}):Response.json({name:'sample'}));
  const saved=await DB.prepare('SELECT payload FROM android_push_receipts WHERE id=?').bind(receipt).first('payload');
  const {retryAt,retryBinding,...opaque}=JSON.parse(saved);
  assert.match(retryBinding,/^[a-f0-9]{64}$/);
  assert.ok(retryAt>Date.now());
  assert.deepEqual(opaque,{kind:'mention',seq:1,path:'/#topics/sample-room?message=1'});
  let retries=0;
  const retrySend=async(url,request)=>{assert.equal(JSON.parse(request.body).message.data.receipt,receipt);retries++;return Response.json({name:'retry'});};
  await pruneAndroidPush(env,Date.now()+10000,retrySend);assert.equal(retries,0);
  await Promise.all([pruneAndroidPush(env,Date.now()+26000,retrySend),pruneAndroidPush(env,Date.now()+26000,retrySend)]);assert.equal(retries,1);
  await pruneAndroidPush(env,Date.now()+50000,retrySend);assert.equal(retries,1);
  const notice=async()=>(await mobile('deliver',{receipt},phone.device)).body.notice;
  assert.equal((await notice()).preview,false);
  await viewer.settings('preview',{enabled:true});
  assert.equal((await notice()).body,'Проверочный текст');
  await DB.prepare("UPDATE members SET active_format='fest' WHERE id='android-reader'").run();
  assert.equal(await notice(),null);
  await DB.prepare("UPDATE members SET active_format='brew' WHERE id='android-reader'").run();
  await readMention(DB,{id:'android-reader'},{seq:1});
  assert.equal(await notice(),null);
  for(const reason of ['read','presented','delivered','revoked','old']){
    const receiptId=crypto.randomUUID(),now=Date.now();
    await DB.prepare('UPDATE message_mentions SET read_at=? WHERE message_seq=1').bind(reason==='read'?now:null).run();
    const payload={...opaque,retryAt:now-(reason==='old'?180000:1000)};
    await DB.prepare('INSERT INTO android_push_receipts(id,device_id,payload,expires_at,presented_at) VALUES(?,?,?,?,?)')
      .bind(receiptId,target.device_id,JSON.stringify(payload),now+86400000,reason==='presented'?now:null).run();
    if(reason==='delivered')assert.ok((await mobile('deliver',{receipt:receiptId},phone.device)).body.notice);
    if(reason==='revoked')await DB.prepare("UPDATE members SET active_format='fest' WHERE id='android-reader'").run();
    let sent=0;
    await pruneAndroidPush(env,now,async()=>{sent++;return Response.json({name:'unexpected'});});assert.equal(sent,reason==='delivered'?1:0,reason);
    await DB.prepare("UPDATE members SET active_format='brew' WHERE id='android-reader'").run();
    await DB.prepare('DELETE FROM android_push_receipts WHERE id=?').bind(receiptId).run();
  }
});

async function reportFixture(t,kind){
  const {DB,env,employee,pair}=await fixture(t);
  const viewer=await employee('private-reader','brew');await employee('private-author','brew');
  await pair(viewer,'d'.repeat(64),'synthetic_private_android_device_token');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('private-room','Private room','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(91,'private-id','private-room','private-author','Private body','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(91,'private-reader',?)").bind(kind).run();
  return {DB,env};
}

for(const [response,cause] of [[200,null],[403,'pushCredentials'],[404,'pushConfig'],[400,'pushRefused'],[429,'pushDeferred'],[0,'pushUncertain']])
test('anonymous FCM report for a Brew mention, provider outcome '+response,async t=>{
  const {DB,env}=await reportFixture(t,'mention');
  await diagnosticProfiles(DB,{mode:'enable-after-notice'},Date.now()-4000000);
  let receipt;
  await deliverMentions(env,origin,91,async(url,request)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_private_access_token',expires_in:3600});
    receipt=JSON.parse(request.body).message.data.receipt;
    if(!response)throw Error('private-error');
    return Response.json({error:{message:'private-error'}},{status:response});
  });
  assert.ok(receipt);
  const {items}=await ownerSummary(DB);
  assert.deepEqual(items.map(row=>[row.area,row.stage,row.cause,row.status,row.linked]),cause?[['pushAndroid','server',cause,0,false]]:[]);
  if(cause)await assert.rejects(diagnosticProfiles(DB,{incident:items[0].incident}));
  const raw=JSON.stringify(await DB.prepare("SELECT * FROM local_auth_rates WHERE bucket LIKE 'section/%'").all());
  assert.doesNotMatch(raw,/private/i);
  assert.ok(!raw.includes(receipt));
  if(response===200)assert.equal((await DB.prepare('SELECT presented_at FROM android_push_receipts WHERE id=?').bind(receipt).first()).presented_at,null);
});

for(const mode of ['member','room','read','retry'])test('FCM reports recheck Brew scope on retry: '+mode,async t=>{
  const {DB,env}=await reportFixture(t,'message');
  if(mode==='room')await DB.prepare("UPDATE topics SET workspace='fest' WHERE id='private-room'").run();
  let calls=0;
  const send=async url=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_scope_access_token',expires_in:3600});
    return new Response(null,{status:++calls===1?(mode==='room'?429:200):403});
  };
  await deliverMentions(env,origin,91,send);
  const saved=await DB.prepare('SELECT payload FROM android_push_receipts').first('payload');
  assert.doesNotMatch(saved,/brew_notice|pushAndroid/);
  if(mode==='member')await DB.prepare("UPDATE members SET active_format='fest',dual_access=1 WHERE id='private-reader'").run();
  if(mode==='read')await DB.prepare('UPDATE message_mentions SET read_at=1').run();
  await pruneAndroidPush(env,Date.now()+65000,send,origin);
  assert.equal(calls,mode==='read'?1:2);
  assert.deepEqual((await ownerSummary(DB)).items.map(row=>row.cause),mode==='retry'?['pushCredentials']:[]);
});

test('failed diagnostics do not interrupt FCM retry or unregistered device cleanup',async t=>{
  const {DB,env}=await reportFixture(t,'message');
  await DB.prepare(`CREATE TRIGGER reject_report BEFORE INSERT ON local_auth_rates WHEN NEW.bucket LIKE 'section/%'
    BEGIN SELECT RAISE(FAIL,'report unavailable'); END`).run();
  let calls=0;
  const send=async url=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_private_access_token',expires_in:3600});
    if(++calls===1)return new Response(null,{status:429});
    return Response.json({error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}},{status:404});
  };
  await deliverMentions(env,origin,91,send);
  await pruneAndroidPush(env,Date.now()+65000,send,origin);
  assert.equal(calls,2);
  assert.equal(await DB.prepare('SELECT 1 FROM android_push_devices').first(),null);
  assert.deepEqual((await ownerSummary(DB)).items,[]);
});

test('temporary FCM rejection preserves a receipt and its provider deadline; uncertain outcomes remain distinct',async t=>{
  const {DB,env,employee,pair}=await fixture(t);
  const user=await employee('retry-user','brew');
  const phone=await pair(user,'d'.repeat(64),'synthetic_fcm_retry_token_for_first_app_1');
  const device=await DB.prepare('SELECT id FROM android_push_devices WHERE token=?').bind(phone.token).first();
  const receipts=[];
  const result=await sendAndroidNotice(env,{device_id:device.id,native_token:phone.token},{kind:'test',path:'/#topics'},async(url,request)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_access_token_for_retry',expires_in:3600});
    receipts.push(JSON.parse(request.body).message.data.receipt);
    return receipts.length===1?Response.json({error:{status:'UNAVAILABLE'}},{status:503,headers:{'Retry-After':'1'}}):Response.json({name:'accepted'});
  });
  assert.equal(result.status,'accepted');assert.deepEqual(receipts,[result.receipt,result.receipt]);
  let attempts=0;
  const uncertain=await sendAndroidNotice(env,{device_id:device.id,native_token:phone.token},{kind:'test',path:'/#topics'},async()=>{attempts++;throw Error('response lost');});
  assert.equal(uncertain.status,'unavailable');assert.equal(attempts,1);
  assert.ok(await DB.prepare('SELECT id FROM android_push_receipts WHERE id=?').bind(uncertain.receipt).first());
  for(const [seq,status,retry] of [[10,429,'120'],[11,503,new Date(Date.now()+120000).toUTCString()]]){
    let rejected=0;
    const deferred=await sendAndroidNotice(env,{device_id:device.id,native_token:phone.token},{kind:'message',seq,path:'/#topics/test?message='+seq},async()=>{rejected++;return Response.json({error:{status:'UNAVAILABLE'}},{status,headers:{'Retry-After':retry}});});
    assert.equal(deferred.status,'deferred');assert.equal(rejected,1);
    const saved=JSON.parse(await DB.prepare('SELECT payload FROM android_push_receipts WHERE id=?').bind(deferred.receipt).first('payload'));
    assert.equal(saved.retryMode,'rejected');assert.equal(saved.retryAttempt,1);assert.ok(saved.retryAt>=Date.now()+118000);assert.ok(saved.retryUntil>saved.retryAt);
  }
});


test('Android rejected chat delivery recovers after downtime, preserves one receipt and backs off repeated refusals atomically',async t=>{
  const {DB,env,employee,pair,mobile}=await fixture(t);
  const viewer=await employee('retry-reader','brew');await employee('retry-sender','brew');
  const phone=await pair(viewer,'e'.repeat(64),'synthetic_chat_retry_delivery_token');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('retry-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(20,'retry-msg','retry-room','retry-sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(20,'retry-reader','message')").run();
  const device=await DB.prepare('SELECT id AS device_id,token AS native_token FROM android_push_devices').first();
  let now=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  const calls=[];let status=429,header='120';
  const send=async(url,request)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_retry_access_token',expires_in:3600});
    calls.push(JSON.parse(request.body).message);
    return status===200?Response.json({name:'accepted'}):Response.json({error:{status:'UNAVAILABLE'}},{status,headers:{'Retry-After':header}});
  };
  const event={kind:'message',seq:20,path:'/#topics/retry-room?message=20',preview:{text:'must not persist'}};
  const results=await Promise.all([sendAndroidNotice(env,device,event,send),sendAndroidNotice(env,device,event,send)]);
  const receipt=results[0].receipt;assert.equal(results[1].receipt,receipt);assert.equal(calls.length,1);
  const payload=async()=>JSON.parse(await DB.prepare('SELECT payload FROM android_push_receipts WHERE id=?').bind(receipt).first('payload'));
  assert.equal((await payload()).retryAt,now+120000);assert.doesNotMatch(JSON.stringify(await payload()),/must not persist|synthetic_chat_retry_delivery_token/);
  now+=119999;await pruneAndroidPush(env,now,send);assert.equal(calls.length,1);
  // More than the old three-minute window elapsed while the clock was down.
  now+=240001;status=503;header=new Date(now+120000).toUTCString();
  await Promise.all([pruneAndroidPush(env,now,send),pruneAndroidPush(env,now,send)]);assert.equal(calls.length,2);
  assert.equal((await payload()).retryAt,now+120000);assert.equal((await payload()).retryAttempt,2);
  now+=119999;await pruneAndroidPush(env,now,send);assert.equal(calls.length,2);
  now++;status=200;await Promise.all([pruneAndroidPush(env,now,send),pruneAndroidPush(env,now,send)]);assert.equal(calls.length,3);
  assert.ok(calls.every(call=>call.data.receipt===receipt));assert.equal((await payload()).retryAt,undefined);
  await mobile('presented',{receipt},phone.device);await pruneAndroidPush(env,now+120000,send);assert.equal(calls.length,3);
});

for(const reason of ['read','mute','revoked','logout','removed','expired','uncertain'])test('Android deferred retry rechecks '+reason,async t=>{
  const {DB,env,employee,pair}=await fixture(t);const viewer=await employee('guard-reader','brew');await employee('guard-sender','brew');
  await pair(viewer,'f'.repeat(64),'synthetic_guard_retry_device_token');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('guard-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(30,'guard-msg','guard-room','guard-sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(30,'guard-reader','message')").run();
  const device=await DB.prepare('SELECT id AS device_id,token AS native_token FROM android_push_devices').first();
  let now=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);let calls=0;
  const send=async url=>{if(url.includes('oauth2'))return Response.json({access_token:'synthetic_guard_access_token',expires_in:3600});calls++;return new Response(null,{status:429});};
  const {receipt}=await sendAndroidNotice(env,device,{kind:'message',seq:30,path:'/#topics/guard-room?message=30'},send);assert.equal(calls,1);
  if(reason==='read')await DB.prepare('UPDATE message_mentions SET read_at=1').run();
  if(reason==='mute')await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('guard-reader')||'/guard-room')").run();
  if(reason==='revoked')await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='guard-reader'").run();
  if(reason==='logout')await DB.prepare("DELETE FROM local_sessions WHERE member_id='guard-reader'").run();
  if(reason==='removed')await DB.prepare('DELETE FROM android_push_devices').run();
  now+=reason==='expired'?3600001:60000;
  await pruneAndroidPush(env,now,reason==='uncertain'?async()=>{calls++;throw Error('response lost');}:send);
  assert.equal(calls,reason==='uncertain'?2:1);
  if(reason==='uncertain'){now+=900000;await pruneAndroidPush(env,now,send);assert.equal(calls,2);assert.ok(await DB.prepare('SELECT id FROM android_push_receipts WHERE id=?').bind(receipt).first());}
});


for(const mode of ['new-pair','fallback','fallback-renewed','fallback-leading-zero'])test('Web queue respects Android replacement: '+mode,async t=>{
  const {DB,env,employee,pair}=await fixture(t);const viewer=await employee('paired-reader','brew');await employee('paired-sender','brew');
  const vapid=createECDH('prime256v1');if(mode==='fallback-leading-zero')vapid.setPrivateKey(Buffer.alloc(31,1));else vapid.generateKeys();env.OKTA_PUSH_PUBLIC_KEY=vapid.getPublicKey().toString('base64url');env.OKTA_PUSH_PRIVATE_KEY=Buffer.from(vapid.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url');
  const client=createECDH('prime256v1');client.generateKeys();
  const subscription={endpoint:'https://web.push.apple.com/synthetic-paired',keys:{p256dh:client.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  if(mode==='fallback-leading-zero'){
    assert.equal(vapid.getPrivateKey().length,31);
    const scalar=Buffer.from(env.OKTA_PUSH_PRIVATE_KEY,'base64url');assert.equal(scalar.length,32);assert.equal(scalar[0],0);assert.deepEqual(scalar.subarray(1),vapid.getPrivateKey());
    const payload=await buildPushPayload({data:{kind:'test'},options:{ttl:60}},subscription,{subject:origin+'/',publicKey:env.OKTA_PUSH_PUBLIC_KEY,privateKey:env.OKTA_PUSH_PRIVATE_KEY});
    assert.ok(payload.body.byteLength>0);assert.match(payload.headers.authorization,/^vapid /);
  }
  await pushDevice(DB,{id:'paired-reader',active_format:'brew'},{mode:'enable',subscription},env);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('paired-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(40,'paired-msg','paired-room','paired-sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(40,'paired-reader','message')").run();
  let now=Math.floor(Date.now()/1000)*1000;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);let web=0,native=0;
  if(mode!=='new-pair')await pair(viewer,'1'.repeat(64),'synthetic_paired_chat_device_token',subscription);
  let beforeFallback;
  const send=async url=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_paired_access_token',expires_in:3600});
    if(url.includes('fcm.googleapis.com/v1')){native++;return new Response(null,{status:403});}
    if(mode==='fallback')beforeFallback=(await ownerSummary(DB)).items.map(row=>[row.area,row.cause]);
    web++;return new Response(null,{status:503,headers:{'Retry-After':'60'}});
  };
  await deliverMentions(env,origin,40,send);assert.equal(web,1);assert.equal(native,mode==='new-pair'?0:1);
  if(mode==='fallback'){
    // Delivery comes first, even if the diagnostic store is slow. Keep both outcomes.
    assert.deepEqual(beforeFallback,[]);
    const rows=(await ownerSummary(DB)).items.map(row=>[row.area,row.cause]).sort();
    assert.deepEqual(rows,[['pushAndroid','pushCredentials'],['pushApple','pushQueued']]);
  }
  if(mode==='new-pair')await pair(viewer,'1'.repeat(64),'synthetic_paired_chat_device_token',subscription);
  if(mode==='fallback-renewed')await DB.prepare('UPDATE android_push_devices SET token=?').bind('synthetic_renewed_chat_device_token').run();
  now+=60000;await retryChatPush({...env},origin,now,async()=>{web++;return new Response(null,{status:201});});
  assert.equal(web,['fallback','fallback-leading-zero'].includes(mode)?2:1);
});

for(const [mode,remaining,oauthDelay,expected] of [['expired-oauth',1000,4000,null],['fraction-oauth',1100,200,null],['ttl-oauth',2500,400,'2s'],['stale-batch',1000,0,null]])test('Android retry deadline after OAuth: '+mode,async t=>{
  const {DB,env,employee,pair}=await fixture(t);const viewer=await employee('deadline-reader','brew');await employee('deadline-sender','brew');
  // Separate synthetic configuration forces a fresh token cache for this case.
  env.OKTA_FIREBASE_MESSAGING=JSON.stringify({...JSON.parse(config),fixture:mode});
  await pair(viewer,'2'.repeat(64),'synthetic_deadline_device_token_1');
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('deadline-room','Тест','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(50,'deadline-msg','deadline-room','deadline-sender','Тест','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(50,'deadline-reader','message')").run();
  const device=await DB.prepare('SELECT id AS device_id,token AS native_token FROM android_push_devices').first();
  const started=Math.floor(Date.now()/1000)*1000;let now=started,oauth=0,messages=0,retrying=false;
  t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  const send=async(url,request)=>{
    if(url.includes('oauth2')){oauth++;if(retrying)now+=oauthDelay;return Response.json({access_token:'synthetic_deadline_access_token',expires_in:3600});}
    messages++;const message=JSON.parse(request.body).message;
    if(!retrying){assert.equal(message.android.ttl,'86400s');return new Response(null,{status:503});}
    assert.equal(message.android.ttl,expected);return Response.json({name:'accepted'});
  };
  const {receipt}=await sendAndroidNotice(env,device,{kind:'message',seq:50,path:'/#topics/deadline-room?message=50'},send);
  assert.equal(messages,1);assert.equal(oauth,1);retrying=true;
  now=started+3600000-remaining;const batchTime=now;if(mode==='stale-batch')now+=4000;
  await pruneAndroidPush(env,batchTime,send);
  assert.equal(messages,expected===null?1:2);assert.equal(oauth,mode==='stale-batch'?1:2);
  assert.deepEqual((await ownerSummary(DB)).items,[]);
  const payload=JSON.parse(await DB.prepare('SELECT payload FROM android_push_receipts WHERE id=?').bind(receipt).first('payload'));
  assert.equal(payload.retryAt,undefined);if(expected===null)assert.equal(payload.retryUntil,undefined);
  assert.equal(await DB.prepare('SELECT token FROM connected_android_push_devices WHERE id=?').bind(device.device_id).first('token'),device.native_token);
  now=started+3601000;await pruneAndroidPush(env,now,async()=>assert.fail('expired Android retry survived'));
  t.diagnostic('Android deadline status: FCM retries='+(messages-1)+', queued=0, active device=1, TTL='+(expected??'not sent'));
});

for(const mode of ['deadline','deadline-elapsed','primary-token','primary-auth','primary-session','primary-presented','fallback','read','mute','revoked','logout','removed','token','subscription','presented','accepted-primary','uncertain-primary','uncertain-retry'])test('deferred native rejection fallback guards '+mode,async t=>{
  const {DB,env,employee,pair,mobile}=await fixture(t);
  const viewer=await employee('fallback-reader','brew');await employee('fallback-author','brew');
  const vapid=createECDH('prime256v1');vapid.generateKeys();
  env.OKTA_PUSH_PUBLIC_KEY=vapid.getPublicKey().toString('base64url');
  env.OKTA_PUSH_PRIVATE_KEY=Buffer.from(vapid.getPrivateKey().toString('hex').padStart(64,'0'),'hex').toString('base64url');
  const client=createECDH('prime256v1');client.generateKeys();
  const subscription={endpoint:'https://web.push.apple.com/synthetic-deferred-fallback',keys:{p256dh:client.getPublicKey().toString('base64url'),auth:randomBytes(16).toString('base64url')}};
  await pushDevice(DB,{id:'fallback-reader',active_format:'brew'},{mode:'enable',subscription},env);
  const phone=await pair(viewer,'4'.repeat(64),'synthetic_deferred_fallback_token_1',subscription);
  await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('fallback-room','Synthetic room','','chat',1)").run();
  await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(70,'fallback-message','fallback-room','fallback-author','Synthetic body','domodedovo',1)").run();
  await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(70,'fallback-reader','message')").run();
  let now=Date.now(),native=0,web=0;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
  const send=async(url,request)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_deferred_fallback_access_token',expires_in:3600});
    if(!url.includes('fcm.googleapis.com/v1')){web++;if(mode==='deadline')assert.ok(Number(request.headers.ttl)<=4);return new Response(null,{status:201});}
    native++;
    if(mode.startsWith('primary-')){
      if(mode==='primary-token')await DB.prepare("UPDATE android_push_devices SET token='synthetic_changed_primary_token'").run();
      if(mode==='primary-auth')await DB.prepare('UPDATE mention_push_devices SET auth=?').bind(randomBytes(16).toString('base64url')).run();
      if(mode==='primary-session')await DB.prepare("DELETE FROM local_sessions WHERE member_id='fallback-reader'").run();
      if(mode==='primary-presented')await DB.prepare('UPDATE android_push_receipts SET presented_at=1').run();
      return Response.json({error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}},{status:404});
    }
    if(native===1){
      if(mode==='accepted-primary')return Response.json({name:'accepted'});
      if(mode==='uncertain-primary')throw Error('response lost');
      return Response.json({error:{status:'UNAVAILABLE'}},{status:503,headers:{'Retry-After':mode.startsWith('deadline')?'3595':'30'}});
    }
    if(mode==='deadline-elapsed')now+=4100;
    if(mode==='uncertain-retry')throw Error('retry response lost');
    return Response.json({error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}},{status:404});
  };
  await deliverMentions(env,origin,70,send);assert.equal(native,1);assert.equal(web,0);
  if(mode.startsWith('primary-'))return;
  const row=await DB.prepare('SELECT id,payload FROM android_push_receipts').first();
  assert.doesNotMatch(row.payload,/Synthetic body|native_token|p256dh|synthetic_deferred_fallback_token/);
  if(mode==='read')await DB.prepare('UPDATE message_mentions SET read_at=1').run();
  if(mode==='mute')await DB.prepare("INSERT INTO settings(id) VALUES('chat-muted/'||hex('fallback-reader')||'/fallback-room')").run();
  if(mode==='revoked')await DB.prepare("UPDATE staff_registration SET approval_status='pending' WHERE member_id='fallback-reader'").run();
  if(mode==='logout')await DB.prepare("DELETE FROM local_sessions WHERE member_id='fallback-reader'").run();
  if(mode==='removed')await DB.prepare('DELETE FROM android_push_devices').run();
  if(mode==='token')await DB.prepare("UPDATE android_push_devices SET token='synthetic_deferred_replacement_token'").run();
  if(mode==='subscription')await DB.prepare('UPDATE mention_push_devices SET auth=?').bind(randomBytes(16).toString('base64url')).run();
  if(mode==='presented')await mobile('presented',{receipt:row.id},phone.device);
  now+=mode.startsWith('deadline')?3596000:30000;
  await Promise.all([pruneAndroidPush(env,now,send,origin),pruneAndroidPush(env,now,send,origin)]);
  assert.equal(web,['fallback','deadline'].includes(mode)?1:0);
  await pruneAndroidPush(env,now+60000,send,origin);assert.equal(web,['fallback','deadline'].includes(mode)?1:0);
  if(mode==='deadline')assert.deepEqual((await ownerSummary(DB)).items.map(row=>row.cause).sort(),['pushDeferred','pushGone']);
  if(mode==='fallback'){
    assert.equal(await DB.prepare('SELECT COUNT(*) n FROM android_push_devices').first('n'),0);
    assert.equal(await DB.prepare('SELECT COUNT(*) n FROM message_mentions WHERE read_at IS NULL').first('n'),1);
  }
});

for(const primary of ['accepted','lost'])test('uncertain retry keeps its original horizon and attempt count '+primary,async t=>{
 const {DB,env,employee,pair}=await fixture(t);const viewer=await employee('bounded-reader','brew');await employee('bounded-author','brew');
 await pair(viewer,'8'.repeat(64),'synthetic_bounded_retry_token_001');
 await DB.prepare("INSERT INTO topics(id,title,description,area,created_at) VALUES('bounded','Synthetic','','chat',1)").run();
 await DB.prepare("INSERT INTO messages(seq,token,topic_id,author,body,region,created_at) VALUES(90,'bounded-msg','bounded','bounded-author','Synthetic','domodedovo',1)").run();
 await DB.prepare("INSERT INTO message_mentions(message_seq,member_id,kind) VALUES(90,'bounded-reader','message')").run();
 let now=Date.now(),calls=0;t.mock.method(Date,'now',()=>now);t.mock.method(Math,'random',()=>0);
 const send=async url=>{if(url.includes('oauth2'))return Response.json({access_token:'synthetic_bounded_retry_access_token',expires_in:3600});calls++;if(calls===1){if(primary==='lost')throw Error('lost');return Response.json({name:'accepted'});}return new Response(null,{status:503,headers:{'Retry-After':'1'}});};
 const d=await DB.prepare('SELECT id device_id,token native_token FROM android_push_devices').first();
 await sendAndroidNotice(env,d,{kind:'message',seq:90,path:'/#topics/bounded?message=90'},send);
 const until=now+180000;let attempt=0;
 for(let i=0;i<70;i++){now+=30000;await pruneAndroidPush(env,now,send);const row=JSON.parse(await DB.prepare('SELECT payload FROM android_push_receipts').first('payload'));
 if(row.retryAt){assert.equal(row.retryUntil,until);assert.ok(row.retryAttempt>=attempt);attempt=row.retryAttempt;}}
 assert.ok(calls<8);assert.ok(attempt>1);
});

test('Android token rotation is idempotent and a late unregistered reply cannot remove the replacement',async t=>{
  const {DB,env,employee,mobile,pair}=await fixture(t);
  const a=await employee('first-app','brew'),b=await employee('other-app','brew');
  const first=await pair(a,'a'.repeat(64),'synthetic_mobile_token_01_'+'a'.repeat(20));
  const other=await pair(b,'b'.repeat(64),'synthetic_mobile_token_02_'+'b'.repeat(20));
  const next='synthetic_mobile_replacement_'+'c'.repeat(20);
  const target=await DB.prepare('SELECT id AS device_id,token AS native_token FROM android_push_devices WHERE token=?').bind(first.token).first();
  const current=()=>DB.prepare('SELECT token FROM android_push_devices WHERE id=?').bind(target.device_id).first('token');
  const refresh=token=>mobile('token',{token},first.device);
  const ack={status:200,body:{enabled:true}};
  let providers=0;
  const result=await sendAndroidNotice(env,target,{kind:'test',path:'/#topics'},async(url,request)=>{
    if(url.includes('oauth2'))return Response.json({access_token:'synthetic_token_rotation_oauth',expires_in:3600});
    providers++;
    assert.equal(JSON.parse(request.body).message.token,first.token);
    assert.deepEqual(await refresh(next),ack);
    return Response.json({error:{details:[{'@type':'type.googleapis.com/google.firebase.fcm.v1.FcmError',errorCode:'UNREGISTERED'}]}},{status:404});
  });
  assert.equal(providers,1);assert.equal(result.status,'expired');
  assert.equal(await current(),next);
  assert.deepEqual(await refresh(next),ack);
  assert.equal((await refresh(other.token)).status,409);
  assert.equal(await current(),next);
  assert.deepEqual(await a.settings('disable'),{enabled:false});
  assert.equal((await refresh(next)).status,401);
  assert.equal(await current(),null);
  assert.equal((await b.settings('status')).enabled,true);
});
