// A descriptor is public. Store only build identifiers, never the current URL or form values.
const buildId=value=>typeof value==='string'&&/^[a-f0-9]{64}$/.test(value)?value:'';
const lastBuild='okta-desk.last-web-build';
const later='okta-desk.web-update-later';
const attempted='okta-desk.web-update-attempt';
const postponeMs=4*60*60*1000;
const retryReloadMs=15*60*1000;
function delayed(record,pair,delay){
  if(!record||!record.startsWith(pair+'/'))return false;
  const age=Date.now()-Number(record.slice(pair.length+1));
  return Number.isFinite(age)&&age>=0&&age<delay;
}
function read(device,area,key){try{return device[area].getItem(key);}catch{return null;}}
function write(device,area,key,value){try{device[area].setItem(key,value);}catch{}}

export function observeWebUpdates(device,onNotice,{once=false}={}){
  const doc=device.document,current=buildId(doc.querySelector('meta[name="okta-desk-build"]')?.content);
  let target='',shown='',deferred='',lastCheck=-Infinity,pending=null,timer,controller,stopped=false,attempt='',failed=false;
  const idle={check:async()=>'',dismiss(){},accept:async()=>false,stop(){}};
  if(!current)return idle;
  if(!buildId(read(device,'localStorage',lastBuild)))write(device,'localStorage',lastBuild,current);

  function announce(latest){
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
    const suppressed=isDelayed(pair);
    if(suppressed&&shown)onNotice(null);
    else if(!suppressed&&shown!==latest)onNotice({kind:'available',build:latest});
    target=latest;shown=suppressed?'':latest;
  }
  function isDelayed(pair){
    if(once&&(attempt.startsWith(pair+'/')||read(device,'sessionStorage',attempted)?.startsWith(pair+'/')))return true;
    return delayed(deferred,pair,postponeMs)||delayed(read(device,'sessionStorage',later),pair,postponeMs)
      ||delayed(attempt,pair,retryReloadMs)||delayed(read(device,'sessionStorage',attempted),pair,retryReloadMs);
  }
  async function check(force=false){
    if(stopped||doc.visibilityState==='hidden'||device.navigator.onLine===false)return '';
    if(pending)return pending;
    if(!force&&Date.now()-lastCheck<90000)return '';
    lastCheck=Date.now();failed=true;
    controller=new AbortController();
    timer=device.setTimeout(()=>controller.abort(),5000);
    pending=(async()=>{
      try{
        const response=await device.fetch('/desk-version.json',{cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal:controller.signal});
        if(!response.ok)return '';
        const latest=buildId((await response.json())?.build);
        if(latest)failed=false;
        if(doc.visibilityState==='hidden')lastCheck=-Infinity;
        else if(!stopped&&latest)announce(latest);
        return latest;
      }catch{return '';}
      finally{device.clearTimeout(timer);}
    })();
    try{return await pending;}finally{pending=null;}
  }
  const wake=()=>{void check();};
  const online=()=>{void check(failed);};
  const events=[[doc,'visibilitychange',wake],[device,'pageshow',wake],[device,'focus',wake],[device,'online',online]];
  for(const [node,name,listener] of events)node.addEventListener(name,listener);
  wake();
  return {
    check,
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
      const latest=await check(true),pair=current+'/'+latest;
      if(stopped||latest!==expected||shown!==expected||doc.visibilityState==='hidden'||!safeToReload()||isDelayed(pair))return false;
      attempt=pair+'/'+Date.now();
      write(device,'sessionStorage',attempted,attempt);
      if(once&&read(device,'sessionStorage',attempted)!==attempt)return false;
      shown='';onNotice(null);
      reload();
      return true;
    },
    stop(){
      stopped=true;controller?.abort();device.clearTimeout(timer);
      for(const [node,name,listener] of events)node.removeEventListener(name,listener);
    }
  };
}

export function updateGuard(doc,{includeDialogs=true}={}){
  // React-controlled radio buttons and selects can update defaultValue as well as value.
  const touched=new WeakSet();let lastActivity=Date.now();
  const activity=()=>{lastActivity=Date.now();};
  const activityEvents=['pointerdown','keydown','touchstart','input','change','submit','scroll'];
  for(const name of activityEvents)doc.addEventListener(name,activity,true);
  const mark=({target})=>{if(target?.form)touched.add(target);};
  doc.addEventListener('change',mark,true);
  doc.addEventListener('input',mark,true);
  return {
    activeRecently(delay=15000){return Date.now()-lastActivity<delay;},
    editing(){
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
    stop(){doc.removeEventListener('change',mark,true);doc.removeEventListener('input',mark,true);for(const name of activityEvents)doc.removeEventListener(name,activity,true);}
  };
}


// Quiet updates are eligible only after a fresh visible check and a durable
// per-build attempt marker. A stale shell cannot cause a reload loop.
export function observeSilentWebUpdates(device,{safeToReload,reload}){
  let build='',busy=false,stopped=false,timer;
  function schedule(){
    device.clearTimeout(timer);timer=undefined;
    if(!stopped&&build)timer=device.setTimeout(async()=>{
      timer=undefined;try{await attempt();}finally{schedule();}
    },4100);
  }
  const tracker=observeWebUpdates(device,notice=>{
    build=notice?.kind==='available'?notice.build:'';schedule();
  },{once:true});
  async function attempt(){
    if(stopped||busy||!build||device.document.visibilityState==='hidden'||device.navigator.onLine===false||!safeToReload())return false;
    busy=true;
    try{return await tracker.accept(build,safeToReload,reload);}finally{busy=false;}
  }
  return {attempt,stop(){stopped=true;device.clearTimeout(timer);tracker.stop();}};
}
