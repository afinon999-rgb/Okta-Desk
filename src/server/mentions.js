import {messageEditHint,messageEditWindow} from '../message-edit.js';
import {movableTopic} from '../topics.js';
import {chatParts,photoLabel,albumSignature,albumStatements} from './chat-album.js';
import {forwardJoin,recordForward,writeForwardGuard} from './chat-forward.js';
import {storeDeviceManifest} from './device-files.js';
import {roomBots,readableBot,replyJoin,recordReply} from './bot-chat.js';
import {check,list,str} from './common.js';
import {checkNewsWriter,cityMessage} from './news-access.js';
import {announcementRoom,isNewsDesk} from '../broadcast.js';
import {canDirectText,canParticipate,canDownloadWorkFiles,roleProfile} from '../roles.js';
import {chatAudience,chatMember,chatRoomAccess,roomView,effectiveRegion,roomName,recipientStatement,launcherNotification} from './conversations.js';
import {assertChatCanPost,mayPostSql} from './chat-moderation.js';
import {participationSql,personalTextSql} from './role-profiles.js';
import {sweepVoiceObjects} from './voice-cleanup.js';
import {messageLabel} from '../stickers.js';

function compactPreview(value,limit){
  const chars=Array.from(value.replace(/\s+/gu,' ').trim());
  return chars.length>limit?chars.slice(0,limit-1).join('')+'…':chars.join('');
}

export function messagePreview(sender,room,excerpt){
  return {sender:compactPreview(sender||'Коллега',60),room:room===null?'':compactPreview(room||'Чат',60),
    text:compactPreview(messageLabel(excerpt||'')||'Вложение',120)};
}

export function unreadChatNotice(db,member,room,seq){
  return db.prepare(`SELECT n.kind,(p.active_format='brew' AND t.workspace='brew') AS brew_notice,t.title AS room_title,substr(m.body,1,160) AS excerpt,
    (SELECT name FROM members WHERE id=m.author) AS sender,
    EXISTS(SELECT 1 FROM settings WHERE id='push-preview/'||hex(p.id)) AS show_preview
    FROM messages m JOIN message_mentions n ON n.message_seq=m.seq
    JOIN members p ON p.id=n.member_id JOIN topics t ON t.id=m.topic_id
    WHERE p.id=? AND t.id=? AND m.seq=? AND n.read_at IS NULL AND ${chatRoomAccess} AND ${launcherNotification}`)
    .bind(member,room,seq).first();
}

function mentionSpans(body,raw){
  check(Array.isArray(raw)&&raw.length<=40,'В сообщении можно отметить до 40 раз.');
  let end=0;
  return raw.map(span=>{
    check(span&&typeof span.id==='string'&&span.id.length>0&&span.id.length<=200&&typeof span.label==='string'&&span.label.length>0&&span.label.length<=80,'Выберите сотрудника из списка под @.');
    const {start,label,id}=span;
    check(Number.isSafeInteger(start)&&start>=end&&body.startsWith('@'+label,start),'Отметка в тексте изменилась. Выберите сотрудника ещё раз.');
    end=start+1+label.length;
    return {start,id,label};
  });
}

export async function saveChatMessage(db,v,topic,token,body,material,raw,file=null,voice=null,parent=null,source=null,part=null){
  const personalText=topic.kind==='direct'&&!file&&!voice&&!material&&source===null&&!body.startsWith('[[sticker:')&&!raw.length;
  check(canParticipate(v)||personalText&&canDirectText(v),'Доступен только текст в личной переписке.',403);
  checkNewsWriter(topic,v);
  const publishing=isNewsDesk(topic);
  const storageId=publishing?announcementRoom:topic.id;
  const region=publishing?'both':topic.kind==='topic'?v.region:'global';
  if(parent!==null){
    check(Number.isSafeInteger(parent)&&parent>0,'Выберите сообщение для ответа.');
    check(await db.prepare('SELECT 1 FROM messages m WHERE seq=? AND topic_id=? AND '+cityMessage()).bind(parent,storageId,topic.region,v.region).first(),'Сообщение для ответа недоступно.',404);
  }
  if(part!==null)check(canDownloadWorkFiles(v)&&(parent!==null||source!==null),'Нужно выбрать доступное фото.',403);
  const label=part===null?'':photoLabel(await chatParts(db,parent??source),part);
  const albumHash=file?.album?.length>1?await albumSignature(file.album):null;
  const spans=mentionSpans(body,raw), encoded=JSON.stringify(spans);
  const lookup=()=>db.prepare(`SELECT m.seq,m.author,m.topic_id,m.lead_broadcast,m.region,m.body,m.material_id,m.mentions,
    (SELECT signature FROM board_entries WHERE id='chat-album:'||m.token AND kind='chat-album') AS album_signature,original.seq reply_to,COALESCE(NULLIF(reply.area,''),NULLIF(fw.area,'')) photo_part,CAST(fw.body AS INTEGER) forward_from,COALESCE(f.name,clip_file.name,device.title) AS file_name,COALESCE(f.digest,NULLIF(video.signature,''),json_extract(device.body,'$.digest')) digest,device.id device_id,json_extract(video.body,'$.duration_ms') video_duration,json_extract(video.body,'$.mime') video_mime,n.digest AS voice_digest,n.mime AS voice_mime,n.duration_ms
    FROM messages m ${replyJoin} ${forwardJoin} LEFT JOIN board_entries device ON device.id='device-file:'||m.token LEFT JOIN board_entries video ON video.id='direct-video:'||m.token LEFT JOIN board_uploads clip_file ON clip_file.entry_id=video.id AND clip_file.position=0 LEFT JOIN chat_files f ON f.message_seq=m.seq LEFT JOIN direct_voice_notes n ON n.message_seq=m.seq WHERE m.token=?`).bind(token).first();
  const match=row=>{
    check(row,'Переписка недоступна.',403);
    check((row.album_signature??null)===albumHash,'Набор фотографий уже отправлен с другим содержимым.',409);
    check((row.forward_from??null)===source,'Это сообщение уже отправлено с другим источником.',409);
    check(Boolean(row.device_id)===Boolean(file?.device),'Способ передачи файла изменился.',409);
    check(row.photo_part===(part===null?null:String(part)),'Это сообщение уже отправлено с другим фото.',409);
    check((row.reply_to??null)===parent,'Это сообщение уже отправлено с другим ответом.',409);
    check(row.video_duration===(file?.video?.duration_ms??null)&&row.video_mime===(file?.video?.mime??null),'Это сообщение уже отправлено с другим содержимым.',409);
    check(row.voice_digest===(voice?.digest??null)&&row.voice_mime===(voice?.mime??null)&&row.duration_ms===(voice?.duration_ms??null),
      'Это сообщение уже отправлено с другим содержимым.',409);
    const sameHistory=['both',region].includes(row.region)||movableTopic(topic)&&topic.region===v.region&&['kmv','domodedovo'].includes(row.region);
    check(row?.author===v.id&&row.topic_id===storageId&&Boolean(row.lead_broadcast)===publishing&&sameHistory&&row.body===body&&row.material_id===material&&row.mentions===encoded&&row.digest===(file?.digest??null)&&row.file_name===(file?.name??null),'Это сообщение уже отправлено с другим содержимым.',409);
    return {id:topic.id,seq:row.seq};
  };
  const existing=await lookup();
  if(existing){
    if(movableTopic(topic))await assertChatCanPost(db,v.id,topic,v.region);
    return match(existing);
  }
  check(!file?.retryOnly,'История изменилась. Обновите чат.',409);
  const ids=[...new Set(spans.map(s=>s.id))];
  if(ids.length){
    const people=await list(db.prepare(`SELECT p.id,p.name FROM members p JOIN topics t ON t.id=?
      WHERE p.id IN (SELECT value FROM json_each(?)) AND p.id<>? AND ${chatAudience}`).bind(storageId,JSON.stringify(ids),v.id));
    const bots=ids.some(id=>id.startsWith('assistant/'))?await list(roomBots(db,v.active_format,topic.id)):[];
    const names=new Map([...people,...bots].map(p=>[p.id,p.name]));
    check(spans.every(s=>names.get(s.id)===s.label),'Состав команды или имя изменились. Выберите сотрудника ещё раз.');
  }
  const [insert]=await db.batch([
    db.prepare(`INSERT OR IGNORE INTO messages(token,topic_id,author,body,material_id,created_at,region,mentions,lead_broadcast)
      SELECT ?,?,p.id,?,?,?,?,?,? FROM topics t JOIN members p ON p.id=? WHERE t.id=?
      AND NOT EXISTS(SELECT 1 FROM scheduled_direct_messages WHERE id=? AND cancelled_at=0)
      AND NOT EXISTS(SELECT 1 FROM messages WHERE token='scheduled:'||?)
      AND ${chatRoomAccess} AND (t.kind<>'topic' OR t.region IN ('both',?))
      AND ${publishing?`p.role=? AND COALESCE((SELECT version FROM role_profiles WHERE id=p.role),0)=?
        AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))
        AND EXISTS(SELECT 1 FROM topics dest WHERE dest.id=? AND dest.workspace=t.workspace AND dest.kind='topic' AND dest.region='both')`:'t.id<>?'}
      AND (? IS NULL OR EXISTS(SELECT 1 FROM messages m WHERE m.seq=? AND m.topic_id=? AND ${cityMessage()}))
      AND (${participationSql('p.id')} ${personalText?'OR '+personalTextSql:''}) AND ${mayPostSql('p.id','?')}
      AND p.active_format=? AND (t.kind<>'direct' OR EXISTS(SELECT 1 FROM members p WHERE p.id=CASE WHEN t.peer_a=? THEN t.peer_b ELSE t.peer_a END AND ${chatMember}))
      ${source===null?'':writeForwardGuard}
      ${file&&!file.device&&!file.video?`AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>(julianday('now')-2440587.5)*86400000)`:''}
      ${file?.album?`AND NOT EXISTS(SELECT 1 FROM json_each(?) a WHERE NOT EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=json_extract(a.value,'$.key') AND collect_after>(julianday('now')-2440587.5)*86400000))`:''}
      ${voice||file?.video?`AND t.kind='direct' AND EXISTS(SELECT 1 FROM members p WHERE p.id=CASE WHEN t.peer_a=? THEN t.peer_b ELSE t.peer_a END AND ${chatMember})
        AND EXISTS(SELECT 1 FROM voice_object_cleanup WHERE object_key=? AND collect_after>(julianday('now')-2440587.5)*86400000)`:''}
      AND NOT EXISTS(SELECT 1 FROM json_each(?) mention WHERE NOT EXISTS(
        SELECT 1 FROM members recipient WHERE recipient.id=json_extract(mention.value,'$.id') AND recipient.role NOT IN ('assistant','removed')) AND NOT EXISTS(SELECT 1 FROM assistant_grants g WHERE g.workspace=t.workspace AND 'assistant/'||g.id=json_extract(mention.value,'$.id') AND '🤖 '||g.name=json_extract(mention.value,'$.label') AND ${readableBot}))`)
      .bind(token,storageId,body,material,Date.now(),region,encoded,Number(publishing),v.id,topic.id,token,token,region,
        ...(publishing?[v.role,roleProfile(v).version,Number(v.is_owner),announcementRoom]:[announcementRoom]),parent,parent,storageId,topic.region,v.region,region,v.active_format,v.id,...(source===null?[]:[v.id,source,storageId]),...(file&&!file.device&&!file.video?[file.key]:[]),...(file?.album?[JSON.stringify(file.album)]:[]),...(voice||file?.video?[v.id,(voice||file).key]:[]),encoded),
    ...(file?.device?[storeDeviceManifest(db,token,file)]:[]),
    ...(file&&!file.device&&!file.storageId?[db.prepare(`INSERT INTO chat_files(message_seq,object_key,name,size,digest)
      SELECT seq,?,?,?,? FROM messages WHERE token=? AND changes()=1`).bind(file.key,file.name,file.size,file.digest,token)]:[]),
    ...(file?.video?[db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
      SELECT 'direct-video:'||token,'direct-video','',topic_id,'','',?,author,created_at,'ready',?,'brew' FROM messages WHERE token=? AND changes()=1`).bind(JSON.stringify(file.video),file.digest,token)]:[]),
    ...(file?.storageId?[db.prepare(`INSERT INTO board_uploads(id,entry_id,position,name,mime,size,object_key)
      SELECT ?,id,0,?,?,?,? FROM board_entries WHERE id='direct-video:'||? AND changes()=1`)
      .bind(file.storageId,file.name,file.video.mime,file.size,file.key,token)]:[]),
    ...(voice?[db.prepare(`INSERT INTO direct_voice_notes(message_seq,object_key,object_version,etag,mime,size,duration_ms,digest)
      SELECT seq,?,?,?,?,?,?,? FROM messages WHERE token=? AND changes()=1`)
      .bind(voice.key,voice.version,voice.etag,voice.mime,voice.size,voice.duration_ms,voice.digest,token)]:[]),
    ...(source===null?[]:[recordForward(db,token,source,part??'',label)]),
    ...(parent===null?[]:[recordReply(db,token,parent,part??'',label)]),
    recipientStatement(db,token,topic.kind),
    ...(albumHash?albumStatements(db,token,file.key,file.album,albumHash):[]),
    ...(file&&!file.device?[db.prepare('DELETE FROM voice_object_cleanup WHERE object_key=? AND EXISTS(SELECT 1 FROM chat_files WHERE object_key=?)').bind(file.key,file.key)]:[]),
    ...(voice?[db.prepare(`DELETE FROM voice_object_cleanup WHERE object_key=?
      AND EXISTS(SELECT 1 FROM direct_voice_notes WHERE object_key=?)`).bind(voice.key,voice.key)]:[]),
  ]);
  const saved=await lookup();
  if(!saved){
    await assertChatCanPost(db,v.id,topic,v.region);
    check(!await db.prepare(`SELECT 1 FROM scheduled_direct_messages WHERE id=? AND author=? AND cancelled_at=0
      UNION ALL SELECT 1 FROM messages WHERE token='scheduled:'||? AND author=?`).bind(token,v.id,token,v.id).first(),
      'Сообщение уже запланировано или отправлено. Проверьте чат и очередь.',409);
  }
  return {...match(saved),deliver:insert.meta.changes===1};

}

export async function editChatMessage(db,v,topic,b){
  checkNewsWriter(topic,v);
  const publishing=isNewsDesk(topic),storageId=publishing?announcementRoom:topic.id;
  const seq=Number(b.seq);check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const original=await db.prepare('SELECT author,created_at,body,mentions FROM messages m WHERE seq=? AND topic_id=? AND '+cityMessage()).bind(seq,storageId,topic.region,v.region).first();
  check(original,'Сообщение не найдено.',404);
  check(original.author===v.id,'Изменять можно только свои сообщения.',403);
  const now=Date.now();check(now-original.created_at<=messageEditWindow,messageEditHint,410);
  const body=(typeof b.body==='string'?b.body:'').trim();check(body&&body.length<=4000,'Введите текст сообщения.');
  const spans=mentionSpans(body,b.mentions??[]),encoded=JSON.stringify(spans),ids=[...new Set(spans.map(s=>s.id))];
  if(ids.length){
    const people=await list(db.prepare(`SELECT p.id,p.name FROM members p JOIN topics t ON t.id=?
      WHERE p.id IN (SELECT value FROM json_each(?)) AND p.id<>? AND ${chatAudience}`).bind(storageId,JSON.stringify(ids),v.id));
    const bots=ids.some(id=>id.startsWith('assistant/'))?await list(roomBots(db,v.active_format,topic.id)):[];
    const names=new Map([...people,...bots].map(p=>[p.id,p.name]));
    check(spans.every(s=>names.get(s.id)===s.label),'Состав команды или имя изменились. Выберите сотрудника ещё раз.');
  }
  const marker='message-edit-operation/'+crypto.randomUUID(),editMarker='message-edit/'+seq+'/'+now;
  const marked='EXISTS(SELECT 1 FROM settings WHERE id=?)';
  const named="EXISTS(SELECT 1 FROM json_each(m.mentions) s WHERE json_extract(s.value,'$.id')=p.id)";
  const eligible=`FROM messages m JOIN topics t ON t.id=m.topic_id CROSS JOIN members p
    WHERE m.seq=? AND p.id<>m.author AND ${chatRoomAccess} AND ${named} AND ${marked}`;
  const [updated,,,,,pending]=await db.batch([
    db.prepare(`UPDATE messages SET body=?,mentions=? WHERE seq=? AND topic_id=? AND author=? AND created_at>=?
      AND body=? AND mentions=? AND EXISTS(SELECT 1 FROM topics t JOIN members p ON p.id=?
        WHERE t.id=? AND p.active_format=? AND p.role=? AND COALESCE((SELECT version FROM role_profiles WHERE id=p.role),0)=?
        AND (?=0 OR EXISTS(SELECT 1 FROM settings WHERE id='owner/'||p.id))
        AND ${chatRoomAccess} AND ${participationSql('p.id')} AND ${mayPostSql('p.id','?')})`)
      .bind(body,encoded,seq,storageId,v.id,now-messageEditWindow,original.body,original.mentions,v.id,topic.id,v.active_format,v.role,roleProfile(v).version,Number(Boolean(v.is_owner)),v.region),
    db.prepare('INSERT INTO settings(id) SELECT ? WHERE changes()=1').bind(marker),
    // Capture only genuinely new recipients. Existing rows retain read state and
    // delivery history even after an @ is removed and subsequently added again.
    db.prepare(`INSERT INTO settings(id) SELECT ?||hex(p.id) ${eligible}
      AND NOT EXISTS(SELECT 1 FROM message_mentions n WHERE n.message_seq=m.seq AND n.member_id=p.id)
      AND NOT EXISTS(SELECT 1 FROM json_each(?) old WHERE json_extract(old.value,'$.id')=p.id)`)
      .bind(marker+'/notice/',seq,marker,original.mentions),
    db.prepare(`INSERT OR IGNORE INTO message_mentions(message_seq,member_id,kind,read_at)
      SELECT m.seq,p.id,'mention',CASE WHEN EXISTS(SELECT 1 FROM regional_reads r
        WHERE r.topic_id=m.topic_id AND r.member_id=p.id AND r.through_seq>=m.seq
          AND (r.region=${effectiveRegion} OR r.region='global' AND m.topic_id='${announcementRoom}')) THEN ? END ${eligible}`)
      .bind(now,seq,marker),
    db.prepare(`UPDATE message_mentions SET kind=CASE WHEN member_id IN(SELECT p.id ${eligible}) THEN 'mention' ELSE 'message' END
      WHERE message_seq=? AND ${marked}`).bind(seq,marker,seq,marker),
    db.prepare(`SELECT p.id FROM members p JOIN message_mentions n ON n.member_id=p.id
      WHERE n.message_seq=? AND n.read_at IS NULL AND EXISTS(SELECT 1 FROM settings WHERE id=?||hex(p.id))`)
      .bind(seq,marker+'/notice/'),
    db.prepare(`INSERT OR IGNORE INTO settings(id) SELECT 'chat-notice/'||CAST(? AS INTEGER)||'/'||hex(p.id)||'/'||CAST(? AS INTEGER)
      FROM members p WHERE EXISTS(SELECT 1 FROM settings WHERE id=?||hex(p.id))`).bind(seq,now,marker+'/notice/'),
    db.prepare("DELETE FROM settings WHERE id LIKE 'chat-notice/%' AND CAST(substr(id,-13) AS INTEGER)<?").bind(now-86400000),
    db.prepare('DELETE FROM settings WHERE id>=? AND id<?').bind(marker+'/notice/',marker+'/notice0'),
    db.prepare('INSERT OR IGNORE INTO settings(id) SELECT ? WHERE '+marked).bind(editMarker,marker),
    db.prepare("DELETE FROM settings WHERE id>=? AND id<? AND id<>? AND "+marked)
      .bind('message-edit/'+seq+'/', 'message-edit/'+seq+'0',editMarker,marker),
    db.prepare('DELETE FROM settings WHERE id=?').bind(marker)
  ]);
  check(updated.meta.changes===1,'Сообщение или права изменились. Обновите чат.',409);
  return {seq,edited_at:now,recipients:pending.results.map(row=>row.id)};
}

export async function deleteChatMessage(env,v,topic,b,ctx){
  checkNewsWriter(topic,v);
  const db=env.DB,publishing=isNewsDesk(topic),storageId=publishing?announcementRoom:topic.id;
  const seq=Number(b.seq);check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const marker='message-delete/'+seq+'/'+v.id;
  const original=await db.prepare('SELECT author,created_at,token FROM messages m WHERE seq=? AND topic_id=? AND '+cityMessage()).bind(seq,storageId,topic.region,v.region).first();
  async function cleanup(){
    const pending=sweepVoiceObjects(env).catch(()=>{});
    if(ctx?.waitUntil)ctx.waitUntil(pending);else await pending;
  }
  if(!original){
    check(await db.prepare('SELECT 1 FROM settings WHERE id=?').bind(marker).first(),'Сообщение не найдено.',404);
    await db.prepare("DELETE FROM settings WHERE id>=? AND id<?").bind('chat-notice/'+seq+'/', 'chat-notice/'+seq+'0').run();
    await cleanup();return {seq};
  }
  check(original.author===v.id,'Удалять можно только свои сообщения.',403);
  const now=Date.now();check(now-original.created_at<=120000,'Удалить сообщение можно в течение двух минут после отправки.',410);
  const marked='EXISTS(SELECT 1 FROM settings WHERE id=?)';
  const removed=(await db.batch([
    db.prepare(`INSERT OR IGNORE INTO settings(id) SELECT ? WHERE EXISTS(
      SELECT 1 FROM messages WHERE seq=? AND topic_id=? AND author=? AND created_at>=?)`)
      .bind(marker,seq,storageId,v.id,now-120000),
    db.prepare('INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT object_key,0 FROM chat_files WHERE message_seq=? AND '+marked).bind(seq,marker),
    db.prepare('DELETE FROM file_inspections WHERE object_key IN (SELECT object_key FROM chat_files WHERE message_seq=?) AND '+marked).bind(seq,marker),
    db.prepare("INSERT OR REPLACE INTO voice_object_cleanup(object_key,collect_after) SELECT f.object_key,0 FROM board_uploads f WHERE f.entry_id='chat-album:'||? AND "+marked).bind(original.token,marker),
    db.prepare("DELETE FROM file_inspections WHERE object_key IN(SELECT object_key FROM board_uploads WHERE entry_id='chat-album:'||?) AND "+marked).bind(original.token,marker),

    db.prepare(`DELETE FROM board_entries WHERE ${marked} AND (id IN ('chat-reply:'||?,'chat-forward:'||?,'device-file:'||?,'direct-video:'||?,'chat-album:'||?)
      OR (kind='chat-reply' AND branch=? AND body=?) OR (kind IN ('chat-unread','chat-reaction') AND branch=?))`)
      .bind(marker,original.token,original.token,original.token,original.token,original.token,storageId,String(seq),String(seq)),
    db.prepare('DELETE FROM messages WHERE seq=? AND topic_id=? AND author=? AND '+marked).bind(seq,storageId,v.id,marker)
  ])).at(-1);
  if(!removed.meta.changes){
    const gone=await db.prepare('SELECT 1 FROM settings WHERE id=? AND NOT EXISTS(SELECT 1 FROM messages WHERE seq=? AND topic_id=?)').bind(marker,seq,storageId).first();
    check(gone,'Время удаления истекло. Обновите чат.',410);
  }
  await db.prepare("DELETE FROM settings WHERE id>=? AND id<?").bind('chat-notice/'+seq+'/', 'chat-notice/'+seq+'0').run();
  await cleanup();return {seq};
}

const notificationJoins=` FROM message_mentions n JOIN members p ON p.id=n.member_id JOIN messages m ON m.seq=n.message_seq JOIN topics t ON t.id=m.topic_id
  WHERE p.id=? AND ${chatRoomAccess} AND ${launcherNotification}`;
const notificationFields=`SELECT m.seq,m.lead_broadcast,substr(COALESCE(NULLIF(m.body,''),(SELECT f.name FROM chat_files f WHERE f.message_seq=m.seq),m.body),1,240) AS body,m.created_at,t.id AS topic_id,${roomName} AS topic,
  COALESCE((SELECT name FROM members WHERE id=m.author),'Коллега') AS author,${effectiveRegion} AS region,${roomView} AS view,n.kind,COALESCE((SELECT MAX(CAST(substr(s.id,length('chat-notice/'||m.seq||'/'||hex(p.id)||'/')+1) AS INTEGER)) FROM settings s
    WHERE s.id>='chat-notice/'||m.seq||'/'||hex(p.id)||'/' AND s.id<'chat-notice/'||m.seq||'/'||hex(p.id)||'0'),0) AS notice_at`;

export async function notificationTarget(db,v,seq,all=false){
  check(Number.isSafeInteger(seq)&&seq>0,'Неизвестное сообщение.');
  const item=await db.prepare(`SELECT t.id AS topic_id,${effectiveRegion} AS region,${roomView} AS view`+notificationJoins+" AND m.seq=?"+(all?'':" AND n.kind='mention'")).bind(v.id,seq).first();
  check(item,'Сообщение не найдено.',404);
  return item.view==='topic'?{topic_id:item.topic_id,region:item.region}:item;
}
export function mentionPageStatements(db,v,cursor,all,limit){
  const filter=notificationJoins+" AND n.read_at IS NULL"+(all?'':" AND n.kind='mention'");
  // Count both categories over the complete accessible feed, before the
  // cursor. Historical announcements without a broadcast flag remain chat.
  const broadcast=`t.id='${announcementRoom}' AND m.lead_broadcast=1`;
  const totals=all?`,COUNT(CASE WHEN ${broadcast} THEN 1 END) AS news_unread,
    COUNT(CASE WHEN NOT (${broadcast}) AND ${effectiveRegion}='domodedovo' THEN 1 END) AS domodedovo,
    COUNT(CASE WHEN NOT (${broadcast}) AND ${effectiveRegion}='kmv' THEN 1 END) AS kmv`:'';
  return [db.prepare('SELECT COUNT(*) AS total'+totals+filter).bind(v.id),
    db.prepare(notificationFields+filter+' AND n.message_seq<? ORDER BY n.message_seq DESC LIMIT ?').bind(v.id,cursor,limit)];
}
export async function mentionFeed(db,v,before,all=false){
  const cursor=Number(before||Number.MAX_SAFE_INTEGER);check(Number.isSafeInteger(cursor)&&cursor>0,'Неизвестная страница.');
  const [count,page,latest]=await db.batch([...mentionPageStatements(db,v,cursor,all,31),
    ...(all&&!before?[db.prepare(notificationFields+notificationJoins+' ORDER BY n.message_seq DESC LIMIT 1').bind(v.id)]:[])
  ]);
  const rows=page.results;
  const {total,news_unread,domodedovo,kmv}=count.results[0];
  const breakdown=all?{news_unread,chat_unread:total-news_unread,
    chat_regions:{domodedovo,kmv,shared:total-news_unread-domodedovo-kmv}}:{};
  return {total,...breakdown,items:rows.slice(0,30),cursor:rows.length>30?rows[29].seq:null,...(latest?{latest:latest.results[0]||null}:{})};
}

export async function launcherBadge(db,v){
  // Match system delivery exactly: every unmuted room plus named mentions in
  // muted rooms. A direct @mention is still one launcher item.
  const row=await db.prepare(`SELECT COUNT(DISTINCT m.seq) AS total${notificationJoins} AND n.read_at IS NULL`).bind(v.id).first();
  return Number(row?.total||0);
}

// Reconcile only notifications already shown by this device's service worker.
// Returning array indexes avoids exposing message text or room membership. A failed
// request is fail-open in the client: no notification is closed without this answer.
export async function reconcileChatNotifications(db,v,b){
  check(Object.keys(b).length===1&&Array.isArray(b.notifications)&&b.notifications.length<=100,'Обновите список уведомлений.');
  const notifications=b.notifications.map(item=>{
    check(item&&typeof item==='object'&&!Array.isArray(item)&&Object.keys(item).every(key=>['seq','room'].includes(key)),'Проверьте уведомление.');
    check(Number.isSafeInteger(item.seq)&&item.seq>0,'Проверьте уведомление.');
    const room=str(item.room,100);
    return {seq:item.seq,room};
  });
  if(!notifications.length)return {keep:[]};
  const rows=await list(db.prepare(`SELECT requested.key AS id FROM json_each(?) requested
    CROSS JOIN messages m ON m.seq=CAST(json_extract(requested.value,'$.seq') AS INTEGER)
    CROSS JOIN message_mentions n ON n.message_seq=m.seq JOIN members p ON p.id=n.member_id
    JOIN topics t ON t.id=m.topic_id
    WHERE p.id=? AND t.id=json_extract(requested.value,'$.room')
      AND n.read_at IS NULL AND ${chatRoomAccess} AND ${launcherNotification} ORDER BY requested.key`)
    .bind(JSON.stringify(notifications),v.id));
  return {keep:rows.map(row=>Number(row.id))};
}

export async function readMention(db,v,b){
  check(Number.isSafeInteger(b.seq)&&b.seq>0,'Неизвестное сообщение.');
  await db.prepare(`UPDATE message_mentions SET read_at=? WHERE member_id=? AND message_seq=? AND read_at IS NULL AND EXISTS(
    SELECT 1 FROM messages m JOIN topics t ON t.id=m.topic_id JOIN members p ON p.id=message_mentions.member_id
    WHERE m.seq=message_mentions.message_seq AND ${chatRoomAccess})`).bind(Date.now(),v.id,b.seq).run();
  return {};
}
