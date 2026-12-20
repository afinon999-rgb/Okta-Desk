import {useCallback} from 'react';
import {webViewCode} from './android-client.js';

// Own the workaround only while the real navigation is present and uncovered.
export function observeNavigationViewport(nav,win=window,nativeCode=webViewCode){
  const doc=win.document,root=doc.documentElement,ua=win.navigator.userAgent;
  const iphone=/iPhone/.test(ua)&&win.CSS?.supports('-webkit-touch-callout','none');
  const installed=iphone&&(win.navigator.standalone||win.matchMedia('(display-mode:standalone)').matches);
  const safari=iphone&&!installed&&/Safari/.test(ua)&&!/(?:CriOS|FxiOS|EdgiOS)/.test(ua);
  const native=/Android/.test(ua)&&nativeCode()===18;
  if(!installed&&!safari&&!native)return;
  if(installed)root.setAttribute('data-installed-iphone','');
  const probe=doc.createElement('div');probe.className='navigation-insets';probe.setAttribute('aria-hidden','true');root.append(probe);
  const meta=doc.querySelector('meta[name=viewport]'),original=meta?.getAttribute('content');
  let frame=0,timer=0,attempted=false,adjusted=false,stable='',stableAt=0;
  function restore(){
    if(adjusted&&meta.getAttribute('content')!==original)meta.setAttribute('content',original);
    adjusted=false;attempted=false;stable='';win.clearTimeout(timer);timer=0;
    root.removeAttribute('data-iphone-nav-auto-fit');root.removeAttribute('data-iphone-nav-auto-clear');
  }
  function measure(){
    frame=0;
    const rect=nav.getBoundingClientRect();
    const hit=installed&&rect.height>0?doc.elementFromPoint(rect.left+rect.width/2,rect.top+Math.min(22,rect.height/2)):null;
    const rendered=nav.isConnected&&!doc.hidden&&rect.width>0&&rect.height>0;
    const visible=rendered&&(!installed||nav.contains(hit));
    const editing=doc.activeElement?.matches('textarea,input:not([type=radio],[type=checkbox],[type=hidden],[type=button],[type=submit]),[contenteditable=true]');
    const zoomed=Math.abs((win.visualViewport?.scale||1)-1)>.02;
    const keyboard=root.hasAttribute('data-viewport-pan');
    const portrait=win.matchMedia('(orientation:portrait)').matches&&root.clientWidth<=760;
    const safe=win.getComputedStyle(probe),safeTop=parseFloat(safe.paddingTop)||0,safeBottom=parseFloat(safe.paddingBottom)||0;
    root.toggleAttribute('data-iphone-safari-nav',Boolean(safari&&visible&&portrait&&safeBottom>16));
    const height=probe.getBoundingClientRect().height;
    root.toggleAttribute('data-nav-native-inset-reserved',Boolean(native&&visible&&portrait&&!editing&&!keyboard&&!zoomed&&safeBottom>0&&
      Math.abs(win.screen.width-root.clientWidth)<=1&&win.screen.height-height>=safeBottom));
    // Hidden navigation includes a conversation, a modal, logout and background.
    // Restore before those surfaces can inherit the temporary viewport policy.
    if(!visible){
      if(rendered&&!hit&&(editing||keyboard||zoomed))return;
      restore();return;
    }
    // A keyboard/zoom event must not toggle the viewport policy underneath input.
    if(editing||keyboard||zoomed){if(!adjusted)stable='';return;}
    if(!portrait){restore();return;}
    if(adjusted){root.toggleAttribute('data-iphone-nav-auto-clear',safeTop===0);return;}
    if(!installed||attempted||!root.hasAttribute('data-system-inset-reserved')||safeTop<=0||
      Math.abs(win.screen.width-root.clientWidth)>1||Math.abs(win.screen.height-height-safeTop)>1||
      !original||meta.getAttribute('content')!==original||!/(?:^|,)\s*viewport-fit\s*=\s*cover\s*(?=,|$)/i.test(original))return;
    const signature=[root.clientWidth,height,safeTop,rect.bottom,rect.height].map(Math.round).join('/');
    const now=win.performance.now();
    if(signature!==stable){stable=signature;stableAt=now;}
    if(now-stableAt<120){win.clearTimeout(timer);timer=win.setTimeout(queue,120-(now-stableAt));return;}
    attempted=true;adjusted=true;
    root.setAttribute('data-iphone-nav-auto-fit','');
    meta.setAttribute('content',original.replace(/((?:^|,)\s*viewport-fit\s*=\s*)cover(?=\s*(?:,|$))/i,'$1auto'));
    queue();
  }
  function queue(event){
    if(event?.type==='visibilitychange'&&doc.hidden){
      win.cancelAnimationFrame(frame);frame=0;restore();return;
    }
    if(event?.type==='orientationchange'&&!win.matchMedia('(orientation:portrait)').matches)restore();
    if(!frame)frame=win.requestAnimationFrame(measure);
  }
  const resize=new win.ResizeObserver(queue);resize.observe(nav);resize.observe(probe);
  // Observe only structural app/modal boundaries for the legacy iOS policy.
  // Chat content, video frames and arbitrary descendant style changes are excluded.
  const changes=installed?new win.MutationObserver(queue):null;
  if(changes){
    const shell=nav.closest('.app-shell');
    if(shell)changes.observe(shell,{childList:true,attributes:true,attributeFilter:['class']});
    changes.observe(doc.body,{childList:true});
    changes.observe(root,{attributes:true,attributeFilter:['data-system-inset-reserved','data-viewport-pan']});
    doc.addEventListener('toggle',queue,true);
  }
  const events=['resize','orientationchange','pageshow'];
  for(const name of events)win.addEventListener(name,queue);
  doc.addEventListener('visibilitychange',queue);
  doc.addEventListener('focusin',queue);doc.addEventListener('focusout',queue);
  win.visualViewport?.addEventListener('resize',queue);
  queue();
  return()=>{
    resize.disconnect();changes?.disconnect();win.cancelAnimationFrame(frame);win.clearTimeout(timer);
    for(const name of events)win.removeEventListener(name,queue);
    doc.removeEventListener('visibilitychange',queue);
    doc.removeEventListener('focusin',queue);doc.removeEventListener('focusout',queue);
    if(changes)doc.removeEventListener('toggle',queue,true);
    win.visualViewport?.removeEventListener('resize',queue);
    restore();root.removeAttribute('data-installed-iphone');root.removeAttribute('data-iphone-safari-nav');root.removeAttribute('data-nav-native-inset-reserved');probe.remove();
  };
}

export function useNavigationViewport(){
  // React 19 invokes this cleanup synchronously when the navigation is removed.
  return useCallback(nav=>nav?observeNavigationViewport(nav):undefined,[]);
}
