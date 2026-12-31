import {watchPushReceipt} from './section-diagnostics.js';
import {browserDeadline} from './browser-deadline.js';
import React,{useEffect,useRef,useState} from 'react';
import {BellRing} from 'lucide-react';
import {createPortal} from 'react-dom';
import {api,FormError,Dialog} from './ui.jsx';
import {androidPushLink,supportsAndroidPush} from './android-client.js';

const choiceKey=id=>`okta-android-push-choice/${id}`;
function choice(id){try{return localStorage.getItem(choiceKey(id));}catch{return null;}}
function remember(id,value){try{localStorage.setItem(choiceKey(id),value);}catch{}}

const empty={available:null,enabled:false,preview:null,previewKnown:false,link:'',receipt:'',status:'',error:''};
async function browserSubscription(signal){
  try{
  const registration=await browserDeadline(()=>navigator.serviceWorker?.getRegistration(),signal);
  return (await browserDeadline(()=>registration?.pushManager?.getSubscription(),signal))?.toJSON();
  }catch(error){if(signal?.aborted)throw error;return undefined;}
}
const messages={
  waiting:'Проверяем доставку на этот телефон…',
  received:'Android принял тест. Показ текста проверьте на новом сообщении из чата.',
  pending:'Телефон пока не подтвердил показ. Проверьте разрешение и категорию уведомлений Okta-Desk.'
};

export function useAndroidPush(account){
  const supported=supportsAndroidPush(),[state,setState]=useState(empty),[busy,setBusy]=useState(false);
  const session=useRef(null),action=useRef(false),revision=useRef(0);

  useEffect(()=>{
    setState(empty);setBusy(false);action.current=false;
    if(!account||!supported)return;
    const lifetime=new AbortController();session.current=lifetime;
    const current=()=>session.current===lifetime&&!lifetime.signal.aborted;
    const request=(mode,extra={})=>api('push/android',{mode,...extra},lifetime.signal);
    let reading=false,lastRead=0;
    async function read(){
      if(reading||action.current||document.hidden||Date.now()-lastRead<1000)return;
      reading=true;lastRead=Date.now();
      const version=++revision.current;
      try{
        const config=await api('push/config',undefined,lifetime.signal);
        const status=config.android?await request('status',{subscription:await browserSubscription(lifetime.signal)}):empty;
        if(current()&&version===revision.current)setState(previous=>({...previous,...status,available:!!config.android,
          previewKnown:!!config.android,error:'',...(status.enabled&&{link:''})}));
      }catch(error){if(current()&&version===revision.current)setState(previous=>({...previous,error:error.message,previewKnown:false}));}
      finally{reading=false;}
    }
    read();window.addEventListener('online',read);window.addEventListener('focus',read);document.addEventListener('visibilitychange',read);
    return ()=>{lifetime.abort();session.current=null;window.removeEventListener('online',read);window.removeEventListener('focus',read);document.removeEventListener('visibilitychange',read);};
  },[account,supported]);

  useEffect(()=>{
    if(!state.receipt||state.status!=='waiting')return;
    const lifetime=session.current,started=Date.now(),unconfirmed=watchPushReceipt('push/android');
    if(!lifetime)return;
    let timer,active=true,checking=false;
    const update=status=>{if(active&&session.current===lifetime)setState(previous=>({...previous,status}));};
    async function check(){
      if(!active||lifetime.signal.aborted||checking)return;
      checking=true;
      if(!document.hidden){
        try{
          const result=await api('push/android',{mode:'test-status',receipt:state.receipt},lifetime.signal);
          if(result.received){update('received');return;}
        }catch{}
      }
      checking=false;
      if(!active)return;
      if(Date.now()-started>=60000){
        if(session.current===lifetime)unconfirmed();
        update('pending');return;
      }
      timer=setTimeout(check,1250);
    }
    const wake=()=>{clearTimeout(timer);void check();};
    timer=setTimeout(check,800);
    window.addEventListener('focus',wake);document.addEventListener('visibilitychange',wake);
    return ()=>{active=false;clearTimeout(timer);window.removeEventListener('focus',wake);document.removeEventListener('visibilitychange',wake);};
  },[state.receipt,state.status]);

  async function change(mode,extra={}){
    const lifetime=session.current;
    if(!lifetime||action.current)return;
    const current=()=>session.current===lifetime&&!lifetime.signal.aborted;
    revision.current++;action.current=true;setBusy(true);setState(previous=>({...previous,error:'',status:''}));
    try{
      const result=await api('push/android',{mode,...extra,...mode==='pair'&&{subscription:await browserSubscription(lifetime.signal)}},lifetime.signal);
      if(!current())return;
      if(mode==='disable')remember(account,'off');
      if(mode==='pair')setState(previous=>({...previous,link:androidPushLink(result.code)}));
      else if(mode==='test')setState(previous=>({...previous,receipt:result.receipt,status:'waiting'}));
      else setState(previous=>({...previous,...result,...mode==='preview'&&{previewKnown:true},link:''}));
    }catch(error){if(current())setState(previous=>({...previous,error:error.message,...mode==='preview'&&{previewKnown:false},...error.status===410&&{enabled:false}}));}
    finally{if(current()){action.current=false;setBusy(false);}}
  }
  return {...state,busy,change};
}

export function AndroidPushSetting({push}){
  if(!push.available)return null;
  return <section aria-label="Уведомления приложения Android">
    <div className="setting-line"><BellRing size={20}/><div><strong>Уведомления Android</strong>
      <small>{push.enabled?'Подключено на этом телефоне · доставку можно проверить':'Доставка в установленное приложение'}</small></div>
      {push.enabled&&<button type="button" className="switch on" role="switch" aria-label="Уведомления Android" aria-checked="true"
        disabled={push.busy} onClick={()=>push.change('disable')}><i/></button>}</div>
    {!push.enabled&&(push.link?<a className="button secondary" href={push.link}>Подтвердить в Android</a>:
      <button type="button" className="button secondary" disabled={push.busy} onClick={()=>push.change('pair')}>Подключить в приложении</button>)}
    {!push.enabled&&push.link&&<button className="text-button" type="button" disabled={push.busy} onClick={()=>push.change('pair')}>Обновить ссылку подключения</button>}
    {push.enabled&&<><label className="setting-line"><input type="checkbox" checked={Boolean(push.preview)} disabled={push.busy}
      onChange={()=>push.change('preview',{enabled:!push.preview})}/>
      <span>Имя и текст в уведомлениях<small>{push.previewKnown===false||push.preview===null?'Настройка действует на всех устройствах, включая экран блокировки':push.preview?'Показ разрешён на всех устройствах, включая экран блокировки':'Показ выключен на всех устройствах, включая экран блокировки'}</small></span></label>
      <button className="text-button" type="button" disabled={push.busy||push.status==='waiting'} onClick={()=>push.change('test')}>Проверить доставку</button>
      <p className="muted">Баннер и звук зависят от категории Okta-Desk и режима «Не беспокоить».</p>
      {push.status&&<p role="status" className="muted">{messages[push.status]}</p>}</>}
    <FormError message={push.error}/>
  </section>;
}

// A separate choice from Web Push; seeing an invitation never grants permission.
export function AndroidPushOffer({id,push,blocked=false}){
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    setOpen(false);
    if(!id||!push.available||push.enabled||blocked||choice(id))return;
    const timer=setInterval(()=>{
      if(document.hidden||document.querySelector('[role=dialog],.web-update-notice,[data-update-sensitive],.mail-delivery,.backup-code-result,.upload-progress')||document.activeElement?.matches('input,textarea,select,[contenteditable=true]'))return;
      remember(id,'seen');setOpen(true);clearInterval(timer);
    },300);
    return ()=>clearInterval(timer);
  },[id,push.available,push.enabled,blocked]);
  const later=()=>{remember(id,'later');setOpen(false);};
  if(!open||push.enabled||blocked)return null;
  return createPortal(<Dialog title={<><BellRing size={22} aria-hidden="true"/>Включить уведомления?</>} className="android-push-invitation" onClose={later}>
    <p>{push.link?'Проверьте аккаунт и подтвердите подключение в Android.':'Узнавайте о новых сообщениях и упоминаниях, даже когда Okta-Desk свёрнут.'}</p>
    <FormError message={push.error}/>
    <div className="button-row"><button type="button" className="button secondary" onClick={later}>Не сейчас</button>
      {push.link?<a className="button primary" href={push.link}>Подтвердить в Android</a>:<button type="button" className="button primary" disabled={push.busy} onClick={()=>push.change('pair')}>{push.busy?'Подготовка…':push.error?'Повторить':'Включить'}</button>}</div>
  </Dialog>,document.body);
}
