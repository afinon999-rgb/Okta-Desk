import {CommonArchive} from './common-archive.jsx';
import {commonChatId,roomCaption} from '../topics.js';
import React,{useEffect,useRef,useState} from 'react';
import {CheckCheck,Bell,BellOff,Pin,PinOff,Trash2,Eye,EyeOff,LoaderCircle,Users} from 'lucide-react';
import {api,Dialog,FormError} from './ui.jsx';
import {GroupMembers} from './group-members.jsx';
import {groupRoster,canInviteGroup} from './group-members.js';
import {GroupForm} from './direct-chats.jsx';
import {chatRemovalKind,chatRemovalLabel} from './chat-removal-policy.js';
import {ChatRemoval} from './chat-removal.jsx';
import {appleTouchBrowser} from './apple-chat-back.js';
import {watchAppleTopicMenuTap} from './apple-topic-menu-tap.js';
import {releaseTopicGesture} from './topic-gesture-guard.js';
import {goto} from './navigation.js';
export function ReadAllButton({topic,readAll,close,busy,setBusy,requestLock,details=false}){
  const [error,setError]=useState('');
  async function submit(){
    if(requestLock.current)return;
    requestLock.current=true;setBusy(true);setError('');
    try{await readAll(topic);close();}
    catch(e){if(!e.cancelled)setError(e.message);}
    finally{requestLock.current=false;setBusy(false);}
  }
  const label='Отметить все сообщения как прочитанные';
  return <>
    <button type="button" className={details?'menu-choice':undefined} onClick={submit}
      disabled={busy||!topic.last_seq||!(topic.unread||topic.unread_mention)}>
      {details?<><span className="icon-tile all"><CheckCheck size={21}/></span><span><strong>{label}</strong></span></>:<><CheckCheck size={18}/>{label}</>}
    </button>
    <FormError message={error}/>
  </>;
}

export function ChatTopicMenu({topic,readAll,viewer,region,refresh,refreshActivity,close,data}){
  useEffect(()=>()=>releaseTopicGesture(),[]);
  const [participants,setParticipants]=useState(false),[inviting,setInviting]=useState(false);
  const parent=topic.kind==='group_topic'?data?.rooms.find(room=>room.id===topic.parent_id&&room.kind==='private_group'):topic;
  const people=data?.chat_members||[];
  const hasRoster=groupRoster(topic,viewer,people).length>0;
  const [archive,setArchive]=useState(false);
  const [remove,setRemove]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const surface=useRef(null),state=useRef(null),requestLock=useRef(false);state.current={busy,close};
  useEffect(()=>{
    if(!appleTouchBrowser()||!surface.current)return;
    return watchAppleTopicMenuTap(surface.current,{available:()=>!state.current.busy&&!requestLock.current,backdrop:()=>state.current.close()});
  },[archive,remove,participants,inviting]);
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
  if(inviting&&parent&&hasRoster&&canInviteGroup(parent,viewer))return <GroupForm data={data} topic={parent} refresh={refresh} close={close}/>;
  if(participants&&hasRoster)return <Dialog title={topic.kind==='group_topic'?topic.parent_title:topic.title} onClose={close}>
    <GroupMembers topic={topic} viewer={viewer} people={people} refresh={refresh}/>
    {canInviteGroup(parent,viewer)&&<button type="button" className="button secondary" onClick={()=>setInviting(true)}>Добавить участников</button>}
  </Dialog>;
  const canRetire=topic.id===commonChatId&&viewer.can_remove_common_archive;
  if(archive&&canRetire)return <CommonArchive close={close} done={()=>{close();goto('topics','','',region);refresh();refreshActivity?.();}}/>;
  if(remove)return <ChatRemoval topic={topic} region={region==='global'?'kmv':region} through={topic.last_seq||0} onClose={close} onDone={()=>{close();refresh();if(topic.kind==='group_topic')goto('topics',topic.parent_id);}}/>;
  const PinIcon=topic.personal_pinned?PinOff:Pin,GroupPinIcon=topic.pinned?PinOff:Pin, BellIcon=topic.muted?Bell:BellOff;
  const nested=topic.kind==='group_topic';
  const removalKind=chatRemovalKind(topic,viewer),canRemove=Boolean(removalKind);
  const RemovalIcon=removalKind==='common'?(topic.personal_hidden?Eye:EyeOff):Trash2;
  return <Dialog title={roomCaption(topic)} onClose={()=>{if(!busy&&!requestLock.current)close();}} busy={busy} surfaceRef={surface} className="chat-topic-menu">{busy&&<LoaderCircle className="spin topic-menu-busy" size={14} aria-label="Выполняем действие"/>}<div className="menu-list ops-topic-menu">
    {hasRoster&&<button type="button" disabled={busy} onClick={()=>setParticipants(true)}><Users size={18}/>Участники группы</button>}
    {nested&&topic.group_creator===viewer.id&&<button type="button" disabled={busy} onClick={toggleGroupPin}><GroupPinIcon size={18}/>{topic.pinned?'Открепить в группе':'Закрепить в группе'}</button>}
    <ReadAllButton topic={topic} readAll={readAll} close={close} busy={busy} setBusy={setBusy} requestLock={requestLock}/>
    <button type="button" disabled={busy} onClick={()=>change('pinned',!topic.personal_pinned)}><PinIcon size={18}/>{topic.personal_pinned?'Открепить у меня':'Закрепить у меня'}</button>
    <button type="button" disabled={busy} onClick={()=>change('muted',!topic.muted)}><BellIcon size={18}/>{topic.muted?'Включить звук и уведомления':'Без звука'}</button>
    <p className="muted">Режим действует бессрочно. Если вас отметят через @, уведомление придёт со звуком.</p>
    {canRetire&&<button type="button" className="danger" disabled={busy} onClick={()=>setArchive(true)}><Trash2 size={18}/>Удалить архив для всех</button>}
    {canRemove&&<button type="button" className={removalKind==='common'?'':'danger'} disabled={busy} onClick={()=>setRemove(true)}><RemovalIcon size={18}/>{chatRemovalLabel(topic,removalKind)}</button>}
    <FormError message={error}/></div></Dialog>;
}
