import {watchPushReceipt} from './section-diagnostics.js';
import {resetPushContext} from './account-device.js';
import {browserDeadline,refreshNotificationWorker} from './browser-deadline.js';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {BellRing,Volume2} from 'lucide-react';
import {api,FormError} from './ui.jsx';
import {AppleInstallGuide,fromHomeScreen,onAppleMobile} from './apple-install.jsx';
import {isDeskAndroid,DevicePermissionLinks} from './android-notice-setup.jsx';
import {supportsAndroidPush,trustedTabCode} from './android-client.js';
import {enableDevice,matchesPushKey,discardSubscription,notificationWorker} from './push-subscription.js';
import {rememberPushChoice,rememberPushScope} from './chat-push-offer.js';
import {AndroidPushSetting,useAndroidPush} from './android-push.jsx';

const initial={config:null,scope:'mentions',preview:null,previewKnown:false,permission:'default',enabled:false,stale:false,error:'',errorSource:null};
export function useMentionPush(viewer){
  const account=viewer?.home_format?viewer.id+'/'+viewer.active_format:'';
  const member=viewer?.id;
  const installed=!onAppleMobile()||fromHomeScreen();
  const supported=!isDeskAndroid()&&!trustedTabCode()&&installed&&'serviceWorker' in navigator&&'PushManager' in window&&'Notification' in window;
  const [state,setState]=useState(initial),[busy,setBusy]=useState(false),[test,setTest]=useState('');
  const session=useRef(null),active=useRef(false),read=useRef(0),testId=useRef(null),receivedId=useRef(null),testError=useRef(null);
  const update=useCallback(change=>setState(previous=>({...previous,...change})),[]);

  const check=useCallback(async()=>{
    const owner=session.current;
    if(!owner||owner.reading||Date.now()-(owner.lastRead||0)<1000)return;
    const version=++read.current;
    const current=()=>owner&&owner===session.current&&version===read.current;
    if(!account||!supported||active.current)return;
    owner.reading=true;owner.lastRead=Date.now();
    try{
      const [config,reg]=await Promise.all([api('push/config',undefined,owner.signal),browserDeadline(()=>navigator.serviceWorker.getRegistration(),owner.signal)]);
      const sub=await browserDeadline(()=>reg?.pushManager?.getSubscription(),owner.signal);
      if(!current())return;
      if(sub&&current())refreshNotificationWorker(reg,navigator.serviceWorker);
      const device=sub?await api('push/device',{mode:'status',detail:true,subscription:sub.toJSON()},owner.signal):null;
      if(!current())return;
      const permission=Notification.permission,stale=Boolean(sub&&device?.enabled&&config?.enabled&&!matchesPushKey(sub,config.publicKey));
      // Legacy "all" and "mentions" subscriptions both remain valid. Room-level
      // preferences now decide which ordinary messages are audible; @mentions win.
      const enabled=Boolean(device?.enabled&&permission==='granted'&&!stale);
      if(owner.enabled&&!enabled||owner.preview&&!device?.preview)resetPushContext(reg);
      owner.enabled=enabled;owner.preview=Boolean(device?.preview);
      if(device?.enabled)rememberPushScope(member,'mentions');
      setState({config,permission,stale,preview:Boolean(device?.preview),previewKnown:!!device,scope:'mentions',enabled,error:'',errorSource:null});
    }catch(e){if(current())update({error:e.message,errorSource:crypto.randomUUID(),previewKnown:false});}
    finally{owner.reading=false;}
  },[account,member,supported,update]);
  useEffect(()=>{
    const owner=new AbortController();session.current=owner;active.current=false;testId.current=null;receivedId.current=null;testError.current=null;setState(initial);setBusy(false);setTest('');
    if(account&&supported)check();
    return ()=>{owner.abort();session.current=null;};
  },[account,supported,check]);
  useEffect(()=>{
    if(!supported||!account)return;
    const permissionChanged=()=>{if(!document.hidden)check();};
    // No polling while the app is in the background. Re-read when the OS permission changes.
    document.addEventListener('visibilitychange',permissionChanged);window.addEventListener('focus',permissionChanged);window.addEventListener('online',check);
    return ()=>{document.removeEventListener('visibilitychange',permissionChanged);window.removeEventListener('focus',permissionChanged);window.removeEventListener('online',check);};
  },[supported,account,state.permission,state.error,check]);
  useEffect(()=>{
    if(test!=='accepted')return;
    const unconfirmed=watchPushReceipt('push/test'),id=testId.current,owner=session.current;
    const timer=setTimeout(()=>{
      if(id&&id===testId.current&&owner===session.current&&receivedId.current!==id&&!document.hidden)
        unconfirmed();
      setTest(previous=>previous==='accepted'?'unconfirmed':previous);
    },20000);
    return ()=>clearTimeout(timer);
  },[test]);
  useEffect(()=>{
    if(!supported||!account)return;
    const receipt=e=>{
      if(e.data?.kind==='okta-push-test'&&testId.current&&e.data.id===testId.current){
        receivedId.current=e.data.id;setTest('received');
        const failure=testError.current;testError.current=null;
        if(failure?.id===e.data.id)setState(previous=>previous.errorSource===failure.source?{...previous,error:'',errorSource:null}:previous);
      }
    };
    navigator.serviceWorker.addEventListener('message',receipt);
    return ()=>navigator.serviceWorker.removeEventListener('message',receipt);
  },[account,supported]);

  async function act(action){
    if(!account||!supported||active.current)return;
    const owner=session.current,current=()=>owner&&session.current===owner;
    active.current=true;read.current++;setBusy(true);testId.current=null;receivedId.current=null;testError.current=null;
    setTest(action==='test'?'sending':'');update({error:''});
    try{
      if(action==='enable'){
        if(!state.config?.enabled)throw Error('Сервис уведомлений пока недоступен.');
        // Request from the tap itself, before awaiting registration or network access (iOS).
        const permission=Notification.permission==='default'?await browserDeadline(()=>Notification.requestPermission(),owner.signal,20000):Notification.permission;
        if(!current())return;
        update({permission});
        if(permission!=='granted')throw Error('Разрешите уведомления для Okta-Desk в настройках телефона или браузера.');
        const reg=await notificationWorker(navigator.serviceWorker,owner.signal);
        if(!current())return;
        const device=await enableDevice(reg,state.config,'mentions',(path,body)=>api(path,body,owner.signal),current);
        if(current()&&device){
          owner.enabled=device.enabled;owner.preview=Boolean(device.preview);
          if(device.enabled)rememberPushScope(member,'mentions');
          update({enabled:device.enabled,preview:Boolean(device.preview),previewKnown:true,scope:'mentions',stale:false});
        }
      }else{
        const reg=await browserDeadline(()=>navigator.serviceWorker.getRegistration(),owner.signal),sub=await browserDeadline(()=>reg?.pushManager?.getSubscription(),owner.signal);
        if(!current())return;
        if(action==='preview'){
          if(!sub)throw Error('Сначала включите уведомления на этом устройстве.');
          if(state.preview)resetPushContext(reg);
          const updated=await api('push/device',{mode:'preview',enabled:!state.preview,detail:true,subscription:sub.toJSON()},owner.signal);
          if(current()){
            owner.preview=Boolean(updated.preview);
            if(!updated.preview)resetPushContext(reg);
            update({preview:Boolean(updated.preview),previewKnown:true});
          }
        }else if(action==='test'){
          if(!sub||Notification.permission!=='granted'){
            update({enabled:false,permission:Notification.permission});throw Error('Включите уведомления на этом устройстве ещё раз.');
          }
          let result;
          try{
            const id=crypto.randomUUID();
            testId.current=id;
            result=await api('push/test',{id,subscription:sub.toJSON()},owner.signal);
          }
          catch(e){
            if(e.status===410&&current()&&receivedId.current!==testId.current){
              update({enabled:false,stale:true});
              try{await discardSubscription(reg,sub,current);}catch{}
            }
            throw e;
          }
          if(current()&&result.accepted)setTest(previous=>previous==='received'?previous:'accepted');
        }else{
          resetPushContext(reg);
          if(sub){
            await api('push/device',{mode:'remove',subscription:sub.toJSON()},owner.signal);
            if(!current())return;
            owner.enabled=false;owner.preview=false;resetPushContext(reg);update({enabled:false,stale:false});await browserDeadline(()=>sub.unsubscribe(),owner.signal);
          }else update({enabled:false,stale:false});
        }
      }
    }catch(e){
      if(!current())return;
      if(action==='test'){
        if(receivedId.current&&receivedId.current===testId.current){setTest('received');return;}
        setTest('unconfirmed');
        if(e.status===410||e.status===409)update({enabled:false});
      }
      const message=e.name==='NotAllowedError'?'Разрешите уведомления для Okta-Desk в настройках телефона или браузера.':e.message;
      const errorSource=crypto.randomUUID();
      if(action==='test'&&testId.current)testError.current={id:testId.current,source:errorSource};
      update({...action==='preview'&&{previewKnown:false},error:message,errorSource});
    }finally{if(current()){active.current=false;setBusy(false);}}
  }
  return {...state,account,ownerApplications:Boolean(viewer?.is_owner),taskNotifications:viewer?.active_format==='brew',supported,available:state.config?.enabled,busy,test,
    toggle:()=>{rememberPushChoice(member,true);return act(state.enabled?'disable':'enable');},
    togglePreview:()=>act('preview'),enablePriority:()=>act('enable'),sendTest:()=>act('test'),check};
}

export function MentionPushSetting({push,sound}){
  return push.android?<MentionPushControls push={push} sound={sound}/>:<LegacyMentionPushSetting push={push} sound={sound}/>;
}
function LegacyMentionPushSetting({push,sound}){
  const android=useAndroidPush(push.account);
  return <MentionPushControls push={{...push,android}} sound={sound}/>;
}
function MentionPushControls({push,sound}){
  const native=isDeskAndroid(),trusted=Boolean(trustedTabCode()),ios=onAppleMobile(),denied=push.permission==='denied';
  const android=push.android;
  const [soundError,setSoundError]=useState(''),[permissionHelp,setPermissionHelp]=useState(false);
  const label=push.ownerApplications?'Сообщения, новости и заявки':'Сообщения и новости';
  const detail=push.enabled?'Подписка подключена на этом устройстве':push.stale?'Подключите это устройство заново':denied?'Запрещены в настройках устройства':'Уведомления при свёрнутом приложении';
  const receipt='Браузер обработал тест. Показ текста проверьте на новом сообщении из чата.';
  if(native||trustedTabCode())return <div className="push-setting">
    {supportsAndroidPush()?<><AndroidPushSetting push={android}/>{android.available===null&&!android.error&&<p role="status">Проверяем настройки Android…</p>}{android.available===false&&<p>Уведомления Android временно недоступны. Повторите позже.</p>}</>:<p>Для уведомлений обновите приложение Okta-Desk.</p>}
    {!android.available&&<FormError message={android.error}/>}
    {(android.error||android.available===false)&&<button type="button" className="text-button" onClick={()=>window.dispatchEvent(new Event('focus'))}>Проверить настройки</button>}
    <DevicePermissionLinks/>

    {sound&&<div className="setting-line chat-sound-setting"><Volume2 size={19}/><div><strong>Короткий звук</strong><small>В открытом приложении</small></div><button type="button" role="switch" className={'switch'+(sound.enabled?' on':'')} aria-label="Короткий звук в чате" aria-checked={sound.enabled} onClick={sound.toggle}><i/></button></div>}
    {sound?.enabled&&<><button className="text-button" type="button" onClick={async()=>setSoundError(await sound.test()?'':'Разблокируйте звук в настройках браузера и попробуйте ещё раз.')}>Проверить звук чата</button><FormError message={soundError}/></>}
  </div>;
  return <div className="push-setting">
    <div className="setting-line"><BellRing size={20}/><div><strong>{label}</strong><small>{detail}</small></div>
    {push.supported&&!denied&&<button type="button" role="switch" className={'switch'+(push.enabled?' on':'')} aria-label={label} aria-checked={push.enabled}
      disabled={push.busy||(!push.available&&!push.enabled)} onClick={push.toggle}><i/></button>}
    {push.supported&&denied&&<button type="button" className="text-button" aria-expanded={permissionHelp} onClick={()=>setPermissionHelp(p=>!p)}>Как разрешить</button>}</div>
    {push.enabled&&<><details className="push-help"><summary>Подробнее об уведомлениях</summary><p className="muted">{push.taskNotifications?'Уведомления приходят о сообщениях в доступных чатах, новостях и назначенных вам задачах.':'Уведомления приходят о сообщениях в доступных чатах.'} Режим «Без звука» настраивается в каждом чате. Упоминания приходят и в приглушённых чатах.</p><p className="muted">При дублировании выключите Web Push в этом браузере. Уведомления других устройств сохранятся. Звук в фоне зависит от настроек устройства.</p></details>
      <label className="setting-line"><input type="checkbox" checked={Boolean(push.preview)} disabled={push.busy} onChange={push.togglePreview}/>
        <span>Имя и текст в уведомлениях<small>{push.previewKnown===false||push.preview===null?'Настройка действует на всех устройствах, включая экран блокировки':push.preview?'Показ разрешён на всех устройствах, включая экран блокировки':'Показ выключен на всех устройствах, включая экран блокировки'}</small></span></label>
      <button className="text-button" type="button" disabled={push.busy||!push.available} onClick={push.sendTest}>Проверить доставку</button>
      {push.test&&<p role="status" className="muted">{push.test==='received'?receipt:push.test==='accepted'?'Служба приняла уведомление. Ждём ответа от устройства.':push.test==='unconfirmed'?'Устройство пока не подтвердило доставку. Проверьте разрешение на уведомления и фоновую работу приложения или браузера, через который вы их подключили.':'Отправляем проверочное уведомление…'}</p>}
      </>}
    {push.supported&&denied&&permissionHelp&&<p className="muted">{ios?'На iPhone или iPad откройте «Настройки» → «Уведомления» → Okta-Desk и включите «Допуск уведомлений».':trusted?'Откройте «Уведомления в Android» и разрешите их для Okta-Desk. Если запрет сохраняется, проверьте разрешение для сайта desk.oktabrew.ru в браузере, который открывает приложение.':'Откройте сведения о сайте рядом с адресной строкой, выберите «Разрешения» → «Уведомления» и разрешите показ. На Android также проверьте уведомления самого браузера.'} Затем вернитесь сюда и нажмите «Проверить настройки».</p>}
    {!push.supported&&!native&&<><p className="muted">{ios?(fromHomeScreen()?'Для уведомлений нужна iOS или iPadOS 16.4 или новее.':'На iOS и iPadOS 16.4 или новее уведомления подключаются из приложения на экране «Домой».'):'Откройте Okta-Desk в браузере с поддержкой Web Push.'}</p>{ios&&!fromHomeScreen()&&<AppleInstallGuide/>}</>}
    {push.supported&&push.available===false&&<p className="muted">Сервис уведомлений временно недоступен.</p>}
    <FormError message={push.error}/>
    {push.supported&&(push.error||denied||push.available===false)&&<button className="text-button" type="button" disabled={push.busy} onClick={push.check}>Проверить настройки</button>}
    {sound&&<div className="setting-line chat-sound-setting"><Volume2 size={19}/><div><strong>Короткий звук</strong><small>В открытом приложении</small></div><button type="button" role="switch" className={'switch'+(sound.enabled?' on':'')} aria-label="Короткий звук в чате" aria-checked={sound.enabled} onClick={sound.toggle}><i/></button></div>}
    {sound?.enabled&&<><button className="text-button" type="button" onClick={async()=>setSoundError(await sound.test()?'':'Разблокируйте звук в настройках браузера и попробуйте ещё раз.')}>Проверить звук чата</button>
      <FormError message={soundError}/></>}
  </div>;
}
