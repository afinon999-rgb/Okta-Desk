import {watchRead,watchWrite} from './section-diagnostics.js';
import {requestDeadline} from './request-deadline.js';
import {api,readScreen,readCompletion,revalidatePage,snapshotBudget,openingBudget} from './api.js';

export const chatReadTimeout=12000;
export const chatTextTimeout=20000;
export const chatFileTimeout=600000;
export const chatLocalFileTimeout=20000;
export const unknownStickerDelivery='Не удалось подтвердить доставку стикера. Проверьте чат и при необходимости повторите отправку.';
export const unknownChatDelivery='Не удалось подтвердить доставку. Черновик сохранён. Проверьте чат и при необходимости повторите отправку.';

export const chatDeadline=(start,options)=>requestDeadline(start,{message:'Сервер долго отвечает. Не удалось обновить сообщения. Проверьте мобильную сеть или работу VPN и повторите попытку.',...options,code:'chat_timeout'});
export async function readChatPage(path,previous,signal,onResponse,opening=false,onProgress,canReplace){
  // The regional archive has no visible-thread poll of its own.
  return readScreen(path,signal,async attempt=>{
    let status;
    const trace=watchRead(path),completion=readCompletion(trace);
    const budget=opening||attempt===0?openingBudget:snapshotBudget;
    try{
      const page=await chatDeadline((own,progress)=>revalidatePage(path,previous,own,value=>{
        status=value;trace?.headers(value);onResponse?.(value);
      },trace?.body(progress)||progress,canReplace,completion),{timeoutMs:chatReadTimeout,...budget,signal,onProgress});
      return completion.accept(page);
    }
    catch(error){trace?.end(error);if(status>=400&&status<500)error.status=status;throw error;}
  });
}
export async function readChatReceipt(path,body,signal){
  const timeout=watchWrite(path.split('?')[0]);
  try{return await chatDeadline(own=>api(path,body,own),{timeoutMs:chatReadTimeout,signal});}
  catch(error){if(error.code==='chat_timeout')timeout?.(error);throw error;}
}
export const prepareChatLocalFile=(start,signal)=>chatDeadline(start,{timeoutMs:chatLocalFileTimeout,signal,message:'Не удалось подготовить файл вовремя. Выбранный файл и текст остаются в черновике. Попробуйте ещё раз.'});
export async function writeChatMessage(path,body,{signal,file=false,sticker=false}={}){
  const route=path.split('?')[0],recording=route==='video-message'||route==='voice-message';
  const timeout=watchWrite(route);
  const message=recording?'Не удалось подтвердить доставку записи. Проверьте чат перед повторной отправкой.':sticker?unknownStickerDelivery:unknownChatDelivery;
  try{return await chatDeadline(own=>api(path,body,own),{timeoutMs:file||recording?chatFileTimeout:chatTextTimeout,signal,message:'Сервер долго отвечает. '+message});}
  catch(error){
    if(error.cancelled)throw error;
    if(error.code==='chat_timeout')timeout?.(error);
    if(!error.status||error.status>=500||error.status>=200&&error.status<300){
      const reason=error.code==='chat_timeout'?'timeout':!error.status?'network':error.status>=500?'server':'response';
      const detail=typeof error.message==='string'?error.message.trim():'';
      const description=detail?(detail.endsWith(message)?detail:detail+' '+message):message;
      throw Object.assign(new Error(description),{code:error.code||'chat_delivery_unknown',reason,deliveryUnknown:true,...error.status&&{status:error.status}});
    }
    throw error;
  }
}
