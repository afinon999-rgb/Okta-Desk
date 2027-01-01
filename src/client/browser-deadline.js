import {watchCheck} from './section-diagnostics.js';
import {requestDeadline} from './request-deadline.js';

// A timed-out browser operation stays observed, but its caller cannot continue
// with a late result. Do not retry permissions, enrollment or writes here.
export function browserDeadline(start,signal,timeoutMs=12000){
  return requestDeadline(start,{timeoutMs,signal,code:'browser_timeout',
    message:'Браузер долго отвечает. Результат не подтверждён. Проверьте настройки перед повтором.'});
}
const checked=new WeakMap();
export function refreshNotificationWorker(registration,container,now=Date.now()){
  const worker=registration?.active;
  if(!worker||typeof registration.update!=='function')return;
  let script;
  try{script=new URL(worker.scriptURL);}catch{return;}
  if(script.origin!==location.origin||script.pathname!=='/sw.js'||script.search||script.hash)return;
  if(checked.has(container)&&now<checked.get(container))return;
  const next=now+6*60*60*1000;
  checked.set(container,next);
  const finish=watchCheck('workerUpdate');
  void browserDeadline(()=>registration.update(),undefined,6000)
    .then(()=>finish(),error=>{
      const timeout=error?.code==='browser_timeout';
      // Only a definitive rejection can shorten the next normal check.
      if(!timeout&&checked.get(container)===next)checked.set(container,now+300000);
      finish(timeout?'deadline':'browserFailed');
    });
}
