// Only reversible navigation/openers opt in. Form, send, pin, record, payment
// and destructive buttons never receive a fabricated click from this helper.
const composerToggle='.compose-line button[aria-controls="message-tools"],.compose-line button[aria-controls="message-emoji"],.compose-line button[aria-controls="message-stickers"]';
export const safeNavigationButtons='.mobile-nav button,.board-header .board-wordmark,.board-header .format-switch,.board-actions>button,.thread-head .mobile-back,.thread-head .text-button[aria-label="Профиль собеседника"],.thread-head button[aria-label="Параметры чата"],.thread-head .group-topics-toggle,'+composerToggle;
export function watchSafeNavigationTaps(doc=document){
  const win=doc.defaultView;
  let tap=null,pending=null,late=null,timer=0,dispatching=false;
  function cancel(){tap=null;pending=null;win.clearTimeout(timer);}
  function fresh(){late=null;cancel();}
  const enabled=button=>button.isConnected&&!button.disabled&&button.getAttribute('aria-disabled')!=='true'&&(!(button.form||button.closest('form'))||button.type==='button'&&button.matches(composerToggle));
  const hit=(button,p)=>button.contains(doc.elementFromPoint(p.clientX,p.clientY));
  function unchanged(saved){
    const r=saved.button.getBoundingClientRect();
    return ['left','top','width','height'].every(k=>Math.abs(r[k]-saved.rect[k])<1);
  }
  function start(e){
    fresh();if(e.defaultPrevented||e.touches.length!==1||(win.visualViewport?.scale||1)>1.02)return;
    const button=e.target.closest?.('button'),p=e.touches[0];
    if(!button?.matches(safeNavigationButtons)||!enabled(button)||!hit(button,p))return;
    tap={button,id:p.identifier,x:p.clientX,y:p.clientY,at:e.timeStamp,rect:button.getBoundingClientRect()};
  }
  function move(e){
    const p=e.touches[0];
    if(tap&&(e.touches.length!==1||p.identifier!==tap.id||Math.hypot(p.clientX-tap.x,p.clientY-tap.y)>8))cancel();
  }
  function end(e){
    const saved=tap;tap=null;const p=e.changedTouches[0];
    if(!saved||e.defaultPrevented||!e.cancelable||e.touches.length||e.changedTouches.length!==1||!p||p.identifier!==saved.id||
      e.timeStamp-saved.at<0||e.timeStamp-saved.at>=400||Math.hypot(p.clientX-saved.x,p.clientY-saved.y)>8||
      !enabled(saved.button)||!unchanged(saved)||!hit(saved.button,p))return;
    pending=saved;
    // Let the browser's normal compatibility click run first, without cancelling
    // touchend. Most taps never reach this timer. A missing click has one fallback.
    timer=win.setTimeout(()=>{
      if(pending!==saved)return;pending=null;
      if(doc.hidden||(win.visualViewport?.scale||1)>1.02||!enabled(saved.button)||!unchanged(saved)||!hit(saved.button,{clientX:saved.x,clientY:saved.y}))return;
      late={...saved,until:win.performance.now()+800};dispatching=true;
      try{saved.button.dispatchEvent(new win.MouseEvent('click',{bubbles:true,cancelable:true,view:win,detail:1,clientX:saved.x,clientY:saved.y}));}finally{dispatching=false;}
    },400);
  }
  function click(e){
    if(dispatching)return;
    if(pending?.button.contains(e.target)){cancel();return;}
    if(late&&e.detail>0&&win.performance.now()<late.until&&Math.hypot(e.clientX-late.x,e.clientY-late.y)<=8){
      if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();late=null;
    }
  }
  const input=[['touchstart',start],['touchmove',move],['touchend',end],['touchcancel',cancel],['pointercancel',cancel],['pointerdown',fresh],['keydown',fresh],['click',click]];
  for(const [type,fn] of input)doc.addEventListener(type,fn,{capture:true,passive:type!=='click'});
  doc.addEventListener('scroll',cancel,true);doc.addEventListener('visibilitychange',fresh);
  const changes=['resize','orientationchange','blur','pagehide'];
  for(const type of changes)win.addEventListener(type,fresh);
  win.visualViewport?.addEventListener('resize',cancel);win.visualViewport?.addEventListener('scroll',cancel);
  return()=>{
    fresh();for(const [type,fn] of input)doc.removeEventListener(type,fn,true);
    doc.removeEventListener('scroll',cancel,true);doc.removeEventListener('visibilitychange',fresh);
    for(const type of changes)win.removeEventListener(type,fresh);
    win.visualViewport?.removeEventListener('resize',cancel);win.visualViewport?.removeEventListener('scroll',cancel);
  };
}
