import {api,revalidatePage} from './api.js';

export const chatReadTimeout=12000;
export const chatTextTimeout=20000;
export const chatFileTimeout=600000;
export const chatLocalFileTimeout=20000;
export const unknownStickerDelivery='Не удалось подтвердить доставку стикера. Проверьте чат и при необходимости повторите отправку.';
export const unknownChatDelivery='Не удалось подтвердить доставку. Черновик сохранён. Проверьте чат и при необходимости повторите отправку.';

// The race also releases the caller if a transport or local store ignores abort.
// A late JSON/body result has no access to the caller's state.
export function chatDeadline(start,{timeoutMs,signal,message='Сервер долго отвечает. Не удалось обновить сообщения. Повторите попытку.'}){
  const controller=new AbortController(),deadline=Date.now()+timeoutMs;
  let settled=false,rejectGate,timer;
  const gate=new Promise((_,reject)=>{rejectGate=reject;});
  const stop=error=>{if(settled)return;rejectGate(error);controller.abort();};
  const expired=()=>Object.assign(new Error(message),{code:'chat_timeout'});
  const cancel=()=>stop(Object.assign(new Error('Запрос отменён.'),{name:'AbortError',cancelled:true}));
  if(signal?.aborted)cancel();else signal?.addEventListener('abort',cancel,{once:true});
  timer=setTimeout(()=>stop(expired()),timeoutMs);
  const work=Promise.resolve().then(()=>{
    if(controller.signal.aborted)throw Object.assign(new Error('Запрос отменён.'),{cancelled:true});
    return start(controller.signal);
  }).then(value=>{if(Date.now()>=deadline){const error=expired();stop(error);throw error;}return value;});
  return Promise.race([gate,work]).finally(()=>{settled=true;clearTimeout(timer);signal?.removeEventListener('abort',cancel);});
}
export const readChatPage=(path,previous,signal)=>chatDeadline(own=>revalidatePage(path,previous,own),{timeoutMs:chatReadTimeout,signal});
export const readChatReceipt=(path,body,signal)=>chatDeadline(own=>api(path,body,own),{timeoutMs:chatReadTimeout,signal});
export const prepareChatLocalFile=(start,signal)=>chatDeadline(start,{timeoutMs:chatLocalFileTimeout,signal,message:'Не удалось подготовить файл вовремя. Выбранный файл и текст остаются в черновике. Попробуйте ещё раз.'});
export async function writeChatMessage(path,body,{signal,file=false,sticker=false}={}){
  const message=sticker?unknownStickerDelivery:unknownChatDelivery;
  try{return await chatDeadline(own=>api(path,body,own),{timeoutMs:file?chatFileTimeout:chatTextTimeout,signal,message:'Сервер долго отвечает. '+message});}
  catch(error){
    if(error.cancelled)throw error;
    if(!error.status||error.status>=500||error.status>=200&&error.status<300){
      const reason=error.code==='chat_timeout'?'timeout':!error.status?'network':error.status>=500?'server':'response';
      const detail=typeof error.message==='string'?error.message.trim():'';
      const description=detail?(detail.endsWith(message)?detail:detail+' '+message):message;
      throw Object.assign(new Error(description),{code:error.code||'chat_delivery_unknown',reason,deliveryUnknown:true,...error.status&&{status:error.status}});
    }
    throw error;
  }
}
