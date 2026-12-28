import {initializeLaunchNavigation} from './launch-navigation.js';
import {loadShellStyle,watchEntryFailure,watchStartupRecovery} from './startup-recovery.js';

if(!document.documentElement.dataset.startupReady){
  watchEntryFailure();
  watchStartupRecovery();
  loadShellStyle().then(ready=>{
    if(ready&&!document.documentElement.dataset.startupReady)initializeLaunchNavigation();
  });
}
