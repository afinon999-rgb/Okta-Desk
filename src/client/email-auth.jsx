import {useRequestSignal} from './request-signal.js';
import {PrivacyNotice} from './privacy-notice.jsx';
import {readDateText} from './date-value.js';
import {DateInput} from './date-input.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {ArrowLeft,Coffee,MailCheck,Sandwich} from 'lucide-react';
import {formats} from '../collections.js';
import {genders,validBirthDate,validFullName} from '../registration.js';
import {signupRoles,otherRoleHint} from '../roles.js';
import {cafeDay} from '../shared.js';
import {Field,FormError,RequiredMark,Select} from './ui.jsx';
import {WorkplaceField,workplaceValues} from './workplace.jsx';
import {androidNoticeEntry,emailAuth,leavePublicEntry,passwordChangeIssue,recoveryExplanation,signInDestination,validPassword} from './email-session.js';
import {navigateTop,sitesExitPath} from './account-device.js';
import {passwordLengthError} from '../password-policy.js';
import {PasswordField} from './password-field.jsx';
import {PublicInstallOptions} from './install-options.jsx';

const sitesLoginAvailable=()=>!document.documentElement.hasAttribute('data-desk-email-only');
const titles={login:'Войти в команду',apply:'Регистрация сотрудника',recovery:'Восстановить доступ',backup:'Восстановление по коду',reset:'Новый пароль',activate:'Задать пароль',applied:'Заявка отправлена',requested:'Запрос принят'};
const descriptions={apply:'Выберите, где вы работаете. Владелец проверит заявку и откроет доступ.',recovery:'Укажите почту, с которой вы входите в Okta-Desk.',activate:'Задайте пароль, чтобы входить в свой аккаунт по электронной почте.',reset:'Придумайте новый пароль для входа в Okta-Desk.',applied:'Если это ваша первая заявка, войдите с указанной почтой и паролем, чтобы проверить статус.'};

function FormatField({format,onSelect}){
  return <fieldset className="email-formats"><legend>Формат заведения<RequiredMark/></legend><div>
    {Object.entries(formats).map(([id,title])=>{const Icon=id==='brew'?Coffee:Sandwich;return <label key={id}><input type="radio" name="format" required value={id} checked={format===id} onChange={()=>onSelect(id)}/><Icon size={19}/><span>{title}</span></label>;})}
  </div></fieldset>;
}
function ApplicantFields(){
  const [role,setRole]=useState('');
  return <><Field label="ФИО" requiredMark><input name="full_name" autoComplete="name" required maxLength={120} placeholder="Фамилия, имя, отчество (если есть)"/></Field>
    <Field label="Телефон" requiredMark><input name="phone" type="tel" autoComplete="tel" required maxLength={40}/></Field><small>Номер виден сотрудникам вашего формата в справочнике и участникам совместных чатов, в том числе сотрудникам другого формата.</small>
    <div className="email-pair"><DateInput label="Дата рождения" name="birth_date" autoComplete="bday" required requiredMark max={cafeDay()}/>
      <Field label="Пол" requiredMark><Select name="gender" aria-label="Пол" required defaultValue=""><option value="" disabled>Выберите</option>{Object.entries(genders).map(([id,title])=><option key={id} value={id}>{title}</option>)}</Select></Field></div>
    <Field label="Должность" requiredMark><Select name="role" aria-label="Должность" required value={role} onChange={e=>setRole(e.target.value)}><option value="" disabled>Выберите должность</option>{Object.entries(signupRoles).map(([id,title])=><option key={id} value={id}>{title}</option>)}</Select></Field>
    {role==='other'&&<small className="registration-access-hint" role="status">{otherRoleHint}</small>}
    <Field label="Сообщение владельцу (необязательно)"><textarea name="note" rows={2} maxLength={600} placeholder="Например, когда вы выходите на первую смену"/></Field></>;
}
function dismissKeyboardOnBackground(event){
  if(!event.target.matches('.email-screen, .email-scroll, .email-sheet')) return;
  const field=document.activeElement;
  if(field?.matches('input, textarea') && event.currentTarget.contains(field)) field.blur();
}

export function EmailAccess({entry,onSignedIn,onDismissLink,onNative}){
  const [page,setPage]=useState(entry.page),[email,setEmail]=useState(entry.email||''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(entry.notice||'');
  const signal=useRequestSignal(page+'/'+(entry.member||'')+'/'+(entry.token||''));
  const auth=(action,body,credentials)=>emailAuth(action,body,credentials,signal);
  const [format,setFormat]=useState(entry.format||'');
  const lock=useRef(false),container=useRef(null),heading=useRef(null),lastPage=useRef(page);
  useEffect(()=>{lock.current=false;setBusy(false);},[signal]);
  const submitted=page==='applied'||page==='requested',reset=['reset','activate'].includes(page),isApply=page==='apply',isLogin=page==='login';
  const reapply=Boolean(isApply&&entry.reapply),title=reapply?'Обновить анкету':titles[page];
  useEffect(()=>{
    document.title=title+' · Okta-Desk';
    if(page!==lastPage.current){container.current?.scrollTo?.(0,0);heading.current?.focus({preventScroll:true});lastPage.current=page;}
  },[page,title]);
  function go(next){setError('');setNotice('');if(reset||entry.direct){onDismissLink({page:next,email});return;}setPage(next);}
  async function nativeLogin(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await auth('use-sites',{});onNative();navigateTop('/signin-with-chatgpt?return_to='+encodeURIComponent(signInDestination(window.location)));}
    catch(e){if(!signal.aborted)setError(e.message);}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  async function submit(event){
    event.preventDefault();if(lock.current)return;
    const form=new FormData(event.currentTarget),values=Object.fromEntries(form);
    if(values.email)values.email=values.email.trim();
    if(reset||page==='backup'){const issue=passwordChangeIssue(null,values.password,values.confirm_password);if(issue){setError(issue);return;}}
    if(isApply)Object.assign(values,workplaceValues(form),{birth_date:readDateText(values.birth_date||'')});
    if(isApply&&!values.workplace){setError('Укажите основное место работы.');return;}
    if(isApply&&!validPassword(values.password)){setError(passwordLengthError);return;}
    if(isApply&&!validFullName(values.full_name)){setError('Введите фамилию и имя. Отчество добавьте, если оно есть.');return;}
    if(isApply&&!validBirthDate(values.birth_date)){setError('Проверьте дату рождения.');return;}
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(isLogin){const session=await auth('login',values);onSignedIn(session.member_id);}
      else if(isApply){
        await auth('apply',values,reapply?'same-origin':'omit');
        leavePublicEntry(window.location,window.history);
        if(reapply){onDismissLink({page:'app',expectedMember:entry.member});return;}
        try{const session=await auth('login',{email:values.email,password:values.password});onSignedIn(session.member_id);}
        catch{if(!signal.aborted)setPage('applied');}
      }
      else if(page==='recovery'){await auth('recovery',{email:values.email});setPage('requested');}
      else if(reset||page==='backup'){
        const result=page==='backup'
          ?await auth('recover-code',{email:values.email,code:values.code,new_password:values.password},'omit')
          :await auth(page,{password:values.password,token:entry.token});
        try{const session=await auth('login',{email:result.email,password:values.password});onSignedIn(session.member_id);}
        catch{if(!signal.aborted)onDismissLink({page:'login',email:result.email,notice:'Пароль сохранён. Войдите с новым паролем.'});}
      }
    }catch(e){if(!signal.aborted)setError(e.message);}finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  return <main className="email-screen" onClick={dismissKeyboardOnBackground}><div className="email-scroll" ref={container}><section className="email-sheet" aria-labelledby="email-title">
    <div className="email-brand">Okta-Desk</div>
    {!isLogin&&!submitted&&<button type="button" className="email-back" disabled={busy} onClick={()=>reapply?onDismissLink({page:'app',expectedMember:entry.member}):go('login')}><ArrowLeft size={16}/>{reapply?'К статусу заявки':'Ко входу'}</button>}
    {submitted&&<span className="email-success-icon" aria-hidden="true"><MailCheck size={26}/></span>}
    <h1 id="email-title" ref={heading} tabIndex={-1}>{title}</h1>
    {isLogin&&androidNoticeEntry(window.location)&&<p className="email-intro">Войдите в рабочий аккаунт, для которого хотите включить уведомления на этом телефоне.</p>}
    {descriptions[page]&&<p className="email-intro">{entry.direct&&isApply?'Выберите рабочий формат и заполните свою анкету. После отправки на этом устройстве откроется аккаунт с указанной почтой.':reapply?'Заполните анкету заново и укажите действующий пароль. Владелец получит обновлённую заявку.':descriptions[page]}</p>}
    <PrivacyNotice/>
    {notice&&<p className="email-notice" role="status">{notice}</p>}{isLogin&&sitesLoginAvailable()&&entry.finishSites&&<a className="email-link" target="_top" href={sitesExitPath}>Завершить выход через ChatGPT</a>}
    {submitted?<div className="email-result">
      {page==='requested'&&<p>{recoveryExplanation}</p>}
      <button className="button primary" onClick={()=>go('login')}>Перейти ко входу</button></div>
    :reset&&!entry.token?<div className="email-result"><p role="alert">Ссылка неполная. Запросите новую ссылку для восстановления.</p><button className="button primary" onClick={()=>go('recovery')}>Восстановить доступ</button></div>
    :<form key={page} className="email-form" onSubmit={submit}><fieldset disabled={busy}>
      {isApply&&<><FormatField format={format} onSelect={setFormat}/><WorkplaceField format={format} initial={entry.workplace} initialPlaces={entry.workplaces}/></>}
      {!reset&&<Field label="Электронная почта" requiredMark={isApply}><input type="email" name="email" inputMode="email" autoCapitalize="none" autoComplete={isLogin?'username':'email'} spellCheck={false} maxLength={254} readOnly={reapply} required placeholder="name@example.ru" value={email} onChange={e=>setEmail(e.target.value)}/></Field>}
      {page==='backup'&&<Field label="Резервный код"><input name="code" type="text" autoComplete="off" autoCapitalize="characters" spellCheck={false} required maxLength={100} placeholder="Код, сохранённый из профиля"/></Field>}
      {(isLogin||isApply||reset||page==='backup')&&<PasswordField requiredMark={isApply} isNew={!isLogin&&!reapply} disabled={busy}/>}
      {(reset||page==='backup')&&<PasswordField name="confirm_password" label="Повторите новый пароль" isNew hint={false} disabled={busy}/>}
      {isApply&&<ApplicantFields/>}
      {isLogin&&<button type="button" className="email-link email-forgot" onClick={()=>go('recovery')}>Забыли пароль?</button>}
      <FormError message={error}/>
      {isApply&&<PrivacyNotice beforeSubmit/>}
      <button className="button primary" disabled={busy} type="submit">{busy?'Подождите…':isLogin?'Войти':isApply?'Отправить заявку':reset||page==='backup'?'Сохранить пароль и войти':'Запросить восстановление'}</button>
      {page==='recovery'&&<button className="button secondary" type="button" onClick={()=>go('backup')}>У меня есть резервный код</button>}
      {page==='backup'&&<button className="email-link" type="button" onClick={()=>go('recovery')}>Восстановить через владельца</button>}
      {isLogin&&<button className="button secondary" type="button" onClick={()=>go('apply')}>Зарегистрироваться</button>}
    </fieldset></form>}
    {isLogin&&sitesLoginAvailable()&&<button className="email-native" type="button" disabled={busy} onClick={nativeLogin}>Вход через ChatGPT</button>}
    {isLogin&&<PublicInstallOptions/>}
  </section></div></main>;
}
