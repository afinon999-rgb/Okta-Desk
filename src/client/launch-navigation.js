import {watchSafeNavigationTaps} from './safe-navigation-tap.js';
// A non-secret hint only controls an anonymous launch screen, never authorization.
export const launchHintKey='okta-launch-navigation';
const labels={overview:'главную',topics:'чат',materials:'материалы',tasks:'дневник',more:'разделы'};
export function installedApple(win=window){
 const n=win.navigator;
 return (/iPhone|iPad|iPod/.test(n.userAgent)||/Mac/.test(n.platform)&&n.maxTouchPoints>1)&&
   (n.standalone===true||win.matchMedia('(display-mode: standalone)').matches);
}
export function launchLocation(win=window){
 return installedApple(win)&&win.location.pathname==='/'&&!win.location.search&&
   (!win.location.hash||/^#(?:overview|topics|materials|tasks|more|materials\/schedule|notebook|settings)$/.test(win.location.hash));
}
// The anonymous nav may paint before React loads. Resolve the same external
// top-band proof as useMobileViewport synchronously, before revealing it.
export function prepareLaunchViewport(doc=document){
 const win=doc.defaultView,root=doc.documentElement;
 if(!root||!/iPhone/.test(win.navigator.userAgent)||!installedApple(win)||!win.CSS?.supports('-webkit-touch-callout','none'))return;
 root.setAttribute('data-installed-iphone','');
 const edge=doc.createElement('div');edge.className='viewport-edge';edge.setAttribute('aria-hidden','true');root.append(edge);
 const height=edge.getBoundingClientRect().height,top=parseFloat(win.getComputedStyle(edge).paddingTop)||0;
 const viewport=win.visualViewport,zoomed=Math.abs((viewport?.scale||1)-1)>.02;
 const editing=doc.activeElement?.matches('textarea,input:not([type=radio],[type=checkbox],[type=hidden],[type=button],[type=submit]),[contenteditable=true]');
 const keyboard=Boolean(editing&&height-(viewport?.height??height)>=100)||(viewport?.offsetTop||0)>0;
 root.toggleAttribute('data-system-inset-reserved',!zoomed&&!keyboard&&top>0&&root.clientWidth<=760&&
  win.screen.width<win.screen.height&&Math.abs(win.screen.width-root.clientWidth)<=1&&Math.abs(win.screen.height-height-top)<=1);
 edge.remove();
}
export function clearLaunchChoice(doc=document){
 const gate=doc.getElementById('session-check');if(!gate)return;
 delete gate.dataset.launchChoice;delete gate.dataset.launchFrom;
 const done=gate._oktaLaunchFinish;gate._oktaLaunchGesture=null;gate._oktaLaunchFinish=null;done?.();
}
export function forgetLaunchNavigation(doc=document){
 try{doc.defaultView.localStorage.removeItem(launchHintKey);}catch{}
 const gate=doc.getElementById('session-check');
 if(!gate)return;
 clearLaunchChoice(doc);delete gate.dataset.launchAllowed;
 const nav=gate.querySelector('[data-launch-navigation]');if(nav)nav.hidden=true;
}
export function updateLaunchNavigation(visible,error=false,doc=document){
 const gate=doc.getElementById('session-check');if(!gate)return;
 if(error)clearLaunchChoice(doc);
 else if(visible&&labels[gate.dataset.launchChoice])gate.querySelector('[role=status]').textContent='Открываем '+labels[gate.dataset.launchChoice]+'…';
 const nav=gate.querySelector('[data-launch-navigation]');
 if(nav)nav.hidden=!visible||error||!gate.dataset.launchAllowed||!launchLocation(doc.defaultView);
 for(const button of nav?.querySelectorAll('button')||[])button.setAttribute('aria-pressed',String(button.dataset.launchRoute===gate.dataset.launchChoice));
}
export async function waitForLaunchNavigation(doc=document){
 const gate=doc.getElementById('session-check');
 while(gate?._oktaLaunchGesture)await gate._oktaLaunchGesture;
}
export function confirmLaunchNavigation(viewer,doc=document){
 const gate=doc.getElementById('session-check'),allowed=viewer.staff_access&&!viewer.needs_registration&&viewer.active_format==='brew';
 const choice=allowed&&launchLocation(doc.defaultView)&&gate?.dataset.launchFrom===doc.defaultView.location.hash&&gate?.dataset.launchChoice;
 if(!allowed){forgetLaunchNavigation(doc);return '';}
 if(installedApple(doc.defaultView)){
  try{doc.defaultView.localStorage.setItem(launchHintKey,'brew');}catch{}
  if(gate)gate.dataset.launchAllowed='true';
 }
 if(gate){delete gate.dataset.launchChoice;delete gate.dataset.launchFrom;}
 return labels[choice]?choice:'';
}
export function initializeLaunchNavigation(doc=document){
 const win=doc.defaultView,gate=doc.getElementById('session-check');
 if(!gate||gate.dataset.launchReady||!installedApple(win))return;
 gate.dataset.launchReady='true';
 watchSafeNavigationTaps(doc,'#session-check [data-launch-route]');
 try{if(win.localStorage.getItem(launchHintKey)==='brew')gate.dataset.launchAllowed='true';}catch{}
 if(['/register','/register/','/recover','/recover/'].includes(win.location.pathname)||/^#(?:activate|reset)(?:\/|$)/.test(win.location.hash))forgetLaunchNavigation(doc);
 // Install handlers before revealing controls. No action is replayed as a click.
 let timer;
 const finish=()=>{win.clearTimeout(timer);const done=gate._oktaLaunchFinish;gate._oktaLaunchGesture=null;gate._oktaLaunchFinish=null;done?.();};
 const start=event=>{
  const button=event.target.closest?.('[data-launch-route]');
  if(gate.hidden||gate.querySelector('[data-launch-navigation]').hidden||!launchLocation(win)||!gate.dataset.launchAllowed||!button||button.disabled)return;
  if(gate._oktaLaunchGesture)return;
  gate._oktaLaunchGesture=new Promise(resolve=>{gate._oktaLaunchFinish=resolve;});
  timer=win.setTimeout(finish,1000);
 };
 const end=()=>{if(gate._oktaLaunchGesture){win.clearTimeout(timer);timer=win.setTimeout(finish,430);}};
 for(const name of ['touchstart','pointerdown'])gate.addEventListener(name,start,{passive:true});
 for(const name of ['touchend','pointerup'])gate.addEventListener(name,end,{passive:true});
 for(const name of ['touchcancel','pointercancel'])gate.addEventListener(name,finish,{passive:true});
 win.addEventListener('pagehide',()=>{clearLaunchChoice(doc);finish();});
 doc.addEventListener('visibilitychange',()=>{if(doc.hidden){clearLaunchChoice(doc);finish();}});
 win.addEventListener('hashchange',()=>{clearLaunchChoice(doc);updateLaunchNavigation(!gate.hidden,false,doc);});
 gate.addEventListener('click',event=>{
  if(event.target.closest?.('[data-launch-retry]')&&!gate.dataset.launchAppReady){win.location.reload();return;}
  const button=event.target.closest?.('[data-launch-route]'),route=button?.dataset.launchRoute;
  if(gate.hidden||gate.querySelector('[data-launch-navigation]').hidden||!launchLocation(win)||!gate.dataset.launchAllowed||!labels[route]||button.disabled)return;
  gate.dataset.launchFrom=win.location.hash;gate.dataset.launchChoice=route;updateLaunchNavigation(true,false,doc);
  gate.querySelector('[role=status]').textContent='Открываем '+labels[route]+'…';finish();
 });
 if(launchLocation(win)){prepareLaunchViewport(doc);doc.getElementById('root').hidden=true;gate.hidden=false;updateLaunchNavigation(true,false,doc);}
 win.setTimeout(()=>{
  if(gate.dataset.launchAppReady||gate.hidden||!launchLocation(win))return;
  gate.querySelector('[role=status]').textContent='Не удалось открыть приложение. Проверьте интернет и попробуйте снова.';
  gate.querySelector('[data-launch-retry]').hidden=false;gate.classList.add('has-error');
  updateLaunchNavigation(true,true,doc);
 },12000);
 win.addEventListener('storage',event=>{if(event.key==='okta-email-session-notice')forgetLaunchNavigation(doc);});
}
