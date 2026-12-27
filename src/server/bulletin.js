import {moveReadingState} from './chat-unread.js';
import {formatActor,formatActorArgs} from './format-rights.js';
import {check,list} from './common.js';
import {accessibleTopic,commonChatRoom,effectiveRegion,chatRoomAccess} from './conversations.js';
import {announcementRoom} from '../broadcast.js';
import {cityMessage,roomMessageView} from './news-access.js';
import {blockedBulletinWrite} from './security-alerts.js';
import {canDo,canParticipate} from '../roles.js';

export function newsStatement(db,workspace,before,limit=16){
  const cursor=before===null||before===undefined?Number.MAX_SAFE_INTEGER:Number(before);
  check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница новостей.');
  return db.prepare(`SELECT m.seq,m.body,f.name AS file_name,m.created_at,m.material_id,c.title AS material_title,p.name,
    t.id AS topic_id,t.title AS topic_title,${effectiveRegion} AS region
    FROM messages m JOIN topics t ON t.id=m.topic_id JOIN members p ON p.id=m.author
    LEFT JOIN chat_files f ON f.message_seq=m.seq LEFT JOIN materials c ON c.id=m.material_id AND c.workspace=t.workspace
    WHERE t.workspace=? AND t.id=? AND t.kind='topic' AND m.lead_broadcast=1 AND m.seq<? ORDER BY m.seq DESC LIMIT ?`)
    .bind(workspace,announcementRoom,cursor,limit+1);
}
export function newsResult(rows,limit){
  return {items:rows.slice(0,limit),cursor:rows.length>limit?rows[limit-1].seq:null};
}
export async function newsPage(db,workspace,before,limit=16){
  return newsResult(await list(newsStatement(db,workspace,before,limit)),limit);
}
export function pinnedTopicsStatement(db,v){
  return db.prepare(`SELECT t.id,t.title,t.description,t.area,t.emoji,t.official,t.region,t.pinned FROM topics t JOIN members p ON p.id=?
    WHERE t.kind IN ('topic','department') AND NOT ${commonChatRoom}
    AND t.pinned=1 AND ${chatRoomAccess} ORDER BY t.created_at DESC,t.rowid`).bind(v.id);
}
const pinRegion=(topic,region)=>topic.region==='both'?region:'global';
export function threadPinStatement(db,topic,region){
  const view=roomMessageView(topic);
  return db.prepare(`SELECT m.seq,m.body,(SELECT f.name FROM chat_files f WHERE f.message_seq=m.seq) AS file_name,m.material_id,c.title AS material_title FROM chat_pins pin JOIN messages m ON m.seq=pin.message_seq AND m.topic_id=?${view.filter}
    LEFT JOIN materials c ON c.id=m.material_id WHERE pin.topic_id=? AND pin.region=? AND ${cityMessage()}`).bind(view.id,topic.id,pinRegion(topic,region),topic.region,region);
}
// The workspace of a shared room may differ from the actor's current format.
// Recheck the visible snapshot and authorization in the write itself.
export async function updateTopicPlacement(db,v,topic,{region=topic.region,pinned=topic.pinned}){
  const moving=region!==topic.region;
  const results=await db.batch([
    db.prepare(`UPDATE topics AS t SET region=?,pinned=?
      WHERE t.id=? AND t.workspace=? AND t.region=? AND t.pinned=? AND t.kind IN ('topic','department')
      AND t.department_access IS ? AND ${formatActor}
      ${moving?"AND t.kind='topic' AND t.department_access IS NULL AND t.region IN ('kmv','domodedovo')":''}
      AND EXISTS(SELECT 1 FROM members p WHERE p.id=? AND ${chatRoomAccess})`)
      .bind(region,pinned,topic.id,topic.workspace,topic.region,topic.pinned,topic.department_access,...formatActorArgs(v),v.id),
    ...(moving?moveReadingState(db,topic,region):[]),
    db.prepare("SELECT region,pinned FROM topics WHERE id=? AND workspace=?").bind(topic.id,topic.workspace)
  ]);
  const saved=results.at(-1).results[0];
  check(results[0].meta.changes===1&&(!moving||results.at(-2).meta.changes===1)&&saved?.region===region&&saved.pinned===pinned,
    'Тема или права изменились. Обновите список тем.',409);
}
export async function setChatMark(db,v,action,b){
  if(action==='message/news')throw blockedBulletinWrite('Новость можно отправить в теме руководства «Новости и обновления».');
  const topic=await accessibleTopic(db,b.topic_id,v);
  check(topic.id!=='formats-common','Архив доступен только для чтения.',403);
  check(typeof b.enabled==='boolean','Выберите действие.');
  if(action==='topic/pin'){
    check(topic.kind==='topic'&&(v.active_format==='brew'||!topic.department_access)&&canDo(v,'topics.pin'),'Нет права закреплять общие темы.',403);
    await updateTopicPlacement(db,v,topic,{pinned:Number(b.enabled)});
    return {};
  }
  check(topic.kind==='direct'?canParticipate(v):canDo(v,'messages.pin'),'Нет права закреплять сообщения.',403);
  check(Number.isSafeInteger(b.seq)&&b.seq>0,'Выберите сообщение.');
  const view=roomMessageView(topic);
  const visible=`SELECT m.seq FROM messages m WHERE m.seq=? AND m.topic_id=?${view.filter} AND ${cityMessage()}`;
  const args=[b.seq,view.id,topic.region,v.region];
  check(await db.prepare(visible).bind(...args).first(),'Сообщение не найдено в этом чате.',404);
  if(b.enabled){
    await db.prepare('INSERT INTO chat_pins(topic_id,region,message_seq) SELECT ?,?,seq FROM ('+visible+') WHERE 1 ON CONFLICT(topic_id,region) DO UPDATE SET message_seq=excluded.message_seq')
      .bind(topic.id,pinRegion(topic,v.region),...args).run();
  }else{
    await db.prepare('DELETE FROM chat_pins WHERE topic_id=? AND region=? AND message_seq=?').bind(topic.id,pinRegion(topic,v.region),b.seq).run();
  }
  return {};
}
