import {pushFailure} from './section-diagnostics.js';
import {previewBinding} from './push-preview-binding.js';
import {buildPushPayload} from '@block65/webcrypto-web-push';
import {check,changes,list,sha256} from './common.js';
import {brewMember,chatRoomAccess,roomView,effectiveRegion,launcherNotification} from './conversations.js';
import {messagePreview,unreadChatNotice} from './mentions.js';
import {announcementRoom} from '../broadcast.js';
import {checkAuthRate} from './local-auth.js';
import {inScope,onDay,cafeDay} from '../shared.js';
import {canParticipate} from '../roles.js';
import {roleCatalog} from './role-profiles.js';
import {pushTargets,sendAndroidNotice,androidFallbackBinding,renderAndroidNotice} from './android-push.js';
import {firebaseMessaging} from './fcm.js';
import {chatRetryLife,nextChatRetry,providerRetryAt} from './push-retry.js';

function deviceInfo(sub){
  check(typeof sub?.endpoint==='string'&&sub.endpoint.length<=3000,'Телефон вернул неизвестный адрес подписки.');
  let url;try{url=new URL(sub.endpoint);}catch{}
  const validHost=url&&(['fcm.googleapis.com','updates.push.services.mozilla.com','push.services.mozilla.com','web.push.apple.com'].includes(url.hostname)||url.hostname.endsWith('.push.apple.com')||url.hostname.endsWith('.push.services.mozilla.com')||url.hostname.endsWith('.notify.windows.com'));
  check(validHost&&url.protocol==='https:'&&!url.username&&!url.password&&!url.port&&!url.hash&&url.pathname.length>1,'Служба уведомлений этого браузера не поддерживается.');
  const {p256dh,auth}=sub.keys||{};
  check(typeof p256dh==='string'&&/^B[A-Za-z0-9_-]{86}$/.test(p256dh)&&typeof auth==='string'&&/^[A-Za-z0-9_-]{22}$/.test(auth),'Проверьте разрешение на уведомления в браузере.');
  return {endpoint:url.href,p256dh,auth};
}
async function validatePublicKey(p256dh){
  try{
    const decoded=atob(p256dh.replace(/-/g,'+').replace(/_/g,'/'));
    await crypto.subtle.importKey('raw',Uint8Array.from(decoded,c=>c.charCodeAt(0)),{name:'ECDH',namedCurve:'P-256'},false,[]);
  }catch{check(false,'Некорректный ключ устройства.');}
}
export function pushConfig(env){
  return {publicKey:env.OKTA_PUSH_PUBLIC_KEY||'',enabled:!!(env.OKTA_PUSH_PUBLIC_KEY&&env.OKTA_PUSH_PRIVATE_KEY),
    ...(firebaseMessaging(env)&&{android:true})};
}
const deliveryEnabled=env=>pushConfig(env).enabled||Boolean(firebaseMessaging(env));

export async function pushDevice(db,v,b,env){
  const {endpoint,p256dh,auth}=deviceInfo(b.subscription);
  const args=[endpoint,p256dh,auth];
  if(b.mode==='preview'){
    check(typeof b.enabled==='boolean','Укажите настройку показа текста.');
    const device='EXISTS(SELECT 1 FROM mention_push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND member_id=?)';
    const statement=b.enabled?"INSERT OR IGNORE INTO settings(id) SELECT 'push-preview/'||hex(?) WHERE "+device
      :"DELETE FROM settings WHERE id='push-preview/'||hex(?) AND "+device;
    await db.prepare(statement).bind(v.id,...args,v.id).run();
  }else if(b.mode==='status'){
    // The browser proves possession of both subscription keys when accounts change.
    await db.prepare('DELETE FROM mention_push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND member_id<>?').bind(...args,v.id).run();
  }else if(b.mode==='remove'){
    await db.prepare('DELETE FROM mention_push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND member_id=?').bind(...args,v.id).run();
  }else if(b.mode==='renew'){
    const previous=deviceInfo(b.previous);
    await validatePublicKey(p256dh);
    // A provider refresh inherits the old account and scope. Never claim another
    // device or restore a subscription that the employee has already removed.
    await db.batch([
      db.prepare(`UPDATE android_push_devices SET web_endpoint=? WHERE web_endpoint=?
        AND session_digest IN (SELECT digest FROM local_sessions WHERE member_id=?)
        AND EXISTS(SELECT 1 FROM mention_push_devices WHERE member_id=? AND endpoint=? AND p256dh=? AND auth=?)
        AND NOT EXISTS(SELECT 1 FROM mention_push_devices WHERE endpoint=? AND endpoint<>?)`)
        .bind(endpoint,previous.endpoint,v.id,v.id,previous.endpoint,previous.p256dh,previous.auth,endpoint,previous.endpoint),
      db.prepare(`UPDATE mention_push_devices SET endpoint=?,p256dh=?,auth=?
        WHERE member_id=? AND endpoint=? AND p256dh=? AND auth=?
        AND NOT EXISTS(SELECT 1 FROM mention_push_devices WHERE endpoint=? AND endpoint<>?)`)
        .bind(...args,v.id,previous.endpoint,previous.p256dh,previous.auth,endpoint,previous.endpoint)
    ]);
  }else{
    check(b.mode==='enable','Неизвестная настройка.');check(['brew','fest'].includes(v.active_format),'Сначала выберите формат заведения.',403);check(pushConfig(env).enabled,'Системные уведомления пока недоступны.',503);
    check(b.scope==null||['all','mentions'].includes(b.scope),'Неизвестный режим уведомлений.');
    await validatePublicKey(p256dh);
    await db.prepare(`INSERT INTO mention_push_devices(endpoint,p256dh,auth,member_id,all_messages) VALUES(?,?,?,?,?)
      ON CONFLICT(endpoint) DO UPDATE SET member_id=excluded.member_id,all_messages=excluded.all_messages,
      p256dh=excluded.p256dh,auth=excluded.auth WHERE member_id=excluded.member_id OR (p256dh=excluded.p256dh AND auth=excluded.auth)`).bind(...args,v.id,b.scope==='all'?1:0).run();
  }
  const row=await db.prepare('SELECT all_messages FROM mention_push_devices WHERE endpoint=? AND p256dh=? AND auth=? AND member_id=?').bind(...args,v.id).first();
  if(['enable','renew','preview'].includes(b.mode))check(row,'Обновите подписку в настройках браузера.',409);
  const preview=Boolean(row&&b.detail&&await db.prepare("SELECT 1 FROM settings WHERE id='push-preview/'||hex(?)").bind(v.id).first());
  return {enabled:!!row,...(row&&b.detail?{scope:row.all_messages?'all':'mentions'}:{}),...(preview&&{preview:true})};
}

function mentionDevices(env,seq,targets=pushTargets(env)){
  return list(env.DB.prepare(`SELECT d.*,m.topic_id,(p.active_format='brew' AND t.workspace='brew') AS brew_notice,${effectiveRegion} AS region,${roomView} AS view,n.kind,
    EXISTS(SELECT 1 FROM settings WHERE id='push-preview/'||hex(p.id)) AS show_preview,
    (SELECT name FROM members WHERE id=m.author) AS sender,t.title AS room_title,substr(m.body,1,160) AS excerpt,
    CASE WHEN m.lead_broadcast=1 AND t.id=? THEN 'news' WHEN t.kind='direct' THEN 'direct' END AS category
    FROM message_mentions n JOIN members p ON p.id=n.member_id JOIN ${targets} d ON d.member_id=p.id
    JOIN messages m ON m.seq=n.message_seq JOIN topics t ON t.id=m.topic_id
    WHERE n.message_seq=? AND n.read_at IS NULL AND p.id<>m.author
    AND ${chatRoomAccess} AND ${launcherNotification}`).bind(announcementRoom,seq));
}
function mentionEvent(d,seq){
    const params=new URLSearchParams(d.view==='topic'?{region:d.region}:{view:d.view});params.set('message',String(seq));
    const path='/#topics/'+encodeURIComponent(d.topic_id)+'?'+params;
    // Older installed workers already understand message and mention.
    const preview=d.show_preview?messagePreview(d.sender,d.category==='direct'?null:d.room_title,d.excerpt):null;
    return {kind:d.kind,...(d.category?{category:d.category}:{}),seq,path,...(preview&&{preview})};
}
export async function deliverMentions(env,origin,seq,send=fetch,recipients=null){
  if(!deliveryEnabled(env))return;
  const devices=await mentionDevices(env,seq);
  await deliverToDevices(env,origin,recipients?devices.filter(d=>recipients.includes(d.member_id)):devices,d=>mentionEvent(d,seq),send);
}

// Pending provider calls are process-local. Only explicit rejections persist
// bounded recovery metadata; no endpoint, subscription key or preview is stored.
const webRetries=new WeakMap(),webRetryLimit=2000;
function webQueue(db){let queue=webRetries.get(db);if(!queue){queue=new Map();webRetries.set(db,queue);}return queue;}
const retryPrefix='web-push-retry/',retryJsonOffset=retryPrefix.length+66;
const retryRecord=(key,entry)=>retryPrefix+key+'/'+JSON.stringify(entry);
async function saveWebRetry(db,key,entry,claimed){
  const id=retryRecord(key,entry);
  if(claimed)return changes(await db.prepare('UPDATE settings SET id=? WHERE id=?').bind(id,claimed).run());
  const prefix=retryPrefix+key;
  return changes(await db.prepare(`INSERT OR IGNORE INTO settings(id) SELECT ?
    WHERE NOT EXISTS(SELECT 1 FROM settings WHERE id>=? AND id<?)
      AND (SELECT COUNT(*) FROM settings WHERE id LIKE 'web-push-retry/%')<?`)
    .bind(id,prefix+'/',prefix+'0',webRetryLimit).run());
}
async function clearWebRetry(db,claimed){if(claimed)await db.prepare('DELETE FROM settings WHERE id=?').bind(claimed).run();}

const noticeIdentity=event=>['message','mention'].includes(event.kind)?event.seq:[event.kind,event.path,event.seq,event.id,event.dueAt,event.deliveryId];
const webIdentity=(device,identity)=>sha256(JSON.stringify([identity,device.member_id,device.endpoint,device.p256dh,device.auth]));
async function freshNotice(env,device,event,now=Date.now()){
  const member=await env.DB.prepare(`SELECT p.* FROM members p JOIN staff_registration r ON r.member_id=p.id
    WHERE p.id=? AND r.approval_status='approved' AND p.active_format IN ('brew','fest') AND p.role NOT IN ('assistant','removed')`).bind(device.member_id).first();
  return member&&await renderAndroidNotice(env.DB,{...member,member_id:member.id},event,now);
}

async function deliverWebChat(env,origin,device,event,send,native,until=null){
  const queue=webQueue(env.DB),key=await webIdentity(device,noticeIdentity(event)),now=Date.now();
  if(until!==null&&until-now<1000)return 'elapsed';
  if(await env.DB.prepare('SELECT 1 FROM settings WHERE id>=? AND id<? LIMIT 1').bind(retryPrefix+key+'/',retryPrefix+key+'0').first())return 'accepted';
  if(queue.has(key))return 'accepted'; // Already claimed or awaiting the provider's deadline.
  if(queue.size>=webRetryLimit){
    console.warn('Push retry capacity reached');
    return 'unavailable';
  }
  const fallback=native?await sha256(JSON.stringify([native.device_id,native.native_token])):null;
  // Recheck after hashing: another simultaneous call may have claimed this key.
  if(queue.has(key))return 'accepted';
  const entry={seq:event.seq,...!['message','mention'].includes(event.kind)&&{event:{...event},member:device.member_id},topic:crypto.randomUUID().replaceAll('-',''),until:until??now+chatRetryLife,bounded:until!==null,attempt:0,running:true,...fallback&&{fallback}};
  queue.set(key,entry);
  return finishWebChat(env,origin,queue,key,entry,device,event,send,now);
}
async function finishWebChat(env,origin,queue,key,entry,device,event,send,now,claimed=null){
  const current=Math.max(now,Date.now());
  if((entry.attempt||entry.bounded)&&entry.until-current<1000){queue.delete(key);await clearWebRetry(env.DB,claimed);return 'elapsed';}
  let result;
  try{result=await sendToDevice(env,origin,device,event,send,false,{topic:entry.topic,ttl:entry.attempt||entry.bounded?Math.floor((entry.until-current)/1000):86400,...(entry.attempt||entry.bounded)&&{until:entry.until,now:current}});}
  catch{result={status:'unavailable'};}
  const retryAt=result.status==='deferred'?nextChatRetry(Math.max(now,Date.now()),result.retryAt,entry.attempt,entry.until):null;
  let queued=false;
  if(retryAt!==null){
    entry.attempt++;entry.retryAt=retryAt;entry.running=false;
    queued=!!await saveWebRetry(env.DB,key,entry,claimed);
    if(!queued)console.warn('Push retry capacity or claim unavailable');
  }else await clearWebRetry(env.DB,claimed);
  queue.delete(key);
  // Only a failed, eligible Brew chat delivery. Never attach receipt or recipient.
  if(device.brew_notice&&['message','mention'].includes(event.kind)&&!['accepted','elapsed'].includes(result.status)){
    const cause=queued?'pushQueued':result.status==='expired'?'pushGone':result.status==='configuration'?'pushConfig':
      result.http?'pushRefused':'pushUncertain';
    const area=/^https:\/\/(?:[a-z0-9-]+\.)+push\.apple\.com\//i.test(device.endpoint)?'pushApple':'pushWeb';
    await pushFailure(env.DB,area,cause,result.http||0).catch(()=>{});
  }
  return result.status;
}
export async function retryChatPush(env,origin,now=Date.now(),send=fetch){
  const queue=webQueue(env.DB),claimed=[];
  // A crash during a claimed provider call is ambiguous. Keep that claim until
  // expiry; only a new explicit rejection can make it eligible again.
  await env.DB.prepare(`DELETE FROM settings WHERE id LIKE 'web-push-retry/%' AND
    CASE WHEN json_valid(substr(id,?)) THEN json_extract(substr(id,?),'$.until')<=? ELSE 1 END`)
    .bind(retryJsonOffset,retryJsonOffset,now).run();
  const pending=await list(env.DB.prepare(`SELECT id FROM settings WHERE id LIKE 'web-push-retry/%'
    AND json_extract(substr(id,?),'$.running')=0 AND json_extract(substr(id,?),'$.retryAt')<=?
    ORDER BY json_extract(substr(id,?),'$.retryAt') LIMIT 10`).bind(retryJsonOffset,retryJsonOffset,now,retryJsonOffset));
  for(const row of pending){
    const key=row.id.slice(retryPrefix.length,retryPrefix.length+64),entry=JSON.parse(row.id.slice(retryJsonOffset-1));
    entry.running=true;const id=retryRecord(key,entry);
    if(changes(await env.DB.prepare('UPDATE settings SET id=? WHERE id=?').bind(id,row.id).run()))claimed.push([key,entry,id]);
  }
  // Re-read the requested message before each device, including after any I/O
  // for another device; never scan unread history or retain access snapshots.
  for(const [key,entry,claimedRow] of claimed){
    try{
      let device;
      if(entry.event){
        const targets=await list(env.DB.prepare(`SELECT * FROM ${pushTargets(env)} WHERE member_id=?`).bind(entry.member));
        for(const row of targets)if(row.transport!=='android'&&await webIdentity(row,noticeIdentity(entry.event))===key){device=row;break;}
        if(!device&&entry.fallback){
          for(const row of targets.filter(row=>row.transport==='android'&&row.web_endpoint)){
            if(await sha256(JSON.stringify([row.device_id,row.native_token]))!==entry.fallback)continue;
            const web=await env.DB.prepare('SELECT * FROM mention_push_devices WHERE endpoint=? AND member_id=?').bind(row.web_endpoint,row.member_id).first();
            if(web&&await webIdentity(web,noticeIdentity(entry.event))===key){device=web;break;}
          }
        }
        if(!device||!pushConfig(env).enabled||!await freshNotice(env,device,entry.event,now)){await clearWebRetry(env.DB,claimedRow);continue;}
        await finishWebChat(env,origin,queue,key,entry,device,entry.event,send,now,claimedRow);continue;
      }
      const current=await mentionDevices(env,entry.seq);
      for(const row of current)if(row.transport!=='android'&&await webIdentity(row,entry.seq)===key){device=row;break;}
      if(!device&&entry.fallback){
        for(const row of current.filter(row=>row.transport==='android'&&row.web_endpoint)){
          if(await sha256(JSON.stringify([row.device_id,row.native_token]))!==entry.fallback)continue;
          const web=await mentionDevices(env,entry.seq,'mention_push_devices');
          for(const candidate of web)if(candidate.endpoint===row.web_endpoint&&candidate.member_id===row.member_id&&await webIdentity(candidate,entry.seq)===key){device=candidate;break;}
        }
      }
      if(!device||!pushConfig(env).enabled){await clearWebRetry(env.DB,claimedRow);continue;}
      const currentTime=Math.max(now,Date.now());
      if(entry.until-currentTime<1000){await clearWebRetry(env.DB,claimedRow);continue;}
      await finishWebChat(env,origin,queue,key,entry,device,mentionEvent(device,entry.seq),send,currentTime,claimedRow);
    }catch{await clearWebRetry(env.DB,claimedRow);}
  }
}

const applicationPath='/#settings/team/applications';
async function ownerNotice(env,origin,message,send=fetch){
  const email=env.TEAM_OWNER_EMAIL?.trim().toLowerCase();
  if(!email||!deliveryEnabled(env))return;
  const devices=await list(env.DB.prepare(`SELECT d.* FROM ${pushTargets(env)} d
    JOIN staff_registration r ON r.member_id=d.member_id
    JOIN settings s ON s.id='owner/'||r.member_id
    WHERE r.approval_status='approved' AND lower(trim(r.email))=?`).bind(email));
  const event={...message,deliveryId:crypto.randomUUID()};
  await deliverToDevices(env,origin,devices,()=>event,send);
}

export function deliverApplicationNotice(env,origin,send=fetch){
  return ownerNotice(env,origin,{kind:'application',path:applicationPath},send);
}
export async function deliverPokerInvite(env,origin,viewer,table,send=fetch){
  if(!deliveryEnabled(env))return false;
  const devices=await list(env.DB.prepare(`SELECT d.* FROM ${pushTargets(env)} d
    JOIN members p ON p.id=d.member_id JOIN staff_registration r ON r.member_id=p.id
    WHERE d.member_id<>? AND p.role NOT IN ('assistant','removed') AND p.home_format IN ('brew','fest')
    AND r.approval_status='approved'`).bind(viewer.id));
  return deliverToDevices(env,origin,devices,()=>({kind:'poker-invite',path:'/#poker?table='+table,table}),send);
}
export async function deliverNoteNotice(env,origin,devices,id,send=fetch){
  if(!devices.length)return true;
  if(!deliveryEnabled(env))return false;
  const dueAt=await env.DB.prepare('SELECT due_at FROM personal_notes WHERE id=? AND done=0').bind(id).first('due_at');
  if(dueAt===null)return true;
  const remaining=[];
  for(const device of devices){
    const key=await sha256(JSON.stringify([id,dueAt,device.member_id,device.transport||'web',device.device_id||device.endpoint,device.native_token||device.p256dh,device.auth]));
    device.delivery_marker='note-push/'+dueAt+'/'+key;
    if(!await env.DB.prepare('SELECT 1 FROM settings WHERE id=?').bind(device.delivery_marker).first())remaining.push(device);
  }
  return deliverToDevices(env,origin,remaining,()=>({kind:'personal-note',path:'/#notebook',id,dueAt}),send);
}
export async function dispatchTaskAssignments(env,origin,now=Date.now(),send=fetch){
  const db=env.DB,lease=now+5*60000;
  await db.prepare("DELETE FROM settings WHERE id LIKE 'chat-notice/%' AND CAST(substr(id,-13) AS INTEGER)<?").bind(now-86400000).run();
  await db.prepare("DELETE FROM settings WHERE id LIKE 'task-push/%' AND CAST(substr(id,11,13) AS INTEGER)<?").bind(now-86400000).run();
  const pending=await list(db.prepare('SELECT id,person_id,assignment_notice_at FROM tasks WHERE assignment_notice_at<=? ORDER BY assignment_notice_at LIMIT 30').bind(now));
  for(const task of pending){
    const claimed=await db.prepare('UPDATE tasks SET assignment_notice_at=? WHERE id=? AND person_id=? AND assignment_notice_at<=?')
      .bind(lease,task.id,task.person_id,now).run();
    if(!claimed.meta.changes)continue;
    const devices=await list(db.prepare(`SELECT d.*,t.branch,t.start_date FROM tasks t JOIN members p ON p.id=t.person_id
      JOIN ${pushTargets(env)} d ON d.member_id=p.id WHERE t.id=? AND t.assignment_notice_at=?
      AND t.person_id=? AND t.workspace='brew' AND p.active_format=t.workspace AND ${brewMember}`)
      .bind(task.id,lease,task.person_id));
    const remaining=[];
    for(const device of devices){
      const key=await sha256(JSON.stringify([task.id,task.person_id,device.transport||'web',device.device_id||device.endpoint,device.native_token||device.p256dh,device.auth]));
      const previous='task-push/'+task.assignment_notice_at+'/'+key;
      device.delivery_marker='task-push/'+lease+'/'+key;
      if(await db.prepare('SELECT 1 FROM settings WHERE id=?').bind(previous).first()){
        await db.prepare('UPDATE OR IGNORE settings SET id=? WHERE id=?').bind(device.delivery_marker,previous).run();
      }else remaining.push(device);
    }
    const delivered=!remaining.length||deliveryEnabled(env)&&await deliverToDevices(env,origin,remaining,d=>({
      kind:'task-assigned',path:'/#tasks/'+encodeURIComponent(task.id)+'?'+new URLSearchParams({day:d.start_date,...(d.branch&&{branch:d.branch})})
    }),send);
    if(delivered)await db.prepare('UPDATE tasks SET assignment_notice_at=NULL WHERE id=? AND person_id=? AND assignment_notice_at=?')
      .bind(task.id,task.person_id,lease).run();
  }
}
export async function deliverTaskComment(env,origin,seq,send=fetch){
  if(!deliveryEnabled(env))return;
  const db=env.DB;
  const task=await db.prepare(`SELECT t.*,c.author AS comment_author FROM tasks t JOIN task_comments c ON c.task_id=t.id
    WHERE c.seq=? AND t.workspace='brew'`).bind(seq).first();
  if(!task)return;
  const [devices,roles]=await Promise.all([
    list(db.prepare(`SELECT d.*,p.id AS recipient,p.role,EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) AS is_owner
      FROM ${pushTargets(env)} d JOIN members p ON p.id=d.member_id
      WHERE p.id<>? AND p.active_format=? AND ${brewMember}
      AND (p.id=? OR EXISTS(SELECT 1 FROM task_comments older WHERE older.task_id=? AND older.author=p.id AND older.seq<?))`)
      .bind(task.comment_author,task.workspace,task.person_id,task.id,seq)),
    roleCatalog(db)
  ]);
  const targets=devices.filter(d=>{
    const viewer={id:d.recipient,role:d.role,is_owner:Boolean(d.is_owner),profile:roles[d.role]};
    return canParticipate(viewer)&&inScope(task,viewer);
  });
  const today=cafeDay(),day=onDay(task,today)?today:task.start_date;
  const path='/#tasks/'+encodeURIComponent(task.id)+'?'+new URLSearchParams({day,...task.branch&&{branch:task.branch}});
  await deliverToDevices(env,origin,targets,()=>({kind:'task-comment',path,seq}),send);
}
async function sendToDevice(env,origin,d,message,send,retry,chatRetry){
  const vapid={subject:origin+'/',publicKey:env.OKTA_PUSH_PUBLIC_KEY,privateKey:env.OKTA_PUSH_PRIVATE_KEY};
  const subscription={endpoint:d.endpoint,keys:{p256dh:d.p256dh,auth:d.auth}};
  let payload;
  try{
    deviceInfo(subscription);
    // An opaque RFC 8030 topic collapses a retried delivery while still allowing
    // separate offline messages to arrive. It contains no account or message ID.
    const topic=chatRetry?.topic||crypto.randomUUID().replaceAll('-','');
    const {deliveryId,preview,...wire}=message;
    const binding=message.preview?await previewBinding(env,d,message):undefined;if(binding)wire.previewBinding=binding;
    payload=await buildPushPayload({data:wire,options:{ttl:chatRetry?.ttl||(['test','poker-invite'].includes(message.kind)?60:86400),urgency:'high',topic}},subscription,vapid);
  }catch{return chatRetry?{status:'configuration'}:'configuration';}
  let http=0;
  const outcome=status=>chatRetry?{status,http}:status;
  // Invites keep synchronous failure/manual retry semantics, never a durable queue.
  let rejected=false;
  for(let attempt=0;attempt<(retry?2:1);attempt++){
    let response;
    if(chatRetry?.until){
      const ttl=Math.floor((chatRetry.until-Math.max(chatRetry.now,Date.now()))/1000);
      if(ttl<1)return outcome('elapsed');
      // Payload preparation may have consumed the remaining lifetime. TTL is
      // an independent provider header; never round it up beyond the deadline.
      payload={...payload,headers:{...payload.headers,ttl:String(ttl)}};
    }
    // Workers support manual redirects. Never forward VAPID credentials or the encrypted message.
    try{response=await send(d.endpoint,{...payload,redirect:'manual',signal:AbortSignal.timeout(6000)});}
    catch{rejected=false;if(chatRetry)return outcome('unavailable');continue;}
    http=response.status;
    await response.body?.cancel().catch(()=>{});
    if(response.ok)return outcome('accepted');
    if(response.status>=300&&response.status<400)return outcome('refused');
    if(response.status===410||response.status===404){
      await env.DB.prepare('DELETE FROM mention_push_devices WHERE endpoint=? AND member_id=? AND p256dh=? AND auth=?').bind(d.endpoint,d.member_id,d.p256dh,d.auth).run();
      return outcome('expired');
    }
    if(response.status===401||response.status===403)return outcome('credentials');
    if(chatRetry&&!chatRetry.shortLived&&(response.status===408&&['message','mention'].includes(message.kind)||response.status===429||response.status>=500))return {status:'deferred',http,retryAt:providerRetryAt(response)};
    if(response.status===429||response.headers.has('Retry-After'))return outcome(chatRetry?.shortLived?'refused':'unavailable');
    if(response.status<500)return outcome('refused');
    rejected=true;
  }
  return outcome(chatRetry?.shortLived&&rejected?'refused':'unavailable');
}

// A retry may fall back only when every native attempt was explicitly rejected.
// Compare the binding captured before the first provider call, then recheck access.
export async function fallbackAndroidChat(env,origin,device,event,binding,send=fetch,receipt=null,until=null){
  if(!pushConfig(env).enabled||!binding||await androidFallbackBinding(env.DB,device)!==binding)return;
  if(!await env.DB.prepare('SELECT 1 FROM connected_android_push_devices WHERE id=? AND token=? AND member_id=? AND web_endpoint=?')
    .bind(device.device_id,device.native_token,device.member_id,device.web_endpoint).first())return;
  const chat=['message','mention'].includes(event.kind);
  if(!chat){
    if(!await freshNotice(env,device,event))return;
    if(receipt&&!await env.DB.prepare('SELECT 1 FROM android_push_receipts WHERE id=? AND device_id=? AND presented_at IS NULL AND expires_at>?')
      .bind(receipt,device.device_id,Date.now()).first())return;
    const web=await env.DB.prepare('SELECT * FROM mention_push_devices WHERE endpoint=? AND member_id=?').bind(device.web_endpoint,device.member_id).first();
    if(web)return event.kind==='poker-invite'?(await sendToDevice(env,origin,web,event,send,true,{shortLived:true})).status:deliverWebChat(env,origin,web,event,send,device,until);
    return;
  }
  const current=await unreadChatNotice(env.DB,device.member_id,chatRoom(event.path),event.seq);
  if(!current)return;
  const fallback=await env.DB.prepare('SELECT * FROM mention_push_devices WHERE endpoint=? AND member_id=?')
    .bind(device.web_endpoint,device.member_id).first();
  if(!fallback)return;
  if(receipt&&!await env.DB.prepare('SELECT 1 FROM android_push_receipts WHERE id=? AND device_id=? AND presented_at IS NULL AND expires_at>?')
    .bind(receipt,device.device_id,Date.now()).first())return;
  const fresh={kind:current.kind,seq:event.seq,path:event.path,...event.category&&{category:event.category}};
  if(current.show_preview)fresh.preview=messagePreview(current.sender,event.category==='direct'?null:current.room_title,current.excerpt);
  return deliverWebChat(env,origin,{...fallback,brew_notice:current.brew_notice},fresh,send,device,until);
}
function chatRoom(path){try{return decodeURIComponent(/^\/#topics\/([^/?#]+)\?/.exec(path)?.[1]||'');}catch{return '';}}

async function deliverToDevices(env,origin,devices,message,send){
  // Keep at most five provider requests open; one slow handset must not hold
  // back a whole batch. Expired devices are removed individually.
  let next=0;
  const failures={};let invite=false,inviteSafe=false;
  // Partial acceptance or a lost response must not invite a second manual broadcast.
  async function deliver(){
    while(next<devices.length){
      const d=devices[next++];
      let result;
      try{
        const event=message(d);invite ||= event.kind==='poker-invite';
        if(['message','mention'].includes(event.kind)){
          const current=await unreadChatNotice(env.DB,d.member_id,d.topic_id,event.seq);
          if(!current)continue;
          // The queued batch may have awaited a different handset. Do not retain
          // its old account/subscription attachment through that wait.
          const bound=d.transport==='android'?
            await env.DB.prepare('SELECT 1 FROM connected_android_push_devices WHERE id=? AND token=? AND member_id=?').bind(d.device_id,d.native_token,d.member_id).first():
            await env.DB.prepare(`SELECT 1 FROM ${pushTargets(env)} WHERE endpoint=? AND member_id=? AND p256dh=? AND auth=?`).bind(d.endpoint,d.member_id,d.p256dh,d.auth).first();
          if(!bound)continue;
          d.brew_notice=current.brew_notice;
          event.kind=current.kind;
          if(current.show_preview)event.preview=messagePreview(current.sender,d.category==='direct'?null:current.room_title,current.excerpt);
          else delete event.preview;
        }
        if(d.transport==='android'){
          ({status:result}=await sendAndroidNotice(env,d,event,send,origin));
        }else result=event.kind==='poker-invite'?(await sendToDevice(env,origin,d,event,send,true,{shortLived:true})).status:await deliverWebChat(env,origin,d,event,send);
      }catch{result='storage';}
      if(invite&&['accepted','unavailable'].includes(result))inviteSafe=true;
      if(['accepted','deferred','unavailable'].includes(result)&&d.delivery_marker)await env.DB.prepare('INSERT OR IGNORE INTO settings(id) VALUES(?)').bind(d.delivery_marker).run();
      if(!['accepted','deferred','unavailable','expired'].includes(result))failures[result]=(failures[result]||0)+1;
    }
  }
  await Promise.all(Array.from({length:Math.min(5,devices.length)},deliver));
  if(Object.keys(failures).length)console.warn('Push delivery failures',failures);
  return inviteSafe||!Object.keys(failures).length;
}

export async function testPushDevice(req,env,v,b,send=fetch){
  check(pushConfig(env).enabled,'Системные уведомления временно недоступны.',503);
  const {endpoint,p256dh,auth}=deviceInfo(b.subscription);
  const device=await env.DB.prepare('SELECT * FROM mention_push_devices WHERE member_id=? AND endpoint=? AND p256dh=? AND auth=?').bind(v.id,endpoint,p256dh,auth).first();
  check(device,'Включите уведомления на этом устройстве.',409);
  const id=b.id;
  check(id===undefined||typeof id==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(id),'Откройте настройки уведомлений заново.');
  await checkAuthRate(req,env.DB,'push-test',v.id);
  const result=await sendToDevice(env,new URL(req.url).origin,device,{kind:'test',path:'/#topics',...(id&&{id})},send,false);
  check(result!=='expired','Подписка устройства истекла. Выключите и снова включите уведомления.',410);
  check(!['credentials','configuration'].includes(result),'Не удалось подтвердить ключи уведомлений. Обратитесь к администратору.',503);
  check(result==='accepted','Служба уведомлений не приняла проверку. Попробуйте позже.',503);
  return {accepted:true};
}

async function queueDelivery(promise,ctx){
  const delivery=promise.catch(()=>console.warn('Push delivery could not start'));
  if(ctx?.waitUntil)ctx.waitUntil(delivery);else await delivery;
}
export function queueChatPush(env,origin,seq,ctx,recipients=null){
  return queueDelivery(deliverMentions(env,origin,seq,fetch,recipients),ctx);
}
export function queueTaskCommentPush(env,origin,seq,ctx){
  return queueDelivery(deliverTaskComment(env,origin,seq),ctx);
}
export function queueApplicationPush(env,origin,ctx){
  return queueDelivery(deliverApplicationNotice(env,origin),ctx);
}
