import {PrivacyNotice} from './privacy-notice.jsx';
import {DateInput} from './date-input.jsx';
import './registration.css';
import {HomeNotes} from './home-personal.jsx';
import React,{useRef,useState} from 'react';
import { Check,ChevronDown,Coffee,Sandwich,Settings2 } from 'lucide-react';
import {cafeDay} from '../shared.js';
import {genders,validBirthDate,validFullName} from '../registration.js';
import {signupRoles,roleName,otherRoleHint} from '../roles.js';
import { formats } from '../collections.js';
import { api,FormError,Field,RequiredMark,Select } from './ui.jsx';
import {WorkplaceField,workplaceValues} from './workplace.jsx';

export function FormatLabel({viewer,open}){
  const label=formats[viewer.active_format];
  if(!viewer.dual_access&&!viewer.is_owner)return <span className="brand-format">{label}</span>;
  return <button type="button" className="brand-format format-switch" aria-haspopup="dialog"
    aria-label={'Сменить формат · '+label} onClick={open}>{label}<ChevronDown size={14} aria-hidden="true"/></button>;
}
export function FormatChoice({viewer,first,onSaved,accountMenu}){
  const [selected,setSelected]=useState(first?(viewer.home_format||''):viewer.active_format),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const [role,setRole]=useState(''),[note,setNote]=useState('');
  const [name,setName]=useState(()=>validFullName(viewer.name)?viewer.name:'');
  const [birthDate,setBirthDate]=useState(''),[gender,setGender]=useState('');
  const needsRole=first&&viewer.needs_role,hasFormat=first&&Boolean(viewer.home_format);
  const ready=selected&&(!needsRole||role)&&(!first||(viewer.account_email&&name.trim()&&birthDate&&gender));
  const lock=useRef(false);
  async function submit(e){
    e.preventDefault();
    if(!ready||lock.current)return;
    const places=first?workplaceValues(new FormData(e.currentTarget)):null;
    if(first&&!places.workplace){setError('Укажите основное место работы.');return;}
    if(first&&!validFullName(name)){setError('Введите фамилию и имя. Отчество добавьте, если оно есть.');return;}
    if(first&&!validBirthDate(birthDate)){setError('Проверьте дату рождения.');return;}
    lock.current=true;setBusy(true);setError('');
    try{await api(first?'format/choose':'format/switch',{format:selected,...needsRole&&{role},
      ...first&&{email:viewer.account_email,phone:new FormData(e.currentTarget).get('phone'),full_name:name,birth_date:birthDate,gender,...places,...!viewer.is_owner&&{note}}});await onSaved();}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  const choices=<form className="format-picker" onSubmit={submit}>
    {!hasFormat&&<fieldset disabled={busy}><legend className={first?undefined:'sr-only'}>Формат заведения{first&&<RequiredMark/>}</legend>
      {Object.entries(formats).map(([id,label])=>{const Icon=id==='brew'?Coffee:Sandwich;return <label key={id} className={'format-option '+id}>
        <input type="radio" name="format" required={first} value={id} checked={selected===id} onChange={()=>setSelected(id)}/>
        <span className="format-icon"><Icon size={27} strokeWidth={1.65}/></span><span className="format-text"><strong>{label}</strong><small>{id==='brew'?'Кофейня':'Фастфуд'}</small></span>
        <span className="format-mark" aria-hidden="true">{selected===id&&<Check size={14}/>}</span>
      </label>;})}
    </fieldset>}
    {first&&<div className="registration-fields">
      <WorkplaceField format={selected} initial={viewer.workplace} initialPlaces={viewer.workplaces} disabled={busy}/>
      <Field label="Почта аккаунта" requiredMark><input type="email" name="email" autoComplete="email" required readOnly value={viewer.account_email||''} aria-describedby="registration-email-help"/></Field>
      <p id="registration-email-help">Адрес получен при входе через ChatGPT.</p>
      <Field label="ФИО" requiredMark><input name="full_name" autoComplete="name" required maxLength={120} value={name} disabled={busy}
        placeholder="Фамилия, имя и отчество (если есть)" onChange={e=>setName(e.target.value)}/></Field>
      <Field label="Телефон" requiredMark><input name="phone" type="tel" autoComplete="tel" required maxLength={40}/></Field><small>Номер виден сотрудникам вашего формата в справочнике и участникам совместных чатов, в том числе сотрудникам другого формата.</small>
      <div className="registration-pair">
        <DateInput label="Дата рождения" name="birth_date" autoComplete="bday" required requiredMark max={cafeDay()} value={birthDate} disabled={busy} onChange={setBirthDate}/>
        <Field label="Пол" requiredMark><Select name="gender" required value={gender} disabled={busy} onChange={e=>setGender(e.target.value)}><option value="" disabled>Выберите</option>
          {Object.entries(genders).map(([id,label])=><option value={id} key={id}>{label}</option>)}</Select></Field>
      </div>
    </div>}
    {first&&!needsRole&&<Field label="Ваша должность"><input readOnly value={roleName(viewer)}/></Field>}
    {needsRole&&<Field label="Ваша должность" requiredMark><Select name="role" value={role} required disabled={busy} onChange={e=>setRole(e.target.value)}><option value="" disabled>Выберите должность</option>
      {Object.entries(signupRoles).map(([id,title])=><option value={id} key={id}>{title}</option>)}</Select></Field>}
    {needsRole&&role==='other'&&<small className="registration-access-hint" role="status">{otherRoleHint}</small>}
    {first&&!viewer.is_owner&&<Field label="Сообщение владельцу (необязательно)"><textarea name="note" rows={2} maxLength={600} value={note} disabled={busy} onChange={e=>setNote(e.target.value)}/></Field>}
    <FormError message={error}/>{first&&<PrivacyNotice beforeSubmit/>}<button className="button primary" disabled={!ready||busy}>{busy?'Открываем…':first?(viewer.is_owner?'Продолжить':'Отправить заявку'):'Открыть формат'}</button></form>;
  return first?<main className="format-welcome"><div className="format-sheet"><span className="login-brand">Okta-Desk</span>
    <h1>Регистрация</h1><p>{hasFormat?'Рабочий формат — '+formats[viewer.home_format]+'. Заполните анкету сотрудника.':'Выберите формат заведения и заполните анкету сотрудника.'}</p><PrivacyNotice/>{choices}{accountMenu}</div></main>:choices;
}

export function ApprovalStatus({viewer,refresh,error,accountMenu,reapply}){
  const [busy,setBusy]=useState(false),[note,setNote]=useState(''),[sent,setSent]=useState(false),[sendError,setSendError]=useState('');
  const lock=useRef(false);
  const canAddNote=!viewer.staff_contacted&&!sent;
  const declined=viewer.staff_approval==='declined';
  async function submit(e){
    e.preventDefault();
    if(lock.current)return;
    lock.current=true;setBusy(true);setSendError('');
    try{await api('staff/contact',{note:note.trim()});setSent(true);setNote('');await refresh();}
    catch(err){setSendError(err.message);}finally{lock.current=false;setBusy(false);}
  }
  return <main className="format-welcome"><div className="format-sheet">
    <span className="login-brand">Okta-Desk</span><h1>{declined?'Заявка отклонена':'Заявка у владельца'}</h1>
    <p>{declined?'Владелец отклонил заявку. Если это ошибка, обратитесь к нему в заведении.':'Владелец получил вашу заявку. После одобрения здесь откроется ваш рабочий формат.'}</p>
    <FormError message={sendError||error}/>
    {viewer.mailbox_code&&!declined&&<details className="email-proof"><summary>Подтверждение почты по запросу владельца</summary><p>Если владелец попросил подтвердить почту, отправьте этот код с адреса {viewer.account_email} на рабочую почту владельца.</p><code>{viewer.mailbox_code}</code>
      {viewer.mailbox_contact?<a className="button secondary" href={'mailto:'+encodeURIComponent(viewer.mailbox_contact).replace('%40','@')+'?subject='+encodeURIComponent('Подтверждение почты Okta-Desk')+'&body='+encodeURIComponent('Мой код в Okta-Desk — '+viewer.mailbox_code)}>Подготовить письмо</a>:<small>Рабочий адрес можно уточнить у руководителя вашей точки.</small>}
    </details>}
    {viewer.can_reapply&&<button type="button" className="button secondary" onClick={reapply}>Обновить анкету</button>}
    {canAddNote&&<details className="registration-extra-note"><summary>{declined?'Отправить заявку повторно':'Добавить сообщение владельцу'}</summary><form className="format-picker" onSubmit={submit}>
      <Field label="Личное сообщение (необязательно)"><textarea name="contact_note" rows={3} maxLength={600} value={note} disabled={busy}
        onChange={e=>setNote(e.target.value)} placeholder="Например, я выхожу на смену в баре. Прошу открыть доступ."/></Field>
      <button className="button primary" disabled={busy}>{busy?'Отправляем…':'Отправить владельцу'}</button>
    </form></details>}
    <div className="approval-actions">
      <button type="button" className="button secondary" disabled={busy} onClick={async()=>{setBusy(true);try{await refresh();}finally{setBusy(false);}}}>{busy?'Проверяем…':'Проверить статус'}</button>
      {accountMenu}
    </div>
  </div></main>;
}
export function FestHome({viewer,settings,mailButton,bellButton,applicationsButton,emailSettings,accountMenu,teamButton,installOptions,workLinks,notes}){
  return <main className="format-welcome fest-home">
    <div className="format-sheet fest-sheet">
      <header className="fest-identity">
        <div className="fest-branding"><span className="login-brand">Okta-Desk</span><FormatLabel viewer={viewer} open={settings}/></div>
        {bellButton}{viewer.is_owner&&mailButton}
      </header>
      <div className="fest-cover">
        <h1>Команда<br/>Окта-Фест</h1>
        <span className="fest-cover-photo" aria-hidden="true"><img src="/photos/croissant.webp" width="560" height="400" alt=""/></span>
      </div>
      <div className="format-links fest-links">
        {workLinks}
        {Boolean(viewer.dual_access||viewer.is_owner)&&<button className="button secondary" onClick={settings}><Settings2 size={17}/>Настройки</button>}
        {emailSettings&&<button type="button" className="button secondary" onClick={emailSettings}>Вход по электронной почте</button>}
        {viewer.is_owner&&applicationsButton}{teamButton}{!viewer.is_owner&&mailButton}{accountMenu}
      </div>
      {notes&&<HomeNotes notes={notes}/>}
      {installOptions}
    </div>
  </main>;
}
