import {useEffect} from 'react';
import {hasUnsentMobileDraft} from './drafts.js';
import {hasExpenseDraft} from './expense-drafts.js';
import {webRequestPending} from './api.js';
import {isMobileWebView,mobileSaveState} from './mobile-settings.js';
import {observeSilentWebUpdates,updateGuard} from './web-update.js';

const reloadPage=()=>window.location.reload();
export function UpdateNotice({reload=reloadPage}){
  useEffect(()=>{
    const guard=updateGuard(document,{quiet:true});
    let nextRetry=0;
    function safeToReload(){
      if(document.getElementById('root')?.hidden||guard.activeRecently()||guard.editing()||
        hasUnsentMobileDraft()||hasExpenseDraft()||webRequestPending())return false;
      // Only Mobile initializes this store. Legacy WebViews use localStorage.
      if(!isMobileWebView(window))return true;
      const status=mobileSaveState(window);
      if(status==='error'&&Date.now()>=nextRetry){
        nextRetry=Date.now()+90000;
        mobileSaveState(window,true);
      }
      return status==='ready';
    }
    const tracker=observeSilentWebUpdates(window,{reload,safeToReload});
    return ()=>{tracker.stop();guard.stop();};
  },[reload]);
  return null;
}
