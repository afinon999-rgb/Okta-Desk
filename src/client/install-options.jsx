import React,{useEffect,useRef,useState} from 'react';
import {Dialog} from './ui.jsx';
import {createPortal} from 'react-dom';
import {ChevronDown,Download,RefreshCw,Smartphone} from 'lucide-react';
import release from '../../android/release.json';
import appleRelease from '../../ios/release.json';
import {androidChannels,latestAndroidPath,mobileAndroidId,mobileInstallPage,androidAppName,androidInstallHint} from '../mobile-install.js';
import quarantine from '../../android/quarantine.json';
import {watchAndroidPackage} from './android-package.js';
import {installedAndroidChannel,webViewCode,trustedTabCode,mobileInstallerLink,validMobileInstallerRelease} from './android-client.js';
import {AppleInstallGuide,fromHomeScreen,onAppleMobile} from './apple-install.jsx';

const mobilePublished=release.packageName===mobileAndroidId;
const migrationPage='/?install=android';

function compatibleDownload(){
  const channel=installedAndroidChannel();
  return androidChannels[channel].download;
}

function AndroidHold(){
  return <div className="android-release"><strong>Установка и обновление для Android приостановлены</strong>
    <p className="install-migration">Проверяем установочный файл. Пока идёт проверка, вы можете пользоваться Okta-Desk в браузере.</p></div>;
}

function nativeMobileInstalled(){
  return installedAndroidChannel()==='mobile'&&(webViewCode()||trustedTabCode())>=15;
}

function InstallerError({check}){
  return <div role="alert"><p>Не удалось проверить обновление. Попробуйте ещё раз.</p>
    <button type="button" className="text-button" onClick={check||(()=>window.location.reload())}>Повторить проверку</button></div>;
}

function InstalledMobileDownload({direct=false,publicEntry=false}){
  const installed=webViewCode()||trustedTabCode(),link=mobileInstallerLink(release);
  if(!validMobileInstallerRelease(release))return <InstallerError/>;
  if(release.versionCode<=installed)return direct?<p className="install-migration">Уже установлено · Android</p>:<p className="install-choice"><Smartphone size={18}/><strong>Android</strong><small>Уже установлено</small></p>;
  if(webViewCode())return publicEntry?<p className="install-choice"><Smartphone size={18}/><strong>Android</strong><small>Войдите, чтобы обновить</small></p>:
    <p className="install-migration">Войдите, чтобы обновить</p>;
  if(!link)return <InstallerError/>;
  return <>
    <a className={direct?'button primary':'install-choice'} href={link}><RefreshCw size={18}/>{direct?'Обновить · '+release.versionName:<><strong>Android</strong><small>Обновить · {release.versionName}</small></>}</a>
    {direct&&<p className="install-migration">После загрузки Android попросит подтвердить обновление.</p>}</>;
}

function AndroidDownload({direct=false}){
  if(nativeMobileInstalled())return <div className="android-release"><InstalledMobileDownload direct={direct}/>
    {mobileInstallerLink(release)&&<AndroidFileDetails/>}</div>;
  const href=latestAndroidPath;
  return <div className="android-release">
    {direct?<a className="button primary" href={href} download><Download size={18}/>Скачать APK · {release.versionName}</a>:
      <a className="menu-choice" href={href} download><span className="icon-tile all"><Download size={21}/></span>
        <span><strong>Скачать для Android</strong><small>{androidAppName(release)} {release.versionName}</small></span></a>}
    {(direct||/Android/i.test(navigator.userAgent))&&<p className="install-migration">{mobilePublished
      ?androidInstallHint(release)
      :'Откройте скачанный файл и подтвердите установку. Если Okta-Desk уже установлен, Android предложит обновить его.'}</p>}
    <AndroidFileDetails/></div>;
}

function AndroidFileDetails(){
  return <details><summary>Проверка установочного файла</summary>
      <p>{release.scan.date.split('-').reverse().join('.')} · {release.scan.engine}, база {release.scan.daily}. Сканер не обнаружил известных ему угроз в этом файле.</p>
      <p>Контрольная сумма файла (SHA-256)</p><code>{release.sha256}</code>
    </details>;
}

function DesktopWebAppUpdateGuide(){
  const desktopChromium=/Chrome\//.test(navigator.userAgent)&&!/Android|OPR\/|SamsungBrowser\//.test(navigator.userAgent);
  if(!desktopChromium||!fromHomeScreen())return null;
  return <details className="ios-install"><summary>Обновить значок веб-приложения</summary>
    <p>Если в меню окна Okta-Desk доступно обновление приложения, выберите просмотр обновления и подтвердите замену значка. Удалять приложение не нужно.</p>
  </details>;
}

export function PublicInstallOptions(){
  const installed=onAppleMobile()&&fromHomeScreen();
  const androidHref=webViewCode()?migrationPage:latestAndroidPath;
  return <section className="email-install" aria-labelledby="install-heading">
    <h2 id="install-heading">Установить приложение</h2>
    <DesktopWebAppUpdateGuide/>
    {quarantine.includes(release.sha256)?<p className="email-intro">APK временно снят с загрузки на время проверки.</p>:
      nativeMobileInstalled()?<InstalledMobileDownload publicEntry/>:<a className="install-choice" href={androidHref} download={androidHref===latestAndroidPath}>
        <Download size={18} aria-hidden="true"/><strong>Android</strong><small>Скачать APK · {release.versionName}</small></a>}
    {appleRelease.url?<a className="install-choice" href={appleRelease.url}><Smartphone size={18} aria-hidden="true"/><strong>iPhone и iPad</strong>
      <small>{appleRelease.url.startsWith('https://testflight.apple.com/')?'TestFlight':'App Store'}</small></a>:
      installed?<p className="install-choice"><Smartphone size={18} aria-hidden="true"/><strong>iPhone и iPad</strong><small>Установлено</small></p>:
      <AppleInstallGuide summary={<span className="install-choice"><Smartphone size={18} aria-hidden="true"/><strong>iPhone и iPad</strong>
        <small>На экран «Домой» <ChevronDown size={14} aria-hidden="true"/></small></span>}/>}
  </section>;
}

export function AndroidDownloadPage(){
  useEffect(()=>{document.title='Приложение для Android · Okta-Desk';},[]);
  const pendingMobile=window.location.pathname===mobileInstallPage&&!mobilePublished;
  return <main className="format-welcome android-download-page"><section className="format-sheet">
    <span className="login-brand">Okta-Desk</span><h1>Приложение для Android</h1>
    {pendingMobile?<p role="status">Okta-Desk Mobile проходит закрытую проверку.</p>:
      quarantine.includes(release.sha256)?<AndroidHold/>:<AndroidDownload direct/>}
    <a className="text-button" href="/">В рабочее пространство</a>
  </section></main>;
}

export function useAndroidPackage(account){
  const installed=trustedTabCode(),channel=installedAndroidChannel(),controller=useRef(null);
  const migration=mobilePublished&&channel==='legacy'&&(installed>0||webViewCode()>0);
  const [state,setState]=useState(null);
  useEffect(()=>{
    setState(null);
    if(!account||(!installed&&!migration))return;
    // A legacy user is installing Mobile for the first time. The old native updater keeps its own channel.
    const watch=watchAndroidPackage(window,migration?0:installed,account,next=>setState({account,...next}),migration?'mobile':channel);
    controller.current=watch;
    return ()=>{watch.stop();controller.current=null;};
  },[account,channel,installed,migration]);
  return {...(state?.account===account?state:null),migration,check:()=>controller.current?.check(),defer:()=>controller.current?.defer()};
}
export function InstallOptions({android}){
  const embedded=webViewCode(),installedCode=embedded||trustedTabCode(),offered=android?.latest||release;
  if(onAppleMobile()){
    if(appleRelease.url)return <a className="menu-choice" href={appleRelease.url}><Smartphone size={21}/>Установить для iPhone и iPad</a>;
    if(!fromHomeScreen())return <AppleInstallGuide/>;
    return <details className="ios-install"><summary>Обновления Okta-Desk</summary>
      <p>Устанавливать веб-приложение заново не нужно. Пока Okta-Desk открыт и есть интернет, он автоматически проверяет обновления. Обновление подождёт, пока вы закончите ввод или отправку файла.</p>
      <p>iOS может сохранить прежний значок на экране «Домой» после обновления приложения.</p></details>;
  }
  if(quarantine.includes(release.sha256))return <AndroidHold/>;
  if(android?.migration)return <div className="android-release">
    <a className="menu-choice" href={migrationPage}><span className="icon-tile all"><Download size={21}/></span>
      <span><strong>Установить {androidAppName(offered)}</strong><small>Android · {offered.versionName}</small></span></a>
    <p className="install-migration">{offered.versionCode>=17?'Это отдельное приложение. После установки откройте Okta-Desk и войдите с рабочей почтой.':'После установки откройте Mobile и войдите с рабочей почтой.'}</p></div>;
  if(installedCode>=4){
    const latest=android?.latest,installerLink=mobileInstallerLink(latest),nativeMobile=nativeMobileInstalled(),available=latest?.versionCode>installedCode&&!quarantine.includes(latest.sha256);
    const invalid=nativeMobile&&latest&&(!validMobileInstallerRelease(latest)||(available&&!embedded&&!installerLink));
    return <div className="android-release">
      {embedded?<a className="menu-choice" href="/android/check-update"><span className="icon-tile all"><RefreshCw size={21}/></span><span><strong>Версия для Android</strong><small>Проверить обновление APK</small></span></a>:
        <button type="button" className="menu-choice" disabled={android?.checking} onClick={android?.check}><span className="icon-tile all"><RefreshCw size={21}/></span><span><strong>Проверить обновление APK</strong><small>Установленная сборка {installedCode}</small></span></button>}
      {android?.message&&<p role="status">{android.message}</p>}
      {invalid?<InstallerError check={android?.check}/>:available&&<a className="button primary" href={nativeMobile?(embedded?'/android/check-update':installerLink):compatibleDownload()} download={!nativeMobile}>{nativeMobile?'Обновить ·':'Скачать APK'} {latest.versionName}</a>}
      <p className="install-migration">{installedAndroidChannel()==='mobile'&&installedCode>=15?'После загрузки Android попросит подтвердить обновление.':'Интерфейс обновляется через сайт. При выходе новой сборки APK откройте скачанный файл и подтвердите обновление в Android.'}</p></div>;
  }
  return <><DesktopWebAppUpdateGuide/><AndroidDownload/></>;
}

function MobileUpdateDialog({android,blocked}){
  const [open,setOpen]=useState(false);
  useEffect(()=>{
    setOpen(false);
    if(!android.offered||android.checking||blocked)return;
    const timer=setInterval(()=>{
      const field=document.activeElement;
      if(document.hidden||document.querySelector('[role=dialog],[data-update-sensitive],.mail-delivery,.backup-code-result,form fieldset:disabled,.upload-progress')||field?.matches('input,textarea,select,[contenteditable=true]'))return;
      setOpen(true);clearInterval(timer);
    },300);
    return ()=>clearInterval(timer);
  },[android.offered,android.latest.versionCode,android.checking,blocked]);
  const installerLink=mobileInstallerLink(android.latest),nativeMobile=nativeMobileInstalled();
  if(!open)return null;
  const invalid=nativeMobile&&(!validMobileInstallerRelease(android.latest)||!installerLink);
  const later=()=>{setOpen(false);android.defer();};
  return createPortal(<Dialog title="Доступно обновление" onClose={later}>
    <div className="mobile-update-dialog">
      <p><strong>{invalid?'Обновление Android':androidAppName(android.latest)+' '+android.latest.versionName}</strong></p>
      {invalid?<InstallerError check={()=>{setOpen(false);android.check?.();}}/>:<p>{nativeMobile?'После загрузки Android попросит подтвердить обновление.':'Удалять приложение не нужно. Откройте скачанный файл и подтвердите обновление в Android.'}</p>}

      <p className="muted">Если загрузка не началась, нажмите «Проверить обновление APK» ещё раз.</p>
      <div className="button-row"><button type="button" className="button secondary" onClick={later}>Позже</button>
        {!invalid&&<a className="button primary" href={nativeMobile?installerLink:compatibleDownload()} download={!nativeMobile} onClick={()=>setOpen(false)}><Download size={18} aria-hidden="true"/>Обновить</a>}</div>
    </div>
  </Dialog>,document.body);
}

export function AndroidPackageUpdate({android,blocked=false}){
  if(!android?.offered||quarantine.includes(android.latest.sha256))return null;
  if(!android.migration&&installedAndroidChannel()==='mobile'){
    if(webViewCode())return null;
    return <MobileUpdateDialog android={android} blocked={blocked}/>;
  }
  return <aside className="chat-push-offer" aria-label="Обновление для Android"><RefreshCw size={17} aria-hidden="true"/>
    <span>{android.migration?'Доступен '+androidAppName(android.latest):'Новый APK для Android'} · {android.latest.versionName}</span>
    <a className="chat-push-allow" href={android.migration?migrationPage:compatibleDownload()} download={!android.migration}>
      {android.migration?(android.latest.versionCode>=17?'Установить':'Установить Mobile'):'Скачать APK'}</a>
    <button type="button" onClick={android.defer}>Позже</button></aside>;
}
