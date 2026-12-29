import {screenReads,knownArea} from '../section-codes.js';

// Diagnostics must never block opening a screen. Only a failed read creates
// work. One in-flight batch, one pending batch and no background poll.
// Keep pending events in this tab's memory only. They must never follow a
// different login after a reload or a format change.
const interval=300000;
let batch,pending,account,active,timer,earliest=0;
const failed=new Map();
const slot=()=>Math.floor(Date.now()/interval);
function build(){
  return document.querySelector('meta[name="okta-desk-build"]')?.content;
}
function fresh(b){
  return b&&b.slot<=slot()&&b.slot>slot()-24;
}
function wake(){
  if(!account||timer||active||!batch&&!pending||navigator.onLine===false)return;
  timer=setTimeout(send,Math.max(900,earliest-Date.now()));
}
async function send(){
  timer=null;
  if(!account||active||navigator.onLine===false)return;
  if(!fresh(batch))batch=null;
  if(!fresh(pending))pending=null;
  if(!batch){batch=pending;pending=null;}
  if(!batch)return;
  batch.sends++;
  const controller=active=new AbortController();
  const timeout=setTimeout(()=>controller.abort(),8000);
  let acknowledged=false;
  try{
    const response=await fetch('/api/support/diagnostics',{
      method:'POST',credentials:'same-origin',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',
      signal:controller.signal,priority:'low',
      headers:{'Content-Type':'application/json','X-Okta-Format':'brew','X-Okta-Account':account},
      body:JSON.stringify({nonce:batch.nonce,build:batch.build,events:batch.events,age:slot()-batch.slot})
    });
    acknowledged=response.ok&&(await response.json()).ok===true;
    if(active!==controller)return;
    if(acknowledged||[400,401,403,409,413].includes(response.status))batch=null;
    if([401,403,409].includes(response.status))pending=null;
  }catch{/* Retry only after another sign of connectivity. */}
  finally{
    clearTimeout(timeout);
    if(active===controller){
      if(batch?.sends>=3)batch=null;
      active=null;earliest=Date.now()+(acknowledged?30000:120000);
      if(acknowledged&&pending)wake();
    }
  }
}
export function bindDiagnostics(format,viewer){
  try{
    if(account===viewer&&format==='brew'||typeof document==='undefined')return;
    if(account||format!=='brew'){
      clearTimeout(timer);active?.abort();
      timer=batch=pending=account=active=null;failed.clear();earliest=0;
    }
    if(format!=='brew'||!viewer)return;
    account=viewer;
    window.addEventListener('online',wake);
    window.addEventListener('desk-read-ready',wake);
    wake();
  }catch{/* Browser events are optional. */}
}
export function sectionEvent(area,stage,cause,start,status=0,attempt=0,file=-1,point=[]){
  try{
    if(!account){if(area!=='state')return;area='launch';}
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
export function watchRead(path){
  if(typeof document==='undefined')return;
  const [route,query]=path.split('?');
  if(!['state','activity','thread'].includes(route)&&!screenReads.has(route))return;
  let area=route,status=0,stage='headers';
  const start=Date.now(),owner=account;
  if(route==='thread'){
    const params=new URLSearchParams(query);
    area=params.has('before')?'history':params.has('around')?'around':params.has('after')?'tail':
      params.get('history')==='shared'?'shared':route;
  }
  return {
    headers(value){status=value;stage='body';},
    body(progress){return progress&&(()=>{stage='stream';progress();});},
    end(error){
      if(account!==owner||error?.cancelled||error?.name==='AbortError'||status===401)return;
      const previous=failed.get(area),count=previous&&start-previous.time<120000?previous.count:0;
      if(!error){
        if(!previous||start>=previous.time)failed.delete(area);
        if(count&&start>=previous.time)sectionEvent(area,'done','recovered',start,status,count);
        return;
      }
      failed.set(area,{time:Date.now(),count:count+1});
      sectionEvent(area,stage,error.code==='request_timeout'||error.code==='chat_timeout'?'deadline':
        status>=400?'http':error.invalidJson?'json':error.invalidBody||!status?'network':'http',start,status,count);
    }
  };
}
