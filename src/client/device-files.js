import {durableTransaction,isMobileWebView,trackDeviceFile} from './mobile-settings.js';
import {api,beginWebRequest,sessionHeaders} from './api.js';

let connection;
function database(){
  if(!connection)connection=new Promise((resolve,reject)=>{
    const req=indexedDB.open('okta-private-attachments',1);
    req.onupgradeneeded=()=>req.result.createObjectStore('files');
    req.onsuccess=()=>{
      const db=req.result;
      db.onversionchange=()=>{db.close();connection=null;};
      resolve(db);
    };
    req.onerror=()=>reject(req.error);
    req.onblocked=()=>reject(new Error('Закройте другие вкладки приложения и повторите.'));
  }).catch(error=>{connection=null;throw error;});
  return connection;
}
async function localFile(account,token,digest,value){
  if(!account||!token||!digest)throw new Error('Откройте переписку заново.');
  try{
    const db=await database();
    return await new Promise((resolve,reject)=>{
      const tx=value&&isMobileWebView(globalThis.window)?durableTransaction(db,'files'):db.transaction('files',value?'readwrite':'readonly');
      const store=tx.objectStore('files'),key=[account,token,digest];
      const req=value?store.put(value,key):store.get(key);
      tx.oncomplete=()=>resolve(value||req.result||null);
      tx.onabort=()=>reject(tx.error);
      tx.onerror=()=>reject(tx.error);
    });
  }catch{throw new Error('Не удалось открыть хранилище файлов этого устройства. Проверьте свободное место и доступ приложения к хранилищу.');}
}
async function digestOf(bytes){
  const hash=await crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),byte=>byte.toString(16).padStart(2,'0')).join('');
}
export async function saveLocalFile(account,token,file,digest){
  // An IndexedDB write already in progress outlives the initiating screen.
  const release=beginWebRequest();
  try{return await trackDeviceFile(storeFile(account,token,file,digest),globalThis.window);}
  finally{release();}
}
async function storeFile(account,token,file,digest){
  const bytes=await file.arrayBuffer();
  // WebKit also supports ArrayBuffer in private or ephemeral stores that reject a Blob.
  await localFile(account,token,digest||await digestOf(bytes),{bytes,mime:file.type});
}
export async function readLocalFile(account,token,digest){
  const record=await localFile(account,token,digest);
  return record?new Blob([record.bytes],{type:record.mime}):null;
}
export async function offerLocalFile(account,offer,signal){
  const headers=sessionHeaders();
  if(!account||headers['X-Okta-Account']!==account)return;
  const release=beginWebRequest(signal);
  try{
    const blob=await readLocalFile(account,offer.token,offer.digest);
    if(!blob||signal.aborted)return;
    await fetch('/api/direct-file/provide?'+new URLSearchParams({id:offer.id}),{
      method:'POST',headers:{...headers,'Content-Type':'application/octet-stream'},body:blob,credentials:'same-origin',cache:'no-store',signal
    });
  }finally{release();}
}
export async function checkedLocalCopy(response,manifest){
  if(!response.ok){const message=await response.json().catch(()=>null);throw new Error(message?.error||'Устройство отправителя пока недоступно. Попробуйте ещё раз.');}
  const blob=await response.blob();
  if(blob.size!==manifest.size)throw new Error('Файл получен не целиком.');
  const digest=await digestOf(await blob.arrayBuffer());
  if(digest!==manifest.digest)throw new Error('Копия файла не прошла проверку. Откройте заново.');
  return blob.slice(0,blob.size,manifest.mime);
}

export async function openDeviceFile(account,message,signal){
  const file=message.device_file,release=beginWebRequest(signal);
  try{
    let blob=await readLocalFile(account,message.token,file.digest);
    if(!blob){
      if(message.author===account)throw new Error('Исходный файл хранится на устройстве, с которого вы его отправили.');
      const {id}=await api('direct-file/request?'+new URLSearchParams({seq:message.seq}),{},signal);
      const response=await fetch('/api/direct-file/receive?'+new URLSearchParams({id}),{headers:sessionHeaders(),credentials:'same-origin',cache:'no-store',signal});
      blob=await checkedLocalCopy(response,file);
      if(signal.aborted)throw new DOMException('Cancelled','AbortError');
      await saveLocalFile(account,message.token,blob,file.digest);
    }
    const received=new File([blob],file.name,{type:file.mime});
    const text=file.mime.startsWith('text/')?await received.slice(0,120000).text():'';
    return {received,text};
  }finally{release();}
}
