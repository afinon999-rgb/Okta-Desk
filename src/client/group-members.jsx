import {StaffContact} from './staff-contact.jsx';
import React,{useState,useRef} from 'react';
import {Ellipsis,ShieldCheck,ShieldOff,UserMinus} from 'lucide-react';
import {Avatar,IconButton,api,FormError} from './ui.jsx';
import {roleName} from '../roles.js';
import {groupRoster,groupActions} from './group-members.js';
export function GroupMembers({topic,viewer,people,refresh}){
  const [contact,setContact]=useState(null);
  const [selected,setSelected]=useState(null),[confirm,setConfirm]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),lock=useRef(false);
  const roster=groupRoster(topic,viewer,people);
  const questions={admin:'Назначить администратором?',member:'Снять права администратора?',remove:'Исключить из группы?'};
  const labels={admin:'Назначить администратором',member:'Снять администратора',remove:'Исключить из группы'};
  async function change(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await api('direct/group-member',{id:topic.kind==='group_topic'?topic.parent_id:topic.id,target:confirm.id,operation:confirm.operation,version:confirm.version});if(!await refresh())throw Error('Изменение сохранено, но состав не загрузился. Обновите группу.');setConfirm(null);setSelected(null);}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  if(!roster.length)return null;
  return <section aria-label="Участники группы"><h3>Участники группы · {roster.length}</h3>
    {!roster.some(person=>person.creator||person.admin)&&<p className="muted">У группы нет администратора и действующего создателя. Участники могут продолжать переписку.</p>}
    <ul className="group-detail-members">{roster.map(({id,person,creator,admin})=>{const actions=refresh?groupActions(topic,viewer,{...person,id}):[];return <li key={id}>
    <button type="button" className="text-button" aria-label="Профиль участника" onClick={()=>setContact(id)}><Avatar chat small id={id} version={person?.avatar_version} name={person?.name||'Участник'}/></button><span><button type="button" className="text-button" onClick={()=>setContact(id)}>{person?.name||'Участник недоступен'}</button><small>{creator?'Создатель группы':admin?'Администратор группы':'Участник группы'}{person&&' · '+roleName(person)}</small></span>
    {actions.length>0&&<IconButton icon={Ellipsis} aria-expanded={selected===id} label={'Действия: '+(person?.name||'участник')} disabled={busy} onClick={()=>{setSelected(selected===id?null:id);setConfirm(null);setError('');}}/>}{selected===id&&!confirm&&<div className="group-member-actions">{actions.map(operation=><button type="button" className={"menu-choice"+(operation==='remove'?' danger':'')} disabled={busy} key={operation} onClick={()=>setConfirm({id,operation,name:person?.name||'Участник',version:topic.group_version||''})}><span className="icon-tile all">{operation==='remove'?<UserMinus size={21}/>:operation==='admin'?<ShieldCheck size={21}/>:<ShieldOff size={21}/>}</span><span><strong>{labels[operation]}</strong></span></button>)}</div>}
{confirm?.id===id&&<div className="group-member-confirm"><p>Группа «{topic.parent_title||topic.title}» · {confirm.name}</p><p>{questions[confirm.operation]}</p><p>{confirm.operation==='remove'?'Доступ к переписке, всем темам, файлам и уведомлениям группы будет закрыт.':confirm.operation==='admin'?'Администратор сможет приглашать и исключать обычных участников этой группы.':'Права администратора этой группы будут сняты.'}</p><div className="group-confirm-buttons"><button type="button" className="button primary" disabled={busy} onClick={change}>{busy?'Сохранение…':'Подтвердить'}</button><button type="button" className="button secondary" disabled={busy} onClick={()=>setConfirm(null)}>Отмена</button></div></div>}{contact===id&&<StaffContact id={id} topic={topic.id} onSaved={refresh} onClose={()=>setContact(null)}/>} {selected===id&&<FormError message={error}/>}
  </li>;})}</ul></section>;
}
