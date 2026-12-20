import React,{useMemo,useState} from 'react';
import {MessageCircle,PenSquare,Users} from 'lucide-react';
import {api,Avatar,Dialog,Empty,Field,FormError} from './ui.jsx';
import {SearchBox,qFilter} from './search-box.jsx';
import {roleName,canParticipate} from '../roles.js';
import {filterDirectChats} from '../topics.js';
import {goto} from './navigation.js';
import {GroupMembers} from './group-members.jsx';
import {ChatListRow} from './chat-list-row.jsx';

export function DirectChats({data,selected,refresh,lastQuery,searchOpen=true,searchQuery,onSearch}){
  const [group,setGroup]=useState(false);
  const [picking,setPicking]=useState(false),[localQuery,setQuery]=useState(()=>lastQuery.current),[find,setFind]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const query=searchQuery??localQuery;
  const rooms=useMemo(()=>filterDirectChats(data.rooms,query),[data.rooms,query]);
  const childUnread=useMemo(()=>{
    const counts=new Map();
    for(const room of data.rooms){
      if(room.kind==='group_topic'&&room.unread>0)counts.set(room.parent_id,(counts.get(room.parent_id)||0)+room.unread);
    }
    return counts;
  },[data.rooms]);
  function search(value){lastQuery.current=value;setQuery(value);onSearch?.(value);}
  const people=picking?(data.chat_members||[]).filter(p=>p.id!==data.viewer.id&&qFilter(p.name+' '+roleName(p),find)):[];
  async function open(person){
    if(busy)return;setBusy(true);setError('');
    try{const r=await api('direct',{person_id:person.id});const fresh=await refresh();if(!fresh)throw Error('Не удалось загрузить переписку. Попробуйте ещё раз.');search('');setPicking(false);goto('topics',r.id);}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <><aside className="room-list direct-list" aria-label="Личные переписки">
    <div className="chat-tools">
      {searchQuery===undefined&&<div id="direct-filters" hidden={!searchOpen}><SearchBox value={query} onChange={search} placeholder="Имя или сообщение"/></div>}
      {canParticipate(data.viewer)&&<button type="button" className="button secondary direct-compose" title="Написать коллеге" aria-label="Написать коллеге" aria-haspopup="dialog" onClick={()=>{setPicking(true);setFind('');setError('');}}>
        <PenSquare size={17} aria-hidden="true"/><span>Написать</span>
      </button>}
      {data.viewer.staff_access&&<button type="button" className="button secondary" onClick={()=>setGroup(true)}><Users size={17}/>Новая группа</button>}
    </div>
    <div className="room-results">{rooms.map(r=><ChatListRow data={data} key={r.id} topic={r} childUnread={childUnread.get(r.id)} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region="global" active={r.id===selected}/>)}
    {!rooms.length&&<Empty icon={MessageCircle} title={query.trim()?'Переписки не найдены':'Личных сообщений пока нет'}
      action={query.trim()&&<button type="button" className="text-button" onClick={()=>search('')}>Сбросить поиск</button>}/>}</div></aside>
    {group&&<GroupForm data={data} refresh={refresh} close={()=>setGroup(false)}/>}
    {picking&&canParticipate(data.viewer)&&<Dialog title="Написать коллеге" onClose={()=>{if(!busy)setPicking(false);}}><SearchBox initialFocus value={find} onChange={setFind} placeholder="Имя или роль сотрудника"/>
      <div className="person-choices">{people.map(p=><button type="button" className="topic-row" key={p.id} disabled={busy} onClick={()=>open(p)}><Avatar chat id={p.id} version={p.avatar_version} name={p.name}/><span className="row-copy"><strong>{p.name}</strong><small>{roleName(p)}</small></span></button>)}
        {!people.length&&<Empty icon={Users} title={find?'Сотрудник не найден':'Коллег пока нет'}/>}</div><FormError message={error}/></Dialog>}
  </>;
}

export function GroupForm({data,topic,refresh,close}){
  const [title,setTitle]=useState(''),[query,setQuery]=useState(''),[members,setMembers]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[id]=useState(()=>crypto.randomUUID());
  const people=(data.chat_members||[]).filter(m=>m.id!==data.viewer.id
    &&!topic?.group_members?.includes(m.id)&&qFilter(m.name+' '+roleName(m),query));
  async function submit(event){
    event.preventDefault();if(busy)return;
    setBusy(true);setError('');
    try{
      const result=await api(topic?'direct/group-invite':'direct/group',{id:topic?.id||id,title,members,version:topic?.group_version||''});
      const fresh=await refresh();
      if(!fresh)throw Error('Не удалось обновить список переписок. Попробуйте ещё раз.');
      close();goto('topics',result.id);
    }catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <Dialog title={topic?'Добавить участников':'Новая группа'} onClose={()=>{if(!busy)close();}}>
    <form className="form group-people-form" onSubmit={submit}>
      {topic&&<GroupMembers topic={topic} viewer={data.viewer} people={data.chat_members||[]} refresh={refresh}/>}
      {!topic&&<Field label="Название группы"><input required maxLength={80} value={title} onChange={e=>setTitle(e.target.value)}/></Field>}
      <SearchBox value={query} onChange={setQuery} placeholder="Найти коллегу"/>
      <div className="person-choices">{people.map(p=><label className="group-member-choice" key={p.id}><input type="checkbox" checked={members.includes(p.id)}
        onChange={e=>{const checked=e.target.checked;setMembers(prev=>checked?[...prev,p.id]:prev.filter(id=>id!==p.id));}}/><Avatar small id={p.id} version={p.avatar_version} name={p.name}/><span>{p.name}<small>{roleName(p)}</small></span></label>)}
        {!people.length&&<p className="muted">{query?'Сотрудник не найден':'Все доступные коллеги уже в группе'}</p>}</div>
      <FormError message={error}/><button className="button primary" disabled={busy||!members.length}>{topic?'Добавить участников':'Создать группу'} · {members.length}</button>
    </form></Dialog>;
}
