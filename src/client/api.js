import {requestDeadline} from './request-deadline.js';
import {recoverStateRead} from './read-recovery.js';
let workspace='',account='',generation=0,pendingRequests=0;
export const webRequestPending=()=>pendingRequests>0;
// A cancelled read can leave fetch or response.json pending. Each operation
// owns one release, even when both the abort and a late finally run.
export function beginWebRequest(signal){
  if(signal?.aborted)return ()=>{};
  pendingRequests++;
  let active=true;
  function release(){
    if(!active)return;
    active=false;pendingRequests--;
    signal?.removeEventListener('abort',release);
  }
  signal?.addEventListener('abort',release,{once:true});
  return release;
}

export function setClientWorkspace(value,viewerId){
  if(workspace!==(value||'')||(viewerId&&account!==viewerId))generation++;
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

// Match response.json() for older WebViews. Never expose a partial page.
async function readJson(response,progress,signal){
  if(!progress||!response.ok||!response.body?.getReader||typeof TextDecoder!=='function')return response.json();
  const reader=response.body.getReader(),decoder=new TextDecoder();
  const cancel=()=>{reader.cancel().catch(()=>{});};
  signal.addEventListener('abort',cancel,{once:true});
  try{
    let text='';
    while(!signal.aborted){
      const {done,value}=await reader.read();
      if(done)break;
      if(value.byteLength){progress();text+=decoder.decode(value,{stream:true});}
    }
    if(signal.aborted)throw new Error('cancelled');
    return JSON.parse(text+decoder.decode());
  }finally{signal.removeEventListener('abort',cancel);reader.releaseLock();}
}
const snapshotPaths=new Set(['state','activity','thread']);
// Preserve the existing first-byte timeout. A moving download can survive
// a cellular handoff, but a trickle cannot keep the request open forever.
export const snapshotBudget={maxMs:90000,idleMs:20000};
async function requestJson(path,data,previous,signal,onResponse,progress){
  const turn=generation;
  const current=()=>{if(turn!==generation||signal?.aborted)throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});};
  current();
  const release=beginWebRequest(signal);
  try{
  const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
  const route=path.split('?')[0],writing=Boolean(data)&&!postReads.has(route);
  const headers=route==='state'?{}:sessionHeaders();
  if(previous?.etag)headers['If-None-Match']=previous.etag;
  if(data&&!multipart)headers['Content-Type']='application/json';
  const options={cache:'no-store',credentials:'same-origin',headers,...signal&&{signal}};
  if(!data&&snapshotPaths.has(route))options.priority=route==='activity'?'low':'high';
  if(data){options.method='POST';options.body=multipart?data:JSON.stringify(data);}
  let response;
  try{response=await fetch('/api/'+path,options);}
  catch{current();throw new Error('Нет связи с Okta-Desk. Проверьте мобильную сеть или работу VPN и попробуйте ещё раз.');}
  current();onResponse?.(response.status);
  if(response.status===304&&previous?.etag)return previous;

  let value;
  try{value=await readJson(response,progress,signal);}
  catch{current();throw Object.assign(new Error(responseError(response.status,writing)),{status:response.status,invalidBody:true});}
  current();
  if(!response.ok){
    const message=typeof value?.error==='string'&&value.error.trim()||responseError(response.status,writing);
    throw Object.assign(new Error(message),{status:response.status,...value?.code==='unsupported_file_structure'&&{code:value.code,...Number.isInteger(value.fileIndex)&&value.fileIndex>=0&&value.fileIndex<10&&{fileIndex:value.fileIndex}}});
  }
  return previous===undefined?value:{etag:response.headers?.get('ETag')||'',value};
  }finally{release();}
}

// Heavy document reads and unrelated writes retain their existing budgets.
export const ordinaryReadTimeout=12000;
const longReadPaths=new Set(['document-page','uploads/status']);
const postReads=new Set(['letters/read','letters/mine']);
const shortWrites=new Set(['writeoffs/edit','writeoffs/remove','invoice-edit','entry/remove','entry/restore','notebook','done','removeTask','letters/create','letters/reply',
  'staff/decision','staff/email-decision','staff/application-edit','account/staff-profile',
  'staff/email-link','staff/email-dismiss','staff/email-self','account/phone','task/comments','direct/hide',
  'topic/archive-news','topic/move','topic/pin','topic/preference','message/pin','message/unread','message/reaction','chat/moderation',
  'chat/participants','direct/group-member','group-topic','group-topic/order','group-topic/pin','direct/scheduled','direct/scheduled/cancel',
  'topic','task','profile','expenses','role/profile','role/archive','payroll/rates','message/edit','direct','direct/group','direct/group-invite','push/device','push/android','push/test','activity/notifications',
  'format/choose','format/switch','staff/contact','account/workplace','support','support/edit','support/feedback','support/update','support/messages']);
export const ordinaryWriteTimeout=20000;
// Deletions can include message history and storage cleanup.
const chatRemovals=new Set(['message/delete','topic/remove']);
const uploadBudgets={'uploads/begin':30000,'uploads/finish':60000,'uploads/status':20000,'uploads/cancel':20000};
// The public directory must never inherit account or format headers.
export function readWorkplaces(format,signal,timeoutMs=ordinaryReadTimeout){
  return requestDeadline(async own=>{
    const release=beginWebRequest(own);
    try{
      const response=await fetch('/api/auth/workplaces?'+new URLSearchParams({format}),{
        credentials:'omit',cache:'no-store',signal:own
      });
      if(!response.ok)throw Object.assign(new Error('Не удалось загрузить места работы.'),{status:response.status});
      return await response.json();
    }finally{release();}
  },{timeoutMs,signal});
}

function writeTimeout(route,data){
  if(postReads.has(route))return ordinaryReadTimeout;
  if(chatRemovals.has(route))return 90000;
  if(!shortWrites.has(route))return 0;
  if((route==='support'||route.startsWith('support/'))&&typeof FormData!=='undefined'&&data instanceof FormData){
    // Up to 32 MiB can still travel in the final multipart request. A staged
    // file only needs its reference linked, a text-only form needs neither.
    if(data.has('file')||data.has('attachment'))return 1200000;
    if(data.has('upload_session'))return 60000;
  }
  return ordinaryWriteTimeout;
}
export function api(path,data,signal){
  const route=path.split('?')[0];
  const timeoutMs=uploadBudgets[route]||(data?writeTimeout(route,data):longReadPaths.has(route)?0:ordinaryReadTimeout);
  return timeoutMs?boundedJson(path,data,timeoutMs,signal):requestJson(path,data,undefined,signal);
}
export function boundedJson(path,data,timeoutMs,signal){
  let status;
  const route=path.split('?')[0];
  const writing=data&&!postReads.has(route);
  const checking=route==='push/test'||route==='activity/notifications'||
    ['push/device','push/android'].includes(route)&&['status','test-status'].includes(data?.mode);
  const actionMessage=checking?'Не удалось завершить проверку. Результат не подтверждён.':
    writing&&chatRemovals.has(route)?'Не удалось подтвердить удаление. Проверьте результат перед повтором.':null;
  return requestDeadline((own,progress)=>requestJson(path,data,undefined,own,value=>{status=value;},progress),{timeoutMs,signal,
    ...(!data&&snapshotPaths.has(route)?snapshotBudget:{}),
    ...(actionMessage?{message:actionMessage}:writing?{message:'Не удалось подтвердить сохранение. Проверьте результат перед повтором.'}:path.split('?')[0]==='uploads/status'?{message:'Проверка загрузки не подтверждена. Нажмите «Повторить загрузку».'}:{})})
    .catch(error=>{if([401,403,429].includes(status))error.status=status;if(writing&&error.message.startsWith('Нет связи с Okta-Desk'))error.message=actionMessage||'Связь прервалась. Сохранение не подтверждено. Проверьте результат перед повтором.';throw error;});
}
export function apiWithTimeout(path,data,timeoutMs=12000,recovery){
  const controller=new AbortController(),turn=generation;
  const cancel=()=>controller.abort();
  if(recovery?.signal?.aborted)cancel();else recovery?.signal?.addEventListener('abort',cancel,{once:true});
  const read=()=>{
    let status;
    return requestDeadline((signal,progress)=>requestJson(path,data,undefined,signal,value=>{status=value;recovery?.onResponse?.(value);},progress),
      {timeoutMs,signal:controller.signal,...(!data&&snapshotPaths.has(path.split('?')[0])?snapshotBudget:{})})
      .catch(error=>{if([401,403,429].includes(status))error.status=status;throw error;});
  };
  const current=()=>turn===generation&&(!recovery?.current||recovery.current());
  const result=(recovery&&recovery.retry!==false&&!data?recoverStateRead(read,{...recovery,current,signal:controller.signal}):read())
    .finally(()=>recovery?.signal?.removeEventListener('abort',cancel));
  return {result,abort:()=>controller.abort()};
}
// The caller retains its own page only for the lifetime of the open conversation.
export const revalidatePage=(path,previous,signal,onResponse,progress)=>requestJson(path,undefined,previous||null,signal,onResponse,progress);
