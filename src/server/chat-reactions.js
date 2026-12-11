import {announcementRoom,newsDesk} from '../broadcast.js';
import {reactionNames} from '../topics.js';
import {check,sha256} from './common.js';
import {accessibleTopic,brewMember,roomAccess} from './conversations.js';
import {assertChatCanPost,mayPostSql} from './chat-moderation.js';
import {cityMessage} from './news-access.js';
import {participationSql} from './role-profiles.js';

const target=` FROM topics t JOIN members p ON p.id=?
  JOIN messages m ON m.topic_id=CASE WHEN t.id='${newsDesk}' THEN '${announcementRoom}' ELSE t.id END
  WHERE t.id=? AND m.seq=? AND t.workspace='brew' AND p.active_format=t.workspace AND ${brewMember}
  AND ${roomAccess} AND (t.kind<>'topic' OR t.region IN ('both',?))
  AND (t.id<>'${newsDesk}' OR m.lead_broadcast=1) AND ${cityMessage('t.region')}
  AND ${participationSql('p.id')} AND ${mayPostSql('p.id','?')}`;

function counts(db,viewer,seqs){
  return db.prepare(`SELECT branch,body AS emoji,COUNT(*) AS count,MAX(author=?) AS mine FROM board_entries
    WHERE kind='chat-reaction' AND branch IN (SELECT value FROM json_each(?)) AND workspace=?
    GROUP BY branch,body ORDER BY count DESC,body`).bind(viewer.id,JSON.stringify(seqs.map(String)),viewer.active_format);
}
function grouped(rows){
  const groups=new Map();
  for(const {branch,emoji,count,mine} of rows){
    const seq=Number(branch);
    if(!groups.has(seq))groups.set(seq,[]);
    groups.get(seq).push({emoji,count,mine:Boolean(mine)});
  }
  return groups;
}
export async function withReactions(db,viewer,messages){
  if(!messages.length)return messages;
  const rows=await counts(db,viewer,messages.map(m=>m.seq)).all();
  const byMessage=grouped(rows.results);
  return messages.map(m=>byMessage.has(m.seq)?{...m,reactions:byMessage.get(m.seq)}:m);
}

export async function setReaction(db,viewer,{topic_id,seq,emoji}){
  check(Number.isSafeInteger(seq)&&seq>0,'Выберите сообщение.');
  check(emoji===null||reactionNames.has(emoji),'Выберите реакцию из палитры.');
  const topic=await accessibleTopic(db,topic_id,viewer);
  await assertChatCanPost(db,viewer.id,topic,viewer.region);
  const id='chat-reaction:'+seq+':'+await sha256(viewer.id);
  const args=[viewer.id,topic.id,seq,viewer.region,viewer.region,viewer.region];
  // The target, membership and mute are checked in the same transaction as the write.
  // An explicit choice (or null) keeps a retry from toggling a reaction twice.
  const mutation=emoji===null
    ?db.prepare('DELETE FROM board_entries WHERE id=? AND EXISTS(SELECT 1'+target+')').bind(id,...args)
    :db.prepare(`INSERT INTO board_entries(id,kind,area,branch,day,title,body,author,created_at,status,signature,workspace)
       SELECT ?,'chat-reaction','',CAST(m.seq AS TEXT),'','',?,p.id,?,'ready','',t.workspace`+target+
       ' ON CONFLICT(id) DO UPDATE SET body=excluded.body').bind(id,emoji,Date.now(),...args);
  const [allowed,,current]=await db.batch([db.prepare('SELECT 1'+target).bind(...args),mutation,counts(db,viewer,[seq])]);
  check(allowed.results.length,'Сообщение недоступно для реакции.',404);
  return {seq,reactions:grouped(current.results).get(seq)||[]};
}
