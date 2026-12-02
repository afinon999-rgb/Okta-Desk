import React,{useRef,useState} from 'react';
import {api,FormError} from './ui.jsx';
import {PasswordField} from './password-field.jsx';

export function RecoveryCodeSettings({viewer}){
  const [open,setOpen]=useState(false),[code,setCode]=useState(''),[busy,setBusy]=useState(false);
  const [notice,setNotice]=useState(''),[error,setError]=useState('');
  const submitting=useRef(false),display=useRef(null);
  if(!viewer.staff_access)return null;
  if(viewer.is_owner&&viewer.auth_method!=='sites')return <p>Резервный код владельца можно выпустить после входа через ChatGPT.</p>;
  function close(){setCode('');setError('');setNotice('');setOpen(false);}
  async function generate(event){
    event.preventDefault();
    if(submitting.current)return;
    const form=event.currentTarget;
    submitting.current=true;setBusy(true);setError('');
    try{
      const result=await api('account/recovery-code',{current_password:new FormData(form).get('current_password')});
      form.reset();setCode(result.code);
    }catch(e){setError(e.message);}finally{submitting.current=false;setBusy(false);}
  }
  async function copy(){
    try{await navigator.clipboard.writeText(code);setNotice('Код скопирован.');}
    catch{display.current?.focus();display.current?.select();setNotice('Код выделен. Скопируйте его с помощью меню телефона.');}
  }
  return <div className="backup-code-settings">
    <button className="account-password-link" type="button" aria-expanded={open} disabled={busy} onClick={()=>open?close():setOpen(true)}>Резервный код</button>
    {open&&(code?<div className="backup-code-result">
      <p>Сохраните код в менеджере паролей. Он показывается один раз и позволит восстановить доступ без обращения к владельцу.</p>
      <input aria-label="Ваш резервный код" readOnly ref={display} value={code} onFocus={e=>e.target.select()}/>
      <div className="button-row"><button className="button secondary" type="button" onClick={copy}>Скопировать</button><button className="button primary" type="button" onClick={close}>Сохранил</button></div>
      {notice&&<p role="status">{notice}</p>}
    </div>:<form className="email-form" onSubmit={generate}><fieldset disabled={busy}>
      <p>Код действует один раз. Выпуск нового кода или смена пароля отменяет предыдущий код.</p>
      <PasswordField name="current_password" label="Текущий пароль" disabled={busy}/>
      <FormError message={error}/><button className="button secondary" type="submit">{busy?'Готовим код…':'Создать резервный код'}</button>
    </fieldset></form>)}
  </div>;
}
