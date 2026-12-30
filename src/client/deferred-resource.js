import {sectionEvent} from './section-diagnostics.js';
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
// Some broken mobile transfers end cleanly with HTTP 200. Only use positive
// measurements from this exact build. A missing timing entry proves nothing.
// A long session can fill the browser's Resource Timing buffer before
// the first visit to a section. Keep only the latest size of our immutable
// JS/CSS files, never API URLs, and do not clear shared browser metrics.
const observedSizes=new Map();
let observer;
function remember(entries){
  const prefix=location.origin+'/assets/';
  for(const entry of entries){
    if(!entry.name.startsWith(prefix)||!/^[-\w]+-[A-Z0-9]{8}\.(?:js|css)(?:\?retry=[123])?$/.test(entry.name.slice(prefix.length)))continue;
    if(observedSizes.size>=512&&!observedSizes.has(entry.name))observedSizes.delete(observedSizes.keys().next().value);
    observedSizes.set(entry.name,entry.decodedBodySize);
  }
}
try{
  observer=new PerformanceObserver(list=>remember(list.getEntries()));
  observer.observe({entryTypes:['resource']});
}catch{observer=null;}
function shortAsset(path,doc){
  try{
    const {styles,sizes}=JSON.parse(doc.getElementById('desk-lazy-bytes').textContent);
    const modules=JSON.parse(doc.getElementById('desk-lazy-modules').textContent);
    const size=sizes[modules.concat(styles).indexOf(path.split('?')[0])];
    if(observer)remember(observer.takeRecords());
    const url=location.origin+path;
    const actual=observedSizes.get(url)??performance.getEntriesByName(url).at(-1)?.decodedBodySize;
    return actual>0&&actual<size;
  }catch{return false;}
}
function shortGraph(load,doc,retry){
  const file=registeredModule(load,doc);
  if(!file)return false;
  try{
    const graph=JSON.parse(doc.getElementById('desk-lazy-imports').textContent);
    return [file,...graph[file]||[]].find(path=>shortAsset(path+retry,doc));
  }catch{return false;}
}
// Retain the category only. File indexes refer to the manifests of this build.
const errors=new WeakMap();
export function reportSection(error,load,name,visible=false){
  try{
    const info=errors.get(error);
    const {start=Date.now(),attempt=0,style,css}=info||{};
    const entry=load&&registeredModule(load,document);
    const files=JSON.parse(document.getElementById('desk-lazy-modules').textContent)
      .concat(JSON.parse(document.getElementById('desk-lazy-bytes').textContent).styles);
    const suffix=attempt?'?retry='+attempt:'';
    const short=style?shortAsset(css+suffix,document)&&css:load&&shortGraph(load,document,suffix);
    let path=short||(style?css:entry),http=0;
    if(info){
      const graph=JSON.parse(document.getElementById('desk-lazy-imports').textContent);
      for(const file of [path,...(!style&&graph[entry]||[])]){
        const timing=performance.getEntriesByName?.(location.origin+file+suffix).at(-1);
        const status=timing?.responseStatus||0;
        if(file===path)http=status;
        if(status>=400){http=status;path=file;break;}
      }
    }
    const reason=visible&&info?'visible':error?.code==='request_timeout'?'deadline':
      http>=400?'http':short||error?.code==='short_module'?'incomplete':assetFailure(error)?'network':
      ({TypeError:'type',SyntaxError:'syntax',RangeError:'range',ReferenceError:'reference'})[error?.name]||'other';
    // Map only a compiled file in this build. Never forward a stack or URL.
    const point=!info&&/\/assets\/([\w-]+\.js)(?:\?retry=\d)?:(\d{1,7}):(\d{1,7})\b/.exec(error?.stack);
    const file=point&&'/assets/'+point[1];
    const found=point&&files.includes(file);
    sectionEvent(name,info?style?'css':'js':'render',reason,start,http,attempt,
      files.indexOf(found?file:path),found?[+point[2],+point[3]]:[]);
  }catch{/* Timing details are optional. */}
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
    const path=retry&&retryableStyle.test(href)?href+'?retry='+retry:href;
    link.href=path;
    link.onload=()=>{
      if(shortAsset(path,doc))return fail();
      // A zero-byte CSS transfer can fire load with an empty sheet.
      // Timing data alone may be absent on WebViews.
      if(retryableStyle.test(href)){
        try{if(link.sheet?.cssRules?.length===0)return fail();}
        catch{/* Restricted CSSOM access alone does not mean the sheet failed. */}
      }
      cleanup();resolve();
    };link.onerror=fail;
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
export const assetFailure=error=>moduleNetworkError(error)||['request_timeout','stylesheet_failed','short_module'].includes(error?.code);
export function deferredResource(load,css,name='default'){
  let pending,ready,recovered,transportError,retries=0;
  async function loadModule(manual,signal){
    const retry=manual&&transportError&&retries<3?sectionRetryUrl(load,globalThis.document,retries+1):null;
    if(recovered)return recovered;
    try{
      if(retry)retries++;
      else preloadChildren(load);
      const module=await (retry?import(retry):load());
      // A zero-byte HTTP success is a valid but empty JS module. Reject it
      // before React caches an undefined component. Timing size zero alone
      // could simply mean the browser did not expose a measurement.
      if((!Object.keys(module).length&&registeredModule(load,globalThis.document))||
          shortGraph(load,globalThis.document,retry?'?retry='+retries:''))throw Object.assign(new Error('Incomplete module'),{code:'short_module'});
      if(retry&&!signal.aborted){recovered=module;transportError=null;}
      return module;
    }catch(error){
      if(signal.aborted)throw error;
      if(error?.name==='SyntaxError'&&(/Unexpected end of (input|script)|Unexpected EOF/i.test(error.message)||
          shortGraph(load,globalThis.document,retry?'?retry='+retries:''))){
        error=Object.assign(new Error('Incomplete module'),{code:'short_module',cause:error});
      }
      // A broken child or interrupted token may surface as SyntaxError.
      // Keep that diagnostic; only a user retry gets a fresh graph URL.
      transportError=assetFailure(error)||error?.name==='SyntaxError'?error:null;
      throw error;
    }
  }
  const read=manual=>pending??=(async()=>{
    const lifetime=new AbortController();
    const start=Date.now(),styleAttempt=styleFailures.get(css)||0;
    let loadingScript=false,scriptFailed=false;
    try{
      ready=await requestDeadline(async ()=>{
        // A failed import must not abort a healthy stylesheet and cause
        // another full CSS transfer on the manual JS retry.
        loadingScript=true;
        const scriptRequest=loadModule(manual,lifetime.signal).finally(()=>{loadingScript=false;});
        const [script,style]=await Promise.allSettled([scriptRequest,css&&stylesheet(css,lifetime.signal)]);
        if(script.status==='rejected'){scriptFailed=true;throw script.reason;}
        if(style.status==='rejected')throw style.reason;
        return {default:script.value[name]};
      },{timeoutMs:sectionBudget(),message:'Не удалось открыть раздел вовремя. Повторите попытку.'});
      return ready;
    }catch(error){
      // A hanging import stays in the browser module map after our deadline.
      // Only a JS timeout (never a CSS-only delay) needs a fresh manual URL.
      if(loadingScript&&error.code==='request_timeout')transportError=error;
      const style=!!css&&!loadingScript&&!scriptFailed;
      if(error&&typeof error==='object')errors.set(error,{start,style,css,attempt:style?styleAttempt:retries});
      pending=null;
      throw error;
    }finally{lifetime.abort();}
  })();
  // A background preload must not rejoin a hung import ahead of the button.
  const preload=()=>!pending&&transportError&&registeredModule(load,globalThis.document)?Promise.reject(transportError):read(false);
  // A new foreground mount is a real intent to open the section. A passive
  // preload must never consume the three alternate graph URLs.
  return Object.assign(preload,{retry:()=>read(true),current:()=>ready,
    mounted:()=>transportError?read(true):preload(),canRestore:()=>!transportError||retries<2});
}
