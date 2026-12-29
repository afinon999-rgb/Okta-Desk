import {initializeLaunchNavigation} from './launch-navigation.js';
import {loadShellStyle,watchEntryFailure,watchStartupRecovery} from './startup-recovery.js';

if(!document.documentElement.dataset.startupReady){
  watchEntryFailure();
  watchStartupRecovery();
  // Fetch only dependencies of the current immutable entry. WebKit must
  // discover them normally so a failed import stays recoverable on reload.
  try{
    if(navigator.userAgentData?.brands?.some(b=>b.brand==='Chromium')&&!navigator.connection?.saveData){
      const files=JSON.parse(document.getElementById('desk-shell-imports').textContent);
      for(const path of files){
        if(!/^\/assets\/chunk-[A-Z0-9]{8}\.js$/.test(path))continue;
        const link=document.createElement('link');
        if(!link.relList?.supports?.('modulepreload'))break;
        link.rel='modulepreload';link.href=path;
        link.onload=link.onerror=()=>link.remove();
        document.head.append(link);
      }
    }
  }catch{/* The entry still loads all imports on its own. */}
  loadShellStyle().then(ready=>{
    if(ready&&!document.documentElement.dataset.startupReady)initializeLaunchNavigation();
  });
}
