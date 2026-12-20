import {MaterialText,MaterialTextEditor} from './material-text.jsx';
import {DateInput} from './date-input.jsx';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import { BookOpen,Camera,ChevronRight,Download,FileText,Film,Folder,Image as ImageIcon,Paperclip,Pencil,Plus,Trash2,X } from 'lucide-react';
import {prepareCameraPhoto} from './camera-photo.js';
import {DocumentReader,InlinePhoto} from './document-reader.jsx';
import {canDo,isLeader,canParticipate,canDownloadWorkFiles,materialAreas,canEditTraining} from '../roles.js';
import { allowedFile,branchLabel,bytesLabel,invoiceLocationDetail,invoiceLocations,invoicePayments,collectionFileLimit,fileType,maxFiles,officeTypes,sections,workAreas } from '../collections.js';
import { api,sessionHeaders,Dialog,Empty,Field,Filters,FormError,IconButton,MetaTime,Select } from './ui.jsx';
import { titleDay } from '../shared.js';
import { goto } from './navigation.js';

const labels={
  training:{add:'Добавить урок',empty:'Уроков пока нет',icon:BookOpen},
  invoices:{add:'Загрузить накладную'}
};
const branchName=b=>[branchLabel(b.id,[b]),invoiceLocationDetail(b)].filter(Boolean).join(' · ');
const plurals=new Intl.PluralRules('ru');
export function countLabel(count,one,few,many){
  return count+' '+({one,few}[plurals.select(count)]||many);
}
export function BranchFolders({listing,open,locations,formatCount}){
  return <nav className="invoice-folders" aria-label="Папки точек">
    {locations.map(branch=>{
      const stats=listing?.folders.find(x=>x.branch===branch.id);
      return <button key={branch.id} type="button" className="invoice-folder panel" onClick={()=>open(branch.id)}>
        <span className="folder-icon"><Folder size={24} strokeWidth={1.65}/></span>
        <span className="folder-copy"><strong>{branchLabel(branch.id,locations)}</strong><span>{invoiceLocationDetail(branch)}</span>
          {stats&&<small>{formatCount(stats)}{stats.last_day&&' · '+titleDay(stats.last_day,{day:'numeric',month:'short',year:'numeric'})}</small>}</span>
        <ChevronRight className="folder-chevron" size={18}/>
      </button>;
    })}
  </nav>;
}

export function upload(id,file,onProgress) {
  return new Promise((resolve,reject)=>{
    const req=new XMLHttpRequest();
    req.open('PUT','/api/entry/upload?id='+encodeURIComponent(id));
    req.setRequestHeader('Content-Type','application/octet-stream');
    for(const [name,value] of Object.entries(sessionHeaders()))req.setRequestHeader(name,value);
    req.upload.onprogress=e=>onProgress(Math.min(file.size,e.loaded));
    req.onload=()=>{
      if(req.status>=200&&req.status<300){onProgress(file.size);resolve();return;}
      let message='Загрузка не удалась. Попробуйте ещё раз.';
      let code;
      try{const response=JSON.parse(req.responseText);message=response.error||message;code=response.code;}catch{}
      reject(Object.assign(new Error(message),{status:req.status,code}));
    };
    req.onerror=req.onabort=()=>reject(new Error('Связь прервалась. Нажмите «Повторить загрузку».'));
    req.send(file);
  });
}
export function EntryForm({kind,viewer,area,day,close,onSaved}) {
  const training=kind==='training',invoice=kind==='invoices';
  const choices=Object.entries(workAreas).filter(([key])=>materialAreas(viewer,'training').includes(key)&&canDo(viewer,'training.publish',key));
  const [department,setDepartment]=useState(choices.some(([id])=>id===area)?area:choices[0]?.[0]||'bar');
  const points=invoice?invoiceLocations(viewer.task_locations||viewer.locations,viewer.active_format):[];
  const [location,setLocation]=useState(''),[payment,setPayment]=useState('');
  const [date,setDate]=useState(day),[title,setTitle]=useState(''),[body,setBody]=useState(''),[files,setFiles]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(null);
  const [unreadablePhoto,setUnreadablePhoto]=useState(null);
  const lock=useRef(false),attempt=useRef(null),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  function addFiles(event) {
    const incoming=Array.from(event.target.files||[]);event.target.value='';
    try{
      if(files.length+incoming.length>maxFiles)throw new Error('В одну запись помещается до восьми файлов.');
      const valid=incoming.map(file=>{
        const detected=fileType(file.name,file.type),named=fileType(file.name,'');
        // Camera pickers can report the wrong raster MIME. The server verifies bytes against this filename.
        const mime=invoice&&named.startsWith('image/')&&detected.startsWith('image/')?named:detected;
        if(!allowedFile(kind,mime))throw new Error('Выберите подходящий формат для файла «'+file.name+'».');
        const limit=collectionFileLimit(kind,mime);
        if(!file.size||file.size>limit)throw new Error('Файл «'+file.name+'» должен быть непустым и не больше '+bytesLabel(limit)+'.');
        return {key:crypto.randomUUID(),file,mime};
      });
      setFiles(old=>[...old,...valid]);setError('');
    }catch(e){setError(e.message);}
  }
  async function visualCopy(item){
    const {makeLessonPdf}=await import('./lesson-pdf.js');
    const copy=await makeLessonPdf(item.file,collectionFileLimit(kind,item.mime),(page,total)=>setProgress({text:'Подготовка безопасной копии PDF · страница '+page+' / '+total,value:100*page/total}));
    return {...item,key:crypto.randomUUID(),file:copy,prepared:true};
  }
  async function prepareInvoiceCopy(item){
    if(lock.current)return;
    lock.current=true;setBusy(true);setError('');setProgress({text:'Подготавливаем JPEG-копию…',value:0});
    try{
      const {file}=await prepareCameraPhoto(item.file,collectionFileLimit('invoices','image/jpeg'),{normalize:true,jpegOnly:true});
      const stem=item.file.name.replace(/\.[^.]*$/,'').slice(0,170)||'Накладная';
      const copy=new File([file],stem+' (копия).jpg',{type:'image/jpeg'});
      setFiles(current=>current.map(f=>f.key===item.key?{key:crypto.randomUUID(),file:copy,mime:copy.type,prepared:true}:f));
      attempt.current=null;setUnreadablePhoto(null);
    }catch(e){setError(e.message||'Не удалось подготовить копию. Выберите другой снимок.');}
    finally{lock.current=false;setBusy(false);setProgress(null);}
  }
  async function submit(event) {
    event.preventDefault();if(lock.current)return;
    if(!files.length&&(!training||!body.trim())){setError(training?'Добавьте текст урока или файл.':'Прикрепите файл.');return;}
    lock.current=true;setBusy(true);setError('');setUnreadablePhoto(null);
    let working=files.slice(),prepared=0;
    try{
      const fields={kind,area:department,branch:location,day:date,title,body,...(invoice&&{payment})};
      uploadLoop:for(;;){
        const fingerprint=JSON.stringify([fields,working.map(f=>f.key)]);
        if(attempt.current?.fingerprint!==fingerprint){
          const manifest=working.map(({file,mime})=>({id:crypto.randomUUID(),name:file.name,mime,size:file.size}));
          attempt.current={fingerprint,payload:{...fields,id:crypto.randomUUID(),files:manifest}};
        }
        const {payload}=attempt.current,total=working.reduce((sum,x)=>sum+x.file.size,0);
        setProgress({text:'Подготовка записи…',value:0});
        const started=await api('entry/begin',payload);
        if(!started.ready){
          let sent=0,restart=false;
          for(const [i,item] of working.entries()){
            const id=payload.files[i].id;
            if(!started.uploaded.includes(id)){
              const report=n=>setProgress({text:'Файл '+(i+1)+' из '+working.length+' · '+item.file.name,value:Math.round(100*(sent+n)/total)});
              report(0);
              try{await upload(id,item.file,report);}
              catch(e){
                if(training&&e.status===415&&item.mime==='application/pdf'&&!item.prepared){
                  const copy=await visualCopy(item);working=working.map(f=>f.key===item.key?copy:f);setFiles(working);
                  attempt.current=null;prepared++;restart=true;break;
                }
                if(invoice&&item.mime.startsWith('image/')&&!item.prepared&&e.status===415&&e.code==='unsupported_file_structure')setUnreadablePhoto(item.key);
                throw e;
              }
            }
            sent+=item.file.size;
          }
          if(restart)continue uploadLoop;
          setProgress({text:'Сохраняем запись…',value:100});await api('entry/publish',{id:payload.id});
        }
        if(mounted.current)onSaved(payload,prepared?'Урок опубликован. Неподдерживаемый PDF сохранён как визуальная копия.':undefined);
        break;
      }
    }catch(e){setError(e.message||'Не удалось прочитать PDF. Приложите ссылку на оригинал.');setProgress(null);}
    finally{lock.current=false;setBusy(false);}
  }
  const copyCandidate=files.find(item=>item.key===unreadablePhoto);
  const photoAccept='.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.avif';
  const officeAccept='.docx,.xlsx';
  const accept=photoAccept+(invoice?',.pdf,'+officeAccept:',.mp4,.mov,.m4v,.webm'+(training?',.pdf,'+officeAccept:''));
  return <Dialog title={labels[kind].add} onClose={()=>{if(!lock.current)close();}} wide>
    <form className="form upload-form" onSubmit={submit}><fieldset disabled={busy}>
      {training?<Field label="Направление"><Select value={department} onChange={e=>setDepartment(e.target.value)}>{choices.map(([k,n])=><option key={k} value={k}>{n}</option>)}</Select></Field>:
        <Field label="Точка" requiredMark><Select aria-label="Точка" required value={location} onChange={e=>setLocation(e.target.value)}><option value="">Выберите точку</option>{points.map(b=><option key={b.id} value={b.id}>{branchName(b)}</option>)}</Select></Field>}
      {invoice&&<Field label="Оплата" requiredMark><Select aria-label="Оплата" required value={payment} onChange={e=>setPayment(e.target.value)}>
        <option value="">Выберите статус оплаты</option>{Object.entries(invoicePayments).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Select></Field>}
      {invoice&&<DateInput label="День накладной" required min="2000-01-01" max="2099-12-31" value={date} onChange={setDate}/>}
      <Field label={training?'Название урока':'Поставщик и номер накладной (необязательно)'}>
        <input required={training} maxLength={120} placeholder={invoice?'Например, Молочная ферма № 127':undefined} value={title} onChange={e=>setTitle(e.target.value)}/></Field>
      {training?<><p className="muted">Для большого видео используйте ссылку на файл в облаке ниже. Настройте доступ только нужным участникам.</p><MaterialTextEditor label="Текст урока" withTable value={body} maxLength={16000} onChange={setBody}/></>:<Field label="Комментарий (необязательно)"><textarea rows={2} maxLength={16000} value={body} onChange={e=>setBody(e.target.value)}/></Field>}
      {(invoice||isLeader(viewer))&&<><div className="file-picks"><label className="button secondary file-pick"><Paperclip size={17}/>Выбрать файлы<input type="file" multiple accept={accept} aria-label="Выбрать файлы" onChange={addFiles}/></label>
        {invoice&&<label className="button secondary file-pick"><Camera size={17}/>Снять фото<input type="file" accept="image/*" capture="environment" onChange={addFiles} aria-label="Снять фото накладной"/></label>}</div>
      <p className="upload-help">{invoice?'Фото, PDF, Word DOCX или Excel XLSX — до 8 файлов по 20 МБ.':`До 8 файлов. ${training?'Фото, PDF, DOCX и XLSX':'Фото'} по 20 МБ, видео до ${bytesLabel(collectionFileLimit(kind,'video/mp4'))}.`}</p></>}
      {!!files.length&&<ul className="selected-files">{files.map(item=><li key={item.key}><Paperclip size={15}/><span>{item.file.name}<small>{bytesLabel(item.file.size)}</small></span><IconButton icon={X} label={'Убрать '+item.file.name} onClick={()=>setFiles(old=>old.filter(f=>f.key!==item.key))}/></li>)}</ul>}
    </fieldset>
    {busy&&progress&&<div className="upload-progress" role="status"><span>{progress.text}</span><progress max={100} value={progress.value}/></div>}
    <FormError message={error}/>
    {copyCandidate&&<div className="field"><p>Для файла «{copyCandidate.file.name}» можно сохранить видимый кадр как JPEG до 4096 пикселей по длинной стороне.</p>
      <button type="button" className="button secondary" disabled={busy} onClick={()=>prepareInvoiceCopy(copyCandidate)}>Подготовить JPEG-копию</button></div>}
    <button className="button primary" disabled={busy}>{busy?'Загрузка…':error&&attempt.current?'Повторить загрузку':training?'Опубликовать урок':'Сохранить'}</button>
    </form></Dialog>;
}
export function Attachment({file,invoice=false,viewer=null,kind}) {
  const original=invoice||kind==='writeoff'?canDownloadWorkFiles(viewer):canDo(viewer,'files.download');
  const [failed,setFailed]=useState(false),src=(original?'/api/attachment?id=':'/api/media-preview?id=')+encodeURIComponent(file.id);
  const image=file.mime.startsWith('image/'),video=file.mime.startsWith('video/'),office=officeTypes.includes(file.mime);
  const Icon=image?ImageIcon:video?Film:FileText;
  return <figure className={'attachment'+(invoice?' invoice-photo':'')}>
    {office?original?<a className="attachment-open" href={src+'&download=1'} download={file.name}><Icon size={24}/>Скачать {file.mime.endsWith('.document')?'Word DOCX':'Excel XLSX'}</a>:
      <p className="attachment-open"><Icon size={24}/>Документ доступен для скачивания руководителю.</p>:
      !original&&file.mime==='application/pdf'?<DocumentReader id={file.id} name={file.name} source={invoice?'invoices':kind}/>:!original&&failed?<p>Просмотр этого формата на устройстве недоступен.</p>:
      !original&&image?<InlinePhoto src={src} name={file.name} onError={()=>setFailed(true)}/>:image&&!failed?<a href={src} target="_blank" rel="noreferrer" aria-label={'Открыть '+file.name}><img loading="lazy" alt={file.name} src={src} onError={()=>setFailed(true)}/></a>:
      video&&!failed?<video controls onContextMenu={original?undefined:e=>e.preventDefault()} controlsList={original?undefined:"nodownload"} playsInline preload="metadata" aria-label={file.name} src={src} onError={()=>setFailed(true)}/>:
      <a className="attachment-open" href={src} target="_blank" rel="noreferrer"><Icon size={24}/>{failed?'Открыть оригинал':'Открыть PDF'}</a>}
    <figcaption><span>{file.name}<small>{bytesLabel(file.size)}</small></span>
      {original&&!office&&<a href={src+'&download=1'} download={file.name} aria-label={'Скачать '+file.name}><Download size={17}/>{invoice&&'Скачать'}</a>}</figcaption>
  </figure>;
}
function Entry({entry,viewer,remove,edit}) {
  const {kind,files}=entry;
  const title=entry.title;
  const long=entry.body.length>480;
  const content=kind==='training'?<MaterialText value={entry.body}/>:<p className="entry-body">{entry.body}</p>;
  return <article className="panel collection-entry"><header><div><div className="entry-context">
    {workAreas[entry.area]}</div>
    <h2>{title}</h2><small>{entry.author_name} · <MetaTime at={entry.created_at}/></small></div>
    {kind==='training'&&canEditTraining(viewer,entry.area)&&<IconButton icon={Pencil} label={'Редактировать урок «'+title+'»'} onClick={()=>edit(entry)}/>}
    {(kind==='training'?viewer.is_owner:entry.author===viewer.id&&canParticipate(viewer)||canDo(viewer,'entries.moderate'))&&
      <IconButton icon={Trash2} label={'Удалить запись «'+title+'»'} onClick={()=>remove(entry)}/>}</header>
    {long?<details className="entry-reading"><summary>Читать полностью</summary>{content}</details>:entry.body&&content}
    {!!files.length&&<div className="attachment-grid">{files.map(file=><Attachment key={file.id} file={file} viewer={viewer} kind={kind}/>)}</div>}
  </article>;
}
function LessonEditor({entry,close,saved}){
  const [title,setTitle]=useState(entry.title),[body,setBody]=useState(entry.body),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const lock=useRef(false);
  async function submit(event){
    event.preventDefault();if(lock.current)return;lock.current=true;setBusy(true);setError('');
    try{await api('entry/edit',{id:entry.id,version:entry.version,title,body});saved();}
    catch(e){setError(e.message);}finally{lock.current=false;setBusy(false);}
  }
  return <Dialog title="Редактировать урок" onClose={()=>{if(!busy)close();}}><form className="form" onSubmit={submit}><fieldset disabled={busy}>
    <Field label="Заголовок"><input value={title} onChange={e=>setTitle(e.target.value)} maxLength={120} required/></Field>
    <MaterialTextEditor label="Текст урока" value={body} onChange={setBody} maxLength={16000} withTable/>
    <p className="muted">Вложения сохранятся. Большое видео можно открыть по ссылке на файл в облаке; доступ к нему настройте для нужных участников.</p>
    <FormError message={error}/><button type="submit" className="button primary">{busy?'Сохраняем…':'Сохранить изменения'}</button>
  </fieldset></form></Dialog>;
}
export function useCollectionListing(path,enabled=true) {
  const [revision,setRevision]=useState(0),[listing,setListing]=useState(null),[error,setError]=useState(''),[moreBusy,setMoreBusy]=useState(false);
  const sequence=useRef(0),moreLock=useRef(false);
  const reload=useCallback(()=>setRevision(n=>n+1),[]);
  useEffect(()=>{
    const seq=++sequence.current;moreLock.current=false;setMoreBusy(false);setError('');
    if(enabled)api(path).then(data=>{if(seq===sequence.current)setListing({...data,path});})
      .catch(e=>{if(seq===sequence.current)setError(e.message);});
    return ()=>{sequence.current++;};
  },[path,enabled,revision]);
  useEffect(()=>{const wake=()=>{if(!document.hidden)reload();};document.addEventListener('visibilitychange',wake);return ()=>document.removeEventListener('visibilitychange',wake);},[reload]);
  const current=enabled&&listing?.path===path?listing:null;
  async function more() {
    if(moreLock.current||!current?.cursor)return;const seq=sequence.current;moreLock.current=true;setMoreBusy(true);setError('');
    try{const next=await api(path+'&cursor='+encodeURIComponent(current.cursor));
      if(seq===sequence.current)setListing(old=>({...old,entries:[...old.entries,...next.entries],cursor:next.cursor}));
    }catch(e){if(seq===sequence.current)setError(e.message);}finally{if(seq===sequence.current){moreLock.current=false;setMoreBusy(false);}}
  }
  return {current,error,moreBusy,more,reload};
}

export function DeleteEntryDialog({entry,close,onDeleted}) {
  const writeoff=entry.kind==='writeoff';
  const writeoffText='Списание «'+entry.item+'» будет удалено из журнала'+(entry.files?.length?' вместе с прикреплённым фото.':'.');
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function remove(){
    if(busy)return;setBusy(true);setError('');
    try{await api(writeoff?'writeoffs/remove':'entry/remove',{id:entry.id});onDeleted();}
    catch(e){setError(e.message);setBusy(false);}
  }
  return <Dialog title={writeoff?'Удалить списание?':'Удалить запись?'} onClose={()=>{if(!busy)close();}}><div className="detail-stack">
    <p>{writeoff?writeoffText:entry.kind==='invoices'?'Накладная исчезнет из журнала. Файлы будут храниться три месяца со дня загрузки.':'Запись и прикреплённые файлы будут удалены из раздела «'+sections[entry.kind]+'».'}</p><FormError message={error}/>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button>
    <button className="button danger-bg" disabled={busy} onClick={remove}>{busy?'Удаляем…':'Удалить'}</button></div></div></Dialog>;
}

export function CollectionsPage({route,viewer,today,notify,materialTabs}) {
  const kind='training',meta=labels.training;
  const allowed=materialAreas(viewer,'training');
  const area=allowed.includes(route.id)?route.id:allowed.length===1?allowed[0]:'';
  const choices=[...(allowed.length>1?[['','Все уроки']]:[]),...allowed.map(id=>[id,workAreas[id]])];
  const [form,setForm]=useState(false),[deleting,setDeleting]=useState(null),[editing,setEditing]=useState(null);
  const query=new URLSearchParams({kind,...area&&{area}}).toString();
  const {current,error,moreBusy,more,reload}=useCollectionListing('entries?'+query);
  const canAdd=allowed.some(a=>canDo(viewer,'training.publish',a));
  function saved(payload,message){
    setForm(false);goto(kind,payload.area);reload();notify(message||'Урок опубликован');
  }
  return <>
    <div className="page-heading section-heading"><h1>Материалы</h1>{canAdd&&<button className="button primary" onClick={()=>setForm(true)}><Plus size={17}/>{meta.add}</button>}</div>
    {materialTabs}
    <Filters label="Направление обучения" value={area} setValue={v=>goto(kind,v)} items={choices}/>
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button className="text-button" onClick={reload}>Повторить</button></div>}
    {!current&&!error&&<p className="list-loading" role="status">Загружаем записи…</p>}
    {current&&<div className="collection-grid">{current.entries.length?current.entries.map(e=><Entry key={e.id} entry={e} viewer={viewer} remove={setDeleting} edit={setEditing}/>) :
      <div className="panel collection-empty"><Empty icon={meta.icon} title={meta.empty}>Здесь можно открыть урок с текстом, фото или видео.</Empty></div>}</div>}
    {current?.cursor&&<button className="button secondary load-next" onClick={more} disabled={moreBusy}>{moreBusy?'Загружаем…':'Показать ещё'}</button>}
    {editing&&canEditTraining(viewer,editing.area)&&<LessonEditor entry={editing} close={()=>setEditing(null)} saved={()=>{setEditing(null);reload();notify('Урок обновлён');}}/>}
    {form&&canAdd&&<EntryForm kind={kind} viewer={viewer} day={today} area={area} close={()=>setForm(false)} onSaved={saved}/>}
    {deleting&&<DeleteEntryDialog entry={deleting} close={()=>setDeleting(null)} onDeleted={()=>{setDeleting(null);reload();notify('Запись удалена');}}/>}
  </>;
}
