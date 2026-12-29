export const transientReadError=error=>!error.cancelled&&(!error.status||error.status>=500||(error.status===200&&error.invalidBody));

// One short retry belongs to a single visible state refresh, never to writes.
export async function recoverStateRead(read,{signal,current=()=>true,visible=()=>!document.hidden,delayMs=750}={}){
  try{return await read();}
  catch(error){
    if(!transientReadError(error)||signal?.aborted||!current()||!visible())throw error;
    await new Promise((resolve,reject)=>{
      const cancel=()=>{clearTimeout(timer);signal?.removeEventListener('abort',cancel);reject(Object.assign(new Error('Запрос отменён.'),{cancelled:true}));};
      const timer=setTimeout(()=>{signal?.removeEventListener('abort',cancel);resolve();},delayMs);
      signal?.addEventListener('abort',cancel,{once:true});
      if(signal?.aborted)cancel();
    });
    if(signal?.aborted||!current()||!visible())throw error;
    return read();
  }
}

// A successful, already scheduled read detects a repaired link even when
// the OS reports "online" throughout. No probes or extra polling.
export function onReadRecovery(wake){
  const events=[[window,'online'],[window,'desk-read-ready'],[document,'visibilitychange']];
  function stop(){for(const [target,event] of events)target.removeEventListener(event,ready);}
  function ready(event){
    if(document.hidden||(event.type!=='desk-read-ready'&&navigator.onLine===false))return;
    stop();wake();
  }
  for(const [target,event] of events)target.addEventListener(event,ready);
  return stop;
}

// One recovery for a finite screen GET. Prefer a confirmed working path
// over the timer, especially when an operator drops only one connection.
export async function recoverScreenRead(read,{signal,current}){
  const hash=window.location.hash;
  const valid=()=>!signal?.aborted&&current()&&hash===window.location.hash;
  let last;
  for(let attempt=0;attempt<3;attempt++){
    try{return await read(attempt);}
    catch(error){
      if(!transientReadError(error)||!valid()||attempt===2)throw error;
      last=error;
    }
    const resume=await new Promise(resolve=>{
      const stop=onReadRecovery(()=>finish(true));
      const cancel=()=>finish(false);
      const short=!attempt&&!document.hidden&&navigator.onLine!==false;
      // Background timers can fire while suspended. Do not lose the
      // foreground/online listener just because the short delay expired.
      // While hidden or offline we wait for a signal, without polling.
      // Without a component-owned abort signal the lifetime must be
      // finite, even if the device never emits another network event.
      const limit=signal?null:setTimeout(cancel,12000);
      // Preserve prompt error feedback on a persistent foreground
      // failure (including a wallet refresh with an unfinished draft).
      const timer=setTimeout(()=>{
        if(!valid())cancel();
        else if(!document.hidden&&navigator.onLine!==false)finish(true);
      },short?750:2000);
      function finish(retry){
        stop();clearTimeout(limit);clearTimeout(timer);signal?.removeEventListener('abort',cancel);
        window.removeEventListener('hashchange',cancel);
        window.removeEventListener('desk-workspace-changed',cancel);
        resolve(retry);
      }
      window.addEventListener('hashchange',cancel);
      window.addEventListener('desk-workspace-changed',cancel);
      signal?.addEventListener('abort',cancel,{once:true});
      if(!valid())cancel();
    });
    if(!resume||!valid()||document.hidden)throw last;
  }
}
