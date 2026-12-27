import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Check,Mail,Save,Trash2,X} from 'lucide-react';
import {api,Empty,Field,FormError,Select} from './ui.jsx';
import {formats} from '../collections.js';
import {workplaceDescription} from '../internal-workplaces.js';
import {MailDelivery} from './mail-delivery.jsx';
import {OwnerProfile} from './owner-profile.jsx';
import {RemoveAccount} from './account-controls.jsx';

const filters={pending:'Новые',issued:'Подготовленные письма',declined:'Отклонённые'};
const accessFormats={...formats,both:'Оба формата'};

function Application({person,roles,roleFormats={},busy,decide,correct,remove,openProfile}){
  const requestedFormat=Object.hasOwn(formats,person.home_format)?person.home_format:'';
  const requestedRole=Object.hasOwn(roles,person.role)?person.role:'';
  const [format,setFormat]=useState(requestedFormat),[role,setRole]=useState(requestedRole);
  const corrected=format!==requestedFormat||role!==requestedRole;
  const [mailChecked,setMailChecked]=useState(false);
  const email=person.source==='email';
  return <article className="approval-row">
    <div className="application-identity"><strong>{person.full_name}</strong><small>{person.email}</small><small>{formats[person.home_format]} · {person.role_label||roles[person.role]}</small><small>{workplaceDescription(person)}</small></div>
    {person.contact_note&&<p className="application-note">{person.contact_note}</p>}
    {email&&person.mailbox_code&&<details className="mail-code-check"><summary>Проверка почты</summary><p>Код заявки · <code>{person.mailbox_code}</code></p>
      <label><input type="checkbox" checked={mailChecked} disabled={busy} onChange={e=>setMailChecked(e.target.checked)}/>Адрес отправителя и код из его письма совпали</label>
    </details>}
    <div className="application-review">
      <div className="registration-pair">
        <Field label="Рабочий доступ"><Select required disabled={busy} value={format} onChange={e=>{setFormat(e.target.value);if(roleFormats[role]&&roleFormats[role]!==e.target.value)setRole('');}}>
          <option value="" disabled>Выберите формат</option>{Object.entries(accessFormats).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </Select></Field>
        <Field label="Назначить должность"><Select required disabled={busy} value={role} onChange={e=>setRole(e.target.value)}>
          <option value="" disabled>Выберите должность</option>{Object.entries(roles).filter(([id])=>!roleFormats[id]||roleFormats[id]===format).map(([id,label])=><option key={id} value={id}>{label}</option>)}
        </Select></Field>
      </div>
      <div className="button-row">{corrected&&<button type="button" className="button secondary" disabled={busy||!format||!role} onClick={()=>correct(person,{format,role})}><Save size={16}/>Сохранить исправление</button>}
        <button type="button" className="button primary" disabled={busy||!format||!role} onClick={()=>decide(person,'approved',{format,role,...email&&mailChecked&&{mailbox_confirmed:true}})}><Check size={16}/>Одобрить</button>
        {person.status==='pending'&&<button type="button" className="button secondary" disabled={busy} onClick={()=>decide(person,'declined')}><X size={16}/>Отклонить</button>}</div>
    </div>
    <button className="text-button" disabled={busy} onClick={()=>openProfile(person.id)}>Редактировать анкету</button>
    <button className="account-delete-link" disabled={busy} onClick={()=>remove({...person,name:person.full_name})}><Trash2 size={15}/>Удалить аккаунт</button>
  </article>;
}

function EmailRequest({item,busy,issue,dismiss}){
  const issued=item.status==='issued',reset=item.purpose==='reset';
  return <article className="approval-row"><div className="application-identity"><strong>{item.full_name}</strong><small>{item.email}</small><small>{reset?'Восстановление пароля':'Подключение входа по почте'}</small></div>
    {issued&&<p className="application-note">Для этого адреса уже подготовлено письмо. При замене предыдущая ссылка утратит силу.</p>}
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={()=>issue(item)}><Mail size={16}/>{issued?'Заменить ссылку':'Подготовить письмо'}</button>
      <button className="text-button" disabled={busy} onClick={()=>dismiss(item)}>{issued?'Отозвать ссылку':'Отклонить запрос'}</button></div>
  </article>;
}

export function StaffApplications({viewer,refresh,pendingCount,contactAt}){
  const [profileId,setProfileId]=useState(null);
  const [data,setData]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[tab,setTab]=useState('pending');
  const [receipt,setReceipt]=useState(null),[status,setStatus]=useState(''),[removing,setRemoving]=useState(null);
  const latest=useRef(0),lock=useRef(false),notice=useRef(null);
  const load=useCallback(async()=>{
    const version=++latest.current;
    try{const result=await api('staff/applications');if(latest.current===version){setData(result);setError('');}}
    catch(e){if(latest.current===version)setError(e.message);}
  },[]);
  useEffect(()=>{load();return()=>{latest.current++;};},[load,pendingCount,contactAt]);
  useEffect(()=>{if(receipt)notice.current?.scrollIntoView?.({block:'nearest'});},[receipt]);
  async function action(path,payload,message,deliver=false){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setStatus('');setReceipt(null);
    try{
      const result=await api(path,payload);
      if(deliver)setReceipt(result);
      setStatus(message);await load();await refresh?.();
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  function decide(person,next,access={}){
    const email=person.source==='email';
    return action(email?'staff/email-decision':'staff/decision',{id:person.id,status:next,previous:person.status,...access},
      next==='approved'?'Доступ открыт · '+person.full_name+' · '+accessFormats[access.format]+' · '+data.roles[access.role]:'Заявка отклонена · '+person.full_name);
  }
  const correct=(person,access)=>action('staff/application-edit',{id:person.id,revision:person.revision,...access},
    'Исправление сохранено · '+person.full_name+' · '+accessFormats[access.format]+' · '+data.roles[access.role]);
  const issue=p=>action('staff/email-link',{id:p.id,purpose:p.purpose},'',true);
  const dismiss=p=>action('staff/email-dismiss',{id:p.id,purpose:p.purpose},'Запрос закрыт · '+p.email);
  const applications=(data?.applications||[]).filter(p=>p.status===tab);
  const mailRequests=data?.email_requests||[],requests=mailRequests.filter(p=>p.status===tab);
  const availableFilters=Object.entries(filters).filter(([id])=>id!=='issued'||tab==='issued'||mailRequests.some(p=>p.status==='issued'));
  if(profileId&&viewer?.is_owner)return <div className="detail-stack"><button className="text-button" onClick={()=>setProfileId(null)}>К заявкам</button><OwnerProfile viewer={viewer} id={profileId} onSaved={async()=>{await load();setProfileId(null);}}/></div>;
  if(removing&&viewer?.is_owner)return <RemoveAccount viewer={viewer} person={removing} onCancel={()=>setRemoving(null)} onRemoved={async()=>{setRemoving(null);setReceipt(null);setStatus('Сотрудник в архиве');await load();await refresh?.();}}/>;
  return <section className="panel approval-list" data-swipe-scope>
    <header><h2>Заявки на доступ</h2><button type="button" className="text-button" disabled={busy} onClick={load}>Обновить</button></header>
    <div className="filters" data-swipe-tabs role="group" aria-label="Статус заявки">
      {availableFilters.map(([id,label])=><button key={id} disabled={busy} aria-pressed={tab===id} onClick={()=>{setTab(id);setReceipt(null);setStatus('');}}><Check size={15} aria-hidden="true"/>{label}</button>)}
    </div>
    <FormError message={error}/>{status&&<p role="status" className="application-result">{status}</p>}
    {receipt&&<div ref={notice}><MailDelivery key={receipt.url} result={receipt} close={()=>setReceipt(null)}/></div>}
    {!data&&!error&&<p role="status">Загружаем заявки…</p>}
    {data&&!applications.length&&!requests.length&&<Empty title={{declined:'Отклонённых заявок нет',issued:'Подготовленных писем нет',pending:'Новых заявок нет'}[tab]}/>}
    {requests.map(p=><EmailRequest key={p.purpose+'/'+p.id} item={p} busy={busy} issue={issue} dismiss={dismiss}/>)}
    {applications.map(person=><Application key={person.id+'/'+(person.mailbox_code||'')} person={person} roles={data.roles} roleFormats={data.role_formats} busy={busy} decide={decide} correct={correct} remove={setRemoving} openProfile={setProfileId}/>)}
  </section>;
}
