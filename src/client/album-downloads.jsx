import React,{useLayoutEffect,useRef,useState} from 'react';
import {Download} from 'lucide-react';
import {chatMediaType} from '../chat-files.js';
import {beginWebRequest,sessionHeaders} from './api.js';
import {webViewCode} from './android-client.js';
import {requestDeadline} from './request-deadline.js';

async function original(item,headers,signal){
  return requestDeadline(async own=>{
    const response=await fetch(item.url,{signal:own,headers,credentials:'same-origin',cache:'no-store',redirect:'error'});
    if(response.status!==200||response.headers.get('Content-Type')!=='application/octet-stream')throw Error();
    const blob=await response.blob();
    if(!blob.size||blob.size!==item.size)throw Error();
    // Never use an uploaded name as a path or let duplicate names collide.
    const name=String(item.part+1).padStart(2,'0')+'-photo.'+item.name.split('.').at(-1);
    return new File([blob],name,{type:chatMediaType(item.name)});
  },{timeoutMs:30000,signal});
}

async function requireMissing(find){
  try{await find();}catch(e){if(e.name==='NotFoundError')return;throw e;}
  throw Error('Already exists');
}

// The menu owns the pending work and prepared files. No persistent handles,
// browser storage, background downloads or writes after the viewer closes.
export function AlbumDownloads({items}){
  const [headers]=useState(sessionHeaders),job=useRef(null);
  const [notice,setNotice]=useState(''),[busy,setBusy]=useState(false),[prepared,setPrepared]=useState(null);
  const folder=!webViewCode()&&typeof window.showDirectoryPicker==='function';
  const share=!webViewCode()&&typeof navigator.share==='function'&&typeof navigator.canShare==='function';
  const sameSession=()=>{
    const current=sessionHeaders();
    return headers['X-Okta-Account']===current['X-Okta-Account']&&headers['X-Okta-Format']===current['X-Okta-Format'];
  };
  useLayoutEffect(()=>{
    const reset=()=>{
      if(!document.hidden&&!document.getElementById('root')?.hidden)return;
      job.current?.abort();setPrepared(null);
    };
    document.addEventListener('visibilitychange',reset);
    document.addEventListener('desk-session-check',reset);
    return ()=>{
      document.removeEventListener('visibilitychange',reset);
      document.removeEventListener('desk-session-check',reset);
      job.current?.abort();job.current=null;
    };
  },[]);
  useLayoutEffect(()=>{
    if(!prepared)return;
    const timer=setTimeout(()=>setPrepared(null),30000);
    return ()=>clearTimeout(timer);
  },[prepared]);
  async function save(mode){
    if(job.current||!sameSession())return;
    const controller=job.current=new AbortController();
    const check=()=>{if(controller.signal.aborted||!sameSession())throw new DOMException('Cancelled','AbortError');};
    // The native share dialog and an outstanding file write cannot be
    // cancelled by the fetch signal. Keep protection until they settle.
    const release=beginWebRequest();
    let count=0;
    setBusy(true);setNotice('');setPrepared(null);
    try{
      if(mode==='share'){
        // Keep the OS chooser in the explicit second click's activation.
        await navigator.share({files:prepared});
        return;
      }
      let directory;
      if(mode==='folder'){
        const parent=await window.showDirectoryPicker({mode:'readwrite'});
        const name='Okta-'+crypto.randomUUID();
        check();await requireMissing(()=>parent.getDirectoryHandle(name));
        check();directory=await parent.getDirectoryHandle(name,{create:true});
      }
      const files=[];
      for(const item of items){
        check();
        const file=await original(item,headers,controller.signal);
        check();
        if(directory){
          await requireMissing(()=>directory.getFileHandle(file.name));
          check();const target=await directory.getFileHandle(file.name,{create:true});
          check();const writer=await target.createWritable();
          try{check();await writer.write(file);check();await writer.close();count++;}
          catch(error){await writer.abort().catch(()=>{});throw error;}
        }else files.push(file);
      }
      check();
      if(directory)setNotice('Сохранено в новой папке '+count+' из '+items.length+'.');
      else if(navigator.canShare({files}))setPrepared(files);
      else setNotice('Устройство не поддерживает передачу этих файлов вместе.');
    }catch(error){
      if(job.current!==controller)return;
      const message=error.name==='AbortError'?'Отменено.':'Не удалось завершить действие.';
      setNotice(message+(mode==='folder'?' Сохранено '+count+' из '+items.length+'.':''));
    }finally{
      release();
      if(job.current===controller){job.current=null;setBusy(false);}
    }
  }
  return <>
    {notice&&<p role="status">{notice}</p>}
    {busy?<><p role="status">Обрабатываем фото…</p><button type="button" onClick={()=>job.current?.abort()}>Отменить</button></>:<>
      {folder&&<><p>Фото будут сохранены в новой папке.</p><button type="button" onClick={()=>save('folder')}><Download size={20}/>Выбрать папку</button></>}
      {share&&(prepared?<><p>Для сохранения выберите «Фото» или «Файлы» на устройстве. В другом приложении снимки могут быть отправлены.</p>
        <button type="button" onClick={()=>save('share')}>Открыть меню «Поделиться»</button></>:
        <button type="button" onClick={()=>save('prepare')}>Подготовить фото для меню «Поделиться»</button>)}
      <p>Скачивайте фото по одному</p>
      {items.map(item=><a key={item.part} href={item.url} download={item.name} onClick={event=>{if(!sameSession())event.preventDefault();}}><Download size={20}/>Скачать фото&nbsp;{item.part+1}</a>)}
    </>}
  </>;
}
