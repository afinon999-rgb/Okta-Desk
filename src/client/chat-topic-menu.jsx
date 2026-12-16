import React,{useEffect,useRef,useState} from 'react';
import {Bell,BellOff,Pin,PinOff,Trash2,LoaderCircle,Users} from 'lucide-react';
import {api,Dialog,FormError} from './ui.jsx';
import {GroupMembers} from './group-members.jsx';
import {groupRoster,canInviteGroup} from './group-members.js';
import {GroupForm} from './direct-chats.jsx';
import {ChatRemoval} from './chat-removal.jsx';
import {canDo,isLeader} from '../roles.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {commonChatId} from '../topics.js';
import {appleTouchBrowser} from './apple-chat-back.js';
import {watchAppleTopicMenuTap} from './apple-topic-menu-tap.js';
import {releaseTopicGesture} from './topic-gesture-guard.js';
import {goto} from './navigation.js';
export function ChatTopicMenu({topic,viewer,region,refresh,close,data}){
  useEffect(()=>()=>releaseTopicGesture(),[]);
  const [participants,setParticipants]=useState(false),[inviting,setInviting]=useState(false);
  const parent=topic.kind==='group_topic'?data?.rooms.find(room=>room.id===topic.parent_id&&room.kind==='private_group'):topic;
  const people=data?.chat_members||[];
  const hasRoster=groupRoster(topic,viewer,people).length>0;
  const [remove,setRemove]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const surface=useRef(null),state=useRef(null),requestLock=useRef(false);state.current={busy,close};
  useEffect(()=>{
    if(!appleTouchBrowser()||!surface.current)return;
    return watchAppleTopicMenuTap(surface.current,{available:()=>!state.current.busy&&!requestLock.current,backdrop:()=>state.current.close()});
  },[remove,participants,inviting]);
  async function change(flag,enabled){
    if(requestLock.current)return;requestLock.current=true;setBusy(true);setError('');
    try{await api('topic/preference?region='+(region==='global'?'kmv':region),{topic:topic.id,flag,enabled});await refresh();close();}
    catch(e){setError(e.message);}finally{requestLock.current=false;setBusy(false);}
  }
  async function toggleGroupPin(){
    if(requestLock.current)return;requestLock.current=true;setBusy(true);setError('');
    try{await api('group-topic/pin',{id:topic.id,pinned:!topic.pinned});await refresh();close();}
    catch(e){setError(e.message);}finally{requestLock.current=false;setBusy(false);}
  }
  const system=[announcementRoom,newsDesk].includes(topic.id);
  async function archive(){
    if(requestLock.current)return;requestLock.current=true;setBusy(true);setError('');
    try{await api('topic/archive-news',{id:topic.id,archived:!topic.archived});await refresh();close();}
    catch(e){setError(e.message);}finally{requestLock.current=false;setBusy(false);}
  }
  if(inviting&&parent&&hasRoster&&canInviteGroup(parent,viewer))return <GroupForm data={data} topic={parent} refresh={refresh} close={close}/>;
  if(participants&&hasRoster)return <Dialog title={topic.kind==='group_topic'?topic.parent_title:topic.title} onClose={close}>
    <GroupMembers topic={topic} viewer={viewer} people={people} refresh={refresh}/>
    {canInviteGroup(parent,viewer)&&<button type="button" className="button secondary" onClick={()=>setInviting(true)}>Добавить участников</button>}
  </Dialog>;
  if(remove&&system)return <Dialog title={topic.archived?'Вернуть тему в чаты?':'Убрать тему из списка чатов команды?'} onClose={close}>
    <p>Новости по-прежнему будут доступны на главной. Руководитель может вернуть тему в список.</p><FormError message={error}/>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button><button className="button primary" disabled={busy} onClick={archive}>{topic.archived?'Вернуть':'Убрать тему'}</button></div></Dialog>;
  if(remove)return <ChatRemoval topic={topic} region={region==='global'?'kmv':region} through={topic.last_seq||0} onClose={close} onDone={()=>{close();refresh();if(topic.kind==='group_topic')goto('topics',topic.parent_id);}}/>;
  const PinIcon=topic.personal_pinned?PinOff:Pin,GroupPinIcon=topic.pinned?PinOff:Pin, BellIcon=topic.muted?Bell:BellOff;
  const nested=topic.kind==='group_topic';
  const canRemove=topic.kind==='direct'||topic.kind==='private_group'&&topic.group_creator===viewer.id
    ||nested&&(topic.topic_creator===viewer.id||topic.group_creator===viewer.id)
    ||viewer.active_format==='brew'&&topic.id!==commonChatId&&!['private_group','group_topic'].includes(topic.kind)&&isLeader(viewer)&&canDo(viewer,'topics.delete');
  return <Dialog title={topic.title} onClose={()=>{if(!busy&&!requestLock.current)close();}} busy={busy} surfaceRef={surface} className="chat-topic-menu">{busy&&<LoaderCircle className="spin topic-menu-busy" size={14} aria-label="Выполняем действие"/>}<div className="menu-list ops-topic-menu">
    {hasRoster&&<button type="button" disabled={busy} onClick={()=>setParticipants(true)}><Users size={18}/>Участники группы</button>}
    {nested&&topic.group_creator===viewer.id&&<button type="button" disabled={busy} onClick={toggleGroupPin}><GroupPinIcon size={18}/>{topic.pinned?'Открепить в группе':'Закрепить в группе'}</button>}
    <button type="button" disabled={busy} onClick={()=>change('pinned',!topic.personal_pinned)}><PinIcon size={18}/>{topic.personal_pinned?'Открепить у меня':'Закрепить у меня'}</button>
    <button type="button" disabled={busy} onClick={()=>change('muted',!topic.muted)}><BellIcon size={18}/>{topic.muted?'Включить звук и уведомления':'Без звука'}</button>
    <p className="muted">Режим действует бессрочно. Если вас отметят через @, уведомление придёт со звуком.</p>
    {canRemove&&<button type="button" className="danger" disabled={busy} onClick={()=>setRemove(true)}><Trash2 size={18}/>{topic.kind==='direct'?'Скрыть у меня':topic.kind==='private_group'?'Удалить группу':system?(topic.archived?'Вернуть тему в чаты':'Убрать тему из списка команды'):'Удалить тему'}</button>}
    <FormError message={error}/></div></Dialog>;
}
