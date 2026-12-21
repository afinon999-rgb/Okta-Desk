import React,{useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {ImagePlus,LoaderCircle,X} from 'lucide-react';
import {avatarImageLimit,bytesLabel,photoLimit} from '../collections.js';
import {stickers} from '../stickers.js';
import {api,FormError,IconButton} from './ui.jsx';
import {prepareUploadFile} from './upload-file.js';
import {prepareCameraPhoto} from './camera-photo.js';

export function StickerArt({sticker,chat=false}){
  const img=<img className={chat?'chat-sticker sticker-art':'sticker-art'} data-sticker={sticker.id} src={sticker.src} alt={chat?sticker.label:''} decoding="async"/>;
  return sticker.motion?<picture><source media="(prefers-reduced-motion: no-preference)" type="image/webp" srcSet={sticker.motion}/>{img}</picture>:img;
}

export function StickerPalette({onPick,disabled}){
  const [items,setItems]=useState([]),[loaded,setLoaded]=useState(false),[error,setError]=useState('');
  const [draft,setDraft]=useState(null),[busy,setBusy]=useState(false);
  const picker=useRef(null),lock=useRef(false);
  const preview=useMemo(()=>draft?URL.createObjectURL(draft.file):'',[draft?.file]);
  useEffect(()=>()=>{if(preview)URL.revokeObjectURL(preview);},[preview]);
  const load=useCallback(async()=>{
    try{const result=await api('stickers');setItems(result.stickers);setLoaded(true);setError('');}
    catch(e){setError(e.message);}
  },[]);
  useEffect(()=>{load();},[load]);
  async function choose(file){
    if(!file||lock.current)return;
    if(!file.size||file.size>photoLimit){setError('Выберите исходное изображение до '+bytesLabel(photoLimit)+'.');return;}
    const label=file.name.replace(/\.[^.]+$/,'').trim().slice(0,40)||'Мой стикер';
    lock.current=true;setBusy(true);setError('');
    try{
      ({file}=await prepareUploadFile(file));
      if(!['image/png','image/jpeg','image/webp','image/gif'].includes(file.type))throw Error('Выберите изображение PNG, JPEG, GIF или WebP.');
      if(file.type==='image/gif'||file.type==='image/webp'){
        // Canvas normalization keeps only the first frame. Keep these formats intact.
        if(file.size>avatarImageLimit)throw Error('Анимированный стикер должен быть до '+bytesLabel(avatarImageLimit)+'.');
        const source=URL.createObjectURL(file),image=new Image();
        try{image.src=source;await image.decode();if(!image.naturalWidth||!image.naturalHeight)throw Error();}
        catch{throw Error('Браузер не смог открыть эту анимацию. Выберите другой GIF или WebP.');}
        finally{URL.revokeObjectURL(source);}
        setDraft({file,id:crypto.randomUUID(),label});
      }else{
        const prepared=await prepareCameraPhoto(file,avatarImageLimit,{normalize:true});
        setDraft({file:prepared.file,id:crypto.randomUUID(),label});
      }
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function add(){
    if(!draft||lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{
      const form=new FormData();form.set('id',draft.id);form.set('label',draft.label);form.set('file',draft.file,draft.file.name);
      const saved=await api('sticker',form);
      setItems(current=>[saved,...current.filter(item=>item.id!==saved.id)]);setDraft(null);setLoaded(true);
    }catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  async function remove(item){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');
    try{await api('sticker/remove',{id:item.id});setItems(current=>current.filter(existing=>existing.id!==item.id));}
    catch(e){setError(e.message);}
    finally{lock.current=false;setBusy(false);}
  }
  const blocked=disabled||busy;
  return <div className="sticker-library">
    <div className="sticker-section-heading"><strong>Популярные</strong><span>20 анимированных</span></div>
    <div className="sticker-choices" role="group" aria-label="Популярные стикеры">
      {stickers.map(sticker=><button type="button" key={sticker.id} disabled={blocked} aria-label={'Отправить стикер «'+sticker.label+'»'} title={sticker.label} onClick={()=>onPick(sticker)}>
        <StickerArt sticker={sticker}/><span>{sticker.label}</span>
      </button>)}
    </div>
    <div className="custom-sticker-heading"><strong>Мои стикеры</strong><button type="button" className="text-button" disabled={blocked||items.length>=50} onClick={()=>picker.current?.click()}><ImagePlus size={16}/>Добавить</button></div>
    <input ref={picker} type="file" hidden accept="image/png,image/jpeg,image/webp,image/gif" aria-label="Изображение для своего стикера" disabled={busy} onChange={event=>{choose(event.target.files?.[0]);event.target.value='';}}/>
    <p className="custom-sticker-hint">PNG, JPEG, GIF или WebP до 1 МБ. GIF и WebP сохраняют анимацию. Удаление из палитры не меняет отправленные сообщения.</p>
    {draft&&<div className="custom-sticker-draft">
      <img src={preview} alt="Предпросмотр нового стикера"/>
      <input aria-label="Название стикера" maxLength={40} value={draft.label} disabled={busy} onChange={event=>setDraft(current=>({...current,label:event.target.value}))}/>
      <div className="button-row"><button type="button" className="button secondary" disabled={busy} onClick={()=>setDraft(null)}>Отмена</button>
        <button type="button" className="button primary" disabled={busy||!draft.label.trim()} onClick={add}>{busy?'Сохраняем…':'Добавить в палитру'}</button></div>
    </div>}
    <FormError message={error}/>{error&&!loaded&&<button type="button" className="text-button" disabled={busy} onClick={load}>Повторить загрузку</button>}
    {loaded&&!items.length&&!draft&&<p className="muted">Здесь появятся ваши изображения.</p>}
    <div className="sticker-choices custom-sticker-choices" role="group" aria-label="Мои стикеры">
      {items.map(item=><div className="custom-sticker-item" key={item.id}>
        <button type="button" disabled={blocked} aria-label={'Отправить свой стикер «'+item.label+'»'} onClick={()=>onPick({...item,id:'custom:'+item.id})}>
          <img src={item.src} alt="" decoding="async"/><span>{item.label}</span>
        </button>
        <IconButton className="custom-sticker-remove" icon={busy?LoaderCircle:X} label={'Удалить стикер «'+item.label+'» из палитры'} disabled={blocked} onClick={()=>remove(item)}/>
      </div>)}
    </div>
  </div>;
}
