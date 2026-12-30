// A real deadline also releases callers when fetch, body parsing or a local
// store ignores abort. Late work cannot resolve the returned promise.
export function requestDeadline(start,{onProgress,timeoutMs,maxMs=timeoutMs,idleMs=timeoutMs,signal,message='Сервер долго отвечает. Проверьте мобильную сеть или работу VPN и повторите попытку.',code='request_timeout'}){
  const controller=new AbortController(),startAt=Date.now(),limit=startAt+maxMs;
  let deadline=Math.min(limit,startAt+timeoutMs);
  let settled=false,receiving=false,rejectGate,timer;
  const gate=new Promise((_,reject)=>{rejectGate=reject;});
  const stop=error=>{if(settled)return;rejectGate(error);controller.abort();};
  const expired=()=>Object.assign(new Error(message),{code});
  const cancel=()=>stop(Object.assign(new Error('Запрос отменён.'),{name:'AbortError',cancelled:true}));
  if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  timer=setTimeout(()=>stop(expired()),timeoutMs);
  // Headers alone never extend the wait. Only callers reading a finite
  // response body opt in. A late chunk cannot revive an expired request.
  function progress(){
    const now=Date.now();
    if(settled||controller.signal.aborted)return;
    if(now>=deadline){stop(expired());return;}
    onProgress?.();
    const next=Math.min(limit,now+idleMs);
    // The first body chunk switches from the first-byte deadline to
    // the idle interval. Keep the full wait for a slow first byte.
    if(receiving&&next<=deadline)return;
    receiving=true;
    deadline=next;clearTimeout(timer);
    timer=setTimeout(()=>stop(expired()),deadline-now);
  }
  const work=Promise.resolve().then(()=>{
    if(controller.signal.aborted)throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});
    return start(controller.signal,maxMs>timeoutMs?progress:undefined);
  }).then(value=>{if(Date.now()>=deadline){const error=expired();stop(error);throw error;}return value;});
  return Promise.race([gate,work]).finally(()=>{settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);});
}
