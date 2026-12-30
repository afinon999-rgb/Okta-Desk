import {roomPurpose} from '../topics.js';
import {ChatTopicMenu} from './chat-topic-menu.jsx';
import React,{useState} from 'react';
import {Pin,BellOff} from 'lucide-react';
import {areas,cafeDay} from '../shared.js';
import {announcementRoom} from '../broadcast.js';
import {useChatDraft} from './chat-draft.js';
import {goto} from './navigation.js';
import {useTopicPress} from './topic-press.js';
import {Avatar,TopicIcon} from './ui.jsx';

const clock=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const shortDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'Europe/Moscow'});
const fullDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});

export const ChatListRow=React.memo(function ChatListRow({topic,readAll,viewer,region,active,actor,refresh,refreshActivity,onOpen,childUnread=0,childMention=false,data}) {
  const [menu,setMenu]=useState(false);
  const press=useTopicPress(()=>{goto('topics',topic.id,'',region);onOpen?.();},()=>setMenu(true));
  const {current:saved}=useChatDraft(viewer,topic,region,actor?.active_format);
  const draft=topic.id===announcementRoom?'':saved.text.trim()||saved.fileHint?.name||(saved.material?'Материал':saved.replyRef?'Ответ':'');
  const direct=topic.kind==='direct',group=topic.kind==='private_group',nested=topic.kind==='group_topic', unread=(Number(topic.unread)||0)+childUnread;
  const stamp=topic.last_at,purpose=roomPurpose(topic.id);
  const summary=topic.last_body||topic.description||(direct?'Личная переписка':nested?'Тема группы':areas[topic.area]);
  return <><button type="button" {...press} className={'topic-row chat-list-row topic-press-target'+(active?' active':'')} aria-current={active?'page':undefined}>
    <span className="chat-row-icon">{direct?<Avatar chat id={topic.peer_id} version={topic.peer_avatar_version} name={topic.title}/>:group?<Avatar kind="group" id={topic.id} version={topic.avatar_version} name={topic.title}/>:<TopicIcon topic={topic}/>}
      {unread>0&&<i className="group-unread-dot" aria-hidden="true"/>}</span>
    <span className="chat-list-lines">
      <span className="chat-list-line">
        <strong className="chat-list-title">{topic.title}</strong>
        {stamp>0&&<time dateTime={new Date(stamp).toISOString()} title={fullDate.format(stamp)}>
          {cafeDay(stamp)===cafeDay()?clock.format(stamp):shortDate.format(stamp)}
        </time>}
      </span>
      <span className="chat-list-line">
        <span className="chat-list-preview">{purpose&&purpose+' · '}{draft?<><em className="draft-label">Черновик</em> · {draft}</>:summary}</span>
        {(topic.personal_pinned||!!topic.pinned)&&<Pin className="chat-list-pin" size={13} role="img" aria-label="Закреплено"/>}
        {topic.muted&&<BellOff className="chat-muted-indicator" size={16} role="img" aria-label="Без звука"/>}
        {(!!topic.unread_mention||childMention)&&<span className="chat-mention-mark" role="img" aria-label="Вас упомянули">@</span>}
        {unread>0&&<span className="unread" aria-label={'Непрочитанных сообщений '+unread}>{unread>99?'99+':unread}</span>}
      </span>
    </span>
  </button>{menu&&<ChatTopicMenu readAll={readAll} refreshActivity={refreshActivity} data={data} viewer={actor} topic={topic} region={region} refresh={refresh} close={()=>setMenu(false)}/>}</>;
});
