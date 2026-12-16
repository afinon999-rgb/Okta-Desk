let activeRelease=null;
export function releaseTopicGesture(){activeRelease?.();}
// Only the topic gesture owns this capture guard. A fresh input releases it.
export function guardTopicGesture(target){
  releaseTopicGesture();
  const events=['touchend','mousedown','mouseup','click'];
  const fresh=['pointerdown','touchstart','keydown'];
  const release=()=>{
    events.forEach(type=>document.removeEventListener(type,block,true));
    fresh.forEach(type=>document.removeEventListener(type,release,true));
    if(activeRelease===release)activeRelease=null;
  };
  const block=event=>{
    if(event.type==='click'&&event.detail===0)return;
    if(target?.contains(event.target)||event.target.closest?.('.scrim')?.querySelector('.chat-topic-menu')){
      if(event.cancelable)event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  activeRelease=release;
  events.forEach(type=>document.addEventListener(type,block,{capture:true,passive:false}));
  fresh.forEach(type=>document.addEventListener(type,release,true));
  return release;
}
