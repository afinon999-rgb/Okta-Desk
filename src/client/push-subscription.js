import {browserDeadline} from './browser-deadline.js';
function rawKey(key){
  const data=atob(key.replace(/-/g,'+').replace(/_/g,'/'));
  return Uint8Array.from(data,c=>c.charCodeAt(0));
}
// Reading schedules needs no worker. Register when the device will deliver notifications.
export async function notificationWorker(container,signal){
  const registration=await browserDeadline(()=>container.getRegistration(),signal);
  if(registration?.active)return registration;
  await browserDeadline(()=>container.register('/sw.js'),signal);
  return browserDeadline(()=>container.ready,signal);
}
export function matchesPushKey(sub,key){
  const current=sub.options?.applicationServerKey;
  if(!current||!key)return true;
  const expected=rawKey(key),actual=new Uint8Array(current);
  return expected.length===actual.length&&actual.every((byte,i)=>byte===expected[i]);
}

// A response about an old endpoint must not invalidate a replacement made by another tab.
export async function discardSubscription(reg,sub,current){
  if(!current())return false;
  const live=await browserDeadline(()=>reg.pushManager.getSubscription()),actual=live?.toJSON(),expected=sub.toJSON();
  if(!current()||!expected.endpoint||actual?.endpoint!==expected.endpoint||
    actual.keys?.p256dh!==expected.keys?.p256dh||actual.keys?.auth!==expected.keys?.auth)return false;
  return browserDeadline(()=>live.unsubscribe());
}

// Browser enrollment has its own budget and never binds a late result.
async function browserSubscription(reg,config){
  let timer;
  try{
    const deadline=new Promise((_,reject)=>{timer=setTimeout(()=>{
      const error=Error('Браузер не завершил подключение уведомлений. Попробуйте включить их ещё раз.');
      error.name='TimeoutError';reject(error);
    },20000);});
    // Losing promises stay observed, but late browser results never bind or unsubscribe anything.
    return await Promise.race([reg.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:rawKey(config.publicKey)}),deadline]);
  }catch(error){
    if(error.name==='AbortError')throw Error('Браузер прервал подключение уведомлений. Попробуйте включить их ещё раз.');
    throw error;
  }finally{clearTimeout(timer);}
}

export async function enableDevice(reg,config,scope,api,current){
  let sub=await browserDeadline(()=>reg.pushManager.getSubscription());
  if(!current())return;
  if(sub&&!matchesPushKey(sub,config.publicKey)){
    // Release this account's previous binding before rotating its browser endpoint.
    await api('push/device',{mode:'remove',subscription:sub.toJSON()});
    if(!current())return;
    await browserDeadline(()=>sub.unsubscribe());sub=null;
  }
  if(!current())return;
  const subscribe=()=>browserSubscription(reg,config);
  sub=sub||await subscribe();
  if(!current())return;
  const bind=subscription=>api('push/device',{mode:'enable',scope,detail:true,subscription:subscription.toJSON()});
  try{return await bind(sub);}
  catch(e){
    if(e.status!==409||!await discardSubscription(reg,sub,current)||!current())throw e;
    const replacement=await subscribe();
    if(current())return bind(replacement);
  }
}
