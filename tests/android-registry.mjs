import current from '../android/release.json' with {type:'json'};
import archive from '../android/archive.json' with {type:'json'};
import {installerHeads} from '../src/mobile-install.js';

// The original native updater can only install APKs from its own package and signer.
const names=installerHeads(current,archive);
const releases=[current,...archive];
export const legacyRelease=releases.find(item=>item.file===names.legacy);
export const mobileReleaseEntry=releases.find(item=>item.file===names.mobile);
