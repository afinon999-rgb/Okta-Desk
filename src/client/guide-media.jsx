import React,{useEffect,useRef,useState} from 'react';
import {Paperclip} from 'lucide-react';
import {api,FormError} from './ui.jsx';
import {Attachment,upload} from './collections.jsx';
import {allowedFile,bytesLabel,collectionFileLimit,fileType,maxFiles} from '../collections.js';
import {canEditMaterials} from '../roles.js';

export function GuideMedia({card,viewer}){
  const [files,setFiles]=useState([]),[error,setError]=useState(''),[busy,setBusy]=useState(false),[version,reload]=useState(0);
  const pending=useRef(null),lock=useRef(false);
  useEffect(()=>{
    let active=true;
    api('material/media?id='+encodeURIComponent(card.id)).then(r=>{if(active)setFiles(r.files);}).catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[card.id,version]);
  async function send(){
    if(lock.current||!pending.current)return;
    const draft=pending.current;lock.current=true;setBusy(true);setError('');
    try{
      const data={id:draft.id,material:card.id};
      const ready=await api('material/media',{...data,action:'begin',files:draft.files.map(({id,file,mime})=>({id,name:file.name,size:file.size,mime}))});
      if(!ready.ready){
        for(const item of draft.files)if(!ready.uploaded.includes(item.id))await upload(item.id,item.file,()=>{});
        await api('material/media',{...data,action:'publish'});
      }
      pending.current=null;reload(n=>n+1);
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  function choose(e){
    const incoming=Array.from(e.target.files);e.target.value='';if(!incoming.length)return;
    try{
      if(incoming.length>maxFiles)throw Error('За раз можно добавить до восьми файлов.');
      const files=incoming.map(file=>{
        const mime=fileType(file.name,file.type),limit=collectionFileLimit('guide-media',mime);
        if(!allowedFile('guide-media',mime)||!file.size||file.size>limit)throw Error('Проверьте формат и размер файла «'+file.name+'». Максимум '+bytesLabel(limit)+'.');
        return {id:crypto.randomUUID(),file,mime};
      });
      pending.current={id:crypto.randomUUID(),files};send();
    }catch(e){setError(e.message);}
  }
  return <section aria-label="Фото и видео инструкции">
    {files.length>0&&<div className="attachment-grid">{files.map(f=><Attachment key={f.id} file={f} viewer={viewer} kind="guide-media"/>)}</div>}
    {canEditMaterials(viewer,card.area)&&<label className="button secondary file-pick"><Paperclip size={16}/>Добавить фото или видео
      <input type="file" multiple accept="image/*,video/*" disabled={busy} onChange={choose}/></label>}
    {busy&&<p role="status">Загружаем файлы…</p>}<FormError message={error}/>
    {!busy&&error&&pending.current&&<button type="button" className="text-button" onClick={send}>Повторить загрузку</button>}
  </section>;
}
