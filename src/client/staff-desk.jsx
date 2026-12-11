import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Bell,Check,ChevronRight,Clock3,ImagePlus,Inbox,NotebookPen,Paperclip,Plus,RefreshCw,RotateCcw,Trash2,X} from 'lucide-react';
import {api,Dialog,Empty,Filters,FormError,IconButton,MetaTime,SaveButton,useSubmit} from './ui.jsx';
import {Select} from './choice-field.jsx';
import {returnFromDetail} from './navigation.js';
import {DateInput} from './date-input.jsx';
import {cafeDay,taskUnix} from '../shared.js';
import {bytesLabel,fileType,formats} from '../collections.js';
import {canHandleReports} from '../roles.js';
import {reportBundleLimit,reportFileCount,reportImageLimit,reportVideoLimit,reportStatuses,recordingNames} from '../support.js';
import {prepareCameraPhoto} from './camera-photo.js';

function useList(path,cursorKey,nextKey){
  const [state,setState]=useState({}),generation=useRef(0);
  const load=useCallback(async(cursor=null)=>{
    const turn=++generation.current;
    setState(old=>({...((old.path===path&&cursor!==null)?old:{items:[]}),path,busy:true,error:''}));
    try{
      const data=await api(path+(cursor===null?'':(path.includes('?')?'&':'?')+cursorKey+'='+cursor));
      if(turn!==generation.current)return;
      setState(old=>({path,items:cursor===null?data.items:[...new Map([...old.items,...data.items].map(item=>[item.id,item])).values()],next:data[nextKey],cleanup:data.cleanup,busy:false,error:''}));
    }catch(e){if(turn===generation.current)setState(old=>({...old,busy:false,error:e.message}));}
  },[path,cursorKey,nextKey]);
  useEffect(()=>{load();return ()=>{generation.current++;};},[load]);
  return {...(state.path===path?state:{items:[],busy:true}),load};
}
function ListFooter({page}){
  return <><FormError message={page.error}/>{page.busy&&<p role="status" className="muted">Загрузка…</p>}
    {page.next!=null&&<button className="button secondary" disabled={page.busy} onClick={()=>page.load(page.next)}>Показать ещё</button>}</>;
}
const reportAttachmentUrl=(id,file,workspace)=>'/api/support/attachment?'+new URLSearchParams({id,file,workspace});
function AttachmentPreview({file,src,mime,label}){
  const [preview,setPreview]=useState('');
  useEffect(()=>{
    if(!file)return;
    const url=URL.createObjectURL(file);setPreview(url);
    return ()=>URL.revokeObjectURL(url);
  },[file]);
  const source=src||preview;
  if(!source)return null;
  return mime.startsWith('video/')?<video className="desk-screenshot" controls playsInline preload="metadata" aria-label={label} src={source}/>:<img className="desk-screenshot" loading="lazy" alt={label} src={source}/>;
}
function ReportEditor({item,workspace,close,saved}){
  const [id]=useState(()=>item?.id||crypto.randomUUID()),[description,setDescription]=useState(item?.description||'');
  const [file,setFile]=useState(null),[fileError,setFileError]=useState(''),[removeImage,setRemoveImage]=useState(false);
  const [extras,setExtras]=useState([]),[removed,setRemoved]=useState([]),[adding,setAdding]=useState(false),[extraError,setExtraError]=useState('');
  const [operation]=useState(()=>crypto.randomUUID()),addLock=useRef(false);
  const existing=(item?.attachments||[]).filter(f=>!removed.includes(f.id));
  const selection=useRef(0),[preparing,setPreparing]=useState(false),[preview,setPreview]=useState('');
  useEffect(()=>()=>{selection.current++;},[]);
  useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return ()=>URL.revokeObjectURL(url);},[file]);
  const {busy,error,submit}=useSubmit(async()=>{
    if(fileError)throw Error(fileError);
    if(preparing||adding)throw Error('Дождитесь подготовки файлов.');
    const form=new FormData();form.set('id',id);form.set('description',description.trim());
    if(item)form.set('version',String(item.version));
    if(file)form.set('file',file);else if(removeImage)form.set('remove_image','1');
    const bundle=extras.length>0||removed.length>0;
    if(bundle){
      form.set('operation',operation);
      for(const f of extras)form.append('attachment',f.file);
      for(const fileId of removed)form.append('remove_attachment',fileId);
    }
    return api((item?'support/edit':'support')+(bundle?'?media=1':''),form);
  },saved);
  async function choose(attachment){
    const turn=++selection.current;
    setFileError('');setFile(null);setPreparing(Boolean(attachment));
    if(!attachment)return;
    setRemoveImage(false);
    try{
      const prepared=await prepareCameraPhoto(attachment,reportImageLimit,{normalize:true});
      if(selection.current===turn)setFile(prepared.file);
    }catch(error){
      if(selection.current===turn)setFileError(error.message);
    }finally{
      if(selection.current===turn)setPreparing(false);
    }
  }
  function clearImage(){
    selection.current++;setFile(null);setFileError('');setPreparing(false);setRemoveImage(Boolean(item?.has_image));
  }
  async function addAttachments(selected){
    if(addLock.current||!selected.length)return;
    addLock.current=true;setAdding(true);setExtraError('');
    try{
      const primary=Boolean(file||item?.has_image&&!removeImage);
      if(existing.length+extras.length+selected.length+Number(primary)>reportFileCount)throw Error('Можно приложить до восьми файлов.');
      const next=[];
      for(const raw of selected){
        const type=fileType(raw.name,raw.type),video=type?.startsWith('video/');
        if(video&&(!Object.hasOwn(recordingNames,type)||!raw.size||raw.size>reportVideoLimit))throw Error('Выберите запись MP4, MOV или WebM до 24 МБ.');
        const prepared=video?(raw.type===type?raw:new File([raw],recordingNames[type],{type})):(await prepareCameraPhoto(raw,reportImageLimit,{normalize:true})).file;
        next.push({id:crypto.randomUUID(),file:prepared});
      }
      if([...extras,...next].reduce((n,f)=>n+f.file.size,file?.size||0)>reportBundleLimit)throw Error('На одну отправку доступно 32 МБ.');
      setExtras(old=>[...old,...next]);
    }catch(e){setExtraError(e.message);}finally{addLock.current=false;setAdding(false);}
  }
  function pasteImage(event){
    if(busy||adding)return;
    const clipboard=event.clipboardData;
    let images=Array.from(clipboard?.files||[]).filter(f=>f.type.startsWith('image/'));
    if(!images.length)images=Array.from(clipboard?.items||[]).filter(i=>i.kind==='file'&&i.type.startsWith('image/')).map(i=>i.getAsFile()).filter(Boolean);
    if(!images.length)return;
    event.preventDefault();
    if(images.length===1&&!file&&(!item?.has_image||removeImage))choose(images[0]);else addAttachments(images);
  }
  const existingImage=Boolean(item?.has_image)&&!file&&!removeImage;
  return <Dialog title={item?'Редактировать обращение':'Сообщить о проблеме'} onPaste={pasteImage} onClose={()=>{if(!busy)close();}}><form className="form staff-desk-form" onSubmit={submit}>
    <label className="field"><span>Что произошло?</span><textarea required rows={8} maxLength={3000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Что вы делали и что увидели на экране?"/></label>
    <div className="desk-attachment"><label><ImagePlus size={21}/><span>{file||existingImage?'Заменить скриншот':'Приложить скриншот или фото'}<small>До 20 МБ · можно вставить из буфера обмена</small></span><input type="file" accept="image/*" aria-label="Скриншот" disabled={busy} onChange={e=>{const attachment=e.target.files[0];e.target.value='';if(attachment)choose(attachment);}}/></label>
      {(file||existingImage||fileError||preparing)&&<IconButton icon={X} label="Убрать скриншот" disabled={busy} onClick={clearImage}/>}</div>
    {preparing&&<p role="status">Подготавливаем фото…</p>}
    {file&&preview&&<img className="desk-screenshot" alt="Выбранный скриншот" src={preview}/>}
    {existingImage&&<img className="desk-screenshot" alt="Текущий скриншот" src={'/api/support/image?id='+encodeURIComponent(id)+'&workspace='+encodeURIComponent(workspace)+'&version='+item.version}/>}
    {removeImage&&<p className="muted">Скриншот будет удалён. <button type="button" className="button secondary" disabled={busy} onClick={()=>setRemoveImage(false)}>Оставить прежний</button></p>}
    <div className="desk-attachment"><label><Paperclip size={21}/><span>Добавить фото или записи экрана<small>До 8 файлов. Видео MP4, MOV или WebM до 24 МБ, всего за отправку до 32 МБ.</small></span><input aria-label="Добавить вложения" type="file" accept="image/*,video/mp4,video/webm,video/quicktime,.mov,.mp4,.webm" multiple disabled={busy||adding||preparing} onChange={e=>{const files=Array.from(e.target.files);e.target.value='';addAttachments(files);}}/></label></div>
    {adding&&<p role="status">Подготавливаем вложения…</p>}<FormError message={extraError}/>
    {[...existing,...extras].map((record,i)=>{
      const mime=record.file?.type||record.mime,label=(mime.startsWith('video/')?'Запись экрана ':'Скриншот ')+(i+1);
      return <div key={record.id} className="report-media-item"><AttachmentPreview file={record.file} src={record.file?'':reportAttachmentUrl(id,record.id,workspace)} mime={mime} label={label}/>
        <div><small>{label} · {bytesLabel(record.file?.size||record.size)}</small><IconButton icon={X} label={'Убрать: '+label} disabled={busy||adding} onClick={()=>{setExtraError('');if(record.file)setExtras(old=>old.filter(f=>f.id!==record.id));else setRemoved(old=>[...old,record.id]);}}/></div></div>;
    })}
    {removed.length>0&&<button type="button" className="button secondary" onClick={()=>setRemoved([])}>Восстановить убранные вложения</button>}
    <p className="muted">{item?'Статус, ответ специалиста и переписка сохранятся.':'Обращение получат владелец и технический специалист.'}</p>
    <FormError message={fileError||error}/><SaveButton busy={busy} disabled={!description.trim()||preparing||adding||Boolean(fileError)}>{item?'Сохранить изменения':'Отправить обращение'}</SaveButton>
  </form></Dialog>;
}
function ReportFeedback({item,saved,reopen=false,cancel}){
  const [needsWork,setNeedsWork]=useState(reopen),[note,setNote]=useState('');
  const {busy,error,submit}=useSubmit(()=>api('support/feedback',{id:item.id,version:item.version,accepted:!needsWork,feedback:note,...reopen&&{reopen}}),saved);
  return <form className="form" onSubmit={submit}><strong>{reopen?'Почему нужно вернуть обращение в работу?':'Как работает исправление?'}</strong>
    {!needsWork&&item.workspace==='brew'&&<p>После подтверждения обращение, переписка и все вложения будут удалены без возможности восстановления.</p>}
    {needsWork&&<label className="field"><span>Что ещё нужно исправить?</span><textarea required maxLength={1500} value={note} onChange={e=>setNote(e.target.value)}/></label>}
    <FormError message={error}/><div className="button-row">
      <button className="button primary" disabled={busy||needsWork&&!note.trim()}>{reopen?'Отправить на доработку':needsWork?'Отправить замечание':'Всё работает — закрыть обращение'}</button>
      <button type="button" className="button secondary" disabled={busy} onClick={reopen?cancel:()=>setNeedsWork(!needsWork)}>{needsWork?'Назад':'Проблема осталась'}</button>
    </div></form>;
}
function ReportConversation({id}){
  const page=useList('support/messages?id='+encodeURIComponent(id),'before','before');
  const [draft,setDraft]=useState('');
  const pending=useRef(null),history=useRef(null);
  const {busy,error,submit}=useSubmit(()=>{
    const body=draft.trim();
    if(pending.current?.body!==body)pending.current={body,token:crypto.randomUUID()};
    return api('support/messages',{id,...pending.current});
  },async()=>{setDraft('');pending.current=null;await page.load();});
  const messages=[...page.items].sort((a,b)=>a.seq-b.seq);
  const latest=messages.at(-1)?.seq;
  useEffect(()=>{
    if(history.current)history.current.scrollTop=history.current.scrollHeight;
  },[latest]);
  return <section className="desk-conversation" aria-label="Переписка по обращению">
    <header className="section-heading"><h3>Переписка</h3><IconButton icon={RefreshCw} label="Обновить переписку" disabled={page.busy} onClick={()=>page.load()}/></header>
    <ListFooter page={page}/>
    {messages.length>0&&<ol ref={history} aria-label="Сообщения по обращению">{messages.map(message=><li key={message.seq} className={message.own?'own':''}>
      <small>{message.own?'Вы':message.side==='author'?'Автор обращения':'Специалист'} · <MetaTime at={message.created_at}/></small>
      <p className="desk-verbatim">{message.body}</p>
    </li>)}</ol>}
    <form className="form" onSubmit={submit}>
      <label className="field"><span>Сообщение по обращению</span><textarea rows={2} maxLength={2000} value={draft} disabled={busy} onChange={event=>setDraft(event.target.value)} required/></label>
      <FormError message={error}/><SaveButton busy={busy} disabled={!draft.trim()}>Отправить сообщение</SaveButton>
    </form>
  </section>;
}
function ReportDetail({item,viewer,close,saved}){
  const review=canHandleReports(viewer),[status,setStatus]=useState(item.status),[response,setResponse]=useState(item.response),[image,setImage]=useState(false),[mediaOpen,setMediaOpen]=useState(false);
  const [confirm,setConfirm]=useState(false),[reopen,setReopen]=useState(false),[editing,setEditing]=useState(false);
  const pending=['waiting','needs_work'].includes(item.verification);
  const ownerOverride=Boolean(viewer.is_owner)&&pending&&status!=='in_progress'&&status!==item.status;
  const {busy,error,submit}=useSubmit(()=>api('support/update',{id:item.id,version:item.version,status,response,
    request_confirmation:confirm&&status==='in_progress',...(ownerOverride&&{owner_override:true})}),()=>saved('response'));
  if(editing)return <ReportEditor item={item} workspace={viewer.active_format} close={()=>setEditing(false)} saved={()=>saved('edited')}/>;
  return <Dialog title={'Обращение №'+item.seq} onClose={()=>{if(!busy)close();}}><div className="staff-desk-form">
    <span className={'desk-status '+item.status}>{reportStatuses[item.status]}</span><p className="desk-verbatim">{item.description}</p>
    {Boolean(item.has_image)&&<>{image?<img className="desk-screenshot" alt={'Скриншот к обращению №'+item.seq} src={'/api/support/image?id='+encodeURIComponent(item.id)+'&workspace='+viewer.active_format}/>:<button className="button secondary" onClick={()=>setImage(true)}><Paperclip size={16}/>Посмотреть скриншот</button>}</>}
    {item.attachments?.length>0&&<details className="report-media-list" onToggle={e=>setMediaOpen(e.currentTarget.open)}><summary>Вложения ({item.attachments.length})</summary>
      {mediaOpen&&item.attachments.map((f,i)=><AttachmentPreview key={f.id} src={reportAttachmentUrl(item.id,f.id,viewer.active_format)} mime={f.mime} label={(f.mime.startsWith('video/')?'Запись экрана ':'Скриншот ')+(i+1)}/>)}</details>}
    {item.feedback&&<div className="desk-response"><strong>Последнее замечание сотрудника</strong><p className="desk-verbatim">{item.feedback}</p></div>}
    {Boolean(item.own_report)&&<button type="button" className="button secondary" onClick={()=>setEditing(true)}>Редактировать обращение</button>}
    {review?<form className="form" onSubmit={submit}><label className="field"><span>Статус</span><Select value={status} onChange={e=>setStatus(e.target.value)}>{Object.entries(reportStatuses).map(([key,title])=><option key={key} value={key} disabled={!viewer.is_owner&&pending&&key!=='in_progress'&&key!==item.status}>{title}</option>)}</Select></label>
      {status==='resolved'&&item.workspace==='brew'&&<p>При следующей очистке обращение, переписка и вложения будут удалены без возможности восстановления.</p>}
      {ownerOverride&&!(status==='resolved'&&item.workspace==='brew')&&<p className="muted">{status==='resolved'?'Вы закрываете обращение вручную. Автор сможет вернуть его в работу.':'После сохранения обращение вернётся в очередь новых.'}</p>}
      <label className="field"><span>Ответ сотруднику</span><textarea rows={3} maxLength={2000} value={response} onChange={e=>setResponse(e.target.value)}/></label>
      {status==='in_progress'&&<label><input type="checkbox" checked={confirm} onChange={e=>setConfirm(e.target.checked)}/> Попросить автора проверить исправление</label>}
      <FormError message={error}/><SaveButton busy={busy}>Сохранить</SaveButton></form>:item.response&&<div className="desk-response"><strong>Ответ специалиста</strong><p className="desk-verbatim">{item.response}</p></div>}
    {Boolean(item.own_report)&&item.status==='in_progress'&&item.verification==='waiting'&&<ReportFeedback item={item} saved={()=>saved('response')}/>}
    {item.verification==='confirmed'&&<p role="status">Автор подтвердил исправление.</p>}
    {Boolean(item.own_report)&&item.status==='resolved'&&(reopen?
      <ReportFeedback item={item} saved={()=>saved('response')} reopen cancel={()=>setReopen(false)}/>:
      <button type="button" className="button secondary" onClick={()=>setReopen(true)}>Вернуть обращение в работу</button>)}
    <ReportConversation id={item.id}/>
  </div></Dialog>;
}
export function Support({viewer,onActivity}){
  const review=canHandleReports(viewer),[filter,setFilter]=useState(''),[modal,setModal]=useState(null),[notice,setNotice]=useState('');
  const page=useList('support'+(filter?'?status='+filter:''),'before','before');
  function saved(kind='response'){setNotice(kind==='created'?'Обращение отправлено владельцу':kind==='edited'?'Обращение обновлено':'Ответ сохранён');setModal(null);page.load();onActivity?.();}
  return <section className="desk-work"><div className="desk-actions"><div><h2>{review?'Очередь обращений':'Мои обращения'}</h2></div><button className="button primary" onClick={()=>{setNotice('');setModal('new');}}><Plus size={17}/>Новое обращение</button></div>
    <div className="desk-list-tools"><Filters label="Статус обращения" items={Object.entries({'':'Все',...reportStatuses})} value={filter} setValue={setFilter}/><IconButton icon={RefreshCw} label="Обновить обращения" onClick={()=>page.load()}/></div>
    {page.cleanup&&!page.busy&&!page.error&&<p className="muted" role="status">{page.cleanup.pending_files?'Вложений Окта-Брю ожидают удаления: '+page.cleanup.pending_files:page.items.some(item=>item.workspace==='brew')?'Решённые обращения Окта-Брю ожидают очистки.':'В очереди удаления вложений Окта-Брю 0 файлов.'}</p>}
    {notice&&<p role="status" className="desk-notice">{notice}</p>}
    {page.items?.length>0&&<ul className="desk-records">{page.items.map(item=><li key={item.id}><button className="desk-record" onClick={()=>setModal(item)}>
      <span><small>№{item.seq} · {review?item.author_name+' · '+formats[item.workspace]:<MetaTime at={item.created_at}/>}</small><strong>{item.description}</strong>
        <span className={'desk-status '+item.status}>{item.verification==='waiting'?(item.own_report?'Ждёт вашей проверки':'На проверке у автора'):reportStatuses[item.status]}</span> {Boolean(item.has_image)&&<Paperclip size={14} aria-label="Со скриншотом"/>}</span><ChevronRight size={18}/></button></li>)}</ul>}
    {!page.busy&&!page.error&&!page.items?.length&&<Empty icon={Inbox} title={filter?'Обращений с этим статусом нет':'Обращений пока нет'}/>}
    <ListFooter page={page}/>{modal==='new'?<ReportEditor workspace={viewer.active_format} close={()=>setModal(null)} saved={()=>saved('created')}/>:modal&&<ReportDetail item={modal} viewer={viewer} close={()=>setModal(null)} saved={saved}/>}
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
  function refresh(){setError('');setEdit(null);setRemove(null);page.load();onActivity?.();}
  async function action(item,command){
    if(busy)return;setBusy(item.id);setError('');
    try{await api('notebook',{action:command,id:item.id,version:item.version,...command==='done'&&{done:!item.done}});refresh();}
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
    {noteId&&<LinkedNoteEditor key={noteId} id={noteId} close={()=>returnFromDetail('notebook')} saved={()=>{refresh();returnFromDetail('notebook');}}/>}
    {edit&&<NoteEditor item={edit==='new'?null:edit} close={()=>setEdit(null)} saved={refresh}/>}
    {remove&&<Dialog title="Удалить личную запись?" onClose={()=>{if(!busy)setRemove(null);}}><p className="desk-verbatim">{remove.body}</p><FormError message={error}/><div className="button-row"><button className="button secondary" onClick={()=>setRemove(null)}>Отмена</button><button className="button danger-bg" disabled={Boolean(busy)} onClick={()=>action(remove,'delete')}>Удалить</button></div></Dialog>}
  </section>;
}

export default function StaffDesk({section,viewer,onActivity,noteId}){
  return section==='support'?<Support viewer={viewer} onActivity={onActivity}/>:<Notebook noteId={noteId} onActivity={onActivity}/>;
}
