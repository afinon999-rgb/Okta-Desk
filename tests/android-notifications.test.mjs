import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync} from 'node:crypto';
import {database} from '../scripts/local-db.mjs';
import {approveFixture} from './registration-fixture.mjs';
import {createSession,localAuthEndpoint} from '../src/server/local-auth.js';
import {androidPushApp,androidPushSettings,sendAndroidNotice,pruneAndroidPush} from '../src/server/android-push.js';
import {readMention} from '../src/server/mentions.js';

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
  const {retryAt,...opaque}=JSON.parse(saved);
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

test('only an explicit temporary FCM rejection permits one retry with the same receipt',async t=>{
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
  for(const [status,retry] of [[429,'120'],[503,new Date(Date.now()+120000).toUTCString()]]){
    let rejected=0;
    const deferred=await sendAndroidNotice(env,{device_id:device.id,native_token:phone.token},{kind:'message',seq:1,path:'/#topics/test?message=1'},async()=>{rejected++;return Response.json({error:{status:'UNAVAILABLE'}},{status,headers:{'Retry-After':retry}});});
    assert.equal(deferred.status,'deferred');assert.equal(rejected,1);
    assert.equal(await DB.prepare('SELECT id FROM android_push_receipts WHERE id=?').bind(deferred.receipt).first(),null);
  }
});
