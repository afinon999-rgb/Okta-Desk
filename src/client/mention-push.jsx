import React,{useCallback,useEffect,useRef,useState} from 'react';
import {BellRing,Volume2} from 'lucide-react';
import {api,FormError,Select} from './ui.jsx';
import {AppleInstallGuide,fromHomeScreen,onAppleMobile} from './apple-install.jsx';
import {AndroidNoticeSetup,isDeskAndroid,DevicePermissionLinks} from './android-notice-setup.jsx';
import {trustedTabCode} from './android-client.js';
import {enableDevice,matchesPushKey,discardSubscription} from './push-subscription.js';
import {rememberPushChoice,rememberPushScope,savedPushScope} from './chat-push-offer.js';

const initial={config:null,scope:'all',permission:'default',enabled:false,stale:false,error:''};
export function useMentionPush(viewer){
  const account=viewer?.home_format?viewer.id+'/'+viewer.active_format:'';
  const member=viewer?.id;
  const installed=!onAppleMobile()||fromHomeScreen();
  const supported=!isDeskAndroid()&&installed&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  const [state,setState]=useState(initial),[busy,setBusy]=useState(false),[test,setTest]=useState('');
  const session=useRef(null),active=useRef(false),read=useRef(0);
  const update=useCallback(change=>setState(previous=>({...previous,...change})),[]);

  const check=useCallback(async()=>{
    const owner=session.current,version=++read.current;
    const current=()=>owner&&owner===session.current&&version===read.current;
    if(!account||!supported||active.current)return;
    try{
      const [config,reg]=await Promise.all([api('push/config'),navigator.serviceWorker.getRegistration()]);
      const sub=await reg?.pushManager?.getSubscription();
      if(!current())return;
      const device=sub?await api('push/device',{mode:'status',detail:true,subscription:sub.toJSON()}):null;
      if(!current())return;
      const permission=Notification.permission,stale=Boolean(sub&&device?.enabled&&config?.enabled&&!matchesPushKey(sub,config.publicKey));
      if(device?.enabled)rememberPushScope(member,device.scope);
      setState({config,permission,stale,scope:device?.scope||savedPushScope(member)||'all',enabled:Boolean(device?.enabled&&permission==='granted'&&!stale),error:''});
    }catch(e){if(current())update({error:e.message});}
  },[account,member,supported,update]);
  useEffect(()=>{
    session.current={};active.current=false;setState(initial);setBusy(false);setTest('');
    if(account&&supported)check();
    return ()=>{session.current=null;};
  },[account,supported,check]);
  useEffect(()=>{
    if(!supported||!account)return;
    const permissionChanged=()=>{if(!document.hidden&&(trustedTabCode()||state.permission!==Notification.permission))check();};
    // No polling while the app is in the background. Re-read when the OS permission changes.
    document.addEventListener('visibilitychange',permissionChanged);window.addEventListener('focus',permissionChanged);
    return ()=>{document.removeEventListener('visibilitychange',permissionChanged);window.removeEventListener('focus',permissionChanged);};
  },[supported,account,state.permission,check]);
  useEffect(()=>{
    if(test!=='accepted')return;
    const timer=setTimeout(()=>setTest(previous=>previous==='accepted'?'unconfirmed':previous),20000);
    return ()=>clearTimeout(timer);
  },[test]);
  useEffect(()=>{
    if(!supported||!account)return;
    const receipt=e=>{if(e.data?.kind==='okta-push-test')setTest(previous=>previous?'received':'');};
    navigator.serviceWorker.addEventListener('message',receipt);
    return ()=>navigator.serviceWorker.removeEventListener('message',receipt);
  },[account,supported]);

  async function act(action,scope){
    if(!account||!supported||active.current)return;
    const owner=session.current,current=()=>owner&&session.current===owner;
    active.current=true;read.current++;setBusy(true);setTest(action==='test'?'sending':'');update({error:''});
    try{
      if(action==='enable'){
        if(!state.config?.enabled)throw Error('Сервис уведомлений пока недоступен.');
        // Request from the tap itself, before awaiting registration or network access (iOS).
        const permission=Notification.permission==='default'?await Notification.requestPermission():Notification.permission;
        if(!current())return;
        update({permission});
        if(permission!=='granted')throw Error('Разрешите уведомления для Okta-Desk в настройках телефона или браузера.');
        await navigator.serviceWorker.register('/sw.js');
        const reg=await navigator.serviceWorker.ready;
        if(!current())return;
        const device=await enableDevice(reg,state.config,scope||state.scope,api,current);
        if(current()&&device){
          const boundScope=device.scope||scope||state.scope;
          if(device.enabled)rememberPushScope(member,boundScope);
          update({enabled:device.enabled,scope:boundScope,stale:false});
        }
      }else{
        const reg=await navigator.serviceWorker.getRegistration(),sub=await reg?.pushManager?.getSubscription();
        if(!current())return;
        if(action==='test'){
          if(!sub||Notification.permission!=='granted'){
            update({enabled:false,permission:Notification.permission});throw Error('Включите уведомления на этом устройстве ещё раз.');
          }
          let result;
          try{result=await api('push/test',{subscription:sub.toJSON()});}
          catch(e){
            if(e.status===410&&current()){
              update({enabled:false,stale:true});
              try{await discardSubscription(reg,sub,current);}catch{}
            }
            throw e;
          }
          if(current()&&result.accepted)setTest(previous=>previous==='received'?previous:'accepted');
        }else{
          if(sub){
            await api('push/device',{mode:'remove',subscription:sub.toJSON()});
            if(!current())return;
            update({enabled:false,stale:false});await sub.unsubscribe();
          }else update({enabled:false,stale:false});
        }
      }
    }catch(e){
      if(!current())return;
      if(action==='test'){
        setTest('');
        if(e.status===410||e.status===409)update({enabled:false});
      }
      update({error:e.name==='NotAllowedError'?'Разрешите уведомления для Okta-Desk в настройках телефона или браузера.':e.message});
    }finally{if(current()){active.current=false;setBusy(false);}}
  }
  return {...state,ownerApplications:Boolean(viewer?.is_owner),supported,available:state.config?.enabled,busy,test,
    toggle:firstScope=>{rememberPushChoice(member,true);return act(state.enabled?'disable':'enable',savedPushScope(member)||firstScope||state.scope);},
    enablePriority:()=>act('enable',savedPushScope(member)||'mentions'),changeScope:scope=>act('enable',scope),sendTest:()=>act('test'),check};
}

export function MentionPushSetting({push,sound,firstScope}){
  const native=isDeskAndroid(),ios=onAppleMobile(),denied=push.permission==='denied';
  const [soundError,setSoundError]=useState(''),[permissionHelp,setPermissionHelp]=useState(false);
  const label=push.ownerApplications?'Сообщения, новости и заявки':'Сообщения и новости';
  const detail=push.enabled?'Подписка подключена на этом устройстве':push.stale?'Подключите это устройство заново':denied?'Запрещены в настройках устройства':'Уведомления при свёрнутом приложении';
  return <div className="push-setting"><div className="setting-line"><BellRing size={20}/><div><strong>{label}</strong><small>{detail}</small></div>
    {push.supported&&!denied&&<button type="button" role="switch" className={'switch'+(push.enabled?' on':'')} aria-label={label} aria-checked={push.enabled}
      disabled={push.busy||(!push.available&&!push.enabled)} onClick={()=>push.toggle(firstScope)}><i/></button>}
    {push.supported&&denied&&!trustedTabCode()&&<button type="button" className="text-button" aria-expanded={permissionHelp} onClick={()=>setPermissionHelp(p=>!p)}>Как разрешить</button>}</div>
    {native&&<AndroidNoticeSetup/>}
    <DevicePermissionLinks/>
    {push.enabled&&<><label className="push-scope">Уведомлять<Select aria-label="Уведомлять" value={push.scope} disabled={push.busy} onChange={e=>push.changeScope(e.target.value)}>
      <option value="all">Обо всех сообщениях</option><option value="mentions">Личные, новости и @упоминания</option></Select></label>
      <button className="text-button" type="button" disabled={push.busy||!push.available} onClick={push.sendTest}>Проверить доставку</button>
      {push.test&&<p role="status" className="muted">{push.test==='received'?'Устройство получило проверочное уведомление.':push.test==='accepted'?'Служба приняла уведомление. Ожидаем подтверждение устройства.':push.test==='unconfirmed'?'Подтверждение ещё не пришло. Проверьте уведомления и фоновую работу браузера в настройках телефона. Откройте Okta-Desk заново и повторите проверку.':'Отправляем проверочное уведомление…'}</p>}
      <p className="muted">Звук в фоне зависит от громкости уведомлений и режима «Не беспокоить» на телефоне.</p></>}
    {push.supported&&denied&&permissionHelp&&!trustedTabCode()&&<p className="muted">{ios?'На iPhone или iPad откройте «Настройки» → «Уведомления» → Okta-Desk и включите «Допуск уведомлений».':'Откройте сведения о сайте рядом с адресной строкой, выберите «Разрешения» → «Уведомления» и разрешите показ. На Android также проверьте уведомления самого браузера.'} Затем вернитесь сюда и нажмите «Проверить настройки».</p>}
    {!push.supported&&!native&&<><p className="muted">{ios?(fromHomeScreen()?'Для уведомлений нужна iOS или iPadOS 16.4 или новее.':'На iOS и iPadOS 16.4 или новее уведомления подключаются из приложения на экране «Домой».'):'Откройте Okta-Desk в браузере с поддержкой Web Push.'}</p>{ios&&!fromHomeScreen()&&<AppleInstallGuide/>}</>}
    {push.supported&&push.available===false&&<p className="muted">Сервис уведомлений временно недоступен.</p>}
    <FormError message={push.error}/>
    {push.supported&&(push.error||denied||push.available===false)&&<button className="text-button" type="button" disabled={push.busy} onClick={push.check}>Проверить настройки</button>}
    {sound&&<div className="setting-line chat-sound-setting"><Volume2 size={19}/><div><strong>Короткий звук</strong><small>В открытом приложении</small></div><button type="button" role="switch" className={'switch'+(sound.enabled?' on':'')} aria-label="Короткий звук в чате" aria-checked={sound.enabled} onClick={sound.toggle}><i/></button></div>}
    {sound?.enabled&&<><button className="text-button" type="button" onClick={async()=>setSoundError(await sound.test()?'':'Разблокируйте звук в настройках браузера и попробуйте ещё раз.')}>Проверить звук чата</button>
      <FormError message={soundError}/></>}
  </div>;
}
