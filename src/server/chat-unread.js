import {check} from './common.js';
import {accessibleTopic,chatRoomAccess,unreadKey} from './conversations.js';
import {cityMessage,roomMessageView} from './news-access.js';

// A move changes the city of one history, never a pair of regional histories.
// The first statement must immediately follow the guarded UPDATE of that topic.
export function moveReadingState(db,topic,destination){
  const guard='topic-move/'+crypto.randomUUID();
  const won='EXISTS(SELECT 1 FROM settings WHERE id=?)';
  const {id,region,workspace}=topic;
  return [
    db.prepare(`INSERT INTO settings(id) SELECT ? WHERE changes()=1 AND EXISTS(
      SELECT 1 FROM topics WHERE id=? AND workspace=? AND region=? AND kind='topic' AND department_access IS NULL)`)
      .bind(guard,id,workspace,destination),
    // Earlier versions could leave a cursor in either city. Keep the highest
    // confirmed boundary per reader, including receipts for a since-deleted
    // message. Neither foreign sequences nor global bulletin receipts qualify.
    db.prepare(`INSERT INTO regional_reads(topic_id,member_id,region,through_seq)
      SELECT ?,r.member_id,?,MAX(CASE WHEN m.topic_id=? OR
        (m.seq IS NULL AND EXISTS(SELECT 1 FROM settings
          WHERE id>='message-delete/'||r.through_seq||'/' AND id<'message-delete/'||r.through_seq||'0'))
        THEN r.through_seq ELSE 0 END)
      FROM (SELECT member_id,through_seq FROM regional_reads WHERE topic_id=? AND region IN (?,?)
        UNION ALL SELECT member_id,through_seq FROM reads WHERE topic_id=?) r
      LEFT JOIN messages m ON m.seq=r.through_seq
      WHERE ${won} GROUP BY r.member_id
      ON CONFLICT(topic_id,member_id,region) DO UPDATE SET through_seq=excluded.through_seq`)
      .bind(id,destination,id,id,region,destination,id,guard),
    db.prepare(`DELETE FROM regional_reads WHERE topic_id=? AND region=? AND ${won}`).bind(id,region,guard),
    // Only the current city's live marker is authoritative. Clearing a marker
    // before a move must also supersede a forgotten copy in the destination.
    db.prepare(`DELETE FROM board_entries WHERE kind='chat-unread' AND area=? AND day IN (?,?)
      AND (day<>? OR id<>${unreadKey('author','area','day')} OR NOT EXISTS(
        SELECT 1 FROM messages m WHERE m.topic_id=? AND m.seq=CAST(board_entries.branch AS INTEGER)))
      AND ${won}`).bind(id,region,destination,region,id,guard),
    // Rotate signatures even for a round trip to the original city, so an
    // acknowledgement delayed in another tab cannot consume this marker.
    db.prepare(`UPDATE board_entries SET id=${unreadKey('author','area','?')},day=?,workspace=?,signature=lower(hex(randomblob(16)))
      WHERE kind='chat-unread' AND area=? AND day=? AND ${won}`).bind(destination,destination,workspace,id,region,guard),
    // A queued message was authorized for the previous audience alone.
    db.prepare(`UPDATE scheduled_direct_messages SET body='',cancelled_at=?,due_at=max(due_at,?)
      WHERE topic_id=? AND cancelled_at=0 AND ${won}`).bind(Date.now(),Date.now()+86400000,id,guard),
    db.prepare('DELETE FROM settings WHERE id=?').bind(guard)
  ];
}

// A marker identifies a single message. It never rewinds the delivered/read
// cursor or changes the shared notification ledger. The signature makes a
// delayed receipt from a different visit harmless after a second marking.
export async function markUnread(db,v,{topic_id,seq,enabled}){
  check(Number.isSafeInteger(seq)&&seq>0&&typeof enabled==='boolean','Выберите сообщение.');
  const topic=await accessibleTopic(db,topic_id,v),view=roomMessageView(topic);
  const scope=topic.kind==='topic'?v.region:'global';
  const visible=` FROM topics t JOIN members p ON p.id=? AND p.active_format=?
    JOIN messages m ON m.topic_id=? AND m.seq=? WHERE t.id=? AND ${chatRoomAccess}
      AND (t.kind<>'topic' OR t.region IN ('both',?)) AND ${cityMessage('t.region')}${view.filter}`;
  const args=[v.id,v.active_format,view.id,seq,topic.id,v.region,v.region];
  const signature=crypto.randomUUID();
  const write=enabled?db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
    SELECT ${unreadKey('p.id','t.id','?')},'chat-unread',t.id,CAST(m.seq AS TEXT),?,'','',p.id,?,'ready',?,t.workspace${visible}
    ON CONFLICT(id) DO UPDATE SET branch=excluded.branch,signature=excluded.signature,created_at=excluded.created_at`)
    .bind(scope,scope,Date.now(),signature,...args):
    db.prepare(`DELETE FROM board_entries WHERE id=${unreadKey('?','?','?')} AND branch=? AND EXISTS (SELECT 1${visible})`)
      .bind(v.id,scope,topic.id,String(seq),...args);
  const [allowed]=await db.batch([db.prepare('SELECT 1'+visible).bind(...args),write]);
  check(allowed.results.length,'Сообщение недоступно.',404);
  return {marker:enabled?{seq,signature}:null};
}

export async function firstUnread(db,v,topic){
  const view=roomMessageView(topic),scope=topic.kind==='topic'?v.region:'global';
  const match=`m.topic_id=? AND ${cityMessage()}${view.filter}`;
  const args=[view.id,topic.region,v.region];
  const [personal,natural]=await db.batch([
    db.prepare(`SELECT m.seq,e.signature FROM board_entries e JOIN messages m ON m.seq=CAST(e.branch AS INTEGER)
      WHERE e.id=${unreadKey('?','?','?')} AND e.kind='chat-unread' AND e.author=? AND ${match}`)
      .bind(v.id,scope,topic.id,v.id,...args),
    db.prepare(`SELECT m.seq FROM messages m WHERE ${match} AND m.author<>? AND m.seq>?
      AND (m.lead_broadcast=0 OR m.seq>COALESCE((SELECT through_seq FROM regional_reads
      WHERE topic_id=m.topic_id AND member_id=? AND region='global'),0)) ORDER BY m.seq LIMIT 1`)
      .bind(...args,v.id,topic.read_through,v.id)
  ]);
  const marker=personal.results[0]||null,seq=natural.results[0]?.seq;
  return {first_unread:marker&&(!seq||marker.seq<seq)?marker.seq:seq||null,marker};
}
