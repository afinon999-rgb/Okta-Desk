import {initializeLaunchNavigation} from './launch-navigation.js';
import {loadShellStyle,watchStartupRecovery} from './startup-recovery.js';

watchStartupRecovery();
loadShellStyle().then(ready=>{if(ready)initializeLaunchNavigation();});
