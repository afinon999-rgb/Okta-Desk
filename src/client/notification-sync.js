import {watchCheck} from './section-diagnostics.js';
import {browserDeadline} from './browser-deadline.js';
import {api} from './api.js';

const chatKinds=new Set(['okta-chat','message','mention']);
const batchSize=100;

// Older workers stored the deep link in data.room. Prefer data.path and recover
// the opaque room ID without trusting a notification's title or body.
export function shownChatRoom(data){
  const path=typeof data?.path==='string'?data.path:typeof data?.room==='string'?data.room:'';
  const match=/^\/#topics\/([^?#]+)(?:[?#]|$)/.exec(path);
  let linked=null;
  if(match)try{linked=decodeURIComponent(match[1]);}catch{return null;}
  const stored=typeof data?.room==='string'&&!data.room.startsWith('/')?data.room:null;
  if(stored&&linked&&stored!==linked)return null;
  const room=linked||stored;
  return room&&room.length<=100&&room===room.trim()?room:null;
}

function isChat(notification){return chatKinds.has(notification?.data?.kind);}
function active(signal,isCurrent){return !signal?.aborted&&isCurrent();}

// Close only the snapshot inspected by the server. A push arriving during the
// request is not in that snapshot and therefore cannot be removed accidentally.
export async function reconcileShownChatNotifications(registration,{request=api,signal,isCurrent=()=>true,inspected=()=>{}}={}){
  if(typeof registration?.getNotifications!=='function')return {unavailable:true};
  const shown=await browserDeadline(()=>registration.getNotifications(),signal);
  if(!active(signal,isCurrent))return {cancelled:true};
  inspected();
  const valid=[],malformed=[];
  for(const notification of shown){
    if(!isChat(notification))continue;
    const seq=notification.data?.seq,room=shownChatRoom(notification.data);
    if(Number.isSafeInteger(seq)&&seq>0&&room)valid.push({notification,seq,room});
    else malformed.push(notification);
  }
  const keep=new Set();
  for(let start=0;start<valid.length;start+=batchSize){
    const batch=valid.slice(start,start+batchSize);
    if(!active(signal,isCurrent))return {cancelled:true};
    const result=await request('activity/notifications',{notifications:batch.map(({seq,room})=>({seq,room}))},signal);
    if(!active(signal,isCurrent))return {cancelled:true};
    if(!result||!Array.isArray(result.keep)||result.keep.length>batch.length)throw Error('Invalid notification reconciliation');
    const local=new Set();
    for(const index of result.keep){
      if(!Number.isSafeInteger(index)||index<0||index>=batch.length||local.has(index))throw Error('Invalid notification reconciliation');
      local.add(index);keep.add(start+index);
    }
  }
  if(!active(signal,isCurrent))return {cancelled:true};
  let closed=0;
  for(const [index,item] of valid.entries()){
    if(keep.has(index))continue;
    try{item.notification.close();closed++;}catch{}
  }
  for(const notification of malformed){
    try{notification.close();closed++;}catch{}
  }
  return {kept:keep.size,closed};
}

// Each account/format owns a generation. Starting a fresher reconciliation or
// leaving the account aborts the old request and forbids its late response to close.
export function createChatNotificationSync(viewer,{request=api,getRegistration,isCurrent=()=>true}={}){
  const enabled=Boolean(viewer?.staff_access&&['brew','fest'].includes(viewer.active_format));
  let generation=0,controller=null;
  const registration=()=>getRegistration?getRegistration():navigator.serviceWorker?.getRegistration();
  function current(ticket,signal){return enabled&&generation===ticket&&!signal.aborted&&isCurrent();}
  let pending=null,queued=false;
  function sync(passive=false){
    if(!enabled||!getRegistration&&(typeof navigator==='undefined'||!('serviceWorker' in navigator)))return Promise.resolve(false);
    // A six-second poll must not starve a slower system reconciliation.
    // Coalesce passive ticks. A user action still supersedes the old snapshot.
    if(passive&&pending){queued=true;return pending;}
    queued=false;
    controller?.abort();const own=new AbortController(),ticket=++generation;controller=own;
    const guardedRequest=(path,body,signal)=>{
      if(!current(ticket,own.signal))return Promise.reject(Error('Notification account changed'));
      return request(path,body,signal);
    };
    const finish=watchCheck('notificationSync');
    let inspected=false;
    return pending=browserDeadline(registration,own.signal).then(reg=>{
      if(!reg||!current(ticket,own.signal))return false;
      return reconcileShownChatNotifications(reg,{request:guardedRequest,signal:own.signal,inspected(){inspected=true;finish();},isCurrent:()=>current(ticket,own.signal)});
    }).catch(error=>{
      if(!inspected&&current(ticket,own.signal))finish(error?.code==='browser_timeout'?'deadline':'browserFailed');
      return false;
    }).finally(()=>{
      if(ticket!==generation)return;
      pending=controller=null;
      if(queued&&isCurrent())void sync(true);
    });
  }
  return {sync,cancel(){
    generation++;
    controller?.abort();
    pending=controller=null;
    queued=false;
  }};
}
