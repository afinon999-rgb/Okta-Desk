import React,{useCallback,useEffect,useRef,useState} from 'react';
import {Bell,Check,ChevronRight,Clock3,ImagePlus,Inbox,NotebookPen,Paperclip,Plus,RefreshCw,RotateCcw,Trash2,X} from 'lucide-react';
import {api,Dialog,Empty,Filters,FormError,IconButton,MetaTime,SaveButton,useSubmit} from './ui.jsx';
import {Select} from './choice-field.jsx';
import {returnFromDetail} from './navigation.js';
import {DateInput} from './date-input.jsx';
import {cafeDay,taskUnix} from '../shared.js';
import {formats} from '../collections.js';
import {canHandleReports} from '../roles.js';
import {reportImageLimit,reportStatuses} from '../support.js';
import {prepareCameraPhoto} from './camera-photo.js';

function useList(path,cursorKey,nextKey){
  const [state,setState]=useState({}),generation=useRef(0);
  const load=useCallback(async(cursor=null)=>{
    const turn=++generation.current;
    setState(old=>({...((old.path===path&&cursor!==null)?old:{items:[]}),path,busy:true,error:''}));
    try{
      const data=await api(path+(cursor===null?'':(path.includes('?')?'&':'?')+cursorKey+'='+cursor));
      if(turn!==generation.current)return;
      setState(old=>({path,items:cursor===null?data.items:[...new Map([...old.items,...data.items].map(item=>[item.id,item])).values()],next:data[nextKey],busy:false,error:''}));
    }catch(e){if(turn===generation.current)setState(old=>({...old,busy:false,error:e.message}));}
  },[path,cursorKey,nextKey]);
  useEffect(()=>{load();return ()=>{generation.current++;};},[load]);
  return {...(state.path===path?state:{items:[],busy:true}),load};
}
function ListFooter({page}){
  return <><FormError message={page.error}/>{page.busy&&<p role="status" className="muted">Загрузка…</p>}
    {page.next!=null&&<button className="button secondary" disabled={page.busy} onClick={()=>page.load(page.next)}>Показать ещё</button>}</>;
}
function ReportEditor({item,workspace,close,saved}){
  const [id]=useState(()=>item?.id||crypto.randomUUID()),[description,setDescription]=useState(item?.description||'');
  const [file,setFile]=useState(null),[fileError,setFileError]=useState(''),[removeImage,setRemoveImage]=useState(false);
  const selection=useRef(0),[preparing,setPreparing]=useState(false),[preview,setPreview]=useState('');
  useEffect(()=>()=>{selection.current++;},[]);
  useEffect(()=>{if(!file){setPreview('');return;}const url=URL.createObjectURL(file);setPreview(url);return ()=>URL.revokeObjectURL(url);},[file]);
  const {busy,error,submit}=useSubmit(async()=>{
    if(fileError)throw Error(fileError);
    if(preparing)throw Error('Дождитесь подготовки фото.');
    const form=new FormData();form.set('id',id);form.set('description',description.trim());
    if(item)form.set('version',String(item.version));
    if(file)form.set('file',file);else if(removeImage)form.set('remove_image','1');
    return api(item?'support/edit':'support',form);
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
  function pasteImage(event){
    const clipboard=event.clipboardData;
    const image=Array.from(clipboard?.files||[]).find(file=>file.type.startsWith('image/'))||
      Array.from(clipboard?.items||[]).find(item=>item.kind==='file'&&item.type.startsWith('image/'))?.getAsFile();
    if(!image||busy)return;
    event.preventDefault();choose(image);
  }
  const existingImage=Boolean(item?.has_image)&&!file&&!removeImage;
  return <Dialog title={item?'Редактировать обращение':'Сообщить о проблеме'} onPaste={pasteImage} onClose={()=>{if(!busy)close();}}><form className="form staff-desk-form" onSubmit={submit}>
    <label className="field"><span>Что произошло?</span><textarea required rows={4} maxLength={3000} value={description} onChange={e=>setDescription(e.target.value)} placeholder="Что вы делали и что увидели на экране?"/></label>
    <div className="desk-attachment"><label><ImagePlus size={21}/><span>{file||existingImage?'Заменить скриншот':'Приложить скриншот или фото'}<small>До 20 МБ · можно вставить из буфера обмена</small></span><input type="file" accept="image/*" aria-label="Скриншот" disabled={busy} onChange={e=>{const attachment=e.target.files[0];e.target.value='';if(attachment)choose(attachment);}}/></label>
      {(file||existingImage||fileError||preparing)&&<IconButton icon={X} label="Убрать скриншот" disabled={busy} onClick={clearImage}/>}</div>
    {preparing&&<p role="status">Подготавливаем фото…</p>}
    {file&&preview&&<img className="desk-screenshot" alt="Выбранный скриншот" src={preview}/>}
    {existingImage&&<img className="desk-screenshot" alt="Текущий скриншот" src={'/api/support/image?id='+encodeURIComponent(id)+'&workspace='+encodeURIComponent(workspace)+'&version='+item.version}/>}
    {removeImage&&<p className="muted">Скриншот будет удалён. <button type="button" className="button secondary" disabled={busy} onClick={()=>setRemoveImage(false)}>Оставить прежний</button></p>}
    <p className="muted">{item?'Статус, ответ специалиста и переписка сохранятся.':'Обращение получат владелец и технический специалист.'}</p>
    <FormError message={fileError||error}/><SaveButton busy={busy} disabled={!description.trim()||preparing||Boolean(fileError)}>{item?'Сохранить изменения':'Отправить обращение'}</SaveButton>
  </form></Dialog>;
}
function ReportFeedback({item,saved,reopen=false,cancel}){
  const [needsWork,setNeedsWork]=useState(reopen),[note,setNote]=useState('');
  const {busy,error,submit}=useSubmit(()=>api('support/feedback',{id:item.id,version:item.version,accepted:!needsWork,feedback:note,...reopen&&{reopen}}),saved);
  return <form className="form" onSubmit={submit}><strong>{reopen?'Почему нужно вернуть обращение в работу?':'Как работает исправление?'}</strong>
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
  const review=canHandleReports(viewer),[status,setStatus]=useState(item.status),[response,setResponse]=useState(item.response),[image,setImage]=useState(false);
  const [confirm,setConfirm]=useState(false),[reopen,setReopen]=useState(false),[editing,setEditing]=useState(false);
  const pending=['waiting','needs_work'].includes(item.verification);
  const ownerOverride=Boolean(viewer.is_owner)&&pending&&status!=='in_progress'&&status!==item.status;
  const {busy,error,submit}=useSubmit(()=>api('support/update',{id:item.id,version:item.version,status,response,
    request_confirmation:confirm&&status==='in_progress',...(ownerOverride&&{owner_override:true})}),()=>saved('response'));
  if(editing)return <ReportEditor item={item} workspace={viewer.active_format} close={()=>setEditing(false)} saved={()=>saved('edited')}/>;
  return <Dialog title={'Обращение №'+item.seq} onClose={()=>{if(!busy)close();}}><div className="staff-desk-form">
    <span className={'desk-status '+item.status}>{reportStatuses[item.status]}</span><p className="desk-verbatim">{item.description}</p>
    {Boolean(item.has_image)&&<>{image?<img className="desk-screenshot" alt={'Скриншот к обращению №'+item.seq} src={'/api/support/image?id='+encodeURIComponent(item.id)+'&workspace='+viewer.active_format}/>:<button className="button secondary" onClick={()=>setImage(true)}><Paperclip size={16}/>Посмотреть скриншот</button>}</>}
    {item.feedback&&<div className="desk-response"><strong>Последнее замечание сотрудника</strong><p className="desk-verbatim">{item.feedback}</p></div>}
    {Boolean(item.own_report)&&<button type="button" className="button secondary" onClick={()=>setEditing(true)}>Редактировать обращение</button>}
    {review?<form className="form" onSubmit={submit}><label className="field"><span>Статус</span><Select value={status} onChange={e=>setStatus(e.target.value)}>{Object.entries(reportStatuses).map(([key,title])=><option key={key} value={key} disabled={!viewer.is_owner&&pending&&key!=='in_progress'&&key!==item.status}>{title}</option>)}</Select></label>
      {ownerOverride&&<p className="muted">{status==='resolved'?'Вы закрываете обращение вручную. Автор сможет вернуть его в работу.':'После сохранения обращение вернётся в очередь новых.'}</p>}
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
