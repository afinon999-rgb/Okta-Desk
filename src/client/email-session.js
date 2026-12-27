import {passwordLengthError,validPassword} from '../password-policy.js';
import {mobileInstallPage} from '../mobile-install.js';
import {beginWebRequest} from './api.js';
import {requestDeadline} from './request-deadline.js';
export {validPassword};

const registrationPath=pathname=>pathname==='/register'||pathname==='/register/';
const recoveryPath=pathname=>pathname==='/recover'||pathname==='/recover/';

// Only fixed, same-origin application destinations survive an external sign-in handoff.
export function androidInstallEntry(location){
  return location.pathname===mobileInstallPage||(location.pathname==='/'&&new URLSearchParams(location.search).get('install')==='android');
}
export const androidNoticePath='/?notifications=android';
export function androidNoticeEntry(location){
  return location.pathname==='/'&&new URLSearchParams(location.search).get('notifications')==='android';
}
export function signInDestination(location){
  if(androidInstallEntry(location))return location.pathname===mobileInstallPage?mobileInstallPage:'/?install=android';
  return androidNoticeEntry(location)?androidNoticePath:'/';
}

export function leavePublicEntry(location,history){
  if(registrationPath(location.pathname)||recoveryPath(location.pathname))history.replaceState(null,'','/');
}

export function initialEmailEntry(location,history){
  const link=takePasswordLink(location,history);
  if(link)return link;
  if(androidInstallEntry(location))return {page:'android-install',direct:true};
  if(registrationPath(location.pathname))return {page:'apply',direct:true};
  if(recoveryPath(location.pathname))return {page:location.hash==='#code'?'backup':'recovery',direct:true};
  return {page:'app'};
}

// Keep a link secret only for the lifetime of this page. It must never go through the application router.
export function takePasswordLink(location,history) {
  const match=/^#(activate|reset)(?:\/(.*))?$/.exec(location.hash);
  if(!match)return null;
  history.replaceState(null,'',registrationPath(location.pathname)||recoveryPath(location.pathname)?'/':location.pathname);
  const raw=match[2]||'';
  return {page:match[1],token:/^[A-Za-z0-9_-]{43}$/.test(raw)?raw:''};
}

export const sessionNoticeKey='okta-email-session-notice';
export function publishSessionNotice(action) {
  try{localStorage.setItem(sessionNoticeKey,action+'/'+crypto.randomUUID());}catch{}
}

export function passwordChangeIssue(current,next,confirmation){
  if(!validPassword(next))return passwordLengthError;
  if(next!==confirmation)return 'Новый пароль и его повтор не совпадают.';
  if(current===next)return 'Придумайте пароль, который отличается от текущего.';
  return '';
}
export const recoveryExplanation='Если к этой почте привязан аккаунт, владелец увидит запрос на восстановление. Обратитесь к нему за ссылкой для смены пароля.';

export function emailAuth(action,body,credentials='same-origin',signal) {
  let status;
  const release=beginWebRequest();
  return requestDeadline(async own=>{
  let response;
  try{response=await fetch('/api/auth/'+action,{method:'POST',credentials,cache:'no-store',referrerPolicy:'same-origin',
    headers:{'Content-Type':'application/json'},body:JSON.stringify(body),signal:own});}catch{throw new Error('Операция не подтверждена. Проверьте подключение и результат перед повтором.');}
  status=response.status;
  let result;
  try{result=await response.json();}catch{throw new Error('Не удалось подтвердить операцию. Проверьте результат перед повтором.');}
  if(!response.ok){const error=new Error(result.error||'Не удалось выполнить запрос. Попробуйте ещё раз.');error.status=response.status;throw error;}
  return result;
  },{timeoutMs:20000,signal,message:'Не удалось подтвердить операцию. Проверьте результат перед повтором.'})
    .catch(error=>{if([401,403,429].includes(status))error.status=status;throw error;}).finally(release);
}
