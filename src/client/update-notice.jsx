import React,{useEffect,useRef,useState} from 'react';
import {Check,RefreshCw,X} from 'lucide-react';
import {trustedTabCode,webViewCode} from './android-client.js';
import {hasPendingDraftFile} from './drafts.js';
import {observeWebUpdates,updateGuard} from './web-update.js';
import './update-notice.css';

const reloadPage=()=>window.location.reload();
export function UpdateNotice({reload=reloadPage}){
  const [notice,setNotice]=useState(null),[hint,setHint]=useState(''),[checking,setChecking]=useState(false);
  const tracker=useRef(null),guard=useRef(null),action=useRef(false),visibleBuild=useRef(null);
  useEffect(()=>{
    guard.current=updateGuard(document);
    tracker.current=observeWebUpdates(window,next=>{visibleBuild.current=next?.build;setNotice(next);setHint('');});
    return ()=>{tracker.current.stop();guard.current.stop();};
  },[]);
  useEffect(()=>{
    if(notice?.kind!=='updated')return;
    const timer=setTimeout(()=>setNotice(null),6500);
    return ()=>clearTimeout(timer);
  },[notice]);
  if(!notice)return null;
  const available=notice.kind==='available';
  const inAndroid=Boolean(webViewCode()||trustedTabCode());
  async function update(){
    if(action.current)return;
    action.current=true;setChecking(true);setHint('');
    let blocked=false;
    function safe(){
      if(document.getElementById('root')?.hidden||guard.current.editing()||hasPendingDraftFile()){
        blocked=true;setHint('Сохраните изменения или отправьте вложение, затем нажмите «Обновить».');return false;
      }
      return true;
    }
    try{if(!await tracker.current.accept(notice.build,safe,reload)&&!blocked&&visibleBuild.current===notice.build)setHint('Проверьте подключение и попробуйте ещё раз.');}
    finally{action.current=false;setChecking(false);}
  }
  return <aside className="web-update-notice" aria-label="Обновление Okta-Desk">
    <span className="web-update-title" role="status">{available?<RefreshCw size={16} aria-hidden="true"/>:<Check size={16} aria-hidden="true"/>}
      {inAndroid?(available?'Доступно обновление интерфейса':'Интерфейс обновлён'):(available?'Доступно обновление':'Okta-Desk обновлён')}</span>
    {available?<div className="web-update-actions"><button className="apply-update" type="button" disabled={checking} onClick={update}>{checking?'Проверяем…':'Обновить'}</button>
      <button type="button" onClick={()=>tracker.current.dismiss()}>Позже</button></div>
    :<button type="button" aria-label="Закрыть уведомление об обновлении" onClick={()=>setNotice(null)}><X size={16}/></button>}
    {available&&hint&&<small role="status">{hint}</small>}
  </aside>;
}
