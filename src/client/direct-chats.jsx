import React,{useMemo,useState} from 'react';
import {MessageCircle,PenSquare,Users} from 'lucide-react';
import {api,Avatar,Dialog,Empty,FormError} from './ui.jsx';
import {SearchBox,qFilter} from './search-box.jsx';
import {roleName,canParticipate} from '../roles.js';
import {filterDirectChats} from '../topics.js';
import {goto} from './navigation.js';
import {ChatListRow} from './chat-list-row.jsx';

export function DirectChats({data,selected,refresh,lastQuery}){
  const [picking,setPicking]=useState(false),[query,setQuery]=useState(()=>lastQuery.current),[find,setFind]=useState('');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const rooms=useMemo(()=>filterDirectChats(data.rooms,query),[data.rooms,query]);
  function search(value){lastQuery.current=value;setQuery(value);}
  const people=picking?data.members.filter(p=>p.id!==data.viewer.id&&p.role!=='assistant'&&(p.home_format==='brew'||p.dual_access||p.is_owner)&&qFilter(p.name+' '+roleName(p),find)):[];
  async function open(person){
    if(busy)return;setBusy(true);setError('');
    try{const r=await api('direct',{person_id:person.id});const fresh=await refresh();if(!fresh)throw Error('Не удалось загрузить переписку. Попробуйте ещё раз.');search('');setPicking(false);goto('topics',r.id);}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  return <><aside className="room-list direct-list" aria-label="Личные переписки">
    <div className="chat-tools">
      <SearchBox value={query} onChange={search} placeholder="Имя или последнее сообщение"/>
      {canParticipate(data.viewer)&&<button type="button" className="button secondary direct-compose" title="Написать коллеге" aria-label="Написать коллеге" aria-haspopup="dialog" onClick={()=>{setPicking(true);setFind('');setError('');}}>
        <PenSquare size={17} aria-hidden="true"/><span>Написать</span>
      </button>}
    </div>
    <div className="room-results">{rooms.map(r=><ChatListRow key={r.id} topic={r} viewer={data.viewer.id} actor={data.viewer} refresh={refresh} region="global" active={r.id===selected}/>)}
    {!rooms.length&&<Empty icon={MessageCircle} title={query.trim()?'Переписки не найдены':'Личных сообщений пока нет'}
      action={query.trim()&&<button type="button" className="text-button" onClick={()=>search('')}>Сбросить поиск</button>}/>}</div></aside>
    {picking&&canParticipate(data.viewer)&&<Dialog title="Написать коллеге" onClose={()=>{if(!busy)setPicking(false);}}><SearchBox initialFocus value={find} onChange={setFind} placeholder="Имя или роль сотрудника"/>
      <div className="person-choices">{people.map(p=><button type="button" className="topic-row" key={p.id} disabled={busy} onClick={()=>open(p)}><Avatar name={p.name}/><span className="row-copy"><strong>{p.name}</strong><small>{roleName(p)}</small></span></button>)}
        {!people.length&&<Empty icon={Users} title={find?'Сотрудник не найден':'Коллег пока нет'}>{!find&&'Здесь появятся сотрудники после первого входа в Окта-Брю.'}</Empty>}</div><FormError message={error}/></Dialog>}
  </>;
}
