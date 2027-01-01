import {watchCheck} from './section-diagnostics.js';

// A descriptor is public. Store only build identifiers, never the current URL or form values.
const buildId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:'';
const lastBuild='okta-desk.last-web-build';
const later='okta-desk.web-update-later';
const attempted='okta-desk.web-update-attempt';
const postponeMs=4*60*60*1000;
const pollMs=90000,earlyMs=15000;
const retryReloadMs=15*60*1000;
function delayed(record,pair,delay){
  if(!record||!record.startsWith(pair+'/'))return false;
  const age=Date.now()-Number(record.slice(pair.length+1));
  return Number.isFinite(age)&&age>=0&&age<delay;
}
function read(device,area,key){try{return device[area].getItem(key);}catch{return null;}}
function write(device,area,key,value){try{device[area].setItem(key,value);}catch{}}

export function observeWebUpdates(device,onNotice,{once=false,online=()=>device.navigator.onLine!==false}={}){
  const doc=device.document,current=buildId(doc.querySelector('meta[name="okta-desk-build"]')?.content);
  let target='',shown='',deferred='',attempt='',retryStorageAt=0;
  const unconfirmed=new Map();
  let transportFailed=false,lastRecovery=-Infinity;
  let lastCheck=-Infinity,lastEarly=-Infinity,pending=null,poll,controller,stopped=false;
  const idle={check:async()=>'',recovered(){},dismiss(){},accept:async()=>false,stop(){}};
  if(!current)return idle;
  if(!buildId(read(device,'localStorage',lastBuild)))write(device,'localStorage',lastBuild,current);

  function announce(latest,storageIssue){
    if(latest===current){
      const previous=buildId(read(device,'localStorage',lastBuild));
      if(previous&&previous!==current){
        write(device,'localStorage',lastBuild,current);
        onNotice({kind:'updated',build:current});
      }else if(shown)onNotice(null);
      target=shown='';
      return;
    }
    const pair=current+'/'+latest;
    const suppressed=isDelayed(pair,storageIssue);
    if(suppressed&&shown)onNotice(null);
    else if(!suppressed&&shown!==latest)onNotice({kind:'available',build:latest});
    target=latest;shown=suppressed?'':latest;
  }
  function isDelayed(pair,storageIssue){
    if(once){
      if(attempt.startsWith(pair+'/')||Date.now()<retryStorageAt)return true;
      try{
        const storage=device.sessionStorage,marker=storage.getItem(attempted+'/'+pair);
        if(storage.getItem(attempted)?.startsWith(pair+'/')||marker&&marker!==unconfirmed.get(pair)){
          storageIssue('staleBuild');
          return true;
        }
      }catch{storageIssue('blockedStorage');return true;}
    }
    return delayed(deferred,pair,postponeMs)||delayed(read(device,'sessionStorage',later),pair,postponeMs)
      ||delayed(attempt,pair,retryReloadMs)||delayed(read(device,'sessionStorage',attempted),pair,retryReloadMs);
  }
  const active=()=>!stopped&&doc.visibilityState!=='hidden'&&online();
  function pause(){
    device.clearTimeout(poll);poll=undefined;
    controller?.abort();
  }
  // Anchor the next lookup to the start, not the response. Focus events that
  // don't cause a request leave the deadline alone.
  function schedule(){
    if(!active()||poll!==undefined)return;
    const remaining=pollMs-Math.max(0,Date.now()-lastCheck);
    poll=device.setTimeout(()=>{poll=undefined;void check();},Math.max(0,remaining));
  }
  async function descriptor(signal){
    try{
      const response=await device.fetch('/desk-version.json',{mode:'same-origin',redirect:'error',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal});
      if(!response.ok)return response.status>=400?{cause:'http',status:response.status}:{cause:'network'};
      const latest=buildId((await response.json())?.build);
      return latest?{latest}:{cause:'invalidVersion'};
    }catch(error){return {cause:error?.name==='SyntaxError'?'json':'network'};}
  }
  async function check(force=false){
    if(!active()){pause();return '';}
    if(pending)return pending;
    const elapsed=Date.now()-lastCheck;
    if(!force&&elapsed>=0&&elapsed<pollMs){schedule();return '';}
    device.clearTimeout(poll);poll=undefined;
    lastCheck=Date.now();
    controller=new AbortController();
    const {signal}=controller;
    // Some WebViews can leave the response body pending even after abort.
    const cancelled=new Promise(resolve=>signal.addEventListener('abort',()=>resolve(''),{once:true}));
    const finish=watchCheck('webUpdate'),storageIssue=watchCheck('storageUpdate');
    let expired=false;
    const timer=device.setTimeout(()=>{expired=true;controller.abort();},5000);
    pending=Promise.race([descriptor(signal),cancelled]).then(result=>{
      if(stopped||doc.visibilityState==='hidden')return '';
      if(expired||!signal.aborted)transportFailed=expired||result.cause==='network';
      if(!active())return '';
      if(expired)finish('deadline');
      else if(!signal.aborted)finish(result.cause,result.status);
      if(result.latest&&!signal.aborted){announce(result.latest,storageIssue);return result.latest;}
      // A failed confirmation invalidates the quiet candidate. Wait for the
      // next version lookup instead of repeating requests every 4.1 seconds.
      if(once&&shown){target=shown='';onNotice(null);}
      return '';
    }).finally(()=>{
      device.clearTimeout(timer);pending=controller=null;schedule();
    });
    return pending;
  }
  const wake=()=>{void check();};
  function early(){
    if(!active()){pause();return;}
    const now=Date.now();
    if(now-lastEarly>=0&&now-lastEarly<earlyMs){wake();return;}
    lastEarly=now;
    if(controller?.signal.aborted)pending.then(()=>check(true));
    else void check(true);
  }
  // One early lookup per poll interval, only after a transport failure
  // and a session read. Never use a read to approve a reload.
  function recovered(){
    const now=Date.now();
    if(transportFailed&&!pending&&active()&&now-lastCheck>=earlyMs&&now-lastRecovery>=pollMs){
      lastRecovery=now;void check(true);
    }
  }
  const events=[[doc,'visibilitychange',early],[device,'pageshow',event=>event.persisted?early():wake()],
    [device,'focus',wake],
    [device,'offline',pause],[device,'online',early],[device,'desk-section-load-error',early]];
  for(const [node,name,listener] of events)node.addEventListener(name,listener);
  wake();
  return {
    check,recovered,
    dismiss(){
      if(target){
        deferred=current+'/'+target+'/'+Date.now();
        write(device,'sessionStorage',later,deferred);
      }
      shown='';onNotice(null);
    },
    // Check again after the network round-trip: editing may have started or the deployment may have changed.
    async accept(expected,safeToReload,reload){
      if(!shown||shown!==expected||!safeToReload())return false;
      const storageIssue=watchCheck('storageUpdate');
      const latest=await check(true),pair=current+'/'+latest;
      if(!active()||latest!==expected||shown!==expected||!safeToReload()||isDelayed(pair,storageIssue))return false;
      shown='';onNotice(null);
      const marker=pair+'/'+Date.now();
      if(once){
        // A write can succeed just before reads become unavailable. Only
        // this observer knows that its own unconfirmed marker never ran.
        const key=attempted+'/'+pair;
        try{
          device.sessionStorage.setItem(key,marker);
          unconfirmed.set(pair,marker);
        }catch{/* Read back before deciding whether a reload is safe. */}
        if(unconfirmed.get(pair)!==marker||read(device,'sessionStorage',key)!==marker){
          storageIssue('blockedStorage');
          retryStorageAt=lastCheck+pollMs;
          return false;
        }
        unconfirmed.delete(pair);
      }else write(device,'sessionStorage',attempted,marker);
      attempt=marker;
      reload();
      return true;
    },
    stop(){
      stopped=true;pause();
      for(const [node,name,listener] of events)node.removeEventListener(name,listener);
    }
  };
}

export function updateGuard(doc,{includeDialogs=true,quiet=false}={}){
  // React-controlled radio buttons and selects can update defaultValue as well as value.
  const touched=new WeakSet();let lastActivity=Date.now();
  const activity=()=>{lastActivity=Date.now();};
  const activityEvents=['pointerdown','keydown','touchstart','input','change','submit','scroll'];
  for(const name of activityEvents)doc.addEventListener(name,activity,true);
  const mark=({target})=>{if(target?.form)touched.add(target);};
  // A confirmed send clears the controlled inputs. Keep the guard for
  // any later edit, live value, focus or another form. Launch and APK
  // observers retain their original conservative treatment of touched fields.
  const sent=({target})=>{
    if(!target.matches?.('form.composer,form.pk-chat-compose'))return;
    for(const field of target.querySelectorAll('textarea,input[type=file]'))touched.delete(field);
  };
  if(quiet)doc.addEventListener('desk-composer-sent',sent,true);
  doc.addEventListener('change',mark,true);
  doc.addEventListener('input',mark,true);
  return {
    activeRecently(delay=15000){return Date.now()-lastActivity<delay;},
    editing(){
      if(quiet){
        if(doc.querySelector('[data-web-update-sensitive]'))return true;
        for(const media of doc.querySelectorAll('audio,video'))if(media.paused===false&&!media.ended)return true;
      }
      if(includeDialogs&&doc.querySelector('[role="dialog"],dialog[open]'))return true;
      if(doc.activeElement?.matches?.('input,textarea,select,[contenteditable=true]'))return true;
      if(doc.querySelector('[data-update-sensitive],.mail-delivery,.backup-code-result,form fieldset:disabled,.upload-progress,[aria-busy=true],.voice-recording,.video-recording'))return true;
      for(const field of doc.querySelectorAll('form input,form select,textarea,input[type=file],[contenteditable=true]')){
        if(field.readOnly||field.type==='hidden')continue;
        if(touched.has(field))return true;
        if(field.files?.length||field.isContentEditable&&field.textContent)return true;
        if(field.matches('select,input[type=checkbox],input[type=radio]')){
          if(touched.has(field))return true;
        }else if(field.value&&(touched.has(field)||field.type==='password'||field.tagName==='TEXTAREA'||field.form&&['text','email','tel','url'].includes(field.type)))return true;
      }
      return false;
    },
    stop(){
      if(quiet)doc.removeEventListener('desk-composer-sent',sent,true);
      doc.removeEventListener('change',mark,true);doc.removeEventListener('input',mark,true);
      for(const name of activityEvents)doc.removeEventListener(name,activity,true);
    }
  };
}


// Quiet updates are eligible only after a fresh visible check and a durable
// per-build attempt marker. A stale shell cannot cause a reload loop.
export function observeSilentWebUpdates(device,{safeToReload,reload}){
  let build='',busy=false,stopped=false,timer;
  // A completed session read can contradict a stale Android connectivity hint.
  // Never poll for evidence. A subsequent offline/hidden event invalidates it.
  let provenUntil=0;
  const online=()=>device.navigator.onLine!==false||Date.now()<provenUntil;
  const active=()=>!stopped&&build&&device.document.visibilityState!=='hidden'&&online();
  function cancel(){device.clearTimeout(timer);timer=undefined;}
  function schedule(){
    if(!active())return cancel();
    if(timer===undefined)timer=device.setTimeout(async()=>{
      timer=undefined;try{await attempt();}finally{schedule();}
    },4100);
  }
  const tracker=observeWebUpdates(device,notice=>{
    build=notice?.kind==='available'?notice.build:'';schedule();
  },{once:true,online});
  function readReady(){
    if(device.document.visibilityState==='hidden')return;
    if(device.navigator.onLine===false)provenUntil=Date.now()+15000;
    tracker.recovered();
    if(device.navigator.onLine!==false)return;
    void tracker.check();
    schedule();
  }
  function offline(){provenUntil=0;cancel();}
  function visibility(){if(device.document.visibilityState==='hidden')offline();else schedule();}
  async function attempt(){
    if(!active()||busy||!safeToReload())return false;
    busy=true;
    try{return await tracker.accept(build,safeToReload,reload);}finally{busy=false;}
  }
  const events=[[device.document,'visibilitychange',visibility],[device,'offline',offline],[device,'online',schedule],[device,'desk-read-ready',readReady]];
  for(const [node,name,listener] of events)node.addEventListener(name,listener);
  return {attempt,stop(){
    stopped=true;cancel();tracker.stop();
    for(const [node,name,listener] of events)node.removeEventListener(name,listener);
  }};
}
