import {ApiError,changes,check,json,list,sha256} from './common.js';
import {checkAuthRate,localSessionDigest} from './local-auth.js';
import {messagePreview,reconcileChatNotifications,unreadChatNotice} from './mentions.js';
import {firebaseMessaging,sendFirebase,sendFirebaseResult} from './fcm.js';
import {pushFailure} from './section-diagnostics.js';
import {chatRetryLife,nextChatRetry} from './push-retry.js';
import {fallbackAndroidChat} from './push.js';
import {pendingApplicationsSummary} from './staff-approval.js';
import {roleCatalog} from './role-profiles.js';
import {canParticipate,isLeader} from '../roles.js';
import {inScope} from '../shared.js';

const pairingLife=120000;
const identifier=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const credential=/^[a-f0-9]{64}$/;
const fcmToken=/^[A-Za-z0-9:_-]{32,4096}$/;
const newPairing=()=>Array.from(crypto.getRandomValues(new Uint8Array(32)),byte=>byte.toString(16).padStart(2,'0')).join('');
const appSettings="SELECT 1 FROM settings WHERE id='push-preview/'||hex(?)";
const appMessage='Откройте настройки уведомлений Okta-Desk заново.';

export const pushTargets=env=>firebaseMessaging(env)?'okta_push_targets':'mention_push_devices';

function nativeTarget(row){
  return {transport:'android',device_id:row.id,native_token:row.token,web_endpoint:row.web_endpoint,member_id:row.member_id};
}

const fcmFailures={expired:'pushGone',credentials:'pushCredentials',configuration:'pushConfig',
  refused:'pushRefused',deferred:'pushDeferred',unavailable:'pushUncertain'};
function reportFcmFailure(db,status){
  const cause=fcmFailures[status];
  if(cause)return pushFailure(db,'pushAndroid',cause,0).catch(()=>{});
}

export async function sendAndroidNotice(env,device,event,send=fetch,origin=null){
  if(event.kind==='support')return {status:'expired'};
  const db=env.DB, ttl=['test','poker-invite'].includes(event.kind)?60:86400;
  const connected=await db.prepare('SELECT * FROM connected_android_push_devices WHERE id=? AND token=?').bind(device.device_id,device.native_token).first();
  if(!connected)return {status:'expired'};
  device={...nativeTarget(connected),...device,member_id:connected.member_id};
  if(event.kind==='personal-note'&&event.dueAt===undefined){
    const note=await db.prepare('SELECT due_at FROM personal_notes WHERE id=? AND author=? AND done=0').bind(event.id,device.member_id).first();
    if(!note)return {status:'expired'};
    event={...event,dueAt:note.due_at};
  }
  const {kind,path,seq,id:noteId,table,category,dueAt,deliveryId}=event;
  const chat=['message','mention'].includes(kind),recover=kind!=='test'&&kind!=='poker-invite';
  // A primary-key claim, independent of receipt history size. Both chat kinds
  // share one device/message identity; no token or message text enters the key.
  const identity=chat?['chat-push/1',device.device_id,seq]:kind==='personal-note'?['note-push/1',device.device_id,noteId,dueAt]:null;
  const digest=identity?(await sha256(JSON.stringify(identity))).slice(0,32):null;
  const fallback=kind!=='test'&&device.web_endpoint&&device.member_id?await androidFallbackBinding(db,device):null;
  const id=digest?digest.replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/,'$1-$2-$3-$4-$5'):crypto.randomUUID();
  const retryBinding=await sha256(JSON.stringify([device.device_id,device.native_token,device.member_id]));
  const inserted=await db.prepare(`INSERT OR IGNORE INTO android_push_receipts(id,device_id,payload,expires_at)
    SELECT ?,id,?,? FROM connected_android_push_devices WHERE id=? AND token=?`)
    .bind(id,JSON.stringify({kind,path,seq,id:noteId,table,category,dueAt,deliveryId,...(recover&&{retryAt:Date.now()+25000,retryBinding,...fallback&&{retryFallback:fallback}})}),Date.now()+ttl*1000,device.device_id,device.native_token).run();
  if(!changes(inserted)){
    const previous=identity&&await db.prepare('SELECT id FROM android_push_receipts WHERE id=? AND device_id=? AND expires_at>?')
      .bind(id,device.device_id,Date.now()).first('id');
    return previous?{status:'accepted',receipt:previous}:{status:'expired'};
  }
  const result=await sendFirebaseResult(env,device.native_token,id,ttl,send,kind==='poker-invite'?'poker':kind==='test');
  const status=kind==='poker-invite'&&result.status==='deferred'?'refused':result.status;
  if(recover&&status==='deferred'){
    const now=Date.now(),until=now+chatRetryLife,retryAt=nextChatRetry(now,result.retryAt,0,until);
    await db.prepare(`UPDATE android_push_receipts SET payload=json_set(payload,'$.retryAt',?,'$.retryUntil',?,'$.retryAttempt',1,'$.retryMode','rejected')
      WHERE id=? AND presented_at IS NULL`).bind(retryAt,until,id).run();
  }
  let reserved;
  if(kind!=='test'&&origin&&fallback&&['expired','credentials','configuration','refused'].includes(status))reserved=await fallbackAndroidChat(env,origin,device,event,fallback,send,id);
  // A slow connection can lose a response even though Google accepted delivery.
  if(status!=='accepted'&&status!=='unavailable'&&!(recover&&status==='deferred'))await db.prepare('DELETE FROM android_push_receipts WHERE id=?').bind(id).run();
  if(status==='expired')await db.prepare('DELETE FROM android_push_devices WHERE id=? AND token=?').bind(device.device_id,device.native_token).run();
  if(chat&&device.brew_notice&&connected.active_format==='brew')await reportFcmFailure(db,status);
  return {status:reserved||status,receipt:id};
}

export async function androidFallbackBinding(db,device){
  const web=await db.prepare('SELECT * FROM mention_push_devices WHERE endpoint=? AND member_id=?')
    .bind(device.web_endpoint,device.member_id).first();
  return web?sha256(JSON.stringify([device.device_id||device.id,device.native_token||device.token,device.member_id,web.endpoint,web.p256dh,web.auth])):null;
}

async function subscriptionEndpoint(db,member,subscription){
  const {endpoint,keys}=subscription||{};
  if(typeof endpoint!=='string'||endpoint.length>3000||typeof keys?.p256dh!=='string'||keys.p256dh.length!==87||
    typeof keys?.auth!=='string'||keys.auth.length!==22)return null;
  return (await db.prepare('SELECT endpoint FROM mention_push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND member_id=?')
    .bind(endpoint,keys.p256dh,keys.auth,member).first('endpoint'))||null;
}

export async function androidPushSettings(req,env,viewer,body,send=fetch){
  check(firebaseMessaging(env),'Уведомления Android пока недоступны.',503);
  const db=env.DB,session=await localSessionDigest(req);
  check(session,'Войдите по почте, чтобы подключить уведомления Android.',403);
  const device=await db.prepare('SELECT * FROM connected_android_push_devices WHERE session_digest=? AND member_id=?').bind(session,viewer.id).first();
  if(body.mode==='status'){
    const preview=Boolean(await db.prepare(appSettings).bind(viewer.id).first());
    const endpoint=await subscriptionEndpoint(db,viewer.id,body.subscription);
    if(endpoint&&device&&device.web_endpoint!==endpoint)await db.prepare('UPDATE android_push_devices SET web_endpoint=? WHERE id=?').bind(endpoint,device.id).run();
    return {enabled:!!device,preview};
  }
  if(body.mode==='pair'){
    const code=newPairing(),now=Date.now(),endpoint=await subscriptionEndpoint(db,viewer.id,body.subscription);
    await db.batch([
      db.prepare('DELETE FROM android_push_devices WHERE session_digest=? AND token IS NULL').bind(session),
      db.prepare(`INSERT INTO android_push_devices(id,session_digest,pairing_digest,pairing_expires_at,web_endpoint)
        SELECT ?,digest,?,?,? FROM local_sessions WHERE digest=? AND member_id=? AND expires_at>?`)
        .bind(crypto.randomUUID(),await sha256(code),now+pairingLife,endpoint,session,viewer.id,now)
    ]);
    return {code};
  }
  if(body.mode==='disable'){
    await db.prepare('DELETE FROM android_push_devices WHERE session_digest=?').bind(session).run();
    return {enabled:false};
  }
  check(device,'Подключите уведомления в приложении Android.',409);
  if(body.mode==='preview'){
    check(typeof body.enabled==='boolean','Укажите настройку показа текста.');
    await db.prepare(body.enabled?"INSERT OR IGNORE INTO settings(id) VALUES('push-preview/'||hex(?))":
      "DELETE FROM settings WHERE id='push-preview/'||hex(?)").bind(viewer.id).run();
    return {preview:body.enabled};
  }
  if(body.mode==='test-status'){
    check(typeof body.receipt==='string'&&identifier.test(body.receipt),appMessage);
    const row=await db.prepare('SELECT presented_at FROM android_push_receipts WHERE id=? AND device_id=? AND expires_at>?').bind(body.receipt,device.id,Date.now()).first();
    return {received:Boolean(row?.presented_at)};
  }
  check(body.mode==='test',appMessage);
  await checkAuthRate(req,db,'push-test',viewer.id);
  const result=await sendAndroidNotice(env,nativeTarget(device),{kind:'test',path:'/#topics'},send);
  check(result.status!=='expired','Подключите уведомления Android заново.',410);
  check(result.status==='accepted','Служба Android пока не приняла проверочное уведомление.',503);
  return {receipt:result.receipt};
}

const pendingPair=`SELECT d.id,d.session_digest,m.name FROM android_push_devices d JOIN local_sessions s ON s.digest=d.session_digest
  JOIN local_accounts a ON a.member_id=s.member_id AND a.version=s.version JOIN members m ON m.id=s.member_id
  JOIN staff_registration r ON r.member_id=m.id AND r.approval_status='approved'
  WHERE d.pairing_digest=? AND d.pairing_expires_at>? AND d.token IS NULL AND s.expires_at>?
  AND m.active_format IN ('brew','fest') AND m.role NOT IN ('assistant','removed')`;

async function nativePair(env,body){
  check(typeof body.code==='string'&&credential.test(body.code),appMessage);
  const db=env.DB, now=Date.now(), hash=await sha256(body.code);
  const args=[hash,now,now], pending=await db.prepare(pendingPair).bind(...args).first();
  if(body.mode==='review'){
    check(pending,'Срок подключения истёк. Начните заново.',410);
    return {account:pending.name,application:firebaseMessaging(env).android};
  }
  check(typeof body.device==='string'&&credential.test(body.device)&&typeof body.token==='string'&&fcmToken.test(body.token),appMessage);
  const device=await sha256(body.device), previous=typeof body.previous==='string'&&credential.test(body.previous)?await sha256(body.previous):'';
  if(!pending){
    const bound=await db.prepare('SELECT id FROM connected_android_push_devices WHERE device_digest=? AND token=?').bind(device,body.token).first();
    check(bound,'Срок подключения истёк. Начните заново.',410);
    return {enabled:true};
  }
  const match=await db.prepare('SELECT session_digest,device_digest FROM android_push_devices WHERE token=?').bind(body.token).first();
  check(!match||match.session_digest===pending.session_digest||previous===match.device_digest,'Сначала отключите прежнее подключение Android.',409);
  const [,activated]=await db.batch([
    db.prepare(`DELETE FROM android_push_devices WHERE id<>? AND token IS NOT NULL
      AND (session_digest=? OR device_digest=?) AND EXISTS(${pendingPair})`).bind(pending.id,pending.session_digest,previous,...args),
    db.prepare(`UPDATE android_push_devices SET pairing_digest=NULL,device_digest=?,token=? WHERE id IN (SELECT id FROM (${pendingPair}))`)
      .bind(device,body.token,...args)
  ]);
  check(changes(activated),'Срок подключения истёк. Начните заново.',410);
  return {enabled:true};
}

function chatEntry(event){
  if(!['mention','message'].includes(event.kind))return null;
  const encoded=/^\/#topics\/([^/?#]+)\?/.exec(event.path)?.[1];
  if(!encoded||!Number.isSafeInteger(event.seq)||event.seq<1)return null;
  try{return {seq:event.seq,room:decodeURIComponent(encoded)};}catch{return null;}
}

const applicationPath='/#settings/team/applications';
const defaultBodies={
  application:['Новая заявка в Okta-Desk','Откройте список заявок на доступ.'],
  'personal-note':['Личное напоминание','Пришло время вашей записи в Okta-Desk.'],
  'task-assigned':['Вам назначена задача','Откройте задачу в Okta-Desk.'],
  'task-comment':['Комментарий к задаче','Откройте задачу в Okta-Desk.'],
  test:['Проверка уведомлений Okta-Desk','Этот телефон получает уведомления от Okta-Desk.']
};

export async function renderAndroidNotice(db,device,event,now){
  if(!event||typeof event.kind!=='string'||typeof event.path!=='string')return null;
  const chat=chatEntry(event);
  if(chat){
    const row=await unreadChatNotice(db,device.member_id,chat.room,chat.seq);
    if(!row)return null;
    const category=['direct','news'].includes(event.category)?event.category:row.kind;
    const defaultTitle={direct:'Личное сообщение в Okta-Desk',news:'Новость в Okta-Desk',mention:'Вас упомянули в Okta-Desk',message:'Новое сообщение в Okta-Desk'}[category];
    const preview=row.show_preview&&device.allowPreview!==false?messagePreview(row.sender,category==='direct'?null:row.room_title,row.excerpt):null;
    const title=preview?preview.sender+(preview.room?' · '+preview.room:''):defaultTitle;
    const body=preview?preview.text:category==='news'?'Нажмите, чтобы открыть новость.':'Нажмите, чтобы открыть сообщение в чате.';
    return {title,body,path:event.path,chat,preview:Boolean(preview)};
  }
  if(event.kind==='poker-invite'&&Number.isInteger(event.table)&&event.table>=1&&event.table<=3)
    return {title:'Приглашение в покер',body:`Коллега приглашает вас за стол ${event.table}.`,path:event.path};
  if(!Object.hasOwn(defaultBodies,event.kind))return null;
  if(event.kind==='application'){
    if(!await db.prepare("SELECT 1 FROM settings WHERE id='owner/'||?").bind(device.member_id).first())return null;
    if(event.path!==applicationPath||!(await pendingApplicationsSummary(db,device.member_id))?.pending_applications)return null;
  }
  if(event.kind==='personal-note'||event.kind.startsWith('task-')){
    const viewer={id:device.member_id,role:device.role,profile:(await roleCatalog(db))[device.role],
      is_owner:Boolean(await db.prepare("SELECT 1 FROM settings WHERE id='owner/'||?").bind(device.member_id).first())};
    if(event.kind==='personal-note'){
      if(!isLeader(viewer)||!await db.prepare('SELECT 1 FROM personal_notes WHERE id=? AND author=? AND done=0 AND due_at<=? AND (? IS NULL OR due_at=?)')
        .bind(event.id,device.member_id,now,event.dueAt??null,event.dueAt??null).first())return null;
    }else{
      const taskId=/^\/#tasks\/([a-z0-9_-]{1,120})\?day=/i.exec(event.path)?.[1];
      if(!taskId||device.active_format!=='brew'||!canParticipate(viewer))return null;
      const task=await db.prepare("SELECT * FROM tasks WHERE id=? AND workspace='brew'").bind(taskId).first();
      if(!task||!inScope(task,viewer)||event.kind==='task-assigned'&&task.person_id!==viewer.id)return null;
      if(event.kind==='task-comment'&&event.seq!==undefined&&!await db.prepare(`SELECT 1 FROM task_comments c WHERE c.seq=? AND c.task_id=? AND c.author<>?
        AND (?=? OR EXISTS(SELECT 1 FROM task_comments older WHERE older.task_id=c.task_id AND older.author=? AND older.seq<c.seq))`)
        .bind(event.seq,taskId,viewer.id,task.person_id,viewer.id,viewer.id).first())return null;
    }
  }
  const [title,body]=defaultBodies[event.kind];
  return {title,body,path:event.path};
}

async function smallBody(req){
  check(req.method==='POST'&&!new URL(req.url).search,'Метод недоступен.',405);
  check(!req.headers.has('Origin')&&!req.headers.has('Cookie')&&!req.headers.has('X-Okta-Token'),'Откройте установленное приложение.',403);
  check(req.headers.get('Content-Type')?.split(';')[0]==='application/json','Ожидаются данные приложения.',415);
  check(req.body&&!(Number(req.headers.get('Content-Length'))>16384),appMessage,413);
  const reader=req.body.getReader(),chunks=[];
  let length=0,timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;reader.cancel().catch(()=>{});},4000);
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      length+=value.byteLength;
      if(length>16384){await reader.cancel();check(false,appMessage,413);}
      chunks.push(value);
    }
  }finally{clearTimeout(timer);reader.releaseLock();}
  check(!timedOut,appMessage,408);
  const bytes=new Uint8Array(length);
  for(let offset=0,i=0;i<chunks.length;i++){bytes.set(chunks[i],offset);offset+=chunks[i].byteLength;}
  let body;try{body=JSON.parse(new TextDecoder().decode(bytes));}catch{}
  check(body&&typeof body==='object'&&!Array.isArray(body),appMessage);
  return body;
}

export async function androidPushApp(req,env){
  try{
    check(firebaseMessaging(env),'Уведомления Android пока недоступны.',503);
    const db=env.DB,body=await smallBody(req);
    if(['review','activate'].includes(body.mode))return json(await nativePair(env,body));
    const raw=req.headers.get('Authorization')?.startsWith('Bearer ')?req.headers.get('Authorization').slice(7):'';
    check(credential.test(raw),'Подключите уведомления Android заново.',401);
    const device=await db.prepare('SELECT * FROM connected_android_push_devices WHERE device_digest=?').bind(await sha256(raw)).first();
    check(device,'Подключите уведомления Android заново.',401);
    if(body.mode==='token'){
      check(typeof body.token==='string'&&fcmToken.test(body.token),appMessage);
      const result=await db.prepare('UPDATE OR IGNORE android_push_devices SET token=? WHERE id=? AND device_digest=?').bind(body.token,device.id,device.device_digest).run();
      check(changes(result),'Подключите уведомления Android заново.',409);return json({enabled:true});
    }
    if(body.mode==='reconcile')return json(await reconcileChatNotifications(db,{id:device.member_id},{notifications:body.notifications}));
    check(typeof body.receipt==='string'&&identifier.test(body.receipt),appMessage);
    const now=Date.now(),args=[body.receipt,device.id,now];
    if(body.mode==='presented'){
      await db.prepare('UPDATE android_push_receipts SET presented_at=? WHERE presented_at IS NULL AND id=? AND device_id=? AND expires_at>?').bind(now,...args).run();
      return json({ok:true});
    }
    check(body.mode==='deliver',appMessage);
    const event=await db.prepare('SELECT payload FROM android_push_receipts WHERE presented_at IS NULL AND id=? AND device_id=? AND expires_at>?').bind(...args).first('payload');
    const parsed=event?JSON.parse(event):null;
    const bound=!parsed?.retryBinding||parsed.retryBinding===await sha256(JSON.stringify([device.id,device.token,device.member_id]));
    const notice=parsed&&bound?await renderAndroidNotice(db,device,parsed,now):null;
    if(event&&!notice)await db.prepare("UPDATE android_push_receipts SET payload=json_remove(payload,'$.retryAt') WHERE id=? AND device_id=? AND expires_at>?").bind(...args).run();
    return json({notice});
  }catch(error){
    if(error instanceof ApiError)return json({error:error.message},error.status);
    return json({error:'Не удалось проверить уведомления Android.'},503);
  }
}

export async function pruneAndroidPush(env,now=Date.now(),send=fetch,origin=null){
  if(!firebaseMessaging(env))return;
  for(let batch=0;batch<5;batch++){
  const retry=await list(env.DB.prepare(`SELECT r.id,r.payload,r.device_id,r.expires_at FROM android_push_receipts r
    JOIN connected_android_push_devices d ON d.id=r.device_id
    WHERE r.presented_at IS NULL AND r.expires_at>? AND json_extract(r.payload,'$.retryAt')<=?
      AND ((COALESCE(json_extract(r.payload,'$.retryMode'),'')<>'rejected' AND json_extract(r.payload,'$.retryAt')>?)
        OR (json_extract(r.payload,'$.retryMode')='rejected' AND json_extract(r.payload,'$.retryUntil')>?))
      AND (json_extract(r.payload,'$.retryUntil') IS NULL OR json_extract(r.payload,'$.retryUntil')>?)
      AND json_extract(r.payload,'$.kind') IN ('message','mention','task-assigned','task-comment','personal-note','application')
    ORDER BY json_extract(r.payload,'$.retryAt') LIMIT 10`).bind(now,now,now-24*3600000,now,now));
  await Promise.all(retry.map(async row=>{
    const claimed=await env.DB.prepare(`UPDATE android_push_receipts SET payload=json_remove(payload,'$.retryAt')
      WHERE id=? AND payload=? AND presented_at IS NULL AND expires_at>?
      AND EXISTS(SELECT 1 FROM connected_android_push_devices WHERE id=device_id)`).bind(row.id,row.payload,now).run();
    if(!changes(claimed))return;
    const device=await env.DB.prepare('SELECT * FROM connected_android_push_devices WHERE id=?').bind(row.device_id).first();
    const event=JSON.parse(row.payload);
    if(!device||event.retryBinding&&event.retryBinding!==await sha256(JSON.stringify([device.id,device.token,device.member_id])))return;
    // Recheck the room and recipient together. Never persist the scope in a receipt.
    const chat=typeof event.path==='string'&&chatEntry(event);
    const current=chat?await unreadChatNotice(env.DB,device.member_id,chat.room,chat.seq):await renderAndroidNotice(env.DB,device,event,now);
    if(!current)return;
    if(!await env.DB.prepare('SELECT 1 FROM android_push_receipts WHERE id=? AND presented_at IS NULL AND expires_at>?').bind(row.id,now).first())return;
    // Same opaque reference; claiming before I/O prevents simultaneous clocks or lost responses repeating it.
    const rejected=event.retryMode==='rejected';
    const until=Math.min(row.expires_at,event.retryUntil??event.retryAt-25000+180000);
    const currentTime=Math.max(now,Date.now()),ttl=Math.floor((until-currentTime)/1000);
    const result=ttl<1?{status:'elapsed'}:await sendFirebaseResult(env,device.token,row.id,ttl,send,false,{until,now:currentTime});
    if(result.status==='elapsed')await env.DB.prepare(`UPDATE android_push_receipts SET payload=json_remove(payload,'$.retryUntil','$.retryAttempt','$.retryMode')
      WHERE id=? AND payload=json_remove(?,'$.retryAt')`).bind(row.id,row.payload).run();
    if(rejected&&origin&&event.retryFallback&&['expired','credentials','configuration','refused'].includes(result.status)){
      await fallbackAndroidChat(env,origin,nativeTarget(device),event,event.retryFallback,send,row.id,until);
    }
    if(result.status==='expired')await env.DB.prepare('DELETE FROM android_push_devices WHERE id=? AND token=?').bind(device.id,device.token).run();
    if(result.status==='deferred'){
      const attempt=event.retryAttempt||0,expires=until;
      const retryAt=nextChatRetry(Math.max(now,Date.now()),result.retryAt,attempt,expires);
      if(retryAt!==null)await env.DB.prepare(`UPDATE android_push_receipts SET payload=json_set(payload,'$.retryAt',?,'$.retryUntil',?,'$.retryAttempt',?,'$.retryMode',?)
        WHERE id=? AND payload=json_remove(?,'$.retryAt') AND presented_at IS NULL AND expires_at>?
        AND EXISTS(SELECT 1 FROM connected_android_push_devices WHERE id=device_id AND token=?)`)
        .bind(retryAt,expires,attempt+1,rejected?'rejected':'uncertain',row.id,row.payload,now,device.token).run();
    }
    if(chat&&current.brew_notice)await reportFcmFailure(env.DB,result.status);
  }));
  if(retry.length<10)break;
  }
  await env.DB.batch([
    env.DB.prepare('DELETE FROM android_push_devices WHERE token IS NULL AND pairing_expires_at<=?').bind(now),
    env.DB.prepare('DELETE FROM android_push_receipts WHERE expires_at<=?').bind(now)
  ]);
}

const readReceipts=`SELECT r.id FROM android_push_receipts r JOIN message_mentions n
  ON n.message_seq=json_extract(r.payload,'$.seq') AND n.member_id=?
  WHERE r.device_id=? AND r.expires_at>? AND json_extract(r.payload,'$.kind') IN ('message','mention') AND n.read_at IS NOT NULL`;

export function queueAndroidReadState(env,member,ctx){
  if(!firebaseMessaging(env))return;
  const db=env.DB;
  const sync=(async()=>{
    const devices=await list(db.prepare('SELECT id,token FROM connected_android_push_devices WHERE member_id=?').bind(member));
    for(const device of devices){
      const ready=db.prepare(readReceipts).bind(member,device.id,Date.now());
      if(!await ready.first())continue;
      const status=await sendFirebase(env,device.token,null,300);
      if(status==='accepted')await db.prepare(`DELETE FROM android_push_receipts WHERE id IN (${readReceipts})`).bind(member,device.id,Date.now()).run();
      if(status==='expired')await db.prepare('DELETE FROM android_push_devices WHERE id=? AND token=?').bind(device.id,device.token).run();
    }
  })().catch(()=>console.warn('Android read state could not be refreshed'));
  if(ctx?.waitUntil)ctx.waitUntil(sync);
  else return sync;
}
