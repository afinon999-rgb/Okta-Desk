import React,{useState} from 'react';
import {ExternalLink} from 'lucide-react';
import {androidNoticePath} from './email-session.js';

import {webViewCode,permissionLink} from './android-client.js';

export function isDeskAndroid(){return webViewCode()>0;}
export function androidNoticeLink(){return webViewCode()>=7?androidNoticePath:null;}

export function AndroidNoticeSetup({nativeAvailable=false}){
  const version=webViewCode(),[copied,setCopied]=useState(false);
  if(!version)return null;
  const address=window.location.origin+androidNoticePath;
  return <div className="android-notice-setup">
    <p>{nativeAvailable?'Если не удалось подключить уведомления в приложении, откройте настройки в браузере на этом телефоне. Войдите в тот же рабочий аккаунт и включите уведомления.':'В этом режиме фоновые уведомления приходят от браузера. Откройте настройки уведомлений на этом телефоне, войдите в тот же рабочий аккаунт и включите уведомления.'}</p>
    {version>=7?<a className="button secondary" href={androidNoticePath}><ExternalLink size={16} aria-hidden="true"/>Открыть настройки уведомлений в браузере</a>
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
    <a className="button secondary" href={notifications}><ExternalLink size={21} aria-hidden="true"/>Уведомления в Android</a>
    <a className="text-button" href={permissionLink(false)}><ExternalLink size={21} aria-hidden="true"/>Все разрешения приложения</a>
  </div>;
}
