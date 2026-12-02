import React,{useEffect,useRef,useState} from 'react';
import {Check,Copy,Mail,X} from 'lucide-react';
import {api,FormError,IconButton} from './ui.jsx';

const expiresFormat=new Intl.DateTimeFormat('ru-RU',{timeZone:'Europe/Moscow',day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'});
function checkedReceipt(result){
  if(!result||!['activate','reset'].includes(result.purpose)||typeof result.email!=='string'||!/^\S+@\S+\.\S+$/.test(result.email)||/[\s,;]/.test(result.email)||!Number.isSafeInteger(result.expires_at))return null;
  try{
    const url=new URL(result.url,location.origin);
    if(url.origin!==location.origin||url.username||url.password||url.pathname!=='/'||url.search||!new RegExp('^#'+result.purpose+'/[A-Za-z0-9_-]+$').test(url.hash))return null;
    return {...result,url:url.href};
  }catch{return null;}
}
export function MailDelivery({result,close}){
  const [copied,setCopied]=useState(false),[manual,setManual]=useState(false),[expired,setExpired]=useState(()=>result.expires_at<=Date.now());
  const fallback=useRef(null);
  const receipt=checkedReceipt(result);
  useEffect(()=>{
    const at=result.expires_at;
    const update=()=>setExpired(!Number.isSafeInteger(at)||at<=Date.now());
    const timer=window.setTimeout(update,Math.max(0,at-Date.now())+5);
    document.addEventListener('visibilitychange',update);
    return ()=>{window.clearTimeout(timer);document.removeEventListener('visibilitychange',update);};
  },[result.expires_at]);
  useEffect(()=>{if(manual&&fallback.current){fallback.current.focus();fallback.current.select();}},[manual]);
  if(!receipt)return <FormError message="Не удалось проверить ссылку. Создайте новую ссылку для этого адреса."/>;
  const {email,url,expires_at,purpose}=receipt;
  const task=purpose==='reset'?'Сброс пароля':'Активация входа';
  const deadline=expiresFormat.format(expires_at)+' МСК';
  const body=(purpose==='reset'?'Чтобы установить новый пароль для Okta-Desk, откройте одноразовую ссылку.':'Чтобы подтвердить почту и создать пароль для Okta-Desk, откройте одноразовую ссылку.')+'\n\n'+url+'\n\nСрок действия — до '+deadline+'. Если вы не запрашивали доступ, можно пропустить это письмо.';
  const mailto='mailto:'+encodeURIComponent(email).replace('%40','@')+'?subject='+encodeURIComponent(task+' в Okta-Desk')+'&body='+encodeURIComponent(body);
  async function copy(){
    try{await navigator.clipboard.writeText(url);setCopied(true);setManual(false);}
    catch{setManual(true);}
  }
  return <section className="mail-delivery" aria-label="Письмо со ссылкой">
    <div className="mail-delivery-head"><Mail size={19} aria-hidden="true"/><strong>{task}</strong><IconButton icon={X} label="Скрыть письмо со ссылкой" onClick={close}/></div>
    <div className="mail-recipient"><small>Получатель</small><strong>{email}</strong></div>
    {expired?<p role="status">Срок действия ссылки истёк. Создайте новую.</p>:<>
      <p>Ссылка действует до {deadline}. Кнопка откроет черновик в почтовом приложении. Проверьте адрес и отправьте письмо.</p>
      <div className="button-row"><a className="button primary" href={mailto} rel="noreferrer"><Mail size={16}/>Открыть письмо</a>
        <button type="button" className="button secondary" onClick={copy}>{copied?<Check size={16}/>:<Copy size={16}/>} {copied?'Скопировано':'Скопировать ссылку'}</button></div>
      {manual&&<label className="field"><span>Скопируйте выделенную ссылку</span><input ref={fallback} readOnly type="text" value={url} onFocus={e=>e.currentTarget.select()}/></label>}
    </>}
  </section>;
}
export function EmailLoginSettings({viewer}){
  const [result,setResult]=useState(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function prepare(){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setResult(null);
    try{setResult(await api('staff/email-self',{}));}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  if(viewer.auth_method!=='sites'||!viewer.staff_access)return null;
  if(viewer.email_login_enabled)return <p>Вход по почте уже подключён.</p>;
  return <div className="email-enrollment">
    <p>{viewer.is_owner?'Создайте одноразовую ссылку для своего аккаунта и отправьте её на свою почту. По ней можно задать пароль.':'Заявка поступит владельцу. Ссылку для создания пароля он отправит на почту вашего аккаунта.'}</p>
    {result?.url&&<MailDelivery key={result.url} result={result} close={()=>setResult(null)}/>}
    {result?.requested?<p role="status">Заявка передана владельцу. Адрес для письма — <strong>{result.email}</strong>.</p>:
      <button type="button" className="button secondary" disabled={busy} onClick={prepare}>{busy?'Готовим заявку…':result?.url?'Заменить ссылку':viewer.is_owner?'Подготовить ссылку на мою почту':'Запросить вход по почте'}</button>}
    {result?.url&&<small>При замене предыдущая ссылка утратит силу.</small>}
    <FormError message={error}/>
  </div>;
}
