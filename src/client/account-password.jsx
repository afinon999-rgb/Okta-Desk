import React,{useRef,useState} from 'react';
import {ChevronLeft,KeyRound} from 'lucide-react';
import {api,Field,FormError} from './ui.jsx';
import {deferredPage,PageContent} from './deferred-page.jsx';
import {emailAuth,passwordChangeIssue,recoveryExplanation} from './email-session.js';
import {PasswordField} from './password-field.jsx';
import {RecoveryCodeSettings} from './recovery-code.jsx';

const EmailLoginSettings=deferredPage(()=>import('./mail-delivery.jsx'),null,'EmailLoginSettings');

export function AccountPassword({viewer,showEnrollment=true}){
  const [page,setPage]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false),lock=useRef(false),opener=useRef(null);
  const hasPassword=viewer.email_login_enabled||viewer.auth_method==='email';
  function open(next){setPage(next);setError('');setNotice('');}
  function back(message=''){setPage('');setError('');setNotice(message);requestAnimationFrame(()=>opener.current?.focus({preventScroll:true}));}
  async function submit(event){
    event.preventDefault();if(lock.current)return;
    const form=event.currentTarget,fields=new FormData(form);
    lock.current=true;setBusy(true);setError('');setNotice('');
    try{
      if(page==='recovery'){
        await emailAuth('recovery',{email:fields.get('email').trim()});
        back(recoveryExplanation);
      }else{
        const current=fields.get('current_password'),next=fields.get('new_password');
        const issue=passwordChangeIssue(current,next,fields.get('confirm_password'));
        if(issue){setError(issue);return;}
        await api('account/password',{current_password:current,new_password:next});
        form.reset();back('Пароль изменён. Другие сеансы входа по почте завершены.');
      }
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  if(!hasPassword&&!showEnrollment)return null;
  if(!hasPassword&&(!viewer.staff_access||viewer.auth_method!=='sites'))return <p className="account-owner-note">Вы вошли через ChatGPT. Подключить пароль Okta-Desk можно после одобрения заявки.</p>;
  if(!page)return <div className="account-password-start"><button ref={opener} type="button" className="menu-choice account-password-link" onClick={()=>open(hasPassword?'change':'enroll')}><span className="icon-tile all"><KeyRound size={21}/></span><span><strong>{hasPassword?'Сменить пароль':'Подключить вход по почте'}</strong></span></button>
    {notice&&<p role="status" className="account-password-notice">{notice}</p>}</div>;
  const title=page==='change'?'Смена пароля':page==='recovery'?'Восстановление пароля':'Подключить вход по почте';
  return <section className="account-password" aria-label={title}>
    <button type="button" className="account-password-link" disabled={busy} onClick={()=>back()}><ChevronLeft size={16}/>Назад</button>
    <h3>{title}</h3>
    {page==='enroll'?<><p>Сейчас вы входите через ChatGPT. Для входа по почте можно задать отдельный пароль Okta-Desk.</p><PageContent><EmailLoginSettings viewer={viewer}/></PageContent></>:<form key={page} className="email-form" onSubmit={submit}><fieldset disabled={busy}>
      {page==='recovery'?<><p>Запрос поступит владельцу. Он сможет подготовить ссылку для смены пароля.</p>
        <Field label="Электронная почта аккаунта"><input type="email" name="email" required defaultValue={viewer.account_email||''} autoComplete="email" spellCheck={false} autoCapitalize="none" inputMode="email" maxLength={254}/></Field></>:<>
        <PasswordField name="current_password" label="Текущий пароль" disabled={busy}/>
        <PasswordField name="new_password" isNew disabled={busy}/>
        <PasswordField name="confirm_password" label="Повторите новый пароль" isNew hint={false} disabled={busy}/>
        <button className="email-link email-forgot" type="button" onClick={()=>open('recovery')}>Забыли пароль?</button></>}
      <FormError message={error}/><button type="submit" className="button primary" disabled={busy}>{busy?'Подождите…':page==='recovery'?'Запросить восстановление':'Сохранить новый пароль'}</button>
    </fieldset></form>}
    {page==='change'&&<RecoveryCodeSettings viewer={viewer}/>}
    {page==='recovery'&&<a className="account-password-link" href="/recover#code">У меня есть резервный код</a>}
  </section>;
}
