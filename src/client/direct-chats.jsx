import {useRequestSignal} from './request-signal.js';
import React,{useEffect,useMemo,useRef,useState} from 'react';
import {MessageCircle,PenSquare,Users} from 'lucide-react';
import {api,Avatar,Dialog,Empty,Field,FormError} from './ui.jsx';
import {SearchBox,qFilter} from './search-box.jsx';
import {roleName,canDirectText} from '../roles.js';
import {filterDirectChats} from '../topics.js';
import {goto} from './navigation.js';
import {GroupMembers} from './group-members.jsx';
import {ChatListRow} from './chat-list-row.jsx';

export function DirectChats({data,readAll,childUnread,selected,refresh,lastQuery,searchOpen=true,searchQuery,onSearch,actionsDialog}){
  const signal=useRequestSignal(data.viewer.id+'/'+data.viewer.active_format),lock=useRef(false);
  const [group,setGroup]=useState(false);
  const [picking,setPicking]=useState(false),[localQuery,setQuery]=useState(()=>lastQuery.current),[find,setFind]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{setBusy(false);setError('');lock.current=false;},[signal]);
  const query=searchQuery??localQuery;
  const mentionedGroups=useMemo(()=>new Set(data.rooms.filter(r=>r.kind==='group_topic'&&r.unread_mention).map(r=>r.parent_id)),[data.rooms]);
  const rooms=useMemo(()=>filterDirectChats(data.rooms,query),[data.rooms,query]);
  function search(value){lastQuery.current=value;setQuery(value);onSearch?.(value);}
  const people=picking?(data.chat_members||[]).filter(p=>p.id!==data.viewer.id&&qFilter(p.name+' '+roleName(p),find)):[];
  async function open(person){
    if(lock.current||signal.aborted)return;lock.current=true;setBusy(true);setError('');
    try{const r=await api('direct',{person_id:person.id},signal);if(signal.aborted)return;const fresh=await refresh();if(signal.aborted)return;if(!fresh)throw Error('Не удалось загрузить переписку. Попробуйте ещё раз.');search('');setPicking(false);goto('topics',r.id);}
    catch(e){if(!signal.aborted)setError(e.message);}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  const actions=<>
      {canDirectText(data.viewer)&&<button type="button" className="button primary direct-compose" title="Написать коллеге" aria-label="Написать коллеге" aria-haspopup="dialog" onClick={()=>{setPicking(true);setFind('');setError('');}}>
        <PenSquare size={17} aria-hidden="true"/><span>{actionsDialog?'Написать коллеге':'Написать'}</span>
      </button>}
      {data.viewer.staff_access&&<button type="button" className="button secondary" onClick={()=>setGroup(true)}><Users size={17}/>Новая группа</button>}
  </>;
  return <>{actionsDialog?.(actions)}<aside className="room-list direct-list" aria-label="Личные переписки">
    {!actionsDialog&&<div className="chat-tools">
      {searchQuery===undefined&&<div id="direct-filters" hidden={!searchOpen}><SearchBox value={query} onChange={search} placeholder="Имя или сообщение"/></div>}
      {actions}
    </div>}
    <div className="room-results">{rooms.map(r=><ChatListRow readAll={readAll} data={data} key={r.id} topic={r} childUnread={childUnread.get(r.id)} childMention={mentionedGroups.has(r.id)} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region="global" active={r.id===selected}/>)}
    {!rooms.length&&<Empty icon={MessageCircle} title={query.trim()?'Переписки не найдены':'Личных сообщений пока нет'}
      action={query.trim()&&<button type="button" className="text-button" onClick={()=>search('')}>Сбросить поиск</button>}/>}</div></aside>
    {group&&<GroupForm key={data.viewer.id+'/'+data.viewer.active_format} data={data} refresh={refresh} close={()=>setGroup(false)}/>}
    {picking&&canDirectText(data.viewer)&&<Dialog busy={busy} title="Написать коллеге" onClose={()=>{if(!busy)setPicking(false);}}><SearchBox initialFocus value={find} onChange={setFind} placeholder="Имя или роль сотрудника"/>
      <div className="person-choices">{people.map(p=><button type="button" className="topic-row" key={p.id} disabled={busy} onClick={()=>open(p)}><Avatar chat id={p.id} version={p.avatar_version} name={p.name}/><span className="row-copy"><strong>{p.name}</strong><small>{roleName(p)}</small></span></button>)}
        {!people.length&&<Empty icon={Users} title={find?'Сотрудник не найден':'Коллег пока нет'}/>}</div><FormError message={error}/></Dialog>}
  </>;
}

export function GroupForm({data,topic,refresh,close}){
  const signal=useRequestSignal(data.viewer.id+'/'+data.viewer.active_format),lock=useRef(false),committed=useRef(null);
  const [version]=useState(()=>topic?.group_version||'');
  const [title,setTitle]=useState(''),[query,setQuery]=useState(''),[members,setMembers]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[id]=useState(()=>crypto.randomUUID());
  const people=(data.chat_members||[]).filter(m=>m.id!==data.viewer.id
    &&!topic?.group_members?.includes(m.id)&&qFilter(m.name+' '+roleName(m),query));
  async function submit(event){
    event.preventDefault();if(lock.current||signal.aborted)return;lock.current=true;
    setBusy(true);setError('');
    try{
      const result=committed.current||await api(topic?'direct/group-invite':'direct/group',{id:topic?.id||id,title,members,version},signal);
      if(signal.aborted)return;committed.current=result;
      const fresh=await refresh();if(signal.aborted)return;
      if(!fresh)throw Error('Не удалось обновить список переписок.');
      close();goto('topics',result.id);
    }catch(e){if(!signal.aborted)setError(committed.current?'Сохранение подтверждено. '+e.message+' Нажмите «Обновить список».':e.message);}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  return <Dialog busy={busy} title={topic?'Добавить участников':'Новая группа'} onClose={()=>{if(!busy)close();}}>
    <form className="form group-people-form" onSubmit={submit}><fieldset className="submit-fields" disabled={busy||Boolean(committed.current)}>
      {topic&&<GroupMembers topic={topic} viewer={data.viewer} people={data.chat_members||[]} refresh={refresh}/>}
      {!topic&&<Field label="Название группы"><input required maxLength={80} value={title} onChange={e=>setTitle(e.target.value)}/></Field>}
      <SearchBox value={query} onChange={setQuery} placeholder="Найти коллегу"/>
      <div className="person-choices">{people.map(p=><label className="group-member-choice" key={p.id}><input type="checkbox" checked={members.includes(p.id)}
        onChange={e=>{const checked=e.target.checked;setMembers(prev=>checked?[...prev,p.id]:prev.filter(id=>id!==p.id));}}/><Avatar small id={p.id} version={p.avatar_version} name={p.name}/><span>{p.name}<small>{roleName(p)}</small></span></label>)}
        {!people.length&&<p className="muted">{query?'Сотрудник не найден':'Все доступные коллеги уже в группе'}</p>}</div>
      </fieldset><FormError message={error}/><button className="button primary" disabled={busy||!members.length}>{committed.current?'Обновить список':topic?'Добавить участников':'Создать группу'} · {members.length}</button>
    </form></Dialog>;
}
