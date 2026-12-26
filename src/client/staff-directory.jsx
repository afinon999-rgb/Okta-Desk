import React,{useEffect,useState} from 'react';
import {api,Avatar,FormError} from './ui.jsx';
import {StaffContact} from './staff-contact.jsx';
import {workplaceDescription} from '../internal-workplaces.js';
import {normalizeChatSearch} from '../chat-search.js';
export function StaffDirectory({viewer}){
  const [members,setMembers]=useState(null),[query,setQuery]=useState(''),[contact,setContact]=useState(null),[error,setError]=useState(''),[revision,reload]=useState(0);
  useEffect(()=>{
    const controller=new AbortController();setMembers(null);setContact(null);setError('');
    api('account/contact-directory',null,controller.signal).then(result=>{if(!controller.signal.aborted)setMembers(result.members);}).catch(e=>{if(!controller.signal.aborted)setError(e.message);});return ()=>controller.abort();
  },[viewer.id,viewer.active_format,revision]);
  const text=normalizeChatSearch(query),visible=members?.filter(person=>normalizeChatSearch(person.name+' '+workplaceDescription(person)).includes(text));
  return <section className="staff-directory" aria-label="Справочник сотрудников"><label className="field"><span>Имя или место работы</span><input type="search" value={query} onChange={event=>setQuery(event.target.value)} aria-label="Найти сотрудника по имени или месту"/></label>
    <FormError message={error}/>{error&&<button type="button" className="button secondary" onClick={()=>reload(n=>n+1)}>Повторить</button>}
    {!members&&!error&&<p role="status">Открываем справочник…</p>}
    {visible?.map(person=><button type="button" className="staff-directory-row" key={person.id} onClick={()=>setContact(person.id)}><Avatar id={person.id} version={person.avatar_version} name={person.name}/><span><strong>{person.name}</strong><small>{workplaceDescription(person)}</small></span></button>)}
    {visible?.length===0&&<p className="muted">Совпадений нет.</p>}
    {contact&&<StaffContact key={viewer.id+'/'+viewer.active_format+'/'+contact} id={contact} directory={{viewer}} onSaved={()=>reload(n=>n+1)} onClose={()=>setContact(null)}/>}
  </section>;
}
