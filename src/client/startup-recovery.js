// Anonymous fallback also works if the main module never starts. It must not
// replace the installed iOS launch navigation or display stored account data.
export function watchStartupRecovery(doc=document){
  const win=doc.defaultView,root=doc.getElementById('root'),gate=doc.getElementById('session-check'),fallback=doc.getElementById('startup-fallback');
  if(!root||!fallback)return ()=>{};
  const retry=event=>{event.preventDefault();win.location.reload();};
  fallback.querySelector('a')?.addEventListener('click',retry);
  const timer=win.setTimeout(()=>{
    if(gate?.dataset.launchAppReady||!gate?.hidden||root.hasChildNodes())return;
    fallback.dataset.visible='true';
  },12000);
  return ()=>{win.clearTimeout(timer);fallback.querySelector('a')?.removeEventListener('click',retry);};
}
export function finishStartupRecovery(doc=document){
  doc.documentElement.dataset.startupReady='true';
  const fallback=doc.getElementById('startup-fallback');if(fallback)fallback.hidden=true;
}
