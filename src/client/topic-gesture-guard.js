let activeRelease=null;
export function releaseTopicGesture(){activeRelease?.();}
// A release can land on the newly opened dialog. A fresh input releases the guard.
export function guardTopicGesture(target,dialogSelector='.chat-topic-menu'){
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
    if(target?.contains(event.target)||event.target.closest?.('.scrim')?.querySelector(dialogSelector)){
      if(event.cancelable)event.preventDefault();
      event.stopImmediatePropagation();
    }
  };
  activeRelease=release;
  events.forEach(type=>document.addEventListener(type,block,{capture:true,passive:false}));
  fresh.forEach(type=>document.addEventListener(type,release,true));
  return release;
}
