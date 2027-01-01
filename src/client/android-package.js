import {watchCheck} from './section-diagnostics.js';
import {readDeviceSetting,writeDeviceSetting} from './mobile-settings.js';
import {androidChannels} from '../mobile-install.js';
import {validMobileInstallerRelease} from './android-client.js';

// The foreground and manual checks share one request. The server serves signed release metadata.
export function watchAndroidPackage(device,installed,account,notify,channel='legacy'){
  const hour=3600000,document=device.document;
  let active=true,checkedAt=null,pending,manual=false,latest=null,deferredUntil=0;
  let message='',checking=false;
  const now=()=>Date.now();
  // At most one extra metadata GET after a transport failure. Keep the
  // hourly cadence and never wake a hidden or disconnected client to retry.
  let retryTimer=null,retryReady=false;
  function cancelRetry(){
    if(retryTimer!==null)device.clearTimeout(retryTimer);
    retryTimer=null;retryReady=false;
  }
  function publish(){
    if(active)notify({latest,checking,message,offered:!!latest&&latest.versionCode>installed&&deferredUntil<=now()});
  }
  function key(){return 'okta-android-update-later/'+(channel==='mobile'?'mobile/':'')+encodeURIComponent(account)+'/'+latest.versionCode;}
  async function check(explicit=false,confirmed=false){
    if(!active||(!explicit&&document.hidden))return;
    if(explicit)manual=true;
    if(pending){if(explicit){checking=true;message='';publish();}return;}
    const recent=checkedAt!==null&&now()-checkedAt>=0&&now()-checkedAt<hour;
    const retry=!explicit&&recent&&retryReady;
    if(!explicit&&recent&&(!retry||!confirmed&&device.navigator?.onLine===false)){publish();return;}
    cancelRetry();
    if(!retry)checkedAt=now();
    const controller=new AbortController();
    pending=controller;
    checking=explicit;message='';publish();
    const finish=watchCheck('apkUpdate'),{signal}=controller;
    // Some WebViews keep fetch or the body alive after abort. Only a live
    // observer may commit metadata or change the saved deferral.
    const cancelled=new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(new Error()),{once:true}));
    const timer=device.setTimeout(()=>controller.abort(),10000);
    let status=0,cause='network';
    try{
      const response=await Promise.race([device.fetch(androidChannels[channel].metadata,{credentials:'same-origin',cache:'no-store',signal}),cancelled]);
      if(signal.aborted)throw new Error();
      if(!response.ok){
        if(response.status>=400){status=response.status;cause='http';}
        throw new Error();
      }
      const item=await Promise.race([response.json(),cancelled]);
      if(signal.aborted)throw new Error();
      cause='invalidVersion';
      if(!item||item.packageName&&item.packageName!==androidChannels[channel].id||!Number.isSafeInteger(item.versionCode)||item.versionCode<1||item.versionCode>2100000000||
        !/^\d+\.\d+\.\d+$/.test(item.versionName)||!/^[a-f0-9]{64}$/.test(item.sha256)||!Number.isSafeInteger(item.size)||item.size<=0||channel==='mobile'&&installed>=15&&!validMobileInstallerRelease(item))throw new Error();
      finish();
      if(!latest||latest.versionCode!==item.versionCode){
        latest=item;deferredUntil=0;
        deferredUntil=Number(readDeviceSetting(key(),device))||0;
      }else latest=item;
      if(manual&&latest.versionCode>installed){deferredUntil=0;writeDeviceSetting(key(),null,device);}
      if(manual){
        if(latest.versionCode>installed)message='Доступен APK '+latest.versionName+'.';
        else if(latest.versionCode===installed)message='Установлен актуальный APK '+latest.versionName+' (сборка '+installed+').';
        else message='Установленная сборка '+installed+' новее опубликованной.';
      }
    }catch(error){
      if(!active)return;
      finish(signal.aborted?'deadline':error?.name==='SyntaxError'?'json':cause,signal.aborted?0:status);
      latest=null;
      if(!manual&&!retry&&(signal.aborted||cause==='network'&&error?.name==='TypeError')){
        retryTimer=device.setTimeout(()=>{retryTimer=null;retryReady=true;wake();},30000);
      }
      if(manual)message='Не удалось проверить APK. Попробуйте ещё раз.';
    }finally{
      device.clearTimeout(timer);pending=null;checking=false;manual=false;publish();
    }
  }
  function wake(){void check();}
  function online(){if(retryReady)wake();}
  function readReady(){if(retryReady)void check(false,true);}
  device.addEventListener('desk-read-ready',readReady);
  device.addEventListener('online',online);
  document.addEventListener('visibilitychange',wake);device.addEventListener('pageshow',wake);
  const interval=device.setInterval(wake,hour);
  wake();
  return {check:()=>check(true),defer(){
    if(!latest)return;
    deferredUntil=now()+24*hour;
    writeDeviceSetting(key(),String(deferredUntil),device);
    publish();
  },stop(){
    active=false;cancelRetry();device.removeEventListener('desk-read-ready',readReady);
    device.removeEventListener('online',online);pending?.abort();device.clearInterval(interval);
    document.removeEventListener('visibilitychange',wake);device.removeEventListener('pageshow',wake);
  }};
}
