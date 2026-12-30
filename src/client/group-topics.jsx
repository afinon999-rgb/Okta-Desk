import React,{useEffect,useRef,useState} from 'react';
import {ArrowDown,ArrowUp,ChevronLeft,ListOrdered,MessagesSquare,Plus} from 'lucide-react';
import {api,Dialog,EmojiChoices,Empty,FormError,IconButton,TopicIcon} from './ui.jsx';
import {canParticipate} from '../roles.js';
import {validTopicEmoji} from '../topics.js';
import {ChatListRow} from './chat-list-row.jsx';
import {goto} from './navigation.js';

export function GroupTopicsToggle({unread=0,onClick}){
  const description=React.useId();
  return <IconButton className="group-topics-toggle" icon={MessagesSquare} label="Темы группы"
    aria-describedby={unread>0?description:undefined} onClick={onClick}>
    {unread>0&&<>
      <span className="activity-count" aria-hidden="true">{unread>99?'99+':unread}</span>
      <span id={description} hidden>Непрочитанных сообщений в темах группы {unread}</span>
    </>}
  </IconButton>;
}

function GroupTopicForm({parent,topics,allowed,refresh,onClose}){
  const [title,setTitle]=useState(''),[emoji,setEmoji]=useState('💬'),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [id]=useState(()=>crypto.randomUUID()),[created,setCreated]=useState(null);
  const lock=useRef(false),saved=useRef(null),alive=useRef(false),opened=useRef(false);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  // Only the current accessible list can confirm the saved write. A superseded
  // refresh may return null while another read has already published this topic.
  useEffect(()=>{
    if(!allowed||!created||opened.current||created.parent_id!==parent.id)return;
    if(!topics.some(topic=>topic.kind==='group_topic'&&topic.id===created.id&&topic.parent_id===parent.id))return;
    opened.current=true;onClose();goto('topics',created.id);
  },[created,topics,allowed,parent.id,onClose]);
  async function submit(event){
    event.preventDefault();if(lock.current||opened.current||!allowed)return;
    if(!saved.current&&!validTopicEmoji(emoji.trim())){setError('Выберите один эмодзи из списка или введите его с клавиатуры.');return;}
    lock.current=true;setBusy(true);setError('');
    try{
      if(!saved.current){
        const result=await api('group-topic',{id,parent_id:parent.id,title,emoji:emoji.trim()});
        if(!alive.current)return;
        if(result.kind!=='group_topic'||result.parent_id!==parent.id||!result.id)throw Error('Не удалось подтвердить созданную тему. Обновите группу.');
        saved.current=result;setCreated(result);
      }
      await refresh();
      if(alive.current&&!opened.current)setError('Тема сохранена. Список ещё не обновился. Нажмите «Повторить».');
    }catch(e){if(alive.current&&!opened.current)setError(saved.current?'Тема сохранена. Не удалось обновить список. Нажмите «Повторить».':e.message);}
    finally{lock.current=false;if(alive.current)setBusy(false);}
  }
  return <Dialog title="Новая тема группы" onClose={()=>{if(!lock.current)onClose();}}>
    <form className="form topic-form" onSubmit={submit}>
      <p className="muted">Тема будет видна участникам группы «{parent.title}».</p>
      <div className="topic-identity">
        <label className="field">Эмодзи<input className="topic-symbol-input" value={emoji} disabled={Boolean(created)} onChange={e=>setEmoji(e.target.value)} onFocus={e=>e.target.select()} required maxLength={64} spellCheck={false} aria-label="Эмодзи темы"/></label>
        <label className="field">Название темы<input data-initial-focus="true" value={title} disabled={Boolean(created)} onChange={e=>setTitle(e.target.value)} required maxLength={80} placeholder="Например, планы на неделю"/></label>
      </div>
      {!created&&<EmojiChoices label="Быстрый выбор эмодзи темы" selected={emoji} onPick={setEmoji}/>}
      <FormError message={error}/>
      <div className="form-actions"><button className="button primary" disabled={busy||!allowed||!created&&!title.trim()}>{busy?created?'Обновляем…':'Создаём…':created?'Повторить':'Добавить тему'}</button></div>
    </form>
  </Dialog>;
}

function initialOrder(data,parent){
  return {list:data.rooms.filter(room=>room.kind==='group_topic'&&room.parent_id===parent.id),version:parent.group_order_version||0};
}
function GroupTopicOrderDialog({data,parent,refresh,onClose}){
  const [snapshot,setSnapshot]=useState(()=>initialOrder(data,parent)),[list,setList]=useState(snapshot.list);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[conflict,setConflict]=useState(false),[announcement,setAnnouncement]=useState('');
  const lock=useRef(false),changed=list.some((topic,index)=>snapshot.list[index]?.id!==topic.id);
  function move(index,step){
    const next=[...list];[next[index+step],next[index]]=[next[index],next[index+step]];
    setList(next);setAnnouncement(list[index].title+' · место '+(index+step+1)+' из '+list.length);
  }
  async function save(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await api('group-topic/order',{parent_id:parent.id,version:snapshot.version,ids:list.map(topic=>topic.id)});await refresh();onClose();}
    catch(e){setConflict(e.status===409);setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  async function reload(){
    if(lock.current)return;lock.current=true;setBusy(true);
    try{
      const current=await refresh(),fresh=current?.rooms.find(room=>room.id===parent.id&&room.kind==='private_group');
      if(!fresh)throw Error('Группа больше недоступна.');
      const next=initialOrder(current,fresh);setSnapshot(next);setList(next.list);setConflict(false);setError('');setAnnouncement('Актуальный порядок загружен.');
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title="Порядок тем группы" onClose={()=>{if(!lock.current)onClose();}}>
    <p className="topic-order-scope">{parent.title}</p>
    <ol className="topic-order-list">{list.map((topic,index)=><li key={topic.id}>
      <TopicIcon topic={topic}/><span>{topic.title}</span>
      <IconButton icon={ArrowUp} label={'Поднять «'+topic.title+'»'} disabled={busy||conflict||index===0} onClick={()=>move(index,-1)}/>
      <IconButton icon={ArrowDown} label={'Опустить «'+topic.title+'»'} disabled={busy||conflict||index===list.length-1} onClick={()=>move(index,1)}/>
    </li>)}</ol>
    <span role="status" className="sr-only">{announcement}</span><FormError message={error}/>
    <div className="topic-order-footer"><button type="button" className="button secondary" disabled={busy} onClick={onClose}>Отмена</button>
      {conflict?<button type="button" className="button primary" disabled={busy} onClick={reload}>Загрузить порядок</button>:
        <button type="button" className="button primary" disabled={busy||!changed} onClick={save}>{busy?'Сохраняем…':'Сохранить'}</button>}</div>
  </Dialog>;
}

export function GroupTopics({data,readAll,parent,selected,refresh,onClose}){
  const [creating,setCreating]=useState(false),[ordering,setOrdering]=useState(false);
  const topics=data.rooms.filter(room=>room.kind==='group_topic'&&room.parent_id===parent.id);
  const scope=JSON.stringify([parent.id,data.viewer.id,data.viewer.active_format,selected]);
  useEffect(()=>{setCreating(false);},[scope]);
  const manager=parent.group_creator===data.viewer.id;
  return <><aside className="room-list group-topic-list" aria-label={'Темы группы '+parent.title}>
    <div className="chat-tools group-topic-tools">
      <IconButton className="mobile-back" icon={ChevronLeft} label="Вернуться в группу" onClick={onClose}/>
      <div><strong>Темы группы</strong><small>{parent.title}</small></div>
      {canParticipate(data.viewer)&&<IconButton icon={Plus} label="Добавить тему в группу" onClick={()=>setCreating(scope)}/>}
      {manager&&topics.length>1&&<IconButton icon={ListOrdered} label="Изменить порядок тем группы" onClick={()=>setOrdering(true)}/>}
    </div>
    <div className="room-results">
      <ChatListRow readAll={readAll} data={data} topic={parent} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region="global" active={selected===parent.id} onOpen={onClose}/>
      <div className="group-topic-divider"><span>Темы · {topics.length}</span></div>
      {topics.map(topic=><ChatListRow readAll={readAll} data={data} key={topic.id} topic={topic} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region="global" active={topic.id===selected}/>)}
      {!topics.length&&<Empty icon={MessagesSquare} title="Тем пока нет" action={canParticipate(data.viewer)&&<button type="button" className="text-button" onClick={()=>setCreating(scope)}>Добавить первую тему</button>}>
        Общий чат группы останется доступным отдельно.
      </Empty>}
    </div>
  </aside>
  {creating===scope&&<GroupTopicForm key={scope} parent={parent} topics={topics} allowed={Boolean(data.viewer.staff_access&&canParticipate(data.viewer))} refresh={refresh} onClose={()=>setCreating(false)}/>}
  {ordering&&manager&&<GroupTopicOrderDialog data={data} parent={parent} refresh={refresh} onClose={()=>setOrdering(false)}/>}</>;
}
