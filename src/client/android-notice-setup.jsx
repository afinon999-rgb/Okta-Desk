import React,{useState} from 'react';
import {ExternalLink} from 'lucide-react';
import {androidNoticePath} from './email-session.js';

import {webViewCode,permissionLink} from './android-client.js';

export function isDeskAndroid(){return webViewCode()>0;}
export function androidNoticeLink(){return webViewCode()>=7?androidNoticePath:null;}

export function AndroidNoticeSetup(){
  const version=webViewCode(),[copied,setCopied]=useState(false);
  if(!version)return null;
  const address=window.location.origin+androidNoticePath;
  return <div className="android-notice-setup">
    <p>{version>=8?'На этом телефоне Okta-Desk открылся во встроенном режиме. Для фоновых уведомлений включите их в браузере этого телефона.':'В этой версии APK уведомления приходят через браузер. Обновите Okta-Desk, чтобы управлять ими из настроек Android.'}</p>
    {version>=7?<a className="button secondary" href={androidNoticePath}><ExternalLink size={16} aria-hidden="true"/>Настроить в браузере</a>
      :<><label>Откройте адрес в браузере<input type="text" readOnly value={address} onFocus={e=>e.target.select()}/></label>
        {navigator.clipboard?.writeText&&<button type="button" className="text-button" onClick={async()=>{
          try{await navigator.clipboard.writeText(address);setCopied(true);}catch{setCopied(false);}
        }}>{copied?'Адрес скопирован':'Скопировать адрес'}</button>}</>}
  </div>;
}

export function DevicePermissionLinks(){
  const notifications=permissionLink(true);
  if(!notifications)return null;
  return <div className="device-permission-links">
    <a className="button secondary" href={notifications}>Уведомления в Android</a>
    <a className="text-button" href={permissionLink(false)}>Все разрешения приложения</a>
    <small className="muted">Для фото и файлов откроется системное окно выбора.</small>
  </div>;
}
