import React,{useCallback,useSyncExternalStore} from 'react';
import {Pin} from 'lucide-react';
import {areas,cafeDay} from '../shared.js';
import {announcementRoom} from '../broadcast.js';
import {draftKey,readDraft,watchDraft} from './drafts.js';
import {goto} from './navigation.js';
import {Avatar,TopicIcon} from './ui.jsx';

const clock=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const shortDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'Europe/Moscow'});
const fullDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});

export const ChatListRow=React.memo(function ChatListRow({topic,viewer,region,active}) {
  const key=draftKey(viewer,topic.id,region);
  const subscribe=useCallback(notify=>watchDraft(key,notify),[key]);
  const saved=useSyncExternalStore(subscribe,()=>readDraft(key));
  const draft=topic.id===announcementRoom?'':saved.text.trim()||saved.fileHint?.name||(saved.material?'Материал':'');
  const direct=topic.kind==='direct', unread=Number(topic.unread)||0;
  const stamp=topic.last_at;
  const summary=topic.last_body||topic.description||(direct?'Личная переписка':areas[topic.area]);
  return <button type="button" className={'topic-row chat-list-row'+(active?' active':'')} aria-current={active?'page':undefined} onClick={()=>goto('topics',topic.id)}>
    {direct?<Avatar name={topic.title}/>:<TopicIcon topic={topic}/>}
    <span className="chat-list-lines">
      <span className="chat-list-line">
        <strong className="chat-list-title">{topic.title}</strong>
        {stamp>0&&<time dateTime={new Date(stamp).toISOString()} title={fullDate.format(stamp)}>
          {cafeDay(stamp)===cafeDay()?clock.format(stamp):shortDate.format(stamp)}
        </time>}
      </span>
      <span className="chat-list-line">
        <span className="chat-list-preview">{draft?<><em className="draft-label">Черновик</em> · {draft}</>:summary}</span>
        {!!topic.pinned&&<Pin className="chat-list-pin" size={13} role="img" aria-label="Закреплено"/>}
        {unread>0&&<span className="unread" aria-label={'Непрочитанных сообщений '+unread}>{unread>99?'99+':unread}</span>}
      </span>
    </span>
  </button>;
});
