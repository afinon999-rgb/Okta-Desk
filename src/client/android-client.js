import {androidChannels} from '../mobile-install.js';

// A launch marker affects only the presentation of device controls. All data uses normal staff authentication.
export function webViewCode(){
  return Number(/(?:^|\s)OktaDesk\/(\d+)(?:\s|$)/.exec(navigator.userAgent)?.[1]||0);
}
let shellCode,shellChannel='legacy';
export function trustedTabCode(){
  if(shellCode!==undefined)return shellCode;
  if(!/Android/i.test(navigator.userAgent)||webViewCode())return shellCode=0;
  const key='okta-android-shell';
  const query=new URLSearchParams(window.location.search);
  const current=query.getAll('desk_android').at(-1);
  const validLaunch=current&&/^[1-9]\d{0,5}$/.test(current);
  if(validLaunch)shellChannel=query.getAll('desk_package').at(-1)==='mobile'?'mobile':'legacy';
  try {
    if(validLaunch){
      sessionStorage.setItem(key,current);
      sessionStorage.setItem('okta-android-channel',shellChannel);
    }else if(!current&&sessionStorage.getItem('okta-android-channel')==='mobile')shellChannel='mobile';
    shellCode=Number(current||sessionStorage.getItem(key))||0;
  }catch{shellCode=Number(current)||0;}
  return shellCode;
}
export function installedAndroidChannel(){
  if(webViewCode())return /(?:^|\s)OktaDeskMobile(?:\s|$)/.test(navigator.userAgent)?'mobile':'legacy';
  return trustedTabCode()?shellChannel:'legacy';
}
export function supportsAndroidPush(){
  return installedAndroidChannel()==='mobile'&&(webViewCode()||trustedTabCode())>=14;
}
export function androidPushLink(code){
  if(!supportsAndroidPush()||!/^[a-f0-9]{64}$/.test(code))return '';
  if(webViewCode())return '/android/connect-notifications#'+code;
  return 'intent://push/connect#Intent;scheme=oktadeskmobile;package='+androidChannels.mobile.id+';S.code='+code+';end';
}
export function permissionLink(notifications){
  if(trustedTabCode()){
    const channel=installedAndroidChannel(),scheme=channel==='mobile'?'oktadeskmobile':'oktadesk';
    return 'intent://permissions/'+(notifications?'notifications':'app')+'#Intent;scheme='+scheme+';package='+androidChannels[channel].id+';end';
  }
  if(webViewCode()>=8)return notifications?'/android/notification-settings':'/android/app-settings';
  return '';
}

// The older metadata endpoint omits packageName. A supplied identity must match Mobile.
export function validMobileInstallerRelease(release){
  return !!release&&(release.file===undefined||release.file==='Okta-Desk-'+release.versionName+'.apk')&&(release.packageName===undefined||release.packageName===androidChannels.mobile.id)&&
    Number.isSafeInteger(release.versionCode)&&release.versionCode>0&&release.versionCode<=2100000000&&
    typeof release.versionName==='string'&&release.versionName.length<=32&&/^\d+\.\d+\.\d+$/.test(release.versionName)&&
    typeof release.sha256==='string'&&/^[a-f0-9]{64}$/.test(release.sha256)&&
    Number.isSafeInteger(release.size)&&release.size>=1&&release.size<=24*1024*1024;
}

// Only reviewed release metadata crosses to the native confirmation. No URL or credential is accepted.
export function mobileInstallerLink(release){
  const installed=webViewCode()||trustedTabCode();
  if(webViewCode()||installedAndroidChannel()!=='mobile'||installed<15||
    !validMobileInstallerRelease(release)||release.versionCode<=installed)return '';
  return 'intent://update/mobile#Intent;scheme=oktadeskmobile;package='+androidChannels.mobile.id+
    ';i.versionCode='+release.versionCode+';S.versionName='+encodeURIComponent(release.versionName)+
    ';S.sha256='+release.sha256+';l.size='+release.size+';end';
}
