import {watchWrite} from './section-diagnostics.js';
import {prepareCompatiblePhoto,isPreparedPhoto} from './compatible-photo.js';
import {PhotoPreview} from './photo-viewer.jsx';
import {boundedJson} from './api.js';
import {useRequestSignal} from './request-signal.js';
import {MediaVideo} from './media-video.jsx';
import {prepareUploadFile} from './upload-file.js';
import {uploadChunks,cancelFileUploads,forgetFileUploads,progressText,trackDirectUpload} from './chunk-upload.js';
import {MaterialText,MaterialTextEditor} from './material-text.jsx';
import {DateInput} from './date-input.jsx';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import { BookOpen,Camera,ChevronRight,Download,FileText,Film,Folder,Image as ImageIcon,Paperclip,Pencil,Plus,Trash2,X } from 'lucide-react';
import {DocumentReader} from './document-reader.jsx';
import {canDo,isLeader,canParticipate,canDownloadWorkFiles,materialAreas,canEditTraining} from '../roles.js';
import { inventoryUnits,allowedFile,branchLabel,bytesLabel,invoiceLocationDetail,invoiceLocations,invoicePayments,collectionFileLimit,fileType,maxFiles,officeTypes,sections,workAreas } from '../collections.js';
import { api,sessionHeaders,Dialog,Empty,Field,Filters,FormError,IconButton,MetaTime,Select } from './ui.jsx';
import { titleDay } from '../shared.js';
import { goto } from './navigation.js';

const labels={
  training:{add:'Добавить урок',empty:'Уроков пока нет',icon:BookOpen},
  invoices:{add:'Загрузить накладную'}
};
const branchName=b=>[branchLabel(b.id,[b]),invoiceLocationDetail(b)].filter(Boolean).join(' · ');
const plurals=new Intl.PluralRules('ru');
import {deferredResource} from './deferred-resource.js';
let lessonCopy;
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

function directUpload(id,file,onProgress) {
  const failed=watchWrite('entry/upload',true);
  let release;
  return new Promise((resolve,reject)=>{
    const req=new XMLHttpRequest();
    release=trackDirectUpload(file,req);
    req.open('PUT','/api/entry/upload?id='+encodeURIComponent(id));
    req.timeout=120000;
    req.onloadend=release;
    req.setRequestHeader('Content-Type','application/octet-stream');
    for(const [name,value] of Object.entries(sessionHeaders()))req.setRequestHeader(name,value);
    req.upload.onprogress=e=>onProgress(Math.min(file.size,e.loaded));
    req.onload=()=>{
      if(req.status>=200&&req.status<300){onProgress(file.size);resolve();return;}
      failed?.(null,req.status);
      let message='Загрузка не удалась. Попробуйте ещё раз.';
      let code;
      try{const response=JSON.parse(req.responseText);message=response.error||message;code=response.code;}catch{}
      reject(Object.assign(new Error(message),{status:req.status,code}));
    };
    const interrupted=()=>reject(new Error('Связь прервалась. Нажмите «Повторить загрузку».'));
    req.onabort=interrupted;
    req.onerror=()=>{failed?.();interrupted();};
    req.ontimeout=()=>{
      failed?.({code:'request_timeout'});
      reject(new Error('Не удалось подтвердить загрузку. Нажмите «Повторить загрузку».'));
    };
    req.send(file);
  }).finally(()=>release?.());
}
export function upload(id,file,onProgress){return file.size<=8*1024*1024||!file.type.startsWith('video/')&&file.size<=20*1024*1024?directUpload(id,file,onProgress):uploadChunks({target:'entry',file:{id}},file,onProgress);}
export function EntryForm({kind,viewer,area,day,initialBranch,close,onSaved}) {
  const signal=useRequestSignal(viewer.id+'/'+viewer.active_format);
  const training=kind==='training',invoice=kind==='invoices';
  const choices=Object.entries(workAreas).filter(([key])=>materialAreas(viewer,'training').includes(key)&&canDo(viewer,'training.publish',key));
  const [department,setDepartment]=useState(choices.some(([id])=>id===area)?area:choices[0]?.[0]||'bar');
  const points=invoice?invoiceLocations(viewer.task_locations||viewer.locations,viewer.active_format):[];
  const [location,setLocation]=useState(()=>points.find(p=>p.id===initialBranch)?.id||''),[payment,setPayment]=useState('');
  const [date,setDate]=useState(day),[title,setTitle]=useState(''),[body,setBody]=useState(''),[files,setFiles]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(null),[adding,setAdding]=useState(false);
  const lock=useRef(false),attempt=useRef(null),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  const currentFiles=useRef(files);currentFiles.current=files;
  useEffect(()=>()=>{for(const item of currentFiles.current)cancelFileUploads(item.file);},[]);
  async function addFiles(event) {
    const incoming=Array.from(event.target.files||[]);event.target.value='';
    setAdding(true);
    try{
      if(files.length+incoming.length>maxFiles)throw new Error('В одну запись помещается до восьми файлов.');
      const valid=await Promise.all(incoming.map(async raw=>{
        let {file,mime}=await prepareUploadFile(raw);
        if(mime==='image/jpeg'){file=await prepareCompatiblePhoto(file,collectionFileLimit(kind,mime));mime=file.type;}
        if(!allowedFile(kind,mime))throw new Error('Выберите подходящий формат для файла «'+file.name+'».');
        const limit=collectionFileLimit(kind,mime);
        if(!file.size||file.size>limit)throw new Error('Файл «'+file.name+'» должен быть непустым и не больше '+bytesLabel(limit)+'.');
        return {key:crypto.randomUUID(),file,mime,prepared:isPreparedPhoto(file)};
      }));
      setFiles(old=>[...old,...valid]);setError('');
    }catch(e){setError(e.message);}finally{setAdding(false);}
  }
  async function visualCopy(item){
    const {default:makeLessonPdf}=await (lessonCopy??=deferredResource(()=>import('./lesson-pdf.js'),null,'makeLessonPdf')).mounted();
    const copy=await makeLessonPdf(item.file,collectionFileLimit(kind,item.mime),(page,total)=>setProgress({text:'Подготовка безопасной копии PDF · страница '+page+' / '+total,value:100*page/total}));
    return {...item,key:crypto.randomUUID(),file:copy,prepared:true};
  }
  async function submit(event) {
    event.preventDefault();if(lock.current||adding)return;
    if(!files.length&&(!training||!body.trim())){setError(training?'Добавьте текст урока или файл.':'Прикрепите файл.');return;}
    lock.current=true;setBusy(true);setError('');
    let working=files.slice(),prepared=0;
    try{
      const fields={kind,area:department,branch:location,day:date,title,body,...(invoice&&{payment})};
      uploadLoop:for(;;){
        if(signal.aborted)throw Object.assign(Error('Загрузка отменена.'),{cancelled:true});
        const fingerprint=JSON.stringify([fields,working.map(f=>f.key)]);
        if(attempt.current?.fingerprint!==fingerprint){
          const manifest=working.map(({file,mime})=>({id:crypto.randomUUID(),name:file.name,mime,size:file.size}));
          attempt.current={fingerprint,payload:{...fields,id:crypto.randomUUID(),files:manifest}};
        }
        const {payload}=attempt.current,total=working.reduce((sum,x)=>sum+x.file.size,0);
        setProgress({text:'Подготовка записи…',value:0});
        const started=await boundedJson('entry/begin',payload,60000,signal);
        if(!started.ready){
          let sent=0,restart=false;
          for(const [i,item] of working.entries()){
            if(signal.aborted)throw Object.assign(Error('Загрузка отменена.'),{cancelled:true});
            const id=payload.files[i].id;
            if(!started.uploaded.includes(id)){
              const report=(n,phase)=>!signal.aborted&&setProgress({text:phase==='checking'?'Проверяем содержимое · '+item.file.name:progressText(i+1,working.length,sent+n,total),value:Math.round(100*(sent+n)/total)});
              report(0);
              try{await upload(id,item.file,report);}
              catch(e){
                if(training&&e.status===415&&item.mime==='application/pdf'&&!item.prepared){
                  const copy=await visualCopy(item);if(signal.aborted)throw Object.assign(Error('Загрузка отменена.'),{cancelled:true});working=working.map(f=>f.key===item.key?copy:f);setFiles(working);
                  attempt.current=null;prepared++;restart=true;break;
                }
                if(invoice&&item.mime.startsWith('image/')&&e.status===415&&e.code==='unsupported_file_structure'){throw Error('Файл «'+item.file.name+'» не принят. Остальные загрузки сохранены. Выберите другую фотографию для новой записи; принятые файлы повторно не отправляем.');}
                throw e;
              }
            }
            sent+=item.file.size;
          }
          if(restart)continue uploadLoop;
          setProgress({text:'Сохраняем запись…',value:100});await boundedJson('entry/publish',{id:payload.id},60000,signal);
        }
        for(const item of working)forgetFileUploads(item.file);
        if(mounted.current&&!signal.aborted)onSaved(payload,prepared?'Урок опубликован. Неподдерживаемый PDF сохранён как визуальная копия.':undefined);
        break;
      }
    }catch(e){if(!signal.aborted){setError(e.message||'Не удалось прочитать PDF. Приложите ссылку на оригинал.');setProgress(null);}}
    finally{lock.current=false;if(!signal.aborted)setBusy(false);}
  }
  const photoAccept='.jpg,.jpeg,.jfif,.png,.gif,.webp,.heic,.heif,.avif';
  const officeAccept='.docx,.xlsx';
  const accept=photoAccept+(invoice?',.pdf,'+officeAccept:',.mp4,.mov,.m4v,.webm'+(training?',.pdf,'+officeAccept:''));
  const fields=<fieldset disabled={busy}>
      {training?<Field label="Направление"><Select value={department} onChange={e=>setDepartment(e.target.value)}>{choices.map(([k,n])=><option key={k} value={k}>{n}</option>)}</Select></Field>:
        <Field label="Точка" requiredMark><Select aria-label="Точка" required value={location} onChange={e=>setLocation(e.target.value)}><option value="">Выберите точку</option>{points.map(b=><option key={b.id} value={b.id}>{branchName(b)}</option>)}</Select></Field>}
      {invoice&&<Field label="Оплата" requiredMark><Select aria-label="Оплата" required value={payment} onChange={e=>setPayment(e.target.value)}>
        <option value="">Выберите статус оплаты</option>{Object.entries(invoicePayments).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Select></Field>}
      {invoice&&<DateInput label="День накладной" required min="2000-01-01" max="2099-12-31" value={date} onChange={setDate}/>}
      <Field label={training?'Название урока':'Поставщик и номер (необязательно)'}>
        <input required={training} maxLength={120} placeholder={invoice?'Например, Ферма № 127':undefined} value={title} onChange={e=>setTitle(e.target.value)}/></Field>
      {training?<><p className="muted">Можно приложить файлы или указать ссылку на файл в облаке.</p><MaterialTextEditor label="Текст урока" withTable value={body} maxLength={16000} onChange={setBody}/></>:<Field label="Комментарий (необязательно)"><textarea rows={2} maxLength={16000} value={body} onChange={e=>setBody(e.target.value)}/></Field>}
      {(invoice||isLeader(viewer))&&<><div className="file-picks"><label className="button secondary file-pick"><Paperclip size={17}/>{invoice?'Файлы':'Выбрать файлы'}<input type="file" multiple accept={accept} aria-label="Выбрать файлы" onChange={addFiles}/></label>
        {invoice&&<label className="button secondary file-pick"><Camera size={17}/>Снять фото<input type="file" accept="image/*" capture="environment" onChange={addFiles} aria-label="Снять фото накладной"/></label>}</div>
      <p className="upload-help">{invoice?'Фото, PDF, Word DOCX или Excel XLSX — до 8 файлов по 20 МБ.':`До 8 файлов. ${training?'Фото, PDF, DOCX и XLSX':'Фото'} по 20 МБ, видео MP4, MOV, WebM до ${collectionFileLimit(kind,'video/mp4')/1024/1024} МиБ.`}</p></>}
      {!!files.length&&<ul className="selected-files">{files.map(item=><li key={item.key}><Paperclip size={15}/><span>{item.file.name}<small>{bytesLabel(item.file.size)}</small></span><IconButton icon={X} label={'Убрать '+item.file.name} onClick={()=>{cancelFileUploads(item.file);setFiles(old=>old.filter(f=>f.key!==item.key));}}/></li>)}</ul>}
    </fieldset>;
  const saveButton=<button type="submit" className="button primary" disabled={busy||adding}>
    {adding?'Подготавливаем файлы…':busy?'Загрузка…':error&&attempt.current?'Повторить загрузку':training?'Опубликовать урок':'Сохранить'}
  </button>;
  function dismiss(){if(!lock.current)close();}
  return <Dialog title={labels[kind].add} onClose={dismiss} busy={invoice&&busy} className={invoice?'invoice-dialog':''} wide>
    <form className="form upload-form" onSubmit={submit}>
      {invoice?<div className="invoice-fields">{fields}</div>:fields}
      {busy&&progress&&<div className="upload-progress" role="status"><span>{progress.text}</span><progress max={100} value={progress.value}/></div>}
      <FormError message={error}/>
      {invoice?<div className="form-actions">
        <button type="button" className="button secondary" disabled={busy} onClick={dismiss}>Отмена</button>
        {saveButton}
      </div>:saveButton}
    </form>
  </Dialog>;
}
export function Attachment({file,invoice=false,viewer=null,kind}) {
  const original=invoice||kind==='writeoff'?canDownloadWorkFiles(viewer):canDo(viewer,'files.download');
  const src=(original?'/api/attachment?id=':'/api/media-preview?id=')+encodeURIComponent(file.id);
  const image=file.mime.startsWith('image/'),video=file.mime.startsWith('video/'),office=officeTypes.includes(file.mime);
  const Icon=image?ImageIcon:video?Film:FileText;
  return <figure className={'attachment'+(invoice?' invoice-photo':'')}>
    {office?original?<a className="attachment-open" href={src+'&download=1'} download={file.name}><Icon size={24}/>Скачать {file.mime.endsWith('.document')?'Word DOCX':'Excel XLSX'}</a>:
      <p className="attachment-open"><Icon size={24}/>Документ доступен для скачивания руководителю.</p>:
      !original&&file.mime==='application/pdf'?<DocumentReader id={file.id} name={file.name} source={invoice?'invoices':kind}/>:
      image?<PhotoPreview src={src} name={file.name} mime={file.mime} original={original} download={original?src+'&download=1':undefined}/>:
      video?<MediaVideo key={src} original={original} src={src} label={file.name}/>:
      <a className="attachment-open" href={src} target="_blank" rel="noreferrer"><Icon size={24}/>Открыть PDF</a>}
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
    {kind==='training'&&mayAttachLesson(viewer,entry.area)&&<IconButton icon={Paperclip} label={'Добавить файлы к уроку «'+title+'»'} onClick={()=>edit(entry)}/>}
    {kind==='training'&&canEditTraining(viewer,entry.area)&&<IconButton icon={Pencil} label={'Редактировать урок «'+title+'»'} onClick={()=>edit(entry)}/>}
    {(kind==='training'?viewer.is_owner:entry.author===viewer.id&&canParticipate(viewer)||canDo(viewer,'entries.moderate')||kind==='invoices'&&viewer.staff_access)&&
      <IconButton icon={Trash2} label={'Удалить запись «'+title+'»'} onClick={()=>remove(entry)}/>}</header>
    {long?<details className="entry-reading"><summary>Читать полностью</summary>{content}</details>:entry.body&&content}
    {!!files.length&&<div className="attachment-grid">{files.map(file=><Attachment key={file.id} file={file} viewer={viewer} kind={kind}/>)}</div>}
  </article>;
}
function mayAttachLesson(viewer,area){return Boolean(viewer?.staff_access&&viewer.active_format==='brew'&&isLeader(viewer)&&materialAreas(viewer,'training').includes(area)&&canDo(viewer,'training.publish',area));}
function LessonEditor({entry,viewer,close,saved}){
  const signal=useRequestSignal(viewer.id+'/'+viewer.active_format+'/'+entry.id);
  const [title,setTitle]=useState(entry.title),[body,setBody]=useState(entry.body),[busy,setBusy]=useState(false),[error,setError]=useState(''),[files,setFiles]=useState([]),[adding,setAdding]=useState(false),[progress,setProgress]=useState(null);
  const lock=useRef(false),attempt=useRef(null),latestFiles=useRef([]);latestFiles.current=files;
  const mayEdit=canEditTraining(viewer,entry.area),mayAttach=mayAttachLesson(viewer,entry.area);
  useEffect(()=>()=>{for(const item of latestFiles.current)cancelFileUploads(item.file);if(attempt.current)boundedJson('entry/cancel-upload',{id:attempt.current.operation},20000).catch(()=>{});},[]);
  async function add(event){
    const incoming=Array.from(event.target.files||[]);event.target.value='';if(!incoming.length)return;setAdding(true);setError('');
    try{
      if((entry.files?.length||0)+files.length+incoming.length>maxFiles)throw Error('В уроке может быть до восьми файлов.');
      const next=await Promise.all(incoming.map(async raw=>{let {file,mime}=await prepareUploadFile(raw);const limit=collectionFileLimit('training',mime);if(mime==='image/jpeg'){file=await prepareCompatiblePhoto(file,limit);mime=file.type;}if(!allowedFile('training',mime)||!file.size||file.size>limit)throw Error('Выберите другой файл «'+file.name+'». Максимум '+bytesLabel(limit)+'.');return {key:crypto.randomUUID(),file,mime,prepared:isPreparedPhoto(file)};}));
      setFiles(old=>[...old,...next]);
    }catch(e){setError(e.message);}finally{setAdding(false);}
  }
  async function submit(event){
    event.preventDefault();if(lock.current||adding)return;lock.current=true;setBusy(true);setError('');
    try{
      if(!files.length){await boundedJson('entry/edit',{id:entry.id,version:entry.version,title,body},20000,signal);if(!signal.aborted)saved();return;}
      const content=mayEdit?{title,body}:{},fingerprint=JSON.stringify([content,files.map(f=>f.key)]);
      if(attempt.current?.fingerprint!==fingerprint){
        if(attempt.current){for(const item of files)cancelFileUploads(item.file);await boundedJson('entry/cancel-upload',{id:attempt.current.operation},20000,signal);}
        attempt.current={fingerprint,operation:crypto.randomUUID(),manifest:files.map(item=>({id:crypto.randomUUID(),name:item.file.name,mime:item.mime,size:item.file.size}))};
      }
      const {operation,manifest}=attempt.current,fields={id:entry.id,version:entry.version,operation,...content};
      const started=await boundedJson('entry/files-begin',{...fields,files:manifest},60000,signal);
      if(!started.ready){let sent=0;const total=files.reduce((n,f)=>n+f.file.size,0);
        for(const [index,item] of files.entries()){
          if(signal.aborted)throw Object.assign(Error('Загрузка отменена.'),{cancelled:true});
          if(!started.uploaded.includes(manifest[index].id))await upload(manifest[index].id,item.file,(n,phase)=>!signal.aborted&&setProgress({text:phase==='checking'?'Проверяем содержимое…':progressText(index+1,files.length,sent+n,total),value:Math.round((sent+n)*100/total)}));sent+=item.file.size;
        }
        setProgress({text:'Сохраняем…',value:100});await boundedJson('entry/files-publish',fields,60000,signal);
      }
      for(const item of files)forgetFileUploads(item.file);attempt.current=null;if(!signal.aborted)saved();
    }catch(e){if(!signal.aborted)setError(e.message);}finally{lock.current=false;if(!signal.aborted){setBusy(false);setProgress(null);}}
  }
  return <Dialog title="Редактировать урок" onClose={()=>{if(!busy)close();}}><form className="form lesson-edit-form upload-form" onSubmit={submit}><fieldset disabled={busy||adding}>
    <fieldset disabled={!mayEdit}><Field label="Заголовок"><input value={title} onChange={e=>setTitle(e.target.value)} maxLength={120} required/></Field>
    <MaterialTextEditor label="Текст урока" value={body} onChange={setBody} maxLength={16000} withTable/></fieldset>
    {!!entry.files?.length&&<p className="muted">Прежние вложения сохранятся. Файлов в уроке — {entry.files.length}.</p>}
    {mayAttach&&<><label className="button secondary file-pick"><Paperclip size={17}/>Добавить файлы к уроку<input aria-label="Добавить файлы к уроку" type="file" multiple accept="image/*,.jfif,.heic,.heif,.avif,.pdf,.docx,.xlsx,.mov,.mp4,.m4v,.webm" onChange={add}/></label><p className="upload-help">Фото, PDF, DOCX и XLSX до 20 МиБ. Видео MP4, MOV, WebM до 800 МиБ. До восьми файлов вместе с прежними.</p></>}
    {!!files.length&&<ul className="selected-files">{files.map(item=><li key={item.key}><Paperclip size={15}/><span>{item.file.name}<small>{bytesLabel(item.file.size)}</small></span><IconButton icon={X} label={'Убрать '+item.file.name} onClick={()=>{cancelFileUploads(item.file);setFiles(old=>old.filter(f=>f.key!==item.key));}}/></li>)}</ul>}
  </fieldset>
    {busy&&progress&&<div className="upload-progress" role="status"><span>{progress.text}</span><progress max={100} value={progress.value}/></div>}
    <FormError message={error}/><button type="submit" className="button primary" disabled={busy||adding||!mayEdit&&!files.length}>{busy?'Сохраняем…':error&&files.length?'Повторить загрузку':'Сохранить изменения'}</button>
  </form></Dialog>;
}
export function useCollectionListing(path,enabled=true) {
  const [revision,setRevision]=useState(0),[listing,setListing]=useState(null),[error,setError]=useState(''),[moreBusy,setMoreBusy]=useState(false);
  const sequence=useRef(0),moreLock=useRef(false);
  const reload=useCallback(options=>{if(options?.clear===true){sequence.current++;moreLock.current=false;setMoreBusy(false);setListing(null);}setRevision(n=>n+1);},[]);
  useEffect(()=>{
    const seq=++sequence.current;moreLock.current=false;setMoreBusy(false);setError('');
    const controller=new AbortController();
    if(enabled)api(path,undefined,controller.signal).then(data=>{if(seq===sequence.current)setListing({...data,path});})
      .catch(e=>{if(seq===sequence.current)setError(e.message);});
    return ()=>{sequence.current++;controller.abort();};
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

export function writeoffMeasure({quantity,unit}){
  const amount=quantity?.replace('.',','),label=inventoryUnits[unit];
  if(!amount)return label?'Единица — '+label:'Количество не указано';
  return amount+(label?' '+label:' без единицы');
}

export function DeleteEntryDialog({entry,close,onDeleted}) {
  const writeoff=entry.kind==='writeoff';
  const journal=writeoff||entry.kind==='invoices';
  const name=writeoff?'Списание «'+entry.item+'» · '+writeoffMeasure(entry):'Накладная «'+(entry.title||'Без названия')+'»';
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function remove(){
    if(busy)return;setBusy(true);setError('');
    try{await api(writeoff?'writeoffs/remove':'entry/remove',{id:entry.id,...journal&&{revision:entry.revision}});onDeleted();}
    catch(e){setError(e.message);setBusy(false);}
  }
  return <Dialog title={journal?'Убрать из списка?':'Удалить запись?'} onClose={()=>{if(!busy)close();}}><div className="detail-stack">
    <p className="entry-removal-description">{journal?name+' · '+(entry.branchName||branchLabel(entry.branch))+' · '+titleDay(entry.day,{day:'numeric',month:'long',year:'numeric'})+' — запись исчезнет из журнала у всех сотрудников. История и файлы сохранятся.':'Запись и прикреплённые файлы будут удалены из раздела «'+sections[entry.kind]+'».'}</p><FormError message={error}/>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button>
    <button className="button danger-bg" disabled={busy} onClick={remove}>{journal?(busy?'Убираем…':'Убрать'):(busy?'Удаляем…':'Удалить')}</button></div></div></Dialog>;
}

export function CollectionsPage({route,viewer,today,notify}) {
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
    <header className="section-heading"><h2>Обучение</h2>{canAdd&&<button className="button primary" onClick={()=>setForm(true)}><Plus size={17}/>{meta.add}</button>}</header>
    <Filters label="Направление обучения" value={area} setValue={v=>goto(kind,v)} items={choices}/>
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button className="text-button" onClick={reload}>Повторить</button></div>}
    {!current&&!error&&<p className="list-loading" role="status">Загружаем записи…</p>}
    {current&&<div className="collection-grid">{current.entries.length?current.entries.map(e=><Entry key={e.id} entry={e} viewer={viewer} remove={setDeleting} edit={setEditing}/>) :
      <div className="panel collection-empty"><Empty icon={meta.icon} title={meta.empty}>Здесь можно открыть урок с текстом, фото или видео.</Empty></div>}</div>}
    {current?.cursor&&<button className="button secondary load-next" onClick={more} disabled={moreBusy}>{moreBusy?'Загружаем…':'Показать ещё'}</button>}
    {editing&&(canEditTraining(viewer,editing.area)||mayAttachLesson(viewer,editing.area))&&<LessonEditor viewer={viewer} entry={editing} close={()=>setEditing(null)} saved={()=>{setEditing(null);reload();notify('Урок обновлён');}}/>}
    {form&&canAdd&&<EntryForm kind={kind} viewer={viewer} day={today} area={area} close={()=>setForm(false)} onSaved={saved}/>}
    {deleting&&<DeleteEntryDialog entry={deleting} close={()=>setDeleting(null)} onDeleted={()=>{setDeleting(null);reload();notify('Запись удалена');}}/>}
  </>;
}
