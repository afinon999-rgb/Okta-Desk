import React,{useEffect,useState} from 'react';
import {BellRing} from 'lucide-react';
import {fromHomeScreen,onAppleMobile} from './apple-install.jsx';
import {androidNoticeLink,isDeskAndroid} from './android-notice-setup.jsx';
import {supportsAndroidPush} from './android-client.js';
import {mayOfferPush,offerKey,rememberPushChoice} from './chat-push-offer.js';

// Offer once on the first visit to an approved workspace. Browsers require a tap for the OS prompt.
export function ChatPushOffer({id,push,settings}){
  const directAndroid=supportsAndroidPush(),android=isDeskAndroid(),appleInstall=onAppleMobile()&&!fromHomeScreen();
  const web=push.supported&&push.available===true&&push.permission!=='denied';
  const browserFallback=directAndroid&&push.android?.available===false;
  const eligible=(!directAndroid||browserFallback)&&!push.android?.enabled&&!push.enabled&&(directAndroid||web||android||appleInstall);
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    if(!eligible||!id)return;
    function show(){
      if(document.hidden||!mayOfferPush(id))return;
      rememberPushChoice(id);setOpen(true);
    }
    show();
    document.addEventListener('visibilitychange',show);
    return ()=>document.removeEventListener('visibilitychange',show);
  },[eligible,id]);
  useEffect(()=>{
    function changed(event){if(event.key===offerKey(id)&&event.newValue)setOpen(false);}
    window.addEventListener('storage',changed);
    return ()=>window.removeEventListener('storage',changed);
  },[id]);
  if(!open||!eligible)return null;
  const later=()=>{rememberPushChoice(id);setOpen(false);};
  const choose=()=>{
    later();
    if(web&&!directAndroid)void push.enablePriority();
    settings();
  };
  const link=!directAndroid&&android&&androidNoticeLink();
  return <aside className="chat-push-offer" aria-label="Уведомления о сообщениях и упоминаниях">
    <BellRing size={17} aria-hidden="true"/>
    <span>Включить уведомления о сообщениях, новостях и @упоминаниях?</span>
    {link?<a className="chat-push-allow" href={link} onClick={later}>Настроить в браузере</a>:
      <button type="button" className="chat-push-allow" onClick={choose}>{directAndroid?'Настроить':web?'Включить':appleInstall?'Как включить':'Настроить'}</button>}
    <button type="button" className="chat-push-later" onClick={later}>Не сейчас</button>
  </aside>;
}
