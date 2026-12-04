let workspace='',account='';

export function setClientWorkspace(value,viewerId){
  workspace=value||'';
  if(viewerId)account=viewerId;
}
export function sessionHeaders(){
  return {...workspace&&{'X-Okta-Format':workspace},...account&&{'X-Okta-Account':account}};
}

async function requestJson(path,data,previous,signal){
  const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
  const headers=path.split('?')[0]==='state'?{}:sessionHeaders();
  if(previous?.etag)headers['If-None-Match']=previous.etag;
  if(data&&!multipart)headers['Content-Type']='application/json';
  const options={cache:'no-store',credentials:'same-origin',headers,...signal&&{signal}};
  if(data){options.method='POST';options.body=multipart?data:JSON.stringify(data);}
  let response;
  try{response=await fetch('/api/'+path,options);}
  catch{throw new Error('Нет связи с кофейней. Проверьте интернет и попробуйте ещё раз.');}
  if(response.status===304&&previous?.etag)return previous;

  let value;
  try{value=await response.json();}
  catch{throw Object.assign(new Error('Не удалось открыть данные. Обновите страницу и войдите в аккаунт.'),{status:response.status});}
  if(!response.ok)throw Object.assign(new Error(value?.error||'Не удалось сохранить изменения.'),{status:response.status});
  return previous===undefined?value:{etag:response.headers?.get('ETag')||'',value};
}

export const api=(path,data,signal)=>requestJson(path,data,undefined,signal);
export function apiWithTimeout(path,data,timeoutMs=12000){
  const controller=new AbortController();
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;controller.abort();},timeoutMs);
  const result=api(path,data,controller.signal).catch(error=>{
    if(timedOut)throw new Error('Сервер долго отвечает. Попробуйте ещё раз.');
    throw error;
  }).finally(()=>clearTimeout(timer));
  return {result,abort:()=>controller.abort()};
}
// The caller retains its own page only for the lifetime of the open conversation.
export const revalidatePage=(path,previous)=>requestJson(path,undefined,previous||null);
