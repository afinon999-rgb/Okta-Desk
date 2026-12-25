import {sendCompatiblePhotoForm} from './compatible-photo.js';
import {PhotoPreview} from './photo-viewer.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {ImagePlus,Trash2,X} from 'lucide-react';
import {avatarImageLimit,bytesLabel} from '../collections.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {api,Avatar,FormError} from './ui.jsx';
import './avatar-editor.css';

export function AvatarEditor({kind='profile',target,refresh,onSaved,onCancel}){
  const [file,setFile]=useState(null),[preview,setPreview]=useState(''),[remove,setRemove]=useState(false);
  const [revision,setRevision]=useState(Number(target.avatar_revision||0)),[preparing,setPreparing]=useState(false);
  const [busy,setBusy]=useState(false),[committed,setCommitted]=useState(false),[error,setError]=useState(''),[stale,setStale]=useState(false);
  const selection=useRef(0),lock=useRef(false);
  useEffect(()=>()=>{selection.current++;},[]);
  useEffect(()=>{
    if(!file){setPreview('');return;}
    const url=URL.createObjectURL(file);setPreview(url);return ()=>URL.revokeObjectURL(url);
  },[file]);
  async function choose(attachment){
    const turn=++selection.current;setFile(null);setError('');setStale(false);setCommitted(false);setPreparing(Boolean(attachment));
    if(!attachment)return;
    setRemove(false);
    try{
      const prepared=await prepareCameraPhoto(attachment,avatarImageLimit,{normalize:true});
      if(selection.current===turn)setFile(prepared.file);
    }catch(e){if(selection.current===turn)setError(e.message);}
    finally{if(selection.current===turn)setPreparing(false);}
  }
  function clearSelection(){
    selection.current++;setFile(null);setPreparing(false);setError('');setStale(false);setCommitted(false);setRemove(false);
  }
  async function reload(){
    if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{const fresh=await refresh();if(!fresh)throw Error('Не удалось обновить данные. Попробуйте ещё раз.');onCancel?.();}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  async function save(event){
    event.preventDefault();if(lock.current||preparing||(!file&&!remove))return;
    lock.current=true;setBusy(true);setError('');setStale(false);
    const turn=selection.current,form=new FormData();form.set('kind',kind);form.set('version',String(revision));
    if(kind==='group')form.set('id',target.id);
    if(file)form.set('file',file);else form.set('remove','1');
    try{
      const result=await sendCompatiblePhotoForm(form,body=>api('avatar',body),avatarImageLimit,{current:()=>selection.current===turn,onCopy:setFile});
      if(!Number.isSafeInteger(result.version)||result.version<revision)throw Error('Сервер не подтвердил сохранение. Попробуйте ещё раз.');
      setRevision(result.version);setCommitted(true);
      try{
        const fresh=await refresh();if(!fresh)throw Error('Не удалось обновить экран.');
        await onSaved?.(result);
      }catch(e){setError('Фотография сохранена, но экран не обновился. Нажмите «Проверить и обновить».');}
    }catch(e){setStale(e.status===409);setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const name=target.name||target.title,hasCurrent=Number(target.avatar_version)>0;
  return <form className="avatar-editor" onSubmit={save} aria-label={kind==='group'?'Фотография группы':'Фотография профиля'}>
    <div className="avatar-editor-main">
      <Avatar className="avatar-editor-preview" name={name} kind={kind} id={!file&&!remove?target.id:null} version={target.avatar_version} src={file?preview:''}/>
      <div className="avatar-editor-copy"><strong>{kind==='group'?'Фотография группы':'Моя фотография'}</strong><small>JPEG, PNG, WebP или HEIC · до {bytesLabel(avatarImageLimit)} после подготовки</small>
        <label className="button secondary avatar-choose"><ImagePlus size={17}/>{file||hasCurrent?'Заменить фотографию':'Выбрать фотографию'}<input type="file" accept="image/*" aria-label={kind==='group'?'Выбрать фотографию группы':'Выбрать фотографию профиля'} disabled={busy} onChange={e=>{const picked=e.target.files?.[0];e.target.value='';if(picked)choose(picked);}}/></label>
      </div>
    </div>
    {!remove&&(preview||hasCurrent)&&<PhotoPreview src={preview||'/api/avatar/'+kind+'?'+new URLSearchParams({id:target.id,v:String(target.avatar_version)})} name={kind==='group'?'Фото группы':'Фото профиля'}><span className="button secondary">Посмотреть фото</span></PhotoPreview>}
    {preparing&&<p role="status">Подготавливаем фотографию…</p>}
    {!onCancel&&(file||preparing)&&<button type="button" className="text-button" disabled={busy} onClick={clearSelection}><X size={16}/>Отменить выбор</button>}
    {!file&&!preparing&&hasCurrent&&<button type="button" className="text-button danger" disabled={busy} onClick={()=>{setRemove(value=>!value);setCommitted(false);setStale(false);setError('');}}><Trash2 size={16}/>{remove?'Оставить фотографию':'Удалить фотографию'}</button>}
    {remove&&<p className="muted">После сохранения вместо фотографии будут показаны инициалы.</p>}
    <FormError message={error}/>
    {stale&&!committed&&<button type="button" className="text-button" disabled={busy} onClick={reload}>Открыть актуальные данные</button>}
    {(onCancel||kind!=='group'||file||remove||committed)&&<div className="button-row"><button className="button primary" disabled={busy||preparing||!file&&!remove}>{busy?'Сохраняем…':committed?'Проверить и обновить':'Сохранить фотографию'}</button>
      {onCancel&&<button type="button" className="button secondary" disabled={busy} onClick={onCancel}>Отмена</button>}</div>}
  </form>;
}
