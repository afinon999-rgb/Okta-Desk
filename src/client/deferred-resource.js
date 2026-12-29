import {requestDeadline} from './request-deadline.js';
export const sectionLoadTimeout=12000;
// Module imports expose no stream to JS. Give them extra time only when
// completed same-origin assets actually took seconds on this navigation.
function sectionBudget(){
  try{
    if(performance.getEntriesByType('resource').some(item=>
      item.name.startsWith(location.origin+'/assets/')&&item.duration>3000))return 30000;
  }catch{/* Resource Timing may be disabled. */}
  return sectionLoadTimeout;
}
const styles=new Map(),styleFailures=new Map();
// Only immutable same-origin build assets may receive a bounded retry suffix.
const retryableStyle=/^\/assets\/[A-Za-z0-9_-]+-[A-Z0-9]{8}\.css$/;
export function stylesheet(href,signal,doc=document){
  if(styles.has(href))return styles.get(href);
  const pending=new Promise((resolve,reject)=>{
    const link=doc.createElement('link');
    const cleanup=()=>{link.onload=null;link.onerror=null;signal?.removeEventListener('abort',cancel);};
    const fail=()=>{cleanup();link.remove();styleFailures.set(href,Math.min(3,(styleFailures.get(href)||0)+1));styles.delete(href);reject(Object.assign(new Error('Не удалось загрузить оформление. Повторите попытку.'),{code:'stylesheet_failed'}));};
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
function registeredModule(load,doc){
  const match=/\bimport\(\s*['"]([^'"]+)['"]\s*\)/.exec(Function.prototype.toString.call(load).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n\r]*/g,''));
  if(!match||!ownModule.test(match[1]))return null;
  try{
    const approved=JSON.parse(doc?.getElementById('desk-lazy-modules')?.textContent||'null');
    return Array.isArray(approved)&&approved.includes(match[1])?match[1]:null;
  }catch{return null;}
}
export function sectionRetryUrl(load,doc=globalThis.document,attempt=1){
  if(!Number.isInteger(attempt)||attempt<1||attempt>3)return null;
  const url=registeredModule(load,doc);
  return url?url+'?retry='+attempt:null;
}
const warmed=new Set();
function preloadChildren(load,doc=globalThis.document){
  const file=registeredModule(load,doc);
  if(!file)return;
  try{
    const graph=JSON.parse(doc.getElementById('desk-lazy-imports')?.textContent||'null');
    for(const url of graph?.[file]||[]){
      if(typeof url!=='string'||!ownModule.test(url)||warmed.has(url))continue;
      const link=doc.createElement('link');
      if(!link.relList?.supports?.('modulepreload'))return;
      warmed.add(url);
      link.rel='modulepreload';link.href=url;
      link.onload=link.onerror=()=>link.remove();
      doc.head.append(link);
    }
  }catch{/* The page import still works without optional preload hints. */}
}
export function moduleNetworkError(error){return error?.name==='TypeError'&&/Failed to fetch dynamically imported module|Importing a module script failed|error loading dynamically imported module/i.test(error.message||'');}
export function deferredResource(load,css,name='default'){
  let pending,ready,recovered,transportError,retries=0;
  async function loadModule(manual,signal){
    const retry=manual&&transportError&&retries<3?sectionRetryUrl(load,globalThis.document,retries+1):null;
    if(recovered)return recovered;
    try{
      if(retry){
        retries++;
        const module=await import(retry);
        if(!signal.aborted){recovered=module;transportError=null;}
        return module;
      }
      preloadChildren(load);
      return await load();
    }catch(error){if(!signal.aborted)transportError=moduleNetworkError(error)||
        (error?.name==='SyntaxError'&&/Unexpected end of (input|script)/i.test(error.message))?error:null;throw error;}
  }
  const read=manual=>pending??=(async()=>{
    const lifetime=new AbortController();
    let loadingScript=false;
    try{
      ready=await requestDeadline(async ()=>{
        // A failed import must not abort a healthy stylesheet and cause
        // another full CSS transfer on the manual JS retry.
        loadingScript=true;
        const scriptRequest=loadModule(manual,lifetime.signal).finally(()=>{loadingScript=false;});
        const [script,style]=await Promise.allSettled([scriptRequest,css&&stylesheet(css,lifetime.signal)]);
        if(script.status==='rejected')throw script.reason;
        if(style.status==='rejected')throw style.reason;
        return {default:script.value[name]};
      },{timeoutMs:sectionBudget(),message:'Не удалось открыть раздел вовремя. Повторите попытку.'});
      return ready;
    }catch(error){
      // A hanging import stays in the browser module map after our deadline.
      // Only a JS timeout (never a CSS-only delay) needs a fresh manual URL.
      if(loadingScript&&error.code==='request_timeout')transportError=error;
      pending=null;
      throw error;
    }finally{lifetime.abort();}
  })();
  // A background preload must not rejoin a hung import ahead of the button.
  const preload=()=>!pending&&transportError&&registeredModule(load,globalThis.document)?Promise.reject(transportError):read(false);
  return Object.assign(preload,{retry:()=>read(true),current:()=>ready});
}
