// A same-URL entry lets mobile Back dismiss this viewer without leaving the journal.
export function writeoffPhotoHistory(close,win=window){
  const marker=crypto.randomUUID(),url=win.location.href;
  win.history.pushState({...win.history.state,writeoffPhoto:marker},'',url);
  let active=true;
  const pop=()=>{if(!active)return;active=false;close();};
  win.addEventListener('popstate',pop);
  return ()=>{
    active=false;win.removeEventListener('popstate',pop);
    // Never consume an entry belonging to a later route or another dialog.
    if(win.location.href===url&&win.history.state?.writeoffPhoto===marker)win.history.back();
  };
}
