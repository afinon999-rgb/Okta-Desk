import React,{useEffect,useState} from 'react';
import {Bell,BellOff,Pin,PinOff,Trash2,LoaderCircle} from 'lucide-react';
import {api,Dialog,FormError} from './ui.jsx';
import {ChatRemoval} from './chat-removal.jsx';
import {canDo,isLeader} from '../roles.js';
import {announcementRoom,newsDesk} from '../broadcast.js';
import {commonChatId} from '../topics.js';
import {releaseTopicGesture} from './topic-gesture-guard.js';
import {goto} from './navigation.js';
export function ChatTopicMenu({topic,viewer,region,refresh,close}){
  useEffect(()=>()=>releaseTopicGesture(),[]);
  const [remove,setRemove]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  async function change(flag,enabled){
    if(busy)return;setBusy(true);setError('');
    try{await api('topic/preference?region='+(region==='global'?'kmv':region),{topic:topic.id,flag,enabled});await refresh();close();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  async function toggleGroupPin(){
    if(busy)return;setBusy(true);setError('');
    try{await api('group-topic/pin',{id:topic.id,pinned:!topic.pinned});await refresh();close();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const system=[announcementRoom,newsDesk].includes(topic.id);
  async function archive(){
    if(busy)return;setBusy(true);setError('');
    try{await api('topic/archive-news',{id:topic.id,archived:!topic.archived});await refresh();close();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  if(remove&&system)return <Dialog title={topic.archived?'Вернуть тему в чаты?':'Убрать тему из списка чатов команды?'} onClose={close}>
    <p>Новости по-прежнему будут доступны на главной. Руководитель может вернуть тему в список.</p><FormError message={error}/>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button><button className="button primary" disabled={busy} onClick={archive}>{topic.archived?'Вернуть':'Убрать тему'}</button></div></Dialog>;
  if(remove)return <ChatRemoval topic={topic} region={region==='global'?'kmv':region} through={topic.last_seq||0} onClose={close} onDone={()=>{close();refresh();if(topic.kind==='group_topic')goto('topics',topic.parent_id);}}/>;
  const PinIcon=topic.personal_pinned?PinOff:Pin,GroupPinIcon=topic.pinned?PinOff:Pin, BellIcon=topic.muted?Bell:BellOff;
  const nested=topic.kind==='group_topic';
  const canRemove=topic.kind==='direct'||topic.kind==='private_group'&&topic.group_creator===viewer.id
    ||nested&&(topic.topic_creator===viewer.id||topic.group_creator===viewer.id)
    ||viewer.active_format==='brew'&&topic.id!==commonChatId&&!['private_group','group_topic'].includes(topic.kind)&&isLeader(viewer)&&canDo(viewer,'topics.delete');
  return <Dialog title={topic.title} onClose={()=>{if(!busy)close();}} busy={busy} className="chat-topic-menu">{busy&&<LoaderCircle className="spin topic-menu-busy" size={14} aria-label="Выполняем действие"/>}<div className="menu-list ops-topic-menu">
    {nested&&topic.group_creator===viewer.id&&<button type="button" disabled={busy} onClick={toggleGroupPin}><GroupPinIcon size={18}/>{topic.pinned?'Открепить в группе':'Закрепить в группе'}</button>}
    <button type="button" disabled={busy} onClick={()=>change('pinned',!topic.personal_pinned)}><PinIcon size={18}/>{topic.personal_pinned?'Открепить у меня':'Закрепить у меня'}</button>
    <button type="button" disabled={busy} onClick={()=>change('muted',!topic.muted)}><BellIcon size={18}/>{topic.muted?'Включить звук и уведомления':'Без звука'}</button>
    <p className="muted">Режим действует бессрочно. Если вас отметят через @, уведомление придёт со звуком.</p>
    {canRemove&&<button type="button" className="danger" disabled={busy} onClick={()=>setRemove(true)}><Trash2 size={18}/>{topic.kind==='direct'?'Скрыть у меня':topic.kind==='private_group'?'Удалить группу':system?(topic.archived?'Вернуть тему в чаты':'Убрать тему из списка команды'):'Удалить тему'}</button>}
    <FormError message={error}/></div></Dialog>;
}
