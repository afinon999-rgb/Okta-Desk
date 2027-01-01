import {screenReads} from '../section-codes.js';
import {bindDiagnostics,watchRead,watchWrite,sectionEvent} from './section-diagnostics.js';
import {requestDeadline} from './request-deadline.js';
import {recoverStateRead,recoverScreenRead} from './read-recovery.js';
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
  if(workspace!==(value||'')||(viewerId&&account!==viewerId)){
    generation++;
    if(typeof window!=='undefined')window.dispatchEvent?.(new Event('desk-workspace-changed'));
  }
  workspace=value||'';
  if(viewerId)account=viewerId;
  bindDiagnostics(workspace,account);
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
// These endpoints supply finite, idempotent screen data. Never replay a
// POST, download, sync job or registration check here.
const snapshotPaths=new Set(['state','activity','thread',...screenReads]);
function screen(path,data){
  if(data||typeof window==='undefined'||!window.location||typeof document==='undefined')return false;
  const [route,query]=path.split('?');
  return screenReads.has(route)||(route==='thread'&&new URLSearchParams(query).get('history')==='shared');
}
function returned(status,error){
  if(status>=400&&status<500)error.status=status;
  return error;
}
// Preserve the existing first-byte timeout. A moving download can survive
// a cellular handoff, but a trickle cannot keep the request open forever.
export const snapshotBudget={maxMs:90000,idleMs:20000};
// A reset during a partial HTTP/2 body may never reach WebKit. Only an
// opening read (or initial state pair) with another automatic recovery
// uses the shorter silence interval between chunks. Never shorten the
// first-byte limit. Later refresh cycles use the full 20 s idle window.
export const openingBudget={maxMs:90000,idleMs:6500};
// The activity listener can run before the session and foreground chat on
// resume. Fetch priority alone does not reserve a connection in WebViews.
// Let this turn start the foreground reads. A passive activity poll waits
// at most one chat tick, never eating into its own first-byte deadline.
const primaryHeaders=new Set(),activityWaiters=new Set();
function primaryRead(signal){
  function done(){
    if(!primaryHeaders.delete(done))return;
    signal.removeEventListener('abort',done);
    window.removeEventListener('desk-workspace-changed',done);
    for(const release of activityWaiters)release();
  }
  primaryHeaders.add(done);
  signal.addEventListener('abort',done,{once:true});
  window.addEventListener('desk-workspace-changed',done);
  return done;
}
function yieldActivity(signal){
  return new Promise(resolve=>{
    let timer=setTimeout(()=>{
      if(!primaryHeaders.size)return release();
      activityWaiters.add(release);
      timer=setTimeout(release,5000);
    },0);
    function release(){
      clearTimeout(timer);
      activityWaiters.delete(release);
      signal.removeEventListener('abort',release);
      window.removeEventListener('desk-workspace-changed',release);
      resolve();
    }
    signal.addEventListener('abort',release,{once:true});
    window.addEventListener('desk-workspace-changed',release);
  });
}
// Only visible thread/activity polls can use a restored connection. A fast
// neighbour alone says nothing about a slow first byte. Require an actual
// transport reset while waiting, then a later authenticated GET that completed.
// No probes or timers. The original request deadline still owns both attempts.
const waitingHeaders=new Set();
function visibleSession(){
  return account&&workspace&&typeof document!=='undefined'&&!document.hidden&&
    typeof window!=='undefined'&&window.location;
}
// Tracking a pending read sends no probe. A newer authenticated response
// can prove the route is working even with a stale OS offline hint.
function liveScreen(){
  return visibleSession()&&navigator.onLine!==false;
}
function waitForHeaders(route,path,started,signal,canReplace){
  if(!signal||!visibleSession())return;
  const query=new URLSearchParams(path.split('?')[1]);
  if(path!=='activity?chat=all'&&(route!=='thread'||query.has('history')||query.has('before')))return;
  const first=new AbortController(),hash=window.location.hash,turn=generation;
  const ticket={route,started,turn,canReplace,hash};
  const wake=new Promise(resolve=>{ticket.resume=()=>resolve(null);});
  function stop(){
    waitingHeaders.delete(ticket);
  }
  // Older WebViews and Safari have AbortController but no AbortSignal.any.
  // Keep the parent connected through body consumption after leaving the set.
  function abort(){stop();first.abort();}
  signal.addEventListener('abort',abort,{once:true});
  waitingHeaders.add(ticket);
  return {signal:first.signal,wake,stop,dispose:()=>signal.removeEventListener('abort',abort),
    replace(){first.abort();return hash===window.location.hash&&turn===generation&&visibleSession();}};
}
// A reset and a successful retry may both precede the next passive poll.
// Recheck on that tick, including any intervening reset or change of page.
function restoredRead(ticket,started){
  if(!waitingHeaders.has(ticket)||ticket.lost==null||started<=ticket.lost||started<=ticket.started||
    ticket.turn!==generation||!visibleSession()||ticket.hash!==window.location.hash)return;
  const age=Date.now()-ticket.started;
  if(age>=10000)return;
  const missed=ticket.canReplace(()=>restoredRead(ticket,started));
  if(missed&&age>=(ticket.route==='thread'?5000:6000))ticket.resume();
}
function peerRead(route,started,failed){
  if(!waitingHeaders.size||!visibleSession())return;
  const now=Date.now();
  for(const ticket of waitingHeaders){
    if(ticket.turn!==generation||ticket.route===route||ticket.hash!==window.location.hash)continue;
    if(failed){ticket.lost=now;continue;}
    restoredRead(ticket,started);
  }
}

// A body may finish parsing after the deadline but before its timer runs.
// Only a read accepted by the deadline may count as success and wake peers.
export function readCompletion(trace){
  const result={accept(value){
    trace?.end();
    result.wake?.();
    return value;
  }};
  return result;
}
async function requestJson(path,data,previous,signal,onResponse,progress,canReplace,completion){
  const turn=generation;
  const current=()=>{if(turn!==generation||signal?.aborted)throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});};
  current();
  const release=beginWebRequest(signal),started=Date.now();
  const writeError=data&&watchWrite(path.split('?')[0],true);
  let pending;
  try{
  const multipart=typeof FormData!=='undefined'&&data instanceof FormData;
  const route=path.split('?')[0],writing=Boolean(data)&&!postReads.has(route);
  const headers=route==='state'?{}:sessionHeaders();
  if(previous?.etag)headers['If-None-Match']=previous.etag;
  if(data&&!multipart)headers['Content-Type']='application/json';
  const options={cache:'no-store',credentials:'same-origin',headers,...signal&&{signal}};
  if(!data&&['state','activity','thread'].includes(route))options.priority=route==='activity'?'low':'high';
  if(data){options.method='POST';options.body=multipart?data:JSON.stringify(data);}
  const read=!data&&snapshotPaths.has(route);
  pending=read&&canReplace?waitForHeaders(route,path,started,signal,canReplace):null;
  const releaseSlot=signal&&!data&&route==='thread'&&liveScreen()?primaryRead(signal):null;
  let response,replaced=false;
  try{
    if(pending){
      try{response=await Promise.race([fetch('/api/'+path,{...options,signal:pending.signal}),pending.wake]);}
      finally{pending.stop();}
      if(!response){
        current();
        if(!pending.replace())throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});
        replaced=true;
        sectionEvent(route,'headers','replaced',started);
      }
    }
    if(!pending||replaced)response=await fetch('/api/'+path,options);
  }catch(error){
    current();
    if(error?.cancelled)throw error;
    if(read&&!replaced)peerRead(route,started,true);
    throw new Error('Нет связи с Okta-Desk. Проверьте мобильную сеть или работу VPN и попробуйте ещё раз.');}
  finally{releaseSlot?.();}
  current();onResponse?.(response.status);
  function ready(value){
    if(!read)return;
    const wake=()=>{
      if(turn!==generation||signal?.aborted)return;
      if(!replaced&&(route!=='state'||value?.viewer?.id===account&&value.viewer.active_format===workspace))peerRead(route,started,false);
      if((route==='activity'||route==='state')&&typeof window!=='undefined'){
        window.dispatchEvent?.(new Event('desk-read-ready'));
      }
    };
    if(completion)completion.wake=wake;
    else wake();
  }
  if(response.status===304&&previous?.etag){
    if(route==='activity'&&response.headers.get('ETag')?.replace(/^W\//,'')!==previous.etag.replace(/^W\//,''))
      throw Object.assign(new Error('Не удалось подтвердить обновление уведомлений.'),{status:304,invalidBody:true});
    ready(previous.value);
    return previous;
  }

  let value;
  try{value=await readJson(response,progress,signal);}
  catch(error){
    current();
    // A broken stream can signal the same transport reset as a failed fetch.
    // Malformed JSON, HTTP errors and cancelled requests are not link signals.
    if(read&&!replaced&&response.status===200&&error?.name==='TypeError')peerRead(route,started,true);
    throw Object.assign(new Error(responseError(response.status,writing)),{status:response.status,invalidBody:true,invalidJson:error?.name==='SyntaxError'});
  }
  current();
  if(!response.ok){
    const message=typeof value?.error==='string'&&value.error.trim()||responseError(response.status,writing);
    throw Object.assign(new Error(message),{status:response.status,...value?.code==='schedule_cancelled'&&{code:value.code},...value?.code==='unsupported_file_structure'&&{code:value.code,...Number.isInteger(value.fileIndex)&&value.fileIndex>=0&&value.fileIndex<10&&{fileIndex:value.fileIndex}}});
  }
  ready(value);
  return previous===undefined?value:{etag:response.headers?.get('ETag')||'',value};
  }catch(error){
    if(data&&!error.cancelled&&(!error.status||error.status>=500||error.invalidBody)){
      writeError?.(error,error.status);
    }
    throw error;
  }finally{pending?.dispose();release();}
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
  'format/choose','format/switch','staff/contact','account/workplace','support','support/edit','support/feedback','support/update','support/messages','support/diagnostics/profile']);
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
  if(route==='entry/publish'||route==='writeoffs')return 60000;
  if(!shortWrites.has(route))return 0;
  if((route==='support'||route.startsWith('support/'))&&typeof FormData!=='undefined'&&data instanceof FormData){
    // Up to 32 MiB can still travel in the final multipart request. A staged
    // file only needs its reference linked, a text-only form needs neither.
    if(data.has('file')||data.has('attachment'))return 1200000;
    if(data.has('upload_session'))return 60000;
  }
  return ordinaryWriteTimeout;
}
export function readScreen(path,signal,read){
  const turn=generation;
  return screen(path)?recoverScreenRead(read,{signal,current:()=>turn===generation}):read();
}
export function api(path,data,signal){
  const route=path.split('?')[0];
  const timeoutMs=uploadBudgets[route]||(data?writeTimeout(route,data):longReadPaths.has(route)?0:ordinaryReadTimeout);
  if(!timeoutMs){
    const trace=data?null:watchRead(path);
    if(!trace)return requestJson(path,data,undefined,signal);
    return requestJson(path,data,undefined,signal,status=>trace.headers(status))
      .then(value=>{trace.end();return value;},error=>{trace.end(error);throw error;});
  }
  return data?boundedJson(path,data,timeoutMs,signal):readScreen(path,signal,attempt=>boundedJson(path,data,timeoutMs,signal,attempt===0));
}
export function boundedJson(path,data,timeoutMs,signal,opening=false){
  let status;
  const trace=data?null:watchRead(path),completion=readCompletion(trace);
  const route=path.split('?')[0];
  const writing=data&&!postReads.has(route);
  const timeout=writing&&watchWrite(route);
  const checking=route==='push/test'||route==='activity/notifications'||
    ['push/device','push/android'].includes(route)&&['status','test-status'].includes(data?.mode);
  const actionMessage=checking?'Не удалось завершить проверку. Результат не подтверждён.':
    writing&&chatRemovals.has(route)?'Не удалось подтвердить удаление. Проверьте результат перед повтором.':null;
  return requestDeadline((own,progress)=>requestJson(path,data,undefined,own,value=>{status=value;trace?.headers(value);},trace?.body(progress)||progress,undefined,completion),{timeoutMs,signal,
    ...(!data&&snapshotPaths.has(route)?opening?openingBudget:snapshotBudget:{}),
    ...(actionMessage?{message:actionMessage}:writing?{message:'Не удалось подтвердить сохранение. Проверьте результат перед повтором.'}:path.split('?')[0]==='uploads/status'?{message:'Проверка загрузки не подтверждена. Нажмите «Повторить загрузку».'}:{})})
    .then(completion.accept,error=>{trace?.end(error);if(timeout)timeout(error,status);returned(status,error);if(writing&&error.message.startsWith('Нет связи с Okta-Desk'))error.message=actionMessage||'Связь прервалась. Сохранение не подтверждено. Проверьте результат перед повтором.';throw error;});
}
export function apiWithTimeout(path,data,timeoutMs=12000,recovery){
  const controller=new AbortController(),turn=generation;
  const cancel=()=>controller.abort();
  if(recovery?.signal?.aborted)cancel();else recovery?.signal?.addEventListener('abort',cancel,{once:true});
  // Keep the reservation through a first transport reset. The normal state
  // retry (750 ms) can then reopen the connection for both reads.
  const releaseState=!data&&path.split('?')[0]==='state'&&liveScreen()&&!controller.signal.aborted?primaryRead(controller.signal):null;
  const read=async attempt=>{
    if(!data&&path==='activity?chat=all'&&recovery?.passive&&liveScreen()&&!controller.signal.aborted){
      await yieldActivity(controller.signal);
      if(controller.signal.aborted||!current()||document.hidden)throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});
    }
    let status,received=false;
    const state=!data&&path.split('?')[0]==='state';
    const trace=data?null:watchRead(path),completion=readCompletion(trace);
    const opening=!!recovery?.opening||attempt===0;
    const previous=!data&&path==='activity?chat=all'?recovery?.previous:undefined;
    return requestDeadline((signal,progress)=>requestJson(path,data,previous,signal,value=>{status=value;trace?.headers(value);releaseState?.();recovery?.onResponse?.(value);},trace?.body(progress)||progress,recovery?.canReplace,completion),
      {timeoutMs,signal:controller.signal,onProgress:()=>{received=true;recovery?.onProgress?.();},...(!data&&snapshotPaths.has(path.split('?')[0])?opening?openingBudget:snapshotBudget:{})})
      .then(completion.accept,error=>{
        // An opening state that stopped mid-body can time out without the
        // engine surfacing a reset. Only a later authenticated GET can wake peers.
        if(state&&opening&&status===200&&received&&error.code==='request_timeout'&&current())peerRead('state',0,true);
        trace?.end(error);throw returned(status,error);
      });
  };
  const current=()=>turn===generation&&(!recovery?.current||recovery.current());
  const result=(!recovery&&screen(path,data)?recoverScreenRead(read,{current,signal:controller.signal}):
    recovery&&recovery.retry!==false&&!data?recoverStateRead(read,{...recovery,current,signal:controller.signal}):read())
    .finally(()=>{releaseState?.();recovery?.signal?.removeEventListener('abort',cancel);});
  return {result,abort:()=>controller.abort()};
}
// The caller retains its own page only for the lifetime of the open conversation.
export const revalidatePage=(path,previous,signal,onResponse,progress,canReplace,completion)=>requestJson(path,undefined,previous||null,signal,onResponse,progress,canReplace,completion);
