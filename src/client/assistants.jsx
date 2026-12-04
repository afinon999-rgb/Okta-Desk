import React,{useEffect,useRef,useState} from 'react';
import { ChevronLeft,Bot,Check,Copy,KeyRound,Plug,Plus } from 'lucide-react';
import { scopeLabels, workScopeAvailable } from '../collections.js';
import { api,Dialog,Empty,Field,FormError,MetaTime,Select } from './ui.jsx';

import { goto } from './navigation.js';

const statusLabels={pending:'Ожидает решения',approved:'Можно получить токен',active:'Действует',expired:'Срок истёк',rejected:'Отклонён',revoked:'Доступ отозван'};
const formatDate=ms=>new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',dateStyle:'medium'}).format(ms);
const hex=buffer=>Array.from(new Uint8Array(buffer),byte=>byte.toString(16).padStart(2,'0')).join('');
const reportRead='support.read', reportManage='support.manage';
const workingRights=Object.keys(scopeLabels).filter(code=>!code.startsWith('support.'));
function RequestForm({viewer,members,onSaved,close,grant,editing=false}) {
  const [account,setAccount]=useState(viewer.id);
  const [channel,setChannel]=useState(grant?.channel||'api');
  const workOptions=workingRights.filter(code=>workScopeAvailable(code,viewer.active_format,channel)&&(editing||!grant||grant.scopes.includes(code)));
  const canGrantReports=!grant||grant.scopes.includes(reportRead);
  const [purpose,setPurpose]=useState(workOptions.length&&(grant||viewer.active_format==='brew')?'work':'reports');
  const support=purpose==='reports'||!workOptions.length;
  const [workSelection,setWorkSelection]=useState(grant?workOptions.filter(code=>grant.scopes.includes(code)):workOptions.includes('shift.read')?['shift.read']:[]);
  const [canReply,setCanReply]=useState(grant?.scopes.includes(reportManage)??false);
  const [name,setName]=useState(null),[days,setDays]=useState(30);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const assistantName=name??(support?'Технический помощник':'');
  const reportOptions=[reportRead,reportManage].filter(code=>!grant||grant.scopes.includes(code));
  const reportSelection=reportOptions.filter(code=>code===reportRead||canReply);
  const scopes=support?reportSelection:workSelection.filter(code=>workOptions.includes(code));
  const maySubmit=scopes.length>0&&(!support||canGrantReports);
  const [directory,setDirectory]=useState(members);
  useEffect(()=>{
    if(viewer.active_format!=='fest')return;
    let active=true;
    api('account/team').then(data=>{if(active)setDirectory(data.members);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[viewer.id,viewer.active_format]);
  const team=viewer.active_format==='fest'?directory:members;
  const employees=[viewer,...team.filter(m=>m.id!==viewer.id)];
  const accounts=support?employees.filter(m=>m.id===viewer.id||m.role==='techSpecialist'):employees;
  const chosen=accounts.some(m=>m.id===account)?account:viewer.id;
  const request=useRef(null),lock=useRef(false);
  const title=editing?'Сохранить права':grant?'Одобрить доступ':'Выдать доступ';
  function choosePurpose(value) {
    setPurpose(value);
    setError('');
  }
  function toggleWork(code,checked) {
    setWorkSelection(current=>checked?[...current,code]:current.filter(item=>item!==code));
    setError('');
  }
  async function submit(e) {
    e.preventDefault();if(lock.current)return;if(!maySubmit){setError('Выберите хотя бы одно право.');return;}
    lock.current=true;setBusy(true);setError('');
    try{
      if(editing)await api('grants/permissions',{id:grant.id,previous:grant.scopes,scopes});
      else if(grant)await api('grants/approve',{id:grant.id,scopes});
      else{
        const fields={name:assistantName.trim(),days:Number(days),channel,scopes,...(channel==='mcp'||support)&&{account:chosen}};
        const fingerprint=JSON.stringify(fields);if(request.current?.fingerprint!==fingerprint)request.current={id:crypto.randomUUID(),fingerprint};
        await api('grants/request',{id:request.current.id,...fields});
      }
      onSaved();
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title={title} onClose={()=>{if(!lock.current)close();}}><form className="form" onSubmit={submit}>
    {workOptions.length>0&&canGrantReports&&<Field label="Назначение доступа"><Select value={purpose} onChange={e=>choosePurpose(e.target.value)}>
      <option value="work">Рабочие разделы</option><option value="reports">Технический помощник по обращениям</option>
    </Select></Field>}
    {grant?<p><strong>{grant.name}</strong> · {grant.requester} · {grant.days} дн.</p>:<>
      <Field label="Имя помощника"><input required maxLength={64} value={assistantName} onChange={e=>setName(e.target.value)} placeholder="Например, помощник шефа бара"/></Field>
      <Field label="Способ подключения"><Select value={channel} onChange={e=>setChannel(e.target.value)}><option value="api">Внешний бот по API</option><option value="mcp">ChatGPT или Codex через MCP</option></Select></Field>
      {(channel==='mcp'||support)&&<Field label="Аккаунт сотрудника"><Select value={chosen} onChange={e=>setAccount(e.target.value)}>{accounts.map(m=><option value={m.id} key={m.id}>{m.name}</option>)}</Select></Field>}
      <Field label="Срок действия"><Select value={days} onChange={e=>setDays(Number(e.target.value))}>{[7,30,90].map(n=><option value={n} key={n}>{n} дней</option>)}</Select></Field></>}
    <fieldset className="scope-options"><legend>Разрешённые действия</legend>
      {support?<>
        <p className="scope-hint">Для обращений нужен отдельный доступ. Чтение обязательно. Разрешите ответы, если бот будет обрабатывать обращения.</p>
        {canGrantReports&&<label><input type="checkbox" checked disabled/>{scopeLabels[reportRead]} (обязательно)</label>}
        {canGrantReports&&reportOptions.includes(reportManage)&&<label><input type="checkbox" checked={canReply} onChange={e=>{setCanReply(e.target.checked);setError('');}}/>{scopeLabels[reportManage]}</label>}
        {!canGrantReports&&<p>Для этой заявки потребуется новый запрос с правом чтения обращений.</p>}
      </>:<>
        {!grant&&<p className="scope-hint">Для работы с обращениями выберите «Технический помощник по обращениям» в поле «Назначение доступа».</p>}
        {!scopes.length&&<p className="scope-hint">Выберите хотя бы одно действие.</p>}
        {workOptions.map(code=><label key={code}><input type="checkbox" checked={workSelection.includes(code)} onChange={e=>toggleWork(code,e.target.checked)}/>{scopeLabels[code]}</label>)}
      </>}
    </fieldset>
    <FormError message={error}/><button className="button primary" disabled={busy||!maySubmit}><Check size={17}/>{busy?'Сохраняем…':title}</button></form></Dialog>;
}
export function Assistants({viewer,members,notify}) {
  const [items,setItems]=useState(null),[rev,setRev]=useState(0),[modal,setModal]=useState(null),[error,setError]=useState(''),[busy,setBusy]=useState(false),[secret,setSecret]=useState('');
  const claimRef=useRef(null),lock=useRef(false);
  useEffect(()=>{
    let current=true;
    api('grants').then(r=>{if(current){setItems(r.items);setError('');}}).catch(e=>{if(current)setError(e.message);});
    return ()=>{current=false;};
  },[rev]);
  useEffect(()=>{
    const wake=()=>{if(!document.hidden)setRev(n=>n+1);};
    const poll=setInterval(wake,20000);document.addEventListener('visibilitychange',wake);
    return ()=>{clearInterval(poll);document.removeEventListener('visibilitychange',wake);};
  },[]);
  function close(){if(lock.current)return;setModal(null);setSecret('');}
  function saved(){setModal(null);setRev(n=>n+1);notify('Разрешение сохранено');}
  async function act(action,g){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{
      if(action==='claim'){
        if(claimRef.current?.id!==g.id)claimRef.current={id:g.id,token:'okb_'+hex(crypto.getRandomValues(new Uint8Array(32)))};
        const token=claimRef.current.token;
        const digest=hex(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)));
        await api('grants/claim',{id:g.id,digest});claimRef.current=null;setSecret(token);setModal({type:'secret',grant:g});
      }else{await api('grants/'+action,{id:g.id});setModal(null);notify(action==='reject'?'Запрос отклонён':'Доступ отозван');}
      setRev(x=>x+1);
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <>
    <button className="archive-back" onClick={()=>goto('settings')}><ChevronLeft size={17}/>Настройки</button>
    <div className="page-heading section-heading"><h1>Боты и токены</h1><button className="button primary" onClick={()=>setModal({type:'request'})}><Plus size={16}/>Выдать доступ</button></div>
    <p className="section-intro">Главный администратор выбирает действия и срок доступа для каждого бота.</p>
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button className="text-button" onClick={()=>setRev(n=>n+1)}>Обновить</button></div>}
    {!items&&!error&&<p className="list-loading">Загружаем подключения…</p>}
    {items&&<section className="grant-list">{!items.length?<div className="panel"><Empty icon={Bot} title="Помощников пока нет"/></div>:items.map(g=><article className="panel grant-card" key={g.id}>
      <header><span className="grant-icon">{g.channel==='api'?<KeyRound size={19}/>:<Plug size={19}/>}</span><div><h2>{g.name}</h2><small>{g.channel==='api'?'Внешний API':'ChatGPT / Codex'} · {g.requester}</small></div><span className={'grant-status '+g.status}>{statusLabels[g.status]}</span></header>
      <p>{g.scopes.map(s=>scopeLabels[s]).join(' · ')}</p>
      <div className="grant-meta">{g.expires_at?'До '+formatDate(g.expires_at):'Запрошено на '+g.days+' дн.'}
        {g.last_used_at&&<span> · Обращение <MetaTime at={g.last_used_at}/> · {g.last_action}</span>}</div>
      <div className="grant-actions">{g.status==='pending'&&<><button className="button secondary" onClick={()=>setModal({type:'approve',grant:g})}>Рассмотреть</button><button className="text-button" onClick={()=>setModal({type:'reject',grant:g})}>Отклонить</button></>}
        {g.status==='approved'&&g.channel==='api'&&<button className="button secondary" disabled={busy} onClick={()=>act('claim',g)}><KeyRound size={15}/>Получить токен</button>}
        {g.channel==='api'&&['active','approved'].includes(g.status)&&!g.scopes.includes(reportRead)&&<button className="button secondary" onClick={()=>setModal({type:'permissions',grant:g})}>Изменить права</button>}
        {['active','approved','pending'].includes(g.status)&&<button className="text-button danger" onClick={()=>setModal({type:'revoke',grant:g})}>{g.status==='pending'?'Отозвать запрос':'Отозвать доступ'}</button>}</div>
    </article>)}</section>}
    <details className="integration-guide panel"><summary>Как подключить помощника</summary>
      <h3>ChatGPT и Codex</h3><p>Выберите сотрудника при выдаче доступа. В настройках подключения ChatGPT или Codex укажите адрес ниже и выберите OAuth. Войдите в Okta-Desk под выбранным аккаунтом и подтвердите показанные права.</p>
      <code className="endpoint">https://desk.oktabrew.ru/mcp</code>
      <h3>Внешний бот</h3><p>После выдачи доступа нажмите «Получить токен». Сохраните его в секретах сервера бота. Сервер передаёт токен в заголовке <code>X-Okta-Token</code>. Права действуют в выбранном рабочем формате. Доступ к чату руководства выдаётся отдельно.</p>
      <p><code>GET</code> по адресу ниже возвращает список разрешённых инструментов. Для вызова отправьте туда <code>POST</code> с типом <code>application/json</code>.</p>
      <code className="endpoint">{location.origin}/api/assistant/run</code>
      <pre>{JSON.stringify({tool:'shift_summary',arguments:{}},null,2)}</pre>
      <p>Для скачивания вложений используйте <code>download_path</code> из ответа и тот же заголовок с токеном.</p></details>
    {['request','approve','permissions'].includes(modal?.type)&&<RequestForm editing={modal.type==='permissions'} viewer={viewer} members={members} grant={modal.grant} close={close} onSaved={saved}/>}
    {modal?.type==='secret'&&<Dialog title="Токен помощника" onClose={close}><div className="detail-stack"><p>Сохраните токен «{modal.grant.name}» в секретах сервера. После закрытия он будет скрыт.</p>
      <input className="secret-value" aria-label="Новый токен" readOnly value={secret} onFocus={e=>e.target.select()}/>
      <button className="button secondary" onClick={async()=>{try{await navigator.clipboard.writeText(secret);notify('Токен скопирован');}catch{const field=document.querySelector('.secret-value');field.focus();field.select();notify('Токен выделен для копирования');}}}><Copy size={17}/>Скопировать</button>
      <button className="button primary" onClick={close}>Готово</button></div></Dialog>}
    {['revoke','reject'].includes(modal?.type)&&<Dialog title={modal.type==='reject'?'Отклонить запрос?':'Отозвать доступ?'} onClose={close}><div className="detail-stack"><p>Помощник «{modal.grant.name}» потеряет доступ по этому разрешению.</p><FormError message={error}/>
      <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button><button className="button danger-bg" disabled={busy} onClick={()=>act(modal.type,modal.grant)}>{modal.type==='reject'?'Отклонить':'Отозвать'}</button></div></div></Dialog>}
  </>;
}
