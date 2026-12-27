import {writeDeviceSetting} from './mobile-settings.js';
import {forgetDrafts} from './drafts.js';
import {forgetPushChoice,offerKey,pushScopeKey} from './chat-push-offer.js';

export const removalNoticeKey='okta-account-removed';
export const sitesExitPath='/signout-with-chatgpt?return_to=%2F';

export function clearDeviceData(id,device=window){
  if(!id)return;
  forgetDrafts(id,device);
  forgetPushChoice(id);
  const keys=[offerKey(id),pushScopeKey(id),'okta-letters/'+id,'okta-chat-sound/'+id,'okta-chat-sound/'+id+'/last','smena.alarm.'+id,'smena.alarm.'+id+'.seen'];
  const removals=keys.map(key=>writeDeviceSetting(key,null,device));
  try{
    const session=device.sessionStorage;
    for(const key of ['okta-task-venue/'+id,'okta-chat-alert/'+id+'/brew','okta-chat-alert/'+id+'/fest'])session.removeItem(key);
  }catch{}
  return Promise.all(removals);
}
export function broadcastRemoval(id){
  try{localStorage.setItem(removalNoticeKey,id);localStorage.removeItem(removalNoticeKey);}catch{}
}

// The badge also changes within a session. Only an access or privacy change
// should retire the worker's in-flight chat previews.
export function resetPushContext(registration){
  try{
    const post=worker=>worker?.postMessage({kind:'okta-push-reset'});
    if(registration?.active){post(registration.active);return true;}
    const sw=globalThis.navigator?.serviceWorker;
    if(sw?.controller){post(sw.controller);return true;}
    const started=Date.now();
    sw?.getRegistration?.().then(reg=>{if(Date.now()-started<1400)post(reg?.active);}).catch(()=>{});
  }catch{/* Service workers are optional. */}
  return false;
}

// The browser subscription belongs to this installation. Other employee devices keep their subscriptions.
export async function stopDevicePush(viewer,removeSubscription,serviceWorker,limit=1400){
  try{serviceWorker??=globalThis.navigator?.serviceWorker;}catch{return false;}
  const sent=serviceWorker?.controller&&resetPushContext({active:serviceWorker.controller});
  if(!serviceWorker?.getRegistration)return true;
  let active=true,timer;
  async function disconnect(){
    const registration=await serviceWorker.getRegistration();
    if(!registration)return true;
    if(!active)return false;
    if(!sent&&registration.active)resetPushContext(registration);
    const notifications=Promise.resolve().then(()=>registration.getNotifications?.()).then(notices=>{
      if(active)notices?.forEach(notice=>notice.close());
    }).catch(()=>{});
    const sub=await registration.pushManager?.getSubscription();
    if(!sub){await notifications;return true;}
    if(!active)return false;
    const local=Promise.resolve().then(async()=>{if(!await sub.unsubscribe())throw Error();});
    const actions=[local];
    if(viewer.staff_access&&removeSubscription)actions.push(Promise.resolve().then(()=>removeSubscription(sub.toJSON())));
    await Promise.any(actions);
    await notifications;
    return true;
  }
  try{
    return await Promise.race([disconnect().catch(()=>false),new Promise(resolve=>{timer=setTimeout(()=>resolve(false),limit);})]);
  }finally{active=false;clearTimeout(timer);}
}
export function navigateTop(path){
  const link=document.createElement('a');link.href=path;link.target='_top';document.body.append(link);link.click();link.remove();
}
