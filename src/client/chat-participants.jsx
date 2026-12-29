import {StaffContact} from './staff-contact.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {roleName} from '../roles.js';
import {api,FormError} from './ui.jsx';
export function ChatParticipants({topic,refresh,roles}){
  const [contact,setContact]=useState(null);
  const [filter,setFilter]=useState(''),[expanded,setExpanded]=useState(false),[data,setData]=useState(null),[error,setError]=useState(''),[selected,setSelected]=useState(null),[busy,setBusy]=useState(false);
  const request=useRef(null);
  async function load(){
    request.current?.abort();
    const controller=new AbortController();request.current=controller;
    try{
      const result=await api('chat/participants?'+new URLSearchParams({topic_id:topic.id}),undefined,controller.signal);
      if(!controller.signal.aborted){setData(result);setError('');}
    }catch(error){if(!controller.signal.aborted)setError(error.message);}
  }
  useEffect(()=>{void load();return ()=>request.current?.abort();},[topic.id]);
  async function change(){
    if(busy)return;setBusy(true);setError('');
    try{await api('chat/participants',{topic_id:topic.id,member_id:selected.id,excluded:!selected.excluded});setSelected(null);if(!request.current?.signal.aborted)void load();await refresh();}
    catch(e){setError(e.message);}finally{setBusy(false);}
  }
  const filtered=data?.members.filter(p=>p.name.toLocaleLowerCase().includes(filter.toLocaleLowerCase()))||[];
  return <section className="chat-participants"><h3>Участники{data?' · '+data.count:''}</h3>
    {Boolean(data?.members.length)&&<label className="field"><span>Найти участника</span><input type="search" placeholder="Имя участника" value={filter} onChange={e=>setFilter(e.target.value)}/></label>}
    {selected?<><h4>{selected.excluded?'Вернуть доступ к чату?':'Закрыть доступ к чату?'}</h4><p className="chat-participant-name">{selected.name}</p><p className="muted">Изменение действует для этого чата во всех регионах. Рабочая роль и доступ к остальным разделам сохранятся.</p><div className="button-row"><button className="button secondary" disabled={busy} onClick={()=>setSelected(null)}>Отмена</button><button className="button primary" disabled={busy} onClick={change}>Подтвердить</button></div></>:
      (expanded?filtered:filtered.slice(0,8)).map(p=><div className="setting-line" key={p.id}><div>{p.excluded?<strong>{p.name}</strong>:<button className="text-button" onClick={()=>setContact(p.id)}>{p.name}</button>}<small>{roleName({...p,profile:roles?.[p.role]})}{p.excluded?' · Доступ к чату закрыт':''}</small></div>{Boolean(p.manageable)&&!p.is_owner&&<button type="button" className="text-button" onClick={()=>setSelected(p)}>{p.excluded?'Вернуть':'Исключить'}</button>}</div>)}
    {filtered.length>8&&<button type="button" className="text-button" onClick={()=>setExpanded(v=>!v)}>{expanded?'Свернуть':'Показать всех'}</button>}
    <FormError message={error}/>{contact&&<StaffContact id={contact} topic={topic.id} onClose={()=>setContact(null)}/>}</section>;
}
