import {prepareCompatiblePhoto} from './compatible-photo.js';
import React,{useEffect,useRef,useState} from 'react';
import {Paperclip,X} from 'lucide-react';
import {api,FormError,IconButton} from './ui.jsx';
import {Attachment,upload} from './collections.jsx';
import {allowedFile,bytesLabel,collectionFileLimit,maxFiles} from '../collections.js';
import {canEditMaterials} from '../roles.js';
import {prepareUploadFile} from './upload-file.js';
import {cancelFileUploads,forgetFileUploads,progressText} from './chunk-upload.js';
export function GuideMedia({card,viewer}){
  const [files,setFiles]=useState([]),[error,setError]=useState(''),[readError,setReadError]=useState(''),[busy,setBusy]=useState(false),[version,reload]=useState(0),[batch,setBatch]=useState([]),[progress,setProgress]=useState(null);
  const pending=useRef(null),lock=useRef(false),selecting=useRef(false);
  useEffect(()=>{let active=true;api('material/media?id='+encodeURIComponent(card.id)).then(r=>{if(active){setFiles(r.files);setReadError('');}}).catch(e=>{if(active)setReadError(e.message);});return ()=>{active=false;};},[card.id,card.version,version]);
  useEffect(()=>()=>{for(const item of pending.current?.files||[])cancelFileUploads(item.file);},[]);
  async function send(){
    if(lock.current||!pending.current)return;
    const draft=pending.current;lock.current=true;setBusy(true);setError('');
    try{
      const data={id:draft.id,material:card.id},total=draft.files.reduce((n,f)=>n+f.file.size,0);let sent=0;
      const ready=await api('material/media',{...data,action:'begin',files:draft.files.map(({id,file,mime})=>({id,name:file.name,size:file.size,mime}))});
      if(!ready.ready){
        for(const [index,item] of draft.files.entries()){
          if(!ready.uploaded.includes(item.id))await upload(item.id,item.file,(n,phase)=>setProgress({text:phase==='checking'?'Проверяем содержимое…':progressText(index+1,draft.files.length,sent+n,total),value:Math.round((sent+n)*100/total)}));
          sent+=item.file.size;
        }
        setProgress({text:'Сохраняем…',value:100});await api('material/media',{...data,action:'publish'});
      }
      for(const item of draft.files)forgetFileUploads(item.file);pending.current=null;setBatch([]);reload(n=>n+1);
    }catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);setProgress(null);}
  }
  async function choose(e){
    const incoming=Array.from(e.target.files);e.target.value='';if(!incoming.length||selecting.current)return;selecting.current=true;
    try{
      if(incoming.length>maxFiles)throw Error('За раз можно добавить до восьми файлов.');
      const next=await Promise.all(incoming.map(async raw=>{let {file,mime}=await prepareUploadFile(raw);const limit=collectionFileLimit('guide-media',mime);if(mime==='image/jpeg'){file=await prepareCompatiblePhoto(file,limit);mime=file.type;}if(!allowedFile('guide-media',mime)||!file.size||file.size>limit)throw Error('Выберите другой файл «'+file.name+'». Максимум '+bytesLabel(limit)+'.');return {id:crypto.randomUUID(),file,mime};}));
      for(const item of pending.current?.files||[])cancelFileUploads(item.file);pending.current={id:crypto.randomUUID(),files:next};setBatch(next);await send();
    }catch(e){setError(e.message);}finally{selecting.current=false;}
  }
  function remove(item){for(const old of batch)cancelFileUploads(old.file);if(pending.current)api('entry/cancel-upload',{id:pending.current.id}).catch(()=>{});const next=batch.filter(x=>x.id!==item.id).map(x=>({...x,id:crypto.randomUUID()}));setBatch(next);pending.current=next.length?{id:crypto.randomUUID(),files:next}:null;}
  return <section aria-label="Фото, видео и PDF инструкции">
    {files.length>0&&<div className="attachment-grid">{files.map(f=><Attachment key={f.id} file={f} viewer={viewer} kind="guide-media"/>)}</div>}
    {canEditMaterials(viewer,card.area)&&<><label className="button secondary file-pick"><Paperclip size={16}/>Добавить фото, видео или PDF<input type="file" multiple accept="image/*,video/*,.jfif,.heic,.heif,.m4v,.mov,.mp4,.webm,.pdf,application/pdf" disabled={busy} onChange={choose}/></label><p className="upload-help">Фото и PDF до 20 МиБ. Видео MP4, MOV, WebM до 800 МиБ.</p></>}
    {!!batch.length&&<ul className="selected-files">{batch.map(item=><li key={item.id}><Paperclip size={15}/><span>{item.file.name}<small>{bytesLabel(item.file.size)}</small></span><IconButton icon={X} label={'Убрать '+item.file.name} disabled={busy} onClick={()=>remove(item)}/></li>)}</ul>}
    {busy&&progress&&<div className="upload-progress" role="status"><span>{progress.text}</span><progress max={100} value={progress.value}/></div>}<FormError message={readError}/><FormError message={error}/>
    {!busy&&error&&pending.current&&<button type="button" className="text-button" onClick={send}>Повторить загрузку</button>}
  </section>;
}
