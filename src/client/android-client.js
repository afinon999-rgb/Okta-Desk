// A launch marker affects only the presentation of device controls. All data uses normal staff authentication.
export function webViewCode(){
  return Number(/(?:^|\s)OktaDesk\/(\d+)(?:\s|$)/.exec(navigator.userAgent)?.[1]||0);
}
let shellCode;
export function trustedTabCode(){
  if(shellCode!==undefined)return shellCode;
  if(!/Android/i.test(navigator.userAgent)||webViewCode())return shellCode=0;
  const key='okta-android-shell';
  const current=new URLSearchParams(window.location.search).getAll('desk_android').at(-1);
  try {
    if(current&&/^[1-9]\d{0,5}$/.test(current))sessionStorage.setItem(key,current);
    shellCode=Number(current||sessionStorage.getItem(key))||0;
  }catch{shellCode=Number(current)||0;}
  return shellCode;
}
export function permissionLink(notifications){
  if(trustedTabCode())return 'intent://permissions/'+(notifications?'notifications':'app')+'#Intent;scheme=oktadesk;package=ru.oktabrew.desk;end';
  if(webViewCode()>=8)return notifications?'/android/notification-settings':'/android/app-settings';
  return '';
}
