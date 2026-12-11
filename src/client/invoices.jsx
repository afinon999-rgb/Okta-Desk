import {DateInput} from './date-input.jsx';
import React,{useEffect,useState} from 'react';
import { ChevronDown,ChevronLeft,ChevronRight,Download,FileText,Folder,Image as Photo,Paperclip,ReceiptText,Search,Trash2,Upload } from 'lucide-react';
import { branchLabel,invoiceLocationDetail,invoiceLocations,invoicePayments,bytesLabel,invoiceExportLimits } from '../collections.js';
import {canDo,canParticipate,canDownloadWorkFiles} from '../roles.js';
import { dayDelta,titleDay } from '../shared.js';
import { Empty,Field,Select } from './ui.jsx';
import { Attachment,DeleteEntryDialog,EntryForm,useCollectionListing } from './collections.jsx';
import { goto,setInvoiceFilters } from './navigation.js';

const periods=[['','За всё время'],['today','Сегодня'],['week','Последние 7 дней'],['month','Последние 30 дней'],['range','Выбрать даты']];
const emptyFilters={q:'',period:'',format:'',from:'',to:''};
const plurals=new Intl.PluralRules('ru');
function countLabel(count,one,few,many){
  return count+' '+({one,few}[plurals.select(count)]||many);
}
const documentsLabel=n=>countLabel(n,'накладная','накладные','накладных');
const filesLabel=n=>countLabel(n,'файл','файла','файлов');
const shortDate=day=>titleDay(day,{day:'numeric',month:'long',year:'numeric'});

function Folders({listing,open,locations}){
  return <nav className="invoice-folders" aria-label="Папки точек">
    {locations.map(branch=>{
      const stats=listing?.folders.find(x=>x.branch===branch.id);
      return <button key={branch.id} className="invoice-folder panel" onClick={()=>open(branch.id)}>
        <span className="folder-icon"><Folder size={24} strokeWidth={1.65}/></span>
        <span className="folder-copy"><strong>{branchLabel(branch.id,locations)}</strong><span>{invoiceLocationDetail(branch)}</span>
          {stats&&<small>{documentsLabel(stats.documents)}{stats.last_day&&' · '+titleDay(stats.last_day,{day:'numeric',month:'short',year:'numeric'})}</small>}</span>
        <ChevronRight className="folder-chevron" size={18}/>
      </button>;
    })}
  </nav>;
}

function InvoiceRow({entry,viewer,remove,format}){
  const [open,setOpen]=useState(false),files=entry.files;
  const first=files[0],single=files.length===1,title=entry.title||'Накладная';
  const Icon=first?.mime==='application/pdf'?FileText:single?Photo:Paperclip;
  const link=single?'/api/attachment?id='+first.id+'&download=1':'/api/invoice-download?'+new URLSearchParams({branch:entry.branch,id:entry.id,...format&&{format}});
  return <article className="archive-document">
    <div className="archive-document-head">
      <button className="document-toggle" aria-expanded={open} aria-controls={'files-'+entry.id} onClick={()=>setOpen(!open)}>
        <span className="document-icon"><Icon size={19}/></span>
        <span><strong>{title}</strong><small className="invoice-payment" data-payment={entry.payment||undefined}>{invoicePayments[entry.payment]||'Оплата не указана'}</small><small>{single?first.mime==='application/pdf'?'PDF':'Фото':filesLabel(files.length)}</small><small>Внёс: {entry.author_name}</small></span>
        <ChevronDown className={'document-chevron'+(open?' open':'')} size={16}/>
      </button>
      {first&&canDownloadWorkFiles(viewer)&&<a className="archive-download" href={link} download={single?first.name:true} aria-label={'Скачать '+title+(single?'':' в ZIP')}><Download size={16}/>{single?'Скачать':'Скачать ZIP'}</a>}
    </div>
    {open&&<div className="document-files" id={'files-'+entry.id}>
      {entry.body&&<p className="entry-body">{entry.body}</p>}
      <div className="attachment-grid">{files.map(f=><Attachment key={f.id} file={f} invoice viewer={viewer}/>)}</div>
      {(entry.author===viewer.id&&canParticipate(viewer)||canDo(viewer,'entries.moderate'))&&<button className="text-button danger" onClick={()=>remove(entry)}><Trash2 size={15}/>Удалить накладную</button>}
    </div>}
  </article>;
}

function InvoiceList({entries,viewer,remove,format}){
  const days=new Map();
  for(const e of entries){
    if(!days.has(e.day))days.set(e.day,[]);
    days.get(e.day).push(e);
  }
  return <div className="invoice-days">{[...days].map(([day,rows])=><section key={day} className="invoice-day">
    <h2><time dateTime={day}>{shortDate(day)}</time></h2>
    <div className="panel invoice-rows">{rows.map(e=><InvoiceRow entry={e} format={format} viewer={viewer} key={e.id} remove={remove}/>)}</div>
  </section>)}</div>;
}

function dateBounds(filters,today){
  if(filters.period==='range')return {from:filters.from,to:filters.to};
  const days={today:1,week:7,month:30}[filters.period];
  return days?{from:dayDelta(today,1-days),to:today}:{from:'',to:''};
}

function ArchiveFolder({branch,route,viewer,today,notify,upload}){
  const {filters}=route,[queryText,setQueryText]=useState(filters.q),[deleting,setDeleting]=useState(null);
  useEffect(()=>{
    const timer=setTimeout(()=>setQueryText(filters.q),200);
    return ()=>clearTimeout(timer);
  },[filters.q]);
  const {from,to}=dateBounds(filters,today);
  const validRange=!from||!to||from<=to;
  const params=new URLSearchParams({branch:branch.id});
  if(queryText.trim())params.set('q',queryText.trim());
  if(from)params.set('from',from);if(to)params.set('to',to);
  if(filters.format)params.set('format',filters.format);
  const pendingText=queryText!==filters.q;
  const listing=useCollectionListing('invoice-archive?'+params,validRange&&!pendingText);
  // An upload to the currently selected date can keep the same URL.
  useEffect(()=>{if(upload.revision)listing.reload();},[upload.revision,listing.reload]);
  const {current,error,more,moreBusy,reload}=listing;
  const summary=current?.summary,filtered=Boolean(filters.q||filters.period||filters.format);
  const set=values=>setInvoiceFilters(branch.id,{...filters,...values});
  const tooLarge=summary&&(summary.files>invoiceExportLimits.files||summary.bytes>invoiceExportLimits.bytes);
  return <>
    <section className="panel invoice-tools" aria-label="Фильтры накладных">
      <label className="invoice-search"><Search size={18}/><input type="search" aria-label="Поиск накладных" placeholder="Поставщик, номер или имя файла" maxLength={100} value={filters.q} onChange={e=>set({q:e.target.value})}/></label>
      <div className="archive-selects">
        <Field label="Период"><Select value={filters.period} onChange={e=>set({period:e.target.value,from:'',to:''})}>{periods.map(([key,name])=><option key={key} value={key}>{name}</option>)}</Select></Field>
        <Field label="Формат"><Select value={filters.format} onChange={e=>set({format:e.target.value})}><option value="">Все форматы</option><option value="photo">Фото</option><option value="pdf">PDF</option></Select></Field>
      </div>
      {filters.period==='range'&&<div className="archive-selects">
        <DateInput label="С даты" min="2000-01-01" max={filters.to||'2099-12-31'} value={filters.from} onChange={from=>set({from})}/>
        <DateInput label="По дату" min={filters.from||'2000-01-01'} max="2099-12-31" value={filters.to} onChange={to=>set({to})}/>
      </div>}
      {!validRange&&<p className="form-error" role="alert">Начальная дата должна быть раньше конечной или совпадать с ней.</p>}
      {filtered&&<button className="text-button reset-invoices" onClick={()=>setInvoiceFilters(branch.id,emptyFilters)}>Сбросить фильтры</button>}
    </section>
    {error&&<div className="connection-error" role="alert"><span>{error}</span><button className="text-button" onClick={reload}>Повторить</button></div>}
    {validRange&&!current&&!error&&<p className="list-loading" role="status">Ищем накладные…</p>}
    {current&&<>
      <div className="archive-results"><span aria-live="polite">{documentsLabel(summary.documents)} · {filesLabel(summary.files)}</span>
        {canDownloadWorkFiles(viewer)&&summary.files>0&&!tooLarge&&<a className="button secondary" download href={'/api/invoice-download?'+params}><Download size={16}/>Скачать подборку ZIP</a>}</div>
      {canDownloadWorkFiles(viewer)&&tooLarge&&<p className="archive-limit">Для одной подборки ZIP выберите до {invoiceExportLimits.files} файлов общим объёмом до {bytesLabel(invoiceExportLimits.bytes)}.</p>}
      {current.entries.length?<InvoiceList format={filters.format} entries={current.entries} viewer={viewer} remove={setDeleting}/>:
        <div className="panel collection-empty"><Empty icon={ReceiptText} title={filtered?'Накладные не найдены':'В этой папке пока нет накладных'} action={filtered?<button className="text-button" onClick={()=>setInvoiceFilters(branch.id,emptyFilters)}>Показать все накладные</button>:canDo(viewer,'invoices.upload')&&<button className="text-button" onClick={upload.open}>Загрузить первую накладную</button>}/></div>}
      {current.cursor&&<button className="button secondary load-next" onClick={more} disabled={moreBusy}>{moreBusy?'Загружаем…':'Показать ещё'}</button>}
    </>}
    {deleting&&<DeleteEntryDialog entry={deleting} close={()=>setDeleting(null)} onDeleted={()=>{setDeleting(null);reload();notify('Накладная удалена');}}/>}
  </>;
}

export function InvoiceArchive({route,viewer,today,notify}){
  const locations=invoiceLocations(viewer.task_locations||viewer.locations,viewer.active_format);
  const branch=locations.find(place=>place.id===route.id),[form,setForm]=useState(false),[revision,setRevision]=useState(0);
  const folders=useCollectionListing('invoice-folders',!branch);
  const uploadDay=route.filters?.period==='range'&&route.filters.from&&route.filters.from===route.filters.to?route.filters.from:today;
  function saved(payload){
    setForm(false);setRevision(n=>n+1);goto('invoices',payload.branch,payload.day);notify('Накладная сохранена');
  }
  return <>
    {branch&&<button className="archive-back" onClick={()=>goto('invoices')}><ChevronLeft size={17}/>Все точки</button>}
    <div className="page-heading section-heading archive-heading"><div><h1>Накладные</h1>
      {branch&&<p className="archive-location">{[branchLabel(branch.id,locations),invoiceLocationDetail(branch)].filter(Boolean).join(' · ')}</p>}</div>
      {canDo(viewer,'invoices.upload')&&<button className="button primary" onClick={()=>setForm(true)}><Upload size={17}/>Загрузить накладную</button>}</div>
    {branch?<ArchiveFolder branch={branch} route={route} viewer={viewer} today={today} notify={notify} upload={{revision,open:()=>setForm(true)}}/>:<>
      <h2 className="folder-heading">Папки точек</h2>
      {folders.error&&<div className="connection-error" role="alert">{folders.error}<button className="text-button" onClick={folders.reload}>Повторить</button></div>}
      <Folders locations={locations} listing={folders.current} open={id=>goto('invoices',id)}/>
    </>}
    {form&&canDo(viewer,'invoices.upload')&&<EntryForm kind="invoices" viewer={viewer} day={uploadDay} close={()=>setForm(false)} onSaved={saved}/>}
  </>;
}
