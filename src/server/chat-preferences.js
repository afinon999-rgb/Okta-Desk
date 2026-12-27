import {check} from './common.js';
import {accessibleTopic} from './conversations.js';
import {commonChatId} from '../topics.js';
import {newsDesk,announcementRoom} from '../broadcast.js';

export const notificationAllowed=(member,topic)=>`NOT EXISTS(SELECT 1 FROM settings WHERE id='chat-muted/'||hex(${member})||'/'||${topic})`;
export function topicPreferencesStatement(db,id){
  return db.prepare(`WITH who(s) AS (SELECT hex(?)) SELECT substr(id,length('chat-muted/')+length(s)+2) topic,'muted' flag
    FROM settings,who WHERE id>='chat-muted/'||s||'/' AND id<'chat-muted/'||s||'0'
    UNION ALL SELECT substr(id,length('chat-pinned/')+length(s)+2),'pinned' FROM settings,who
    WHERE id>='chat-pinned/'||s||'/' AND id<'chat-pinned/'||s||'0'
    UNION ALL SELECT '${commonChatId}','hidden' FROM settings,who WHERE id='chat-hidden/'||s||'/${commonChatId}'
    UNION ALL SELECT substr(id,length('archive-news-topic/')+1),'archived' FROM settings WHERE id IN ('archive-news-topic/${announcementRoom}','archive-news-topic/${newsDesk}')`).bind(id);
}
export function applyPreferences(topics,preferences){
  const lookup=new Map();
  for(const {topic,flag} of preferences){
    if(!lookup.has(topic))lookup.set(topic,{});
    lookup.get(topic)[flag]=true;
  }
  return topics.map(topic=>({...topic,personal_pinned:!!lookup.get(topic.id)?.pinned,
    personal_hidden:!!lookup.get(topic.id)?.hidden,
    ...lookup.get(topic.id)?.archived&&{archived:true},muted:!!lookup.get(topic.id===newsDesk?announcementRoom:topic.id)?.muted})).sort((a,b)=>Number(b.personal_pinned)-Number(a.personal_pinned));
}
export async function setTopicPreference(db,v,b){
  const topic=await accessibleTopic(db,b.topic,v);
  check((['pinned','muted'].includes(b.flag)||b.flag==='hidden'&&topic.id===commonChatId)&&typeof b.enabled==='boolean','Проверьте настройку темы.');
  const id=topic.id===newsDesk&&b.flag==='muted'?announcementRoom:topic.id;
  const key="'chat-"+b.flag+"/'||hex(?)||'/'||?";
  const live=b.enabled&&id===commonChatId?" WHERE EXISTS(SELECT 1 FROM topics WHERE id=? AND kind='topic')":'';
  await db.prepare(b.enabled?'INSERT OR IGNORE INTO settings(id) SELECT '+key+live:'DELETE FROM settings WHERE id='+key).bind(v.id,id,...(live?[id]:[])).run();
  return {enabled:b.enabled};
}
