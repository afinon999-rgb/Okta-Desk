import {check} from './common.js';
import {accessibleTopic,chatRoomAccess,unreadKey} from './conversations.js';
import {cityMessage,roomMessageView} from './news-access.js';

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
