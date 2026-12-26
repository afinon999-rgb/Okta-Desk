import {useCallback,useLayoutEffect,useRef} from 'react';
import {webViewCode} from './android-client.js';

// Observe insets without changing the viewport coordinate system. The document
// keeps its original viewport-fit=cover through launch, input and navigation.
export function createNavigationViewportSession(win=window,nativeCode=webViewCode){
  const doc=win.document,root=doc.documentElement,ua=win.navigator.userAgent;
  const iphone=/iPhone/.test(ua)&&win.CSS?.supports('-webkit-touch-callout','none');
  const installed=iphone&&(win.navigator.standalone||win.matchMedia('(display-mode:standalone)').matches);
  const safari=iphone&&!installed&&/Safari/.test(ua)&&!/(?:CriOS|FxiOS|EdgiOS)/.test(ua);
  const android=/Android/.test(ua),native=android&&[18,19,21].includes(nativeCode());
  if(!iphone&&!android)return {attach:()=>undefined,destroy:()=>{}};
  if(installed)root.setAttribute('data-installed-iphone','');
  if(iphone)root.setAttribute('data-iphone-app','');
  if(native)root.setAttribute('data-mobile-native18','');
  if(android)root.setAttribute('data-android-input-app','');
  const probe=doc.createElement('div');probe.className='navigation-insets';probe.setAttribute('aria-hidden','true');root.append(probe);
  let nav=null,frame=0;
  function measure(){
    frame=0;if(doc.hidden)return;
    const zoomed=Math.abs((win.visualViewport?.scale||1)-1)>.02;
    const keyboard=root.hasAttribute('data-viewport-pan');
    const portrait=win.matchMedia('(orientation:portrait)').matches&&root.clientWidth<=760;
    const safe=win.getComputedStyle(probe),safeBottom=parseFloat(safe.paddingBottom)||0;
    const height=probe.getBoundingClientRect().height;
    const consumed=native&&portrait&&!keyboard&&!zoomed&&safeBottom>0&&Math.abs(win.screen.width-root.clientWidth)<=1&&win.screen.height-height>=safeBottom;
    root.toggleAttribute('data-iphone-safari-nav',Boolean(safari&&portrait&&safeBottom>16));
    root.toggleAttribute('data-nav-native-inset-reserved',Boolean(consumed));
    const external=!installed&&root.hasAttribute('data-system-inset-reserved');
    const inputBottom=keyboard?2:android?(consumed?2:Math.max(2,safeBottom)):
      external?2:Math.max(2,Math.min(16,safeBottom));
    root.style.setProperty('--chat-input-bottom',inputBottom+'px');
  }
  function queue(){
    if(!frame&&!doc.hidden)frame=win.requestAnimationFrame(measure);
  }
  function background(){
    if(doc.hidden){win.cancelAnimationFrame(frame);frame=0;}
    else queue();
  }
  const resize=new win.ResizeObserver(queue);resize.observe(probe);
  const changes=installed?new win.MutationObserver(queue):null;
  function watchShell(){
    if(!changes)return;
    changes.disconnect();
    changes.observe(root,{attributes:true,attributeFilter:['data-system-inset-reserved','data-viewport-pan']});
  }
  const events=['resize','orientationchange','pageshow'];
  for(const name of events)win.addEventListener(name,queue);
  doc.addEventListener('visibilitychange',background);
  doc.addEventListener('focusin',queue);doc.addEventListener('focusout',queue);
  win.visualViewport?.addEventListener('resize',queue);
  return {
    attach(element){
      nav=element;resize.observe(nav);watchShell();win.cancelAnimationFrame(frame);measure();
      return()=>{resize.unobserve?.(element);if(nav===element)nav=null;};
    },
    destroy(){
      resize.disconnect();changes?.disconnect();win.cancelAnimationFrame(frame);
      for(const name of events)win.removeEventListener(name,queue);
      doc.removeEventListener('visibilitychange',background);doc.removeEventListener('focusin',queue);doc.removeEventListener('focusout',queue);
      win.visualViewport?.removeEventListener('resize',queue);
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
