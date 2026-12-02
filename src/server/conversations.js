import {check,sha256,str} from './common.js';
import {newsDesk,announcementRoom} from '../broadcast.js';
import {blockedBulletinWrite} from './security-alerts.js';
import {leadRoles} from '../roles.js';

// All uses of these predicates join topics as t and the prospective reader as p.
export const brewMember="EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=p.id AND sr.approval_status='approved') AND p.home_format IS NOT NULL AND p.role<>'assistant' AND (p.role<>'member' OR p.role_confirmed=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)) AND (p.home_format='brew' OR p.dual_access=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))";
const leads=leadRoles.map(role=>"'"+role+"'").join(',');
export const roomAccess="(t.kind='topic' OR (t.kind='direct' AND p.id IN (t.peer_a,t.peer_b)) OR (t.kind='lead' AND (COALESCE((SELECT rp.lead FROM role_profiles rp WHERE rp.id=p.role),p.role IN ("+leads+"))=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))))";
export const effectiveRegion="CASE WHEN t.kind<>'topic' THEN 'global' WHEN t.region='both' THEN m.region ELSE t.region END";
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
  await db.prepare("INSERT OR IGNORE INTO regional_reads(topic_id,member_id,region,through_seq) VALUES(?,?,'global',0)").bind(id,viewer.id).run();
  return {id,kind:'direct'};
}
const storedRoomId=`CASE WHEN t.id='${newsDesk}' THEN '${announcementRoom}' ELSE t.id END`;
const listedMessage=`m.topic_id=${storedRoomId} AND (t.id<>'${newsDesk}' OR m.lead_broadcast=1)`;
export async function accessibleTopic(db,id,v,withReceipt=false){
  const read=withReceipt?`,COALESCE((SELECT through_seq FROM regional_reads WHERE topic_id=${storedRoomId} AND member_id=p.id
    AND region=CASE WHEN t.kind='topic' THEN ? ELSE 'global' END),
    CASE WHEN t.kind='topic' THEN (SELECT through_seq FROM reads WHERE topic_id=t.id AND member_id=p.id) END,0) read_through,
    CASE WHEN t.kind='direct' THEN COALESCE((SELECT through_seq FROM regional_reads WHERE topic_id=t.id
      AND member_id=CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END AND region='global'),0) END peer_read_through`:'';
  const t=await db.prepare(`SELECT t.*${read} FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.workspace=? AND ${roomAccess}
    AND (t.kind<>'topic' OR t.region IN ('both',?))`).bind(...(withReceipt?[v.region]:[]),v.id,str(id,100),v.active_format,v.region).first();
  if(!t&&id===newsDesk)throw blockedBulletinWrite('Переписка недоступна.',404);
  check(t,'Переписка недоступна.',404);return t;
}
export function lastBodySql(short){
  const body="COALESCE(NULLIF(last.body,''),f.name,last.body)";
  return short?'substr('+body+',1,180)':body;
}
export function privateRoomsStatement(db,v,short=false){
  return db.prepare(`SELECT t.id,t.kind,t.region,t.area,t.emoji,t.description,${roomName} AS title,
    CASE WHEN t.kind='direct' THEN CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END END AS peer_id,
    ${lastBodySql(short)} AS last_body,last.created_at AS last_at,
    (SELECT COUNT(*) FROM messages m WHERE ${listedMessage} AND m.author<>p.id AND m.seq>COALESCE(receipt.through_seq,0)) AS unread
    FROM topics t JOIN members p ON p.id=?
    LEFT JOIN regional_reads receipt ON receipt.topic_id=${storedRoomId} AND receipt.member_id=p.id AND receipt.region='global'
    LEFT JOIN messages last ON last.seq=(SELECT m.seq FROM messages m WHERE ${listedMessage} ORDER BY m.seq DESC LIMIT 1)
    LEFT JOIN chat_files f ON f.message_seq=last.seq
    WHERE t.workspace=? AND t.kind IN ('lead','direct') AND ${roomAccess}
    AND (t.kind<>'direct' OR last.seq IS NOT NULL OR EXISTS(SELECT 1 FROM regional_reads WHERE topic_id=t.id AND member_id=p.id))
    ORDER BY CASE WHEN t.kind='direct' THEN COALESCE(last.created_at,t.created_at) END DESC,CASE WHEN t.kind='direct' THEN t.id END,t.rowid`).bind(v.id,v.active_format);
}
// Follows the message INSERT in the same batch. A retried token cannot create alerts.
export function recipientStatement(db,token,kind){
  const recipients=kind==='direct'
    ? "JOIN members p ON t.kind='direct' AND m.author IN (t.peer_a,t.peer_b) AND p.id=CASE WHEN m.author=t.peer_a THEN t.peer_b ELSE t.peer_a END"
    : 'CROSS JOIN members p';
  return db.prepare(`INSERT OR IGNORE INTO message_mentions(message_seq,member_id,kind)
    SELECT m.seq,p.id,CASE WHEN EXISTS(SELECT 1 FROM json_each(m.mentions) s WHERE json_extract(s.value,'$.id')=p.id) THEN 'mention' ELSE 'message' END
    FROM messages m JOIN topics t ON t.id=m.topic_id ${recipients} WHERE m.token=? AND changes()=1
    AND p.id<>m.author AND ${brewMember} AND ${roomAccess}`).bind(token);
}
