import {resetPokerPeriod} from '../poker-period.js';
import {dispatchNoteReminders} from './personal-notes.js';
import {dispatchTaskAssignments,retryChatPush} from './push.js';
import {ApiError,check,requestBodyIsEmpty,str} from './common.js';
import {accessibleTopic,chatMember,chatRoomAccess,recipientStatement} from './conversations.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {commonChatId} from '../topics.js';
import {mayPostSql,assertChatCanPost} from './chat-moderation.js';
import {participationSql} from './role-profiles.js';
import {queueChatPush} from './push.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {pruneAndroidPush} from './android-push.js';

const day=86400000, pendingLimit=100, batchSize=24;
const idFor=value=>{
  check(typeof value==='string'&&/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value),'Неверный номер отложенного сообщения.');
  return value;
};
const eligible=id=>`EXISTS(SELECT 1 FROM members p WHERE p.id=${id} AND ${chatMember})`;
const messageToken=id=>'scheduled:'+id;
// Direct messages keep their original, unencoded body. For other rooms the
// envelope fixes the destination at creation without changing the table or
// relying on the author's current city when the timer runs.
const regional="t.kind IN ('topic','department')";
const broadcast=`t.id NOT IN ('${announcementRoom}','${newsDesk}','${commonChatId}') AND t.official=0`;
const writable=region=>`${chatRoomAccess} AND ${broadcast} AND ${participationSql('p.id')}
  AND ${mayPostSql('p.id',region)}
  AND (CASE WHEN ${regional} THEN ${region} IN ('kmv','domodedovo') AND t.region IN ('both',${region})
    ELSE ${region}='global' END)
  AND (t.kind<>'direct' OR (t.workspace='brew' AND ${eligible('t.peer_a')} AND ${eligible('t.peer_b')}))`;
async function destination(db,viewer,topicId){
  const topic=await accessibleTopic(db,topicId,viewer);
  check(viewer.staff_access&&!topic.official&&![announcementRoom,newsDesk,commonChatId].includes(topic.id),
    'Для этого канала отложенная отправка недоступна.',403);
  const scope=topic.kind==='topic'?viewer.region:'global';
  return {topic,scope};
}
const queueRegion="CASE WHEN t.kind='direct' THEN 'global' WHEN json_valid(q.body) THEN json_extract(q.body,'$.region') END";
const queueText="CASE WHEN t.kind='direct' THEN q.body WHEN json_valid(q.body) THEN json_extract(q.body,'$.text') END";
export async function scheduledList(db,viewer,topicId){
  const {topic,scope}=await destination(db,viewer,topicId);
  const rows=await db.prepare(`SELECT q.id,q.topic_id,${queueText} AS body,q.due_at FROM scheduled_direct_messages q JOIN topics t ON t.id=q.topic_id
    WHERE q.author=? AND q.topic_id=? AND q.cancelled_at=0 AND ${queueRegion}=?
    ORDER BY q.due_at,q.created_at,q.rowid LIMIT ?`)
    .bind(viewer.id,topic.id,scope,pendingLimit).all();
  return {items:rows.results};
}
export async function scheduleDirect(db,viewer,input,now=Date.now()){
  const id=idFor(input.id),body=str(input.body,4000),due=input.due_at;
  const {topic,scope}=await destination(db,viewer,input.topic_id);
  check(!body.startsWith('[[sticker:'),'Можно запланировать только текст.');
  const stored=topic.kind==='direct'?body:JSON.stringify({region:scope,text:body});
  const previous=()=>db.prepare('SELECT topic_id,author,body,due_at,cancelled_at FROM scheduled_direct_messages WHERE id=?').bind(id).first();
  const sent=()=>db.prepare('SELECT topic_id,author,body,region FROM messages WHERE token=?').bind(messageToken(id)).first();
  const confirm=(row,delivered=false)=>{
    if(row.cancelled_at&&row.author===viewer.id&&row.topic_id===topic.id)
      throw new ApiError(409,'Предыдущая отправка отменена. Чтобы запланировать заново, нажмите кнопку ещё раз.','schedule_cancelled');
    check(row.author===viewer.id&&row.topic_id===topic.id&&!row.cancelled_at&&(delivered?row.body===body&&row.region===scope:row.body===stored&&row.due_at===due),'Сообщение с этим номером уже было изменено или отменено.',409);
    return {id,...delivered&&{sent:true}};
  };
  let row=await previous();if(row)return confirm(row);
  let delivered=await sent();if(delivered)return confirm(delivered,true);
  check(Number.isSafeInteger(due)&&due>now&&due<=now+365*day,'Выберите будущее время в пределах года.');
  await assertChatCanPost(db,viewer.id,topic,scope);
  const insert=await db.prepare(`INSERT OR IGNORE INTO scheduled_direct_messages(id,topic_id,author,body,due_at,created_at)
    SELECT ?,t.id,p.id,?,?,? FROM topics t JOIN members p ON p.id=? CROSS JOIN (SELECT ? AS region) dest
    WHERE t.id=? AND ${writable('dest.region')}
    AND NOT EXISTS(SELECT 1 FROM messages WHERE token IN (?,?))
    AND (SELECT COUNT(*) FROM scheduled_direct_messages WHERE author=p.id AND cancelled_at=0)<?`)
    .bind(id,stored,due,now,viewer.id,scope,topic.id,messageToken(id),id,pendingLimit).run();
  if(insert.meta.changes)return {id};
  row=await previous();if(row)return confirm(row);
  delivered=await sent();if(delivered)return confirm(delivered,true);
  check(!await db.prepare("SELECT 1 FROM messages WHERE token=? AND author=?").bind(id,viewer.id).first(),
    'Сообщение уже отправлено. Проверьте переписку.',409);
  check(false,'Не удалось запланировать сообщение. Проверьте доступ к переписке и число отложенных сообщений (до 100).',409);
}
export async function cancelDirect(db,viewer,input,now=Date.now()){
  const id=idFor(input.id),{topic,scope}=await destination(db,viewer,input.topic_id);
  // Keep the cancelled identifier briefly so a delayed retry cannot revive the text.
  const [,pending,published]=await db.batch([
    db.prepare("UPDATE scheduled_direct_messages SET cancelled_at=?,due_at=max(due_at,?),body='' WHERE id=? AND topic_id=? AND author=? AND cancelled_at=0 AND (CASE WHEN ?='direct' THEN 'global' WHEN json_valid(body) THEN json_extract(body,'$.region') END)=?")
      .bind(now,now+day,id,topic.id,viewer.id,topic.kind,scope),
    db.prepare('SELECT 1 FROM scheduled_direct_messages WHERE id=? AND topic_id=? AND author=? AND cancelled_at=0')
      .bind(id,topic.id,viewer.id),
    db.prepare('SELECT 1 FROM messages WHERE token=? AND topic_id=? AND author=?').bind(messageToken(id),topic.id,viewer.id)
  ]);
  check(!pending.results.length,'Отмените отправку в городе, где выбрали время.',409);
  check(!published.results.length,'Сообщение уже отправлено.',409);return {ok:true};
}
export async function dispatchScheduled(env,origin,ctx,now=Date.now()){
  const db=env.DB;
  const due=await db.prepare('SELECT q.id,t.kind FROM scheduled_direct_messages q JOIN topics t ON t.id=q.topic_id WHERE q.cancelled_at=0 AND q.due_at<=? ORDER BY q.due_at,q.created_at,q.rowid LIMIT ?').bind(now,batchSize).all();
  if(!due.results.length)return 0;
  const statements=[];
  for(const {id,kind} of due.results){
    const token=messageToken(id);
    statements.push(db.prepare(`INSERT OR IGNORE INTO messages(token,topic_id,author,body,created_at,region)
      SELECT ?,t.id,q.author,${queueText},?,${queueRegion} FROM scheduled_direct_messages q JOIN topics t ON t.id=q.topic_id
      JOIN members p ON p.id=q.author WHERE q.id=? AND q.due_at<=? AND q.cancelled_at=0 AND t.kind=?
      AND ${writable(queueRegion)}`).bind(token,now,id,now,kind),
      recipientStatement(db,token,kind),
      db.prepare('DELETE FROM scheduled_direct_messages WHERE id=? AND due_at<=?').bind(id,now));
  }
  const result=await db.batch(statements);
  const published=due.results.filter((_,i)=>result[i*3].meta.changes===1).map(r=>messageToken(r.id));
  if(published.length){
    const rows=await db.prepare('SELECT seq FROM messages WHERE token IN(SELECT value FROM json_each(?))').bind(JSON.stringify(published)).all();
    await Promise.all(rows.results.map(({seq})=>queueChatPush(env,origin,seq,ctx)));
  }
  return due.results.length;
}

async function drainDue(env,origin,ctx,now){
  // Catch up after downtime in bounded batches while leaving room for other work.
  for(let pass=0;pass<Math.ceil(pendingLimit/batchSize);pass++){
    if(await dispatchScheduled(env,origin,ctx,now)<batchSize)break;
  }
}

// A single idle check covers simultaneous requests in the same isolate.
const lastChecks=new WeakMap();
async function checkOnce(env,origin,ctx){
  const db=env.DB,now=Date.now();
  if(now<(lastChecks.get(db)||0))return;
  // Never retain I/O promises across Worker requests. A due insert is idempotent.
  // A visible chat checked at :59 must not suppress the timer for the next minute.
  const until=Math.min(now+15000,now-now%60000+60000);
  lastChecks.set(db,until);
  try{await drainDue(env,origin,ctx,now);}catch(error){
    if(lastChecks.get(db)===until)lastChecks.delete(db);
    throw error;
  }
}
export async function catchUpScheduled(env,origin,ctx){
  try{await checkOnce(env,origin,ctx);}catch{console.warn('Scheduled message check failed');}
}
const cleanups=new WeakMap();
export async function runMaintenance(env,origin,ctx,nativeTimer=false){
  if(nativeTimer)await drainDue(env,origin,ctx,Date.now());
  else await checkOnce(env,origin,ctx);
  if(Date.now()<(cleanups.get(env.DB)||0))return;
  cleanups.set(env.DB,Date.now()+60000);
  // Expired cancellations must not consume delivery slots.
  const purge=env.DB.prepare('DELETE FROM scheduled_direct_messages WHERE id IN (SELECT id FROM scheduled_direct_messages WHERE cancelled_at<>0 AND due_at<=? LIMIT 200)').bind(Date.now());
  try{await Promise.all([purge.run(),sweepVoiceObjects(env),dispatchNoteReminders(env,origin),dispatchTaskAssignments(env,origin),resetPokerPeriod(env.DB),pruneAndroidPush(env,Date.now(),fetch,origin),retryChatPush(env,origin)]);}catch(error){cleanups.delete(env.DB);throw error;}
}
// A dated, non-personal marker lets the operator verify that the host actually fires
// scheduled events. Requests from open clients and fallback HTTP jobs cannot set it.
const observedDays=new WeakMap();
export async function runNativeClock(env,origin,ctx){
  await runMaintenance(env,origin,ctx,true);
  const db=env.DB,day=new Date().toISOString().slice(0,10);
  if(observedDays.get(db)===day)return;
  const key='clock/direct/'+day;
  if(!await db.prepare('SELECT id FROM settings WHERE id=?').bind(key).first()){
    await db.batch([
      db.prepare("DELETE FROM settings WHERE id GLOB 'clock/direct/*' AND id<>?").bind(key),
      db.prepare('INSERT OR IGNORE INTO settings(id) VALUES(?)').bind(key)
    ]);
  }
  observedDays.set(db,day);
}
export async function scheduledTick(req,env,ctx){
  if(req.method!=='POST')return new Response(null,{status:405,headers:{Allow:'POST'}});
  const url=new URL(req.url),origin=req.headers.get('Origin');
  if(url.search||origin&&origin!==url.origin||req.headers.get('Sec-Fetch-Site')==='cross-site')
    return new Response(null,{status:400});
  if(!await requestBodyIsEmpty(req))return new Response(null,{status:400});
  // The trigger accepts no recipient, text or time and returns no queue information.
  try{await runMaintenance(env,url.origin,ctx);}catch{return new Response(null,{status:503,headers:{'Cache-Control':'no-store'}});}
  return new Response(null,{status:204,headers:{'Cache-Control':'no-store'}});
}
