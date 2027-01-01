import {requestDeadline} from './request-deadline.js';
import {sectionArea,knownArea} from '../section-codes.js';

// Diagnostics must never block opening a screen. Only a failure or a foreground stall creates
// work. One in-flight batch, one pending batch and no background poll.
// Keep pending events in this tab's memory only. They must never follow a
// different login after a reload or a format change.
const interval=300000;
let initial=true,batch,pending,account,active,timer,earliest=0,generation=0,provenUntil=0;
const failed=new Map(),checks=new Map();
let visibility=0;
function changed(){visibility++;}
const slot=()=>Math.floor(Date.now()/interval);
function build(){
  return document.querySelector('meta[name="okta-desk-build"]')?.content;
}
function fresh(b){
  return b&&b.slot<=slot()&&b.slot>slot()-24;
}
function disconnected(){
  return navigator.onLine===false&&Date.now()>=provenUntil;
}
function wake(event){
  if(!account||!batch&&!pending)return;
  // A completed same-session GET is stronger evidence than navigator.onLine.
  // Never poll for it. A later offline transition cancels the observation.
  if(event?.type==='desk-read-ready')provenUntil=Date.now()+10000;
  if(timer||active||disconnected())return;
  timer=setTimeout(send,Math.max(900,earliest-Date.now()));
}
async function send(){
  timer=null;
  if(!account||active||disconnected())return;
  if(!fresh(batch))batch=null;
  if(!fresh(pending))pending=null;
  if(!batch){batch=pending;pending=null;}
  if(!batch)return;
  batch.sends++;
  const controller=active=new AbortController();
  const owner=account,packet=batch;
  let acknowledged=false;
  try{
    const payload=JSON.stringify({nonce:packet.nonce,build:packet.build,events:packet.events,age:slot()-packet.slot});
    const result=await requestDeadline(async signal=>{
      const response=await fetch('/api/support/diagnostics',{
        method:'POST',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',
        signal,priority:'low',
        headers:{'Content-Type':'application/json','X-Okta-Format':'brew','X-Okta-Account':owner},
        body:payload
      });
      return {status:response.status,ok:response.ok&&(await response.json()).ok===true};
    },{timeoutMs:8000,signal:controller.signal});
    if(active!==controller)return;
    acknowledged=result.ok;
    if(acknowledged||[400,401,403,409,413].includes(result.status))batch=null;
    if([401,403,409].includes(result.status))pending=null;
  }catch{/* Retry only after another sign of connectivity. */}
  finally{
    if(active===controller){
      if(batch?.sends>=3)batch=null;
      active=null;earliest=Date.now()+(acknowledged?30000:120000);
      if(!batch&&pending)wake();
    }
  }
}
let drops=0,reads=0;
function offline(){provenUntil=0;drops++;}
function network(){
  try{
    if(navigator.onLine===false)return 'offline';
    const type=navigator.connection?.type;
    if(type==='wifi'||type==='cellular')return type;
  }catch{/* Connection information can be unavailable. */}
  return 'unknown';
}
// Only compare two snapshots of this operation. A successful read in
// parallel is evidence of partial connectivity, not a radio measurement.
function context(){
  const from=network(),lost=drops,completed=reads;
  return link=>from===link&&lost===drops&&completed===reads?[]:
    [from,Number(lost!==drops),Number(completed!==reads)];
}
function forget(key){
  clearTimeout(failed.get(key)?.expiry);failed.delete(key);
}
// Equality is local to this tab, never part of a diagnostic record.
// Bound retention even if the user never opens the same conversation again.
function readKey(path){
  // Non-persistent comparison only. Keep neither search terms nor room IDs in the retry map.
  if(path.length>2048)return;
  let a=5381,b=17;
  for(let i=0;i<path.length;i++){
    const c=path.charCodeAt(i);
    a=Math.imul(a,33)^c;
    b=Math.imul(b,65599)+c|0;
  }
  return a+':'+b;
}
function remember(key,count){
  forget(key);
  if(failed.size>=32)forget(failed.keys().next().value);
  failed.set(key,{time:Date.now(),count,expiry:setTimeout(()=>failed.delete(key),120000)});
}
// Event handlers and rejected promises can escape React boundaries. Only
// a verified frame in this build is useful. Drop unknown scripts and never
// store an exception, its message, stack, URL or the rejected value.
function runtimeFailure(event){
  try{
    if(!account||document.hidden||event.defaultPrevented)return;
    const async=event.type==='unhandledrejection',error=async?event.reason:event.error;
    if(!(error instanceof Error)||error.name==='AbortError'||error.cancelled)return;
    let {filename,lineno,colno}=event;
    if(async){
      const stack=error.stack;
      if(typeof stack!=='string')return;
      // Do not scan the message or search deeper frames for a match.
      const first=stack.split('\n',2);
      if(/[\r\n]/.test(error.message))return;
      const frame=/^[\w$.<>]*@https?:\/\//.test(first[0])?first[0].slice(first[0].indexOf('@')+1):
        /^(?:Type|Reference|Range|Syntax)?Error(?:: |$)/.test(first[0])&&first[1]?.match(/^\s+at (?:[^()]*\()?([^\s()]+)\)?$/)?.[1];
      const match=/^(https?:\/\/[^()\s]+\.js(?:\?retry=[123])?):(\d{1,7}):(\d{1,7})$/.exec(frame);
      if(!match)return;
      filename=match[1];lineno=+match[2];colno=+match[3];
    }
    if(![lineno,colno].every(n=>Number.isInteger(n)&&n>0&&n<=9999999))return;
    if(!filename.startsWith(location.origin+'/assets/'))return;
    const path=filename.slice(location.origin.length).replace(/\?retry=[123]$/,'');
    if(!/^\/assets\/[\w-]+-[A-Z0-9]{8}\.js$/.test(path))return;
    const files=JSON.parse(document.getElementById('desk-lazy-modules').textContent);
    const file=files.indexOf(path);
    if(file<0||file>=512)return;
    const cause=error instanceof TypeError?'type':error instanceof SyntaxError?'syntax':
      error instanceof RangeError?'range':error instanceof ReferenceError?'reference':'other';
    sectionEvent(async?'runtimePromise':'runtimeError','render',cause,Date.now(),0,0,file,[lineno,colno]);
  }catch{/* Leave the browser's original error handling intact. */}
}
export function bindDiagnostics(format,viewer){
  try{
    if(typeof document==='undefined'||account&&account===viewer&&format==='brew')return;
    initial=false;
    generation++;checks.clear();
    document.removeEventListener?.('visibilitychange',changed);
    provenUntil=0;
    if(account||format!=='brew'){
      window.removeEventListener?.('error',runtimeFailure);
      window.removeEventListener?.('unhandledrejection',runtimeFailure);
      window.removeEventListener?.('online',wake);
      window.removeEventListener?.('offline',offline);
      window.removeEventListener?.('desk-read-ready',wake);
      clearTimeout(timer);active?.abort();
      timer=batch=pending=account=active=null;for(const key of failed.keys())forget(key);earliest=0;
    }
    if(format!=='brew'||!viewer)return;
    account=viewer;
    document.addEventListener?.('visibilitychange',changed);
    window.addEventListener('error',runtimeFailure);
    window.addEventListener('unhandledrejection',runtimeFailure);
    window.addEventListener('online',wake);
    window.addEventListener('offline',offline);
    window.addEventListener('desk-read-ready',wake);
    wake();
  }catch{/* Browser events are optional. */}
}
// One entry per built-in operation. No successful check is sent unless it
// follows an observed failure in the same login. Never inspect error text.
export function watchCheck(area){
  const turn=generation,view=visibility,start=Date.now();
  if(!account||document.hidden)return ()=>{};
  const trace=['webUpdate','apkUpdate','workerUpdate'].includes(area)&&context();
  return (cause,status=0)=>{
    if(!account||generation!==turn||visibility!==view||document.hidden)return;
    const previous=checks.get(area);
    if(previous&&previous.time>start)return;
    if(!cause){
      checks.delete(area);
      if(previous&&start-previous.time<24*interval)sectionEvent(area,'check','recovered',start);
      return;
    }
    const link=network(),point=trace?trace(link):[];
    if(previous?.cause===cause&&previous.status===status&&start-previous.time<interval&&
      previous.link===link&&previous.point.join()===point.join())return;
    checks.set(area,{cause,status,time:Date.now(),link,point});
    sectionEvent(area,'check',cause,start,status,0,-1,point,link);
  };
}
// Only fixed media outcomes. A picker, permission dialog or decoder may
// complete after a switch of account. Never report that work to the new one.
export function watchMedia(area){
  const turn=generation,started=Date.now();
  return cause=>{
    if(turn===generation&&account)sectionEvent(area,'render',cause,started);
  };
}
export function sectionEvent(area,stage,cause,start,status=0,attempt=0,file=-1,point=[],link=network()){
  try{
    if(!account){if(!initial||area!=='state')return;area='launch';}
    const surface=/\bOktaDeskMobile\b/.test(navigator.userAgent)?'android':
      navigator.standalone||window.matchMedia?.('(display-mode: standalone)').matches?'standalone':'web';
    const row=[knownArea(area),stage,cause,status,Math.max(0,Math.min(90,Math.round((Date.now()-start)/1000))),
      link,surface,Math.min(3,attempt),file,...point];
    if(pending?.slot!==slot()){
      if(!batch&&fresh(pending))batch=pending;
      const version=build();
      if(!/^[a-f0-9]{64}$/.test(version))return;
      pending={slot:slot(),sends:0,nonce:crypto.randomUUID().replaceAll('-',''),build:version,events:[]};
    }
    const rows=pending.events;
    if(rows.length<8&&!rows.some(r=>r[0]===row[0]&&r[1]===stage&&r[2]===cause&&r[3]===status&&r[7]===attempt&&r[8]===file&&r[5]===row[5]&&r[9]===row[9]&&r[10]===row[10]&&r[11]===row[11])){
      rows.push(row);
    }
    wake();
  }catch{/* Never replace the original error with a diagnostic error. */}
}
// Capture the login generation, never a body, file or query string.
export function watchPushReceipt(route){
  const turn=generation,started=Date.now();
  return ()=>{
    if(turn===generation&&account&&!document.hidden)sectionEvent(route,'write','unconfirmed',started);
  };
}
export function watchWrite(route,transport=false){
  const area=sectionArea(route,true);
  if(!account||!area)return;
  const start=Date.now(),turn=generation,trace=context();
  return (error,status=0)=>{
    if(generation!==turn||error?.cancelled||error?.name==='AbortError'||status===401)return;
    const timeout=error?.code==='chat_timeout'||error?.code==='request_timeout';
    if(timeout||transport){
      const link=network();
      const reason=timeout?'deadline':status>=400?error?.invalidJson?'httpFormat':'http':
        error?.invalidJson||status&&!error?.invalidBody?'json':'network';
      sectionEvent(area,'write',reason,start,status,0,-1,trace(link),link);
    }
  };
}
export function watchRead(path){
  if(typeof document==='undefined')return;
  const [route,query]=path.split('?');
  if(!sectionArea(route,false))return;
  let area=route,status=0,stage='headers';
  const start=Date.now(),turn=generation,visibleAt=visibility,foreground=!document.hidden;
  const trace=context();
  function record(phase,cause,count=0){
    const link=network();
    sectionEvent(area,phase,cause,start,status,count,-1,trace(link),link);
  }
  let received,firstByte;
  if(route==='thread'){
    const params=new URLSearchParams(query);
    area=params.has('before')?'history':params.has('around')?'around':params.has('after')?'tail':
      params.get('history')==='shared'?'shared':route;
  }
  return {
    headers(value){received=Date.now();status=value;stage='body';},
    body(progress){return progress&&(()=>{firstByte??=Date.now();stage='stream';progress();});},
    end(error){
      if(turn!==generation||error?.cancelled||error?.name==='AbortError'||status===401)return;
      const now=Date.now(),key=readKey(path),previous=failed.get(key);
      const count=previous&&start>=previous.time&&now>=start&&now-previous.time<120000?previous.count:0;
      if(!error){
        if(count){
          forget(key);
          sectionEvent(area,'done','recovered',start,status,count);
        }
        // Keep only an exceptional delay, never normal traffic or a background poll.
        // Measure the dominant phase, without inferring the carrier or a DNS cause.
        if(!count&&account&&foreground&&visibleAt===visibility&&!document.hidden&&received!=null&&now-start>=10000&&area!=='activity'){
          const phases=[['headers',received-start],['body',(firstByte??now)-received],['stream',now-(firstByte??now)]];
          const [slowest]=phases.sort((a,b)=>b[1]-a[1]);
          record(slowest[0],'slow');
        }
        if(account&&foreground&&visibleAt===visibility&&!document.hidden&&received!=null&&(status===304||status>=200&&status<300))reads++;
        return;
      }
      if(account&&key)remember(key,count+1);
      const cause=error.code==='request_timeout'||error.code==='chat_timeout'?'deadline':
        status>=400?error.invalidJson?'httpFormat':'http':error.invalidJson?'json':error.invalidBody||!status?'network':'http';
      record(stage,cause,count);
    }
  };
}
