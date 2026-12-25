import {requestDeadline} from './request-deadline.js';
export const sectionLoadTimeout=12000;
const styles=new Map(),styleFailures=new Map();
// Only immutable same-origin build assets may receive a bounded retry suffix.
const retryableStyle=/^\/assets\/[A-Za-z0-9_-]+-[A-Z0-9]{8}\.css$/;
export function stylesheet(href,signal,doc=document){
  if(styles.has(href))return styles.get(href);
  const pending=new Promise((resolve,reject)=>{
    const link=doc.createElement('link');
    const cleanup=()=>{link.onload=null;link.onerror=null;signal?.removeEventListener('abort',cancel);};
    const fail=()=>{cleanup();link.remove();styleFailures.set(href,Math.min(3,(styleFailures.get(href)||0)+1));styles.delete(href);reject(new Error('Не удалось загрузить оформление. Повторите попытку.'));};
    const cancel=()=>fail();
    link.rel='stylesheet';
    const retry=styleFailures.get(href)||0;
    link.href=retry&&retryableStyle.test(href)?href+'?retry='+retry:href;
    link.onload=()=>{cleanup();resolve();};link.onerror=fail;
    signal?.addEventListener('abort',cancel,{once:true});
    if(signal?.aborted)cancel();else doc.head.append(link);
  });
  // Assignment precedes asynchronous load/error events in the browser.
  styles.set(href,pending);
  pending.catch(()=>{if(styles.get(href)===pending)styles.delete(href);});
  return pending;
}
const ownModule=/^\/assets\/[A-Za-z0-9_-]+-[A-Z0-9]{8}\.js$/;
export function sectionRetryUrl(load,doc=globalThis.document,attempt=1){
  const match=/\bimport\(\s*['"]([^'"]+)['"]\s*\)/.exec(Function.prototype.toString.call(load).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n\r]*/g,''));
  if(!Number.isInteger(attempt)||attempt<1||attempt>3||!match||!ownModule.test(match[1]))return null;
  try{const approved=JSON.parse(doc?.getElementById('desk-lazy-modules')?.textContent||'null');return Array.isArray(approved)&&approved.includes(match[1])?match[1]+'?retry='+attempt:null;}catch{return null;}
}
export function moduleNetworkError(error){return error?.name==='TypeError'&&/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(error.message||'');}
export function deferredResource(load,css,name='default'){
  let pending,networkFailed=false,retries=0;
  async function loadModule(manual){
    const retry=manual&&networkFailed&&retries<3?sectionRetryUrl(load,globalThis.document,retries+1):null;
    if(retry){retries++;return import(retry);}
    try{return await load();}catch(error){if(moduleNetworkError(error))networkFailed=true;throw error;}
  }
  const read=manual=>pending??=(async()=>{
    const lifetime=new AbortController();
    try{
      return await requestDeadline(async ()=>{
        const [module]=await Promise.all([loadModule(manual),css&&stylesheet(css,lifetime.signal)]);
        return {default:module[name]};
      },{timeoutMs:sectionLoadTimeout,message:'Не удалось открыть раздел вовремя. Повторите попытку.'});
    }catch(error){pending=null;throw error;}finally{lifetime.abort();}
  })();
  return Object.assign(()=>read(false),{retry:()=>read(true)});
}
