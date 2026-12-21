// Only reversible navigation/openers opt in. Form, send, pin, record, payment
// and destructive buttons never receive a fabricated click from this helper.
const composerToggle='.compose-line button[aria-controls="message-tools"],.compose-line button[aria-controls="message-emoji"],.compose-line button[aria-controls="message-stickers"]';
export const safeNavigationButtons='.mobile-nav button,.board-header .board-wordmark,.board-header .format-switch,.board-actions>button,.thread-head .mobile-back,.thread-head .text-button[aria-label="Профиль собеседника"],.thread-head button[aria-label="Параметры чата"],.thread-head .group-topics-toggle,'+composerToggle;
export function watchSafeNavigationTaps(doc=document,selector=safeNavigationButtons){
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
  function workspaceAt(button){
    const node=doc.getElementById?.('main-workspace');
    return node?.isConnected&&button.closest('.mobile-nav,.board-header')&&!node.contains(button)?
      {node,top:node.scrollTop,left:node.scrollLeft}:null;
  }
  function scroll(event){
    const saved=tap||pending,workspace=saved?.workspace;
    // WebKit can deliver the previous workspace scroll after a stationary tap.
    // Only its identical, still-connected source may retain an outside target.
    if(workspace&&event?.target===workspace.node&&workspace.node.isConnected&&
      doc.getElementById?.('main-workspace')===workspace.node&&
      workspace.node.scrollTop===workspace.top&&workspace.node.scrollLeft===workspace.left&&
      !workspace.node.contains(saved.button)&&saved.button.closest('.mobile-nav,.board-header')&&saved.button.matches(selector)&&
      enabled(saved.button)&&unchanged(saved)&&hit(saved.button,{clientX:saved.x,clientY:saved.y}))return;
    cancel();
  }
  function start(e){
    const pointer=tap;fresh();if(e.defaultPrevented||e.touches.length!==1||(win.visualViewport?.scale||1)>1.02)return;
    const button=e.target.closest?.('button'),p=e.touches[0];
    if(!button?.matches(selector)||!enabled(button)||!hit(button,p))return;
    const pointerId=pointer?.button===button&&Math.hypot(p.clientX-pointer.x,p.clientY-pointer.y)<=8?pointer.pointerId:undefined;
    tap={button,pointerId,workspace:pointerId!==undefined?pointer.workspace:workspaceAt(button),starts:[...(pointerId!==undefined?pointer.starts:[]),e],id:p.identifier,x:p.clientX,y:p.clientY,at:e.timeStamp,rect:button.getBoundingClientRect()};
  }
  function move(e){
    const p=e.touches[0];
    if(tap&&(e.touches.length!==1||p.identifier!==tap.id||Math.hypot(p.clientX-tap.x,p.clientY-tap.y)>8))cancel();
  }
  function end(e,source=e){
    if(!tap&&pending){
      const p=e.changedTouches[0];
      if(e.defaultPrevented||e.touches.length||e.changedTouches.length!==1||!p||Math.hypot(p.clientX-pending.x,p.clientY-pending.y)>8)cancel();
      else pending.ends.push(source);
      return;
    }
    const saved=tap;tap=null;const p=e.changedTouches[0];
    if(!saved||e.defaultPrevented||e.touches.length||e.changedTouches.length!==1||!p||p.identifier!==saved.id||
      e.timeStamp-saved.at<0||e.timeStamp-saved.at>=400||Math.hypot(p.clientX-saved.x,p.clientY-saved.y)>8||
      !enabled(saved.button)||!unchanged(saved)||!hit(saved.button,p))return;
    win.clearTimeout(timer);saved.ends=[source];pending=saved;
    // Let the browser's normal compatibility click run first, without cancelling
    // touchend. Most taps never reach this timer. A missing click has one fallback.
    timer=win.setTimeout(()=>{
      if(pending!==saved)return;pending=null;
      if([...saved.starts,...saved.ends].some(event=>event.defaultPrevented)||doc.hidden||(win.visualViewport?.scale||1)>1.02||!enabled(saved.button)||!unchanged(saved)||!hit(saved.button,{clientX:saved.x,clientY:saved.y}))return;
      late={...saved,until:win.performance.now()+800};dispatching=true;
      try{saved.button.dispatchEvent(new win.MouseEvent('click',{bubbles:true,cancelable:true,view:win,detail:1,clientX:saved.x,clientY:saved.y}));}finally{dispatching=false;}
    },400);
  }
  // Pointer events cover a lost touch sequence, but mouse/keyboard retain their
  // native path. A following touchstart replaces this candidate, never adds one.
  function pointerStart(e){
    fresh();if(!['touch','pen'].includes(e.pointerType)||e.isPrimary===false||e.button!==0)return;
    start({target:e.target,timeStamp:e.timeStamp,defaultPrevented:e.defaultPrevented,touches:[{identifier:e.pointerId,clientX:e.clientX,clientY:e.clientY}]});
    if(tap){tap.pointerId=e.pointerId;tap.starts=[e];}
  }
  function pointerMove(e){
    if(tap?.pointerId!==undefined&&e.pointerId===tap.pointerId)move({touches:[{identifier:tap.id,clientX:e.clientX,clientY:e.clientY}]});
  }
  function pointerEnd(e){
    if(!tap||tap.pointerId!==e.pointerId)return;
    end({defaultPrevented:e.defaultPrevented,timeStamp:e.timeStamp,touches:[],changedTouches:[{identifier:tap.id,clientX:e.clientX,clientY:e.clientY}]},e);
  }
  function click(e){
    if(dispatching)return;
    if(pending){cancel();return;}
    if(late&&late.button.contains(e.target)&&e.detail>0&&win.performance.now()<late.until&&Math.hypot(e.clientX-late.x,e.clientY-late.y)<=8){
      if(e.cancelable)e.preventDefault();e.stopImmediatePropagation();late=null;
    }
  }
  const input=[['touchstart',start],['touchmove',move],['touchend',end],['touchcancel',cancel],['pointercancel',cancel],['pointerdown',pointerStart],['pointermove',pointerMove],['pointerup',pointerEnd],['keydown',fresh],['click',click]];
  for(const [type,fn] of input)doc.addEventListener(type,fn,{capture:true,passive:type!=='click'});
  doc.addEventListener('scroll',scroll,true);doc.addEventListener('visibilitychange',fresh);
  // WebKit emits viewport settling events even when the target never moves.
  // Cancel actual geometry changes, but retain late-click deduplication.
  function viewport(){if((tap&&!unchanged(tap))||(pending&&!unchanged(pending))||(win.visualViewport?.scale||1)>1.02)cancel();}
  const changes=['orientationchange','blur','pagehide'];
  win.addEventListener('resize',viewport);
  for(const type of changes)win.addEventListener(type,fresh);
  win.visualViewport?.addEventListener('resize',viewport);win.visualViewport?.addEventListener('scroll',viewport);
  return()=>{
    fresh();for(const [type,fn] of input)doc.removeEventListener(type,fn,true);
    doc.removeEventListener('scroll',scroll,true);doc.removeEventListener('visibilitychange',fresh);
    for(const type of changes)win.removeEventListener(type,fresh);
    win.removeEventListener('resize',viewport);
    win.visualViewport?.removeEventListener('resize',viewport);win.visualViewport?.removeEventListener('scroll',viewport);
  };
}
