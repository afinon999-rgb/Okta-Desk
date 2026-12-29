import {bindDiagnostics} from './section-diagnostics.js';
import {forgetLaunchNavigation} from './launch-navigation.js';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import {AndroidDownloadPage} from './install-options.jsx';
import {useMobileViewport} from './viewport.js';
import {deferredPage,PageContent} from './deferred-page.jsx';
import './email-auth.css';
import {navigateTop,removalNoticeKey,resetPushContext,sitesExitPath} from './account-device.js';
import {forgetAccountOnDevice} from './account-controls.jsx';
import {initialEmailEntry,leavePublicEntry,publishSessionNotice,sessionNoticeKey,signInDestination,takePasswordLink} from './email-session.js';
import {watchLongPressGuard} from './long-press-guard.js';

const opening=<main className="format-welcome desk-launch"><div className="launch-content">
  <img className="launch-icon" width="80" height="80" alt=""/><span className="launch-name">Okta-Desk</span>
  <div className="launch-progress" aria-hidden="true"/><p role="status">Открываем Okta-Desk…</p>
</div></main>;
const EmailAccess=deferredPage(()=>import('./email-auth.jsx'),null,'EmailAccess',opening);

function publicEntry(){return initialEmailEntry(window.location,window.history);}
export function EmailEntry({Board,shield}){
  useMobileViewport();
  useEffect(watchLongPressGuard,[]);
  const [entry,setEntry]=useState(publicEntry),serial=useRef(0);
  const change=useCallback(next=>{
    bindDiagnostics('');
    forgetLaunchNavigation();
    leavePublicEntry(window.location,window.history);
    // Keep the previous workspace hidden until the new account is checked.
    if(document.querySelector('.app-shell,.fest-home,.android-download-page,.android-notice-page'))shield(true);
    setEntry({...next,serial:++serial.current});
  },[shield]);
  const login=useCallback(member=>{
    if(!member){change({page:'login',notice:'Войдите ещё раз, чтобы открыть аккаунт.'});return;}
    resetPushContext();publishSessionNotice('in');change({page:'app',expectedMember:member});},[change]);
  const logout=useCallback(({sites=false,switching=false,deleted=false,pushStopped=true}={})=>{
    window.history.replaceState(null,'','/');publishSessionNotice('out');
    const notice=deleted?'Аккаунт удалён.':switching?'Войдите в другой аккаунт.':'Вы вышли из Okta-Desk.';
    change({page:'login',finishSites:sites,notice:notice+(pushStopped?'':' Не удалось подтвердить отключение уведомлений на этом устройстве.')});
    if(sites)navigateTop(sitesExitPath);
  },[change]);
  const unauthorized=useCallback((notice='')=>change({page:'login',notice}),[change]);
  useEffect(()=>{
    const passwordLink=()=>{const link=takePasswordLink(window.location,window.history);if(link)change(link);};
    const accountChange=event=>{
      if(event.key===removalNoticeKey&&event.newValue){forgetAccountOnDevice(event.newValue);return;}
      if(event.key!==sessionNoticeKey||!event.newValue)return;
      if(entry.direct||entry.page==='activate'||entry.page==='reset')return;
      const nextPath=event.newValue.startsWith('in/')?signInDestination(window.location):window.location.pathname;
      window.history.replaceState(null,'',nextPath);
      change({page:event.newValue.startsWith('out/')?'login':'app'});
    };
    window.addEventListener('hashchange',passwordLink,true);window.addEventListener('storage',accountChange);
    return ()=>{window.removeEventListener('hashchange',passwordLink,true);window.removeEventListener('storage',accountChange);};
  },[entry.page,entry.direct,change]);
  React.useLayoutEffect(()=>{
    const root=document.documentElement;
    if(entry.token)root.setAttribute('data-update-sensitive','');
    return ()=>root.removeAttribute('data-update-sensitive');
  },[entry.token]);
  React.useLayoutEffect(()=>{if(entry.page!=='app')shield(false);},[entry,shield]);
  if(entry.page==='android-install')return <AndroidDownloadPage/>;
  if(entry.page==='app')return <Board key={entry.serial} expectedMember={entry.expectedMember} onUnauthorized={unauthorized} onSignedOut={logout} openAccountForm={change}/>;
  return <PageContent key={entry.serial} fallback={opening}><EmailAccess entry={entry} onSignedIn={login} onDismissLink={change} onNative={()=>{try{localStorage.removeItem(sessionNoticeKey);}catch{}}}/></PageContent>;
}
