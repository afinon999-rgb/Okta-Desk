import React,{useEffect,useRef,useState} from 'react';
import {BellRing} from 'lucide-react';
import {api,FormError} from './ui.jsx';
import {androidPushLink,supportsAndroidPush} from './android-client.js';

const empty={available:false,enabled:false,preview:false,link:'',receipt:'',status:'',error:''};
async function browserSubscription(){
  const registration=await navigator.serviceWorker?.getRegistration().catch(()=>null);
  return (await registration?.pushManager?.getSubscription().catch(()=>null))?.toJSON();
}
const messages={
  waiting:'Проверяем доставку на этот телефон…',
  received:'Android принял проверочное уведомление. Проверьте баннер или шторку.',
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
    async function read(){
      if(action.current||document.hidden)return;
      const version=++revision.current;
      try{
        const config=await api('push/config',undefined,lifetime.signal);
        const status=config.android?await request('status',{subscription:await browserSubscription()}):empty;
        if(current()&&version===revision.current)setState(previous=>({...previous,available:!!config.android,...status,
          error:'',...(status.enabled&&{link:''})}));
      }catch(error){if(current()&&version===revision.current)setState(previous=>({...previous,error:error.message}));}
    }
    read();window.addEventListener('focus',read);document.addEventListener('visibilitychange',read);
    return ()=>{lifetime.abort();session.current=null;window.removeEventListener('focus',read);document.removeEventListener('visibilitychange',read);};
  },[account,supported]);

  useEffect(()=>{
    if(!state.receipt||state.status!=='waiting')return;
    const lifetime=session.current,started=Date.now();
    if(!lifetime)return;
    let timer,active=true;
    const update=status=>{if(active&&session.current===lifetime)setState(previous=>({...previous,status}));};
    async function check(){
      if(!active||lifetime.signal.aborted)return;
      if(!document.hidden){
        try{
          const result=await api('push/android',{mode:'test-status',receipt:state.receipt},lifetime.signal);
          if(result.received){update('received');return;}
        }catch{}
      }
      if(!active)return;
      if(Date.now()-started>=25000){update('pending');return;}
      timer=setTimeout(check,1250);
    }
    timer=setTimeout(check,800);
    return ()=>{active=false;clearTimeout(timer);};
  },[state.receipt,state.status]);

  async function change(mode,extra={}){
    const lifetime=session.current;
    if(!lifetime||action.current)return;
    const current=()=>session.current===lifetime&&!lifetime.signal.aborted;
    revision.current++;action.current=true;setBusy(true);setState(previous=>({...previous,error:'',status:''}));
    try{
      const result=await api('push/android',{mode,...extra,...mode==='pair'&&{subscription:await browserSubscription()}},lifetime.signal);
      if(!current())return;
      if(mode==='pair')setState(previous=>({...previous,link:androidPushLink(result.code)}));
      else if(mode==='test')setState(previous=>({...previous,receipt:result.receipt,status:'waiting'}));
      else setState(previous=>({...previous,...result,link:''}));
    }catch(error){if(current())setState(previous=>({...previous,error:error.message,...error.status===410&&{enabled:false}}));}
    finally{if(current()){action.current=false;setBusy(false);}}
  }
  return {...state,busy,change};
}

export function AndroidPushSetting({push}){
  if(!push.available)return null;
  return <section aria-label="Уведомления приложения Android">
    <div className="setting-line"><BellRing size={20}/><div><strong>Уведомления Android</strong>
      <small>{push.enabled?'Okta-Desk получает уведомления на этом телефоне':'Доставка в установленное приложение'}</small></div>
      {push.enabled&&<button type="button" className="switch on" role="switch" aria-label="Уведомления Android" aria-checked="true"
        disabled={push.busy} onClick={()=>push.change('disable')}><i/></button>}</div>
    {!push.enabled&&(push.link?<a className="button secondary" href={push.link}>Подтвердить в Android</a>:
      <button type="button" className="button secondary" disabled={push.busy} onClick={()=>push.change('pair')}>Подключить в приложении</button>)}
    {!push.enabled&&push.link&&<button className="text-button" type="button" disabled={push.busy} onClick={()=>push.change('pair')}>Обновить ссылку подключения</button>}
    {push.enabled&&<><label className="setting-line"><input type="checkbox" checked={push.preview} disabled={push.busy}
      onChange={()=>push.change('preview',{enabled:!push.preview})}/>
      <span>Имя и текст в уведомлениях<small>На всех ваших устройствах, в том числе на экране блокировки</small></span></label>
      <button className="text-button" type="button" disabled={push.busy||push.status==='waiting'} onClick={()=>push.change('test')}>Проверить доставку</button>
      <p className="muted">Баннер и звук зависят от категории Okta-Desk и режима «Не беспокоить».</p>
      {push.status&&<p role="status" className="muted">{messages[push.status]}</p>}</>}
    <FormError message={push.error}/>
  </section>;
}
