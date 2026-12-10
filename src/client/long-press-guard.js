const editableSelector='input,textarea,[contenteditable]:not([contenteditable="false"])';

// Android exposes its search/selection UI through these cancellable events. Keep
// the events propagating so the app's own message and topic long-press menus run.
export function watchLongPressGuard(doc=document,win=window){
  function block(event){
    if(!win.matchMedia('(pointer:coarse)').matches)return;
    if(event.target?.closest?.(editableSelector))return;
    if(event.cancelable)event.preventDefault();
  }
  for(const type of ['contextmenu','selectstart'])doc.addEventListener(type,block,{capture:true,passive:false});
  return ()=>{for(const type of ['contextmenu','selectstart'])doc.removeEventListener(type,block,true);};
}
