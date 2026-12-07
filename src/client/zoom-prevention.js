// Keep ordinary one-finger scrolling and the app's horizontal swipe handlers native.
// Only multi-touch browser zoom and WebKit gesture events are cancelled.
export function watchZoomPrevention(doc=document){
  const listeners=new AbortController(),options={capture:true,passive:false,signal:listeners.signal};
  function touches(event){
    if(event.touches?.length>1&&event.cancelable)event.preventDefault();
  }
  function gesture(event){
    if(event.cancelable)event.preventDefault();
  }
  doc.addEventListener('touchstart',touches,options);
  doc.addEventListener('touchmove',touches,options);
  for(const type of ['gesturestart','gesturechange','gestureend'])doc.addEventListener(type,gesture,options);
  return ()=>listeners.abort();
}
