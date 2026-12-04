import {ChatTopicMenu} from './chat-topic-menu.jsx';
import React,{useCallback,useEffect,useRef,useState,useSyncExternalStore} from 'react';
import {Pin} from 'lucide-react';
import {areas,cafeDay} from '../shared.js';
import {announcementRoom} from '../broadcast.js';
import {draftKey,readDraft,watchDraft} from './drafts.js';
import {goto} from './navigation.js';
import {appleTouchBrowser} from './apple-chat-back.js';
import {Avatar,TopicIcon} from './ui.jsx';

const clock=new Intl.DateTimeFormat('ru-RU',{hour:'2-digit',minute:'2-digit',timeZone:'Europe/Moscow'});
const shortDate=new Intl.DateTimeFormat('ru-RU',{day:'numeric',month:'short',timeZone:'Europe/Moscow'});
const fullDate=new Intl.DateTimeFormat('ru-RU',{dateStyle:'short',timeStyle:'short',timeZone:'Europe/Moscow'});

export const ChatListRow=React.memo(function ChatListRow({topic,viewer,region,active,actor,refresh}) {
  const tap=useRef(null);
  const [menu,setMenu]=useState(false);
  const press=useRef(null),suppress=useRef(false);
  function stopPress(){clearTimeout(press.current?.timer);press.current=null;}
  useEffect(()=>stopPress,[]);
  function showMenu(){stopPress();tap.current=null;suppress.current=true;setMenu(true);}
  function startPress(e){
    suppress.current=false;if(e.pointerType==='mouse'||!e.isPrimary)return;
    stopPress();press.current={x:e.clientX,y:e.clientY,timer:setTimeout(showMenu,550)};
  }
  function movePress(e){if(press.current&&Math.hypot(e.clientX-press.current.x,e.clientY-press.current.y)>8)stopPress();}
  const open=()=>{if(!menu&&!suppress.current)goto('topics',topic.id);};
  function startTap(event) {
    tap.current=null;
    if (!appleTouchBrowser() || event.touches.length!==1) return;
    const finger=event.touches[0];
    tap.current={id:finger.identifier,x:finger.clientX,y:finger.clientY,at:event.timeStamp};
  }
  function sameFinger(finger) {
    const start=tap.current;
    return start && finger && finger.identifier===start.id &&
      Math.hypot(finger.clientX-start.x,finger.clientY-start.y)<=8;
  }
  function moveTap(event) {
    if (event.touches.length!==1 || !sameFinger(event.touches[0])) tap.current=null;
  }
  function finishTap(event) {
    // Releasing a held row must not generate a mouse press on the new dialog.
    if (suppress.current) {
      if (event.cancelable) event.preventDefault();
      tap.current=null;
      return;
    }
    // Safari can deliver a stationary touch to the button without synthesizing click.
    const finger=event.changedTouches[0];
    const completed=!event.touches.length && !event.defaultPrevented && event.cancelable &&
      sameFinger(finger) && event.timeStamp-tap.current.at<600 &&
      event.currentTarget.contains(document.elementFromPoint(finger.clientX,finger.clientY));
    tap.current=null;
    if (!completed) return;
    event.preventDefault();
    open();
  }
  const key=draftKey(viewer,topic.id,region);
  const subscribe=useCallback(notify=>watchDraft(key,notify),[key]);
  const saved=useSyncExternalStore(subscribe,()=>readDraft(key));
  const draft=topic.id===announcementRoom?'':saved.text.trim()||saved.fileHint?.name||(saved.material?'Материал':'');
  const direct=topic.kind==='direct', unread=Number(topic.unread)||0;
  const stamp=topic.last_at;
  const summary=topic.last_body||topic.description||(direct?'Личная переписка':areas[topic.area]);
  return <><button type="button" aria-haspopup="dialog" onPointerDown={startPress} onPointerMove={movePress} onPointerUp={stopPress} onPointerCancel={stopPress} onPointerLeave={stopPress} onKeyDown={e=>{if(e.key==='ContextMenu'||e.shiftKey&&e.key==='F10'){e.preventDefault();showMenu();}}} className={'topic-row chat-list-row'+(active?' active':'')} aria-current={active?'page':undefined}
    onClick={open} onTouchStart={startTap} onTouchMove={moveTap} onTouchEnd={finishTap}
    onTouchCancel={()=>{tap.current=null;}} onContextMenu={e=>{e.preventDefault();showMenu();}}>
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
        {(topic.personal_pinned||!!topic.pinned)&&<Pin className="chat-list-pin" size={13} role="img" aria-label="Закреплено"/>}
        {unread>0&&<span className="unread" aria-label={'Непрочитанных сообщений '+unread}>{unread>99?'99+':unread}</span>}
      </span>
    </span>
  </button>{menu&&<ChatTopicMenu viewer={actor} topic={topic} region={region} refresh={refresh} close={()=>{setMenu(false);suppress.current=false;}}/>}</>;
});
