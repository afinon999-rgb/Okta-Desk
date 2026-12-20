import {useCallback,useLayoutEffect,useRef} from 'react';
import {webViewCode} from './android-client.js';

// A settled policy belongs to the authenticated App, not to an individual menu.
// Opening a conversation or dialog must not move the window underneath a touch.
export function createNavigationViewportSession(win=window,nativeCode=webViewCode){
  const doc=win.document,root=doc.documentElement,ua=win.navigator.userAgent;
  const iphone=/iPhone/.test(ua)&&win.CSS?.supports('-webkit-touch-callout','none');
  const installed=iphone&&(win.navigator.standalone||win.matchMedia('(display-mode:standalone)').matches);
  const safari=iphone&&!installed&&/Safari/.test(ua)&&!/(?:CriOS|FxiOS|EdgiOS)/.test(ua);
  const android=/Android/.test(ua),native=android&&[18,19].includes(nativeCode());
  if(!iphone&&!android)return {attach:()=>undefined,destroy:()=>{}};
  if(installed)root.setAttribute('data-installed-iphone','');
  if(iphone)root.setAttribute('data-iphone-app','');
  if(native)root.setAttribute('data-mobile-native18','');
  if(android)root.setAttribute('data-android-input-app','');
  const probe=doc.createElement('div');probe.className='navigation-insets';probe.setAttribute('aria-hidden','true');root.append(probe);
  const meta=doc.querySelector('meta[name=viewport]'),original=meta?.getAttribute('content');
  let nav=null,shell=null,frame=0,timer=0,attempted=false,adjusted=false,stable='',stableAt=0,quietUntil=0,touches=0,landscapeRequested=false;
  const pointers=new Set();
  function restore(){
    if(adjusted&&meta.getAttribute('content')!==original)meta.setAttribute('content',original);
    adjusted=false;attempted=false;stable='';win.clearTimeout(timer);timer=0;
    root.removeAttribute('data-iphone-nav-auto-fit');root.removeAttribute('data-iphone-nav-auto-clear');
  }
  function retry(delay){win.clearTimeout(timer);timer=win.setTimeout(queue,delay);}
  function measure(){
    frame=0;if(doc.hidden)return;
    const rect=nav?.getBoundingClientRect();
    const app=shell?.isConnected?shell:nav;
    const area=rect?.height?rect:app?.getBoundingClientRect();
    const rendered=Boolean(app?.isConnected&&area?.height>0&&area.width>0);
    const hit=installed&&rendered?doc.elementFromPoint(area.left+area.width/2,area.top+Math.min(22,area.height/2)):null;
    const visible=rendered&&(!installed||(app.contains(hit)&&!hit?.closest?.('.scrim,dialog,[role=dialog]')));
    const editing=doc.activeElement?.matches('textarea,input:not([type=radio],[type=checkbox],[type=hidden],[type=button],[type=submit]),[contenteditable=true]');
    const zoomed=Math.abs((win.visualViewport?.scale||1)-1)>.02;
    const keyboard=root.hasAttribute('data-viewport-pan');
    const portrait=win.matchMedia('(orientation:portrait)').matches&&root.clientWidth<=760;
    const safe=win.getComputedStyle(probe),safeTop=parseFloat(safe.paddingTop)||0,safeBottom=parseFloat(safe.paddingBottom)||0;
    const height=probe.getBoundingClientRect().height;
    const consumed=native&&portrait&&!keyboard&&!zoomed&&safeBottom>0&&Math.abs(win.screen.width-root.clientWidth)<=1&&win.screen.height-height>=safeBottom;
    root.toggleAttribute('data-iphone-safari-nav',Boolean(safari&&portrait&&safeBottom>16));
    root.toggleAttribute('data-nav-native-inset-reserved',Boolean(consumed));
    if(adjusted)root.toggleAttribute('data-iphone-nav-auto-clear',safeTop===0);
    const external=root.hasAttribute('data-system-inset-reserved')||(adjusted&&safeTop>0);
    const inputBottom=keyboard?2:android?(consumed?2:Math.max(2,safeBottom)):
      adjusted&&safeTop===0?16:external?2:Math.max(2,Math.min(16,safeBottom));
    root.style.setProperty('--chat-input-bottom',inputBottom+'px');
    // First application and orientation changes wait until the entire input chain
    // (including a delayed compatibility click) has finished. No event is consumed.
    if(pointers.size||touches){stable='';return;}
    const now=win.performance.now();
    if(now<quietUntil){stable='';retry(quietUntil-now);return;}
    if(!portrait){
      if(landscapeRequested||!editing&&!keyboard&&!zoomed){restore();landscapeRequested=false;}
      return;
    }
    landscapeRequested=false;
    if(adjusted)return;
    if(!visible||editing||keyboard||zoomed){stable='';return;}
    if(!installed||attempted||!root.hasAttribute('data-system-inset-reserved')||safeTop<=0||
      Math.abs(win.screen.width-root.clientWidth)>1||Math.abs(win.screen.height-height-safeTop)>1||
      !original||meta.getAttribute('content')!==original||!/(?:^|,)\s*viewport-fit\s*=\s*cover\s*(?=,|$)/i.test(original))return;
    const signature=[root.clientWidth,height,safeTop,area.bottom,area.height].map(Math.round).join('/');
    if(signature!==stable){stable=signature;stableAt=now;}
    if(now-stableAt<120){retry(120-(now-stableAt));return;}
    attempted=true;adjusted=true;
    root.setAttribute('data-iphone-nav-auto-fit','');
    meta.setAttribute('content',original.replace(/((?:^|,)\s*viewport-fit\s*=\s*)cover(?=\s*(?:,|$))/i,'$1auto'));
    queue();
  }
  function queue(event){
    if(event?.type==='pageshow'){pointers.clear();touches=0;stable='';quietUntil=win.performance.now()+400;}
    if(event?.type==='orientationchange')landscapeRequested=!win.matchMedia('(orientation:portrait)').matches;
    if(!frame&&!doc.hidden)frame=win.requestAnimationFrame(measure);
  }
  function start(event){
    if(event.type==='pointerdown')pointers.add(event.pointerId);
    else touches=event.touches.length;
    stable='';win.clearTimeout(timer);
  }
  function end(event){
    if(event.type.startsWith('pointer'))pointers.delete(event.pointerId);
    else touches=event.touches.length;
    quietUntil=win.performance.now()+400;queue();
  }
  function background(){
    if(doc.hidden){pointers.clear();touches=0;stable='';win.cancelAnimationFrame(frame);frame=0;win.clearTimeout(timer);}
    else queue();
  }
  const resize=new win.ResizeObserver(queue);resize.observe(probe);
  const changes=installed?new win.MutationObserver(queue):null;
  function watchShell(){
    if(!changes)return;
    changes.disconnect();
    if(shell)changes.observe(shell,{childList:true,attributes:true,attributeFilter:['class']});
    changes.observe(doc.body,{childList:true});
    changes.observe(root,{attributes:true,attributeFilter:['data-system-inset-reserved','data-viewport-pan']});
  }
  const events=['resize','orientationchange','pageshow'];
  for(const name of events)win.addEventListener(name,queue);
  doc.addEventListener('visibilitychange',background);
  doc.addEventListener('focusin',queue);doc.addEventListener('focusout',queue);
  if(installed){
    doc.addEventListener('toggle',queue,true);
    for(const name of ['pointerdown','touchstart'])doc.addEventListener(name,start,{capture:true,passive:true});
    for(const name of ['pointerup','pointercancel','touchend','touchcancel'])doc.addEventListener(name,end,{capture:true,passive:true});
  }
  win.visualViewport?.addEventListener('resize',queue);
  return {
    attach(element){
      nav=element;shell=nav.closest('.app-shell');resize.observe(nav);watchShell();queue();
      return()=>{resize.unobserve?.(element);if(nav===element)nav=null;};
    },
    destroy(){
      resize.disconnect();changes?.disconnect();win.cancelAnimationFrame(frame);win.clearTimeout(timer);
      for(const name of events)win.removeEventListener(name,queue);
      doc.removeEventListener('visibilitychange',background);doc.removeEventListener('focusin',queue);doc.removeEventListener('focusout',queue);
      if(installed){
        doc.removeEventListener('toggle',queue,true);
        for(const name of ['pointerdown','touchstart'])doc.removeEventListener(name,start,true);
        for(const name of ['pointerup','pointercancel','touchend','touchcancel'])doc.removeEventListener(name,end,true);
      }
      win.visualViewport?.removeEventListener('resize',queue);
      restore();
      for(const name of ['data-installed-iphone','data-iphone-app','data-mobile-native18','data-android-input-app','data-iphone-safari-nav','data-nav-native-inset-reserved'])root.removeAttribute(name);
      root.style.removeProperty('--chat-input-bottom');probe.remove();
    }
  };
}

export function observeNavigationViewport(nav,win=window,nativeCode=webViewCode){
  const session=createNavigationViewportSession(win,nativeCode);session.attach(nav);return()=>session.destroy();
}
export function useNavigationViewport(){
  const session=useRef(null);
  useLayoutEffect(()=>()=>{session.current?.destroy();session.current=null;},[]);
  return useCallback(nav=>{
    if(!nav)return;
    session.current??=createNavigationViewportSession();
    return session.current.attach(nav);
  },[]);
}
