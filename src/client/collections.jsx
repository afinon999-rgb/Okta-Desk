import {DateInput} from './date-input.jsx';
import React,{useCallback,useEffect,useRef,useState} from 'react';
import { BookOpen,Camera,Download,FileText,Film,Image as ImageIcon,Paperclip,Plus,Trash2,X } from 'lucide-react';
import {DocumentReader,InlinePhoto} from './document-reader.jsx';
import {canDo,isLeader,canParticipate,canDownloadWorkFiles} from '../roles.js';
import { allowedFile,branches,branchById,bytesLabel,cities,collectionFileLimit,fileType,maxFiles,sections,workAreas } from '../collections.js';
import { api,sessionHeaders,Dialog,Empty,Field,Filters,FormError,IconButton,MetaTime,Select } from './ui.jsx';
import { goto } from './navigation.js';

const labels={
  training:{add:'Добавить урок',empty:'Уроков пока нет',icon:BookOpen},
  content:{add:'Добавить контент',empty:'В этой подборке пока нет контента',icon:Camera},
  invoices:{add:'Загрузить накладную'}
};
const branchName=b=>b.place+' · '+b.address;
function upload(id,file,onProgress) {
  return new Promise((resolve,reject)=>{
    const req=new XMLHttpRequest();
    req.open('PUT','/api/entry/upload?id='+encodeURIComponent(id));
    req.setRequestHeader('Content-Type','application/octet-stream');
    for(const [name,value] of Object.entries(sessionHeaders()))req.setRequestHeader(name,value);
    req.upload.onprogress=e=>onProgress(Math.min(file.size,e.loaded));
    req.onload=()=>{
      if(req.status>=200&&req.status<300){onProgress(file.size);resolve();return;}
      let message='Загрузка не удалась. Попробуйте ещё раз.';
      try{message=JSON.parse(req.responseText).error||message;}catch{}
      reject(new Error(message));
    };
    req.onerror=req.onabort=()=>reject(new Error('Связь прервалась. Нажмите «Повторить загрузку».'));
    req.send(file);
  });
}
export function EntryForm({kind,viewer,area,city,branch,day,close,onSaved}) {
  const training=kind==='training',invoice=kind==='invoices';
  const choices=Object.entries(workAreas).filter(([key])=>canDo(viewer,'training.publish',key));
  const [department,setDepartment]=useState(choices.some(([id])=>id===area)?area:choices[0]?.[0]||'bar');
  const points=branches.filter(b=>b.city===city);
  const [location,setLocation]=useState(branch||(points.length===1?points[0].id:''));
  const [date,setDate]=useState(day),[title,setTitle]=useState(''),[body,setBody]=useState(''),[files,setFiles]=useState([]);
  const [busy,setBusy]=useState(false),[error,setError]=useState(''),[progress,setProgress]=useState(null);
  const lock=useRef(false),attempt=useRef(null),mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
  function addFiles(event) {
    const incoming=Array.from(event.target.files||[]);event.target.value='';
    try{
      if(files.length+incoming.length>maxFiles)throw new Error('В одну запись помещается до восьми файлов.');
      const valid=incoming.map(file=>{
        const mime=fileType(file.name,file.type);
        if(!allowedFile(kind,mime))throw new Error('Выберите подходящий формат для файла «'+file.name+'».');
        const limit=collectionFileLimit(kind,mime);
        if(!file.size||file.size>limit)throw new Error('Файл «'+file.name+'» должен быть непустым и не больше '+bytesLabel(limit)+'.');
        return {key:crypto.randomUUID(),file,mime};
      });
      setFiles(old=>[...old,...valid]);setError('');
    }catch(e){setError(e.message);}
  }
  async function submit(event) {
    event.preventDefault();if(lock.current)return;
    if(!files.length&&(!training||!body.trim())){setError(training?'Добавьте текст урока или файл.':'Прикрепите файл.');return;}
    lock.current=true;setBusy(true);setError('');
    try{
      const fields={kind,area:department,branch:location,day:date,title,body};
      const fingerprint=JSON.stringify([fields,files.map(f=>f.key)]);
      if(attempt.current?.fingerprint!==fingerprint){
        const manifest=files.map(({file,mime})=>({id:crypto.randomUUID(),name:file.name,mime,size:file.size}));
        attempt.current={fingerprint,payload:{...fields,id:crypto.randomUUID(),files:manifest}};
      }
      const {payload}=attempt.current;
      const total=files.reduce((sum,x)=>sum+x.file.size,0);
      setProgress({text:'Подготовка записи…',value:0});
      const started=await api('entry/begin',payload);
      if(!started.ready){
        let sent=0;
        for(const [i,item] of files.entries()){
          const id=payload.files[i].id;
          if(!started.uploaded.includes(id)){
            const report=n=>setProgress({text:'Файл '+(i+1)+' из '+files.length+' · '+item.file.name,value:Math.round(100*(sent+n)/total)});
            report(0);await upload(id,item.file,report);
          }
          sent+=item.file.size;
        }
        setProgress({text:'Сохраняем запись…',value:100});await api('entry/publish',{id:payload.id});
      }
      if(mounted.current)onSaved(payload);
    }catch(e){setError(e.message);setProgress(null);}
    finally{lock.current=false;setBusy(false);}
  }
  const photoAccept='.jpg,.jpeg,.png,.gif,.webp,.heic,.heif,.avif';
  const accept=photoAccept+(invoice?',.pdf':',.mp4,.mov,.m4v,.webm'+(training?',.pdf':''));
  return <Dialog title={labels[kind].add} onClose={()=>{if(!lock.current)close();}} wide>
    <form className="form upload-form" onSubmit={submit}><fieldset disabled={busy}>
      {training?<Field label="Направление"><Select value={department} onChange={e=>setDepartment(e.target.value)}>{choices.map(([k,n])=><option key={k} value={k}>{n}</option>)}</Select></Field>:
        <Field label="Кофейня"><Select required value={location} onChange={e=>setLocation(e.target.value)}><option value="">Выберите точку</option>{branches.map(b=><option key={b.id} value={b.id}>{branchName(b)}</option>)}</Select></Field>}
      {invoice&&<DateInput label="День накладной" required min="2000-01-01" max="2099-12-31" value={date} onChange={setDate}/>}
      <Field label={training?'Название урока':invoice?'Поставщик и номер накладной (необязательно)':'Название съёмки (необязательно)'}>
        <input required={training} maxLength={120} placeholder={invoice?'Например, Молочная ферма № 127':undefined} value={title} onChange={e=>setTitle(e.target.value)}/></Field>
      <Field label={training?'Текст урока':'Комментарий (необязательно)'}><textarea rows={training?5:2} maxLength={16000} value={body} onChange={e=>setBody(e.target.value)}/></Field>
      {(invoice||isLeader(viewer))&&<><div className="file-picks"><label className="button secondary file-pick"><Paperclip size={17}/>Выбрать файлы<input type="file" multiple accept={accept} aria-label="Выбрать файлы" onChange={addFiles}/></label>
        {invoice&&<label className="button secondary file-pick"><Camera size={17}/>Снять фото<input type="file" accept="image/*" capture="environment" onChange={addFiles} aria-label="Снять фото накладной"/></label>}</div>
      <p className="upload-help">{invoice?'Фото или PDF, до 8 файлов по 20 МБ.':`До 8 файлов. ${training?'Фото и PDF':'Фото'} по 20 МБ, видео до ${bytesLabel(collectionFileLimit(kind,'video/mp4'))}.`}</p></>}
      {!!files.length&&<ul className="selected-files">{files.map(item=><li key={item.key}><Paperclip size={15}/><span>{item.file.name}<small>{bytesLabel(item.file.size)}</small></span><IconButton icon={X} label={'Убрать '+item.file.name} onClick={()=>setFiles(old=>old.filter(f=>f.key!==item.key))}/></li>)}</ul>}
    </fieldset>
    {busy&&progress&&<div className="upload-progress" role="status"><span>{progress.text}</span><progress max={100} value={progress.value}/></div>}
    <FormError message={error}/><button className="button primary" disabled={busy}>{busy?'Загрузка…':error&&attempt.current?'Повторить загрузку':training?'Опубликовать урок':'Сохранить'}</button>
    </form></Dialog>;
}
export function Attachment({file,invoice=false,viewer=null,kind}) {
  const original=invoice?canDownloadWorkFiles(viewer):canDo(viewer,'files.download');
  const [failed,setFailed]=useState(false),src=(original?'/api/attachment?id=':'/api/media-preview?id=')+encodeURIComponent(file.id);
  const image=file.mime.startsWith('image/'),video=file.mime.startsWith('video/');
  const Icon=image?ImageIcon:video?Film:FileText;
  return <figure className={'attachment'+(invoice?' invoice-photo':'')}>
    {!original&&file.mime==='application/pdf'?<DocumentReader id={file.id} name={file.name} source={invoice?'invoices':kind}/>:!original&&failed?<p>Просмотр этого формата на устройстве недоступен.</p>:
      !original&&image?<InlinePhoto src={src} name={file.name} onError={()=>setFailed(true)}/>:image&&!failed?<a href={src} target="_blank" rel="noreferrer" aria-label={'Открыть '+file.name}><img loading="lazy" alt={file.name} src={src} onError={()=>setFailed(true)}/></a>:
      video&&!failed?<video controls onContextMenu={original?undefined:e=>e.preventDefault()} controlsList={original?undefined:"nodownload"} playsInline preload="metadata" aria-label={file.name} src={src} onError={()=>setFailed(true)}/>:
      <a className="attachment-open" href={src} target="_blank" rel="noreferrer"><Icon size={24}/>{failed?'Открыть оригинал':'Открыть PDF'}</a>}
    <figcaption><span>{file.name}<small>{bytesLabel(file.size)}</small></span>
      {original&&<a href={src+'&download=1'} download={file.name} aria-label={'Скачать '+file.name}><Download size={17}/>{invoice&&'Скачать'}</a>}</figcaption>
  </figure>;
}
function Entry({entry,viewer,remove}) {
  const {kind,files}=entry,branch=branchById(entry.branch);
  const title=entry.title||'Съёмка';
  const long=entry.body.length>480;
  return <article className="panel collection-entry"><header><div><div className="entry-context">
    {kind==='training'?workAreas[entry.area]:branchName(branch)}</div>
    <h2>{title}</h2><small>{entry.author_name} · <MetaTime at={entry.created_at}/></small></div>
    {(entry.author===viewer.id&&canParticipate(viewer)||canDo(viewer,'entries.moderate')||(kind==='training'&&canDo(viewer,'training.publish',entry.area)))&&
      <IconButton icon={Trash2} label={'Удалить запись «'+title+'»'} onClick={()=>remove(entry)}/>}</header>
    {long?<details className="entry-reading"><summary>Читать полностью</summary><p>{entry.body}</p></details>:entry.body&&<p className="entry-body">{entry.body}</p>}
    {!!files.length&&<div className="attachment-grid">{files.map(file=><Attachment key={file.id} file={file} viewer={viewer} kind={kind}/>)}</div>}
  </article>;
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
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function remove(){
    if(busy)return;setBusy(true);setError('');
    try{await api('entry/remove',{id:entry.id});onDeleted();}
    catch(e){setError(e.message);setBusy(false);}
  }
  return <Dialog title="Удалить запись?" onClose={()=>{if(!busy)close();}}><div className="detail-stack">
    <p>Запись и прикреплённые файлы будут удалены из раздела «{sections[entry.kind]}».</p><FormError message={error}/>
    <div className="button-row"><button className="button secondary" disabled={busy} onClick={close}>Отмена</button>
    <button className="button danger-bg" disabled={busy} onClick={remove}>{busy?'Удаляем…':'Удалить'}</button></div></div></Dialog>;
}

export function CollectionsPage({route,viewer,today,notify,materialTabs}) {
  const kind=route.name,training=kind==='training',content=kind==='content',meta=labels[kind];
  const area=training&&Object.hasOwn(workAreas,route.id)?route.id:'',city=content&&Object.hasOwn(cities,route.id)?route.id:'';
  const [point,setPoint]=useState(''),[form,setForm]=useState(false),[deleting,setDeleting]=useState(null);
  const pointFilter=content&&branchById(point)?.city===city?point:'';
  const query=new URLSearchParams({kind,...area&&{area},...city&&{city},...pointFilter&&{branch:pointFilter}}).toString();
  const {current,error,moreBusy,more,reload}=useCollectionListing('entries?'+query);
  const canAdd=training?Object.keys(workAreas).some(a=>canDo(viewer,'training.publish',a)):canDo(viewer,'content.publish');
  function saved(payload) {
    setForm(false);setPoint('');
    goto(kind,training?payload.area:branchById(payload.branch).city);
    reload();notify(training?'Урок опубликован':'Контент добавлен');
  }
  return <>
    <div className="page-heading section-heading"><h1>{training?'Материалы':sections[kind]}</h1>{canAdd&&<button className="button primary" onClick={()=>setForm(true)}><Plus size={17}/>{meta.add}</button>}</div>
    {materialTabs}
    {training&&<Filters label="Направление обучения" value={area} setValue={v=>goto(kind,v)} items={Object.entries({'':'Все уроки',...workAreas})}/>}
    {content&&<div className="content-filters"><Filters label="Город съёмки" value={city} setValue={v=>{setPoint('');goto(kind,v);}} items={Object.entries({'':'Все города',...cities})}/>
      {city==='pyatigorsk'&&<Select aria-label="Точка в Пятигорске" value={pointFilter} onChange={e=>setPoint(e.target.value)}><option value="">Обе кофейни</option>{branches.filter(b=>b.city===city).map(b=><option value={b.id} key={b.id}>{b.address}</option>)}</Select>}</div>}
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button className="text-button" onClick={reload}>Повторить</button></div>}
    {!current&&!error&&<p className="list-loading" role="status">Загружаем записи…</p>}
    {current&&<div className="collection-grid">{current.entries.length?current.entries.map(e=><Entry key={e.id} entry={e} viewer={viewer} remove={setDeleting}/>) :
      <div className="panel collection-empty"><Empty icon={meta.icon} title={meta.empty}>{training?'Здесь можно открыть урок с текстом, фото или видео.':'Здесь команда собирает фото и видео для Instagram.'}</Empty></div>}</div>}
    {current?.cursor&&<button className="button secondary load-next" onClick={more} disabled={moreBusy}>{moreBusy?'Загружаем…':'Показать ещё'}</button>}
    {form&&canAdd&&<EntryForm kind={kind} viewer={viewer} day={today} branch={pointFilter} city={city} area={area} close={()=>setForm(false)} onSaved={saved}/>}
    {deleting&&<DeleteEntryDialog entry={deleting} close={()=>setDeleting(null)} onDeleted={()=>{setDeleting(null);reload();notify('Запись удалена');}}/>}
  </>;
}
