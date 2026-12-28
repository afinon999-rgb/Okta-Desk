import {initializeLaunchNavigation} from './launch-navigation.js';
import {loadShellStyle,watchEntryFailure,watchStartupRecovery} from './startup-recovery.js';

watchEntryFailure();
watchStartupRecovery();
loadShellStyle().then(ready=>{if(ready)initializeLaunchNavigation();});
