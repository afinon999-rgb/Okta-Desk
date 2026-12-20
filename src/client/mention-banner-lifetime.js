// Wall-clock deadline survives suspended timers. Feed updates with the same seq
// do not create a new lifetime; useActivity owns it, not the mounted banner.
export function expireMentionBanner(expire,doc=document,win=window){
  const deadline=Date.now()+3500;
  let done=false,timer;
  function check(){
    win.clearTimeout(timer);
    if(done)return;
    const remaining=deadline-Date.now();
    if(remaining<=0){done=true;expire();}
    else timer=win.setTimeout(check,remaining);
  }
  doc.addEventListener('visibilitychange',check);
  win.addEventListener('pageshow',check);win.addEventListener('focus',check);
  check();
  return()=>{done=true;win.clearTimeout(timer);doc.removeEventListener('visibilitychange',check);win.removeEventListener('pageshow',check);win.removeEventListener('focus',check);};
}
