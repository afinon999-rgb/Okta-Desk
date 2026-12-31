import {apiWithTimeout} from './api.js';
import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {AtSign,X,MessagesSquare} from 'lucide-react';
import {MetaTime,IconButton} from './ui.jsx';
import {offerLocalFile} from './device-files.js';
import {chatUnreadDetails} from './chat-unread.js';
import {chatRegions} from '../collections.js';
import {announcementRoom} from '../broadcast.js';
import {watchNetworkChange,pollWhileVisible,refreshRequests,shareSnapshot} from './refresh.js';
import {activityNotice} from './activity-notice.js';
import {expireMentionBanner} from './mention-banner-lifetime.js';
import {createChatNotificationSync} from './notification-sync.js';

const empty={items:[],total:0,cursor:null,unread_letters:0};
export function useActivity(viewer,ring){
  const account=viewer?.home_format?viewer.id+'/'+viewer.active_format:'';
  const [state,setState]=useState(null),[banner,setBanner]=useState(null),[error,setError]=useState('');
  const [requests]=useState(refreshRequests),highest=useRef(0),started=useRef(0),firstVisibleRead=useRef(true),noticeEvents=useRef({seen:new Map(),suppressed:new Map()});
  const last=useRef(null),latest=useRef(viewer);latest.current=viewer;
  const notificationSync=useMemo(()=>createChatNotificationSync(viewer,{isCurrent:()=>{
    const current=latest.current;
    return Boolean(current?.staff_access&&current.id+'/'+current.active_format===account);
  }}),[account,viewer?.staff_access]);
  useEffect(()=>()=>notificationSync.cancel(),[notificationSync]);
  const refresh=useCallback(({join=false,queue=false}={})=>requests.run(async (current,signal)=>{
    if(!account)return;
    try{
      const passive=join&&!queue;
      const previous=last.current?.account===account?last.current.snapshot:null;
      const snapshot=await apiWithTimeout('activity?chat=all',undefined,12000,{previous,signal,retry:false,passive,onResponse:requests.response,onProgress:requests.progress,canReplace:requests.canReplace}).result;
      if(!current())return;
      const feed=snapshot.value;
      last.current=snapshot.etag&&!feed.device_requests?.length?{account,snapshot}:null;
      if(snapshot!==previous)setState(current=>shareSnapshot(current,{...feed,account}));
      setError('');
      void notificationSync.sync(passive);
      if(!document.hidden){
        const {through,item}=activityNotice(feed,highest.current,firstVisibleRead.current,started.current,noticeEvents.current);
        highest.current=through;
        try{localStorage.setItem('okta-chat-alert/'+account,String(through));}catch{}
        if(item){if(item.notice_at&&item.seq<=through)ring(item.notice_at,'mention');else ring(item.seq);setBanner({...item,account});}
        else setBanner(old=>old&&feed.items.some(m=>m.seq===old.seq)?old:null);
      }
      noticeEvents.current.startup?.clear();firstVisibleRead.current=false;
    }catch(e){
      if(!current())return;
      // A proxy can strip a validator. Let the next normal poll fetch the body.
      if(e.status===304)last.current=null;
      requests.failed(e);setError(e.message);
    }
  },join,queue),[account,notificationSync,ring,requests]);
  useEffect(()=>{
    last.current=null;setBanner(null);setState(null);setError('');highest.current=0;started.current=Date.now();firstVisibleRead.current=true;noticeEvents.current={seen:new Map(),suppressed:new Map()};
    if(!account)return;
    try{const stored=Number(localStorage.getItem('okta-chat-alert/'+account));highest.current=Number.isSafeInteger(stored)&&stored>0?stored:0;}catch{}
    const wake=()=>{if(!document.hidden)refresh({join:true});};
    const reconnect=()=>{if(!document.hidden)requests.reconnect(wake);};
    const stopNetwork=navigator.connection&&watchNetworkChange(navigator.connection,reconnect);
    const hide=()=>{noticeEvents.current.startup?.clear();notificationSync.cancel();requests.invalidate();};
    const visible=()=>{if(!document.hidden)started.current=Date.now();};
    document.addEventListener('visibilitychange',visible);
    const stop=pollWhileVisible(6000,()=>requests.poll(wake),hide);window.addEventListener('online',reconnect);window.addEventListener('focus',wake);
    const onPush=e=>{
      if(e.data?.kind==='okta-chat'&&(e.data.systemSound===true||document.hidden)&&Number.isSafeInteger(e.data.seq)){
        const muted=noticeEvents.current.suppressed;muted.set(e.data.seq,Date.now());
        if(muted.size>200)muted.delete(muted.keys().next().value);
      }
      // A foreground push can arrive while the first feed is loading. Keep the
      // last few sequence numbers only. A matching recent unread row must still come from the API.
      if(firstVisibleRead.current&&!document.hidden&&e.data?.kind==='okta-chat'&&e.data.systemSound!==true&&Number.isSafeInteger(e.data.seq)){
        const startup=noticeEvents.current.startup??=new Set();
        startup.add(e.data.seq);
        if(startup.size>30)startup.delete(startup.values().next().value);
      }
      if(e.data?.kind==='okta-poker-invite'){if(!document.hidden)ring(Date.now(),'poker');return;}
      if(['okta-chat','okta-mention','okta-personal-note'].includes(e.data?.kind)&&!document.hidden)refresh({queue:true});
    };
    navigator.serviceWorker?.addEventListener('message',onPush);
    return ()=>{document.removeEventListener('visibilitychange',visible);navigator.serviceWorker?.removeEventListener('message',onPush);requests.invalidate();stop();stopNetwork?.();window.removeEventListener('online',reconnect);window.removeEventListener('focus',wake);};
  },[account,refresh]);
  useEffect(()=>{
    if(!banner)return;
    const {seq,account:scope}=banner;
    return expireMentionBanner(()=>setBanner(old=>old?.seq===seq&&old.account===scope?null:old));
  },[banner?.seq,banner?.account]);
  const transfers=useRef(new Map()),offers=state?.account===account?state.device_requests:null;
  useEffect(()=>()=>{for(const request of transfers.current.values())request.abort();transfers.current.clear();},[account]);
  useEffect(()=>{
    for(const offer of offers||[]){
      if(transfers.current.has(offer.id))continue;
      const request=new AbortController();
      transfers.current.set(offer.id,request);
      offerLocalFile(viewer.id,offer,request.signal).catch(()=>{}).finally(()=>{
        if(transfers.current.get(offer.id)===request)transfers.current.delete(offer.id);
      });
    }
  },[account,viewer?.id,offers]);
  return {feed:state?.account===account?state:empty,banner:banner?.account===account?banner:null,hide:()=>setBanner(null),refresh,error};
}
function contextFor(item){
  if(item.topic_id===announcementRoom&&item.lead_broadcast!==0)return 'Новости';
  return item.view==='direct'?'Личная переписка':item.view==='lead'?'Руководство':(chatRegions[item.region]||'Оба региона')+' · '+item.topic;
}
export function MentionBanner({item,open,hide,children}){
  const Icon=item.kind==='message'?MessagesSquare:AtSign;
  return <aside className="mention-banner"  aria-live="polite"><Icon size={21}/><button className="mention-banner-open" onClick={()=>open(item)}>
    <strong>{item.author}{item.kind==='mention'?' упоминает вас':''}</strong><small>{contextFor(item)}</small></button>
    <IconButton icon={X} label="Скрыть уведомление чата" onClick={hide}/>{children}</aside>;
}
export function activityBreakdown(feed){
  const count=value=>Number.isSafeInteger(value)&&value>=0;
  if(!count(feed.chat_unread)||!count(feed.news_unread)||feed.chat_unread+feed.news_unread!==feed.total)return null;
  const {domodedovo,kmv,shared}=feed.chat_regions||{};
  const regions=[domodedovo,kmv,shared].every(count)&&domodedovo+kmv+shared===feed.chat_unread?
    'Домодедово '+domodedovo+' · КМВ '+kmv+' · Без региона '+shared:'';
  return {categories:'Сообщения · '+feed.chat_unread+' / Новости · '+feed.news_unread,regions};
}
export function MentionInbox({activity,open,chat,unread}){
  const counts=chat?.rooms&&chatUnreadDetails(chat);
  const {feed,error,refresh}=activity,breakdown=activityBreakdown(feed);
  const [extra,setExtra]=useState([]),[cursor,setCursor]=useState(undefined),[busy,setBusy]=useState(false),[loadError,setLoadError]=useState('');
  const next=cursor===undefined?feed.cursor:cursor;
  const items=[...new Map([...feed.items,...extra].map(m=>[m.seq,m])).values()];
  async function more(){
    if(!next||busy)return;setBusy(true);setLoadError('');
    try{const r=await apiWithTimeout('activity?chat=all&before='+next).result;setExtra(old=>[...old,...r.items]);setCursor(r.cursor);}
    catch(e){setLoadError(e.message);}finally{setBusy(false);}
  }
  return <section className="mention-inbox">
    {counts&&<>
      <h3><MessagesSquare size={17}/>Непрочитано в чате <span>{unread}</span></h3>
      <div className="mention-scope">
        <strong>Общие · {counts.topics}{counts.lead>0&&` / Руководство · ${counts.lead}`} / Личные · {counts.direct}</strong>
        <p className="muted">Темы региона {chatRegions[chat.region]} и переписки без региона. Учтены личные отметки и чаты без звука ({counts.muted}). Новости считаются один раз.</p>
      </div>
    </>}
    <h3>Уведомления из обоих регионов {feed.total>0&&<span>{feed.total}</span>}</h3>
    {breakdown&&<div className="mention-scope"><strong>{breakdown.categories}</strong>
      {breakdown.regions&&<p className="muted">{breakdown.regions}</p>}
      <p className="muted">Из чатов без звука сюда попадают только @упоминания. Личные отметки уведомлений не создают.</p>
    </div>}
    {error&&<p role="alert">{error} <button className="text-button" onClick={refresh}>Повторить</button></p>}
    {!error&&!items.length&&<p className="muted">Новых уведомлений из чатов нет.</p>}
    {items.map(m=><button key={m.seq} className="mention-inbox-item" onClick={()=>open(m)}><strong>{m.author}</strong><MetaTime at={m.created_at}/><span>{m.body}</span><small>{contextFor(m)}{m.kind==='mention'?' · @упоминание':''}</small></button>)}
    {loadError&&<p role="alert">{loadError}</p>}{next&&<button className="text-button" disabled={busy} onClick={more}>Показать ещё</button>}</section>;
}
