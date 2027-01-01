const retryKey='okta-startup-retry';

// Some transports report an incomplete JS file as a successful response.
// Repair only a measured, truncated file from this build before the one
// allowed reload. Never clear browser storage or repeat a private request.
function shortShellFiles(doc,win){
  try{
    const sizes=JSON.parse(doc.getElementById('desk-shell-bytes').textContent);
    return Object.keys(sizes).filter(path=>{
      if(!/^\/assets\/(okta-desk|chunk)-[A-Z0-9]{8}\.js$/.test(path))return false;
      const entries=win.performance.getEntriesByName(win.location.origin+path);
      const n=entries[entries.length-1]?.decodedBodySize;
      return n>0&&n<sizes[path];
    });
  }catch{return [];}
}

// A failed static import also reports an error on the entry script. WebKit
// remembers failed dependencies for the document, so restart the whole graph.
// Reserve one retry per tab before navigating, even if the build changes.
export function watchEntryFailure(doc=document){
  const win=doc.defaultView,script=doc.querySelector('script[type="module"][src]');
  if(!script||!/^\/assets\/okta-desk-[A-Z0-9]{8}\.js$/.test(script.getAttribute('src')))return;
  const root=doc.getElementById('root'),gate=doc.getElementById('session-check');
  const connection=win.navigator.connection;
  let delay,previous=connection?.type,idle,probe,repair,stopped=false,failedEntry=false;
  function cancel(){
    win.clearTimeout(delay);
    win.clearTimeout(idle);
    stopped=true;repair?.abort();probe?.abort();
    doc.removeEventListener?.('visibilitychange',resume);
    doc.removeEventListener?.('visibilitychange',resumeStall);
    win.removeEventListener('online',handoff);
    win.removeEventListener('online',retry);
    win.removeEventListener('load',loaded);
    connection?.removeEventListener?.('change',change);
    script.removeEventListener?.('error',failed);
  }
  function protectedScreen(){
    return doc.hidden||!root||root.hasChildNodes()||doc.documentElement.dataset.startupReady||
      gate?.dataset.launchAppReady||gate?.dataset.launchChoice||gate?._oktaLaunchGesture||
      doc.querySelector('input,textarea,[contenteditable=true]');
  }
  function resume(){
    if(doc.hidden)return;
    doc.removeEventListener?.('visibilitychange',resume);
    retry();
  }
  function resumeStall(){
    if(doc.hidden)return;
    doc.removeEventListener?.('visibilitychange',resumeStall);
    checkStall();
  }
  function retry(){
    if(stopped)return;
    if(doc.hidden){
      doc.addEventListener?.('visibilitychange',resume);
      return;
    }
    if(win.navigator.onLine===false){
      win.addEventListener('online',retry,{once:true});
      return;
    }
    if(protectedScreen()){cancel();return;}
    if(failedEntry&&!repair&&win.fetch){
      const paths=shortShellFiles(doc,win);
      if(paths.length){
        repair=new AbortController();
        const timeout=win.setTimeout(()=>repair.abort(),5000);
        // Some WebViews never settle fetch or the body after an abort.
        const cancelled=new Promise(resolve=>repair.signal.addEventListener('abort',()=>resolve(),{once:true}));
        const files=Promise.allSettled(paths.map(async path=>{
          const response=await win.fetch(path,{cache:'reload',mode:'same-origin',credentials:'omit',
            redirect:'error',signal:repair.signal});
          if(response.ok)await response.arrayBuffer();
        }));
        Promise.race([files,cancelled]).then(()=>{win.clearTimeout(timeout);retry();});
        return;
      }
    }
    cancel();
    try{
      if(win.sessionStorage.getItem(retryKey))return;
      win.sessionStorage.setItem(retryKey,'1');
      if(win.sessionStorage.getItem(retryKey)!=='1')return;
    }catch{return;}
    win.location.reload();
  }
  // A silent transport stall need not cause an online event. Resource Timing
  // reports completed assets only. Give each completed file another full
  // quiet interval and never interrupt a reported very slow or metered link.
  const quietMs=30000;
  function lastAsset(){
    let last=0;
    for(const entry of win.performance.getEntriesByType('resource')){
      if(entry.name.startsWith(win.location.origin+'/assets/'))last=Math.max(last,entry.responseEnd);
    }
    return last;
  }
  async function checkStall(){
    if(doc.hidden){
      doc.addEventListener?.('visibilitychange',resumeStall);
      return;
    }
    if(protectedScreen()||delay!==undefined||win.navigator.onLine===false||
      connection?.saveData||['slow-2g','2g'].includes(connection?.effectiveType))return;
    try{
      if(win.sessionStorage.getItem(retryKey))return;
      const progress=lastAsset(),remaining=quietMs-(win.performance.now()-progress);
      if(remaining>0){idle=win.setTimeout(checkStall,remaining);return;}
      probe=new AbortController();
      const {signal}=probe;
      const timeout=win.setTimeout(()=>probe.abort(),5000);
      try{
        const descriptor=win.fetch('/desk-version.json',{signal,cache:'no-store',credentials:'omit',
          mode:'same-origin',redirect:'error',referrerPolicy:'no-referrer'}).then(response=>response.ok?response.json():null);
        const cancelled=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(null),{once:true}));
        const value=await Promise.race([descriptor,cancelled]);
        if(!signal.aborted&&typeof value?.build==='string'&&/^[a-f0-9]{64}$/.test(value.build)&&delay===undefined&&
          win.navigator.onLine!==false&&progress===lastAsset())retry();
      }finally{win.clearTimeout(timeout);}
    }catch{/* No confirmed route to the app. Keep the manual restart. */}
  }
  if(win.fetch&&win.performance?.getEntriesByType)idle=win.setTimeout(checkStall,quietMs);
  function schedule(ms){
    if(delay!==undefined||doc.documentElement.dataset.startupReady)return;
    delay=win.setTimeout(retry,ms);
  }
  function handoff(){schedule(1500);}
  function change(){
    const next=connection.type,changed=previous&&previous!==next;
    previous=next;
    if(changed&&next&&next!=='none')handoff();
  }
  function failed(event){
    if(!event.isTrusted)return;
    failedEntry=true;
    const fallback=doc.getElementById('startup-fallback');
    if(fallback)fallback.dataset.visible='true';
    schedule(350);
  }
  // Both scripts load independently. A late helper may have missed the
  // error, but window.load waits for both scripts to finish or fail.
  function loaded(event){if(!doc.documentElement.dataset.entryStarted)failed(event);}
  script.addEventListener('error',failed,{once:true});
  win.addEventListener('load',loaded,{once:true});
  win.addEventListener('online',handoff);
  connection?.addEventListener?.('change',change);
  win.addEventListener('pagehide',cancel,{once:true});
  doc.getElementById('startup-fallback')?.querySelector('a')?.addEventListener('click',cancel,{once:true});
  gate?.querySelector('[data-launch-retry]')?.addEventListener('click',cancel,{once:true});
  script._oktaStopRecovery=cancel;
}
// Anonymous fallback also works if the main module never starts. It must not
// replace the installed iOS launch navigation or display stored account data.
export function watchStartupRecovery(doc=document){
  const win=doc.defaultView,root=doc.getElementById('root'),gate=doc.getElementById('session-check'),fallback=doc.getElementById('startup-fallback');
  if(!root||!fallback||fallback._oktaWatching)return ()=>{};
  fallback._oktaWatching=true;
  const retry=event=>{event.preventDefault();win.location.reload();};
  fallback.querySelector('a')?.addEventListener('click',retry);
  const timer=win.setTimeout(()=>{
    if(gate?.dataset.launchAppReady||!gate?.hidden||root.hasChildNodes())return;
    fallback.dataset.visible='true';
  },12000);
  return ()=>{fallback._oktaWatching=false;win.clearTimeout(timer);fallback.querySelector('a')?.removeEventListener('click',retry);};
}
export function finishStartupRecovery(doc=document){
  doc.documentElement.dataset.startupReady='true';
  doc.querySelector?.('script[type="module"][src]')?._oktaStopRecovery?.();
  try{doc.defaultView.sessionStorage.removeItem(retryKey);}catch{}
  const fallback=doc.getElementById('startup-fallback');if(fallback)fallback.hidden=true;
}

// A blocking stylesheet in the head can prevent even the inline retry
// from painting. Start its transfer through preload. Share one active link
// across the independent launch and app bundles.
export function loadShellStyle(doc=document){
  const preload=doc.getElementById('desk-shell-style');
  if(!preload)return Promise.resolve(false);
  return preload._oktaReady??=new Promise(resolve=>{
    const win=doc.defaultView,url=preload.getAttribute('href');
    if(!/^\/assets\/okta-desk-[A-Z0-9]{8}\.css$/.test(url)){resolve(false);return;}
    function attach(retry){
      const style=doc.createElement('link');
      style.rel='stylesheet';
      style.href=retry?url+'?retry=1':url;
      function failed(){
        style.remove();
        // WebKit can reuse a failed preload after a manual reload. Only the
        // immutable, same-origin shell CSS gets one distinct transport URL.
        if(retry){
          const fallback=doc.getElementById('startup-fallback');
          if(fallback?.dataset)fallback.dataset.visible='true';
          resolve(false);
        }
        else attach(true);
      }
      style.onerror=failed;
      style.onload=()=>{
        try{if(style.sheet?.cssRules.length){resolve(true);return;}}
        catch{/* A broken transfer can leave an unreadable stylesheet. */}
        failed();
      };
      doc.head.append(style);
    }
    // A pending CSS link can suppress the first WebKit paint even with
    // non-matching media. Already completed preloads need no frame delay.
    if(win.performance?.getEntriesByName?.(preload.href)?.length)attach(false);
    else win.requestAnimationFrame(()=>win.requestAnimationFrame(()=>attach(false)));
  });
}
