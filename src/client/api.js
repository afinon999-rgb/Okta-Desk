import {requestDeadline} from './request-deadline.js';
import {recoverStateRead} from './read-recovery.js';
let workspace='',account='';

export function setClientWorkspace(value,viewerId){
  workspace=value||'';
  if(viewerId)account=viewerId;
}
export function sessionHeaders(){
  return {...workspace&&{'X-Okta-Format':workspace},...account&&{'X-Okta-Account':account}};
}

function responseError(status,writing){
  if(status===401)return 'Войдите в аккаунт и попробуйте ещё раз.';
  if(status===403)return 'Недостаточно прав для этого действия.';
  if(status===404)return 'Запрошенные данные недоступны.';
  if(status===429)return 'Слишком много запросов. Попробуйте чуть позже.';
  if(status>=500)return 'Сервис временно недоступен. Попробуйте ещё раз.';
  if(status>=200&&status<300)return 'Сервис вернул неожиданный ответ. Обновите данные и проверьте результат.';
  return writing?'Не удалось сохранить изменения.':'Не удалось загрузить данные.';
}

async function requestJson(path,data,previous,signal,onResponse){
  const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
  const headers=path.split('?')[0]==='state'?{}:sessionHeaders();
  if(previous?.etag)headers['If-None-Match']=previous.etag;
  if(data&&!multipart)headers['Content-Type']='application/json';
  const options={cache:'no-store',credentials:'same-origin',headers,...signal&&{signal}};
  if(data){options.method='POST';options.body=multipart?data:JSON.stringify(data);}
  let response;
  try{response=await fetch('/api/'+path,options);}
  catch{throw new Error('Нет связи с Okta-Desk. Проверьте интернет и попробуйте ещё раз.');}
  onResponse?.(response.status);
  if(response.status===304&&previous?.etag)return previous;

  let value;
  try{value=await response.json();}
  catch{throw Object.assign(new Error(responseError(response.status,Boolean(data))),{status:response.status});}
  if(!response.ok){
    const message=typeof value?.error==='string'&&value.error.trim()||responseError(response.status,Boolean(data));
    throw Object.assign(new Error(message),{status:response.status,...value?.code==='unsupported_file_structure'&&{code:value.code}});
  }
  return previous===undefined?value:{etag:response.headers?.get('ETag')||'',value};
}

// PDF rendering and upload processing retain their existing operation budgets.
export const ordinaryReadTimeout=12000;
const longReadPaths=new Set(['document-page','uploads/status']);
export const api=(path,data,signal)=>!data&&!longReadPaths.has(path.split('?')[0])
  ?requestDeadline(own=>requestJson(path,data,undefined,own),{timeoutMs:ordinaryReadTimeout,signal})
  :requestJson(path,data,undefined,signal);
export function apiWithTimeout(path,data,timeoutMs=12000,recovery){
  const controller=new AbortController();
  const cancel=()=>controller.abort();
  if(recovery?.signal?.aborted)cancel();else recovery?.signal?.addEventListener('abort',cancel,{once:true});
  const read=()=>{
    let status;
    return requestDeadline(signal=>requestJson(path,data,undefined,signal,value=>{status=value;}),{timeoutMs,signal:controller.signal})
      .catch(error=>{if([401,403,429].includes(status))error.status=status;throw error;});
  };
  const result=(recovery&&!data?recoverStateRead(read,{...recovery,signal:controller.signal}):read())
    .finally(()=>recovery?.signal?.removeEventListener('abort',cancel));
  return {result,abort:()=>controller.abort()};
}
// The caller retains its own page only for the lifetime of the open conversation.
export const revalidatePage=(path,previous,signal)=>requestJson(path,undefined,previous||null,signal);
