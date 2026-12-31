import {requestDeadline} from './request-deadline.js';
import {sectionArea,knownArea} from '../section-codes.js';

// Diagnostics must never block opening a screen. Only a failure or a foreground stall creates
// work. One in-flight batch, one pending batch and no background poll.
// Keep pending events in this tab's memory only. They must never follow a
// different login after a reload or a format change.
const interval=300000;
let initial=true,batch,pending,account,active,timer,earliest=0,generation=0,provenUntil=0;
const failed=new Map();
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
function offline(){provenUntil=0;}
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
export function bindDiagnostics(format,viewer){
  try{
    if(typeof document==='undefined'||account&&account===viewer&&format==='brew')return;
    initial=false;
    generation++;
    provenUntil=0;
    if(account||format!=='brew'){
      window.removeEventListener?.('online',wake);
      window.removeEventListener?.('offline',offline);
      window.removeEventListener?.('desk-read-ready',wake);
      clearTimeout(timer);active?.abort();
      timer=batch=pending=account=active=null;for(const key of failed.keys())forget(key);earliest=0;
    }
    if(format!=='brew'||!viewer)return;
    account=viewer;
    window.addEventListener('online',wake);
    window.addEventListener('offline',offline);
    window.addEventListener('desk-read-ready',wake);
    wake();
  }catch{/* Browser events are optional. */}
}
// Only fixed media outcomes. A picker, permission dialog or decoder may
// complete after a switch of account. Never report that work to the new one.
export function watchMedia(area){
  const turn=generation,started=Date.now();
  return cause=>{
    if(turn===generation&&account)sectionEvent(area,'render',cause,started);
  };
}
export function sectionEvent(area,stage,cause,start,status=0,attempt=0,file=-1,point=[]){
  try{
    if(!account){if(!initial||area!=='state')return;area='launch';}
    const link=navigator.onLine===false?'offline':navigator.connection?.type;
    const surface=/\bOktaDeskMobile\b/.test(navigator.userAgent)?'android':
      navigator.standalone||window.matchMedia?.('(display-mode: standalone)').matches?'standalone':'web';
    const row=[knownArea(area),stage,cause,status,Math.max(0,Math.min(90,Math.round((Date.now()-start)/1000))),
      ['wifi','cellular','offline'].includes(link)?link:'unknown',surface,Math.min(3,attempt),file,...point];
    if(pending?.slot!==slot()){
      if(!batch&&fresh(pending))batch=pending;
      const version=build();
      if(!/^[a-f0-9]{64}$/.test(version))return;
      pending={slot:slot(),sends:0,nonce:crypto.randomUUID().replaceAll('-',''),build:version,events:[]};
    }
    const rows=pending.events;
    if(rows.length<8&&!rows.some(r=>r[0]===row[0]&&r[1]===stage&&r[2]===cause&&r[3]===status&&r[7]===attempt&&r[8]===file)){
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
  const start=Date.now(),turn=generation;
  return (error,status=0)=>{
    if(generation!==turn||error?.cancelled||error?.name==='AbortError'||status===401)return;
    const timeout=error?.code==='chat_timeout'||error?.code==='request_timeout';
    if(timeout||transport){
      const reason=timeout?'deadline':status>=400?'http':status?'json':'network';
      sectionEvent(area,'write',reason,start,status);
    }
  };
}
export function watchRead(path){
  if(typeof document==='undefined')return;
  const [route,query]=path.split('?');
  if(!sectionArea(route,false))return;
  let area=route,status=0,stage='headers';
  const start=Date.now(),turn=generation,foreground=!document.hidden;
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
        if(!count&&account&&foreground&&!document.hidden&&received!=null&&now-start>=10000&&area!=='activity'){
          const phases=[['headers',received-start],['body',(firstByte??now)-received],['stream',now-(firstByte??now)]];
          const [slowest]=phases.sort((a,b)=>b[1]-a[1]);
          sectionEvent(area,slowest[0],'slow',start,status);
        }
        return;
      }
      if(account&&key)remember(key,count+1);
      const cause=error.code==='request_timeout'||error.code==='chat_timeout'?'deadline':
        status>=400?error.invalidJson?'httpFormat':'http':error.invalidJson?'json':error.invalidBody||!status?'network':'http';
      sectionEvent(area,stage,cause,start,status,count);
    }
  };
}
