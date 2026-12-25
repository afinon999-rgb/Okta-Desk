import {PhotoPreview} from './photo-viewer.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {isDeskAndroid} from './android-notice-setup.jsx';
import {Download,Paperclip} from 'lucide-react';
import {bytesLabel} from '../collections.js';
import {api,sessionHeaders} from './api.js';
import {readLocalFile,saveLocalFile,checkedLocalCopy} from './device-files.js';

const LocalPdf=React.lazy(()=>import('./local-pdf.jsx'));

export function DeviceAttachment({message,account}){
  const file=message.device_file;
  const [url,setUrl]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const controller=useRef(null),localUrl=useRef('');
  const [local,setLocal]=useState(null),[preview,setPreview]=useState('');
  useEffect(()=>()=>{controller.current?.abort();URL.revokeObjectURL(localUrl.current);},[account,message.token]);
  async function open(){
    if(controller.current)return;
    const task=new AbortController();
    controller.current=task;setBusy(true);setError('');
    try{
      let blob=await readLocalFile(account,message.token,file.digest);
      if(!blob){
        if(message.author===account)throw new Error('Исходный файл хранится на устройстве, с которого вы его отправили.');
        const {id}=await api('direct-file/request?'+new URLSearchParams({seq:message.seq}),{},task.signal);
        const response=await fetch('/api/direct-file/receive?'+new URLSearchParams({id}),{headers:sessionHeaders(),credentials:'same-origin',cache:'no-store',signal:task.signal});
        blob=await checkedLocalCopy(response,file);
        await saveLocalFile(account,message.token,blob,file.digest);
      }
      const received=new File([blob],file.name,{type:file.mime});
      const text=file.mime.startsWith('text/')?await received.slice(0,120000).text():'';
      if(!task.signal.aborted){localUrl.current=URL.createObjectURL(received);setLocal(received);setPreview(text);setUrl(localUrl.current);}
    }catch(e){if(!task.signal.aborted)setError(e.message);}
    finally{controller.current=null;if(!task.signal.aborted)setBusy(false);}
  }
  return <div className="direct-attachment">
    {url?<>{file.mime.startsWith('image/')&&<PhotoPreview src={url} name={file.name} mime={file.mime} original download={url}/>}
      {file.mime.startsWith('video/')&&<video controls playsInline src={url}/>}
      {preview&&<pre>{preview}{local.size>120000?'…':''}</pre>}
      {file.mime==='application/pdf'&&<React.Suspense fallback={<small>Открываем PDF…</small>}><LocalPdf file={local}/></React.Suspense>}
      {navigator.canShare?.({files:[local]})?<button type="button" className="message-card" onClick={()=>navigator.share({files:[local]}).catch(e=>{if(e.name!=='AbortError')setError('Не удалось открыть меню устройства.');})}><Download size={17}/>{file.name}<small>Сохранить или поделиться</small></button>:
        isDeskAndroid()?<small>{file.name} · Сохранено в приложении на этом устройстве</small>:<a className="message-card" download={file.name} href={url}><Download size={17}/>{file.name}<small>Сохранить файл</small></a>}</>:
      <button className="message-card" type="button" disabled={busy} onClick={open}><Paperclip size={17}/><span>{file.name}<small>{busy?'Ждём устройство отправителя…':'Открыть · '+bytesLabel(file.size)}</small></span></button>}
    {error&&<small role="alert">{error}</small>}
  </div>;
}
