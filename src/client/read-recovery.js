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
