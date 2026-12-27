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
        if(retry)resolve(false);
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
