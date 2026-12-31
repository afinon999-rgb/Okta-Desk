import {prepareCompatiblePhoto} from './compatible-photo.js';
import WriteoffPhoto from './writeoff-photo.jsx';
import React,{useEffect,useRef,useState} from 'react';
import {Camera,ChevronLeft,ClipboardMinus,Plus,X} from 'lucide-react';
import {branchLabel,bytesLabel,invoiceLocationDetail,inventoryUnits,photoLimit} from '../collections.js';
import {canChangeJournal,canParticipate} from '../roles.js';
import {titleDay} from '../shared.js';
import {api,Dialog,Empty,Field,FormError,IconButton,Select} from './ui.jsx';
import {goto} from './navigation.js';
import {prepareCameraPhoto} from './camera-photo.js';
import {BranchFolders,countLabel,DeleteEntryDialog,upload,useCollectionListing,writeoffMeasure} from './collections.jsx';

function WriteoffForm({locations,initialBranch,close,saved,entry}){
  const [branch,setBranch]=useState(initialBranch),[item,setItem]=useState(entry?.item||''),[quantity,setQuantity]=useState(entry?.quantity?.replace('.',',')||''),[unit,setUnit]=useState(entry?.unit||'');
  const [reason,setReason]=useState(entry?.reason||''),[photo,setPhoto]=useState(null),[progress,setProgress]=useState(null);
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  const pending=useRef(false),attempt=useRef(),conflicted=useRef(false);
  function dismiss(){if(!pending.current)close({refresh:conflicted.current});}
  const [preparing,setPreparing]=useState(false);
  const selection=useRef(0);
  async function selectPhoto(event){
    const original=event.target.files?.[0];event.target.value='';
    if(!original)return;
    const generation=++selection.current;
    setPreparing(true);setError('');setPhoto(null);
    try{
      let {file,mime}=await prepareCameraPhoto(original);if(mime==='image/jpeg'){file=await prepareCompatiblePhoto(file,photoLimit);mime=file.type;}
      if(generation===selection.current)setPhoto({file,metadata:{id:crypto.randomUUID(),name:file.name,mime,size:file.size}});
    }catch(e){if(generation===selection.current)setError(e.message);}
    finally{if(generation===selection.current)setPreparing(false);}
  }
  async function submit(event){
    event.preventDefault();
    if(pending.current||preparing)return;
    const fields={branch,item:item.trim(),quantity:quantity.trim(),unit,reason:reason.trim(),photo:photo?.metadata};
    if(!fields.item||!branch){setError('Выберите точку и укажите, что списано.');return;}
    if(fields.quantity&&(!/^\d{1,9}(?:[.,]\d{1,3})?$/.test(fields.quantity)||Number(fields.quantity.replace(',','.'))<=0)){
      setError('Введите положительный вес или количество до трёх знаков после запятой.');return;
    }
    const key=JSON.stringify(fields);
    if(attempt.current?.key!==key)attempt.current={key,id:crypto.randomUUID()};
    pending.current=true;setBusy(true);setError('');setProgress(null);
    try{
      if(entry){await api('writeoffs/edit',{...fields,photo:undefined,id:entry.id,revision:entry.revision});saved(branch);return;}
      const started=await api('writeoffs',{...fields,id:attempt.current.id});
      if(photo&&!started.ready){
        if(!started.uploaded.includes(photo.metadata.id)){
          setProgress(0);await upload(photo.metadata.id,photo.file,n=>setProgress(Math.round(n*100/photo.file.size)));
        }
        await api('entry/publish',{id:started.id});
      }
      saved(branch);
    }catch(e){
      if(entry&&e.status===409){conflicted.current=true;setError(e.message+' Закройте форму и снова выберите списание: журнал обновится. При закрытии введённые изменения не сохранятся.');}
      else setError(e.message);
    }
    finally{pending.current=false;setBusy(false);setProgress(null);}
  }
  return <Dialog title={entry?"Изменить списание":"Новое списание"} onClose={dismiss}>
    <form className="form" onSubmit={submit}><fieldset disabled={busy} className="writeoff-fields">
      <Field label="Точка" requiredMark><Select aria-label="Точка" required value={branch} onChange={e=>setBranch(e.target.value)}>
        <option value="">Выберите точку</option>{locations.map(place=><option key={place.id} value={place.id}>{branchLabel(place.id,locations)}</option>)}
      </Select></Field>
      <Field label="Что списано" requiredMark><input required maxLength={160} value={item} onChange={e=>setItem(e.target.value)} placeholder="Например, молоко"/></Field>
      <div className="writeoff-measure"><Field label="Вес или количество (необязательно)"><input inputMode="decimal" maxLength={20} value={quantity} onChange={e=>setQuantity(e.target.value)} placeholder="0,5"/></Field>
      <Field label="Единица (необязательно)"><Select aria-label="Единица" value={unit} onChange={e=>setUnit(e.target.value)}><option value="">Не указана</option>
        {Object.entries(inventoryUnits).map(([id,label])=><option key={id} value={id}>{label}</option>)}</Select></Field></div>
      <Field label="Причина (необязательно)"><textarea rows={2} maxLength={500} value={reason} onChange={e=>setReason(e.target.value)}/></Field>
      {!entry&&<div className="writeoff-photo-field">
        <label className="button secondary file-pick"><Camera size={18}/>{photo?'Заменить фото':'Добавить фото'}<input type="file" accept="image/*" aria-label="Фото списания" onChange={selectPhoto}/></label>
        {photo?<div className="writeoff-selected"><span>{photo.file.name} · {bytesLabel(photo.file.size)}</span><IconButton icon={X} label="Убрать фото" onClick={()=>setPhoto(null)}/></div>:
          <small role="status">{preparing?'Подготавливаем фото…':'Необязательно, до '+bytesLabel(photoLimit)}</small>}
      </div>}
    </fieldset>{progress!==null&&<div className="upload-progress" role="status"><span>Загрузка фото · {progress}%</span><progress max={100} value={progress}/></div>}
    <FormError message={error}/><div className="form-actions writeoff-actions"><button type="button" className="button secondary" disabled={busy} onClick={dismiss}>Отмена</button><button type="submit" className="button primary" disabled={busy||preparing} aria-busy={busy}>{busy?'Сохраняем…':entry?'Сохранить':'Сохранить списание'}</button></div></form>
  </Dialog>;
}

function WriteoffRow({entry,viewer,remove,viewPhoto,edit}){
  const file=entry.files?.[0],allowed=canChangeJournal(viewer,entry.author,'writeoff');
  return <li><div className="writeoff-row-head"><strong>{entry.item}</strong><b>{writeoffMeasure(entry)}</b>
    </div>
    <small>{titleDay(entry.day,{day:'numeric',month:'short',year:'numeric'})} · Внёс: {entry.author_name}</small>
    {entry.reason&&<p className="writeoff-reason">{entry.reason}</p>}
    {allowed&&<div className="journal-actions">
      <button type="button" className="text-button" aria-label={'Изменить списание «'+entry.item+'»'} onClick={()=>edit(entry)}>Изменить</button>
      <button type="button" className="text-button danger" aria-label={'Убрать из списка списание «'+entry.item+'»'} onClick={()=>remove(entry)}>Убрать из списка</button>
    </div>}
    {file&&<button type="button" className="text-button writeoff-photo-toggle" aria-haspopup="dialog" onClick={()=>viewPhoto(file)}><Camera size={17}/>Посмотреть фото</button>}
  </li>;
}

// Only the confirmation follows a saved entry to its destination. Changing
// the point still remounts the journal, including any open forms and photos.
export default function WriteoffArchive({viewer,route}){
  const [receipt,setReceipt]=useState(null);
  const message=receipt&&receipt.branch===route.id?receipt.message:'';
  useEffect(()=>{if(receipt&&!message)setReceipt(null);},[receipt,message]);
  return <Writeoffs key={route.id} viewer={viewer} route={route} message={message} setReceipt={setReceipt}/>;
}

function Writeoffs({viewer,route,message,setReceipt}){
  const locations=viewer.task_locations||viewer.locations||[];
  const branch=locations.find(place=>place.id===route.id);
  const [form,setForm]=useState(false),[deleting,setDeleting]=useState(null),[editing,setEditing]=useState(null);
  const path=branch?'writeoffs?'+new URLSearchParams({branch:branch.id}):'writeoffs?view=folders';
  const [photo,setPhoto]=useState(null);
  useEffect(()=>{setPhoto(null);setEditing(null);setDeleting(null);setForm(false);},[path,viewer.id,viewer.active_format]);
  const {current,error,moreBusy,more,reload}=useCollectionListing(path);
  const active=useRef(true);
  useEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  function saved(point){
    if(!active.current)return;
    setForm(false);setEditing(null);
    if(branch?.id===point)reload();else goto('writeoffs',point);
    setReceipt({branch:point,message:'Списание сохранено'});
  }
  return <>
    {branch&&<button className="archive-back" onClick={()=>goto('writeoffs')}><ChevronLeft size={17}/>Все точки</button>}
    <div className="page-heading section-heading archive-heading"><div><h1>Списания</h1>
      {branch&&<p className="archive-location">{[branchLabel(branch.id,locations),invoiceLocationDetail(branch)].filter(Boolean).join(' · ')}</p>}</div>
      {canParticipate(viewer)&&locations.length>0&&<button className="button primary" onClick={()=>{setReceipt(null);setForm(true);}}><Plus size={17}/>Добавить списание</button>}</div>
    {branch&&<strong className="journal-receipt muted" role="status" aria-live="polite">{message||(!current&&!error?'Загружаем списания…':'')}</strong>}
    {error&&<div className="connection-error" role="alert"><FormError message={error}/><button className="text-button" onClick={reload}>Повторить</button></div>}
    {branch?<section className="panel writeoff-journal" aria-label="Журнал списаний">
      {current?.entries.length===0&&<Empty icon={ClipboardMinus} title="На этой точке пока нет списаний"/>}
      {current?.entries.length>0&&<ul className="writeoff-list">{current.entries.map(entry=><WriteoffRow key={entry.id} entry={entry} viewer={viewer} edit={row=>{setReceipt(null);setEditing(row);}}
        remove={row=>{setReceipt(null);setDeleting(row);}} viewPhoto={file=>{setReceipt(null);setPhoto({file,path,account:viewer.id});}}/>)}</ul>}
      {current?.cursor&&<button className="button secondary" onClick={more} disabled={moreBusy}>Показать ещё</button>}
    </section>:<>
      <h2 className="folder-heading">Папки точек</h2>
      {locations.length?<BranchFolders locations={locations} listing={current} open={id=>goto('writeoffs',id)}
        formatCount={stats=>countLabel(stats.count,'списание','списания','списаний')}/>:<Empty icon={ClipboardMinus} title="Пока нет доступных точек"/>}
    </>}
    {photo&&photo.path===path&&photo.account===viewer.id&&current?.entries.some(entry=>entry.files?.some(file=>file.id===photo.file.id))&&<WriteoffPhoto key={path+'/'+viewer.id+'/'+photo.file.id} file={photo.file} viewer={viewer} close={()=>setPhoto(null)}/>}
    {deleting&&canChangeJournal(viewer,deleting.author,'writeoff')&&<DeleteEntryDialog entry={{...deleting,kind:'writeoff',branchName:branchLabel(deleting.branch,locations)}} close={()=>setDeleting(null)} onDeleted={()=>{if(!active.current)return;setDeleting(null);reload();setReceipt({branch:branch.id,message:'Списание убрано из списка'});}}/>}
    {editing&&canChangeJournal(viewer,editing.author,'writeoff')&&<WriteoffForm key={editing.id} entry={editing} locations={locations} initialBranch={editing.branch} close={({refresh=false}={})=>{setEditing(null);if(refresh)reload({clear:true});}} saved={saved}/>}
    {form&&<WriteoffForm locations={locations} initialBranch={branch?.id||''} close={()=>setForm(false)} saved={saved}/>}
  </>;
}
