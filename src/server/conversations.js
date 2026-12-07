import {notificationAllowed} from './chat-preferences.js';
import {check,sha256,str} from './common.js';
import {newsDesk,announcementRoom} from '../broadcast.js';
import {blockedBulletinWrite} from './security-alerts.js';
import {defaultRoles,isLeader,leadRoles} from '../roles.js';
import {sweepVoiceObjects} from './voice-cleanup.js';

// All uses of these predicates join topics as t and the prospective reader as p.
export const brewMember="EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=p.id AND sr.approval_status='approved') AND p.home_format IS NOT NULL AND p.role<>'assistant' AND (p.role<>'member' OR p.role_confirmed=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND (p.home_format='brew' OR p.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))";
const leads=leadRoles.map(role=>"'"+role+"'").join(',');
const leading=`(COALESCE((SELECT rp.lead FROM role_profiles rp WHERE rp.id=p.role),p.role IN (${leads}))=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))`;
const rolesIn=area=>Object.values(defaultRoles).filter(r=>r.area===area).map(r=>"'"+r.id+"'").join(',');
const memberArea=`COALESCE((SELECT area FROM role_profiles WHERE id=p.role), CASE
  WHEN p.role IN (${rolesIn('kitchen')}) THEN 'kitchen' WHEN p.role IN (${rolesIn('bar')}) THEN 'bar'
  WHEN p.role='utility' THEN 'service' ELSE 'all' END)`;
export const topicAccess=`((t.kind='topic' AND t.department_access IS NULL) OR (t.department_access IN ('bar','kitchen') AND (
  ${leading} OR t.department_access=${memberArea}
  OR (t.department_access='kitchen' AND p.role='utility' AND ${memberArea}='service'))))`;
export const roomView="CASE WHEN t.kind='department' THEN 'topic' WHEN t.kind='private_group' THEN 'direct' ELSE t.kind END";
// Settings markers use a hex member prefix, so the primary key covers membership checks and account removal.
export const privateGroupKey=(member,topic)=>"'private-group/'||hex("+member+")||'/'||"+topic;
export const roomAccess=`((t.kind IN ('topic','department') AND ${topicAccess}) OR (t.kind='direct' AND p.id IN (t.peer_a,t.peer_b)) OR (t.kind='private_group' AND EXISTS(SELECT 1 FROM settings g WHERE g.id=${privateGroupKey('p.id','t.id')})) OR (t.kind='lead' AND ${leading}))`;
export const effectiveRegion="CASE WHEN t.kind NOT IN ('topic','department') THEN 'global' WHEN t.region='both' THEN m.region ELSE t.region END";
const peerName="(SELECT name FROM members WHERE id=CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END)";
export const roomName="CASE WHEN t.kind='direct' THEN "+peerName+" ELSE t.title END";

export async function openDirect(db,viewer,other){
  const peer=str(other,200);check(peer!==viewer.id,'Выберите коллегу.');
  const [a,b]=[viewer.id,peer].sort();
  const id='dm:'+await sha256(JSON.stringify([viewer.active_format,a,b]));
  await db.prepare(`INSERT OR IGNORE INTO topics(id,workspace,kind,region,peer_a,peer_b,title,description,area,created_at)
    SELECT ?,?,'direct','global',?,?,'Личная переписка','','all',? FROM members p WHERE p.id=? AND ${brewMember}`)
    .bind(id,viewer.active_format,a,b,Date.now(),peer).run();
  check(await db.prepare('SELECT t.id FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.kind=\'direct\' AND '+brewMember).bind(peer,id).first(),'Сотрудник недоступен в Окта-Брю.',404);
  await db.batch([
    db.prepare("INSERT OR IGNORE INTO regional_reads(topic_id,member_id,region,through_seq) VALUES(?,?,'global',0)").bind(id,viewer.id),
    db.prepare('DELETE FROM direct_room_hides WHERE topic_id=? AND member_id=?').bind(id,viewer.id)
  ]);
  return {id,kind:'direct'};
}
export async function hideDirect(db,v,b){
  const topic=await accessibleTopic(db,b.id,v);
  check(topic.kind==='direct','Выберите личную переписку.',400);
  const through=b.through_seq;
  check(Number.isSafeInteger(through)&&through>=0,'Обновите список сообщений.');
  const result=await db.prepare(`INSERT INTO direct_room_hides(topic_id,member_id,through_seq)
    SELECT t.id,p.id,? FROM topics t JOIN members p ON p.id=?
    WHERE t.id=? AND t.workspace=p.active_format AND t.kind='direct' AND p.id IN(t.peer_a,t.peer_b)
      AND ${brewMember} AND (?=0 OR EXISTS(SELECT 1 FROM messages WHERE topic_id=t.id AND seq=?))
    ON CONFLICT(topic_id,member_id) DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)`)
    .bind(through,v.id,topic.id,through,through).run();
  check(result.meta.changes,'Переписка изменилась. Откройте её заново.',409);
  return {id:topic.id};
}

const removableTopic=`FROM topics t JOIN members p ON p.id=?
  WHERE t.id=? AND t.workspace=p.active_format AND p.active_format='brew' AND ${brewMember} AND ${leading}
  AND t.kind IN ('topic','department','lead') AND t.id NOT IN ('${announcementRoom}','${newsDesk}') AND (t.kind='lead' OR t.region IN ('both',?))`;
export async function archiveNewsTopic(db,v,b){
  check(isLeader(v),'Убирать темы из списка может руководство.',403);
  check([newsDesk,announcementRoom].includes(b.id)&&typeof b.archived==='boolean','Выберите системную тему.');
  const allowed=`EXISTS(SELECT 1 FROM members p WHERE p.id=? AND p.active_format='brew' AND ${brewMember} AND ${leading})`;
  const key='archive-news-topic/'+b.id;
  await db.prepare(b.archived?'INSERT OR IGNORE INTO settings(id) SELECT ? WHERE '+allowed:'DELETE FROM settings WHERE id=? AND '+allowed).bind(key,v.id).run();
  return {id:b.id,archived:b.archived};
}
export async function removalInfo(db,v,id){
  check(isLeader(v),'Удаление темы доступно руководству.',403);
  const row=await db.prepare(`SELECT t.id,t.title,t.region,(SELECT COUNT(*) FROM messages WHERE topic_id=t.id) AS count,
    COALESCE((SELECT MAX(seq) FROM messages WHERE topic_id=t.id),0) AS through_seq ${removableTopic}`)
    .bind(v.id,str(id,100),v.region).first();
  check(row,'Тема недоступна для удаления.',404);return row;
}
export async function removeTopic(env,v,b,ctx){
  const id=str(b.id,100),db=env.DB;
  check(isLeader(v),'Удаление темы доступно руководству.',403);
  check(b.confirm===id&&Number.isSafeInteger(b.through_seq)&&b.through_seq>=0,'Подтвердите удаление темы.');
  // Keep the ID reserved so a retried creation cannot bring back a deleted topic.
  const removed="EXISTS(SELECT 1 FROM topics WHERE id=? AND workspace=? AND kind='removed')";
  const args=[id,v.active_format];
  const files='SELECT f.object_key FROM chat_files f JOIN messages m ON m.seq=f.message_seq WHERE m.topic_id=? AND '+removed;
  const [changed]=await db.batch([
    db.prepare(`UPDATE topics SET kind='removed',title='',description='',area='all',emoji=NULL,department_access=NULL,
      author=NULL,created_at=0,pinned=0 WHERE id IN (SELECT t.id ${removableTopic}
      AND COALESCE((SELECT MAX(seq) FROM messages WHERE topic_id=t.id),0)=?)`).bind(v.id,id,v.region,b.through_seq),
    db.prepare('INSERT OR IGNORE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+files+')').bind(id,...args),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+files+')').bind(id,...args),
    db.prepare("DELETE FROM board_entries WHERE kind IN ('chat-reply','chat-forward','device-file') AND branch=? AND "+removed).bind(id,...args),
    ...['chat_pins','chat_mutes','regional_reads','reads','messages'].map(table=>
      db.prepare('DELETE FROM '+table+' WHERE topic_id=? AND '+removed).bind(id,...args))
  ]);
  if(!changed.meta.changes){
    if(await db.prepare("SELECT t.id FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.workspace=p.active_format AND t.kind='removed' AND "+brewMember+' AND '+leading).bind(v.id,id).first())return {id};
    await removalInfo(db,v,id);
    check(false,'В теме появились новые сообщения. Проверьте их перед удалением.',409);
  }
  const cleanup=sweepVoiceObjects(env).catch(()=>{});
  if(ctx?.waitUntil)ctx.waitUntil(cleanup);else await cleanup;
  return {id};
}
const storedRoomId=`CASE WHEN t.id='${newsDesk}' THEN '${announcementRoom}' ELSE t.id END`;
const listedMessage=`m.topic_id=${storedRoomId} AND (t.id<>'${newsDesk}' OR m.lead_broadcast=1)`;
export async function accessibleTopic(db,id,v,withReceipt=false){
  const read=withReceipt?`,COALESCE((SELECT through_seq FROM regional_reads WHERE topic_id=${storedRoomId} AND member_id=p.id
    AND region=CASE WHEN t.kind='topic' AND t.department_access IS NULL THEN ? ELSE 'global' END),
    CASE WHEN t.kind='topic' THEN (SELECT through_seq FROM reads WHERE topic_id=t.id AND member_id=p.id) END,0) read_through,
    CASE WHEN t.kind='direct' THEN COALESCE((SELECT through_seq FROM regional_reads WHERE topic_id=t.id
      AND member_id=CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END AND region='global'),0) END peer_read_through`:'';
  const t=await db.prepare(`SELECT t.*${read} FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.workspace=? AND ${roomAccess}
    AND (t.kind<>'topic' OR t.region IN ('both',?))`).bind(...(withReceipt?[v.region]:[]),v.id,str(id,100),v.active_format,v.region).first();
  if(!t&&id===newsDesk)throw blockedBulletinWrite('Переписка недоступна.',404);
  check(t,'Переписка недоступна.',404);
  return t.kind==='department'?{...t,kind:'topic'}:t;
}
export function lastBodySql(short){
  const original="COALESCE(NULLIF(last.body,''),f.name,(SELECT title FROM board_entries WHERE id='device-file:'||last.token),last.body)";
  const body="CASE WHEN last.body LIKE '[[sticker:%]]' THEN 'Стикер' ELSE "+original+' END';
  return short?'substr('+body+',1,180)':body;
}
export function privateRoomsStatement(db,v,short=false){
  return db.prepare(`SELECT t.id,t.kind,t.region,t.area,t.emoji,t.description,${roomName} AS title,
    CASE WHEN t.kind='private_group' THEN (SELECT json_group_array(g.id) FROM members g JOIN settings marker ON marker.id=${privateGroupKey('g.id','t.id')}) END group_members,
    CASE WHEN t.kind='private_group' THEN t.author END group_creator,
    CASE WHEN t.kind='direct' THEN CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END END AS peer_id,
    ${lastBodySql(short)} AS last_body,last.created_at AS last_at,last.seq AS last_seq,
    (SELECT COUNT(*) FROM messages m WHERE ${listedMessage} AND m.author<>p.id AND m.seq>COALESCE(receipt.through_seq,0)) AS unread
    FROM topics t JOIN members p ON p.id=?
    LEFT JOIN regional_reads receipt ON receipt.topic_id=${storedRoomId} AND receipt.member_id=p.id AND receipt.region='global'
    LEFT JOIN messages last ON last.seq=(SELECT m.seq FROM messages m WHERE ${listedMessage} ORDER BY m.seq DESC LIMIT 1)
    LEFT JOIN chat_files f ON f.message_seq=last.seq
    LEFT JOIN direct_room_hides hidden ON hidden.topic_id=t.id AND hidden.member_id=p.id
    WHERE t.workspace=? AND t.kind IN ('lead','direct','private_group') AND ${roomAccess}
    AND (hidden.through_seq IS NULL OR last.seq>hidden.through_seq)
    AND (t.kind<>'direct' OR last.seq IS NOT NULL OR EXISTS(SELECT 1 FROM regional_reads WHERE topic_id=t.id AND member_id=p.id))
    ORDER BY CASE WHEN t.kind IN ('direct','private_group') THEN COALESCE(last.created_at,t.created_at) END DESC,CASE WHEN t.kind='direct' THEN t.id END,t.rowid`).bind(v.id,v.active_format);
}
// Follows the message INSERT in the same batch. A retried token cannot create alerts.
export function recipientStatement(db,token,kind){
  const recipients=kind==='direct'
    ? "JOIN members p ON t.kind='direct' AND m.author IN (t.peer_a,t.peer_b) AND p.id=CASE WHEN m.author=t.peer_a THEN t.peer_b ELSE t.peer_a END"
    : 'CROSS JOIN members p';
  return db.prepare(`INSERT OR IGNORE INTO message_mentions(message_seq,member_id,kind)
    SELECT m.seq,p.id,CASE WHEN EXISTS(SELECT 1 FROM json_each(m.mentions) s WHERE json_extract(s.value,'$.id')=p.id) THEN 'mention' ELSE 'message' END
    FROM messages m JOIN topics t ON t.id=m.topic_id ${recipients} WHERE m.token=? AND changes()=1
    AND p.id<>m.author AND ${notificationAllowed('p.id','t.id')} AND ${brewMember} AND ${roomAccess}`).bind(token);
}
