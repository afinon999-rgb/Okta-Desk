// Install on the mounted menu only. The touch that opened it has no start here.
export function watchAppleTopicMenuTap(surface,{available,backdrop}){
  const doc=surface.ownerDocument,win=doc.defaultView;
  let tap=null;
  const cancel=()=>{tap=null;};
  const enabled=button=>available()&&(!button||!button.disabled&&button.getAttribute('aria-disabled')!=='true');
  const hit=(target,finger)=>{
    const under=doc.elementFromPoint(finger.clientX,finger.clientY);
    return target===surface?under===surface:target.contains(under);
  };
  function start(event){
    cancel();
    if(event.defaultPrevented||event.touches.length!==1)return;
    const target=event.target===surface?surface:event.target.closest?.('button');
    if(!target||!surface.contains(target)||!enabled(target===surface?null:target))return;
    const finger=event.touches[0];
    if(!hit(target,finger))return;
    tap={target,id:finger.identifier,x:finger.clientX,y:finger.clientY,at:event.timeStamp};
  }
  function move(event){
    if(!tap)return;
    const finger=event.touches[0];
    if(event.touches.length!==1||finger.identifier!==tap.id||Math.hypot(finger.clientX-tap.x,finger.clientY-tap.y)>8)cancel();
  }
  function end(event){
    const saved=tap;cancel();
    const finger=event.changedTouches[0];
    if(!saved||!event.cancelable||event.defaultPrevented||event.touches.length||event.changedTouches.length!==1||!finger||finger.identifier!==saved.id)return;
    if(event.timeStamp-saved.at<0||event.timeStamp-saved.at>=400||Math.hypot(finger.clientX-saved.x,finger.clientY-saved.y)>8)return;
    const target=saved.target;
    if(!target.isConnected||!surface.contains(target)||!enabled(target===surface?null:target)||!hit(target,finger))return;
    // React's delegated touchend is passive. This native nonpassive listener
    // must cancel the compatibility mouse/click sequence before the dialog leaves.
    event.preventDefault();
    event.stopPropagation();
    if(target===surface)backdrop();else target.click();
  }
  const events=[['touchstart',start],['touchmove',move],['touchend',end],['touchcancel',cancel]];
  for(const [type,handler] of events)surface.addEventListener(type,handler,{passive:false});
  doc.addEventListener('scroll',cancel,true);
  const changes=['resize','orientationchange','blur','pagehide','keydown'];
  for(const type of changes)win.addEventListener(type,cancel);
  const viewport=win.visualViewport;
  viewport?.addEventListener('resize',cancel);viewport?.addEventListener('scroll',cancel);
  return ()=>{
    cancel();
    for(const [type,handler] of events)surface.removeEventListener(type,handler);
    doc.removeEventListener('scroll',cancel,true);
    for(const type of changes)win.removeEventListener(type,cancel);
    viewport?.removeEventListener('resize',cancel);viewport?.removeEventListener('scroll',cancel);
  };
}
