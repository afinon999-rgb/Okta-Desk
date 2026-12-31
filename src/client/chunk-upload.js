import {watchWrite} from './section-diagnostics.js';
import {api,beginWebRequest,sessionHeaders} from './api.js';
import {requestDeadline} from './request-deadline.js';
const partSize=8*1024*1024,sessions=new WeakMap(),directUploads=new WeakMap();
export function trackDirectUpload(file,request){
  const requests=directUploads.get(file)||new Set();requests.add(request);directUploads.set(file,requests);
  const release=beginWebRequest();
  return ()=>{release();requests.delete(request);if(!requests.size&&directUploads.get(file)===requests)directUploads.delete(file);};
}
function stateFor(file,target){
  let files=sessions.get(file);if(!files){files=new Map();sessions.set(file,files);}
  const key=JSON.stringify(target);let state=files.get(key);if(!state){state={id:crypto.randomUUID(),controller:null,complete:false};files.set(key,state);}return state;
}
export async function uploadChunks(target,file,onProgress=()=>{}){
  const state=stateFor(file,target),controller=new AbortController();state.controller=controller;
  const release=beginWebRequest(controller.signal);
  try{
    let status;
    try{status=await api('uploads/begin',{...target,id:state.id},controller.signal);}
    catch(e){if(e.status!==410)throw e;state.id=crypto.randomUUID();status=await api('uploads/begin',{...target,id:state.id},controller.signal);}
    let received=status.received;onProgress(received);
    if(!status.complete){
      const completed=new Set(status.parts);
      for(let index=0;index<Math.ceil(file.size/partSize);index++){
        if(controller.signal.aborted)throw Error('Загрузка отменена.');if(completed.has(index))continue;
        const body=file.slice(index*partSize,Math.min(file.size,(index+1)*partSize));
        const failed=watchWrite('uploads/part',true);
        let partStatus;
        await requestDeadline(async signal=>{
        let response;
        try{response=await fetch('/api/uploads/part?session='+encodeURIComponent(state.id)+'&index='+index,{method:'PUT',body,headers:{...sessionHeaders(),'Content-Type':'application/octet-stream'},credentials:'same-origin',signal});}
        catch(error){if(controller.signal.aborted)throw error;throw Error('Пропала связь. Проверьте интернет и повторите загрузку.');}
        partStatus=response.status;let answer;
        try{answer=await response.json();}catch{throw Object.assign(Error('Не удалось получить подтверждение загрузки. Повторите загрузку файла.'),{status:response.status});}
        if(!response.ok)throw Object.assign(Error(answer?.error||'Часть не загружена. Повторите загрузку.'),{status:response.status,code:answer?.code});
        },{timeoutMs:120000,signal:controller.signal,message:'Не удалось подтвердить загрузку части. Повторите загрузку файла.'})
          .catch(error=>{
            if(!controller.signal.aborted)failed?.(error,partStatus);
            if([401,403,429].includes(partStatus))error.status=partStatus;
            throw error;
          });
        received+=body.size;onProgress(received);
      }
      const scanFailed=watchWrite('uploads/status');
      let scanSignal;
      await requestDeadline(async signal=>{
      scanSignal=signal;
      if(status.status!=='checking'||status.checking_stale)status=await api('uploads/finish',{id:state.id},signal);
      let restarted=false;
      for(;!status.complete;){
        if(signal.aborted)throw Error('Загрузка отменена.');
        status=await api('uploads/status?id='+encodeURIComponent(state.id),undefined,signal);
        if(status.complete)break;
        if(status.checking_stale&&!restarted){restarted=true;status=await api('uploads/finish',{id:state.id},signal);if(status.complete)break;}
        if(status.error)throw Object.assign(Error(status.error.message),status.error);
        if(signal.aborted)return;
        onProgress(file.size,'checking');
        await new Promise(resolve=>setTimeout(resolve,750));
      }
      },{timeoutMs:240000,signal:controller.signal,message:'Проверка не подтверждена. Нажмите «Повторить загрузку».'})
        .catch(error=>{
          // A nested API deadline is already reported at its own boundary.
          if(scanSignal?.aborted&&!controller.signal.aborted)scanFailed?.(error);
          throw error;
        });
    }
    if(controller.signal.aborted)throw Error('Загрузка отменена.');
    state.complete=true;onProgress(file.size);return state.id;
  }catch(e){if(controller.signal.aborted)throw Error('Загрузка отменена.');throw e;}
  finally{release();if(state.controller===controller)state.controller=null;}
}
export function cancelFileUploads(file){
  for(const request of directUploads.get(file)||[])request.abort();directUploads.delete(file);
  const files=sessions.get(file);if(!files)return;
  for(const state of files.values()){state.controller?.abort();api('uploads/cancel',{id:state.id}).catch(()=>{});}
  sessions.delete(file);
}
export function forgetFileUploads(file){sessions.delete(file);}
export function progressText(index,count,received,total){
  const mib=1024*1024,show=n=>(n/mib).toLocaleString('ru-RU',{maximumFractionDigits:1});
  return 'Файл '+index+' из '+count+' · '+show(received)+' из '+show(total)+' МиБ · '+Math.round(received*100/total)+'%';
}
