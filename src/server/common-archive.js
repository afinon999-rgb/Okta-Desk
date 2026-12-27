import {commonChatId} from '../topics.js';
import {check,changes,sha256} from './common.js';
import {chatRoomAccess,chatMember} from './conversations.js';
import {localSessionDigest} from './local-auth.js';
import {personalOwner} from './owner-ai.js';
import {archiveDue,manifestReference,sweepVoiceObjects} from './voice-cleanup.js';

export const archiveOrigin=(req,env)=>env.OKTA_PUBLIC_ORIGIN==='https://desk.oktabrew.ru'&&new URL(req.url).origin===env.OKTA_PUBLIC_ORIGIN;
const room="'"+commonChatId+"'";
const shape=`t.id=${room} AND t.workspace='fest' AND t.region='both' AND t.area='all' AND t.author IS NULL
  AND t.peer_a IS NULL AND t.peer_b IS NULL AND t.parent_id IS NULL AND t.department_access IS NULL
  AND t.official=0 AND t.created_at=0 AND NOT EXISTS(SELECT 1 FROM topics WHERE parent_id=t.id)`;
const authorized=` FROM topics t JOIN members p ON p.id=?
  JOIN local_accounts a ON a.member_id=p.id JOIN local_sessions s ON s.member_id=p.id AND s.version=a.version
  WHERE s.digest=? AND s.expires_at>unixepoch('subsec')*1000 AND lower(trim(a.email))=?
  AND p.active_format=? AND p.role='manager' AND EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id)
  AND ${chatMember} AND ${shape}`;
const active=authorized+` AND t.kind='topic' AND ${chatRoomAccess}`;

// A forward in another room owns its own token. Its source seq in body is not ownership.
const mediaKinds="('chat-album','direct-video')";
const metadataKinds=['chat-forward','chat-reply','chat-album','device-file','direct-video'];
const scope=`WITH history AS (SELECT * FROM messages WHERE topic_id=${room}),
  types(kind) AS (VALUES ${metadataKinds.map(kind=>"('"+kind+"')").join(',')}),
  expected AS (SELECT kind||':'||token id,kind,author FROM history CROSS JOIN types),
  attached AS (SELECT e.* FROM expected m JOIN board_entries e USING(id,kind,author) WHERE e.branch=${room}),
  markers AS (SELECT id FROM board_entries WHERE (kind='chat-unread' AND area=${room})
    OR (kind IN ('chat-unread','chat-reaction') AND branch IN (SELECT CAST(seq AS TEXT) FROM history))),
  files AS (SELECT object_key,message_seq seq,'chat' source FROM chat_files WHERE message_seq IN (SELECT seq FROM history)
    UNION ALL SELECT object_key,message_seq,'voice' FROM direct_voice_notes WHERE message_seq IN (SELECT seq FROM history)
    UNION ALL SELECT object_key,position,entry_id FROM board_uploads WHERE entry_id IN (SELECT id FROM attached WHERE kind IN ${mediaKinds}))`;
const shared=`EXISTS(SELECT 1 FROM history WHERE as_news<>0 OR lead_broadcast<>0)
  OR EXISTS(SELECT 1 FROM chat_pins WHERE (topic_id=${room})<>(message_seq IN (SELECT seq FROM history)))
  OR EXISTS(SELECT 1 FROM board_entries e WHERE (e.kind IN (SELECT kind FROM types) AND e.branch=${room}
    OR e.id IN (SELECT id FROM expected) OR e.kind='chat-reply' AND e.body IN (SELECT CAST(seq AS TEXT) FROM history))
    AND e.id NOT IN(SELECT id FROM attached))
  OR EXISTS(SELECT 1 FROM board_entries WHERE kind='chat-unread' AND id IN(SELECT id FROM markers)
    AND (area<>${room} OR branch IN (SELECT CAST(seq AS TEXT) FROM messages WHERE topic_id<>${room})))
  OR EXISTS(SELECT 1 FROM board_uploads WHERE entry_id IN (SELECT id FROM markers UNION ALL SELECT id FROM attached WHERE kind NOT IN ${mediaKinds}))
  OR EXISTS(SELECT 1 FROM voice_object_cleanup WHERE collect_after=${archiveDue})
  OR EXISTS(SELECT 1 FROM files f WHERE object_key IS NULL OR NOT (
      object_key GLOB 'chat/?*' AND substr(object_key,6) NOT GLOB '*[^a-zA-Z0-9-]*'
      OR source GLOB 'direct-video:*' AND EXISTS(SELECT 1 FROM board_uploads b WHERE b.entry_id=f.source
        AND b.object_key=f.object_key AND b.object_key GLOB 'files/'||b.id||'/?*' AND b.id NOT GLOB '*[^a-z0-9-]*'
        AND substr(b.object_key,8+length(b.id)) NOT GLOB '*[^a-z0-9-]*'))
    OR EXISTS(SELECT 1 FROM support_reports WHERE object_key=f.object_key)
    OR EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=f.object_key)
    OR EXISTS(SELECT 1 FROM chat_files WHERE object_key=f.object_key AND message_seq NOT IN (SELECT seq FROM history))
    OR EXISTS(SELECT 1 FROM direct_voice_notes WHERE object_key=f.object_key AND message_seq NOT IN (SELECT seq FROM history))
    OR EXISTS(SELECT 1 FROM board_uploads WHERE object_key=f.object_key AND entry_id NOT IN (SELECT id FROM attached))
    OR ${manifestReference('f.object_key')})`;

// Snapshot stays inside the local server. Only its hash and aggregate counts can leave it.
const snapshot=`json_array((SELECT COUNT(*) FROM history),(SELECT MAX(seq) FROM history),
  (SELECT json_group_array(json_array(seq,token,region,author,created_at,body,material_id,mentions) ORDER BY seq) FROM history),
  (SELECT json_group_array(json_array(id,body,signature) ORDER BY id) FROM attached),
  (SELECT json_group_array(json_array(source,seq,object_key) ORDER BY source,seq,object_key) FROM files))`;
const conflict='Архив или доступ изменился. Проверьте данные заново.';
async function removedStatus(db){
  const pending=await db.prepare('SELECT COUNT(*) n FROM voice_object_cleanup WHERE collect_after=?').bind(archiveDue).first('n');
  return {removed:true,pending};
}
export async function commonArchive(req,env,v){
  check(archiveOrigin(req,env)&&v.auth_method==='email'&&personalOwner(v,env),'Доступно только владельцу.',403);
  check(req.method==='GET'||req.method==='POST','Метод недоступен.',405);
  check(!new URL(req.url).search,'Неверный запрос.');
  const db=env.DB,args=[v.id,await localSessionDigest(req),env.TEAM_OWNER_EMAIL.trim().toLowerCase(),v.active_format];
  const post=req.method==='POST',input=post?await req.json():null;
  if(post)check(input?.confirm===commonChatId&&Object.keys(input).length===2&&typeof input.revision==='string'&&/^[a-f0-9]{64}$/.test(input.revision),'Подтвердите удаление архива.');
  const review=await db.prepare(`${scope} SELECT ${snapshot} snapshot,(${shared}) blocked,
    (SELECT COUNT(*) FROM history) messages,(SELECT MAX(created_at) FROM history) last,
    (SELECT json_group_array(object_key) FROM files WHERE source='voice') voiceKeys,
    (SELECT COUNT(DISTINCT object_key) FROM files) files ${active}`).bind(...args).first();
  if(!review){
    check(await db.prepare(`SELECT 1 ${authorized} AND t.kind='removed' AND t.title='' AND t.description='' AND t.emoji IS NULL
      AND NOT EXISTS(SELECT 1 FROM messages WHERE topic_id=t.id)`).bind(...args).first(),conflict,409);
    return removedStatus(db);
  }
  check(!review.blocked,'У архива есть связи с другими данными. Удаление остановлено.',409);
  const revision=await sha256(review.snapshot);
  if(!post)return {removed:false,revision,messages:review.messages,last:review.last,files:review.files};
  check(revision===input.revision,conflict,409);
  const marker='common-archive-operation/'+crypto.randomUUID();
  const guarded=sql=>db.prepare(sql+' AND EXISTS(SELECT 1 FROM settings WHERE id=?)').bind(marker);
  const [claim]=await db.batch([
    db.prepare(`INSERT INTO settings(id) ${scope} SELECT ? ${active} AND NOT (${shared}) AND ${snapshot}=?`).bind(marker,...args,review.snapshot),
    guarded(`DELETE FROM android_push_receipts WHERE json_extract(payload,'$.kind') IN ('message','mention')
      AND json_extract(payload,'$.seq') IN(SELECT seq FROM messages WHERE topic_id=${room})`),
    guarded(`DELETE FROM settings WHERE id IN (SELECT id FROM settings WHERE id GLOB 'web-push-retry/*'
      AND substr(id,16,64) NOT GLOB '*[^0-9a-f]*' AND substr(id,80,1)='/' AND CASE WHEN json_valid(substr(id,81)) THEN
      json_type(substr(id,81),'$.event') IS NULL AND json_extract(substr(id,81),'$.seq') IN (SELECT seq FROM messages WHERE topic_id=${room}) END)`),
    guarded(`DELETE FROM settings WHERE id IN (SELECT s.id FROM messages m JOIN settings s ON
      (s.id GLOB 'message-edit/'||m.seq||'/[0-9]*' OR s.id GLOB 'chat-notice/'||m.seq||'/[A-F0-9]*/[0-9]*' OR s.id='message-delete/'||m.seq||'/'||m.author)
      WHERE m.topic_id=${room})`),
    ...['room-excluded','chat-muted','chat-pinned','chat-hidden'].map(key=>guarded(`DELETE FROM settings
      WHERE id GLOB '${key}/?*/${commonChatId}' AND substr(id,${key.length+2},length(id)-${key.length+2+commonChatId.length}) NOT GLOB '*[^0-9A-F]*'`)),
    ...['chat_pins','chat_mutes','regional_reads','reads','scheduled_direct_messages','direct_room_hides'].map(table=>
      guarded(`DELETE FROM ${table} WHERE topic_id=${room}`)),
    guarded(`UPDATE chat_topic_orders SET ids=(SELECT json_group_array(value) FROM json_each(ids) WHERE value<>${room}),version=version+1
      WHERE EXISTS(SELECT 1 FROM json_each(ids) WHERE value=${room})`),
    guarded(`${scope} DELETE FROM file_inspections WHERE object_key IN (SELECT object_key FROM files)`),
    guarded(`${scope} DELETE FROM direct_voice_notes WHERE message_seq IN (SELECT seq FROM history)`),
    // direct_voice_discard enqueues at 0. Claim just those keys from the reviewed file set.
    db.prepare(`UPDATE voice_object_cleanup SET collect_after=? WHERE collect_after=0 AND object_key IN
      (SELECT value FROM json_each(?))
      AND EXISTS(SELECT 1 FROM settings WHERE id=?)`).bind(archiveDue,review.voiceKeys,marker),
    guarded(`${scope} INSERT OR IGNORE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,${archiveDue} FROM files WHERE object_key IS NOT NULL`),
    guarded(`${scope} DELETE FROM board_entries WHERE id IN (SELECT id FROM attached UNION ALL SELECT id FROM markers)`),
    guarded(`DELETE FROM messages WHERE topic_id=${room}`),
    guarded(`UPDATE topics SET kind='removed',title='',description='',emoji=NULL,pinned=0 WHERE id=${room}`),
    db.prepare('DELETE FROM settings WHERE id=?').bind(marker)
  ]);
  check(changes(claim)===1,conflict,409);
  if(review.files)try{await sweepVoiceObjects(env,{drain:true,onlyDueAt:archiveDue});}catch{/* Maintenance will retry the committed queue. */}
  return removedStatus(db);
}
