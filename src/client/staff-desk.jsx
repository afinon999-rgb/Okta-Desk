import {sendCompatiblePhotoForm} from './compatible-photo.js';
import {PhotoPreview} from './photo-viewer.jsx';
import {prepareUploadFile,clipboardMediaFiles} from './upload-file.js';
import {uploadChunks,cancelFileUploads,forgetFileUploads,progressText} from './chunk-upload.js';
import React,{useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Bell,Check,ChevronRight,Clock3,ImagePlus,Inbox,NotebookPen,Paperclip,Play,Plus,RefreshCw,RotateCcw,Trash2,X} from 'lucide-react';
import {api,Dialog,Empty,Filters,FormError,IconButton,MetaTime,SaveButton,useSubmit} from './ui.jsx';
import {Select} from './choice-field.jsx';
import {returnFromDetail} from './navigation.js';
import {DateInput} from './date-input.jsx';
import {cafeDay,plural,taskUnix} from '../shared.js';
import {bytesLabel,fileType,formats} from '../collections.js';
import {canHandleReports} from '../roles.js';
import {canCreateReport,reportMultipartLimit,reportBundleLimit,reportFileCount,reportImageLimit,reportVideoLimit,reportStatuses,recordingNames} from '../support.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {mergeMessages} from './refresh.js';

function useList(path,cursorKey,nextKey,conversation=false){
  const [state,setState]=useState({}),generation=useRef(0),request=useRef(null);
  const load=useCallback(async(cursor=null,changedId=null)=>{
    const turn=++generation.current;
    setState(old=>{
      const current=old.path===path?old:{items:[]};
      const items=changedId?current.items.filter(item=>item.id!==changedId):current.items;
      return {...current,items,path,busy:true,error:''};
    });
    try{
      request.current?.abort();request.current=new AbortController();
      const data=await api(path+(cursor===null?'':(path.includes('?')?'&':'?')+cursorKey+'='+cursor),undefined,request.current.signal);
      if(turn!==generation.current)return;
      setState(old=>{
        let items=data.items,next=data[nextKey];
        if(conversation){
          // Keep the loaded prefix only when the first page still overlaps it.
          const overlaps=items.length>0&&old.items.at(-1)?.seq>=items[0].seq;
          if(cursor!==null||next!=null&&overlaps){
            items=mergeMessages(old.items,items);
            if(cursor===null)next=old.next;
          }
        }else if(cursor!==null){
          items=[...new Map([...old.items,...items].map(item=>[item.id,item])).values()];
        }
        return {path,items,next,cleanup:data.cleanup,busy:false,error:''};
      });
    }catch(e){
      if(turn!==generation.current)return;
      const unavailable=[401,403,404,409].includes(e.status);
      setState(old=>({...(unavailable?{path,items:[]}:old),busy:false,error:e.message,retryCursor:unavailable?null:cursor}));
    }
  },[path,cursorKey,nextKey,conversation]);
  useEffect(()=>{load();return ()=>{generation.current++;request.current?.abort();};},[load]);
  return {...(state.path===path?state:{items:[],busy:true}),load};
}
function ListFooter({page,moreLabel='Показать ещё'}){
  return <><FormError message={page.error}/>{page.busy&&<p role="status" className="muted">Загрузка…</p>}
    {page.error?<button className="button secondary" onClick={()=>page.load(page.retryCursor)}>Повторить</button>:
      page.next!=null&&<button className="button secondary" disabled={page.busy} onClick={()=>page.load(page.next)}>{moreLabel}</button>}</>;
}
const reportAttachmentUrl=(id,file,workspace)=>'/api/support/attachment?'+new URLSearchParams({id,file,workspace});
const attachmentCountError='Можно приложить до десяти файлов.';
const attachmentBytes=size=>bytesLabel(size).replace(/ МБ$/,' МиБ').replace(/ КБ$/,' КиБ');
const attachmentSizeError='На одну отправку доступно 282 МиБ.';
function SavedRecording({src,label}){
  const player=useRef(null),[opened,setOpened]=useState(false),[error,setError]=useState('');
  const failed='Не удалось воспроизвести запись.';
  function play(){
    const video=player.current;
    setError('');setOpened(true);
    // Assign the URL and start playback within the tap, also in mobile Safari.
    video.hidden=false;video.src=src;
    video.play().catch(e=>{if(e.name!=='AbortError'&&e.name!=='NotAllowedError')setError(failed);});
  }
  useEffect(()=>{
    const video=player.current;
    return ()=>{if(video.hasAttribute('src')){video.pause();video.removeAttribute('src');video.load();}};
  },[]);
  return <><FormError message={error}/>
    {(!opened||error)&&<button type="button" className="button secondary" onClick={play}><Play size={16} aria-hidden="true"/>{error?'Повторить воспроизведение':'Воспроизвести'} · {label}</button>}
    <video ref={player} hidden={!opened} className="desk-screenshot" controls playsInline preload="metadata" aria-label={label} onError={()=>setError(failed)}/></>;
}
function AttachmentPreview({file,src,mime,label}){
  const [preview,setPreview]=useState('');
  useEffect(()=>{
    if(!file)return;
    const url=URL.createObjectURL(file);setPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  const source=src||preview;
  if(!source)return null;
  if(mime.startsWith('video/')){
    if(src)return <SavedRecording src={src} label={label}/>;
    return <video className="desk-screenshot" controls playsInline preload="metadata" aria-label={label} src={source}/>;
  }
  return <PhotoPreview className="desk-screenshot" loading="lazy" name={label} src={source}/>;
}
// A synchronous lock also covers Escape and a second action before React commits.
function useReportSubmit(save,saved,sharedLock,onBusy){
  const own=useRef(false),alive=useRef(true),lock=sharedLock||own;
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;};},[]);
  async function submit(event){
    event?.preventDefault();if(lock.current)return;
    lock.current=true;setBusy(true);onBusy?.(true);setError('');
    try{const result=await save();if(alive.current)await saved(result);}
    catch(e){if(alive.current)setError(e.message);}
    finally{lock.current=false;if(alive.current){setBusy(false);onBusy?.(false);}}
  }
  return {busy,error,submit,pending:()=>lock.current};
}
async function appendReportMedia(form,files,report,version,setProgress,primaryBytes=0){
  let ordinary=primaryBytes,confirmed=0,staging=false;
  const total=files.reduce((sum,f)=>sum+f.file.size,primaryBytes);
  for(const [index,{id,file}] of files.entries()){
    if(file.size>8*1024*1024||ordinary+file.size>reportMultipartLimit)staging=true;
    if(staging){
      // Keep staged items in one suffix so their order matches the picker.
      const session=await uploadChunks({target:'support',report,version,file:{id,name:file.name,mime:file.type,size:file.size}},file,(n,phase)=>setProgress({text:phase==='checking'?'Проверяем содержимое…':progressText(index+1,files.length,confirmed+n,total),value:Math.round((confirmed+n)*100/total)}));
      form.append('upload_session',session);
    }else{form.append('attachment',file);ordinary+=file.size;}
    confirmed+=file.size;
  }
}
function ReportPhotoPicker({count,disabled,add,label}){
  return <div className="desk-attachment"><label><ImagePlus size={21}/><span>Добавить фото или скриншоты
    <small>{count} из 10 · до 4 МиБ за фото после подготовки. Скройте лишние личные данные.</small></span>
    <input type="file" multiple accept="image/*" aria-label={label} disabled={disabled} onChange={e=>{const files=Array.from(e.target.files);e.target.value='';if(files.length)add(files);}}/></label></div>;
}
function ReportEditor({item,workspace,close,saved}){
  const [id]=useState(()=>item?.id||crypto.randomUUID()),[description,setDescription]=useState(item?.description||'');
  const [file,setFile]=useState(null),[fileError,setFileError]=useState(''),[removeImage,setRemoveImage]=useState(false);
  const [extras,setExtras]=useState([]),[removed,setRemoved]=useState([]),[adding,setAdding]=useState(false),[extraError,setExtraError]=useState('');
  const [operation]=useState(()=>crypto.randomUUID()),addLock=useRef(false),pasteLock=useRef(false);
  const [progress,setProgress]=useState(null),activeFiles=useRef([]);activeFiles.current=extras;
  useEffect(()=>()=>{for(const item of activeFiles.current)cancelFileUploads(item.file);},[]);
  const existing=(item?.attachments||[]).filter(f=>!removed.includes(f.id));
  const selection=useRef(0),[preparing,setPreparing]=useState(false),[preview,setPreview]=useState('');
  const editorAlive=useRef(true);
  useEffect(()=>{editorAlive.current=true;return()=>{editorAlive.current=false;selection.current++;};},[]);
  useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return ()=>URL.revokeObjectURL(url);},[file]);
  const {busy,error,submit,pending}=useReportSubmit(async()=>{
    if(fileError||extraError)throw Error(fileError||extraError);
    if(preparing||adding||pasteLock.current)throw Error('Дождитесь подготовки файлов.');
    const turn=selection.current,form=new FormData();form.set('id',id);form.set('description',description.trim());
    if(item)form.set('version',String(item.version));
    if(file)form.set('file',file);else if(removeImage)form.set('remove_image','1');
    const bundle=extras.length>0||removed.length>0||Boolean(file&&existing.length);
    if(bundle){
      form.set('operation',operation);
      await appendReportMedia(form,extras,id,item?.version||0,setProgress,file?.size);
      for(const fileId of removed)form.append('remove_attachment',fileId);
    }
    setProgress({value:100});
    try{const result=await sendCompatiblePhotoForm(form,body=>api((item?'support/edit':'support')+(bundle?'?media=1':''),body),reportImageLimit,{current:()=>editorAlive.current&&selection.current===turn,onCopy:setFile});for(const f of extras)forgetFileUploads(f.file);return result;}finally{setProgress(null);}
  },saved);
  async function choose(attachment){
    if(pending()||!attachment||addLock.current)return;
    const turn=++selection.current;
    setFileError('');setExtraError('');setPreparing(true);
    try{
      if(existing.length+extras.length+1>reportFileCount)throw Error(attachmentCountError);
      const prepared=await prepareCameraPhoto(attachment,reportImageLimit,{normalize:true});
      if(extras.reduce((bytes,f)=>bytes+f.file.size,prepared.file.size)>reportBundleLimit)throw Error(attachmentSizeError);
      if(selection.current===turn){setFile(prepared.file);setRemoveImage(false);}
    }catch(error){
      if(selection.current===turn)setFileError(error.message);
    }finally{
      if(selection.current===turn)setPreparing(false);
    }
  }
  function clearImage(){
    if(pending())return;
    selection.current++;setFile(null);setFileError('');setExtraError('');setPreparing(false);setRemoveImage(Boolean(item?.has_image));
  }
  async function addAttachments(selected){
    if(pending()||addLock.current||preparing||!selected.length)return;
    addLock.current=true;setAdding(true);setExtraError('');
    try{
      const primary=Boolean(file||item?.has_image&&!removeImage);
      if(existing.length+extras.length+selected.length+Number(primary)>reportFileCount)throw Error(attachmentCountError);
      const next=[];
      for(const source of selected){
        const {file:raw,mime:type}=await prepareUploadFile(source),video=type?.startsWith('video/');
        if(video&&(!Object.hasOwn(recordingNames,type)||!raw.size||raw.size>reportVideoLimit))throw Error('Выберите другую запись MP4, MOV или WebM до 250 МиБ.');
        const prepared=video?(raw.type===type?raw:new File([raw],recordingNames[type],{type})):(await prepareCameraPhoto(raw,reportImageLimit,{normalize:true})).file;
        next.push({id:crypto.randomUUID(),file:prepared});
      }
      if([...extras,...next].reduce((n,f)=>n+f.file.size,file?.size||0)>reportBundleLimit)throw Error(attachmentSizeError);
      setExtras(old=>[...old,...next]);
    }catch(e){setExtraError(e.message);}finally{addLock.current=false;setAdding(false);}
  }
  async function pasteImage(event){
    if(pending()||adding||preparing||pasteLock.current)return;
    const clipboard=event.clipboardData;
    let files=Array.from(clipboard?.files||[]);
    if(!files.length)files=Array.from(clipboard?.items||[]).filter(i=>i.kind==='file').map(i=>i.getAsFile()).filter(Boolean);
    if(!files.length)return;
    // Native text paste remains intact while unknown MIME is checked by signature.
    const turn=selection.current;pasteLock.current=true;setAdding(true);
    try{
      const images=await clipboardMediaFiles(files);
      if(selection.current!==turn||!images.length)return;
      setExtraError('');
      if(images.length===1&&images[0].type.startsWith('image/')&&!file&&(!item?.has_image||removeImage))await choose(images[0]);
      else await addAttachments(images);
    }catch(error){if(editorAlive.current&&selection.current===turn)setExtraError(error.message);}
    finally{pasteLock.current=false;if(editorAlive.current)setAdding(false);}
  }
  const existingImage=Boolean(item?.has_image)&&!file&&!removeImage;
  const primary=Boolean(file||existingImage),uploadBusy=busy||adding||preparing;
  const firstLabel=primary&&(existing.length||extras.length)?'Скриншот 1':'';
  function restoreAttachments(restorePrimary){
    if(pending())return;
    const count=restorePrimary?existing.length+extras.length+1:(item?.attachments?.length||0)+extras.length+Number(primary);
    if(count>reportFileCount){setExtraError(attachmentCountError);return;}
    setExtraError('');setFileError('');
    if(restorePrimary)setRemoveImage(false);else setRemoved([]);
  }
  return <Dialog busy={uploadBusy} title={item?'Редактировать обращение':'Сообщить о проблеме'} onPaste={pasteImage} onClose={()=>{if(!pending()&&!adding&&!preparing&&!pasteLock.current)close();}}><form className="form staff-desk-form" onSubmit={submit}>
    <label className="field"><span>Что произошло?</span><textarea disabled={busy} required rows={8} maxLength={3000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Что вы делали и что увидели на экране?"/></label>
    <ReportPhotoPicker count={existing.length+extras.length+Number(primary)} label={primary?'Добавить фото или скриншоты':'Скриншот'} disabled={uploadBusy} add={files=>!primary&&files.length===1?choose(files[0]):addAttachments(files)}/>
    {(primary||preparing)&&<div className="desk-attachment"><label><ImagePlus size={21}/><span>{firstLabel?'Заменить скриншот 1':'Заменить скриншот'}</span><input type="file" accept="image/*" aria-label="Скриншот" disabled={uploadBusy} onChange={e=>{const attachment=e.target.files[0];e.target.value='';if(attachment)choose(attachment);}}/></label>
      <IconButton icon={X} label={firstLabel?'Убрать фото 1':'Убрать скриншот'} disabled={busy||adding} onClick={clearImage}/></div>}
    {preparing&&<p role="status">Подготавливаем фото…</p>}
    {file&&preview&&<PhotoPreview className="desk-screenshot" name={firstLabel||'Выбранный скриншот'} src={preview}/>}
    {existingImage&&<PhotoPreview className="desk-screenshot" name={firstLabel||'Текущий скриншот'} src={'/api/support/image?id='+encodeURIComponent(id)+'&workspace='+encodeURIComponent(workspace)+'&version='+item.version}/>}
    {removeImage&&<p className="muted">Скриншот будет удалён. <button type="button" className="button secondary" disabled={uploadBusy} onClick={()=>restoreAttachments(true)}>Оставить прежний</button></p>}
    <div className="desk-attachment"><label><Play size={21} aria-hidden="true"/><span>Добавить видео<small>Видео MP4, MOV или WebM до 250 МиБ. Здесь также можно добавить дополнительные фото. До 10 файлов и 282 МиБ за отправку.</small></span><input aria-label="Добавить вложения" type="file" accept="image/*,video/mp4,video/webm,video/quicktime,.jfif,.mov,.m4v,.mp4,.webm" multiple disabled={busy||adding||preparing} onChange={e=>{const files=Array.from(e.target.files);e.target.value='';addAttachments(files);}}/></label></div>
    {adding&&<p role="status">Подготавливаем вложения…</p>}
    {(fileError||extraError)&&<div><FormError message={fileError||extraError}/><button type="button" className="button secondary" onClick={()=>{setFileError('');setExtraError('');}}>{primary||existing.length||extras.length?'Оставить выбранные файлы':'Продолжить без вложений'}</button></div>}
    <div className="report-strip">{[...existing,...extras].map((record,i)=>{
      const number=i+1+Number(primary),mime=record.file?.type||record.mime,label=(mime.startsWith('video/')?'Запись экрана ':'Скриншот ')+number;
      return <div key={record.id} className="report-media-item"><AttachmentPreview file={record.file} src={record.file?'':reportAttachmentUrl(id,record.id,workspace)} mime={mime} label={label}/>
        <div><small>{label} · {attachmentBytes(record.file?.size||record.size)}</small><IconButton icon={X} label={mime.startsWith('video/')?'Убрать '+label:'Убрать фото '+number} disabled={uploadBusy} onClick={()=>{setExtraError('');if(record.file){cancelFileUploads(record.file);setExtras(old=>old.filter(f=>f.id!==record.id));}else setRemoved(old=>[...old,record.id]);}}/></div></div>;
    })}</div>
    {removed.length>0&&<button type="button" className="button secondary" disabled={uploadBusy} onClick={()=>restoreAttachments(false)}>Восстановить убранные вложения</button>}
    <p className="muted">{item?'Статус, ответ специалиста и переписка сохранятся.':'Обращение получат владелец и технический специалист.'}</p>
    {busy&&progress&&<div className="upload-progress" role="status">{progress.text&&<span>{progress.text}</span>}<progress aria-label={progress.text||'Сохранение обращения'} max={100} value={progress.value}/></div>}
    <FormError message={error}/><SaveButton busy={busy} disabled={!description.trim()||preparing||adding||Boolean(fileError||extraError)}>{error&&extras.some(f=>f.file.type.startsWith('video/'))?'Повторить загрузку':item?'Сохранить изменения':'Отправить обращение'}</SaveButton>
  </form></Dialog>;
}
function ReportFeedback({item,saved,reopen=false,cancel,lock,onBusy,blocked=false}){
  const [needsWork,setNeedsWork]=useState(reopen),[note,setNote]=useState('');
  const [pictures,setPictures]=useState([]),[adding,setAdding]=useState(false),[issue,setIssue]=useState(''),[progress,setProgress]=useState(null);
  const [operation]=useState(()=>crypto.randomUUID()),files=useRef([]),loading=useRef(false);
  files.current=pictures;
  useEffect(()=>()=>{for(const f of files.current)cancelFileUploads(f.file);},[]);
  const {busy,error,submit,pending}=useReportSubmit(async()=>{
    if(loading.current)throw Error('Дождитесь подготовки фото.');
    if(!needsWork||!pictures.length)return api('support/feedback',{id:item.id,version:item.version,accepted:!needsWork,feedback:note,...reopen&&{reopen}});
    const form=new FormData();
    form.set('operation',operation);form.set('id',item.id);form.set('version',String(item.version));form.set('feedback',note.trim());
    if(reopen)form.set('reopen','1');
    try{
      await appendReportMedia(form,pictures,item.id,item.version,setProgress);
      const result=await api('support/feedback?media=1',form);
      for(const f of pictures)forgetFileUploads(f.file);
      return result;
    }finally{setProgress(null);}
  },
    ()=>saved(reopen?'Обращение возвращено в работу':needsWork?'Замечание отправлено':'Исправление подтверждено'),lock,onBusy);
  async function addPhotos(selected){
    if(loading.current||pending()||blocked)return;
    loading.current=true;setAdding(true);setIssue('');
    try{
      if(pictures.length+selected.length>reportFileCount)throw Error(attachmentCountError);
      const additions=[];
      for(const photo of selected){
        const {file}=await prepareCameraPhoto(photo,reportImageLimit,{normalize:true});
        additions.push({id:crypto.randomUUID(),file});
      }
      setPictures(old=>old.concat(additions));
    }catch(error){setIssue(error.message);}finally{loading.current=false;setAdding(false);}
  }
  return <form className="form" onSubmit={submit} onPaste={e=>{if(needsWork&&e.clipboardData?.files?.length)addPhotos(Array.from(e.clipboardData.files));}}><strong>{reopen?'Почему нужно вернуть обращение в работу?':'Как работает исправление?'}</strong>
    {!needsWork&&item.workspace==='brew'&&<p>После подтверждения обращение, переписка и все вложения будут удалены без возможности восстановления.</p>}
    {needsWork&&<label className="field"><span>Что ещё нужно исправить?</span><textarea disabled={busy||blocked} required maxLength={1500} value={note} onChange={e=>setNote(e.target.value)}/></label>}
    {needsWork&&<>
      <ReportPhotoPicker label="Добавить фото или скриншоты" count={pictures.length} disabled={busy||blocked||adding} add={addPhotos}/>
      <div className="report-strip">{pictures.map(({file,id},i)=><div className="report-media-item" key={id}>
        <AttachmentPreview file={file} mime={file.type} label={'Фото '+(i+1)}/>
        <div><small>Фото {i+1}</small><IconButton icon={X} label={'Убрать фото '+(i+1)} disabled={busy||blocked||adding} onClick={()=>{cancelFileUploads(file);setIssue('');setPictures(old=>old.filter(f=>f.id!==id));}}/></div>
      </div>)}</div>
      {adding&&<p role="status">Подготавливаем фото…</p>}
      {progress&&<p role="status">{progress.text}</p>}
      <FormError message={issue}/>
    </>}
    <FormError message={error}/><div className="button-row">
      <SaveButton busy={busy} disabled={blocked||adding||needsWork&&!note.trim()}>{reopen?'Отправить на доработку':needsWork?'Отправить замечание':'Всё работает — закрыть обращение'}</SaveButton>
      <button type="button" className="button secondary" disabled={busy||blocked} onClick={()=>{if(!pending()){if(!adding){if(reopen)cancel();else setNeedsWork(!needsWork);}}}}>{needsWork?'Назад':'Проблема осталась'}</button>
    </div></form>;
}
function ReportConversation({id,lock,onBusy,blocked=false}){
  const page=useList('support/messages?id='+encodeURIComponent(id),'before','before',true);
  const [draft,setDraft]=useState('');
  const pending=useRef(null),history=useRef(null),position=useRef({}),sent=useRef(false);
  const {busy,error,submit}=useReportSubmit(()=>{
    const body=draft.trim();
    if(pending.current?.body!==body)pending.current={body,token:crypto.randomUUID()};
    return api('support/messages',{id,...pending.current});
  },()=>{setDraft('');pending.current=null;sent.current=true;void page.load();},lock,onBusy);
  const messages=page.items,first=messages[0]?.seq,latest=messages.at(-1)?.seq;
  function rememberPosition(el){
    position.current={first,latest,top:el.scrollTop,height:el.scrollHeight,atEnd:el.scrollHeight-el.scrollTop-el.clientHeight<24};
  }
  useLayoutEffect(()=>{
    const el=history.current,previous=position.current;
    if(!el){position.current={};return;}
    // Keep at least one full message visible, even when it wraps after a
    // resize. Longer histories retain their own pagination and scroll anchor.
    function fit(){
      let tallest=0;
      for(const row of el.children)tallest=Math.max(tallest,row.offsetHeight);
      el.style.setProperty('--message-height',tallest+'px');
    }
    fit();
    if(previous.latest===undefined||first>previous.latest||latest!==previous.latest&&(sent.current||previous.atEnd))el.scrollTop=el.scrollHeight;
    else if(first<previous.first)el.scrollTop=previous.top+el.scrollHeight-previous.height;
    sent.current=false;rememberPosition(el);
    let frame;
    const observer=new ResizeObserver(()=>{
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(()=>{
        fit();
        if(position.current.atEnd)el.scrollTop=el.scrollHeight;
        rememberPosition(el);
      });
    });
    for(const row of el.children)observer.observe(row);
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);};
  },[first,latest]);
  return <section className="desk-conversation" aria-label="Переписка по обращению">
    <header className="section-heading"><h3>Переписка</h3><IconButton icon={RefreshCw} label="Обновить переписку" disabled={page.busy} onClick={()=>page.load()}/></header>
    <ListFooter page={page} moreLabel="Предыдущие сообщения"/>
    {messages.length>0&&<ol ref={history} onScroll={e=>rememberPosition(e.currentTarget)} aria-label="Сообщения по обращению">{messages.map(message=><li key={message.seq} className={message.own?'own':''}>
      <small>{message.own?'Вы':message.side==='author'?'Автор обращения':'Специалист'} · <MetaTime at={message.created_at}/></small>
      <p className="desk-verbatim">{message.body}</p>
    </li>)}</ol>}
    <form className="form" onSubmit={submit}>
      <ReportReply conversation disabled={busy||blocked} value={draft} onChange={setDraft}/>
      <FormError message={error}/><SaveButton busy={busy} disabled={blocked||!draft.trim()}>Отправить сообщение</SaveButton>
    </form>
  </section>;
}
function reportStatusText(item){
  if(item.status==='in_progress'&&item.verification==='waiting')return item.own_report?'Ждёт вашей проверки':'На проверке у автора';
  if(item.status==='in_progress'&&item.verification==='needs_work')return 'На доработке';
  return reportStatuses[item.status];
}
function ReportFilesCount({item}){
  const count=Number(Boolean(item.has_image))+(item.attachments?.length||0)+(item.feedback_files||[]).reduce((n,g)=>n+g.files.length,0);
  return count>0&&<span className="desk-file-count"><Paperclip size={14} aria-hidden="true"/>{count} {plural(count,['вложение','вложения','вложений'])}</span>;
}
// Grow the reply inside the scrolling dialog, including on WebKit versions
// without field-sizing. ResizeObserver only reacts to changes in line width.
function ReportReply({disabled,value,onChange,conversation=false}){
  const field=useRef(null);
  useLayoutEffect(()=>{
    const input=field.current,dialog=input.closest('.dialog');
    const fit=()=>{
      if(!input.isConnected)return;
      const top=dialog?.scrollTop;
      input.style.height='auto';
      input.style.height=(input.scrollHeight+input.offsetHeight-input.clientHeight)+'px';
      if(dialog&&dialog.scrollTop!==top)dialog.scrollTop=top;
    };
    fit();
    let width=input.clientWidth,frame;
    const observer=new ResizeObserver(()=>{
      if(width===input.clientWidth)return;
      width=input.clientWidth;
      cancelAnimationFrame(frame);
      frame=requestAnimationFrame(fit);
    });
    observer.observe(input);
    document.fonts?.addEventListener('loadingdone',fit);
    return ()=>{observer.disconnect();cancelAnimationFrame(frame);document.fonts?.removeEventListener('loadingdone',fit);};
  },[value]);
  return <label className="field"><span>{conversation?'Сообщение по обращению':'Ответ сотруднику'}</span><textarea className="report-reply" ref={field}
    required={conversation} disabled={disabled} rows={conversation?2:3} maxLength={2000} value={value} onChange={event=>onChange(event.target.value)}/></label>;
}
function ReportDetail({item,viewer,close,saved}){
  const review=canHandleReports(viewer),[status,setStatus]=useState(item.status),[response,setResponse]=useState(item.response),[image,setImage]=useState(false),[mediaOpen,setMediaOpen]=useState(false);
  const [confirm,setConfirm]=useState(false),[reopen,setReopen]=useState(false),[editing,setEditing]=useState(false);
  const lock=useRef(false),[feedbackBusy,setFeedbackBusy]=useState(false);
  const pending=['waiting','needs_work'].includes(item.verification);
  const ownerOverride=Boolean(viewer.is_owner)&&pending&&status!=='in_progress'&&status!==item.status;
  const {busy,error,submit}=useReportSubmit(()=>api('support/update',{id:item.id,version:item.version,status,response,
    request_confirmation:confirm&&status==='in_progress',...(ownerOverride&&{owner_override:true})}),()=>saved(confirm&&status==='in_progress'?'Автору отправлен запрос на проверку':
      status!==item.status?'Статус обращения обновлён':response!==item.response?'Ответ сохранён':'Обращение сохранено'),lock);
  if(editing)return <ReportEditor item={item} workspace={viewer.active_format} close={()=>setEditing(false)} saved={()=>saved('Обращение обновлено')}/>;
  return <Dialog busy={busy||feedbackBusy} title={'Обращение №'+item.seq} onClose={()=>{if(!lock.current)close();}}><div className="staff-desk-form">
    <span className={'desk-status '+item.status}>{reportStatusText(item)}</span>
    <p className="desk-verbatim muted">Автор · <strong>{item.author_name||'Бывший сотрудник'}</strong></p>
    <p className="desk-verbatim">{item.description}</p>
    {Boolean(item.has_image)&&<>{image?<PhotoPreview className="desk-screenshot" name={item.attachments?.length?'Скриншот 1':'Скриншот к обращению №'+item.seq} src={'/api/support/image?id='+encodeURIComponent(item.id)+'&workspace='+viewer.active_format}/>:<button className="button secondary" onClick={()=>setImage(true)}><Paperclip size={16}/>Посмотреть скриншот{item.attachments?.length?' 1':''}</button>}</>}
    {item.attachments?.length>0&&<details className="report-media-list" onToggle={e=>setMediaOpen(e.currentTarget.open)}><summary>Вложения ({item.attachments.length})</summary>
      {mediaOpen&&item.attachments.map((f,i)=>{
        const label=(f.mime.startsWith('video/')?'Запись экрана ':'Скриншот ')+(i+1+Number(Boolean(item.has_image)));
        return <figure key={f.id}><figcaption>{label} · {attachmentBytes(f.size)}</figcaption><AttachmentPreview src={reportAttachmentUrl(item.id,f.id,viewer.active_format)} mime={f.mime} label={label}/></figure>;
      })}</details>}
    {item.feedback_files?.map(group=><details key={group.version} className="report-media-list">
      <summary>Фото к замечанию · <MetaTime at={group.created_at}/> ({group.files.length})</summary>
      <p className="desk-verbatim">{group.note}</p>
      <div className="report-strip">{group.files.map((file,i)=><div className="report-media-item" key={file.id}>
        <AttachmentPreview src={reportAttachmentUrl(item.id,file.id,viewer.active_format)} mime={file.mime} label={'Фото '+(i+1)}/><small>Фото {i+1}</small>
      </div>)}</div></details>)}
    {item.feedback&&<div className="desk-response"><strong>Последнее замечание сотрудника</strong><p className="desk-verbatim">{item.feedback}</p></div>}
    {Boolean(item.own_report)&&<button type="button" className="button secondary" disabled={busy||feedbackBusy} onClick={()=>{if(!lock.current)setEditing(true);}}>Редактировать обращение</button>}
    {review?<form className="form" onSubmit={submit}><label className="field"><span>Статус</span><Select disabled={busy||feedbackBusy} value={status} onChange={e=>setStatus(e.target.value)}>{Object.entries(reportStatuses).map(([key,title])=><option key={key} value={key} disabled={!viewer.is_owner&&pending&&key!=='in_progress'&&key!==item.status}>{title}</option>)}</Select></label>
      {status==='resolved'&&item.workspace==='brew'&&<p>При следующей очистке обращение, переписка и вложения будут удалены без возможности восстановления.</p>}
      {ownerOverride&&!(status==='resolved'&&item.workspace==='brew')&&<p className="muted">{status==='resolved'?'Вы закрываете обращение вручную. Автор сможет вернуть его в работу.':'После сохранения обращение вернётся в очередь новых.'}</p>}
      <ReportReply disabled={busy||feedbackBusy} value={response} onChange={setResponse}/>
      {status==='in_progress'&&<label><input disabled={busy||feedbackBusy} type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Попросить автора проверить исправление</label>}
      <FormError message={error}/><SaveButton busy={busy} disabled={feedbackBusy}>Сохранить</SaveButton></form>:item.response&&<div className="desk-response"><strong>Ответ специалиста</strong><p className="desk-verbatim">{item.response}</p></div>}
    {Boolean(item.own_report)&&item.status==='in_progress'&&item.verification==='waiting'&&<ReportFeedback item={item} saved={saved} lock={lock} onBusy={setFeedbackBusy} blocked={busy||feedbackBusy}/>}
    {item.verification==='confirmed'&&<p role="status">Автор подтвердил исправление.</p>}
    {Boolean(item.own_report)&&item.status==='resolved'&&(reopen?
      <ReportFeedback item={item} saved={saved} lock={lock} onBusy={setFeedbackBusy} blocked={busy||feedbackBusy} reopen cancel={()=>setReopen(false)}/>:
      <button type="button" className="button secondary" disabled={busy||feedbackBusy} onClick={()=>{if(!lock.current)setReopen(true);}}>Вернуть обращение в работу</button>)}
    <ReportConversation id={item.id} lock={lock} onBusy={setFeedbackBusy} blocked={busy||feedbackBusy}/>
  </div></Dialog>;
}
export function Support({viewer,onActivity}){
  const review=canHandleReports(viewer),[filter,setFilter]=useState(''),[modal,setModal]=useState(null),[notice,setNotice]=useState('');
  const query=filter==='waiting'?'?verification=waiting':filter?'?status='+filter:'';
  const page=useList('support'+query,'before','before');
  function saved(message){setNotice(message);setModal(null);page.load(null,modal?.id);onActivity?.();}
  return <section className="desk-work"><div className="desk-actions"><div><h2>{review?'Очередь обращений':'Мои обращения'}</h2></div>{canCreateReport(viewer)&&<button className="button primary" onClick={()=>{setNotice('');setModal('new');}}><Plus size={17}/>Новое обращение</button>}</div>
    <div className="desk-list-tools"><Filters label="Статус обращения" items={Object.entries({'':'Все',...reportStatuses,waiting:'Ждут подтверждения'})} value={filter} setValue={value=>{setNotice('');setFilter(value);}}/><IconButton icon={RefreshCw} label="Обновить обращения" disabled={page.busy} onClick={()=>{setNotice('');page.load();}}/></div>
    {page.cleanup&&!page.busy&&!page.error&&<p className="muted" role="status">{page.cleanup.pending_files?'Вложений Окта-Брю ожидают удаления: '+page.cleanup.pending_files:page.items.some(item=>item.workspace==='brew')?'Решённые обращения Окта-Брю ожидают очистки.':'В очереди удаления вложений Окта-Брю 0 файлов.'}</p>}
    {notice&&<p role="status" className="desk-notice">{notice}</p>}
    {page.items?.length>0&&<ul className="desk-records">{page.items.map(item=><li key={item.id}><button className="desk-record" onClick={()=>{setNotice('');setModal(item);}}>
      <span><small>№{item.seq} · {review?item.author_name+' · '+formats[item.workspace]:<MetaTime at={item.created_at}/>}</small><strong>{item.description}</strong>
        <span className={'desk-status '+item.status}>{reportStatusText(item)}</span> <ReportFilesCount item={item}/>{review&&Boolean(item.author_replied)&&<span className="desk-status">Автор ответил</span>}</span><ChevronRight size={18}/></button></li>)}</ul>}
    {!page.busy&&!page.error&&!page.items?.length&&<Empty icon={Inbox} title={filter==='waiting'?'Обращений, ожидающих подтверждения, нет':filter?'Обращений с этим статусом нет':'Обращений пока нет'}/>}
    <ListFooter page={page}/>{modal==='new'?canCreateReport(viewer)&&<ReportEditor workspace={viewer.active_format} close={()=>setModal(null)} saved={()=>saved('Обращение отправлено')}/>:modal&&<ReportDetail key={modal.id} item={modal} viewer={viewer} close={()=>setModal(null)} saved={saved}/>}
  </section>;
}
function NoteEditor({item,close,saved}){
  const [id]=useState(()=>item?.id||crypto.randomUUID()),[body,setBody]=useState(item?.body||'');
  const [withDue,setWithDue]=useState(Boolean(item?.due_at)),[day,setDay]=useState(cafeDay(item?.due_at??Date.now()));
  const [time,setTime]=useState(item?.due_at?new Date(item.due_at+10800000).toISOString().slice(11,16):'09:00');
  const {busy,error,submit}=useSubmit(()=>api('notebook',{action:'save',id,version:item?.version||0,body,due_at:withDue?taskUnix(day,time):null}),saved);
  return <Dialog title={item?'Редактировать запись':'Новая запись'} onClose={()=>{if(!busy)close();}}><form className="form staff-desk-form" onSubmit={submit}>
    <label className="field"><span>Моя запись</span><textarea required rows={4} maxLength={3000} value={body} onChange={e=>setBody(e.target.value)} placeholder="Что нужно сделать или запомнить?"/></label>
    <label className="desk-remind"><Bell size={17}/><span>Напомнить мне</span><input type="checkbox" checked={withDue} onChange={e=>setWithDue(e.target.checked)}/></label>
    {withDue&&<div className="desk-datetime"><DateInput label="Дата" value={day} onChange={setDay} required/><label className="field"><span>Время, МСК</span><input required type="time" value={time} onChange={e=>setTime(e.target.value)}/></label></div>}
    <FormError message={error}/><SaveButton busy={busy} disabled={!body.trim()}>Сохранить запись</SaveButton></form></Dialog>;
}
function LinkedNoteEditor({id,close,saved}){
  const [item,setItem]=useState(null),[error,setError]=useState('');
  useEffect(()=>{
    if(id==='new')return;
    let active=true;
    api('notebook?id='+encodeURIComponent(id)).then(result=>{if(active)setItem(result.item);})
      .catch(e=>{if(active)setError(e.message);});
    return ()=>{active=false;};
  },[id]);
  if(id==='new'||item)return <NoteEditor item={item} close={close} saved={saved}/>;
  return <Dialog title="Моя запись" onClose={close}>{error?<FormError message={error}/>:<p role="status">Загружаем запись…</p>}</Dialog>;
}
export function Notebook({onActivity,noteId}){
  const [done,setDone]=useState('0'),[edit,setEdit]=useState(null),[remove,setRemove]=useState(null),[busy,setBusy]=useState(''),[error,setError]=useState('');
  const page=useList('notebook?done='+done,'offset','next');
  const loadVisibleNotes=useRef(page.load);
  useLayoutEffect(()=>{
    loadVisibleNotes.current=page.load;
    return ()=>{loadVisibleNotes.current=null;};
  },[page.load]);
  function refresh(changedId){setError('');setEdit(null);setRemove(null);loadVisibleNotes.current?.(null,changedId);onActivity?.();}
  async function action(item,command){
    if(busy)return;setBusy(item.id);setError('');
    try{await api('notebook',{action:command,id:item.id,version:item.version,...command==='done'&&{done:!item.done}});refresh(item.id);}
    catch(e){setError(e.message);}finally{setBusy('');}
  }
  return <section className="desk-work"><div className="desk-actions"><div><h2>Личные записи</h2><small>Видны только вам</small></div>
    <button className="button primary" onClick={()=>setEdit('new')}><Plus size={17}/>Добавить запись</button></div>
    <div className="desk-list-tools"><Filters label="Записи по состоянию" items={[[ '0','Активные'],['1','Завершённые']]} value={done} setValue={setDone}/><IconButton icon={RefreshCw} label="Обновить записи" onClick={()=>page.load()}/></div>
    {page.items?.length>0&&<ul className="desk-records">{page.items.map(n=><li className="desk-note" key={n.id}>
      <IconButton icon={n.done?RotateCcw:Check} label={n.done?'Вернуть в активные':'Завершить запись'} disabled={Boolean(busy)} onClick={()=>action(n,'done')}/>
      <button className="desk-note-body" onClick={()=>setEdit(n)}><span className="desk-verbatim">{n.body}</span>{n.due_at!=null&&<small className={!n.done&&n.due_at<=Date.now()?'due':''}><Clock3 size={14}/><MetaTime at={n.due_at}/> МСК</small>}</button>
      <IconButton icon={Trash2} label="Удалить запись" onClick={()=>{setError('');setRemove(n);}}/></li>)}</ul>}
    {!page.busy&&!page.error&&!page.items?.length&&<Empty icon={NotebookPen} title={done==='1'?'Завершённых записей пока нет':'Здесь будут ваши заметки и напоминания'}/>}
    {!remove&&<FormError message={error}/>}<ListFooter page={page}/>
    {noteId&&<LinkedNoteEditor key={noteId} id={noteId} close={()=>returnFromDetail('notebook')} saved={()=>{refresh(noteId);returnFromDetail('notebook');}}/>}
    {edit&&<NoteEditor item={edit==='new'?null:edit} close={()=>setEdit(null)} saved={()=>refresh(edit.id)}/>}
    {remove&&<Dialog title="Удалить личную запись?" onClose={()=>{if(!busy)setRemove(null);}}><p className="desk-verbatim">{remove.body}</p><FormError message={error}/><div className="button-row"><button className="button secondary" onClick={()=>setRemove(null)}>Отмена</button><button className="button danger-bg" disabled={Boolean(busy)} onClick={()=>action(remove,'delete')}>Удалить</button></div></Dialog>}
  </section>;
}

export default function StaffDesk({section,viewer,onActivity,noteId}){
  return section==='support'?<Support viewer={viewer} onActivity={onActivity}/>:<Notebook noteId={noteId} onActivity={onActivity}/>;
}
