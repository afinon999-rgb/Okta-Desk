import {requestDeadline} from './request-deadline.js';
export const sectionLoadTimeout=12000;
const styles=new Map();
export function stylesheet(href,signal,doc=document){
  if(styles.has(href))return styles.get(href);
  const pending=new Promise((resolve,reject)=>{
    const link=doc.createElement('link');
    const cleanup=()=>{link.onload=null;link.onerror=null;signal?.removeEventListener('abort',cancel);};
    const fail=()=>{cleanup();link.remove();styles.delete(href);reject(new Error('Не удалось загрузить оформление. Повторите попытку.'));};
    const cancel=()=>fail();
    link.rel='stylesheet';link.href=href;
    link.onload=()=>{cleanup();resolve();};link.onerror=fail;
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();else doc.head.append(link);
  });
  // Assignment precedes asynchronous load/error events in the browser.
  styles.set(href,pending);
  pending.catch(()=>{if(styles.get(href)===pending)styles.delete(href);});
  return pending;
}
export function deferredResource(load,css,name='default'){
  let pending;
  return ()=>pending??=(async()=>{
    const lifetime=new AbortController();
    try{
      return await requestDeadline(async signal=>{
        const [module]=await Promise.all([load(),css&&stylesheet(css,lifetime.signal)]);
        return {default:module[name]};
      },{timeoutMs:sectionLoadTimeout,message:'Не удалось открыть раздел вовремя. Повторите попытку.'});
    }catch(error){pending=null;throw error;}finally{lifetime.abort();}
  })();
}
