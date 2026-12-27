// A native modal keeps the rest of the document inert, even if its React
// owner is hidden. Release the top layer without unmounting form state.
export function presentSessionDialog(dialog,suspend){
  let focused;
  function sync(){
    if(document.getElementById('root')?.hidden){
      if(dialog.contains(document.activeElement))focused=document.activeElement;
      if(dialog.open){
        if(dialog.close)dialog.close();else dialog.removeAttribute('open');
        suspend?.();
      }
    }else if(dialog.isConnected&&!dialog.open){
      if(dialog.showModal)dialog.showModal();else dialog.setAttribute('open','');
      if(focused?.isConnected)focused.focus({preventScroll:true});
      focused=null;
    }
  }
  document.addEventListener('desk-session-check',sync);
  sync();
  return ()=>{
    document.removeEventListener('desk-session-check',sync);
    if(dialog.open)dialog.close?.();
  };
}
