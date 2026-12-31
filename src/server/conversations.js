import {formatActor,formatActorArgs,formatManager} from './format-rights.js';
import {notificationAllowed} from './chat-preferences.js';
import {avatarField,check,sha256,str} from './common.js';
import {newsDesk,announcementRoom} from '../broadcast.js';
import {blockedBulletinWrite} from './security-alerts.js';
import {canDo,defaultRoles,isLeader,leadRoles} from '../roles.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {commonChatId} from '../topics.js';

// All uses of these predicates join topics as t and the prospective reader as p.
const ownerMarker="EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)";
const approvedMember=`EXISTS(SELECT 1 FROM staff_registration sr WHERE sr.member_id=p.id AND sr.approval_status='approved')
  AND p.home_format IN ('brew','fest') AND p.role NOT IN ('assistant','removed')
  AND (p.role<>'member' OR p.role_confirmed=1 OR ${ownerMarker})`;
export const brewMember=`${approvedMember} AND (p.home_format='brew' OR p.dual_access=1 OR ${ownerMarker})`;
export const chatMember=`${approvedMember} AND p.active_format IN ('brew','fest')
  AND (p.active_format=p.home_format OR p.dual_access=1 OR ${ownerMarker})`;
export const unreadKey=(member,topic,region)=>`'chat-unread:'||hex(${member})||':'||${region}||':'||${topic}`;
export const unreadJoin=region=>`LEFT JOIN board_entries marker ON marker.id=${unreadKey('p.id','t.id',region)}
  AND marker.kind='chat-unread' AND marker.author=p.id`;
export const chatWorkspace='brew';
const leads=leadRoles.map(role=>"'"+role+"'").join(',');
const leading=`(COALESCE((SELECT rp.lead FROM role_profiles rp WHERE rp.id=p.role),p.role IN (${leads}))=1 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))`;
const deleting=`(${leading} AND (EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id) OR NOT EXISTS(
  SELECT 1 FROM role_profiles rp JOIN json_each(rp.permissions) denied ON denied.value='!topics.delete' WHERE rp.id=p.role)))`;
const rolesIn=area=>Object.values(defaultRoles).filter(r=>r.area===area).map(r=>"'"+r.id+"'").join(',');
const memberArea=`COALESCE((SELECT area FROM role_profiles WHERE id=p.role), CASE
  WHEN p.role IN (${rolesIn('kitchen')}) THEN 'kitchen' WHEN p.role IN (${rolesIn('bar')}) THEN 'bar'
  WHEN p.role='utility' THEN 'service' ELSE 'all' END)`;
export const topicAccess=`((t.kind='topic' AND t.department_access IS NULL) OR (t.department_access IN ('bar','kitchen') AND (
  ${leading} OR t.department_access=${memberArea}
  OR (t.department_access='kitchen' AND p.role='utility' AND ${memberArea}='service'))))`;
export const roomView="CASE WHEN t.kind='department' THEN 'topic' WHEN t.kind IN ('private_group','group_topic') THEN 'direct' ELSE t.kind END";
// Settings markers use a hex member prefix, so the primary key covers membership checks and account removal.
export const privateGroupKey=(member,topic)=>"'private-group/'||hex("+member+")||'/'||"+topic;
// Authorship is permanent. A later invitation restores membership only.
export const groupCreator=room=>`CASE WHEN NOT EXISTS(SELECT 1 FROM settings WHERE id='private-group-retired/'||${room}.id) THEN ${room}.author END`;
export const groupRoomId="CASE WHEN t.kind='group_topic' THEN t.parent_id ELSE t.id END";
export const originalRoomAccess=`((t.kind IN ('topic','department') AND ${topicAccess}) OR (t.kind='direct' AND p.id IN (t.peer_a,t.peer_b)) OR (t.kind='private_group' AND EXISTS(SELECT 1 FROM settings g WHERE g.id=${privateGroupKey('p.id','t.id')})) OR (t.kind='group_topic' AND EXISTS(SELECT 1 FROM topics parent WHERE parent.id=t.parent_id AND parent.workspace=t.workspace AND parent.kind='private_group' AND EXISTS(SELECT 1 FROM settings g WHERE g.id=${privateGroupKey('p.id','parent.id')}))) OR (t.kind='lead' AND ${leading}))`;
export const roomExclusionKey=(member,topic)=>"'room-excluded/'||hex("+member+")||'/'||"+topic;
export const managedRoom="t.kind IN ('topic','department','lead')";
export const roomAccess=`(${originalRoomAccess} AND (NOT ${managedRoom} OR NOT EXISTS(SELECT 1 FROM settings WHERE id=${roomExclusionKey('p.id','t.id')})))`;
// Keep the common room outside the legacy Brew bot scope, including on rollback.
// Private conversations keep their existing storage keys and participant checks.
export const commonChatRoom=`(t.workspace='fest' AND t.id='${commonChatId}' AND t.kind='topic' AND t.author IS NULL)`;
const brewAudience=`(t.workspace='${chatWorkspace}' AND ${brewMember})`;
const sharedAudience=`(${chatMember} AND ((t.workspace IN ('brew','fest') AND ${managedRoom}) OR
  t.workspace='${chatWorkspace}' AND t.kind IN ('direct','private_group','group_topic')))`;
export const originalChatAudience=`(${originalRoomAccess} AND (${brewAudience} OR ${sharedAudience}))`;
export const chatAudience=`(${roomAccess} AND (${brewAudience} OR ${sharedAudience}))`;
export const chatRoomAccess=`(${roomAccess} AND ((p.active_format='brew' AND ${brewAudience}) OR ${sharedAudience}))`;
// The Android launcher badge follows active system notifications, so push delivery,
// reconciliation and the browser badge must use exactly the same audible scope.
// Aliases n, m, t and p are supplied by each notification query. A named mention
// remains audible even when its room is indefinitely muted for ordinary messages.
export const launcherNotification=`t.id<>'${commonChatId}' AND (n.kind='mention' OR ${notificationAllowed('p.id','t.id')})`;
export const effectiveRegion="CASE WHEN t.kind NOT IN ('topic','department') THEN 'global' WHEN t.region='both' THEN m.region ELSE t.region END";
const peerName="(SELECT name FROM members WHERE id=CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END)";
export const roomName="CASE WHEN t.kind='direct' THEN "+peerName+" ELSE t.title END";

export async function openDirect(db,viewer,other){
  const peer=str(other,200);check(peer!==viewer.id,'Выберите коллегу.');
  const [a,b]=[viewer.id,peer].sort();
  const id='dm:'+await sha256(JSON.stringify([chatWorkspace,a,b]));
  await db.prepare(`INSERT OR IGNORE INTO topics(id,workspace,kind,region,peer_a,peer_b,title,description,area,created_at)
    SELECT ?,?,'direct','global',?,?,'Личная переписка','','all',? FROM members p WHERE p.id=? AND ${chatMember} AND ${formatActor}`)
    .bind(id,chatWorkspace,a,b,Date.now(),peer,...formatActorArgs(viewer)).run();
  check(await db.prepare("SELECT t.id FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.kind='direct' AND "+chatRoomAccess+' AND '+formatActor).bind(peer,id,...formatActorArgs(viewer)).first(),'Сотрудник недоступен для переписки.',404);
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
    WHERE t.id=? AND t.kind='direct' AND ${chatRoomAccess} AND (?=0 OR EXISTS(SELECT 1 FROM messages WHERE topic_id=t.id AND seq=?))
    ON CONFLICT(topic_id,member_id) DO UPDATE SET through_seq=MAX(through_seq,excluded.through_seq)`)
    .bind(through,v.id,topic.id,through,through).run();
  check(result.meta.changes,'Переписка изменилась. Откройте её заново.',409);
  await db.prepare("DELETE FROM board_entries WHERE kind='chat-unread' AND author=? AND area=? AND CAST(branch AS INTEGER)<=?").bind(v.id,topic.id,through).run();
  return {id:topic.id};
}

const ownsGroup=`EXISTS(SELECT 1 FROM topics parent WHERE parent.id=t.parent_id
  AND parent.workspace=t.workspace AND parent.kind IN ('private_group','removed') AND ${groupCreator('parent')}=p.id)`;
const managesFormatRooms=`(${chatMember} AND ${formatManager})`;
const removableTopic=`FROM topics t JOIN members p ON p.id=?
  WHERE t.id=? AND ${chatRoomAccess}
  AND ((${managesFormatRooms} AND t.kind IN ('topic','lead') AND t.author IS NOT NULL AND t.department_access IS NULL AND t.id NOT IN ('${announcementRoom}','${newsDesk}','${commonChatId}','okta-cooks')
    AND (t.kind='lead' OR t.region IN ('both',?))) OR (t.kind='private_group' AND ${groupCreator('t')}=p.id)
    OR (t.kind='group_topic' AND (${groupCreator('t')}=p.id OR ${ownsGroup})))`;
// The root's current kind determines whether this is one topic or a whole group.
// After the UPDATE, removed children remain reachable by parent_id for the same atomic cleanup batch.
const removalIds=`SELECT child.id FROM topics child JOIN topics root ON root.id=?
  WHERE child.workspace=root.workspace AND (child.id=root.id OR root.kind='private_group' AND child.kind='group_topic' AND child.parent_id=root.id
    OR root.kind='removed' AND child.kind='removed' AND child.parent_id=root.id)`;
async function requireRemovalAccess(db,v,id){
  if(v.staff_access&&(v.is_owner||['manager','barChef','kitchenChef'].includes(v.role)))return;
  const own=await db.prepare(`SELECT 1 FROM topics t JOIN members p ON p.id=?
    WHERE t.id=? AND t.workspace='${chatWorkspace}' AND ${chatMember}
      AND (${groupCreator('t')}=p.id AND t.kind IN ('private_group','group_topic','removed')
        OR t.kind IN ('group_topic','removed') AND ${ownsGroup})`).bind(v.id,id).first();
  check(own,'Удаление доступно руководству, создателю группы или автору вложенной темы.',403);
}
export async function archiveNewsTopic(db,v,b){
  check(canDo(v,'topics.delete'),'Убирать темы из списка может руководство с отдельным правом удаления.',403);
  check([newsDesk,announcementRoom].includes(b.id)&&typeof b.archived==='boolean','Выберите системную тему.');
  const allowed=`EXISTS(SELECT 1 FROM members p WHERE p.id=? AND p.active_format='brew' AND ${brewMember} AND ${deleting})`;
  const key='archive-news-topic/'+b.id;
  await db.prepare(b.archived?'INSERT OR IGNORE INTO settings(id) SELECT ? WHERE '+allowed:'DELETE FROM settings WHERE id=? AND '+allowed).bind(key,v.id).run();
  return {id:b.id,archived:b.archived};
}
export async function removalInfo(db,v,id){
  id=str(id,100);await requireRemovalAccess(db,v,id);
  const row=await db.prepare(`SELECT t.id,t.kind,t.title,t.region,
    (SELECT COUNT(*) FROM messages WHERE topic_id IN (${removalIds})) AS count,
    COALESCE((SELECT MAX(seq) FROM messages WHERE topic_id IN (${removalIds})),0) AS through_seq,
    (SELECT COUNT(*) FROM topics child WHERE child.parent_id=t.id AND child.kind='group_topic') AS nested_count ${removableTopic}`)
    .bind(id,id,v.id,id,v.region).first();
  check(row,'Тема недоступна для удаления.',404);return row;
}
export async function removeTopic(env,v,b,ctx){
  const id=str(b.id,100),db=env.DB;
  await requireRemovalAccess(db,v,id);
  check(b.confirm===id&&Number.isSafeInteger(b.through_seq)&&b.through_seq>=0,'Подтвердите удаление темы.');
  // Keep every ID reserved so a retried creation cannot bring back a deleted room.
  const removed="EXISTS(SELECT 1 FROM topics WHERE id=? AND workspace=? AND kind='removed')";
  const stored=await db.prepare('SELECT workspace,kind FROM topics WHERE id=?').bind(id).first();
  // A retry must never run the private group cleanup against a retired shared topic.
  if(stored?.kind==='removed'){
    check(await db.prepare(`SELECT t.id FROM topics t JOIN members p ON p.id=? WHERE t.id=?
      AND t.kind='removed' AND ${chatMember} AND (${managesFormatRooms} OR ${groupCreator('t')}=p.id OR ${ownsGroup})`).bind(v.id,id).first(),'Тема недоступна для удаления.',404);
    return {id};
  }
  if(['topic','lead'].includes(stored?.kind)){
    const [changed]=await db.batch([
      db.prepare(`UPDATE topics SET kind='removed',pinned=0 WHERE id=?
      AND EXISTS(SELECT 1 ${removableTopic})
      AND COALESCE((SELECT MAX(seq) FROM messages WHERE topic_id=?),0)=?`)
      .bind(id,v.id,id,v.region,id,b.through_seq),
      db.prepare('DELETE FROM scheduled_direct_messages WHERE topic_id=? AND changes()=1').bind(id)
    ]);
    if(!changed.meta.changes){
      await removalInfo(db,v,id);
      check(false,'В теме появились новые сообщения. Проверьте их перед удалением.',409);
    }
    return {id};
  }
  check(['group_topic','private_group'].includes(stored?.kind),'Тема недоступна для удаления.',404);
  const args=[id,stored?.workspace||chatWorkspace],scopeArgs=[id,...args];
  const files=`WITH target AS(SELECT id FROM (${removalIds}) WHERE ${removed})
    SELECT f.object_key FROM chat_files f JOIN messages m ON m.seq=f.message_seq WHERE m.topic_id IN(SELECT id FROM target)
    UNION SELECT f.object_key FROM board_uploads f JOIN board_entries e ON e.id=f.entry_id AND e.kind='chat-album' WHERE e.branch IN(SELECT id FROM target)`;
  const avatarEntry='avatar:group:'+id;
  const avatarFiles="SELECT u.object_key FROM board_uploads u JOIN board_entries e ON e.id=u.entry_id WHERE e.id=? AND e.kind='group-avatar' AND u.object_key IS NOT NULL AND "+removed;
  const [changed]=await db.batch([
    db.prepare(`UPDATE topics SET kind='removed',title='',description='',area='all',emoji=NULL,department_access=NULL,
      author=CASE WHEN kind IN ('private_group','group_topic') THEN author ELSE NULL END,created_at=0,pinned=0
      WHERE id IN (${removalIds}) AND EXISTS(SELECT 1 ${removableTopic})
        AND COALESCE((SELECT MAX(seq) FROM messages WHERE topic_id IN (${removalIds})),0)=?`)
      .bind(id,v.id,id,v.region,id,b.through_seq),
    db.prepare('INSERT OR IGNORE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+files+')').bind(...scopeArgs),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+files+')').bind(...scopeArgs),
    db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM ('+avatarFiles+')').bind(avatarEntry,...args),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN ('+avatarFiles+')').bind(avatarEntry,...args),
    db.prepare("DELETE FROM board_entries WHERE id=? AND kind='group-avatar' AND "+removed).bind(avatarEntry,...args),
    db.prepare(`DELETE FROM board_entries WHERE kind IN ('chat-unread','chat-reaction') AND branch IN (SELECT CAST(seq AS TEXT) FROM messages WHERE topic_id IN (${removalIds})) AND `+removed).bind(...scopeArgs),
    db.prepare(`DELETE FROM board_entries WHERE kind IN ('chat-reply','chat-forward','device-file','chat-album') AND branch IN (${removalIds}) AND `+removed).bind(...scopeArgs),
    db.prepare("DELETE FROM settings WHERE (id LIKE 'private-group/%' OR id LIKE 'private-group-admin/%' OR id LIKE 'private-group-revoked/%') AND substr(id,-?)=? AND "+removed)
      .bind(String(id).length+1,'/'+id,...args),
    db.prepare("DELETE FROM settings WHERE id IN (SELECT 'private-group-retired/'||id FROM ("+removalIds+")) AND "+removed).bind(...scopeArgs),
    db.prepare("DELETE FROM settings WHERE id>='private-group-version/'||hex(?)||'/' AND id<'private-group-version/'||hex(?)||'0' AND "+removed).bind(id,id,...args),
    db.prepare("DELETE FROM settings WHERE id>='private-group-transfer/'||hex(?)||'/' AND id<'private-group-transfer/'||hex(?)||'0' AND "+removed).bind(id,id,...args),
    db.prepare("DELETE FROM chat_topic_orders WHERE workspace=? AND kind IN ('group:'||?,'membership:'||?) AND "+removed).bind(chatWorkspace,id,id,...args),
    ...['chat_pins','chat_mutes','regional_reads','reads','scheduled_direct_messages','messages'].map(table=>
      db.prepare(`DELETE FROM ${table} WHERE topic_id IN (${removalIds}) AND `+removed).bind(...scopeArgs))
  ]);
  if(!changed.meta.changes){
    if(await db.prepare(`SELECT t.id FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND t.workspace=?
      AND t.kind='removed' AND ${chatMember} AND (${managesFormatRooms} OR ${groupCreator('t')}=p.id OR ${ownsGroup})`).bind(v.id,...args).first())return {id};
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
    AND region=CASE WHEN t.kind IN ('topic','department') THEN ? ELSE 'global' END),
    CASE WHEN t.kind='topic' THEN (SELECT through_seq FROM reads WHERE topic_id=t.id AND member_id=p.id) END,0) read_through,
    CASE WHEN t.kind='direct' THEN COALESCE((SELECT through_seq FROM regional_reads WHERE topic_id=t.id
      AND member_id=CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END AND region='global'),0) END peer_read_through`:'';
  const t=await db.prepare(`SELECT t.*,${groupCreator('t')} AS creator_id${read} FROM topics t JOIN members p ON p.id=? WHERE t.id=? AND ${chatRoomAccess}
    AND (t.kind<>'topic' OR t.region IN ('both',?))`).bind(...(withReceipt?[v.region]:[]),v.id,str(id,100),v.region).first();
  if(!t&&id===newsDesk)throw blockedBulletinWrite('Переписка недоступна.',404);
  check(t,'Переписка недоступна.',404);
  return t.kind==='department'?{...t,kind:'topic'}:t;
}
export function lastBodySql(short){
  const original="COALESCE(NULLIF(last.body,''),f.name,(SELECT title FROM board_entries WHERE id='device-file:'||last.token),last.body)";
  const body="CASE WHEN last.body LIKE '[[sticker:%]]' THEN 'Стикер' ELSE "+original+' END';
  return short?'substr('+body+',1,180)':body;
}
// The addressee and read receipt belong to this viewer, even in a muted
// room. Keep this flag independent of the unread count and the feed's page.
export const unreadMention=scope=>`EXISTS(SELECT 1 FROM message_mentions n JOIN messages m ON m.seq=n.message_seq
  WHERE n.member_id=p.id AND n.kind='mention' AND n.read_at IS NULL AND ${scope})`;
export function privateRoomsStatement(db,v,short=false){
  return db.prepare(`SELECT t.id,t.kind,t.workspace,t.author,t.region,t.area,t.emoji,t.description,t.pinned,t.parent_id,t.created_at,${roomName} AS title,
    CASE WHEN t.kind IN ('private_group','group_topic') THEN (SELECT json_group_array(g.id) FROM members g JOIN settings marker ON marker.id='private-group-admin/'||hex(g.id)||'/'||${groupRoomId}) END group_admins,
    CASE WHEN t.kind IN ('private_group','group_topic') THEN COALESCE((SELECT id FROM settings WHERE id>='private-group-version/'||hex(${groupRoomId})||'/' AND id<'private-group-version/'||hex(${groupRoomId})||'0'),'') END group_version,
    CASE WHEN t.kind IN ('private_group','group_topic') THEN (SELECT json_group_array(g.id) FROM members g JOIN settings marker ON marker.id=${privateGroupKey('g.id',groupRoomId)}) END group_members,
    CASE WHEN t.kind='private_group' THEN ${groupCreator('t')} WHEN t.kind='group_topic' THEN (SELECT ${groupCreator('parent')} FROM topics parent WHERE parent.id=t.parent_id) END group_creator,
    CASE WHEN t.kind='group_topic' THEN ${groupCreator('t')} END topic_creator,
    CASE WHEN t.kind='group_topic' THEN (SELECT title FROM topics parent WHERE parent.id=t.parent_id) END parent_title,
    ${avatarField(groupRoomId,'group')} avatar_version,${avatarField(groupRoomId,'group',true)} avatar_revision,
    ${avatarField("CASE WHEN t.kind='direct' THEN CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END END")} peer_avatar_version,
    CASE WHEN t.kind='direct' THEN CASE WHEN t.peer_a=p.id THEN t.peer_b ELSE t.peer_a END END AS peer_id,
    ${lastBodySql(short)} AS last_body,last.created_at AS last_at,last.seq AS last_seq,marker.signature AS unread_signature,
    ${unreadMention(listedMessage)} AS unread_mention,
    (SELECT COUNT(*) FROM messages m WHERE ${listedMessage} AND (m.seq=CAST(marker.branch AS INTEGER) OR m.author<>p.id AND m.seq>COALESCE(receipt.through_seq,0))) AS unread
    FROM topics t JOIN members p ON p.id=? AND p.active_format=?
    ${unreadJoin("'global'")}
    LEFT JOIN regional_reads receipt ON receipt.topic_id=${storedRoomId} AND receipt.member_id=p.id AND receipt.region='global'
    LEFT JOIN messages last ON last.seq=(SELECT m.seq FROM messages m WHERE ${listedMessage} ORDER BY m.seq DESC LIMIT 1)
    LEFT JOIN chat_files f ON f.message_seq=last.seq
    LEFT JOIN direct_room_hides hidden ON hidden.topic_id=t.id AND hidden.member_id=p.id
    WHERE t.kind IN ('lead','direct','private_group','group_topic') AND ${chatRoomAccess}
    AND (hidden.through_seq IS NULL OR last.seq>hidden.through_seq)
    AND (t.kind<>'direct' OR last.seq IS NOT NULL OR EXISTS(SELECT 1 FROM regional_reads WHERE topic_id=t.id AND member_id=p.id))
    ORDER BY CASE WHEN t.kind IN ('direct','private_group','group_topic') THEN COALESCE(last.created_at,t.created_at) END DESC,CASE WHEN t.kind='direct' THEN t.id END,t.rowid`).bind(v.id,v.active_format);
}
// Follows the message INSERT in the same batch. A retried token cannot create alerts.
export function recipientStatement(db,token,kind){
  const recipients=kind==='direct'
    ? "JOIN members p ON t.kind='direct' AND m.author IN (t.peer_a,t.peer_b) AND p.id=CASE WHEN m.author=t.peer_a THEN t.peer_b ELSE t.peer_a END"
    : 'CROSS JOIN members p';
  const named="EXISTS(SELECT 1 FROM json_each(m.mentions) s WHERE json_extract(s.value,'$.id')=p.id)";
  return db.prepare(`INSERT OR IGNORE INTO message_mentions(message_seq,member_id,kind)
    SELECT m.seq,p.id,CASE WHEN ${named} THEN 'mention' ELSE 'message' END
    FROM messages m JOIN topics t ON t.id=m.topic_id ${recipients} WHERE m.token=? AND changes()=1
    AND p.id<>m.author AND (${named} OR ${notificationAllowed('p.id','t.id')}) AND ${chatAudience}`).bind(token);
}
