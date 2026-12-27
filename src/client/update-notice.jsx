import {useEffect} from 'react';
import {webViewCode} from './android-client.js';
import {hasUnsentMobileDraft} from './drafts.js';
import {hasExpenseDraft} from './expense-drafts.js';
import {webRequestPending} from './api.js';
import {mobileSaveState} from './mobile-settings.js';
import {observeSilentWebUpdates,updateGuard} from './web-update.js';

const reloadPage=()=>window.location.reload();
export function UpdateNotice({reload=reloadPage}){
  useEffect(()=>{
    const guard=updateGuard(document,{quiet:true});
    const tracker=observeSilentWebUpdates(window,{reload,safeToReload:()=>
      !document.getElementById('root')?.hidden&&!guard.activeRecently()&&!guard.editing()&&
      !hasUnsentMobileDraft()&&!hasExpenseDraft()&&!webRequestPending()&&(!webViewCode()||mobileSaveState(window)==='ready')});
    return ()=>{tracker.stop();guard.stop();};
  },[reload]);
  return null;
}
